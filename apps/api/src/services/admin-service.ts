import {
  replayEloRatings,
  type CreateModelInput,
  type CreatePromptInput,
  type ReplayVoteInput,
} from '@hma/shared';
import type { AppConfig } from '../config.js';
import { initializeModelRatingRow, type ArenaDatabase } from '../db/connection.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { createUlid, nowIso } from '../utils/id.js';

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

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO models (
        id, provider, provider_model_id, display_name, model_version, notes, is_active, is_demo, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.provider,
      input.providerModelId,
      input.displayName,
      input.modelVersion ?? null,
      input.notes ?? null,
      input.isActive ? 1 : 0,
      isDemoInt,
      createdAt,
    );

    initializeModelRatingRow(db, id, config.eloInitialRating, input.isDemo);
  });
  tx();

  return { id, created: true };
}

export function setVideoEligibility(
  db: ArenaDatabase,
  videoId: string,
  isEligible: boolean,
): { videoId: string; isEligible: boolean } {
  const result = db
    .prepare('UPDATE videos SET is_eligible = ? WHERE id = ?')
    .run(isEligible ? 1 : 0, videoId);
  if (result.changes === 0) {
    throw new NotFoundError('VIDEO_NOT_FOUND', `Video "${videoId}" was not found.`);
  }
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
