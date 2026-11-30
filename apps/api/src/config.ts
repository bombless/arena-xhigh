import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import {
  DEFAULT_ELO_INITIAL_RATING,
  DEFAULT_ELO_K_FACTOR,
  DEFAULT_MIN_SAMPLE_THRESHOLD,
} from '@hma/shared';

loadDotenv({ path: path.resolve(process.cwd(), '.env') });

export interface AppConfig {
  nodeEnv: string;
  port: number;
  host: string;
  databasePath: string;
  mediaDir: string;
  videoBaseUrl: string;
  corsOrigins: string[];
  voterHashSalt: string;
  adminToken: string | null;
  allowDemoMode: boolean;
  revealAfterVote: boolean;
  revealHistoryModels: boolean;
  recordSkipEvents: boolean;
  eloInitialRating: number;
  eloKFactor: number;
  minSampleThreshold: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  voteRateLimitMax: number;
  voteRateLimitWindowMs: number;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return value.toLowerCase() === 'true' || value === '1';
}

function parseNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const cwd = process.cwd();
  const corsRaw = process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173';
  const corsOrigins = corsRaw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const adminTokenRaw = process.env.ADMIN_TOKEN?.trim() ?? '';

  const base: AppConfig = {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: parseNumber(process.env.PORT, 3001),
    host: process.env.HOST ?? '127.0.0.1',
    databasePath: path.resolve(cwd, process.env.DATABASE_PATH ?? './data/arena.sqlite'),
    mediaDir: path.resolve(cwd, process.env.MEDIA_DIR ?? './data/videos'),
    videoBaseUrl: (process.env.VIDEO_BASE_URL ?? '/media').replace(/\/+$/, ''),
    corsOrigins,
    voterHashSalt: process.env.VOTER_HASH_SALT ?? 'dev-only-change-me-in-production-32chars',
    adminToken: adminTokenRaw.length > 0 ? adminTokenRaw : null,
    allowDemoMode: parseBoolean(process.env.ALLOW_DEMO_MODE, true),
    revealAfterVote: parseBoolean(process.env.REVEAL_AFTER_VOTE, true),
    revealHistoryModels: parseBoolean(process.env.REVEAL_HISTORY_MODELS, true),
    recordSkipEvents: parseBoolean(process.env.RECORD_SKIP_EVENTS, true),
    eloInitialRating: parseNumber(process.env.ELO_INITIAL_RATING, DEFAULT_ELO_INITIAL_RATING),
    eloKFactor: parseNumber(process.env.ELO_K_FACTOR, DEFAULT_ELO_K_FACTOR),
    minSampleThreshold: parseNumber(process.env.MIN_SAMPLE_THRESHOLD, DEFAULT_MIN_SAMPLE_THRESHOLD),
    rateLimitMax: parseNumber(process.env.RATE_LIMIT_MAX, 120),
    rateLimitWindowMs: parseNumber(process.env.RATE_LIMIT_WINDOW_MS, 60_000),
    voteRateLimitMax: parseNumber(process.env.VOTE_RATE_LIMIT_MAX, 30),
    voteRateLimitWindowMs: parseNumber(process.env.VOTE_RATE_LIMIT_WINDOW_MS, 60_000),
  };

  return { ...base, ...overrides };
}
