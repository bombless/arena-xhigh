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
  {
    version: 2,
    name: 'dynamic_pool_and_catalog',
    sql: `
      -- Forward-compatible extensions to v1 tables
      ALTER TABLE models ADD COLUMN canonical_model_id TEXT;
      ALTER TABLE models ADD COLUMN entrant_config_id TEXT;
      ALTER TABLE models ADD COLUMN retired_at TEXT;
      CREATE INDEX IF NOT EXISTS idx_models_canonical
        ON models (canonical_model_id, is_demo);

      ALTER TABLE generations ADD COLUMN canonical_model_id TEXT;
      ALTER TABLE generations ADD COLUMN provider_model_id TEXT;
      ALTER TABLE generations ADD COLUMN prompt_version TEXT;
      ALTER TABLE generations ADD COLUMN generation_profile_id TEXT;
      ALTER TABLE generations ADD COLUMN seed INTEGER;
      ALTER TABLE generations ADD COLUMN source_hash TEXT;
      ALTER TABLE generations ADD COLUMN token_usage_json TEXT;
      ALTER TABLE generations ADD COLUMN cost_estimate_usd REAL;
      ALTER TABLE generations ADD COLUMN error_stage TEXT;
      ALTER TABLE generations ADD COLUMN render_profile_version TEXT;
      ALTER TABLE generations ADD COLUMN hyperframes_version TEXT;

      ALTER TABLE videos ADD COLUMN render_profile_version TEXT NOT NULL DEFAULT '1080p30-h264-silent-v1';
      ALTER TABLE videos ADD COLUMN validation_status TEXT NOT NULL DEFAULT 'verified';

      ALTER TABLE battles ADD COLUMN model_a_id TEXT;
      ALTER TABLE battles ADD COLUMN model_b_id TEXT;
      ALTER TABLE battles ADD COLUMN canonical_model_a_id TEXT;
      ALTER TABLE battles ADD COLUMN canonical_model_b_id TEXT;
      ALTER TABLE battles ADD COLUMN sampling_policy_version TEXT;
      ALTER TABLE battles ADD COLUMN idempotency_key TEXT;
      ALTER TABLE battles ADD COLUMN abandoned_at TEXT;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_battles_idempotency_key
        ON battles (idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      -- 1. External model sources (OpenRouter API catalog, Kaggle leaderboards, manual)
      CREATE TABLE IF NOT EXISTS model_sources (
        id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL CHECK (source_type IN ('openrouter_catalog', 'kaggle_benchmark', 'manual_import')),
        name TEXT NOT NULL,
        config_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        last_sync_at TEXT,
        last_success_at TEXT,
        is_stale INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0, 1)),
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_model_sources_type_name
        ON model_sources (source_type, name);

      -- 2. Sync execution audit runs
      CREATE TABLE IF NOT EXISTS model_sync_runs (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL REFERENCES model_sources(id) ON DELETE RESTRICT,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'stale_fallback')),
        snapshot_hash TEXT,
        raw_title TEXT,
        source_url TEXT,
        record_count INTEGER NOT NULL DEFAULT 0,
        error_summary TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_model_sync_runs_source_time
        ON model_sync_runs (source_id, started_at DESC);

      -- 3. Immutable raw source observations per sync run
      CREATE TABLE IF NOT EXISTS source_model_snapshots (
        id TEXT PRIMARY KEY,
        sync_run_id TEXT NOT NULL REFERENCES model_sync_runs(id) ON DELETE RESTRICT,
        source_id TEXT NOT NULL REFERENCES model_sources(id) ON DELETE RESTRICT,
        external_model_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        raw_json TEXT NOT NULL,
        observed_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_source_snapshots_sync_source
        ON source_model_snapshots (sync_run_id, source_id);
      CREATE INDEX IF NOT EXISTS idx_source_snapshots_ext
        ON source_model_snapshots (source_id, external_model_id, observed_at DESC);

      -- 4. Alias mappings (manual > exact > normalized > pending review)
      CREATE TABLE IF NOT EXISTS model_aliases (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL REFERENCES model_sources(id) ON DELETE RESTRICT,
        external_model_id TEXT NOT NULL,
        external_display_name TEXT,
        canonical_model_id TEXT,
        match_method TEXT NOT NULL CHECK (match_method IN ('manual', 'exact', 'normalized')),
        review_status TEXT NOT NULL CHECK (review_status IN ('approved', 'pending', 'rejected')),
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (source_id, external_model_id)
      );

      CREATE INDEX IF NOT EXISTS idx_model_aliases_canonical
        ON model_aliases (canonical_model_id, review_status);

      -- 5. Canonical model catalog & capability state
      CREATE TABLE IF NOT EXISTS model_catalog (
        canonical_model_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        provider TEXT NOT NULL,
        api_model_id TEXT,
        entrant_config_id TEXT,
        input_modalities_json TEXT NOT NULL DEFAULT '[]',
        output_modalities_json TEXT NOT NULL DEFAULT '[]',
        context_length INTEGER,
        pricing_json TEXT,
        capability_status TEXT NOT NULL DEFAULT 'unchecked'
          CHECK (capability_status IN ('unchecked', 'passed', 'failed', 'temporarily_unavailable')),
        capability_checked_at TEXT,
        capability_error TEXT,
        is_manually_excluded INTEGER NOT NULL DEFAULT 0 CHECK (is_manually_excluded IN (0, 1)),
        is_eligible INTEGER NOT NULL DEFAULT 0 CHECK (is_eligible IN (0, 1)),
        retired_at TEXT,
        first_eligible_at TEXT,
        raw_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_model_catalog_eligible
        ON model_catalog (is_eligible, capability_status);

      -- 6. Eligibility snapshots per sync/recompute
      CREATE TABLE IF NOT EXISTS model_eligibility_snapshots (
        id TEXT PRIMARY KEY,
        sync_run_id TEXT REFERENCES model_sync_runs(id) ON DELETE RESTRICT,
        canonical_model_id TEXT NOT NULL REFERENCES model_catalog(canonical_model_id) ON DELETE RESTRICT,
        is_eligible INTEGER NOT NULL CHECK (is_eligible IN (0, 1)),
        reason_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_eligibility_snapshots_model_time
        ON model_eligibility_snapshots (canonical_model_id, created_at DESC);

      -- 7. Dynamic ready video pool
      CREATE TABLE IF NOT EXISTS video_pool (
        id TEXT PRIMARY KEY,
        video_id TEXT NOT NULL UNIQUE REFERENCES videos(id) ON DELETE RESTRICT,
        generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE RESTRICT,
        canonical_model_id TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        render_profile_version TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'archived', 'disabled')),
        source_hash TEXT,
        video_hash TEXT NOT NULL,
        file_path TEXT NOT NULL,
        duration_ms INTEGER NOT NULL CHECK (duration_ms > 0),
        width INTEGER NOT NULL CHECK (width > 0),
        height INTEGER NOT NULL CHECK (height > 0),
        fps REAL NOT NULL CHECK (fps > 0),
        assigned_battle_uses INTEGER NOT NULL DEFAULT 0,
        completed_battle_uses INTEGER NOT NULL DEFAULT 0,
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_video_pool_status_model
        ON video_pool (status, canonical_model_id);
      CREATE INDEX IF NOT EXISTS idx_video_pool_demo_prompt
        ON video_pool (is_demo, status, prompt_version, render_profile_version);

      -- 8. Recoverable outbox / generation job queue
      CREATE TABLE IF NOT EXISTS generation_jobs (
        id TEXT PRIMARY KEY,
        request_key TEXT NOT NULL UNIQUE,
        canonical_model_id TEXT NOT NULL,
        model_id TEXT REFERENCES models(id) ON DELETE RESTRICT,
        prompt_id TEXT NOT NULL REFERENCES prompts(id) ON DELETE RESTRICT,
        prompt_version TEXT NOT NULL,
        generation_profile_id TEXT NOT NULL,
        render_profile_version TEXT NOT NULL,
        seed INTEGER,
        generation_id TEXT REFERENCES generations(id) ON DELETE RESTRICT,
        status TEXT NOT NULL CHECK (status IN ('queued', 'generating', 'rendering', 'ready', 'failed')),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        next_retry_at TEXT,
        lease_owner TEXT,
        lease_expires_at TEXT,
        heartbeat_at TEXT,
        error_stage TEXT,
        error_category TEXT,
        last_error TEXT,
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_generation_jobs_status_retry
        ON generation_jobs (status, next_retry_at);
      CREATE INDEX IF NOT EXISTS idx_generation_jobs_lease
        ON generation_jobs (lease_expires_at);
      CREATE INDEX IF NOT EXISTS idx_generation_jobs_model
        ON generation_jobs (canonical_model_id, status);

      -- 9. Sampling decision audit log per battle
      CREATE TABLE IF NOT EXISTS sampling_decisions (
        id TEXT PRIMARY KEY,
        battle_id TEXT NOT NULL UNIQUE REFERENCES battles(id) ON DELETE RESTRICT,
        policy_version TEXT NOT NULL,
        model_a_weight REAL NOT NULL,
        model_b_weight REAL NOT NULL,
        pair_repeat_count INTEGER NOT NULL DEFAULT 0,
        prng_seed INTEGER,
        decision_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sampling_decisions_created_at
        ON sampling_decisions (created_at DESC);

      -- 10. Rebuildable model exposure stats cache
      CREATE TABLE IF NOT EXISTS model_exposure_stats (
        canonical_model_id TEXT PRIMARY KEY,
        assigned_battles INTEGER NOT NULL DEFAULT 0,
        completed_battles INTEGER NOT NULL DEFAULT 0,
        skipped_battles INTEGER NOT NULL DEFAULT 0,
        abandoned_battles INTEGER NOT NULL DEFAULT 0,
        recent_completed_battles INTEGER NOT NULL DEFAULT 0,
        ready_video_count INTEGER NOT NULL DEFAULT 0,
        pending_job_count INTEGER NOT NULL DEFAULT 0,
        last_battle_at TEXT,
        updated_at TEXT NOT NULL
      );

      -- 11. Operational runtime settings & admin audit log
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS admin_audit_logs (
        id TEXT PRIMARY KEY,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created
        ON admin_audit_logs (created_at DESC);

      -- Backfill existing v1 records safely without altering IDs or dropping data
      UPDATE models
      SET canonical_model_id = provider_model_id
      WHERE canonical_model_id IS NULL;

      UPDATE generations
      SET canonical_model_id = (SELECT m.canonical_model_id FROM models m WHERE m.id = generations.model_id),
          provider_model_id = (SELECT m.provider_model_id FROM models m WHERE m.id = generations.model_id),
          prompt_version = (SELECT p.version FROM prompts p WHERE p.id = generations.prompt_id)
      WHERE canonical_model_id IS NULL;

      UPDATE battles
      SET model_a_id = (SELECT g.model_id FROM videos v JOIN generations g ON g.id = v.generation_id WHERE v.id = battles.video_a_id),
          model_b_id = (SELECT g.model_id FROM videos v JOIN generations g ON g.id = v.generation_id WHERE v.id = battles.video_b_id),
          canonical_model_a_id = (SELECT m.canonical_model_id FROM videos v JOIN generations g ON g.id = v.generation_id JOIN models m ON m.id = g.model_id WHERE v.id = battles.video_a_id),
          canonical_model_b_id = (SELECT m.canonical_model_id FROM videos v JOIN generations g ON g.id = v.generation_id JOIN models m ON m.id = g.model_id WHERE v.id = battles.video_b_id)
      WHERE model_a_id IS NULL OR model_b_id IS NULL;

      INSERT OR IGNORE INTO video_pool (
        id, video_id, generation_id, canonical_model_id, prompt_version, render_profile_version,
        status, source_hash, video_hash, file_path, duration_ms, width, height, fps,
        assigned_battle_uses, completed_battle_uses, is_demo, created_at
      )
      SELECT
        'vp_' || v.id,
        v.id,
        v.generation_id,
        COALESCE(g.canonical_model_id, m.canonical_model_id, m.provider_model_id),
        COALESCE(g.prompt_version, p.version),
        COALESCE(v.render_profile_version, '1080p30-h264-silent-v1'),
        CASE WHEN v.is_eligible = 1 AND m.is_active = 1 THEN 'ready' ELSE 'disabled' END,
        g.source_hash,
        v.sha256,
        v.video_path,
        v.duration_ms,
        v.width,
        v.height,
        v.fps,
        0,
        0,
        v.is_demo,
        v.created_at
      FROM videos v
      JOIN generations g ON g.id = v.generation_id
      JOIN models m ON m.id = g.model_id
      JOIN prompts p ON p.id = g.prompt_id;

      INSERT OR IGNORE INTO model_exposure_stats (
        canonical_model_id, assigned_battles, completed_battles, skipped_battles,
        abandoned_battles, recent_completed_battles, ready_video_count, pending_job_count,
        last_battle_at, updated_at
      )
      SELECT
        COALESCE(m.canonical_model_id, m.provider_model_id) AS canonical_model_id,
        0, 0, 0, 0, 0,
        COUNT(CASE WHEN vp.status = 'ready' THEN 1 END),
        0,
        mr.last_battle_at,
        COALESCE(mr.updated_at, m.created_at)
      FROM models m
      LEFT JOIN video_pool vp ON vp.canonical_model_id = COALESCE(m.canonical_model_id, m.provider_model_id) AND vp.is_demo = m.is_demo
      LEFT JOIN model_ratings mr ON mr.model_id = m.id
      GROUP BY COALESCE(m.canonical_model_id, m.provider_model_id);
    `,
  },
];
