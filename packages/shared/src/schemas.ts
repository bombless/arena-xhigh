import { z } from 'zod';
import { BATTLE_STATUSES, DATASET_SCOPES, GENERATION_STATUSES, VOTE_CHOICES } from './constants.js';

export const VoteChoiceSchema = z.enum(VOTE_CHOICES);
export const BattleStatusSchema = z.enum(BATTLE_STATUSES);
export const GenerationStatusSchema = z.enum(GENERATION_STATUSES);
export const DatasetScopeSchema = z.enum(DATASET_SCOPES);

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
