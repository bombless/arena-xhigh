import crypto from 'node:crypto';
import {
  calculateEloUpdate,
  type DatasetScope,
  type NextBattleResponse,
  type SkipBattleRequest,
  type SkipBattleResponse,
  type SubmitVoteRequest,
  type SubmitVoteResponse,
  type VoteChoice,
} from '@hma/shared';
import type { AppConfig } from '../config.js';
import { initializeModelRatingRow, type ArenaDatabase } from '../db/connection.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../errors.js';
import { hashVoterToken } from '../utils/crypto.js';
import { createUlid, nowIso } from '../utils/id.js';

interface EligibleVideoRow {
  videoId: string;
  videoPath: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  modelId: string;
  promptId: string;
  promptVersion: string;
  promptTitle: string;
  scoredMatches: number;
}

interface BattleJoinedRow {
  battleId: string;
  promptId: string;
  status: string;
  isDemo: number;
  videoAId: string;
  videoBId: string;
  modelAId: string;
  modelADisplayName: string;
  modelAProvider: string;
  modelAProviderModelId: string;
  modelAVersion: string | null;
  modelBId: string;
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

function makeUnorderedPairKey(videoId1: string, videoId2: string): string {
  return videoId1 < videoId2 ? `${videoId1}::${videoId2}` : `${videoId2}::${videoId1}`;
}

export function buildVideoPublicUrl(config: AppConfig, videoPath: string): string {
  const normalized = videoPath.replace(/^\/+/, '');
  return `${config.videoBaseUrl}/${normalized}`;
}

export function pickNextBattle(
  db: ArenaDatabase,
  config: AppConfig,
  options: { scope: DatasetScope; voterToken?: string },
): NextBattleResponse {
  const isDemoInt = options.scope === 'demo' ? 1 : 0;
  if (options.scope === 'demo' && !config.allowDemoMode) {
    throw new ForbiddenError('DEMO_DISABLED', 'Demo mode is disabled on this server.');
  }

  const counts = db
    .prepare<
      [],
      {
        officialVotes: number;
        demoVotes: number;
        demoVideos: number;
      }
    >(
      `SELECT
        (SELECT COUNT(*) FROM votes WHERE is_demo = 0) AS officialVotes,
        (SELECT COUNT(*) FROM votes WHERE is_demo = 1) AS demoVotes,
        (SELECT COUNT(*) FROM videos v JOIN generations g ON g.id = v.generation_id JOIN models m ON m.id = g.model_id WHERE v.is_eligible = 1 AND v.is_demo = 1 AND m.is_active = 1) AS demoVideos`,
    )
    .get()!;

  const eligibleVideos = db
    .prepare<[number], EligibleVideoRow>(
      `SELECT
        v.id AS videoId,
        v.video_path AS videoPath,
        v.duration_ms AS durationMs,
        v.width AS width,
        v.height AS height,
        v.fps AS fps,
        m.id AS modelId,
        p.id AS promptId,
        p.version AS promptVersion,
        p.title AS promptTitle,
        COALESCE(mr.scored_matches, 0) AS scoredMatches
      FROM videos v
      JOIN generations g ON g.id = v.generation_id
      JOIN models m ON m.id = g.model_id
      JOIN prompts p ON p.id = g.prompt_id
      LEFT JOIN model_ratings mr ON mr.model_id = m.id
      WHERE v.is_eligible = 1
        AND v.is_demo = ?
        AND m.is_demo = v.is_demo
        AND m.is_active = 1
        AND p.is_active = 1
      ORDER BY p.created_at DESC, v.created_at ASC`,
    )
    .all(isDemoInt);

  const distinctModels = new Set(eligibleVideos.map((v) => v.modelId));

  // Group eligible videos by promptId and filter prompts with >= 2 distinct models
  const byPrompt = new Map<string, EligibleVideoRow[]>();
  for (const row of eligibleVideos) {
    const list = byPrompt.get(row.promptId) ?? [];
    list.push(row);
    byPrompt.set(row.promptId, list);
  }

  const eligiblePrompts = [...byPrompt.entries()].filter(([, rows]) => {
    const models = new Set(rows.map((r) => r.modelId));
    return models.size >= 2;
  });

  if (eligiblePrompts.length === 0) {
    return {
      battle: null,
      emptyReason:
        eligibleVideos.length === 0
          ? options.scope === 'demo'
            ? 'No demo placeholder videos have been seeded yet.'
            : 'No eligible model videos have been imported for the active prompt yet.'
          : 'At least two distinct active models with eligible videos for the same prompt are required.',
      scope: options.scope,
      meta: {
        eligibleVideos: eligibleVideos.length,
        activeModels: distinctModels.size,
        totalOfficialVotes: counts.officialVotes,
        totalDemoVotes: counts.demoVotes,
        demoAvailable: config.allowDemoMode && counts.demoVideos >= 2,
      },
    };
  }

  const chosenPromptEntry =
    eligiblePrompts[crypto.randomInt(0, eligiblePrompts.length)] ?? eligiblePrompts[0]!;
  const [promptId, promptVideos] = chosenPromptEntry;

  // Build all valid cross-model pairs within the selected prompt
  const candidatePairs: Array<{ v1: EligibleVideoRow; v2: EligibleVideoRow; pairKey: string }> = [];
  for (let i = 0; i < promptVideos.length; i++) {
    for (let j = i + 1; j < promptVideos.length; j++) {
      const v1 = promptVideos[i]!;
      const v2 = promptVideos[j]!;
      if (v1.modelId === v2.modelId) continue;
      candidatePairs.push({
        v1,
        v2,
        pairKey: makeUnorderedPairKey(v1.videoId, v2.videoId),
      });
    }
  }

  // Track pairs already voted or skipped by this voter so we minimize repeats
  const voterSeenPairs = new Set<string>();
  if (options.voterToken && options.voterToken.trim().length >= 8) {
    const voterHash = hashVoterToken(options.voterToken.trim(), config.voterHashSalt);
    const seenRows = db
      .prepare<[string, string, number], { videoAId: string; videoBId: string }>(
        `SELECT b.video_a_id AS videoAId, b.video_b_id AS videoBId
         FROM battles b
         LEFT JOIN votes v ON v.battle_id = b.id
         LEFT JOIN skip_events s ON s.battle_id = b.id
         WHERE (v.voter_token_hash = ? OR s.voter_token_hash = ?)
           AND b.is_demo = ?`,
      )
      .all(voterHash, voterHash, isDemoInt);
    for (const row of seenRows) {
      voterSeenPairs.add(makeUnorderedPairKey(row.videoAId, row.videoBId));
    }
  }

  // Track recent global battle pair counts to avoid repetitive pairings
  const recentPairCounts = new Map<string, number>();
  const recentRows = db
    .prepare<[number], { videoAId: string; videoBId: string }>(
      `SELECT video_a_id AS videoAId, video_b_id AS videoBId
       FROM battles
       WHERE is_demo = ?
       ORDER BY created_at DESC
       LIMIT 40`,
    )
    .all(isDemoInt);
  for (const row of recentRows) {
    const key = makeUnorderedPairKey(row.videoAId, row.videoBId);
    recentPairCounts.set(key, (recentPairCounts.get(key) ?? 0) + 1);
  }

  const unseenCandidates = candidatePairs.filter((c) => !voterSeenPairs.has(c.pairKey));
  const pool = unseenCandidates.length > 0 ? unseenCandidates : candidatePairs;

  // Score pairs: lower (matches1 + matches2 + recentPairCount*3) is preferred, plus jitter
  const scored = pool.map((candidate) => {
    const exposure = candidate.v1.scoredMatches + candidate.v2.scoredMatches;
    const recentPenalty = (recentPairCounts.get(candidate.pairKey) ?? 0) * 3;
    const jitter = crypto.randomInt(0, 1000) / 1000;
    return {
      candidate,
      score: exposure + recentPenalty + jitter * 1.5,
    };
  });

  scored.sort((a, b) => a.score - b.score);
  const topBandSize = Math.min(3, scored.length);
  const picked = scored[crypto.randomInt(0, topBandSize)]!.candidate;

  // Randomize A/B left-right presentation order to avoid position bias
  const swapSides = crypto.randomInt(0, 2) === 1;
  const videoA = swapSides ? picked.v2 : picked.v1;
  const videoB = swapSides ? picked.v1 : picked.v2;

  const battleId = createUlid();
  const createdAt = nowIso();

  const insertBattle = db.transaction(() => {
    db.prepare(
      `INSERT INTO battles (id, prompt_id, video_a_id, video_b_id, status, is_demo, created_at)
       VALUES (?, ?, ?, ?, 'open', ?, ?)`,
    ).run(battleId, promptId, videoA.videoId, videoB.videoId, isDemoInt, createdAt);
  });
  insertBattle();

  return {
    battle: {
      id: battleId,
      promptVersion: videoA.promptVersion,
      promptTitle: videoA.promptTitle,
      createdAt,
      isDemo: options.scope === 'demo',
      videoA: {
        id: videoA.videoId,
        url: buildVideoPublicUrl(config, videoA.videoPath),
        durationMs: videoA.durationMs,
        width: videoA.width,
        height: videoA.height,
        fps: videoA.fps,
        isDemo: options.scope === 'demo',
      },
      videoB: {
        id: videoB.videoId,
        url: buildVideoPublicUrl(config, videoB.videoPath),
        durationMs: videoB.durationMs,
        width: videoB.width,
        height: videoB.height,
        fps: videoB.fps,
        isDemo: options.scope === 'demo',
      },
    },
    emptyReason: null,
    scope: options.scope,
    meta: {
      eligibleVideos: eligibleVideos.length,
      activeModels: distinctModels.size,
      totalOfficialVotes: counts.officialVotes,
      totalDemoVotes: counts.demoVotes,
      demoAvailable: config.allowDemoMode && counts.demoVideos >= 2,
    },
  };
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

    const battle = db
      .prepare<[string], BattleJoinedRow>(
        `SELECT
          b.id AS battleId,
          b.prompt_id AS promptId,
          b.status AS status,
          b.is_demo AS isDemo,
          b.video_a_id AS videoAId,
          b.video_b_id AS videoBId,
          ma.id AS modelAId,
          ma.display_name AS modelADisplayName,
          ma.provider AS modelAProvider,
          ma.provider_model_id AS modelAProviderModelId,
          ma.model_version AS modelAVersion,
          mb.id AS modelBId,
          mb.display_name AS modelBDisplayName,
          mb.provider AS modelBProvider,
          mb.provider_model_id AS modelBProviderModelId,
          mb.model_version AS modelBVersion
        FROM battles b
        JOIN videos va ON va.id = b.video_a_id
        JOIN generations ga ON ga.id = va.generation_id
        JOIN models ma ON ma.id = ga.model_id
        JOIN videos vb ON vb.id = b.video_b_id
        JOIN generations gb ON gb.id = vb.generation_id
        JOIN models mb ON mb.id = gb.model_id
        WHERE b.id = ?`,
      )
      .get(battleId);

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
      // BOTH_BAD does NOT update Elo ratings; track count independently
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
      .prepare<[string], { id: string; status: string; is_demo: number }>(
        'SELECT id, status, is_demo FROM battles WHERE id = ?',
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

    return { skipped: true, battleId };
  });

  return tx();
}
