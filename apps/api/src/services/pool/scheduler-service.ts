import crypto from 'node:crypto';
import type { AppConfig } from '../../config.js';
import type { ArenaDatabase } from '../../db/connection.js';
import { createUlid, nowIso } from '../../utils/id.js';
import { getRuntimePoolConfig } from './pool-config.js';

export interface ReplenishmentResult {
  enqueuedJobIds: string[];
  skippedReason: string | null;
}

interface CandidateForGeneration {
  canonicalModelId: string;
  modelId: string | null;
  firstEligibleAt: string | null;
  readyVideoCount: number;
  completedBattles: number;
  activeOrQueuedJobs: number;
  recentJobs24h: number;
  backedOffUntil: string | null;
  lastJobAt: string | null;
}

export function getTodayUsageStats(db: ArenaDatabase): {
  todayJobsCreated: number;
  todaySpendUsd: number;
} {
  const dayStart = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  const jobsRow = db
    .prepare<[string], { cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM generation_jobs WHERE is_demo = 0 AND created_at >= ?`,
    )
    .get(dayStart)!;

  const costRow = db
    .prepare<[string], { totalCost: number | null }>(
      `SELECT SUM(COALESCE(cost_estimate_usd, 0)) AS totalCost
       FROM generations
       WHERE is_demo = 0 AND created_at >= ?`,
    )
    .get(dayStart)!;

  return {
    todayJobsCreated: jobsRow.cnt,
    todaySpendUsd: Number((costRow.totalCost ?? 0).toFixed(6)),
  };
}

/**
 * Synchronous outbox scheduler called inside Battle creation transactions (and admin bootstrap).
 * Never performs network I/O or awaits inside SQLite transactions.
 */
export function evaluateAndEnqueueReplenishment(
  db: ArenaDatabase,
  config: AppConfig,
  options: {
    promptId: string;
    promptVersion: string;
    triggerBattleId?: string;
    maxToEnqueue?: number;
    requestKeyPrefix?: string;
    allowMultiplePerModel?: boolean;
  },
): ReplenishmentResult {
  const runtime = getRuntimePoolConfig(db, config);
  const maxToEnqueue = options.maxToEnqueue ?? runtime.newVideosPerBattle;

  if (maxToEnqueue <= 0) {
    return { enqueuedJobIds: [], skippedReason: 'disabled_per_battle' };
  }

  if (runtime.generationPaused) {
    return { enqueuedJobIds: [], skippedReason: 'generation_paused' };
  }

  const now = nowIso();
  const pendingRow = db
    .prepare<[], { cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM generation_jobs
       WHERE is_demo = 0 AND status IN ('queued', 'generating', 'rendering')`,
    )
    .get()!;

  if (pendingRow.cnt >= runtime.maxPendingJobs) {
    return { enqueuedJobIds: [], skippedReason: 'max_pending_jobs_reached' };
  }

  const { todayJobsCreated, todaySpendUsd } = getTodayUsageStats(db);
  if (todayJobsCreated >= runtime.dailyJobLimit) {
    return { enqueuedJobIds: [], skippedReason: 'daily_job_limit_reached' };
  }
  if (todaySpendUsd >= runtime.dailyBudgetUsd) {
    return { enqueuedJobIds: [], skippedReason: 'daily_budget_reached' };
  }

  const readyPoolRow = db
    .prepare<[string, string], { cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM video_pool
       WHERE is_demo = 0
         AND status = 'ready'
         AND prompt_version = ?
         AND render_profile_version = ?`,
    )
    .get(options.promptVersion, config.renderProfileVersion)!;

  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const eligibleRows = db
    .prepare<
      [string, string, string],
      {
        canonicalModelId: string;
        modelId: string | null;
        firstEligibleAt: string | null;
        readyVideoCount: number;
        completedBattles: number;
        activeOrQueuedJobs: number;
        recentJobs24h: number;
        backedOffUntil: string | null;
        lastJobAt: string | null;
      }
    >(
      `SELECT
        mc.canonical_model_id AS canonicalModelId,
        (SELECT m.id FROM models m WHERE m.canonical_model_id = mc.canonical_model_id AND m.is_demo = 0 LIMIT 1) AS modelId,
        mc.first_eligible_at AS firstEligibleAt,
        COALESCE((
          SELECT COUNT(*)
          FROM video_pool vp
          WHERE vp.canonical_model_id = mc.canonical_model_id
            AND vp.is_demo = 0
            AND vp.status = 'ready'
            AND vp.prompt_version = ?
            AND vp.render_profile_version = ?
        ), 0) AS readyVideoCount,
        COALESCE(mes.completed_battles, 0) AS completedBattles,
        COALESCE((
          SELECT COUNT(*)
          FROM generation_jobs gj
          WHERE gj.canonical_model_id = mc.canonical_model_id
            AND gj.is_demo = 0
            AND gj.status IN ('queued', 'generating', 'rendering')
        ), 0) AS activeOrQueuedJobs,
        COALESCE((
          SELECT COUNT(*)
          FROM generation_jobs gj
          WHERE gj.canonical_model_id = mc.canonical_model_id
            AND gj.is_demo = 0
            AND gj.created_at >= ?
        ), 0) AS recentJobs24h,
        (
          SELECT MAX(gj.next_retry_at)
          FROM generation_jobs gj
          WHERE gj.canonical_model_id = mc.canonical_model_id
            AND gj.is_demo = 0
            AND gj.status = 'queued'
            AND gj.next_retry_at IS NOT NULL
        ) AS backedOffUntil,
        (
          SELECT MAX(gj.created_at)
          FROM generation_jobs gj
          WHERE gj.canonical_model_id = mc.canonical_model_id
            AND gj.is_demo = 0
        ) AS lastJobAt
      FROM model_catalog mc
      LEFT JOIN model_exposure_stats mes ON mes.canonical_model_id = mc.canonical_model_id
      WHERE mc.is_eligible = 1
        AND mc.is_manually_excluded = 0
        AND mc.retired_at IS NULL`,
    )
    .all(options.promptVersion, config.renderProfileVersion, dayAgo);

  if (eligibleRows.length === 0) {
    return { enqueuedJobIds: [], skippedReason: 'no_eligible_models' };
  }

  const hasUncoveredModel = eligibleRows.some(
    (r) => r.readyVideoCount === 0 && r.activeOrQueuedJobs === 0,
  );
  const hasUnderExposedModel = eligibleRows.some(
    (r) => r.completedBattles < runtime.minimumModelBattles,
  );

  if (readyPoolRow.cnt >= runtime.softPoolCap && !hasUncoveredModel && !hasUnderExposedModel) {
    return { enqueuedJobIds: [], skippedReason: 'soft_pool_cap_reached' };
  }

  if (
    readyPoolRow.cnt >= runtime.targetPoolSize &&
    !hasUncoveredModel &&
    !hasUnderExposedModel
  ) {
    return { enqueuedJobIds: [], skippedReason: 'target_pool_satisfied' };
  }

  const cooldownCutoff = new Date(
    Date.now() - runtime.perModelCooldownMinutes * 60 * 1000,
  ).toISOString();

  const filterDispatchable = (allowCooldownViolation: boolean): CandidateForGeneration[] =>
    eligibleRows.filter((row) => {
      if (row.backedOffUntil && row.backedOffUntil > now) return false;
      if (row.activeOrQueuedJobs >= runtime.perModelGenerationConcurrency && !options.allowMultiplePerModel) {
        return false;
      }
      if (!allowCooldownViolation && row.lastJobAt && row.lastJobAt > cooldownCutoff && !options.allowMultiplePerModel) {
        return false;
      }
      return true;
    });

  let candidates = filterDispatchable(false);
  if (candidates.length === 0 && hasUncoveredModel) {
    candidates = filterDispatchable(true);
  }
  if (candidates.length === 0) {
    return { enqueuedJobIds: [], skippedReason: 'models_busy_or_backed_off' };
  }

  const sorted = [...candidates].sort((a, b) => {
    // 1. Eligible models with 0 ready videos first
    const aUncovered = a.readyVideoCount === 0 ? 0 : 1;
    const bUncovered = b.readyVideoCount === 0 ? 0 : 1;
    if (aUncovered !== bUncovered) return aUncovered - bUncovered;

    // 2. Newcomer models with exposure below newcomer bonus window
    const aNew = a.completedBattles < runtime.newcomerBonusBattles ? 0 : 1;
    const bNew = b.completedBattles < runtime.newcomerBonusBattles ? 0 : 1;
    if (aNew !== bNew) return aNew - bNew;

    // 3. Lowest completed_battles / target_battles ratio
    const aRatio = a.completedBattles / Math.max(1, runtime.minimumModelBattles);
    const bRatio = b.completedBattles / Math.max(1, runtime.minimumModelBattles);
    if (Math.abs(aRatio - bRatio) > 1e-6) return aRatio - bRatio;

    // 4. Lowest ready video inventory
    if (a.readyVideoCount !== b.readyVideoCount) return a.readyVideoCount - b.readyVideoCount;

    // 5. Fewest recent generation attempts
    if (a.recentJobs24h !== b.recentJobs24h) return a.recentJobs24h - b.recentJobs24h;

    // 6. Random tie-break
    return crypto.randomInt(-1, 2);
  });

  const enqueuedJobIds: string[] = [];
  let availablePendingSlots = runtime.maxPendingJobs - pendingRow.cnt;
  let availableDailySlots = runtime.dailyJobLimit - todayJobsCreated;

  for (let idx = 0; idx < maxToEnqueue; idx++) {
    if (availablePendingSlots <= 0 || availableDailySlots <= 0) break;

    const chosen = options.allowMultiplePerModel
      ? sorted[idx % sorted.length]!
      : sorted[idx];
    if (!chosen) break;

    const jobId = createUlid();
    const requestKey = options.triggerBattleId
      ? `battle:${options.triggerBattleId}:${idx}`
      : `${options.requestKeyPrefix ?? 'sched'}:${chosen.canonicalModelId}:${jobId}`;

    const seed = crypto.randomInt(1, 2_000_000_000);

    const insertResult = db
      .prepare(
        `INSERT OR IGNORE INTO generation_jobs (
          id, request_key, canonical_model_id, model_id, prompt_id, prompt_version,
          generation_profile_id, render_profile_version, seed, status,
          attempt_count, max_attempts, is_demo, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, 0, ?, ?)`,
      )
      .run(
        jobId,
        requestKey,
        chosen.canonicalModelId,
        chosen.modelId,
        options.promptId,
        options.promptVersion,
        config.generationProfileId,
        config.renderProfileVersion,
        seed,
        1 + runtime.maxGenerationRetries,
        now,
        now,
      );

    if (insertResult.changes > 0) {
      enqueuedJobIds.push(jobId);
      availablePendingSlots -= 1;
      availableDailySlots -= 1;

      db.prepare(
        `INSERT INTO model_exposure_stats (
          canonical_model_id, pending_job_count, updated_at
        ) VALUES (?, 1, ?)
        ON CONFLICT(canonical_model_id) DO UPDATE SET
          pending_job_count = pending_job_count + 1,
          updated_at = excluded.updated_at`,
      ).run(chosen.canonicalModelId, now);
    }
  }

  return {
    enqueuedJobIds,
    skippedReason: enqueuedJobIds.length > 0 ? null : 'no_slots_available',
  };
}

/**
 * Queues initial jobs up to `initial_pool_size` (default 10), preferring distinct
 * eligible models and allowing multiple runs per model only when eligible models < initial_pool_size.
 */
export function bootstrapInitialPool(
  db: ArenaDatabase,
  config: AppConfig,
): ReplenishmentResult {
  const prompt = db
    .prepare<[], { id: string; version: string }>(
      `SELECT id, version FROM prompts WHERE is_active = 1 AND is_demo = 0 ORDER BY created_at DESC LIMIT 1`,
    )
    .get();

  if (!prompt) {
    return { enqueuedJobIds: [], skippedReason: 'no_active_prompt' };
  }

  const runtime = getRuntimePoolConfig(db, config);
  const currentReadyAndPending = db
    .prepare<[string, string], { readyCount: number; pendingCount: number }>(
      `SELECT
        (SELECT COUNT(*) FROM video_pool WHERE is_demo = 0 AND status = 'ready' AND prompt_version = ? AND render_profile_version = ?) AS readyCount,
        (SELECT COUNT(*) FROM generation_jobs WHERE is_demo = 0 AND status IN ('queued', 'generating', 'rendering')) AS pendingCount`,
    )
    .get(prompt.version, config.renderProfileVersion)!;

  const deficit = Math.max(
    0,
    runtime.initialPoolSize - (currentReadyAndPending.readyCount + currentReadyAndPending.pendingCount),
  );
  if (deficit === 0) {
    return { enqueuedJobIds: [], skippedReason: 'initial_pool_covered' };
  }

  return evaluateAndEnqueueReplenishment(db, config, {
    promptId: prompt.id,
    promptVersion: prompt.version,
    maxToEnqueue: deficit,
    requestKeyPrefix: 'bootstrap',
    allowMultiplePerModel: true,
  });
}
