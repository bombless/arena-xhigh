export const PROJECT_NAME = 'Harmonic Mean Arena';
export const API_PREFIX = '/api/v1';

export const VOTE_CHOICES = ['A_WIN', 'B_WIN', 'TIE', 'BOTH_BAD'] as const;
export type VoteChoice = (typeof VOTE_CHOICES)[number];

export const BATTLE_ACTIONS = ['A_WIN', 'B_WIN', 'TIE', 'BOTH_BAD', 'SKIP'] as const;
export type BattleAction = (typeof BATTLE_ACTIONS)[number];

export const GENERATION_STATUSES = [
  'queued',
  'generating',
  'generated',
  'rendering',
  'ready',
  'rendered',
  'failed',
] as const;
export type GenerationStatus = (typeof GENERATION_STATUSES)[number];

export const JOB_STATUSES = ['queued', 'generating', 'rendering', 'ready', 'failed'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const CAPABILITY_STATUSES = [
  'unchecked',
  'passed',
  'failed',
  'temporarily_unavailable',
] as const;
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number];

export const ALIAS_MATCH_METHODS = ['manual', 'exact', 'normalized'] as const;
export type AliasMatchMethod = (typeof ALIAS_MATCH_METHODS)[number];

export const ALIAS_REVIEW_STATUSES = ['approved', 'pending', 'rejected'] as const;
export type AliasReviewStatus = (typeof ALIAS_REVIEW_STATUSES)[number];

export const SOURCE_TYPES = ['openrouter_catalog', 'kaggle_benchmark', 'manual_import'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const VIDEO_POOL_STATUSES = ['ready', 'archived', 'disabled'] as const;
export type VideoPoolStatus = (typeof VIDEO_POOL_STATUSES)[number];

export const BATTLE_STATUSES = ['open', 'voted', 'skipped', 'disabled'] as const;
export type BattleStatus = (typeof BATTLE_STATUSES)[number];

export const DATASET_SCOPES = ['real', 'demo'] as const;
export type DatasetScope = (typeof DATASET_SCOPES)[number];

export const DEFAULT_ELO_INITIAL_RATING = 1000;
export const DEFAULT_ELO_K_FACTOR = 32;
export const DEFAULT_MIN_SAMPLE_THRESHOLD = 10;

export const SAMPLING_POLICY_VERSION = 'v1.0.0';
export const DEFAULT_GENERATION_PROFILE_ID = 'hf-html-v1';
export const DEFAULT_RENDER_PROFILE_VERSION = '1080p30-h264-silent-v1';

export const DEFAULT_POOL_CONFIG = {
  initialPoolSize: 10,
  targetPoolSize: 20,
  softPoolCap: 30,
  newVideosPerBattle: 1,
  globalRenderConcurrency: 1,
  perModelGenerationConcurrency: 1,
  maxGenerationRetries: 2,
  maxPendingJobs: 10,
  minimumModelBattles: 5,
  newcomerBonusBattles: 5,
  eloExplorationScale: 200,
  maxEloExplorationFactor: 1.5,
  dailyJobLimit: 30,
  dailyBudgetUsd: 5,
  perModelCooldownMinutes: 5,
  jobLeaseSeconds: 300,
  lowDiskThresholdBytes: 1024 * 1024 * 1024,
} as const;

export const DEFAULT_VIDEO_SPEC = {
  width: 1920,
  height: 1080,
  fps: 30,
  targetDurationMs: 15000,
  minDurationMs: 12000,
  maxDurationMs: 18000,
  container: 'mp4',
  codec: 'h264',
  audioPolicy: 'silent',
  maxFileSizeBytes: 50 * 1024 * 1024,
  allowedFonts: ['Inter', 'IBM Plex Sans', 'IBM Plex Mono', 'JetBrains Mono', 'STIX Two Text'],
} as const;

export const PROMPT_V1 = {
  version: 'v1.0.0',
  title: 'Geometric Explanation of the Harmonic Mean',
  promptText: [
    'Create a deterministic 15-second (12-18s acceptable) 1920x1080 @ 30fps silent HyperFrames animation explaining the geometric meaning of the harmonic mean H(a, b) = 2ab / (a + b) for two positive real numbers a > 0 and b > 0.',
    '',
    'Requirements:',
    '1. Introduce two distinct positive quantities a and b visually (for example: trapezoid parallel sides / crossed ladders / semicircle diameters / dual-rate round trip).',
    '2. Show step-by-step geometric construction and labeling leading to the segment or rate equal to H(a, b) = 2ab / (a + b).',
    '3. Keep mathematical notation accurate, variables unambiguously defined, and graphic proportions faithful to the labeled lengths.',
    '4. Use clean dark-ground geometry typography, smooth seekable GSAP or requestAnimationFrame-compatible timeline keyframes, and zero audio.',
    '5. Output a self-contained HyperFrames HTML/CSS/JS project.',
  ].join('\n'),
  spec: {
    ...DEFAULT_VIDEO_SPEC,
    mathChecklist: [
      'Defines a > 0 and b > 0 explicitly',
      'Formula stated accurately as H(a, b) = 2ab / (a + b) or 2 / (1/a + 1/b)',
      'Geometric construction accurately corresponds to H(a, b) (e.g., trapezoid parallel midline through diagonal intersection, crossed-ladders height 1/h = 1/a + 1/b, or semicircle harmonic segment)',
      'Visual proportions stay consistent with algebraic labels throughout animation',
      'Concludes clearly showing relationship to arithmetic/geometric mean or formula synthesis',
    ],
  },
  changeNotes:
    'Initial benchmark baseline prompt v1.0.0 for geometric explanation of harmonic mean.',
} as const;
