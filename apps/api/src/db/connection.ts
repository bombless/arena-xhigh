import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { PROMPT_V1 } from '@hma/shared';
import { MIGRATIONS } from './schema.js';
import { createUlid, nowIso } from '../utils/id.js';

export type ArenaDatabase = Database.Database;

export interface OpenDatabaseOptions {
  databasePath: string;
  initialEloRating?: number;
  seedDefaultPrompt?: boolean;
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
