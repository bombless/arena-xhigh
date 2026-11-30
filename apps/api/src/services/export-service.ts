import type { DatasetScope } from '@hma/shared';
import type { AppConfig } from '../config.js';
import type { ArenaDatabase } from '../db/connection.js';
import { ForbiddenError } from '../errors.js';
import { nowIso } from '../utils/id.js';
import { getLeaderboard } from './stats-service.js';

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Mitigate spreadsheet formula injection in CSV exports
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export interface ExportVoteRow {
  voteId: string;
  battleId: string;
  promptVersion: string;
  videoAId: string;
  videoBId: string;
  modelAId: string;
  modelADisplayName: string;
  modelBId: string;
  modelBDisplayName: string;
  choice: string;
  isDemo: boolean;
  createdAt: string;
}

/**
 * Queries strictly de-identified public vote records.
 * NEVER selects or returns voter_token_hash, idempotency_key, or client metadata.
 */
export function queryDeidentifiedVotes(
  db: ArenaDatabase,
  config: AppConfig,
  scope: DatasetScope,
): ExportVoteRow[] {
  if (scope === 'demo' && !config.allowDemoMode) {
    throw new ForbiddenError('DEMO_DISABLED', 'Demo mode is disabled on this server.');
  }
  const isDemoInt = scope === 'demo' ? 1 : 0;

  const rows = db
    .prepare<
      [number],
      {
        voteId: string;
        battleId: string;
        promptVersion: string;
        videoAId: string;
        videoBId: string;
        modelAId: string;
        modelADisplayName: string;
        modelBId: string;
        modelBDisplayName: string;
        choice: string;
        isDemo: number;
        createdAt: string;
      }
    >(
      `SELECT
        v.id AS voteId,
        b.id AS battleId,
        p.version AS promptVersion,
        va.id AS videoAId,
        vb.id AS videoBId,
        ma.id AS modelAId,
        ma.display_name AS modelADisplayName,
        mb.id AS modelBId,
        mb.display_name AS modelBDisplayName,
        v.choice AS choice,
        v.is_demo AS isDemo,
        v.created_at AS createdAt
      FROM votes v
      JOIN battles b ON b.id = v.battle_id
      JOIN prompts p ON p.id = b.prompt_id
      JOIN videos va ON va.id = b.video_a_id
      JOIN generations ga ON ga.id = va.generation_id
      JOIN models ma ON ma.id = ga.model_id
      JOIN videos vb ON vb.id = b.video_b_id
      JOIN generations gb ON gb.id = vb.generation_id
      JOIN models mb ON mb.id = gb.model_id
      WHERE v.is_demo = ?
      ORDER BY v.created_at ASC, v.id ASC`,
    )
    .all(isDemoInt);

  return rows.map((row) => ({
    ...row,
    isDemo: row.isDemo === 1,
  }));
}

export function exportVotesCsv(db: ArenaDatabase, config: AppConfig, scope: DatasetScope): string {
  const rows = queryDeidentifiedVotes(db, config, scope);
  const headers = [
    'vote_id',
    'battle_id',
    'prompt_version',
    'video_a_id',
    'video_b_id',
    'model_a_id',
    'model_a_display_name',
    'model_b_id',
    'model_b_display_name',
    'choice',
    'is_demo',
    'created_at',
  ];

  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.voteId,
        r.battleId,
        r.promptVersion,
        r.videoAId,
        r.videoBId,
        r.modelAId,
        r.modelADisplayName,
        r.modelBId,
        r.modelBDisplayName,
        r.choice,
        r.isDemo,
        r.createdAt,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

export function exportDatasetJson(
  db: ArenaDatabase,
  config: AppConfig,
  scope: DatasetScope,
): Record<string, unknown> {
  if (scope === 'demo' && !config.allowDemoMode) {
    throw new ForbiddenError('DEMO_DISABLED', 'Demo mode is disabled on this server.');
  }
  const isDemoInt = scope === 'demo' ? 1 : 0;

  const prompts = db
    .prepare(
      `SELECT id, version, title, prompt_text AS promptText, spec_json AS specJson, change_notes AS changeNotes, is_active AS isActive, created_at AS createdAt
       FROM prompts
       ORDER BY created_at ASC`,
    )
    .all();

  const models = db
    .prepare(
      `SELECT id, provider, provider_model_id AS providerModelId, display_name AS displayName, model_version AS modelVersion, notes, is_active AS isActive, is_demo AS isDemo, created_at AS createdAt
       FROM models
       WHERE is_demo = ?
       ORDER BY created_at ASC`,
    )
    .all(isDemoInt);

  const videos = db
    .prepare(
      `SELECT
        v.id,
        v.generation_id AS generationId,
        g.model_id AS modelId,
        g.prompt_id AS promptId,
        v.duration_ms AS durationMs,
        v.width,
        v.height,
        v.fps,
        v.sha256,
        v.file_size_bytes AS fileSizeBytes,
        v.renderer_version AS rendererVersion,
        v.is_eligible AS isEligible,
        v.is_demo AS isDemo,
        v.created_at AS createdAt
      FROM videos v
      JOIN generations g ON g.id = v.generation_id
      WHERE v.is_demo = ?
      ORDER BY v.created_at ASC`,
    )
    .all(isDemoInt);

  const votes = queryDeidentifiedVotes(db, config, scope);

  const ratingEvents = db
    .prepare(
      `SELECT id, vote_id AS voteId, model_id AS modelId, rating_before AS ratingBefore, rating_after AS ratingAfter, delta, is_demo AS isDemo, created_at AS createdAt
       FROM rating_events
       WHERE is_demo = ?
       ORDER BY created_at ASC, id ASC`,
    )
    .all(isDemoInt);

  const leaderboard = getLeaderboard(db, config, { scope });

  const battles = db
    .prepare(
      `SELECT
        b.id AS battleId,
        p.version AS promptVersion,
        b.video_a_id AS videoAId,
        b.video_b_id AS videoBId,
        b.model_a_id AS modelAId,
        b.model_b_id AS modelBId,
        b.canonical_model_a_id AS canonicalModelAId,
        b.canonical_model_b_id AS canonicalModelBId,
        b.sampling_policy_version AS samplingPolicyVersion,
        b.status,
        b.is_demo AS isDemo,
        b.created_at AS createdAt,
        b.completed_at AS completedAt
       FROM battles b
       JOIN prompts p ON p.id = b.prompt_id
       WHERE b.is_demo = ?
       ORDER BY b.created_at ASC, b.id ASC`,
    )
    .all(isDemoInt);

  const samplingDecisions = db
    .prepare(
      `SELECT
        sd.id,
        sd.battle_id AS battleId,
        sd.policy_version AS policyVersion,
        sd.model_a_weight AS modelAWeight,
        sd.model_b_weight AS modelBWeight,
        sd.pair_repeat_count AS pairRepeatCount,
        sd.prng_seed AS prngSeed,
        sd.decision_json AS decisionJson,
        sd.created_at AS createdAt
       FROM sampling_decisions sd
       JOIN battles b ON b.id = sd.battle_id
       WHERE b.is_demo = ?
       ORDER BY sd.created_at ASC`,
    )
    .all(isDemoInt)
    .map((r: unknown) => {
      const row = r as {
        id: string;
        battleId: string;
        policyVersion: string;
        modelAWeight: number;
        modelBWeight: number;
        pairRepeatCount: number;
        prngSeed: number | null;
        decisionJson: string;
        createdAt: string;
      };
      return {
        id: row.id,
        battleId: row.battleId,
        policyVersion: row.policyVersion,
        modelAWeight: row.modelAWeight,
        modelBWeight: row.modelBWeight,
        pairRepeatCount: row.pairRepeatCount,
        prngSeed: row.prngSeed,
        decision: JSON.parse(row.decisionJson) as Record<string, unknown>,
        createdAt: row.createdAt,
      };
    });

  const modelSources = db
    .prepare(
      `SELECT id, source_type AS sourceType, name, enabled, is_stale AS isStale,
              last_sync_at AS lastSyncAt, last_success_at AS lastSuccessAt
       FROM model_sources
       ORDER BY source_type ASC, name ASC`,
    )
    .all();

  const modelSyncRuns = db
    .prepare(
      `SELECT id, source_id AS sourceId, started_at AS startedAt, completed_at AS completedAt,
              status, snapshot_hash AS snapshotHash, raw_title AS rawTitle, source_url AS sourceUrl,
              record_count AS recordCount
       FROM model_sync_runs
       ORDER BY started_at DESC
       LIMIT 100`,
    )
    .all();

  const eligibilitySnapshots = db
    .prepare(
      `SELECT id, sync_run_id AS syncRunId, canonical_model_id AS canonicalModelId,
              is_eligible AS isEligible, reason_json AS reasonJson, created_at AS createdAt
       FROM model_eligibility_snapshots
       ORDER BY created_at DESC
       LIMIT 500`,
    )
    .all()
    .map((r: unknown) => {
      const row = r as {
        id: string;
        syncRunId: string | null;
        canonicalModelId: string;
        isEligible: number;
        reasonJson: string;
        createdAt: string;
      };
      return {
        id: row.id,
        syncRunId: row.syncRunId,
        canonicalModelId: row.canonicalModelId,
        isEligible: row.isEligible === 1,
        reason: JSON.parse(row.reasonJson) as Record<string, unknown>,
        createdAt: row.createdAt,
      };
    });

  return {
    schemaVersion: '2.0.0',
    exportedAt: nowIso(),
    scope,
    privacyNotice:
      'All voter token hashes, idempotency keys, IP addresses, API credentials, and server filesystem paths are excluded from public exports.',
    eloConfig: leaderboard.eloConfig,
    prompts,
    models,
    videos,
    battles,
    votes,
    ratingEvents,
    samplingDecisions,
    modelSources,
    modelSyncRuns,
    eligibilitySnapshots,
    leaderboard: leaderboard.entries,
  };
}
