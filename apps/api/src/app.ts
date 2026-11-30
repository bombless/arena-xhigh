import fs from 'node:fs';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import {
  API_PREFIX,
  CreateModelInputSchema,
  CreatePromptInputSchema,
  DatasetScopeSchema,
  SkipBattleRequestSchema,
  SubmitVoteRequestSchema,
  type DatasetScope,
} from '@hma/shared';
import { loadConfig, type AppConfig } from './config.js';
import { openDatabase, type ArenaDatabase } from './db/connection.js';
import { ApiError, ForbiddenError, UnauthorizedError } from './errors.js';
import {
  createOrGetModelRecord,
  createPromptRecord,
  recomputeAllRatings,
  setVideoEligibility,
} from './services/admin-service.js';
import { pickNextBattle, skipBattle, submitBattleVote } from './services/battle-service.js';
import { exportDatasetJson, exportVotesCsv } from './services/export-service.js';
import {
  getBattleHistory,
  getLeaderboard,
  getMethodology,
  getRatingsHistory,
  getStatsOverview,
} from './services/stats-service.js';
import { constantTimeEquals } from './utils/crypto.js';

export interface BuildAppOptions {
  config?: Partial<AppConfig>;
  db?: ArenaDatabase;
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
}> {
  const config = loadConfig(options.config);
  const ownsDb = !options.db;
  const db =
    options.db ??
    openDatabase({
      databasePath: config.databasePath,
      initialEloRating: config.eloInitialRating,
    });

  fs.mkdirSync(config.mediaDir, { recursive: true });

  const app = Fastify({
    logger: config.nodeEnv === 'development',
    bodyLimit: 256 * 1024,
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

  // Public API routes
  app.get(`${API_PREFIX}/battles/next`, (req) => {
    const query = NextBattleQuerySchema.parse(req.query);
    const headerVoter =
      typeof req.headers['x-voter-token'] === 'string' ? req.headers['x-voter-token'] : undefined;
    return pickNextBattle(db, config, {
      scope: query.scope,
      voterToken: query.voterToken ?? headerVoter,
    });
  });

  app.post(
    `${API_PREFIX}/battles/:id/vote`,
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
    `${API_PREFIX}/battles/:id/skip`,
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

  app.get(`${API_PREFIX}/leaderboard`, (req) => {
    const query = LeaderboardQuerySchema.parse(req.query);
    return getLeaderboard(db, config, {
      scope: query.scope,
      promptVersion: query.promptVersion,
    });
  });

  app.get(`${API_PREFIX}/stats/overview`, (req) => {
    const query = ScopeQuerySchema.parse(req.query);
    return getStatsOverview(db, config, query.scope);
  });

  app.get(`${API_PREFIX}/stats/ratings-history`, (req) => {
    const query = ScopeQuerySchema.parse(req.query);
    return getRatingsHistory(db, config, query.scope);
  });

  app.get(`${API_PREFIX}/history`, (req) => {
    const query = HistoryQuerySchema.parse(req.query);
    return getBattleHistory(db, config, {
      scope: query.scope,
      limit: query.limit,
      offset: query.offset,
    });
  });

  app.get(`${API_PREFIX}/methodology`, (req) => {
    const query = MethodologyQuerySchema.parse(req.query);
    return getMethodology(db, config, query.includeDemo);
  });

  app.get(`${API_PREFIX}/data/votes.csv`, (req, reply) => {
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

  app.get(`${API_PREFIX}/data/export.json`, (req, reply) => {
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

  // Admin API routes (strictly bearer-token authenticated)
  app.post(`${API_PREFIX}/admin/prompts`, (req, reply) => {
    requireAdminAuth(req, config);
    const body = CreatePromptInputSchema.parse(req.body);
    const created = createPromptRecord(db, body);
    return reply.status(201).send(created);
  });

  app.post(`${API_PREFIX}/admin/models`, (req, reply) => {
    requireAdminAuth(req, config);
    const body = CreateModelInputSchema.parse(req.body);
    const result = createOrGetModelRecord(db, config, body);
    return reply.status(result.created ? 201 : 200).send(result);
  });

  app.patch(`${API_PREFIX}/admin/videos/:id/eligibility`, (req) => {
    requireAdminAuth(req, config);
    const params = z.object({ id: z.string().min(1) }).parse(req.params);
    const body = VideoEligibilityBodySchema.parse(req.body);
    return setVideoEligibility(db, params.id, body.isEligible);
  });

  app.post(`${API_PREFIX}/admin/recompute-elo`, (req) => {
    requireAdminAuth(req, config);
    const body = RecomputeBodySchema.parse(req.body ?? {});
    return recomputeAllRatings(db, config, body.scope);
  });

  app.get(`${API_PREFIX}/admin/export-full`, (req) => {
    requireAdminAuth(req, config);
    const scope: DatasetScope = ScopeQuerySchema.parse(req.query).scope;
    return exportDatasetJson(db, config, scope);
  });

  if (ownsDb) {
    app.addHook('onClose', async () => {
      db.close();
    });
  }

  return { app, db, config };
}
