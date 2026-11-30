import { z } from 'zod';
import {
  ALIAS_MATCH_METHODS,
  ALIAS_REVIEW_STATUSES,
  BATTLE_STATUSES,
  CAPABILITY_STATUSES,
  DATASET_SCOPES,
  GENERATION_STATUSES,
  JOB_STATUSES,
  SOURCE_TYPES,
  VIDEO_POOL_STATUSES,
  VOTE_CHOICES,
} from './constants.js';

export const VoteChoiceSchema = z.enum(VOTE_CHOICES);
export const BattleStatusSchema = z.enum(BATTLE_STATUSES);
export const GenerationStatusSchema = z.enum(GENERATION_STATUSES);
export const DatasetScopeSchema = z.enum(DATASET_SCOPES);
export const JobStatusSchema = z.enum(JOB_STATUSES);
export const CapabilityStatusSchema = z.enum(CAPABILITY_STATUSES);
export const AliasMatchMethodSchema = z.enum(ALIAS_MATCH_METHODS);
export const AliasReviewStatusSchema = z.enum(ALIAS_REVIEW_STATUSES);
export const SourceTypeSchema = z.enum(SOURCE_TYPES);
export const VideoPoolStatusSchema = z.enum(VIDEO_POOL_STATUSES);

export const VideoSpecSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  targetDurationMs: z.number().int().positive(),
  minDurationMs: z.number().int().positive(),
  maxDurationMs: z.number().int().positive(),
  container: z.string().min(1),
  codec: z.string().min(1),
  audioPolicy: z.enum(['silent', 'optional', 'required']),
  maxFileSizeBytes: z.number().int().positive(),
  allowedFonts: z.array(z.string()).default([]),
  mathChecklist: z.array(z.string()).default([]),
});
export type VideoSpec = z.infer<typeof VideoSpecSchema>;

export const PromptSummarySchema = z.object({
  id: z.string(),
  version: z.string(),
  title: z.string(),
  promptText: z.string(),
  spec: VideoSpecSchema,
  changeNotes: z.string(),
  isActive: z.boolean(),
  isDemo: z.boolean(),
  createdAt: z.string(),
});
export type PromptSummary = z.infer<typeof PromptSummarySchema>;

/**
 * Public anonymous video payload for the Arena voting interface.
 * Must NEVER expose modelId, provider, displayName, or original source filenames.
 */
export const AnonymousVideoSchema = z.object({
  id: z.string(),
  url: z.string(),
  durationMs: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  isDemo: z.boolean(),
});
export type AnonymousVideo = z.infer<typeof AnonymousVideoSchema>;

export const NextBattleResponseSchema = z.object({
  battle: z
    .object({
      id: z.string(),
      promptVersion: z.string(),
      promptTitle: z.string(),
      createdAt: z.string(),
      isDemo: z.boolean(),
      videoA: AnonymousVideoSchema,
      videoB: AnonymousVideoSchema,
    })
    .nullable(),
  emptyReason: z.string().nullable(),
  scope: DatasetScopeSchema,
  meta: z.object({
    eligibleVideos: z.number().int().nonnegative(),
    activeModels: z.number().int().nonnegative(),
    totalOfficialVotes: z.number().int().nonnegative(),
    totalDemoVotes: z.number().int().nonnegative(),
    demoAvailable: z.boolean(),
  }),
});
export type NextBattleResponse = z.infer<typeof NextBattleResponseSchema>;

export const SubmitVoteRequestSchema = z.object({
  choice: VoteChoiceSchema,
  voterToken: z.string().trim().min(8).max(128),
  idempotencyKey: z.string().trim().min(8).max(128),
});
export type SubmitVoteRequest = z.infer<typeof SubmitVoteRequestSchema>;

export const RevealedModelSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  provider: z.string(),
  providerModelId: z.string(),
  modelVersion: z.string().nullable(),
  isDemo: z.boolean(),
});
export type RevealedModel = z.infer<typeof RevealedModelSchema>;

export const SubmitVoteResponseSchema = z.object({
  accepted: z.boolean(),
  duplicate: z.boolean(),
  battleId: z.string(),
  choice: VoteChoiceSchema,
  isDemo: z.boolean(),
  eloUpdated: z.boolean(),
  reveal: z
    .object({
      modelA: RevealedModelSchema,
      modelB: RevealedModelSchema,
      deltaA: z.number(),
      deltaB: z.number(),
      ratingAfterA: z.number(),
      ratingAfterB: z.number(),
    })
    .nullable(),
});
export type SubmitVoteResponse = z.infer<typeof SubmitVoteResponseSchema>;

export const SkipBattleRequestSchema = z.object({
  voterToken: z.string().trim().min(8).max(128),
  reason: z.string().trim().max(240).optional(),
});
export type SkipBattleRequest = z.infer<typeof SkipBattleRequestSchema>;

export const SkipBattleResponseSchema = z.object({
  skipped: z.boolean(),
  battleId: z.string(),
});
export type SkipBattleResponse = z.infer<typeof SkipBattleResponseSchema>;

export const LeaderboardEntrySchema = z.object({
  rank: z.number().int().positive(),
  modelId: z.string(),
  displayName: z.string(),
  provider: z.string(),
  providerModelId: z.string(),
  modelVersion: z.string().nullable(),
  rating: z.number(),
  scoredMatches: z.number().int().nonnegative(),
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  ties: z.number().int().nonnegative(),
  bothBadCount: z.number().int().nonnegative(),
  winRate: z.number().nullable(),
  scoreRate: z.number().nullable(),
  lowSample: z.boolean(),
  lastBattleAt: z.string().nullable(),
  isDemo: z.boolean(),
});
export type LeaderboardEntry = z.infer<typeof LeaderboardEntrySchema>;

export const LeaderboardResponseSchema = z.object({
  scope: DatasetScopeSchema,
  promptVersion: z.string().nullable(),
  availablePromptVersions: z.array(z.string()),
  minSampleThreshold: z.number().int().positive(),
  eloConfig: z.object({
    initialRating: z.number(),
    kFactor: z.number(),
  }),
  entries: z.array(LeaderboardEntrySchema),
});
export type LeaderboardResponse = z.infer<typeof LeaderboardResponseSchema>;

export const StatsOverviewResponseSchema = z.object({
  scope: DatasetScopeSchema,
  totalVotes: z.number().int().nonnegative(),
  totalBattles: z.number().int().nonnegative(),
  completedBattles: z.number().int().nonnegative(),
  skippedBattles: z.number().int().nonnegative(),
  participatingModels: z.number().int().nonnegative(),
  eligibleVideos: z.number().int().nonnegative(),
  outcomes: z.object({
    aWin: z.number().int().nonnegative(),
    bWin: z.number().int().nonnegative(),
    tie: z.number().int().nonnegative(),
    bothBad: z.number().int().nonnegative(),
  }),
  lastVoteAt: z.string().nullable(),
});
export type StatsOverviewResponse = z.infer<typeof StatsOverviewResponseSchema>;

export const RatingHistoryPointSchema = z.object({
  eventIndex: z.number().int().nonnegative(),
  timestamp: z.string(),
  rating: z.number(),
  delta: z.number(),
});

export const ModelRatingSeriesSchema = z.object({
  modelId: z.string(),
  displayName: z.string(),
  provider: z.string(),
  isDemo: z.boolean(),
  points: z.array(RatingHistoryPointSchema),
});

export const RatingsHistoryResponseSchema = z.object({
  scope: DatasetScopeSchema,
  initialRating: z.number(),
  series: z.array(ModelRatingSeriesSchema),
});
export type RatingsHistoryResponse = z.infer<typeof RatingsHistoryResponseSchema>;

export const HistoryEntrySchema = z.object({
  battleId: z.string(),
  promptVersion: z.string(),
  status: BattleStatusSchema,
  choice: VoteChoiceSchema.nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  isDemo: z.boolean(),
  modelsRevealed: z.boolean(),
  sideA: z.object({
    videoId: z.string(),
    videoUrl: z.string().nullable(),
    modelName: z.string().nullable(),
    provider: z.string().nullable(),
  }),
  sideB: z.object({
    videoId: z.string(),
    videoUrl: z.string().nullable(),
    modelName: z.string().nullable(),
    provider: z.string().nullable(),
  }),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export const HistoryResponseSchema = z.object({
  scope: DatasetScopeSchema,
  modelsRevealed: z.boolean(),
  totalCount: z.number().int().nonnegative(),
  items: z.array(HistoryEntrySchema),
});
export type HistoryResponse = z.infer<typeof HistoryResponseSchema>;

export const MethodologyResponseSchema = z.object({
  projectName: z.string(),
  activePrompt: PromptSummarySchema.nullable(),
  prompts: z.array(PromptSummarySchema),
  models: z.array(
    z.object({
      id: z.string(),
      displayName: z.string(),
      provider: z.string(),
      providerModelId: z.string(),
      modelVersion: z.string().nullable(),
      notes: z.string().nullable(),
      isDemo: z.boolean(),
      createdAt: z.string(),
      eligibleVideoCount: z.number().int().nonnegative(),
    }),
  ),
  eloConfig: z.object({
    initialRating: z.number(),
    kFactor: z.number(),
    minSampleThreshold: z.number().int(),
  }),
  disclosures: z.object({
    blindTestingNote: z.string(),
    sampleSizeWarning: z.string(),
    privacyNote: z.string(),
    affiliationDisclaimer: z.string(),
    hyperframesAttribution: z.string(),
  }),
});
export type MethodologyResponse = z.infer<typeof MethodologyResponseSchema>;

export const DataExportSummarySchema = z.object({
  exportedAt: z.string(),
  scope: DatasetScopeSchema,
  promptVersions: z.number().int().nonnegative(),
  models: z.number().int().nonnegative(),
  videos: z.number().int().nonnegative(),
  votes: z.number().int().nonnegative(),
});
export type DataExportSummary = z.infer<typeof DataExportSummarySchema>;

export const CreatePromptInputSchema = z.object({
  version: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(200),
  promptText: z.string().trim().min(10),
  spec: VideoSpecSchema,
  changeNotes: z.string().trim().default(''),
  isActive: z.boolean().default(true),
  isDemo: z.boolean().default(false),
});
export type CreatePromptInput = z.infer<typeof CreatePromptInputSchema>;

export const CreateModelInputSchema = z.object({
  provider: z.string().trim().min(1).max(64),
  providerModelId: z.string().trim().min(1).max(200),
  displayName: z.string().trim().min(1).max(120),
  modelVersion: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  isActive: z.boolean().default(true),
  isDemo: z.boolean().default(false),
});
export type CreateModelInput = z.infer<typeof CreateModelInputSchema>;

// =============================================================================
// Dynamic Pool Battles & Readiness (design-details.md §11)
// =============================================================================

export const CreateBattleRequestSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
  scope: DatasetScopeSchema.default('real'),
  voterToken: z.string().trim().max(128).optional(),
});
export type CreateBattleRequest = z.infer<typeof CreateBattleRequestSchema>;

/**
 * Strictly opaque public video slot returned in Battle APIs.
 * Must NEVER expose videoId, modelId, provider, generationId, or source paths.
 */
export const BattleVideoSlotSchema = z.object({
  videoUrl: z.string(),
  durationMs: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  isDemo: z.boolean(),
});
export type BattleVideoSlot = z.infer<typeof BattleVideoSlotSchema>;

export const BattlePayloadSchema = z.object({
  battleId: z.string(),
  status: z.enum(['ready', 'voted', 'skipped', 'disabled']),
  promptVersion: z.string(),
  promptTitle: z.string(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  isDemo: z.boolean(),
  videos: z.object({
    A: BattleVideoSlotSchema,
    B: BattleVideoSlotSchema,
  }),
  vote: SubmitVoteResponseSchema.nullable().optional(),
  meta: z.object({
    poolReadyCount: z.number().int().nonnegative(),
    initialPoolSize: z.number().int().positive(),
    activeModels: z.number().int().nonnegative(),
    totalOfficialVotes: z.number().int().nonnegative(),
    totalDemoVotes: z.number().int().nonnegative(),
    demoAvailable: z.boolean(),
  }),
});
export type BattlePayload = z.infer<typeof BattlePayloadSchema>;

export const PoolNotReadyResponseSchema = z.object({
  error: z.literal('pool_not_ready'),
  message: z.string(),
  retryAfterSeconds: z.number().int().positive(),
  scope: DatasetScopeSchema,
  meta: z.object({
    readyVideos: z.number().int().nonnegative(),
    requiredVideos: z.number().int().positive(),
    distinctReadyModels: z.number().int().nonnegative(),
    requiredDistinctModels: z.number().int().positive(),
    pendingJobs: z.number().int().nonnegative(),
    activeModels: z.number().int().nonnegative(),
    totalOfficialVotes: z.number().int().nonnegative(),
    totalDemoVotes: z.number().int().nonnegative(),
    demoAvailable: z.boolean(),
  }),
});
export type PoolNotReadyResponse = z.infer<typeof PoolNotReadyResponseSchema>;

// =============================================================================
// Admin: Model Catalog, Sources, Aliases, Jobs, Pool, Sampling & Ops
// =============================================================================

export const ModelSourceSummarySchema = z.object({
  id: z.string(),
  sourceType: SourceTypeSchema,
  name: z.string(),
  config: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
  lastSyncAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  isStale: z.boolean(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
});
export type ModelSourceSummary = z.infer<typeof ModelSourceSummarySchema>;

export const AliasRecordSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  sourceName: z.string(),
  sourceType: SourceTypeSchema,
  externalModelId: z.string(),
  externalDisplayName: z.string().nullable(),
  canonicalModelId: z.string().nullable(),
  matchMethod: AliasMatchMethodSchema,
  reviewStatus: AliasReviewStatusSchema,
  notes: z.string().nullable(),
  updatedAt: z.string(),
});
export type AliasRecord = z.infer<typeof AliasRecordSchema>;

export const UpdateAliasReviewSchema = z.object({
  canonicalModelId: z.string().trim().min(1).max(200).nullable().optional(),
  reviewStatus: AliasReviewStatusSchema,
  matchMethod: AliasMatchMethodSchema.optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});
export type UpdateAliasReview = z.infer<typeof UpdateAliasReviewSchema>;

export const CatalogModelEntrySchema = z.object({
  canonicalModelId: z.string(),
  displayName: z.string(),
  provider: z.string(),
  apiModelId: z.string().nullable(),
  entrantConfigId: z.string().nullable(),
  apiCatalogExists: z.boolean(),
  kaggleCandidateExists: z.boolean(),
  aliasApproved: z.boolean(),
  capabilityStatus: CapabilityStatusSchema,
  capabilityCheckedAt: z.string().nullable(),
  capabilityError: z.string().nullable(),
  isManuallyExcluded: z.boolean(),
  isEligible: z.boolean(),
  eligibilityReason: z.record(z.string(), z.unknown()),
  retiredAt: z.string().nullable(),
  readyVideoCount: z.number().int().nonnegative(),
  pendingJobCount: z.number().int().nonnegative(),
  assignedBattles: z.number().int().nonnegative(),
  completedBattles: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type CatalogModelEntry = z.infer<typeof CatalogModelEntrySchema>;

export const AdminModelsResponseSchema = z.object({
  sources: z.array(ModelSourceSummarySchema),
  catalog: z.array(CatalogModelEntrySchema),
  pendingAliases: z.array(AliasRecordSchema),
  recentSyncRuns: z.array(
    z.object({
      id: z.string(),
      sourceId: z.string(),
      sourceName: z.string(),
      startedAt: z.string(),
      completedAt: z.string().nullable(),
      status: z.string(),
      recordCount: z.number().int().nonnegative(),
      snapshotHash: z.string().nullable(),
      errorSummary: z.string().nullable(),
    }),
  ),
});
export type AdminModelsResponse = z.infer<typeof AdminModelsResponseSchema>;

export const GenerationJobRecordSchema = z.object({
  id: z.string(),
  requestKey: z.string(),
  canonicalModelId: z.string(),
  modelId: z.string().nullable(),
  promptVersion: z.string(),
  generationProfileId: z.string(),
  renderProfileVersion: z.string(),
  seed: z.number().int().nullable(),
  generationId: z.string().nullable(),
  status: JobStatusSchema,
  attemptCount: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  nextRetryAt: z.string().nullable(),
  leaseOwner: z.string().nullable(),
  leaseExpiresAt: z.string().nullable(),
  heartbeatAt: z.string().nullable(),
  errorStage: z.string().nullable(),
  errorCategory: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type GenerationJobRecord = z.infer<typeof GenerationJobRecordSchema>;

export const PoolStatusResponseSchema = z.object({
  config: z.object({
    initialPoolSize: z.number().int().positive(),
    targetPoolSize: z.number().int().positive(),
    softPoolCap: z.number().int().positive(),
    newVideosPerBattle: z.number().int().nonnegative(),
    globalRenderConcurrency: z.number().int().positive(),
    perModelGenerationConcurrency: z.number().int().positive(),
    maxGenerationRetries: z.number().int().nonnegative(),
    maxPendingJobs: z.number().int().positive(),
    minimumModelBattles: z.number().int().positive(),
    dailyJobLimit: z.number().int().positive(),
    dailyBudgetUsd: z.number().nonnegative(),
    generationPaused: z.boolean(),
  }),
  summary: z.object({
    readyVideos: z.number().int().nonnegative(),
    distinctReadyModels: z.number().int().nonnegative(),
    eligibleModels: z.number().int().nonnegative(),
    pendingJobs: z.number().int().nonnegative(),
    activeJobs: z.number().int().nonnegative(),
    failedJobs: z.number().int().nonnegative(),
    todayJobsCreated: z.number().int().nonnegative(),
    todaySpendUsd: z.number().nonnegative(),
    diskFreeBytes: z.number().nonnegative().nullable(),
    diskLowWarning: z.boolean(),
  }),
  videos: z.array(
    z.object({
      id: z.string(),
      videoId: z.string(),
      generationId: z.string(),
      canonicalModelId: z.string(),
      displayName: z.string().nullable(),
      promptVersion: z.string(),
      renderProfileVersion: z.string(),
      status: VideoPoolStatusSchema,
      durationMs: z.number().int().positive(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      fps: z.number().positive(),
      assignedBattleUses: z.number().int().nonnegative(),
      completedBattleUses: z.number().int().nonnegative(),
      createdAt: z.string(),
    }),
  ),
  exposureStats: z.array(
    z.object({
      canonicalModelId: z.string(),
      displayName: z.string().nullable(),
      isEligible: z.boolean(),
      readyVideoCount: z.number().int().nonnegative(),
      pendingJobCount: z.number().int().nonnegative(),
      assignedBattles: z.number().int().nonnegative(),
      completedBattles: z.number().int().nonnegative(),
      skippedBattles: z.number().int().nonnegative(),
      abandonedBattles: z.number().int().nonnegative(),
      recentCompletedBattles: z.number().int().nonnegative(),
      lastBattleAt: z.string().nullable(),
    }),
  ),
});
export type PoolStatusResponse = z.infer<typeof PoolStatusResponseSchema>;

export const SamplingAuditResponseSchema = z.object({
  policyVersion: z.string(),
  totalRecordedDecisions: z.number().int().nonnegative(),
  decisions: z.array(
    z.object({
      id: z.string(),
      battleId: z.string(),
      policyVersion: z.string(),
      modelAWeight: z.number(),
      modelBWeight: z.number(),
      pairRepeatCount: z.number().int().nonnegative(),
      prngSeed: z.number().nullable(),
      decision: z.record(z.string(), z.unknown()),
      createdAt: z.string(),
    }),
  ),
});
export type SamplingAuditResponse = z.infer<typeof SamplingAuditResponseSchema>;

export const SystemControlsUpdateSchema = z.object({
  generationPaused: z.boolean().optional(),
  dailyJobLimit: z.number().int().positive().optional(),
  dailyBudgetUsd: z.number().nonnegative().optional(),
  initialPoolSize: z.number().int().positive().optional(),
  targetPoolSize: z.number().int().positive().optional(),
  softPoolCap: z.number().int().positive().optional(),
});
export type SystemControlsUpdate = z.infer<typeof SystemControlsUpdateSchema>;
