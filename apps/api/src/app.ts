import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import {
  API_PREFIX,
  CreateBattleRequestSchema,
  CreateModelInputSchema,
  CreatePromptInputSchema,
  DatasetScopeSchema,
  JobStatusSchema,
  SkipBattleRequestSchema,
  SubmitVoteRequestSchema,
  SystemControlsUpdateSchema,
  UpdateAliasReviewSchema,
  type DatasetScope,
} from '@hma/shared';
import { loadConfig, type AppConfig } from './config.js';
import {
  backupSqliteDatabase,
  checkpointWal,
  openDatabase,
  recordAdminAudit,
  type ArenaDatabase,
} from './db/connection.js';
import {
  ApiError,
  BadRequestError,
  ForbiddenError,
  ServiceUnavailableError,
  UnauthorizedError,
} from './errors.js';
import {
  createOrGetModelRecord,
  createPromptRecord,
  getAdminGenerationJobs,
  getAdminModelsOverview,
  getAdminPoolStatus,
  getAdminSamplingAudit,
  recomputeAllRatings,
  retryGenerationJob,
  setCatalogModelManualExclusion,
  setVideoEligibility,
} from './services/admin-service.js';
import {
  createBattle,
  getBattleById,
  pickNextBattle,
  skipBattle,
  submitBattleVote,
} from './services/battle-service.js';
import { ModelAliasRegistry } from './services/catalog/alias-registry.js';
import { CapabilityChecker } from './services/catalog/capability-checker.js';
import { CatalogSyncService } from './services/catalog/catalog-sync-service.js';
import { parseKaggleLeaderboardPayload } from './services/catalog/kaggle-adapter.js';
import { exportDatasetJson, exportVotesCsv } from './services/export-service.js';
import { GenerationWorker } from './services/pipeline/generation-worker.js';
import type { HyperframesRenderer } from './services/pipeline/hyperframes-renderer.js';
import { OpenRouterProviderAdapter, type LlmProviderAdapter } from './services/pipeline/llm-provider.js';
import { updateRuntimePoolSettings } from './services/pool/pool-config.js';
import { bootstrapInitialPool } from './services/pool/scheduler-service.js';
import {
  getBattleHistory,
  getLeaderboard,
  getMethodology,
  getRatingsHistory,
  getStatsOverview,
} from './services/stats-service.js';
import { constantTimeEquals, sha256Text } from './utils/crypto.js';

export interface BuildAppOptions {
  config?: Partial<AppConfig>;
  db?: ArenaDatabase;
  catalogSyncService?: CatalogSyncService;
  llmProvider?: LlmProviderAdapter;
  renderer?: HyperframesRenderer;
}

const ScopeQuerySchema = z.object({
  scope: DatasetScopeSchema.default('real'),
});

const LeaderboardQuerySchema = z.object({
  scope: DatasetScopeSchema.default('real'),
  promptVersion: z.string().trim().max(64).optional(),
});

const HistoryQuerySchema = z.object({
  scope: DatasetScopeSchema.default('real'),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

const NextBattleQuerySchema = z.object({
  scope: DatasetScopeSchema.default('real'),
  voterToken: z.string().trim().max(128).optional(),
});

const MethodologyQuerySchema = z.object({
  includeDemo: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

const VideoEligibilityBodySchema = z.object({
  isEligible: z.boolean(),
});

const RecomputeBodySchema = z.object({
  scope: z.enum(['real', 'demo', 'all']).default('all'),
});

const ModelSyncBodySchema = z.object({
  sourceIds: z.array(z.string().min(1)).optional(),
  runCapabilityProbes: z.boolean().default(false),
  bootstrapPool: z.boolean().default(false),
});

const ModelExclusionBodySchema = z.object({
  excluded: z.boolean(),
});

const KaggleImportBodySchema = z.object({
  sourceId: z.string().min(1).optional(),
  title: z.string().trim().max(200).optional(),
  payload: z.union([z.string().min(2), z.record(z.string(), z.unknown())]),
});

const JobsQuerySchema = z.object({
  status: JobStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

function requireAdminAuth(req: FastifyRequest, config: AppConfig): void {
  if (!config.adminToken) {
    throw new ForbiddenError('ADMIN_DISABLED', 'HTTP admin API is disabled on this server.');
  }
  const authHeader = req.headers.authorization ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    throw new UnauthorizedError('MISSING_ADMIN_TOKEN', 'Authorization Bearer token required.');
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || !constantTimeEquals(token, config.adminToken)) {
    throw new UnauthorizedError('INVALID_ADMIN_TOKEN', 'Invalid admin token.');
  }
}

export async function buildApp(options: BuildAppOptions = {}): Promise<{
  app: FastifyInstance;
  db: ArenaDatabase;
  config: AppConfig;
  worker: GenerationWorker;
}> {
  const config = loadConfig(options.config);
  const ownsDb = !options.db;
  const db =
    options.db ??
    openDatabase({
      databasePath: config.databasePath,
      initialEloRating: config.eloInitialRating,
      config,
    });

  fs.mkdirSync(config.mediaDir, { recursive: true });

  const llmProvider =
    options.llmProvider ??
    new OpenRouterProviderAdapter({
      apiKey: config.openrouterApiKey,
      baseUrl: config.openrouterBaseUrl,
    });

  const catalogSync = options.catalogSyncService ?? new CatalogSyncService(db, config);
  const capabilityChecker = new CapabilityChecker(db, llmProvider);
  const worker = new GenerationWorker(db, config, {
    llmProvider,
    renderer: options.renderer,
  });

  const app = Fastify({
    logger: config.nodeEnv === 'development',
    bodyLimit: 512 * 1024,
    trustProxy: true,
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      if (config.corsOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-voter-token'],
  });

  await app.register(rateLimit, {
    max: config.rateLimitMax,
    timeWindow: config.rateLimitWindowMs,
  });

  await app.register(fastifyStatic, {
    root: config.mediaDir,
    prefix: '/media/',
    decorateReply: false,
    acceptRanges: true,
    cacheControl: true,
    maxAge: '7d',
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ServiceUnavailableError) {
      reply.header('Retry-After', String(err.retryAfterSeconds));
      if (err.details && typeof err.details === 'object') {
        return reply.status(503).send(err.details);
      }
      return reply.status(503).send({
        error: err.code,
        message: err.message,
        retryAfterSeconds: err.retryAfterSeconds,
      });
    }

    if (err instanceof ApiError) {
      return reply.status(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
    }

    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed.',
          details: err.issues,
        },
      });
    }

    if (
      typeof err === 'object' &&
      err !== null &&
      'statusCode' in err &&
      (err as { statusCode?: number }).statusCode === 429
    ) {
      return reply.status(429).send({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please slow down and try again shortly.',
        },
      });
    }

    app.log.error(err);
    // Never leak internal disk paths, tokens, or raw exceptions in public 500 responses
    return reply.status(500).send({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred.',
      },
    });
  });

  app.get('/health', () => {
    const row = db.pragma('journal_mode', { simple: true });
    return {
      ok: true,
      status: 'healthy',
      journalMode: row,
      demoAllowed: config.allowDemoMode,
    };
  });

  // Mount both `/api` (per design-details.md §11) and `/api/v1` (legacy compatibility)
  for (const prefix of ['/api', API_PREFIX]) {
    app.post(`${prefix}/battles`, (req, reply) => {
      const body = CreateBattleRequestSchema.parse(req.body ?? {});
      const headerVoter =
        typeof req.headers['x-voter-token'] === 'string' ? req.headers['x-voter-token'] : undefined;
      const result = createBattle(db, config, {
        scope: body.scope,
        idempotencyKey: body.idempotencyKey,
        voterToken: body.voterToken ?? headerVoter,
        triggerReplenishment: true,
      });
      return reply.status(result.created ? 201 : 200).send(result.battle);
    });

    app.get(`${prefix}/battles/next`, (req) => {
      const query = NextBattleQuerySchema.parse(req.query);
      const headerVoter =
        typeof req.headers['x-voter-token'] === 'string' ? req.headers['x-voter-token'] : undefined;
      return pickNextBattle(db, config, {
        scope: query.scope,
        voterToken: query.voterToken ?? headerVoter,
      });
    });

    app.get(`${prefix}/battles/:id`, (req) => {
      const params = z.object({ id: z.string().min(1) }).parse(req.params);
      return getBattleById(db, config, params.id);
    });

    app.post(
      `${prefix}/battles/:id/vote`,
      {
        config: {
          rateLimit: {
            max: config.voteRateLimitMax,
            timeWindow: config.voteRateLimitWindowMs,
          },
        },
      },
      (req) => {
        const params = z.object({ id: z.string().min(1) }).parse(req.params);
        const body = SubmitVoteRequestSchema.parse(req.body);
        return submitBattleVote(db, config, params.id, body);
      },
    );

    app.post(
      `${prefix}/battles/:id/skip`,
      {
        config: {
          rateLimit: {
            max: config.voteRateLimitMax,
            timeWindow: config.voteRateLimitWindowMs,
          },
        },
      },
      (req) => {
        const params = z.object({ id: z.string().min(1) }).parse(req.params);
        const body = SkipBattleRequestSchema.parse(req.body);
        return skipBattle(db, config, params.id, body);
      },
    );

    app.get(`${prefix}/leaderboard`, (req) => {
      const query = LeaderboardQuerySchema.parse(req.query);
      return getLeaderboard(db, config, {
        scope: query.scope,
        promptVersion: query.promptVersion,
      });
    });

    app.get(`${prefix}/stats/overview`, (req) => {
      const query = ScopeQuerySchema.parse(req.query);
      return getStatsOverview(db, config, query.scope);
    });

    app.get(`${prefix}/stats/ratings-history`, (req) => {
      const query = ScopeQuerySchema.parse(req.query);
      return getRatingsHistory(db, config, query.scope);
    });

    app.get(`${prefix}/history`, (req) => {
      const query = HistoryQuerySchema.parse(req.query);
      return getBattleHistory(db, config, {
        scope: query.scope,
        limit: query.limit,
        offset: query.offset,
      });
    });

    app.get(`${prefix}/methodology`, (req) => {
      const query = MethodologyQuerySchema.parse(req.query);
      return getMethodology(db, config, query.includeDemo);
    });

    app.get(`${prefix}/data/votes.csv`, (req, reply) => {
      const query = ScopeQuerySchema.parse(req.query);
      const csv = exportVotesCsv(db, config, query.scope);
      reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header(
          'Content-Disposition',
          `attachment; filename="harmonic-mean-arena-votes-${query.scope}.csv"`,
        );
      return csv;
    });

    app.get(`${prefix}/data/export.json`, (req, reply) => {
      const query = ScopeQuerySchema.parse(req.query);
      const snapshot = exportDatasetJson(db, config, query.scope);
      reply
        .header('Content-Type', 'application/json; charset=utf-8')
        .header(
          'Content-Disposition',
          `attachment; filename="harmonic-mean-arena-export-${query.scope}.json"`,
        );
      return snapshot;
    });

    // =========================================================================
    // Admin API routes (strictly bearer-token authenticated)
    // =========================================================================

    app.get(`${prefix}/admin/models`, (req) => {
      requireAdminAuth(req, config);
      return getAdminModelsOverview(db);
    });

    app.post(`${prefix}/admin/model-sync`, async (req) => {
      requireAdminAuth(req, config);
      const body = ModelSyncBodySchema.parse(req.body ?? {});
      const result = await catalogSync.syncAllSources({
        sourceIds: body.sourceIds,
        runCapabilityProbes: body.runCapabilityProbes,
        capabilityChecker: body.runCapabilityProbes ? capabilityChecker : undefined,
      });
      let bootstrap = null;
      if (body.bootstrapPool) {
        bootstrap = bootstrapInitialPool(db, config);
      }
      return { ...result, bootstrap };
    });

    app.post(`${prefix}/admin/models/:canonicalId/capability-check`, async (req) => {
      requireAdminAuth(req, config);
      const params = z.object({ canonicalId: z.string().min(1) }).parse(req.params);
      const decodedId = decodeURIComponent(params.canonicalId);
      const check = await capabilityChecker.checkModelCapability(decodedId);
      const recomputed = catalogSync.recomputeEligibilityFromLatestSnapshots();
      recordAdminAudit(db, 'capability_check', 'model_catalog', decodedId, {
        status: check.status,
      });
      return { check, ...recomputed };
    });

    app.patch(`${prefix}/admin/models/:canonicalId/exclusion`, (req) => {
      requireAdminAuth(req, config);
      const params = z.object({ canonicalId: z.string().min(1) }).parse(req.params);
      const body = ModelExclusionBodySchema.parse(req.body);
      const decodedId = decodeURIComponent(params.canonicalId);
      setCatalogModelManualExclusion(db, decodedId, body.excluded);
      return { canonicalModelId: decodedId, excluded: body.excluded };
    });

    app.post(`${prefix}/admin/sources/kaggle-import`, (req) => {
      requireAdminAuth(req, config);
      const body = KaggleImportBodySchema.parse(req.body);
      const rawText =
        typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload);
      let observations;
      try {
        observations = parseKaggleLeaderboardPayload(rawText);
      } catch (err) {
        throw new BadRequestError(
          'INVALID_KAGGLE_PAYLOAD',
          err instanceof Error ? err.message : 'Invalid Kaggle leaderboard JSON payload.',
        );
      }
      const defaultKaggle = db
        .prepare<[], { id: string }>(
          `SELECT id FROM model_sources WHERE source_type = 'kaggle_benchmark' ORDER BY created_at ASC LIMIT 1`,
        )
        .get();
      const sourceId = body.sourceId ?? defaultKaggle?.id;
      if (!sourceId) {
        throw new BadRequestError('NO_KAGGLE_SOURCE', 'No Kaggle model source configured.');
      }
      return catalogSync.importKaggleSnapshot(
        sourceId,
        observations,
        body.title ?? 'Admin Kaggle Import',
        sha256Text(rawText),
      );
    });

    app.patch(`${prefix}/admin/aliases/:id`, (req) => {
      requireAdminAuth(req, config);
      const params = z.object({ id: z.string().min(1) }).parse(req.params);
      const body = UpdateAliasReviewSchema.parse(req.body);
      const registry = new ModelAliasRegistry(db);
      registry.reviewAlias(params.id, body);
      const recomputed = catalogSync.recomputeEligibilityFromLatestSnapshots();
      recordAdminAudit(db, 'review_alias', 'model_aliases', params.id, body);
      return { aliasId: params.id, ...recomputed };
    });

    app.get(`${prefix}/admin/generation-jobs`, (req) => {
      requireAdminAuth(req, config);
      const query = JobsQuerySchema.parse(req.query ?? {});
      return { jobs: getAdminGenerationJobs(db, query.status, query.limit) };
    });

    app.post(`${prefix}/admin/generation-jobs/:id/retry`, (req) => {
      requireAdminAuth(req, config);
      const params = z.object({ id: z.string().min(1) }).parse(req.params);
      return retryGenerationJob(db, params.id);
    });

    app.post(`${prefix}/admin/generation-jobs/bootstrap`, (req) => {
      requireAdminAuth(req, config);
      const res = bootstrapInitialPool(db, config);
      recordAdminAudit(db, 'bootstrap_initial_pool', 'generation_jobs', null, {
        enqueuedCount: res.enqueuedJobIds.length,
        skippedReason: res.skippedReason,
      });
      return res;
    });

    app.post(`${prefix}/admin/worker/tick`, async (req) => {
      requireAdminAuth(req, config);
      return worker.runSingleTick();
    });

    app.get(`${prefix}/admin/pool`, (req) => {
      requireAdminAuth(req, config);
      return getAdminPoolStatus(db, config);
    });

    app.get(`${prefix}/admin/sampling`, (req) => {
      requireAdminAuth(req, config);
      const query = z
        .object({ limit: z.coerce.number().int().min(1).max(200).default(100) })
        .parse(req.query ?? {});
      return getAdminSamplingAudit(db, query.limit);
    });

    app.patch(`${prefix}/admin/controls`, (req) => {
      requireAdminAuth(req, config);
      const body = SystemControlsUpdateSchema.parse(req.body);
      updateRuntimePoolSettings(db, body);
      recordAdminAudit(db, 'update_controls', 'system_settings', null, body);
      return getAdminPoolStatus(db, config).config;
    });

    app.post(`${prefix}/admin/backup`, async (req) => {
      requireAdminAuth(req, config);
      const checkpoint = checkpointWal(db);
      const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\..+$/, '');
      const destPath = path.join(config.backupDir, `arena-${stamp}.sqlite`);
      const backup = await backupSqliteDatabase(db, destPath);
      recordAdminAudit(db, 'sqlite_backup', 'database', null, {
        sizeBytes: backup.sizeBytes,
        createdAt: backup.createdAt,
      });
      return {
        ok: true,
        checkpoint,
        sizeBytes: backup.sizeBytes,
        createdAt: backup.createdAt,
      };
    });

    app.post(`${prefix}/admin/prompts`, (req, reply) => {
      requireAdminAuth(req, config);
      const body = CreatePromptInputSchema.parse(req.body);
      const created = createPromptRecord(db, body);
      return reply.status(201).send(created);
    });

    app.post(`${prefix}/admin/models`, (req, reply) => {
      requireAdminAuth(req, config);
      const body = CreateModelInputSchema.parse(req.body);
      const result = createOrGetModelRecord(db, config, body);
      return reply.status(result.created ? 201 : 200).send(result);
    });

    app.patch(`${prefix}/admin/videos/:id/eligibility`, (req) => {
      requireAdminAuth(req, config);
      const params = z.object({ id: z.string().min(1) }).parse(req.params);
      const body = VideoEligibilityBodySchema.parse(req.body);
      return setVideoEligibility(db, params.id, body.isEligible);
    });

    app.post(`${prefix}/admin/recompute-elo`, (req) => {
      requireAdminAuth(req, config);
      const body = RecomputeBodySchema.parse(req.body ?? {});
      return recomputeAllRatings(db, config, body.scope);
    });

    app.get(`${prefix}/admin/export-full`, (req) => {
      requireAdminAuth(req, config);
      const scope: DatasetScope = ScopeQuerySchema.parse(req.query).scope;
      return exportDatasetJson(db, config, scope);
    });
  }

  if (config.workerEnabled) {
    worker.start();
  }

  app.addHook('onClose', async () => {
    worker.stop();
    if (ownsDb) {
      db.close();
    }
  });

  return { app, db, config, worker };
}
