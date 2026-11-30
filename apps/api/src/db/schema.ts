export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_arena_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS prompts (
        id TEXT PRIMARY KEY,
        version TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        prompt_text TEXT NOT NULL,
        spec_json TEXT NOT NULL,
        change_notes TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_model_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        model_version TEXT,
        notes TEXT,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_models_identity
        ON models (provider, provider_model_id, COALESCE(model_version, ''), is_demo);
      CREATE INDEX IF NOT EXISTS idx_models_active_demo
        ON models (is_active, is_demo, created_at);

      CREATE TABLE IF NOT EXISTS generations (
        id TEXT PRIMARY KEY,
        model_id TEXT NOT NULL REFERENCES models(id) ON DELETE RESTRICT,
        prompt_id TEXT NOT NULL REFERENCES prompts(id) ON DELETE RESTRICT,
        provider_request_id TEXT,
        parameters_json TEXT NOT NULL DEFAULT '{}',
        raw_output_path TEXT,
        source_path TEXT,
        status TEXT NOT NULL CHECK (status IN ('queued', 'generated', 'rendered', 'failed')),
        error_message TEXT,
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL,
        rendered_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_generations_model_prompt
        ON generations (model_id, prompt_id, status);
      CREATE INDEX IF NOT EXISTS idx_generations_prompt_id
        ON generations (prompt_id);
      CREATE INDEX IF NOT EXISTS idx_generations_created_at
        ON generations (created_at);

      CREATE TABLE IF NOT EXISTS videos (
        id TEXT PRIMARY KEY,
        generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE RESTRICT,
        video_path TEXT NOT NULL UNIQUE,
        duration_ms INTEGER NOT NULL CHECK (duration_ms > 0),
        width INTEGER NOT NULL CHECK (width > 0),
        height INTEGER NOT NULL CHECK (height > 0),
        fps REAL NOT NULL CHECK (fps > 0),
        sha256 TEXT NOT NULL,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        renderer_version TEXT NOT NULL,
        is_eligible INTEGER NOT NULL DEFAULT 1 CHECK (is_eligible IN (0, 1)),
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_videos_generation_id
        ON videos (generation_id);
      CREATE INDEX IF NOT EXISTS idx_videos_eligible_demo
        ON videos (is_eligible, is_demo, created_at);

      CREATE TABLE IF NOT EXISTS battles (
        id TEXT PRIMARY KEY,
        prompt_id TEXT NOT NULL REFERENCES prompts(id) ON DELETE RESTRICT,
        video_a_id TEXT NOT NULL REFERENCES videos(id) ON DELETE RESTRICT,
        video_b_id TEXT NOT NULL REFERENCES videos(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'voted', 'skipped', 'disabled')),
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL,
        completed_at TEXT,
        CHECK (video_a_id != video_b_id)
      );

      CREATE INDEX IF NOT EXISTS idx_battles_prompt_status
        ON battles (prompt_id, status, is_demo);
      CREATE INDEX IF NOT EXISTS idx_battles_videos
        ON battles (video_a_id, video_b_id);
      CREATE INDEX IF NOT EXISTS idx_battles_created_at
        ON battles (created_at);

      CREATE TRIGGER IF NOT EXISTS trg_battles_validate_pair
      BEFORE INSERT ON battles
      BEGIN
        SELECT RAISE(ABORT, 'video_a and video_b must exist, share prompt_id, match is_demo, and come from different models')
        WHERE NOT EXISTS (
          SELECT 1
          FROM videos va
          JOIN generations ga ON ga.id = va.generation_id
          JOIN videos vb ON vb.id = NEW.video_b_id
          JOIN generations gb ON gb.id = vb.generation_id
          WHERE va.id = NEW.video_a_id
            AND va.is_eligible = 1
            AND vb.is_eligible = 1
            AND ga.prompt_id = NEW.prompt_id
            AND gb.prompt_id = NEW.prompt_id
            AND ga.model_id != gb.model_id
            AND va.is_demo = NEW.is_demo
            AND vb.is_demo = NEW.is_demo
        );
      END;

      CREATE TABLE IF NOT EXISTS votes (
        id TEXT PRIMARY KEY,
        battle_id TEXT NOT NULL UNIQUE REFERENCES battles(id) ON DELETE RESTRICT,
        voter_token_hash TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        choice TEXT NOT NULL CHECK (choice IN ('A_WIN', 'B_WIN', 'TIE', 'BOTH_BAD')),
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_votes_voter_hash
        ON votes (voter_token_hash, created_at);
      CREATE INDEX IF NOT EXISTS idx_votes_demo_created
        ON votes (is_demo, created_at);

      CREATE TABLE IF NOT EXISTS skip_events (
        id TEXT PRIMARY KEY,
        battle_id TEXT NOT NULL UNIQUE REFERENCES battles(id) ON DELETE RESTRICT,
        voter_token_hash TEXT NOT NULL,
        reason TEXT,
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_skip_events_created_at
        ON skip_events (created_at);

      CREATE TABLE IF NOT EXISTS rating_events (
        id TEXT PRIMARY KEY,
        vote_id TEXT NOT NULL REFERENCES votes(id) ON DELETE RESTRICT,
        model_id TEXT NOT NULL REFERENCES models(id) ON DELETE RESTRICT,
        rating_before REAL NOT NULL,
        rating_after REAL NOT NULL,
        delta REAL NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_rating_events_vote_model
        ON rating_events (vote_id, model_id);
      CREATE INDEX IF NOT EXISTS idx_rating_events_model_created
        ON rating_events (model_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_rating_events_demo_created
        ON rating_events (is_demo, created_at);

      CREATE TABLE IF NOT EXISTS model_ratings (
        model_id TEXT PRIMARY KEY REFERENCES models(id) ON DELETE CASCADE,
        rating REAL NOT NULL,
        wins INTEGER NOT NULL DEFAULT 0,
        losses INTEGER NOT NULL DEFAULT 0,
        ties INTEGER NOT NULL DEFAULT 0,
        both_bad_count INTEGER NOT NULL DEFAULT 0,
        scored_matches INTEGER NOT NULL DEFAULT 0,
        last_battle_at TEXT,
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_model_ratings_demo_rating
        ON model_ratings (is_demo, rating DESC);
    `,
  },
];
