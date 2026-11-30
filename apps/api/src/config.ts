import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import {
  DEFAULT_ELO_INITIAL_RATING,
  DEFAULT_ELO_K_FACTOR,
  DEFAULT_GENERATION_PROFILE_ID,
  DEFAULT_MIN_SAMPLE_THRESHOLD,
  DEFAULT_POOL_CONFIG,
  DEFAULT_RENDER_PROFILE_VERSION,
} from '@hma/shared';

loadDotenv({ path: path.resolve(process.cwd(), '.env') });

export interface KaggleSourceConfig {
  ownerSlug: string;
  benchmarkSlug: string;
  versionNumber?: number;
  name?: string;
}

export interface AppConfig {
  nodeEnv: string;
  port: number;
  host: string;
  databasePath: string;
  mediaDir: string;
  generationsDir: string;
  backupDir: string;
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
  // Dynamic pool & sampling parameters
  initialPoolSize: number;
  targetPoolSize: number;
  softPoolCap: number;
  newVideosPerBattle: number;
  globalRenderConcurrency: number;
  perModelGenerationConcurrency: number;
  maxGenerationRetries: number;
  maxPendingJobs: number;
  minimumModelBattles: number;
  newcomerBonusBattles: number;
  eloExplorationScale: number;
  maxEloExplorationFactor: number;
  // Budget, worker & provider parameters
  dailyJobLimit: number;
  dailyBudgetUsd: number;
  perModelCooldownMinutes: number;
  jobLeaseSeconds: number;
  workerPollIntervalMs: number;
  workerEnabled: boolean;
  generationPaused: boolean;
  openrouterApiKey: string | null;
  openrouterBaseUrl: string;
  kaggleApiToken: string | null;
  kaggleSources: KaggleSourceConfig[];
  hyperframesQuality: string;
  hyperframesDocker: boolean;
  hyperframesTimeoutMs: number;
  generationProfileId: string;
  renderProfileVersion: string;
  lowDiskThresholdBytes: number;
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

function parseKaggleSources(raw: string | undefined): KaggleSourceConfig[] {
  const defaults: KaggleSourceConfig[] = [
    {
      ownerSlug: 'heygen',
      benchmarkSlug: 'code2video-arena',
      versionNumber: 1,
      name: 'Kaggle Code2Video Arena',
    },
    {
      ownerSlug: 'heygen',
      benchmarkSlug: 'code2video',
      versionNumber: 1,
      name: 'Kaggle Code2Video Bench',
    },
  ];
  if (!raw || raw.trim() === '') return defaults;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return defaults;
    const valid = parsed.filter(
      (item): item is KaggleSourceConfig =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as KaggleSourceConfig).ownerSlug === 'string' &&
        typeof (item as KaggleSourceConfig).benchmarkSlug === 'string',
    );
    return valid.length > 0 ? valid : defaults;
  } catch {
    return defaults;
  }
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const cwd = process.cwd();
  const corsRaw = process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173';
  const corsOrigins = corsRaw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const adminTokenRaw = process.env.ADMIN_TOKEN?.trim() ?? '';
  const openrouterKeyRaw = process.env.OPENROUTER_API_KEY?.trim() ?? '';
  const kaggleTokenRaw = process.env.KAGGLE_API_TOKEN?.trim() ?? '';

  const base: AppConfig = {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: parseNumber(process.env.PORT, 3001),
    host: process.env.HOST ?? '127.0.0.1',
    databasePath: path.resolve(cwd, process.env.DATABASE_PATH ?? './data/arena.sqlite'),
    mediaDir: path.resolve(cwd, process.env.MEDIA_DIR ?? './data/videos'),
    generationsDir: path.resolve(cwd, process.env.GENERATIONS_DIR ?? './data/generations'),
    backupDir: path.resolve(cwd, process.env.BACKUP_DIR ?? './data/backups'),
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
    initialPoolSize: parseNumber(process.env.INITIAL_POOL_SIZE, DEFAULT_POOL_CONFIG.initialPoolSize),
    targetPoolSize: parseNumber(process.env.TARGET_POOL_SIZE, DEFAULT_POOL_CONFIG.targetPoolSize),
    softPoolCap: parseNumber(process.env.SOFT_POOL_CAP, DEFAULT_POOL_CONFIG.softPoolCap),
    newVideosPerBattle: parseNumber(
      process.env.NEW_VIDEOS_PER_BATTLE,
      DEFAULT_POOL_CONFIG.newVideosPerBattle,
    ),
    globalRenderConcurrency: parseNumber(
      process.env.GLOBAL_RENDER_CONCURRENCY,
      DEFAULT_POOL_CONFIG.globalRenderConcurrency,
    ),
    perModelGenerationConcurrency: parseNumber(
      process.env.PER_MODEL_GENERATION_CONCURRENCY,
      DEFAULT_POOL_CONFIG.perModelGenerationConcurrency,
    ),
    maxGenerationRetries: parseNumber(
      process.env.MAX_GENERATION_RETRIES,
      DEFAULT_POOL_CONFIG.maxGenerationRetries,
    ),
    maxPendingJobs: parseNumber(process.env.MAX_PENDING_JOBS, DEFAULT_POOL_CONFIG.maxPendingJobs),
    minimumModelBattles: parseNumber(
      process.env.MINIMUM_MODEL_BATTLES,
      DEFAULT_POOL_CONFIG.minimumModelBattles,
    ),
    newcomerBonusBattles: parseNumber(
      process.env.NEWCOMER_BONUS_BATTLES,
      DEFAULT_POOL_CONFIG.newcomerBonusBattles,
    ),
    eloExplorationScale: parseNumber(
      process.env.ELO_EXPLORATION_SCALE,
      DEFAULT_POOL_CONFIG.eloExplorationScale,
    ),
    maxEloExplorationFactor: parseNumber(
      process.env.MAX_ELO_EXPLORATION_FACTOR,
      DEFAULT_POOL_CONFIG.maxEloExplorationFactor,
    ),
    dailyJobLimit: parseNumber(process.env.DAILY_JOB_LIMIT, DEFAULT_POOL_CONFIG.dailyJobLimit),
    dailyBudgetUsd: parseNumber(process.env.DAILY_BUDGET_USD, DEFAULT_POOL_CONFIG.dailyBudgetUsd),
    perModelCooldownMinutes: parseNumber(
      process.env.PER_MODEL_COOLDOWN_MINUTES,
      DEFAULT_POOL_CONFIG.perModelCooldownMinutes,
    ),
    jobLeaseSeconds: parseNumber(process.env.JOB_LEASE_SECONDS, DEFAULT_POOL_CONFIG.jobLeaseSeconds),
    workerPollIntervalMs: parseNumber(process.env.WORKER_POLL_INTERVAL_MS, 3000),
    workerEnabled: parseBoolean(process.env.WORKER_ENABLED, false),
    generationPaused: parseBoolean(process.env.GENERATION_PAUSED, false),
    openrouterApiKey: openrouterKeyRaw.length > 0 ? openrouterKeyRaw : null,
    openrouterBaseUrl: (process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1').replace(
      /\/+$/,
      '',
    ),
    kaggleApiToken: kaggleTokenRaw.length > 0 ? kaggleTokenRaw : null,
    kaggleSources: parseKaggleSources(process.env.KAGGLE_SOURCES_JSON),
    hyperframesQuality: process.env.HYPERFRAMES_QUALITY ?? 'high',
    hyperframesDocker: parseBoolean(process.env.HYPERFRAMES_DOCKER, false),
    hyperframesTimeoutMs: parseNumber(process.env.HYPERFRAMES_TIMEOUT_MS, 180_000),
    generationProfileId: process.env.GENERATION_PROFILE_ID ?? DEFAULT_GENERATION_PROFILE_ID,
    renderProfileVersion: process.env.RENDER_PROFILE_VERSION ?? DEFAULT_RENDER_PROFILE_VERSION,
    lowDiskThresholdBytes: parseNumber(
      process.env.LOW_DISK_THRESHOLD_BYTES,
      DEFAULT_POOL_CONFIG.lowDiskThresholdBytes,
    ),
  };

  return { ...base, ...overrides };
}
