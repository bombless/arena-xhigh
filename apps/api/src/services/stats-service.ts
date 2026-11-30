import {
  computeScoreRate,
  computeWinRate,
  PROJECT_NAME,
  replayEloRatings,
  VideoSpecSchema,
  type BattleStatus,
  type DatasetScope,
  type HistoryResponse,
  type LeaderboardEntry,
  type LeaderboardResponse,
  type MethodologyResponse,
  type RatingsHistoryResponse,
  type ReplayVoteInput,
  type StatsOverviewResponse,
  type VoteChoice,
} from '@hma/shared';
import type { AppConfig } from '../config.js';
import type { ArenaDatabase } from '../db/connection.js';
import { ForbiddenError } from '../errors.js';
import { buildVideoPublicUrl } from './battle-service.js';

function assertScopeAllowed(config: AppConfig, scope: DatasetScope): number {
  if (scope === 'demo' && !config.allowDemoMode) {
    throw new ForbiddenError('DEMO_DISABLED', 'Demo mode is disabled on this server.');
  }
  return scope === 'demo' ? 1 : 0;
}

interface ModelRow {
  id: string;
  displayName: string;
  provider: string;
  providerModelId: string;
  modelVersion: string | null;
  notes: string | null;
  isDemo: number;
  createdAt: string;
}

export function getLeaderboard(
  db: ArenaDatabase,
  config: AppConfig,
  options: { scope: DatasetScope; promptVersion?: string },
): LeaderboardResponse {
  const isDemoInt = assertScopeAllowed(config, options.scope);

  const availablePromptVersions = db
    .prepare<[number], { version: string }>(
      `SELECT DISTINCT p.version
       FROM prompts p
       JOIN generations g ON g.prompt_id = p.id
       JOIN videos v ON v.generation_id = g.id
       WHERE v.is_demo = ? AND v.is_eligible = 1
       ORDER BY p.created_at DESC`,
    )
    .all(isDemoInt)
    .map((r) => r.version);

  const models = db
    .prepare<[number], ModelRow>(
      `SELECT
        id,
        display_name AS displayName,
        provider,
        provider_model_id AS providerModelId,
        model_version AS modelVersion,
        notes,
        is_demo AS isDemo,
        created_at AS createdAt
      FROM models
      WHERE is_demo = ? AND is_active = 1
      ORDER BY created_at ASC`,
    )
    .all(isDemoInt);

  let entries: LeaderboardEntry[];

  if (options.promptVersion && options.promptVersion.trim().length > 0) {
    const promptVersion = options.promptVersion.trim();
    const votes = db
      .prepare<[number, string], ReplayVoteInput>(
        `SELECT
          v.id AS voteId,
          ga.model_id AS modelAId,
          gb.model_id AS modelBId,
          v.choice AS choice,
          v.created_at AS createdAt
        FROM votes v
        JOIN battles b ON b.id = v.battle_id
        JOIN prompts p ON p.id = b.prompt_id
        JOIN videos va ON va.id = b.video_a_id
        JOIN generations ga ON ga.id = va.generation_id
        JOIN videos vb ON vb.id = b.video_b_id
        JOIN generations gb ON gb.id = vb.generation_id
        WHERE v.is_demo = ? AND p.version = ?
        ORDER BY v.created_at ASC, v.id ASC`,
      )
      .all(isDemoInt, promptVersion);

    const replay = replayEloRatings(
      models.map((m) => m.id),
      votes,
      config.eloInitialRating,
      config.eloKFactor,
    );

    entries = models.map((m) => {
      const stats = replay.ratings.get(m.id)!;
      return {
        rank: 1,
        modelId: m.id,
        displayName: m.displayName,
        provider: m.provider,
        providerModelId: m.providerModelId,
        modelVersion: m.modelVersion,
        rating: Number(stats.rating.toFixed(1)),
        scoredMatches: stats.scoredMatches,
        wins: stats.wins,
        losses: stats.losses,
        ties: stats.ties,
        bothBadCount: stats.bothBadCount,
        winRate: computeWinRate(stats.wins, stats.losses),
        scoreRate: computeScoreRate(stats.wins, stats.losses, stats.ties),
        lowSample: stats.scoredMatches < config.minSampleThreshold,
        lastBattleAt: stats.lastBattleAt,
        isDemo: m.isDemo === 1,
      };
    });
  } else {
    const rows = db
      .prepare<
        [number, number],
        ModelRow & {
          rating: number;
          wins: number;
          losses: number;
          ties: number;
          bothBadCount: number;
          scoredMatches: number;
          lastBattleAt: string | null;
        }
      >(
        `SELECT
          m.id,
          m.display_name AS displayName,
          m.provider,
          m.provider_model_id AS providerModelId,
          m.model_version AS modelVersion,
          m.notes,
          m.is_demo AS isDemo,
          m.created_at AS createdAt,
          COALESCE(mr.rating, ?) AS rating,
          COALESCE(mr.wins, 0) AS wins,
          COALESCE(mr.losses, 0) AS losses,
          COALESCE(mr.ties, 0) AS ties,
          COALESCE(mr.both_bad_count, 0) AS bothBadCount,
          COALESCE(mr.scored_matches, 0) AS scoredMatches,
          mr.last_battle_at AS lastBattleAt
        FROM models m
        LEFT JOIN model_ratings mr ON mr.model_id = m.id
        WHERE m.is_demo = ? AND m.is_active = 1`,
      )
      .all(config.eloInitialRating, isDemoInt);

    entries = rows.map((row) => ({
      rank: 1,
      modelId: row.id,
      displayName: row.displayName,
      provider: row.provider,
      providerModelId: row.providerModelId,
      modelVersion: row.modelVersion,
      rating: Number(row.rating.toFixed(1)),
      scoredMatches: row.scoredMatches,
      wins: row.wins,
      losses: row.losses,
      ties: row.ties,
      bothBadCount: row.bothBadCount,
      winRate: computeWinRate(row.wins, row.losses),
      scoreRate: computeScoreRate(row.wins, row.losses, row.ties),
      lowSample: row.scoredMatches < config.minSampleThreshold,
      lastBattleAt: row.lastBattleAt,
      isDemo: row.isDemo === 1,
    }));
  }

  entries.sort((a, b) => {
    if (b.rating !== a.rating) return b.rating - a.rating;
    if (b.scoredMatches !== a.scoredMatches) return b.scoredMatches - a.scoredMatches;
    return a.displayName.localeCompare(b.displayName);
  });

  entries.forEach((entry, index) => {
    entry.rank = index + 1;
  });

  return {
    scope: options.scope,
    promptVersion: options.promptVersion?.trim() || null,
    availablePromptVersions,
    minSampleThreshold: config.minSampleThreshold,
    eloConfig: {
      initialRating: config.eloInitialRating,
      kFactor: config.eloKFactor,
    },
    entries,
  };
}

export function getStatsOverview(
  db: ArenaDatabase,
  config: AppConfig,
  scope: DatasetScope,
): StatsOverviewResponse {
  const isDemoInt = assertScopeAllowed(config, scope);

  const voteCounts = db
    .prepare<
      [number],
      {
        totalVotes: number;
        aWin: number;
        bWin: number;
        tie: number;
        bothBad: number;
        lastVoteAt: string | null;
      }
    >(
      `SELECT
        COUNT(*) AS totalVotes,
        SUM(CASE WHEN choice = 'A_WIN' THEN 1 ELSE 0 END) AS aWin,
        SUM(CASE WHEN choice = 'B_WIN' THEN 1 ELSE 0 END) AS bWin,
        SUM(CASE WHEN choice = 'TIE' THEN 1 ELSE 0 END) AS tie,
        SUM(CASE WHEN choice = 'BOTH_BAD' THEN 1 ELSE 0 END) AS bothBad,
        MAX(created_at) AS lastVoteAt
      FROM votes
      WHERE is_demo = ?`,
    )
    .get(isDemoInt)!;

  const battleCounts = db
    .prepare<
      [number],
      {
        totalBattles: number;
        completedBattles: number;
        skippedBattles: number;
      }
    >(
      `SELECT
        COUNT(*) AS totalBattles,
        SUM(CASE WHEN status = 'voted' THEN 1 ELSE 0 END) AS completedBattles,
        SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skippedBattles
      FROM battles
      WHERE is_demo = ?`,
    )
    .get(isDemoInt)!;

  const assetCounts = db
    .prepare<[number, number], { participatingModels: number; eligibleVideos: number }>(
      `SELECT
        (SELECT COUNT(*) FROM models WHERE is_demo = ? AND is_active = 1) AS participatingModels,
        (SELECT COUNT(*) FROM videos v JOIN generations g ON g.id = v.generation_id JOIN models m ON m.id = g.model_id WHERE v.is_demo = ? AND v.is_eligible = 1 AND m.is_active = 1) AS eligibleVideos`,
    )
    .get(isDemoInt, isDemoInt)!;

  return {
    scope,
    totalVotes: voteCounts.totalVotes ?? 0,
    totalBattles: battleCounts.totalBattles ?? 0,
    completedBattles: battleCounts.completedBattles ?? 0,
    skippedBattles: battleCounts.skippedBattles ?? 0,
    participatingModels: assetCounts.participatingModels ?? 0,
    eligibleVideos: assetCounts.eligibleVideos ?? 0,
    outcomes: {
      aWin: voteCounts.aWin ?? 0,
      bWin: voteCounts.bWin ?? 0,
      tie: voteCounts.tie ?? 0,
      bothBad: voteCounts.bothBad ?? 0,
    },
    lastVoteAt: voteCounts.lastVoteAt ?? null,
  };
}

export function getRatingsHistory(
  db: ArenaDatabase,
  config: AppConfig,
  scope: DatasetScope,
): RatingsHistoryResponse {
  const isDemoInt = assertScopeAllowed(config, scope);

  const models = db
    .prepare<[number], ModelRow>(
      `SELECT
        id,
        display_name AS displayName,
        provider,
        provider_model_id AS providerModelId,
        model_version AS modelVersion,
        notes,
        is_demo AS isDemo,
        created_at AS createdAt
      FROM models
      WHERE is_demo = ? AND is_active = 1
      ORDER BY created_at ASC`,
    )
    .all(isDemoInt);

  const events = db
    .prepare<
      [number],
      {
        modelId: string;
        ratingAfter: number;
        delta: number;
        createdAt: string;
      }
    >(
      `SELECT
        model_id AS modelId,
        rating_after AS ratingAfter,
        delta,
        created_at AS createdAt
      FROM rating_events
      WHERE is_demo = ?
      ORDER BY created_at ASC, id ASC`,
    )
    .all(isDemoInt);

  const eventsByModel = new Map<
    string,
    Array<{ eventIndex: number; timestamp: string; rating: number; delta: number }>
  >();

  for (const model of models) {
    eventsByModel.set(model.id, [
      {
        eventIndex: 0,
        timestamp: model.createdAt,
        rating: config.eloInitialRating,
        delta: 0,
      },
    ]);
  }

  for (const event of events) {
    const arr = eventsByModel.get(event.modelId);
    if (!arr) continue;
    arr.push({
      eventIndex: arr.length,
      timestamp: event.createdAt,
      rating: Number(event.ratingAfter.toFixed(1)),
      delta: Number(event.delta.toFixed(2)),
    });
  }

  return {
    scope,
    initialRating: config.eloInitialRating,
    series: models.map((model) => ({
      modelId: model.id,
      displayName: model.displayName,
      provider: model.provider,
      isDemo: model.isDemo === 1,
      points: eventsByModel.get(model.id) ?? [],
    })),
  };
}

export function getBattleHistory(
  db: ArenaDatabase,
  config: AppConfig,
  options: { scope: DatasetScope; limit: number; offset: number },
): HistoryResponse {
  const isDemoInt = assertScopeAllowed(config, options.scope);

  const totalRow = db
    .prepare<[number], { total: number }>(
      `SELECT COUNT(*) AS total FROM battles WHERE is_demo = ? AND status IN ('voted', 'skipped')`,
    )
    .get(isDemoInt)!;

  const rows = db
    .prepare<
      [number, number, number],
      {
        battleId: string;
        promptVersion: string;
        status: BattleStatus;
        choice: VoteChoice | null;
        createdAt: string;
        completedAt: string | null;
        isDemo: number;
        videoAId: string;
        videoAPath: string;
        modelAName: string;
        modelAProvider: string;
        videoBId: string;
        videoBPath: string;
        modelBName: string;
        modelBProvider: string;
      }
    >(
      `SELECT
        b.id AS battleId,
        p.version AS promptVersion,
        b.status AS status,
        v.choice AS choice,
        b.created_at AS createdAt,
        b.completed_at AS completedAt,
        b.is_demo AS isDemo,
        va.id AS videoAId,
        va.video_path AS videoAPath,
        ma.display_name AS modelAName,
        ma.provider AS modelAProvider,
        vb.id AS videoBId,
        vb.video_path AS videoBPath,
        mb.display_name AS modelBName,
        mb.provider AS modelBProvider
      FROM battles b
      JOIN prompts p ON p.id = b.prompt_id
      LEFT JOIN votes v ON v.battle_id = b.id
      JOIN videos va ON va.id = b.video_a_id
      JOIN generations ga ON ga.id = va.generation_id
      JOIN models ma ON ma.id = ga.model_id
      JOIN videos vb ON vb.id = b.video_b_id
      JOIN generations gb ON gb.id = vb.generation_id
      JOIN models mb ON mb.id = gb.model_id
      WHERE b.is_demo = ? AND b.status IN ('voted', 'skipped')
      ORDER BY COALESCE(b.completed_at, b.created_at) DESC, b.id DESC
      LIMIT ? OFFSET ?`,
    )
    .all(isDemoInt, options.limit, options.offset);

  const reveal = config.revealHistoryModels;

  return {
    scope: options.scope,
    modelsRevealed: reveal,
    totalCount: totalRow.total,
    items: rows.map((row) => ({
      battleId: row.battleId,
      promptVersion: row.promptVersion,
      status: row.status,
      choice: row.choice,
      createdAt: row.createdAt,
      completedAt: row.completedAt,
      isDemo: row.isDemo === 1,
      modelsRevealed: reveal,
      sideA: {
        videoId: row.videoAId,
        videoUrl: buildVideoPublicUrl(config, row.videoAPath),
        modelName: reveal ? row.modelAName : null,
        provider: reveal ? row.modelAProvider : null,
      },
      sideB: {
        videoId: row.videoBId,
        videoUrl: buildVideoPublicUrl(config, row.videoBPath),
        modelName: reveal ? row.modelBName : null,
        provider: reveal ? row.modelBProvider : null,
      },
    })),
  };
}

export function getMethodology(
  db: ArenaDatabase,
  config: AppConfig,
  includeDemoModels: boolean,
): MethodologyResponse {
  const promptRows = db
    .prepare<
      [],
      {
        id: string;
        version: string;
        title: string;
        promptText: string;
        specJson: string;
        changeNotes: string;
        isActive: number;
        isDemo: number;
        createdAt: string;
      }
    >(
      `SELECT
        id, version, title, prompt_text AS promptText, spec_json AS specJson,
        change_notes AS changeNotes, is_active AS isActive, is_demo AS isDemo, created_at AS createdAt
       FROM prompts
       ORDER BY is_active DESC, created_at DESC`,
    )
    .all();

  const prompts = promptRows.map((p) => ({
    id: p.id,
    version: p.version,
    title: p.title,
    promptText: p.promptText,
    spec: VideoSpecSchema.parse(JSON.parse(p.specJson)),
    changeNotes: p.changeNotes,
    isActive: p.isActive === 1,
    isDemo: p.isDemo === 1,
    createdAt: p.createdAt,
  }));

  const modelRows = db
    .prepare<[number], ModelRow & { eligibleVideoCount: number }>(
      `SELECT
        m.id,
        m.display_name AS displayName,
        m.provider,
        m.provider_model_id AS providerModelId,
        m.model_version AS modelVersion,
        m.notes,
        m.is_demo AS isDemo,
        m.created_at AS createdAt,
        COUNT(CASE WHEN v.is_eligible = 1 THEN 1 END) AS eligibleVideoCount
      FROM models m
      LEFT JOIN generations g ON g.model_id = m.id
      LEFT JOIN videos v ON v.generation_id = g.id
      WHERE (? = 1 OR m.is_demo = 0) AND m.is_active = 1
      GROUP BY m.id
      ORDER BY m.is_demo ASC, m.created_at ASC`,
    )
    .all(includeDemoModels && config.allowDemoMode ? 1 : 0);

  return {
    projectName: PROJECT_NAME,
    activePrompt: prompts.find((p) => p.isActive && !p.isDemo) ?? prompts[0] ?? null,
    prompts,
    models: modelRows.map((m) => ({
      id: m.id,
      displayName: m.displayName,
      provider: m.provider,
      providerModelId: m.providerModelId,
      modelVersion: m.modelVersion,
      notes: m.notes,
      isDemo: m.isDemo === 1,
      createdAt: m.createdAt,
      eligibleVideoCount: m.eligibleVideoCount,
    })),
    eloConfig: {
      initialRating: config.eloInitialRating,
      kFactor: config.eloKFactor,
      minSampleThreshold: config.minSampleThreshold,
    },
    disclosures: {
      blindTestingNote:
        'Visitors compare side-by-side videos without knowing model identities, with randomized 50/50 A/B placement and opaque ULID video URLs. Public battle payloads strip model IDs, provider IDs, generation IDs, and source paths. Because project maintainers operate generation workers, this is a single-blind evaluation rather than strict double-blind.',
      sampleSizeWarning:
        'Early-stage personal preference evaluations and dynamic pool rollouts have small sample sizes (initial pool target: 10 ready videos across distinct models; low-sample threshold: 10 scored matches). Elo rankings fluctuate strongly at low vote counts and must not be interpreted as objective mathematical capability.',
      privacyNote:
        'No user registration is required. An anonymous voter token stored in browser localStorage is salted and HMAC-SHA256 hashed on the server before storage. Public CSV/JSON exports omit voter hashes, idempotency keys, IP addresses, API credentials, and server filesystem paths.',
      affiliationDisclaimer:
        'Harmonic Mean Arena is an independent open-source project inspired by anonymous video preference arenas such as Code2Video Arena. Candidate model eligibility intersects API catalog availability and configured Kaggle benchmark leaderboards, while Kaggle rankings are NEVER mixed into Arena Elo ratings. Not affiliated with, endorsed by, or sponsored by Kaggle, HeyGen, or any model provider.',
      hyperframesAttribution:
        'Video compositions are generated asynchronously as HyperFrames HTML/CSS/JS projects, statically linted and rendered deterministically via isolated HyperFrames CLI workers (heygen-com/hyperframes, Apache-2.0) under fixed render_profile_version settings.',
    },
  };
}
