import fs from 'node:fs';
import {
  replayEloRatings,
  SAMPLING_POLICY_VERSION,
  type AdminModelsResponse,
  type CapabilityStatus,
  type CreateModelInput,
  type CreatePromptInput,
  type GenerationJobRecord,
  type JobStatus,
  type PoolStatusResponse,
  type ReplayVoteInput,
  type SamplingAuditResponse,
  type SourceType,
  type VideoPoolStatus,
} from '@hma/shared';
import type { AppConfig } from '../config.js';
import {
  initializeModelRatingRow,
  recordAdminAudit,
  type ArenaDatabase,
} from '../db/connection.js';
import { BadRequestError, ConflictError, NotFoundError } from '../errors.js';
import { createUlid, nowIso } from '../utils/id.js';
import { evaluateEligibility, type EligibilityComponents } from './catalog/catalog-sync-service.js';
import { getRuntimePoolConfig } from './pool/pool-config.js';
import { getTodayUsageStats } from './pool/scheduler-service.js';

export function createPromptRecord(
  db: ArenaDatabase,
  input: CreatePromptInput,
): { id: string; version: string } {
  const existing = db
    .prepare<[string], { id: string }>('SELECT id FROM prompts WHERE version = ?')
    .get(input.version);
  if (existing) {
    throw new ConflictError('PROMPT_VERSION_EXISTS', `Prompt "${input.version}" already exists.`);
  }

  const id = createUlid();
  const createdAt = nowIso();
  const tx = db.transaction(() => {
    if (input.isActive && !input.isDemo) {
      db.prepare('UPDATE prompts SET is_active = 0 WHERE is_demo = 0').run();
    }
    db.prepare(
      `INSERT INTO prompts (
        id, version, title, prompt_text, spec_json, change_notes, is_active, is_demo, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.version,
      input.title,
      input.promptText,
      JSON.stringify(input.spec),
      input.changeNotes,
      input.isActive ? 1 : 0,
      input.isDemo ? 1 : 0,
      createdAt,
    );
  });
  tx();

  return { id, version: input.version };
}

export function createOrGetModelRecord(
  db: ArenaDatabase,
  config: AppConfig,
  input: CreateModelInput,
): { id: string; created: boolean } {
  const versionKey = input.modelVersion ?? '';
  const isDemoInt = input.isDemo ? 1 : 0;

  const existing = db
    .prepare<[string, string, string, number], { id: string }>(
      `SELECT id FROM models
       WHERE provider = ? AND provider_model_id = ? AND COALESCE(model_version, '') = ? AND is_demo = ?`,
    )
    .get(input.provider, input.providerModelId, versionKey, isDemoInt);

  if (existing) {
    return { id: existing.id, created: false };
  }

  const id = createUlid();
  const createdAt = nowIso();
  const canonicalId = input.providerModelId;

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO models (
        id, provider, provider_model_id, display_name, model_version, notes,
        canonical_model_id, is_active, is_demo, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.provider,
      input.providerModelId,
      input.displayName,
      input.modelVersion ?? null,
      input.notes ?? null,
      canonicalId,
      input.isActive ? 1 : 0,
      isDemoInt,
      createdAt,
    );

    initializeModelRatingRow(db, id, config.eloInitialRating, input.isDemo);

    if (!input.isDemo) {
      db.prepare(
        `INSERT OR IGNORE INTO model_exposure_stats (
          canonical_model_id, assigned_battles, completed_battles, skipped_battles,
          abandoned_battles, recent_completed_battles, ready_video_count, pending_job_count,
          last_battle_at, updated_at
        ) VALUES (?, 0, 0, 0, 0, 0, 0, 0, NULL, ?)`,
      ).run(canonicalId, createdAt);
    }
  });
  tx();

  return { id, created: true };
}

export function setVideoEligibility(
  db: ArenaDatabase,
  videoId: string,
  isEligible: boolean,
): { videoId: string; isEligible: boolean } {
  const tx = db.transaction(() => {
    const result = db
      .prepare('UPDATE videos SET is_eligible = ? WHERE id = ?')
      .run(isEligible ? 1 : 0, videoId);
    if (result.changes === 0) {
      throw new NotFoundError('VIDEO_NOT_FOUND', `Video "${videoId}" was not found.`);
    }

    db.prepare('UPDATE video_pool SET status = ? WHERE video_id = ?').run(
      isEligible ? 'ready' : 'disabled',
      videoId,
    );

    recordAdminAudit(db, 'set_video_eligibility', 'video', videoId, { isEligible });
  });
  tx();

  return { videoId, isEligible };
}

/**
 * Deterministically rebuilds `rating_events` and `model_ratings` from `votes`
 * for either real (`is_demo = 0`) or demo (`is_demo = 1`) partitions, or both.
 */
export function recomputeAllRatings(
  db: ArenaDatabase,
  config: AppConfig,
  scope: 'real' | 'demo' | 'all' = 'all',
): { modelsUpdated: number; eventsWritten: number } {
  const scopes: Array<0 | 1> = scope === 'real' ? [0] : scope === 'demo' ? [1] : [0, 1];
  let modelsUpdated = 0;
  let eventsWritten = 0;

  const tx = db.transaction(() => {
    for (const isDemoInt of scopes) {
      const modelIds = db
        .prepare<[number], { id: string }>('SELECT id FROM models WHERE is_demo = ?')
        .all(isDemoInt)
        .map((m) => m.id);

      const votes = db
        .prepare<[number], ReplayVoteInput>(
          `SELECT
            v.id AS voteId,
            ga.model_id AS modelAId,
            gb.model_id AS modelBId,
            v.choice AS choice,
            v.created_at AS createdAt
          FROM votes v
          JOIN battles b ON b.id = v.battle_id
          JOIN videos va ON va.id = b.video_a_id
          JOIN generations ga ON ga.id = va.generation_id
          JOIN videos vb ON vb.id = b.video_b_id
          JOIN generations gb ON gb.id = vb.generation_id
          WHERE v.is_demo = ?
          ORDER BY v.created_at ASC, v.id ASC`,
        )
        .all(isDemoInt);

      const replay = replayEloRatings(modelIds, votes, config.eloInitialRating, config.eloKFactor);

      db.prepare('DELETE FROM rating_events WHERE is_demo = ?').run(isDemoInt);

      const insertEvent = db.prepare(
        `INSERT INTO rating_events (
          id, vote_id, model_id, rating_before, rating_after, delta, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const evt of replay.events) {
        insertEvent.run(
          createUlid(),
          evt.voteId,
          evt.modelId,
          evt.ratingBefore,
          evt.ratingAfter,
          evt.delta,
          isDemoInt,
          evt.createdAt,
        );
        eventsWritten += 1;
      }

      const upsertRating = db.prepare(
        `INSERT INTO model_ratings (
          model_id, rating, wins, losses, ties, both_bad_count, scored_matches, last_battle_at, is_demo, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(model_id) DO UPDATE SET
          rating = excluded.rating,
          wins = excluded.wins,
          losses = excluded.losses,
          ties = excluded.ties,
          both_bad_count = excluded.both_bad_count,
          scored_matches = excluded.scored_matches,
          last_battle_at = excluded.last_battle_at,
          updated_at = excluded.updated_at`,
      );

      const now = nowIso();
      for (const state of replay.ratings.values()) {
        upsertRating.run(
          state.modelId,
          state.rating,
          state.wins,
          state.losses,
          state.ties,
          state.bothBadCount,
          state.scoredMatches,
          state.lastBattleAt,
          isDemoInt,
          now,
        );
        modelsUpdated += 1;
      }
    }
  });

  tx();
  return { modelsUpdated, eventsWritten };
}

export function getDiskFreeBytes(targetDir: string): number | null {
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const stat = fs.statfsSync(targetDir);
    return stat.bavail * stat.bsize;
  } catch {
    return null;
  }
}

export function getAdminModelsOverview(db: ArenaDatabase): AdminModelsResponse {
  const sourceRows = db
    .prepare<
      [],
      {
        id: string;
        source_type: SourceType;
        name: string;
        config_json: string;
        enabled: number;
        last_sync_at: string | null;
        last_success_at: string | null;
        is_stale: number;
        last_error: string | null;
        created_at: string;
      }
    >(
      `SELECT id, source_type, name, config_json, enabled, last_sync_at,
              last_success_at, is_stale, last_error, created_at
       FROM model_sources
       ORDER BY source_type ASC, name ASC`,
    )
    .all();

  const latestSnapshots = db
    .prepare<
      [],
      {
        canonical_model_id: string;
        reason_json: string;
      }
    >(
      `SELECT mes.canonical_model_id, mes.reason_json
       FROM model_eligibility_snapshots mes
       JOIN (
         SELECT canonical_model_id, MAX(created_at) AS max_created
         FROM model_eligibility_snapshots
         GROUP BY canonical_model_id
       ) latest ON latest.canonical_model_id = mes.canonical_model_id AND latest.max_created = mes.created_at`,
    )
    .all();
  const reasonMap = new Map<string, Record<string, unknown>>();
  for (const s of latestSnapshots) {
    try {
      reasonMap.set(s.canonical_model_id, JSON.parse(s.reason_json) as Record<string, unknown>);
    } catch {
      reasonMap.set(s.canonical_model_id, {});
    }
  }

  const catalogRows = db
    .prepare<
      [],
      {
        canonical_model_id: string;
        display_name: string;
        provider: string;
        api_model_id: string | null;
        entrant_config_id: string | null;
        capability_status: CapabilityStatus;
        capability_checked_at: string | null;
        capability_error: string | null;
        is_manually_excluded: number;
        is_eligible: number;
        retired_at: string | null;
        updated_at: string;
        ready_video_count: number;
        pending_job_count: number;
        assigned_battles: number;
        completed_battles: number;
      }
    >(
      `SELECT
        mc.canonical_model_id,
        mc.display_name,
        mc.provider,
        mc.api_model_id,
        mc.entrant_config_id,
        mc.capability_status,
        mc.capability_checked_at,
        mc.capability_error,
        mc.is_manually_excluded,
        mc.is_eligible,
        mc.retired_at,
        mc.updated_at,
        (SELECT COUNT(*) FROM video_pool vp WHERE vp.canonical_model_id = mc.canonical_model_id AND vp.is_demo = 0 AND vp.status = 'ready') AS ready_video_count,
        (SELECT COUNT(*) FROM generation_jobs gj WHERE gj.canonical_model_id = mc.canonical_model_id AND gj.is_demo = 0 AND gj.status IN ('queued', 'generating', 'rendering')) AS pending_job_count,
        COALESCE(mes.assigned_battles, 0) AS assigned_battles,
        COALESCE(mes.completed_battles, 0) AS completed_battles
      FROM model_catalog mc
      LEFT JOIN model_exposure_stats mes ON mes.canonical_model_id = mc.canonical_model_id
      ORDER BY mc.is_eligible DESC, mc.display_name ASC`,
    )
    .all();

  const pendingAliasRows = db
    .prepare<
      [],
      {
        id: string;
        source_id: string;
        source_name: string;
        source_type: SourceType;
        external_model_id: string;
        external_display_name: string | null;
        canonical_model_id: string | null;
        match_method: 'manual' | 'exact' | 'normalized';
        review_status: 'approved' | 'pending' | 'rejected';
        notes: string | null;
        updated_at: string;
      }
    >(
      `SELECT
        ma.id, ma.source_id, ms.name AS source_name, ms.source_type,
        ma.external_model_id, ma.external_display_name, ma.canonical_model_id,
        ma.match_method, ma.review_status, ma.notes, ma.updated_at
       FROM model_aliases ma
       JOIN model_sources ms ON ms.id = ma.source_id
       WHERE ma.review_status = 'pending' OR ma.match_method = 'manual'
       ORDER BY CASE WHEN ma.review_status = 'pending' THEN 0 ELSE 1 END, ma.updated_at DESC
       LIMIT 100`,
    )
    .all();

  const syncRunRows = db
    .prepare<
      [],
      {
        id: string;
        source_id: string;
        source_name: string;
        started_at: string;
        completed_at: string | null;
        status: string;
        record_count: number;
        snapshot_hash: string | null;
        error_summary: string | null;
      }
    >(
      `SELECT
        r.id, r.source_id, ms.name AS source_name, r.started_at, r.completed_at,
        r.status, r.record_count, r.snapshot_hash, r.error_summary
       FROM model_sync_runs r
       JOIN model_sources ms ON ms.id = r.source_id
       ORDER BY r.started_at DESC
       LIMIT 25`,
    )
    .all();

  return {
    sources: sourceRows.map((s) => ({
      id: s.id,
      sourceType: s.source_type,
      name: s.name,
      config: JSON.parse(s.config_json) as Record<string, unknown>,
      enabled: s.enabled === 1,
      lastSyncAt: s.last_sync_at,
      lastSuccessAt: s.last_success_at,
      isStale: s.is_stale === 1,
      lastError: s.last_error,
      createdAt: s.created_at,
    })),
    catalog: catalogRows.map((c) => {
      const reason = reasonMap.get(c.canonical_model_id) ?? {};
      return {
        canonicalModelId: c.canonical_model_id,
        displayName: c.display_name,
        provider: c.provider,
        apiModelId: c.api_model_id,
        entrantConfigId: c.entrant_config_id,
        apiCatalogExists: Boolean(reason.apiCatalogModelExists),
        kaggleCandidateExists: Boolean(reason.kaggleCandidateExists),
        aliasApproved: Boolean(reason.aliasMappingApproved),
        capabilityStatus: c.capability_status,
        capabilityCheckedAt: c.capability_checked_at,
        capabilityError: c.capability_error,
        isManuallyExcluded: c.is_manually_excluded === 1,
        isEligible: c.is_eligible === 1,
        eligibilityReason: reason,
        retiredAt: c.retired_at,
        readyVideoCount: c.ready_video_count,
        pendingJobCount: c.pending_job_count,
        assignedBattles: c.assigned_battles,
        completedBattles: c.completed_battles,
        updatedAt: c.updated_at,
      };
    }),
    pendingAliases: pendingAliasRows.map((a) => ({
      id: a.id,
      sourceId: a.source_id,
      sourceName: a.source_name,
      sourceType: a.source_type,
      externalModelId: a.external_model_id,
      externalDisplayName: a.external_display_name,
      canonicalModelId: a.canonical_model_id,
      matchMethod: a.match_method,
      reviewStatus: a.review_status,
      notes: a.notes,
      updatedAt: a.updated_at,
    })),
    recentSyncRuns: syncRunRows.map((r) => ({
      id: r.id,
      sourceId: r.source_id,
      sourceName: r.source_name,
      startedAt: r.started_at,
      completedAt: r.completed_at,
      status: r.status,
      recordCount: r.record_count,
      snapshotHash: r.snapshot_hash,
      errorSummary: r.error_summary,
    })),
  };
}

export function setCatalogModelManualExclusion(
  db: ArenaDatabase,
  canonicalModelId: string,
  excluded: boolean,
): void {
  const existing = db
    .prepare<
      [string],
      {
        canonical_model_id: string;
        capability_status: CapabilityStatus;
        is_eligible: number;
      }
    >(
      'SELECT canonical_model_id, capability_status, is_eligible FROM model_catalog WHERE canonical_model_id = ?',
    )
    .get(canonicalModelId);
  if (!existing) {
    throw new NotFoundError('CATALOG_MODEL_NOT_FOUND', `Model "${canonicalModelId}" not found.`);
  }

  const latestSnap = db
    .prepare<[string], { reason_json: string }>(
      `SELECT reason_json FROM model_eligibility_snapshots
       WHERE canonical_model_id = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(canonicalModelId);

  let nextEligible = !excluded && existing.is_eligible === 1;
  if (latestSnap) {
    const parsed = JSON.parse(latestSnap.reason_json) as EligibilityComponents;
    parsed.manuallyExcluded = excluded;
    nextEligible = evaluateEligibility(parsed);
  }

  const now = nowIso();
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE model_catalog
       SET is_manually_excluded = ?,
           is_eligible = ?,
           retired_at = CASE WHEN ? = 0 AND is_eligible = 1 THEN ? WHEN ? = 1 THEN NULL ELSE retired_at END,
           updated_at = ?
       WHERE canonical_model_id = ?`,
    ).run(excluded ? 1 : 0, nextEligible ? 1 : 0, nextEligible ? 1 : 0, now, nextEligible ? 1 : 0, now, canonicalModelId);

    if (excluded || !nextEligible) {
      db.prepare(
        `UPDATE models SET retired_at = COALESCE(retired_at, ?) WHERE canonical_model_id = ? AND is_demo = 0`,
      ).run(now, canonicalModelId);
    } else {
      db.prepare(
        `UPDATE models SET retired_at = NULL WHERE canonical_model_id = ? AND is_demo = 0`,
      ).run(canonicalModelId);
    }

    recordAdminAudit(db, 'set_model_exclusion', 'model_catalog', canonicalModelId, {
      excluded,
      nextEligible,
    });
  });
  tx();
}

export function getAdminGenerationJobs(
  db: ArenaDatabase,
  statusFilter?: JobStatus,
  limit = 100,
): GenerationJobRecord[] {
  const rows = db
    .prepare<
      [string | null, string | null, number],
      {
        id: string;
        request_key: string;
        canonical_model_id: string;
        model_id: string | null;
        prompt_version: string;
        generation_profile_id: string;
        render_profile_version: string;
        seed: number | null;
        generation_id: string | null;
        status: JobStatus;
        attempt_count: number;
        max_attempts: number;
        next_retry_at: string | null;
        lease_owner: string | null;
        lease_expires_at: string | null;
        heartbeat_at: string | null;
        error_stage: string | null;
        error_category: string | null;
        last_error: string | null;
        created_at: string;
        updated_at: string;
      }
    >(
      `SELECT id, request_key, canonical_model_id, model_id, prompt_version,
              generation_profile_id, render_profile_version, seed, generation_id,
              status, attempt_count, max_attempts, next_retry_at, lease_owner,
              lease_expires_at, heartbeat_at, error_stage, error_category, last_error,
              created_at, updated_at
       FROM generation_jobs
       WHERE (? IS NULL OR status = ?)
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(statusFilter ?? null, statusFilter ?? null, limit);

  return rows.map((r) => ({
    id: r.id,
    requestKey: r.request_key,
    canonicalModelId: r.canonical_model_id,
    modelId: r.model_id,
    promptVersion: r.prompt_version,
    generationProfileId: r.generation_profile_id,
    renderProfileVersion: r.render_profile_version,
    seed: r.seed,
    generationId: r.generation_id,
    status: r.status,
    attemptCount: r.attempt_count,
    maxAttempts: r.max_attempts,
    nextRetryAt: r.next_retry_at,
    leaseOwner: r.lease_owner,
    leaseExpiresAt: r.lease_expires_at,
    heartbeatAt: r.heartbeat_at,
    errorStage: r.error_stage,
    errorCategory: r.error_category,
    lastError: r.last_error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function retryGenerationJob(
  db: ArenaDatabase,
  jobId: string,
): { jobId: string; status: 'queued'; willReuseSource: boolean } {
  const row = db
    .prepare<
      [string],
      {
        id: string;
        status: JobStatus;
        generation_id: string | null;
        source_path: string | null;
      }
    >(
      `SELECT gj.id, gj.status, gj.generation_id, g.source_path
       FROM generation_jobs gj
       LEFT JOIN generations g ON g.id = gj.generation_id
       WHERE gj.id = ?`,
    )
    .get(jobId);

  if (!row) {
    throw new NotFoundError('JOB_NOT_FOUND', `Generation job "${jobId}" not found.`);
  }
  if (row.status === 'ready') {
    throw new BadRequestError('JOB_ALREADY_READY', 'Completed job does not need retry.');
  }

  const now = nowIso();
  const willReuseSource = Boolean(row.generation_id && row.source_path);

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE generation_jobs
       SET status = 'queued',
           next_retry_at = ?,
           lease_owner = NULL,
           lease_expires_at = NULL,
           max_attempts = attempt_count + 2,
           updated_at = ?
       WHERE id = ?`,
    ).run(now, now, jobId);

    recordAdminAudit(db, 'retry_generation_job', 'generation_job', jobId, {
      willReuseSource,
    });
  });
  tx();

  return { jobId, status: 'queued', willReuseSource };
}

export function getAdminPoolStatus(db: ArenaDatabase, config: AppConfig): PoolStatusResponse {
  const runtime = getRuntimePoolConfig(db, config);
  const { todayJobsCreated, todaySpendUsd } = getTodayUsageStats(db);
  const diskFreeBytes = getDiskFreeBytes(config.mediaDir);

  const counts = db
    .prepare<
      [],
      {
        readyVideos: number;
        distinctReadyModels: number;
        eligibleModels: number;
        pendingJobs: number;
        activeJobs: number;
        failedJobs: number;
      }
    >(
      `SELECT
        (SELECT COUNT(*) FROM video_pool WHERE is_demo = 0 AND status = 'ready') AS readyVideos,
        (SELECT COUNT(DISTINCT canonical_model_id) FROM video_pool WHERE is_demo = 0 AND status = 'ready') AS distinctReadyModels,
        (SELECT COUNT(*) FROM model_catalog WHERE is_eligible = 1 AND is_manually_excluded = 0 AND retired_at IS NULL) AS eligibleModels,
        (SELECT COUNT(*) FROM generation_jobs WHERE is_demo = 0 AND status = 'queued') AS pendingJobs,
        (SELECT COUNT(*) FROM generation_jobs WHERE is_demo = 0 AND status IN ('generating', 'rendering')) AS activeJobs,
        (SELECT COUNT(*) FROM generation_jobs WHERE is_demo = 0 AND status = 'failed') AS failedJobs`,
    )
    .get()!;

  const videos = db
    .prepare<
      [],
      {
        id: string;
        videoId: string;
        generationId: string;
        canonicalModelId: string;
        displayName: string | null;
        promptVersion: string;
        renderProfileVersion: string;
        status: VideoPoolStatus;
        durationMs: number;
        width: number;
        height: number;
        fps: number;
        assignedBattleUses: number;
        completedBattleUses: number;
        createdAt: string;
      }
    >(
      `SELECT
        vp.id,
        vp.video_id AS videoId,
        vp.generation_id AS generationId,
        vp.canonical_model_id AS canonicalModelId,
        COALESCE(mc.display_name, m.display_name) AS displayName,
        vp.prompt_version AS promptVersion,
        vp.render_profile_version AS renderProfileVersion,
        vp.status,
        vp.duration_ms AS durationMs,
        vp.width,
        vp.height,
        vp.fps,
        vp.assigned_battle_uses AS assignedBattleUses,
        vp.completed_battle_uses AS completedBattleUses,
        vp.created_at AS createdAt
      FROM video_pool vp
      JOIN videos v ON v.id = vp.video_id
      JOIN generations g ON g.id = vp.generation_id
      JOIN models m ON m.id = g.model_id
      LEFT JOIN model_catalog mc ON mc.canonical_model_id = vp.canonical_model_id
      WHERE vp.is_demo = 0
      ORDER BY vp.created_at DESC
      LIMIT 200`,
    )
    .all();

  const exposureStats = db
    .prepare<
      [],
      {
        canonicalModelId: string;
        displayName: string | null;
        isEligible: number;
        readyVideoCount: number;
        pendingJobCount: number;
        assignedBattles: number;
        completedBattles: number;
        skippedBattles: number;
        abandonedBattles: number;
        recentCompletedBattles: number;
        lastBattleAt: string | null;
      }
    >(
      `SELECT
        COALESCE(mc.canonical_model_id, mes.canonical_model_id) AS canonicalModelId,
        mc.display_name AS displayName,
        COALESCE(mc.is_eligible, 0) AS isEligible,
        (SELECT COUNT(*) FROM video_pool vp WHERE vp.canonical_model_id = COALESCE(mc.canonical_model_id, mes.canonical_model_id) AND vp.is_demo = 0 AND vp.status = 'ready') AS readyVideoCount,
        (SELECT COUNT(*) FROM generation_jobs gj WHERE gj.canonical_model_id = COALESCE(mc.canonical_model_id, mes.canonical_model_id) AND gj.is_demo = 0 AND gj.status IN ('queued', 'generating', 'rendering')) AS pendingJobCount,
        COALESCE(mes.assigned_battles, 0) AS assignedBattles,
        COALESCE(mes.completed_battles, 0) AS completedBattles,
        COALESCE(mes.skipped_battles, 0) AS skippedBattles,
        COALESCE(mes.abandoned_battles, 0) AS abandonedBattles,
        COALESCE(mes.recent_completed_battles, 0) AS recentCompletedBattles,
        mes.last_battle_at AS lastBattleAt
      FROM model_exposure_stats mes
      LEFT JOIN model_catalog mc ON mc.canonical_model_id = mes.canonical_model_id
      ORDER BY completedBattles ASC, canonicalModelId ASC`,
    )
    .all();

  return {
    config: {
      initialPoolSize: runtime.initialPoolSize,
      targetPoolSize: runtime.targetPoolSize,
      softPoolCap: runtime.softPoolCap,
      newVideosPerBattle: runtime.newVideosPerBattle,
      globalRenderConcurrency: runtime.globalRenderConcurrency,
      perModelGenerationConcurrency: runtime.perModelGenerationConcurrency,
      maxGenerationRetries: runtime.maxGenerationRetries,
      maxPendingJobs: runtime.maxPendingJobs,
      minimumModelBattles: runtime.minimumModelBattles,
      dailyJobLimit: runtime.dailyJobLimit,
      dailyBudgetUsd: runtime.dailyBudgetUsd,
      generationPaused: runtime.generationPaused,
    },
    summary: {
      ...counts,
      todayJobsCreated,
      todaySpendUsd,
      diskFreeBytes,
      diskLowWarning:
        diskFreeBytes !== null && diskFreeBytes < config.lowDiskThresholdBytes,
    },
    videos,
    exposureStats: exposureStats.map((e) => ({
      ...e,
      isEligible: e.isEligible === 1,
    })),
  };
}

export function getAdminSamplingAudit(db: ArenaDatabase, limit = 100): SamplingAuditResponse {
  const totalRow = db
    .prepare<[], { cnt: number }>('SELECT COUNT(*) AS cnt FROM sampling_decisions')
    .get()!;

  const rows = db
    .prepare<
      [number],
      {
        id: string;
        battle_id: string;
        policy_version: string;
        model_a_weight: number;
        model_b_weight: number;
        pair_repeat_count: number;
        prng_seed: number | null;
        decision_json: string;
        created_at: string;
      }
    >(
      `SELECT id, battle_id, policy_version, model_a_weight, model_b_weight,
              pair_repeat_count, prng_seed, decision_json, created_at
       FROM sampling_decisions
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(limit);

  return {
    policyVersion: SAMPLING_POLICY_VERSION,
    totalRecordedDecisions: totalRow.cnt,
    decisions: rows.map((r) => ({
      id: r.id,
      battleId: r.battle_id,
      policyVersion: r.policy_version,
      modelAWeight: r.model_a_weight,
      modelBWeight: r.model_b_weight,
      pairRepeatCount: r.pair_repeat_count,
      prngSeed: r.prng_seed,
      decision: JSON.parse(r.decision_json) as Record<string, unknown>,
      createdAt: r.created_at,
    })),
  };
}
