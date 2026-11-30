import crypto from 'node:crypto';
import {
  calculateEloUpdate,
  makeCanonicalPairKey,
  selectBattlePair,
  type BattlePayload,
  type DatasetScope,
  type NextBattleResponse,
  type PoolNotReadyResponse,
  type SamplingModelCandidate,
  type SkipBattleRequest,
  type SkipBattleResponse,
  type SubmitVoteRequest,
  type SubmitVoteResponse,
  type VoteChoice,
} from '@hma/shared';
import type { AppConfig } from '../config.js';
import { initializeModelRatingRow, type ArenaDatabase } from '../db/connection.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from '../errors.js';
import { hashVoterToken } from '../utils/crypto.js';
import { createUlid, nowIso } from '../utils/id.js';
import { getRuntimePoolConfig } from './pool/pool-config.js';
import { evaluateAndEnqueueReplenishment } from './pool/scheduler-service.js';

interface PoolCandidateRow {
  poolId: string;
  videoId: string;
  videoPath: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  assignedBattleUses: number;
  completedBattleUses: number;
  modelId: string;
  canonicalModelId: string;
  promptId: string;
  promptVersion: string;
  promptTitle: string;
  elo: number;
  completedBattles: number;
  assignedBattles: number;
  firstEligibleAt: string | null;
}

interface BattleJoinedRow {
  battleId: string;
  promptId: string;
  promptVersion: string;
  promptTitle: string;
  status: 'open' | 'voted' | 'skipped' | 'disabled';
  isDemo: number;
  createdAt: string;
  completedAt: string | null;
  videoAId: string;
  videoAPath: string;
  videoADurationMs: number;
  videoAWidth: number;
  videoAHeight: number;
  videoAFps: number;
  videoBId: string;
  videoBPath: string;
  videoBDurationMs: number;
  videoBWidth: number;
  videoBHeight: number;
  videoBFps: number;
  modelAId: string;
  canonicalModelAId: string;
  modelADisplayName: string;
  modelAProvider: string;
  modelAProviderModelId: string;
  modelAVersion: string | null;
  modelBId: string;
  canonicalModelBId: string;
  modelBDisplayName: string;
  modelBProvider: string;
  modelBProviderModelId: string;
  modelBVersion: string | null;
}

interface ExistingVoteRow {
  id: string;
  battle_id: string;
  choice: VoteChoice;
  is_demo: number;
}

export function buildVideoPublicUrl(config: AppConfig, videoPath: string): string {
  const normalized = videoPath.replace(/^\/+/, '');
  return `${config.videoBaseUrl}/${normalized}`;
}

function queryGlobalPoolCounts(
  db: ArenaDatabase,
  isDemoInt: number,
): {
  officialVotes: number;
  demoVotes: number;
  demoVideos: number;
  pendingJobs: number;
  poolReadyCount: number;
  activeModels: number;
} {
  const row = db
    .prepare<
      [],
      {
        officialVotes: number;
        demoVotes: number;
        demoVideos: number;
        pendingJobs: number;
      }
    >(
      `SELECT
        (SELECT COUNT(*) FROM votes WHERE is_demo = 0) AS officialVotes,
        (SELECT COUNT(*) FROM votes WHERE is_demo = 1) AS demoVotes,
        (SELECT COUNT(*) FROM video_pool vp
          JOIN videos v ON v.id = vp.video_id
          JOIN generations g ON g.id = v.generation_id
          JOIN models m ON m.id = g.model_id
          WHERE vp.is_demo = 1 AND vp.status = 'ready' AND v.is_eligible = 1 AND m.is_active = 1) AS demoVideos,
        (SELECT COUNT(*) FROM generation_jobs WHERE is_demo = 0 AND status IN ('queued', 'generating', 'rendering')) AS pendingJobs`,
    )
    .get()!;

  const readyRow = db
    .prepare<[number], { readyCount: number; modelCount: number }>(
      `SELECT
        COUNT(*) AS readyCount,
        COUNT(DISTINCT vp.canonical_model_id) AS modelCount
       FROM video_pool vp
       JOIN videos v ON v.id = vp.video_id
       JOIN generations g ON g.id = v.generation_id
       JOIN models m ON m.id = g.model_id
       JOIN prompts p ON p.id = g.prompt_id
       LEFT JOIN model_catalog mc ON mc.canonical_model_id = vp.canonical_model_id
       WHERE vp.is_demo = ?
         AND vp.status = 'ready'
         AND v.is_eligible = 1
         AND m.is_active = 1
         AND m.retired_at IS NULL
         AND p.is_active = 1
         AND (vp.is_demo = 1 OR mc.canonical_model_id IS NULL OR (mc.is_eligible = 1 AND mc.is_manually_excluded = 0 AND mc.retired_at IS NULL))`,
    )
    .get(isDemoInt)!;

  return {
    officialVotes: row.officialVotes,
    demoVotes: row.demoVotes,
    demoVideos: row.demoVideos,
    pendingJobs: row.pendingJobs,
    poolReadyCount: readyRow.readyCount,
    activeModels: readyRow.modelCount,
  };
}

function loadBattleRow(db: ArenaDatabase, battleId: string): BattleJoinedRow | undefined {
  return db
    .prepare<[string], BattleJoinedRow>(
      `SELECT
        b.id AS battleId,
        b.prompt_id AS promptId,
        p.version AS promptVersion,
        p.title AS promptTitle,
        b.status AS status,
        b.is_demo AS isDemo,
        b.created_at AS createdAt,
        b.completed_at AS completedAt,
        b.video_a_id AS videoAId,
        va.video_path AS videoAPath,
        va.duration_ms AS videoADurationMs,
        va.width AS videoAWidth,
        va.height AS videoAHeight,
        va.fps AS videoAFps,
        b.video_b_id AS videoBId,
        vb.video_path AS videoBPath,
        vb.duration_ms AS videoBDurationMs,
        vb.width AS videoBWidth,
        vb.height AS videoBHeight,
        vb.fps AS videoBFps,
        ma.id AS modelAId,
        COALESCE(b.canonical_model_a_id, ma.canonical_model_id, ma.provider_model_id) AS canonicalModelAId,
        ma.display_name AS modelADisplayName,
        ma.provider AS modelAProvider,
        ma.provider_model_id AS modelAProviderModelId,
        ma.model_version AS modelAVersion,
        mb.id AS modelBId,
        COALESCE(b.canonical_model_b_id, mb.canonical_model_id, mb.provider_model_id) AS canonicalModelBId,
        mb.display_name AS modelBDisplayName,
        mb.provider AS modelBProvider,
        mb.provider_model_id AS modelBProviderModelId,
        mb.model_version AS modelBVersion
      FROM battles b
      JOIN prompts p ON p.id = b.prompt_id
      JOIN videos va ON va.id = b.video_a_id
      JOIN generations ga ON ga.id = va.generation_id
      JOIN models ma ON ma.id = ga.model_id
      JOIN videos vb ON vb.id = b.video_b_id
      JOIN generations gb ON gb.id = vb.generation_id
      JOIN models mb ON mb.id = gb.model_id
      WHERE b.id = ?`,
    )
    .get(battleId);
}

function formatBattlePayload(
  db: ArenaDatabase,
  config: AppConfig,
  battle: BattleJoinedRow,
): BattlePayload {
  const runtime = getRuntimePoolConfig(db, config);
  const counts = queryGlobalPoolCounts(db, battle.isDemo);
  let votePayload: SubmitVoteResponse | null = null;

  if (battle.status === 'voted') {
    const voteRow = db
      .prepare<[string], ExistingVoteRow>(
        'SELECT id, battle_id, choice, is_demo FROM votes WHERE battle_id = ?',
      )
      .get(battle.battleId);
    if (voteRow) {
      votePayload = buildVoteResponse(db, config, battle, voteRow.id, voteRow.choice, false);
    }
  }

  return {
    battleId: battle.battleId,
    status: battle.status === 'open' ? 'ready' : battle.status,
    promptVersion: battle.promptVersion,
    promptTitle: battle.promptTitle,
    createdAt: battle.createdAt,
    completedAt: battle.completedAt,
    isDemo: battle.isDemo === 1,
    videos: {
      A: {
        videoUrl: buildVideoPublicUrl(config, battle.videoAPath),
        durationMs: battle.videoADurationMs,
        width: battle.videoAWidth,
        height: battle.videoAHeight,
        fps: battle.videoAFps,
        isDemo: battle.isDemo === 1,
      },
      B: {
        videoUrl: buildVideoPublicUrl(config, battle.videoBPath),
        durationMs: battle.videoBDurationMs,
        width: battle.videoBWidth,
        height: battle.videoBHeight,
        fps: battle.videoBFps,
        isDemo: battle.isDemo === 1,
      },
    },
    ...(votePayload ? { vote: votePayload } : {}),
    meta: {
      poolReadyCount: counts.poolReadyCount,
      initialPoolSize: runtime.initialPoolSize,
      activeModels: counts.activeModels,
      totalOfficialVotes: counts.officialVotes,
      totalDemoVotes: counts.demoVotes,
      demoAvailable: config.allowDemoMode && counts.demoVideos >= 2,
    },
  };
}

/**
 * Atomically selects two distinct models from the ready pool, creates a Battle,
 * records sampling audit metadata, updates assigned-use counters, and enqueues
 * at most one replenishment generation job in the same SQLite transaction.
 */
export function createBattle(
  db: ArenaDatabase,
  config: AppConfig,
  options: {
    scope: DatasetScope;
    idempotencyKey?: string;
    voterToken?: string;
    triggerReplenishment?: boolean;
  },
): { battle: BattlePayload; created: boolean } {
  const isDemoInt = options.scope === 'demo' ? 1 : 0;
  if (options.scope === 'demo' && !config.allowDemoMode) {
    throw new ForbiddenError('DEMO_DISABLED', 'Demo mode is disabled on this server.');
  }

  const tx = db.transaction((): { battle: BattlePayload; created: boolean } => {
    const cleanIdempotency = options.idempotencyKey?.trim();
    if (cleanIdempotency) {
      const existingByKey = db
        .prepare<[string], { id: string }>('SELECT id FROM battles WHERE idempotency_key = ?')
        .get(cleanIdempotency);
      if (existingByKey) {
        const loaded = loadBattleRow(db, existingByKey.id);
        if (loaded) {
          return { battle: formatBattlePayload(db, config, loaded), created: false };
        }
      }
    }

    const runtime = getRuntimePoolConfig(db, config);
    const rows = db
      .prepare<[number, string], PoolCandidateRow>(
        `SELECT
          vp.id AS poolId,
          vp.video_id AS videoId,
          vp.file_path AS videoPath,
          vp.duration_ms AS durationMs,
          vp.width AS width,
          vp.height AS height,
          vp.fps AS fps,
          vp.assigned_battle_uses AS assignedBattleUses,
          vp.completed_battle_uses AS completedBattleUses,
          m.id AS modelId,
          vp.canonical_model_id AS canonicalModelId,
          p.id AS promptId,
          p.version AS promptVersion,
          p.title AS promptTitle,
          COALESCE(mr.rating, 1000) AS elo,
          COALESCE(mes.completed_battles, mr.scored_matches, 0) AS completedBattles,
          COALESCE(mes.assigned_battles, 0) AS assignedBattles,
          mc.first_eligible_at AS firstEligibleAt
        FROM video_pool vp
        JOIN videos v ON v.id = vp.video_id
        JOIN generations g ON g.id = vp.generation_id
        JOIN models m ON m.id = g.model_id
        JOIN prompts p ON p.id = g.prompt_id
        LEFT JOIN model_ratings mr ON mr.model_id = m.id
        LEFT JOIN model_exposure_stats mes ON mes.canonical_model_id = vp.canonical_model_id
        LEFT JOIN model_catalog mc ON mc.canonical_model_id = vp.canonical_model_id
        WHERE vp.status = 'ready'
          AND vp.is_demo = ?
          AND v.is_eligible = 1
          AND m.is_demo = vp.is_demo
          AND m.is_active = 1
          AND m.retired_at IS NULL
          AND p.is_active = 1
          AND (vp.is_demo = 1 OR vp.render_profile_version = ?)
          AND (vp.is_demo = 1 OR mc.canonical_model_id IS NULL OR (mc.is_eligible = 1 AND mc.is_manually_excluded = 0 AND mc.retired_at IS NULL))
        ORDER BY p.created_at DESC, vp.created_at ASC`,
      )
      .all(isDemoInt, config.renderProfileVersion);

    const byPrompt = new Map<string, PoolCandidateRow[]>();
    for (const row of rows) {
      const list = byPrompt.get(row.promptId) ?? [];
      list.push(row);
      byPrompt.set(row.promptId, list);
    }

    const requiredVideos = options.scope === 'real' ? runtime.initialPoolSize : 2;
    const eligiblePrompts = [...byPrompt.entries()].filter(([, promptRows]) => {
      const distinctModels = new Set(promptRows.map((r) => r.canonicalModelId));
      return distinctModels.size >= 2 && promptRows.length >= requiredVideos;
    });

    if (eligiblePrompts.length === 0) {
      const counts = queryGlobalPoolCounts(db, isDemoInt);
      const distinctAll = new Set(rows.map((r) => r.canonicalModelId)).size;
      const details: PoolNotReadyResponse = {
        error: 'pool_not_ready',
        message:
          options.scope === 'real'
            ? `A new battle is not available yet (${rows.length}/${requiredVideos} ready videos across ${distinctAll} eligible models).`
            : 'Demo sandbox pool does not have two distinct model videos seeded yet.',
        retryAfterSeconds: 15,
        scope: options.scope,
        meta: {
          readyVideos: rows.length,
          requiredVideos,
          distinctReadyModels: distinctAll,
          requiredDistinctModels: 2,
          pendingJobs: counts.pendingJobs,
          activeModels: distinctAll,
          totalOfficialVotes: counts.officialVotes,
          totalDemoVotes: counts.demoVotes,
          demoAvailable: config.allowDemoMode && counts.demoVideos >= 2,
        },
      };
      throw new ServiceUnavailableError('pool_not_ready', details.message, 15, details);
    }

    const chosenPromptEntry =
      eligiblePrompts[crypto.randomInt(0, eligiblePrompts.length)] ?? eligiblePrompts[0]!;
    const [promptId, promptRows] = chosenPromptEntry;
    const promptVersion = promptRows[0]!.promptVersion;

    // Group videos by canonicalModelId for model-level fair sampling
    const byModel = new Map<string, SamplingModelCandidate>();
    for (const row of promptRows) {
      let modelEntry = byModel.get(row.canonicalModelId);
      if (!modelEntry) {
        modelEntry = {
          canonicalModelId: row.canonicalModelId,
          modelId: row.modelId,
          elo: row.elo,
          completedBattles: row.completedBattles,
          assignedBattles: row.assignedBattles,
          isNewcomer: row.completedBattles < runtime.newcomerBonusBattles,
          videos: [],
        };
        byModel.set(row.canonicalModelId, modelEntry);
      }
      modelEntry.videos.push({
        videoId: row.videoId,
        poolId: row.poolId,
        videoPath: row.videoPath,
        durationMs: row.durationMs,
        width: row.width,
        height: row.height,
        fps: row.fps,
        completedBattleUses: row.completedBattleUses,
        assignedBattleUses: row.assignedBattleUses,
      });
    }

    // Load historical pair completed counts for repeat penalty
    const pairCompletedCounts = new Map<string, number>();
    const pairRows = db
      .prepare<
        [number, string],
        { cA: string | null; cB: string | null; cnt: number }
      >(
        `SELECT canonical_model_a_id AS cA, canonical_model_b_id AS cB, COUNT(*) AS cnt
         FROM battles
         WHERE is_demo = ? AND prompt_id = ? AND status = 'voted'
           AND canonical_model_a_id IS NOT NULL AND canonical_model_b_id IS NOT NULL
         GROUP BY canonical_model_a_id, canonical_model_b_id`,
      )
      .all(isDemoInt, promptId);

    for (const pr of pairRows) {
      if (!pr.cA || !pr.cB) continue;
      const key = makeCanonicalPairKey(pr.cA, pr.cB);
      pairCompletedCounts.set(key, (pairCompletedCounts.get(key) ?? 0) + pr.cnt);
    }

    const voterSeenPairKeys = new Set<string>();
    if (options.voterToken && options.voterToken.trim().length >= 8) {
      const voterHash = hashVoterToken(options.voterToken.trim(), config.voterHashSalt);
      const seenRows = db
        .prepare<[string, string, number], { cA: string | null; cB: string | null }>(
          `SELECT b.canonical_model_a_id AS cA, b.canonical_model_b_id AS cB
           FROM battles b
           LEFT JOIN votes v ON v.battle_id = b.id
           LEFT JOIN skip_events s ON s.battle_id = b.id
           WHERE (v.voter_token_hash = ? OR s.voter_token_hash = ?)
             AND b.is_demo = ?
           ORDER BY b.created_at DESC
           LIMIT 30`,
        )
        .all(voterHash, voterHash, isDemoInt);
      for (const sr of seenRows) {
        if (sr.cA && sr.cB) {
          voterSeenPairKeys.add(makeCanonicalPairKey(sr.cA, sr.cB));
        }
      }
    }

    const prngSeed = crypto.randomInt(1, 0x7fffffff);
    const plan = selectBattlePair([...byModel.values()], {
      targetBattles: runtime.minimumModelBattles,
      newcomerBonusBattles: runtime.newcomerBonusBattles,
      eloScale: runtime.eloExplorationScale,
      maxEloExplorationFactor: runtime.maxEloExplorationFactor,
      prngSeed,
      pairCompletedCounts,
      voterSeenPairKeys,
    });

    const battleId = createUlid();
    const createdAt = nowIso();

    db.prepare(
      `INSERT INTO battles (
        id, prompt_id, video_a_id, video_b_id, model_a_id, model_b_id,
        canonical_model_a_id, canonical_model_b_id, sampling_policy_version,
        idempotency_key, status, is_demo, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    ).run(
      battleId,
      promptId,
      plan.videoA.videoId,
      plan.videoB.videoId,
      plan.modelA.modelId,
      plan.modelB.modelId,
      plan.modelA.canonicalModelId,
      plan.modelB.canonicalModelId,
      plan.policyVersion,
      cleanIdempotency ?? null,
      isDemoInt,
      createdAt,
    );

    const incPoolAssigned = db.prepare(
      'UPDATE video_pool SET assigned_battle_uses = assigned_battle_uses + 1 WHERE id = ?',
    );
    incPoolAssigned.run(plan.videoA.poolId);
    incPoolAssigned.run(plan.videoB.poolId);

    const incModelAssigned = db.prepare(
      `INSERT INTO model_exposure_stats (
        canonical_model_id, assigned_battles, updated_at
      ) VALUES (?, 1, ?)
      ON CONFLICT(canonical_model_id) DO UPDATE SET
        assigned_battles = assigned_battles + 1,
        updated_at = excluded.updated_at`,
    );
    if (isDemoInt === 0) {
      incModelAssigned.run(plan.modelA.canonicalModelId, createdAt);
      incModelAssigned.run(plan.modelB.canonicalModelId, createdAt);
    }

    db.prepare(
      `INSERT INTO sampling_decisions (
        id, battle_id, policy_version, model_a_weight, model_b_weight,
        pair_repeat_count, prng_seed, decision_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      createUlid(),
      battleId,
      plan.policyVersion,
      plan.modelAWeight.totalWeight,
      plan.modelBWeight.totalWeight,
      plan.pairRepeatCount,
      plan.prngSeed,
      JSON.stringify({
        selectionReason: plan.selectionReason,
        swapped: plan.swapped,
        pairWeight: plan.pairWeight,
        eloExploration: plan.eloExploration,
        modelAWeightBreakdown: plan.modelAWeight,
        modelBWeightBreakdown: plan.modelBWeight,
        canonicalModelAId: plan.modelA.canonicalModelId,
        canonicalModelBId: plan.modelB.canonicalModelId,
      }),
      createdAt,
    );

    // Outbox replenishment inside the Battle creation transaction (§2.2 & §6)
    if (options.scope === 'real' && options.triggerReplenishment !== false) {
      evaluateAndEnqueueReplenishment(db, config, {
        promptId,
        promptVersion,
        triggerBattleId: battleId,
        maxToEnqueue: runtime.newVideosPerBattle,
      });
    }

    const loaded = loadBattleRow(db, battleId)!;
    return { battle: formatBattlePayload(db, config, loaded), created: true };
  });

  return tx();
}

export function getBattleById(
  db: ArenaDatabase,
  config: AppConfig,
  battleId: string,
): BattlePayload {
  const row = loadBattleRow(db, battleId);
  if (!row) {
    throw new NotFoundError('BATTLE_NOT_FOUND', `Battle "${battleId}" was not found.`);
  }
  if (row.isDemo === 1 && !config.allowDemoMode) {
    throw new ForbiddenError('DEMO_DISABLED', 'Demo mode is disabled on this server.');
  }
  return formatBattlePayload(db, config, row);
}

/**
 * Legacy compatibility endpoint for GET /api/v1/battles/next.
 * Note: does NOT enqueue replenishment generation jobs because GET requests
 * must not trigger LLM/render consumption (§2.2).
 */
export function pickNextBattle(
  db: ArenaDatabase,
  config: AppConfig,
  options: { scope: DatasetScope; voterToken?: string },
): NextBattleResponse {
  try {
    const { battle } = createBattle(db, config, {
      scope: options.scope,
      voterToken: options.voterToken,
      triggerReplenishment: false,
    });
    const row = loadBattleRow(db, battle.battleId)!;

    return {
      battle: {
        id: battle.battleId,
        promptVersion: battle.promptVersion,
        promptTitle: battle.promptTitle,
        createdAt: battle.createdAt,
        isDemo: battle.isDemo,
        videoA: {
          id: row.videoAId,
          url: battle.videos.A.videoUrl,
          durationMs: battle.videos.A.durationMs,
          width: battle.videos.A.width,
          height: battle.videos.A.height,
          fps: battle.videos.A.fps,
          isDemo: battle.isDemo,
        },
        videoB: {
          id: row.videoBId,
          url: battle.videos.B.videoUrl,
          durationMs: battle.videos.B.durationMs,
          width: battle.videos.B.width,
          height: battle.videos.B.height,
          fps: battle.videos.B.fps,
          isDemo: battle.isDemo,
        },
      },
      emptyReason: null,
      scope: options.scope,
      meta: {
        eligibleVideos: battle.meta.poolReadyCount,
        activeModels: battle.meta.activeModels,
        totalOfficialVotes: battle.meta.totalOfficialVotes,
        totalDemoVotes: battle.meta.totalDemoVotes,
        demoAvailable: battle.meta.demoAvailable,
      },
    };
  } catch (err) {
    if (err instanceof ServiceUnavailableError && err.code === 'pool_not_ready') {
      const details = err.details as PoolNotReadyResponse;
      return {
        battle: null,
        emptyReason: details.message,
        scope: options.scope,
        meta: {
          eligibleVideos: details.meta.readyVideos,
          activeModels: details.meta.activeModels,
          totalOfficialVotes: details.meta.totalOfficialVotes,
          totalDemoVotes: details.meta.totalDemoVotes,
          demoAvailable: details.meta.demoAvailable,
        },
      };
    }
    throw err;
  }
}

export function submitBattleVote(
  db: ArenaDatabase,
  config: AppConfig,
  battleId: string,
  input: SubmitVoteRequest,
): SubmitVoteResponse {
  const voterHash = hashVoterToken(input.voterToken, config.voterHashSalt);

  const tx = db.transaction((): SubmitVoteResponse => {
    const existingByIdempotency = db
      .prepare<[string], ExistingVoteRow>(
        'SELECT id, battle_id, choice, is_demo FROM votes WHERE idempotency_key = ?',
      )
      .get(input.idempotencyKey);

    const battle = loadBattleRow(db, battleId);

    if (existingByIdempotency) {
      if (existingByIdempotency.battle_id !== battleId) {
        throw new ConflictError(
          'IDEMPOTENCY_KEY_CONFLICT',
          'This idempotencyKey was already used for a different battle.',
        );
      }
      if (!battle) {
        throw new NotFoundError('BATTLE_NOT_FOUND', 'Battle not found.');
      }
      return buildVoteResponse(
        db,
        config,
        battle,
        existingByIdempotency.id,
        existingByIdempotency.choice,
        true,
      );
    }

    if (!battle) {
      throw new NotFoundError('BATTLE_NOT_FOUND', `Battle "${battleId}" was not found.`);
    }

    if (battle.isDemo === 1 && !config.allowDemoMode) {
      throw new ForbiddenError('DEMO_DISABLED', 'Demo mode is disabled on this server.');
    }

    if (battle.status !== 'open') {
      throw new ConflictError(
        'BATTLE_ALREADY_CLOSED',
        `Battle "${battleId}" is already ${battle.status} and cannot accept a new vote.`,
      );
    }

    if (battle.modelAId === battle.modelBId) {
      throw new ConflictError(
        'SAME_MODEL_BATTLE',
        'A battle cannot compare two videos from the same model.',
      );
    }

    const existingVoteForBattle = db
      .prepare<[string], { id: string }>('SELECT id FROM votes WHERE battle_id = ?')
      .get(battleId);
    if (existingVoteForBattle) {
      throw new ConflictError('BATTLE_ALREADY_VOTED', 'This battle already has a recorded vote.');
    }

    const voteId = createUlid();
    const createdAt = nowIso();
    const isDemoBool = battle.isDemo === 1;

    initializeModelRatingRow(db, battle.modelAId, config.eloInitialRating, isDemoBool);
    initializeModelRatingRow(db, battle.modelBId, config.eloInitialRating, isDemoBool);

    const ratingRowA = db
      .prepare<[string], { rating: number }>('SELECT rating FROM model_ratings WHERE model_id = ?')
      .get(battle.modelAId)!;
    const ratingRowB = db
      .prepare<[string], { rating: number }>('SELECT rating FROM model_ratings WHERE model_id = ?')
      .get(battle.modelBId)!;

    const eloResult = calculateEloUpdate(
      ratingRowA.rating,
      ratingRowB.rating,
      input.choice,
      config.eloKFactor,
    );

    db.prepare(
      `INSERT INTO votes (id, battle_id, voter_token_hash, idempotency_key, choice, is_demo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      voteId,
      battleId,
      voterHash,
      input.idempotencyKey,
      input.choice,
      battle.isDemo,
      createdAt,
    );

    db.prepare(`UPDATE battles SET status = 'voted', completed_at = ? WHERE id = ?`).run(
      createdAt,
      battleId,
    );

    // Update video_pool completed uses and model_exposure_stats (all 4 vote choices count as completed exposure)
    const incVideoCompleted = db.prepare(
      'UPDATE video_pool SET completed_battle_uses = completed_battle_uses + 1 WHERE video_id = ?',
    );
    incVideoCompleted.run(battle.videoAId);
    incVideoCompleted.run(battle.videoBId);

    if (!isDemoBool) {
      const incModelCompleted = db.prepare(
        `INSERT INTO model_exposure_stats (
          canonical_model_id, completed_battles, recent_completed_battles, last_battle_at, updated_at
        ) VALUES (?, 1, 1, ?, ?)
        ON CONFLICT(canonical_model_id) DO UPDATE SET
          completed_battles = completed_battles + 1,
          recent_completed_battles = recent_completed_battles + 1,
          last_battle_at = excluded.last_battle_at,
          updated_at = excluded.updated_at`,
      );
      incModelCompleted.run(battle.canonicalModelAId, createdAt, createdAt);
      incModelCompleted.run(battle.canonicalModelBId, createdAt, createdAt);
    }

    if (eloResult.changed) {
      const insertEvent = db.prepare(
        `INSERT INTO rating_events (
          id, vote_id, model_id, rating_before, rating_after, delta, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      insertEvent.run(
        createUlid(),
        voteId,
        battle.modelAId,
        eloResult.ratingBeforeA,
        eloResult.ratingAfterA,
        eloResult.deltaA,
        battle.isDemo,
        createdAt,
      );
      insertEvent.run(
        createUlid(),
        voteId,
        battle.modelBId,
        eloResult.ratingBeforeB,
        eloResult.ratingAfterB,
        eloResult.deltaB,
        battle.isDemo,
        createdAt,
      );

      const incWinA = input.choice === 'A_WIN' ? 1 : 0;
      const incLossA = input.choice === 'B_WIN' ? 1 : 0;
      const incTieA = input.choice === 'TIE' ? 1 : 0;

      const incWinB = input.choice === 'B_WIN' ? 1 : 0;
      const incLossB = input.choice === 'A_WIN' ? 1 : 0;
      const incTieB = input.choice === 'TIE' ? 1 : 0;

      const updateRating = db.prepare(
        `UPDATE model_ratings
         SET rating = ?,
             wins = wins + ?,
             losses = losses + ?,
             ties = ties + ?,
             scored_matches = scored_matches + 1,
             last_battle_at = ?,
             updated_at = ?
         WHERE model_id = ?`,
      );

      updateRating.run(
        eloResult.ratingAfterA,
        incWinA,
        incLossA,
        incTieA,
        createdAt,
        createdAt,
        battle.modelAId,
      );
      updateRating.run(
        eloResult.ratingAfterB,
        incWinB,
        incLossB,
        incTieB,
        createdAt,
        createdAt,
        battle.modelBId,
      );
    } else {
      const updateBothBad = db.prepare(
        `UPDATE model_ratings
         SET both_bad_count = both_bad_count + 1,
             last_battle_at = ?,
             updated_at = ?
         WHERE model_id = ?`,
      );
      updateBothBad.run(createdAt, createdAt, battle.modelAId);
      updateBothBad.run(createdAt, createdAt, battle.modelBId);
    }

    return buildVoteResponse(db, config, battle, voteId, input.choice, false);
  });

  return tx();
}

function buildVoteResponse(
  db: ArenaDatabase,
  config: AppConfig,
  battle: BattleJoinedRow,
  voteId: string,
  choice: VoteChoice,
  duplicate: boolean,
): SubmitVoteResponse {
  const isDemo = battle.isDemo === 1;
  const eloUpdated = choice !== 'BOTH_BAD';

  if (!config.revealAfterVote) {
    return {
      accepted: true,
      duplicate,
      battleId: battle.battleId,
      choice,
      isDemo,
      eloUpdated,
      reveal: null,
    };
  }

  const ratings = db
    .prepare<[string, string], { model_id: string; rating: number }>(
      'SELECT model_id, rating FROM model_ratings WHERE model_id IN (?, ?)',
    )
    .all(battle.modelAId, battle.modelBId);

  const events = db
    .prepare<[string], { model_id: string; delta: number; rating_after: number }>(
      'SELECT model_id, delta, rating_after FROM rating_events WHERE vote_id = ?',
    )
    .all(voteId);

  const ratingMap = new Map(ratings.map((r) => [r.model_id, r.rating]));
  const eventMap = new Map(events.map((e) => [e.model_id, e]));

  const eventA = eventMap.get(battle.modelAId);
  const eventB = eventMap.get(battle.modelBId);

  return {
    accepted: true,
    duplicate,
    battleId: battle.battleId,
    choice,
    isDemo,
    eloUpdated,
    reveal: {
      modelA: {
        id: battle.modelAId,
        displayName: battle.modelADisplayName,
        provider: battle.modelAProvider,
        providerModelId: battle.modelAProviderModelId,
        modelVersion: battle.modelAVersion,
        isDemo,
      },
      modelB: {
        id: battle.modelBId,
        displayName: battle.modelBDisplayName,
        provider: battle.modelBProvider,
        providerModelId: battle.modelBProviderModelId,
        modelVersion: battle.modelBVersion,
        isDemo,
      },
      deltaA: eventA?.delta ?? 0,
      deltaB: eventB?.delta ?? 0,
      ratingAfterA:
        eventA?.rating_after ?? ratingMap.get(battle.modelAId) ?? config.eloInitialRating,
      ratingAfterB:
        eventB?.rating_after ?? ratingMap.get(battle.modelBId) ?? config.eloInitialRating,
    },
  };
}

export function skipBattle(
  db: ArenaDatabase,
  config: AppConfig,
  battleId: string,
  input: SkipBattleRequest,
): SkipBattleResponse {
  const voterHash = hashVoterToken(input.voterToken, config.voterHashSalt);

  const tx = db.transaction((): SkipBattleResponse => {
    const battle = db
      .prepare<
        [string],
        {
          id: string;
          status: string;
          is_demo: number;
          canonical_model_a_id: string | null;
          canonical_model_b_id: string | null;
        }
      >(
        `SELECT id, status, is_demo, canonical_model_a_id, canonical_model_b_id
         FROM battles WHERE id = ?`,
      )
      .get(battleId);

    if (!battle) {
      throw new NotFoundError('BATTLE_NOT_FOUND', `Battle "${battleId}" was not found.`);
    }

    if (battle.is_demo === 1 && !config.allowDemoMode) {
      throw new ForbiddenError('DEMO_DISABLED', 'Demo mode is disabled on this server.');
    }

    if (battle.status === 'skipped') {
      return { skipped: true, battleId };
    }

    if (battle.status !== 'open') {
      throw new ConflictError(
        'BATTLE_ALREADY_CLOSED',
        `Battle "${battleId}" is already ${battle.status} and cannot be skipped.`,
      );
    }

    const now = nowIso();
    db.prepare(`UPDATE battles SET status = 'skipped', completed_at = ? WHERE id = ?`).run(
      now,
      battleId,
    );

    if (config.recordSkipEvents) {
      db.prepare(
        `INSERT OR IGNORE INTO skip_events (id, battle_id, voter_token_hash, reason, is_demo, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(createUlid(), battleId, voterHash, input.reason ?? null, battle.is_demo, now);
    }

    // Track skipped_battles separately; skip never increments completed_battles (§5.2 & §9)
    if (battle.is_demo === 0) {
      const incSkipped = db.prepare(
        `INSERT INTO model_exposure_stats (
          canonical_model_id, skipped_battles, updated_at
        ) VALUES (?, 1, ?)
        ON CONFLICT(canonical_model_id) DO UPDATE SET
          skipped_battles = skipped_battles + 1,
          updated_at = excluded.updated_at`,
      );
      if (battle.canonical_model_a_id) incSkipped.run(battle.canonical_model_a_id, now);
      if (battle.canonical_model_b_id) incSkipped.run(battle.canonical_model_b_id, now);
    }

    return { skipped: true, battleId };
  });

  return tx();
}
