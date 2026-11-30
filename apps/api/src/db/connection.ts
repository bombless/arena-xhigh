import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { PROMPT_V1 } from '@hma/shared';
import type { AppConfig } from '../config.js';
import { MIGRATIONS } from './schema.js';
import { createUlid, nowIso } from '../utils/id.js';

export type ArenaDatabase = Database.Database;

export interface OpenDatabaseOptions {
  databasePath: string;
  initialEloRating?: number;
  seedDefaultPrompt?: boolean;
  config?: AppConfig;
}

export function openDatabase(options: OpenDatabaseOptions): ArenaDatabase {
  const { databasePath, seedDefaultPrompt = true } = options;

  if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }

  const db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');

  applyMigrations(db);

  if (seedDefaultPrompt) {
    ensureBaselinePrompt(db);
  }

  if (options.config) {
    ensureDefaultModelSources(db, options.config);
  }

  return db;
}

export function applyMigrations(db: ArenaDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const getApplied = db.prepare<[], { version: number }>('SELECT version FROM schema_migrations');
  const applied = new Set(getApplied.all().map((row) => row.version));

  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) {
      continue;
    }

    const runMigration = db.transaction(() => {
      db.exec(migration.sql);
      insertMigration.run(migration.version, migration.name, nowIso());
    });
    runMigration();
  }
}

export function ensureBaselinePrompt(db: ArenaDatabase): string {
  const existing = db
    .prepare<[string], { id: string }>('SELECT id FROM prompts WHERE version = ?')
    .get(PROMPT_V1.version);

  if (existing) {
    return existing.id;
  }

  const id = createUlid();
  db.prepare(
    `INSERT INTO prompts (
      id, version, title, prompt_text, spec_json, change_notes, is_active, is_demo, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)`,
  ).run(
    id,
    PROMPT_V1.version,
    PROMPT_V1.title,
    PROMPT_V1.promptText,
    JSON.stringify(PROMPT_V1.spec),
    PROMPT_V1.changeNotes,
    nowIso(),
  );

  return id;
}

export function initializeModelRatingRow(
  db: ArenaDatabase,
  modelId: string,
  initialRating: number,
  isDemo: boolean,
): void {
  db.prepare(
    `INSERT OR IGNORE INTO model_ratings (
      model_id, rating, wins, losses, ties, both_bad_count, scored_matches, last_battle_at, is_demo, updated_at
    ) VALUES (?, ?, 0, 0, 0, 0, 0, NULL, ?, ?)`,
  ).run(modelId, initialRating, isDemo ? 1 : 0, nowIso());
}

export function ensureDefaultModelSources(db: ArenaDatabase, config: AppConfig): void {
  const now = nowIso();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO model_sources (
      id, source_type, name, config_json, enabled, is_stale, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 1, 0, ?, ?)`,
  );

  insert.run(
    'src_openrouter_catalog',
    'openrouter_catalog',
    'OpenRouter Models Catalog',
    JSON.stringify({ baseUrl: config.openrouterBaseUrl }),
    now,
    now,
  );

  for (const kSource of config.kaggleSources) {
    const slugKey = `${kSource.ownerSlug}_${kSource.benchmarkSlug}`.replace(/[^a-zA-Z0-9_]/g, '_');
    insert.run(
      `src_kaggle_${slugKey}`,
      'kaggle_benchmark',
      kSource.name ?? `Kaggle ${kSource.ownerSlug}/${kSource.benchmarkSlug}`,
      JSON.stringify({
        ownerSlug: kSource.ownerSlug,
        benchmarkSlug: kSource.benchmarkSlug,
        versionNumber: kSource.versionNumber ?? 1,
      }),
      now,
      now,
    );
  }
}

export function getSystemSetting<T>(db: ArenaDatabase, key: string, fallback: T): T {
  const row = db
    .prepare<[string], { value_json: string }>('SELECT value_json FROM system_settings WHERE key = ?')
    .get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

export function setSystemSetting(db: ArenaDatabase, key: string, value: unknown): void {
  db.prepare(
    `INSERT INTO system_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), nowIso());
}

export function recordAdminAudit(
  db: ArenaDatabase,
  action: string,
  targetType: string,
  targetId: string | null,
  details: Record<string, unknown> = {},
): void {
  db.prepare(
    `INSERT INTO admin_audit_logs (id, action, target_type, target_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(createUlid(), action, targetType, targetId, JSON.stringify(details), nowIso());
}

export function checkpointWal(db: ArenaDatabase): unknown {
  return db.pragma('wal_checkpoint(TRUNCATE)');
}

export async function backupSqliteDatabase(
  db: ArenaDatabase,
  destinationPath: string,
): Promise<{ backupPath: string; sizeBytes: number; createdAt: string }> {
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  await db.backup(destinationPath);
  const stat = fs.statSync(destinationPath);
  return {
    backupPath: destinationPath,
    sizeBytes: stat.size,
    createdAt: nowIso(),
  };
}
