import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildApp,
  createOrGetModelRecord,
  createUlid,
  ensureBaselinePrompt,
  loadConfig,
  nowIso,
  openDatabase,
} from '@hma/api';
import type {
  BattlePayload,
  NextBattleResponse,
  PoolNotReadyResponse,
  SubmitVoteResponse,
} from '@hma/shared';

function seedModelWithVideos(options: {
  databasePath: string;
  mediaDir: string;
  displayName: string;
  providerModelId: string;
  isDemo: boolean;
  videoCount: number;
}): { modelId: string; videoIds: string[] } {
  const db = openDatabase({ databasePath: options.databasePath });
  try {
    const promptId = ensureBaselinePrompt(db);
    const config = loadConfig({
      nodeEnv: 'test',
      port: 0,
      host: '127.0.0.1',
      databasePath: options.databasePath,
      mediaDir: options.mediaDir,
      videoBaseUrl: '/media',
      corsOrigins: ['http://localhost:5173'],
      voterHashSalt: 'test-salt-1234567890',
      adminToken: 'secret-admin-token',
      allowDemoMode: true,
      revealAfterVote: true,
      revealHistoryModels: true,
      recordSkipEvents: true,
      eloInitialRating: 1000,
      eloKFactor: 32,
      minSampleThreshold: 10,
      rateLimitMax: 500,
      rateLimitWindowMs: 60_000,
      voteRateLimitMax: 5,
      voteRateLimitWindowMs: 60_000,
    });
    const { id: modelId } = createOrGetModelRecord(db, config, {
      provider: 'openrouter',
      providerModelId: options.providerModelId,
      displayName: options.displayName,
      modelVersion: '1.0',
      isActive: true,
      isDemo: options.isDemo,
    });

    fs.mkdirSync(options.mediaDir, { recursive: true });
    const videoIds: string[] = [];

    for (let i = 0; i < options.videoCount; i++) {
      const generationId = createUlid();
      const videoId = createUlid();
      const filename = `${videoId}.mp4`;
      const absVideo = path.join(options.mediaDir, filename);
      fs.writeFileSync(absVideo, Buffer.from(`fake-mp4-header-bytes-${videoId}-${i}`));

      const now = nowIso();
      db.prepare(
        `INSERT INTO generations (
          id, model_id, prompt_id, status, is_demo, canonical_model_id, provider_model_id, prompt_version, created_at, rendered_at
        ) VALUES (?, ?, ?, 'rendered', ?, ?, ?, 'v1.0.0', ?, ?)`,
      ).run(
        generationId,
        modelId,
        promptId,
        options.isDemo ? 1 : 0,
        options.providerModelId,
        options.providerModelId,
        now,
        now,
      );

      db.prepare(
        `INSERT INTO videos (
          id, generation_id, video_path, duration_ms, width, height, fps, sha256, file_size_bytes, renderer_version, is_eligible, is_demo, created_at
        ) VALUES (?, ?, ?, 15000, 1920, 1080, 30, ?, 64, 'hyperframes-0.10.0', 1, ?, ?)`,
      ).run(videoId, generationId, filename, `sha256-${videoId}`, options.isDemo ? 1 : 0, now);

      db.prepare(
        `INSERT INTO video_pool (
          id, video_id, generation_id, canonical_model_id, prompt_version, render_profile_version,
          status, video_hash, file_path, duration_ms, width, height, fps, is_demo, created_at
        ) VALUES (?, ?, ?, ?, 'v1.0.0', ?, 'ready', ?, ?, 15000, 1920, 1080, 30, ?, ?)`,
      ).run(
        createUlid(),
        videoId,
        generationId,
        options.providerModelId,
        config.renderProfileVersion,
        `sha256-${videoId}`,
        filename,
        options.isDemo ? 1 : 0,
        now,
      );

      videoIds.push(videoId);
    }

    return { modelId, videoIds };
  } finally {
    db.close();
  }
}

describe('Harmonic Mean Arena API integration', () => {
  let tempDir: string;
  let dbPath: string;
  let mediaDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hma-test-'));
    dbPath = path.join(tempDir, 'arena.sqlite');
    mediaDir = path.join(tempDir, 'media');
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('initializes SQLite in WAL mode and enforces same-model battle trigger constraint', () => {
    const m1 = seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Model Alpha',
      providerModelId: 'org/alpha',
      isDemo: false,
      videoCount: 2,
    });

    const db = openDatabase({ databasePath: dbPath });
    try {
      expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);

      const prompt = db.prepare<[], { id: string }>('SELECT id FROM prompts LIMIT 1').get()!;
      expect(() => {
        db.prepare(
          `INSERT INTO battles (id, prompt_id, video_a_id, video_b_id, status, is_demo, created_at)
           VALUES (?, ?, ?, ?, 'open', 0, ?)`,
        ).run(createUlid(), prompt.id, m1.videoIds[0]!, m1.videoIds[1]!, nowIso());
      }).toThrow();
    } finally {
      db.close();
    }
  });

  it('serves anonymous cross-model battles without leaking identities and streams media with Range', async () => {
    const mA = seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Secret Provider Alpha',
      providerModelId: 'secret/alpha-pro',
      isDemo: false,
      videoCount: 1,
    });
    const mB = seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Secret Provider Beta',
      providerModelId: 'secret/beta-pro',
      isDemo: false,
      videoCount: 1,
    });
    seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Demo Sandbox Only',
      providerModelId: 'demo/sandbox',
      isDemo: true,
      videoCount: 2,
    });

    const { app } = await buildApp({
      config: {
        databasePath: dbPath,
        mediaDir,
        voterHashSalt: 'integration-salt',
        adminToken: 'admin-secret',
        nodeEnv: 'test',
        initialPoolSize: 2,
      },
    });

    try {
      const nextRes = await app.inject({
        method: 'GET',
        url: '/api/v1/battles/next?scope=real',
      });
      expect(nextRes.statusCode).toBe(200);
      const rawBody = nextRes.body;
      const payload = nextRes.json<NextBattleResponse>();
      expect(payload.battle).not.toBeNull();

      // Blind-test requirement: no model name, provider ID, or demo label leaks!
      expect(rawBody).not.toContain('Secret Provider');
      expect(rawBody).not.toContain('secret/alpha-pro');
      expect(rawBody).not.toContain('secret/beta-pro');
      expect(rawBody).not.toContain('openrouter');
      expect(rawBody).not.toContain('Demo Sandbox');

      const pairIds = new Set([payload.battle!.videoA.id, payload.battle!.videoB.id]);
      expect(pairIds.has(mA.videoIds[0]!)).toBe(true);
      expect(pairIds.has(mB.videoIds[0]!)).toBe(true);

      // Media streaming with byte Range support
      const mediaRes = await app.inject({
        method: 'GET',
        url: payload.battle!.videoA.url,
        headers: { range: 'bytes=0-9' },
      });
      expect(mediaRes.statusCode).toBe(206);
      expect(mediaRes.headers['accept-ranges']).toBe('bytes');
      expect(mediaRes.body.length).toBe(10);
    } finally {
      await app.close();
    }
  });

  it('persists all 4 vote types, prevents duplicate battle scoring, and ignores BOTH_BAD in Elo', async () => {
    seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Model One',
      providerModelId: 'vendor/one',
      isDemo: false,
      videoCount: 1,
    });
    seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Model Two',
      providerModelId: 'vendor/two',
      isDemo: false,
      videoCount: 1,
    });

    const appConfig = {
      databasePath: dbPath,
      mediaDir,
      voterHashSalt: 'test-voter-salt-1234',
      adminToken: 'top-secret-admin',
      nodeEnv: 'test',
      voteRateLimitMax: 50,
      initialPoolSize: 2,
    };

    const instance1 = await buildApp({ config: appConfig });
    const voterToken = 'visitor_token_abcdef123456';

    try {
      // Battle 1: A_WIN
      const b1 = instance1.app
        .inject({ method: 'GET', url: '/api/v1/battles/next?scope=real' })
        .then((r) => r.json<NextBattleResponse>().battle!);
      const battle1 = await b1;

      const vote1Res = await instance1.app.inject({
        method: 'POST',
        url: `/api/v1/battles/${battle1.id}/vote`,
        payload: {
          choice: 'A_WIN',
          voterToken,
          idempotencyKey: 'idem-key-battle-1-first',
        },
      });
      expect(vote1Res.statusCode).toBe(200);
      const vote1 = vote1Res.json<SubmitVoteResponse>();
      expect(vote1.accepted).toBe(true);
      expect(vote1.duplicate).toBe(false);
      expect(vote1.eloUpdated).toBe(true);
      expect(vote1.reveal?.deltaA).toBeCloseTo(16, 6);
      expect(vote1.reveal?.deltaB).toBeCloseTo(-16, 6);

      // Idempotent retry with SAME idempotencyKey returns duplicate=true without re-scoring
      const retryRes = await instance1.app.inject({
        method: 'POST',
        url: `/api/v1/battles/${battle1.id}/vote`,
        payload: {
          choice: 'A_WIN',
          voterToken,
          idempotencyKey: 'idem-key-battle-1-first',
        },
      });
      expect(retryRes.statusCode).toBe(200);
      expect(retryRes.json<SubmitVoteResponse>().duplicate).toBe(true);

      // Different idempotencyKey on ALREADY VOTED battle must fail with 409 Conflict
      const doubleVoteRes = await instance1.app.inject({
        method: 'POST',
        url: `/api/v1/battles/${battle1.id}/vote`,
        payload: {
          choice: 'B_WIN',
          voterToken: 'other_visitor_999999',
          idempotencyKey: 'idem-key-battle-1-second',
        },
      });
      expect(doubleVoteRes.statusCode).toBe(409);

      // Battle 2: BOTH_BAD -> must NOT modify Elo ratings
      const lbBeforeRes = await instance1.app.inject({
        method: 'GET',
        url: '/api/v1/leaderboard?scope=real',
      });
      const ratingsBefore = lbBeforeRes.json<{
        entries: Array<{ modelId: string; rating: number }>;
      }>();

      const battle2 = (
        await instance1.app.inject({ method: 'GET', url: '/api/v1/battles/next?scope=real' })
      ).json<NextBattleResponse>().battle!;

      const bothBadRes = await instance1.app.inject({
        method: 'POST',
        url: `/api/v1/battles/${battle2.id}/vote`,
        payload: {
          choice: 'BOTH_BAD',
          voterToken,
          idempotencyKey: 'idem-key-battle-2-bothbad',
        },
      });
      expect(bothBadRes.statusCode).toBe(200);
      expect(bothBadRes.json<SubmitVoteResponse>().eloUpdated).toBe(false);

      const lbAfterRes = await instance1.app.inject({
        method: 'GET',
        url: '/api/v1/leaderboard?scope=real',
      });
      const ratingsAfter = lbAfterRes.json<{
        entries: Array<{ modelId: string; rating: number; bothBadCount: number }>;
      }>();

      expect(ratingsAfter.entries.map((e) => e.rating)).toEqual(
        ratingsBefore.entries.map((e) => e.rating),
      );
      expect(ratingsAfter.entries.every((e) => e.bothBadCount === 1)).toBe(true);

      // Battle 3: TIE + Battle 4: SKIP
      const battle3 = (
        await instance1.app.inject({ method: 'GET', url: '/api/v1/battles/next?scope=real' })
      ).json<NextBattleResponse>().battle!;
      const tieRes = await instance1.app.inject({
        method: 'POST',
        url: `/api/v1/battles/${battle3.id}/vote`,
        payload: {
          choice: 'TIE',
          voterToken,
          idempotencyKey: 'idem-key-battle-3-tie',
        },
      });
      expect(tieRes.statusCode).toBe(200);

      const battle4 = (
        await instance1.app.inject({ method: 'GET', url: '/api/v1/battles/next?scope=real' })
      ).json<NextBattleResponse>().battle!;
      const skipRes = await instance1.app.inject({
        method: 'POST',
        url: `/api/v1/battles/${battle4.id}/skip`,
        payload: { voterToken },
      });
      expect(skipRes.statusCode).toBe(200);
    } finally {
      await instance1.app.close();
    }

    // Reopen fresh Fastify instance against same SQLite DB -> verify persistence & exports!
    const instance2 = await buildApp({ config: appConfig });
    try {
      const statsRes = await instance2.app.inject({
        method: 'GET',
        url: '/api/v1/stats/overview?scope=real',
      });
      expect(statsRes.statusCode).toBe(200);
      expect(statsRes.json()).toMatchObject({
        totalVotes: 3,
        completedBattles: 3,
        skippedBattles: 1,
        outcomes: {
          tie: 1,
          bothBad: 1,
        },
      });

      // Exports strip sensitive voter hashes & idempotency keys
      const csvRes = await instance2.app.inject({
        method: 'GET',
        url: '/api/v1/data/votes.csv?scope=real',
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.body).not.toContain(voterToken);
      expect(csvRes.body).not.toContain('idem-key');
      expect(csvRes.body).toContain('BOTH_BAD');

      const jsonRes = await instance2.app.inject({
        method: 'GET',
        url: '/api/v1/data/export.json?scope=real',
      });
      expect(jsonRes.statusCode).toBe(200);
      expect(jsonRes.body).not.toContain(voterToken);
      expect(jsonRes.body).not.toContain('idem-key');

      // Admin route requires valid bearer token
      const unauthAdmin = await instance2.app.inject({
        method: 'POST',
        url: '/api/v1/admin/recompute-elo',
        payload: { scope: 'real' },
      });
      expect(unauthAdmin.statusCode).toBe(401);

      const authAdmin = await instance2.app.inject({
        method: 'POST',
        url: '/api/v1/admin/recompute-elo',
        headers: { authorization: 'Bearer top-secret-admin' },
        payload: { scope: 'real' },
      });
      expect(authAdmin.statusCode).toBe(200);
      expect(authAdmin.json()).toMatchObject({ modelsUpdated: 2, eventsWritten: 4 });
    } finally {
      await instance2.app.close();
    }
  });

  it('isolates demo data from official endpoints and enforces vote rate limiting', async () => {
    seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Demo Model Alpha',
      providerModelId: 'demo/alpha',
      isDemo: true,
      videoCount: 1,
    });
    seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Demo Model Beta',
      providerModelId: 'demo/beta',
      isDemo: true,
      videoCount: 1,
    });

    const { app } = await buildApp({
      config: {
        databasePath: dbPath,
        mediaDir,
        voterHashSalt: 'rate-limit-salt',
        nodeEnv: 'test',
        voteRateLimitMax: 2,
        voteRateLimitWindowMs: 60_000,
      },
    });

    try {
      // Real scope stays clean and empty even though demo models exist
      const realNext = (
        await app.inject({ method: 'GET', url: '/api/v1/battles/next?scope=real' })
      ).json<NextBattleResponse>();
      expect(realNext.battle).toBeNull();
      expect(realNext.meta.demoAvailable).toBe(true);

      // Demo scope serves demo battles and rate-limits after 2 votes
      for (let i = 0; i < 3; i++) {
        const b = (
          await app.inject({ method: 'GET', url: '/api/v1/battles/next?scope=demo' })
        ).json<NextBattleResponse>().battle!;
        const voteRes = await app.inject({
          method: 'POST',
          url: `/api/v1/battles/${b.id}/vote`,
          payload: {
            choice: 'A_WIN',
            voterToken: 'demo_voter_12345678',
            idempotencyKey: `demo-idk-${i}-abcdef`,
          },
        });
        if (i < 2) {
          expect(voteRes.statusCode).toBe(200);
        } else {
          expect(voteRes.statusCode).toBe(429);
        }
      }

      // Official stats remain 0
      const realStats = (
        await app.inject({ method: 'GET', url: '/api/v1/stats/overview?scope=real' })
      ).json();
      expect(realStats).toMatchObject({ totalVotes: 0, participatingModels: 0 });
    } finally {
      await app.close();
    }
  });

  it('returns 503 pool_not_ready below initial_pool_size, supports idempotent POST /api/battles & GET /api/battles/:id restoration, and keeps videos in pool', async () => {
    // Only 2 ready videos (< default initialPoolSize 10)
    seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Hidden Model A',
      providerModelId: 'secret/model-a',
      isDemo: false,
      videoCount: 1,
    });
    seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Hidden Model B',
      providerModelId: 'secret/model-b',
      isDemo: false,
      videoCount: 1,
    });

    const { app: strictApp } = await buildApp({
      config: {
        databasePath: dbPath,
        mediaDir,
        voterHashSalt: 'strict-salt',
        adminToken: 'strict-admin',
        openrouterApiKey: 'sk-or-secret-never-leak',
        nodeEnv: 'test',
      },
    });

    try {
      const notReadyRes = await strictApp.inject({
        method: 'POST',
        url: '/api/battles',
        payload: { scope: 'real', idempotencyKey: 'create-battle-1' },
      });
      expect(notReadyRes.statusCode).toBe(503);
      expect(notReadyRes.headers['retry-after']).toBe('15');
      const notReadyBody = notReadyRes.json<PoolNotReadyResponse>();
      expect(notReadyBody.error).toBe('pool_not_ready');
      expect(notReadyBody.meta.readyVideos).toBe(2);
      expect(notReadyBody.meta.requiredVideos).toBe(10);
      expect(notReadyRes.body).not.toContain('sk-or-secret');
      expect(notReadyRes.body).not.toContain('Hidden Model');
    } finally {
      await strictApp.close();
    }

    // Seed 8 more videos (total 10 across 2 models)
    seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Hidden Model A',
      providerModelId: 'secret/model-a',
      isDemo: false,
      videoCount: 4,
    });
    seedModelWithVideos({
      databasePath: dbPath,
      mediaDir,
      displayName: 'Hidden Model B',
      providerModelId: 'secret/model-b',
      isDemo: false,
      videoCount: 4,
    });

    const { app, db } = await buildApp({
      config: {
        databasePath: dbPath,
        mediaDir,
        voterHashSalt: 'strict-salt',
        adminToken: 'strict-admin',
        openrouterApiKey: 'sk-or-secret-never-leak',
        nodeEnv: 'test',
      },
    });

    try {
      // Create battle with idempotency key
      const create1 = await app.inject({
        method: 'POST',
        url: '/api/battles',
        payload: { scope: 'real', idempotencyKey: 'battle-idem-abc12345' },
      });
      expect(create1.statusCode).toBe(201);
      const b1 = create1.json<BattlePayload>();
      expect(b1.status).toBe('ready');
      expect(b1.videos.A.videoUrl).toMatch(/^\/media\/[0-9A-Z]{26}\.mp4$/);
      expect(b1.videos.B.videoUrl).toMatch(/^\/media\/[0-9A-Z]{26}\.mp4$/);
      expect(create1.body).not.toContain('Hidden Model');
      expect(create1.body).not.toContain('secret/model');
      expect(create1.body).not.toContain('openrouter');
      expect(create1.body).not.toContain('sk-or-secret');

      // Replay same idempotency key -> returns same battle without double counting
      const createReplay = await app.inject({
        method: 'POST',
        url: '/api/battles',
        payload: { scope: 'real', idempotencyKey: 'battle-idem-abc12345' },
      });
      expect(createReplay.statusCode).toBe(200);
      expect(createReplay.json<BattlePayload>().battleId).toBe(b1.battleId);

      // GET /api/battles/:id restores exact same battle & A/B order without resampling
      const restoreRes = await app.inject({
        method: 'GET',
        url: `/api/battles/${b1.battleId}`,
      });
      expect(restoreRes.statusCode).toBe(200);
      expect(restoreRes.json<BattlePayload>()).toMatchObject({
        battleId: b1.battleId,
        videos: b1.videos,
      });

      // Videos remain 'ready' in video_pool after being selected
      const poolReady = db
        .prepare<[], { cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM video_pool WHERE is_demo = 0 AND status = 'ready'",
        )
        .get()!.cnt;
      expect(poolReady).toBe(10);

      // Assigned battle uses increased strictly once for the pair
      const assignedTotal = db
        .prepare<[], { sum: number }>(
          'SELECT SUM(assigned_battle_uses) AS sum FROM video_pool WHERE is_demo = 0',
        )
        .get()!.sum;
      expect(assignedTotal).toBe(2);

      // Sampling decision was logged
      const samplingCount = db
        .prepare<[], { cnt: number }>('SELECT COUNT(*) AS cnt FROM sampling_decisions')
        .get()!.cnt;
      expect(samplingCount).toBe(1);
    } finally {
      await app.close();
    }
  });
});
