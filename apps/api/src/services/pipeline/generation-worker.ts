import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { VideoSpecSchema, type JobStatus } from '@hma/shared';
import type { AppConfig } from '../../config.js';
import { initializeModelRatingRow, type ArenaDatabase } from '../../db/connection.js';
import { sha256Text } from '../../utils/crypto.js';
import { createUlid, nowIso } from '../../utils/id.js';
import { getRuntimePoolConfig } from '../pool/pool-config.js';
import { getTodayUsageStats } from '../pool/scheduler-service.js';
import { CliHyperframesRenderer, RenderPipelineError, type HyperframesRenderer } from './hyperframes-renderer.js';
import {
  estimateCostFromPricing,
  extractHyperframesHtml,
  LlmProviderError,
  OpenRouterProviderAdapter,
  type LlmProviderAdapter,
} from './llm-provider.js';
import { scanGeneratedSourceSafety } from './media-verifier.js';

interface ClaimedJob {
  id: string;
  canonicalModelId: string;
  modelId: string | null;
  apiModelId: string;
  displayName: string;
  provider: string;
  pricingJson: string | null;
  promptId: string;
  promptVersion: string;
  promptText: string;
  specJson: string;
  generationProfileId: string;
  renderProfileVersion: string;
  seed: number | null;
  generationId: string | null;
  attemptCount: number;
  maxAttempts: number;
  existingSourcePath: string | null;
  existingSourceHash: string | null;
}

export interface WorkerTickOutcome {
  processed: boolean;
  jobId: string | null;
  finalStatus: JobStatus | null;
  calledLlm: boolean;
  calledRenderer: boolean;
  error: string | null;
}

export class GenerationWorker {
  private readonly llmProvider: LlmProviderAdapter;
  private readonly renderer: HyperframesRenderer;
  private readonly workerId: string;
  private timer: NodeJS.Timeout | null = null;
  private runningTick = false;

  constructor(
    private readonly db: ArenaDatabase,
    private readonly config: AppConfig,
    deps: {
      llmProvider?: LlmProviderAdapter;
      renderer?: HyperframesRenderer;
      workerId?: string;
    } = {},
  ) {
    this.llmProvider =
      deps.llmProvider ??
      new OpenRouterProviderAdapter({
        apiKey: config.openrouterApiKey,
        baseUrl: config.openrouterBaseUrl,
      });
    this.renderer = deps.renderer ?? new CliHyperframesRenderer();
    this.workerId = deps.workerId ?? `worker-${createUlid().slice(-8)}`;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runSingleTick();
    }, this.config.workerPollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Recovers expired leases from crashed workers back to queued (or failed if retries exhausted).
   */
  recoverExpiredLeases(): number {
    const now = nowIso();
    const tx = this.db.transaction(() => {
      const expired = this.db
        .prepare<[string], { id: string; attempt_count: number; max_attempts: number }>(
          `SELECT id, attempt_count, max_attempts
           FROM generation_jobs
           WHERE status IN ('generating', 'rendering')
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at < ?`,
        )
        .all(now);

      for (const job of expired) {
        if (job.attempt_count >= job.max_attempts) {
          this.db
            .prepare(
              `UPDATE generation_jobs
               SET status = 'failed',
                   lease_owner = NULL,
                   lease_expires_at = NULL,
                   error_category = 'lease_expired_max_retries',
                   last_error = COALESCE(last_error, 'Worker lease expired after max attempts.'),
                   updated_at = ?
               WHERE id = ?`,
            )
            .run(now, job.id);
        } else {
          this.db
            .prepare(
              `UPDATE generation_jobs
               SET status = 'queued',
                   lease_owner = NULL,
                   lease_expires_at = NULL,
                   next_retry_at = ?,
                   error_category = 'lease_expired_recovered',
                   updated_at = ?
               WHERE id = ?`,
            )
            .run(now, now, job.id);
        }
      }
      return expired.length;
    });
    return tx();
  }

  private claimNextJob(): ClaimedJob | null {
    const runtime = getRuntimePoolConfig(this.db, this.config);
    if (runtime.generationPaused) {
      return null;
    }

    const now = nowIso();
    const leaseExpiresAt = new Date(Date.now() + runtime.jobLeaseSeconds * 1000).toISOString();

    const tx = this.db.transaction((): ClaimedJob | null => {
      const activeRenders = this.db
        .prepare<[string], { cnt: number }>(
          `SELECT COUNT(*) AS cnt
           FROM generation_jobs
           WHERE status = 'rendering' AND (lease_expires_at IS NULL OR lease_expires_at >= ?)`,
        )
        .get(now)!.cnt;

      const candidates = this.db
        .prepare<
          [string],
          {
            id: string;
            canonical_model_id: string;
            model_id: string | null;
            api_model_id: string | null;
            display_name: string | null;
            provider: string | null;
            pricing_json: string | null;
            prompt_id: string;
            prompt_version: string;
            prompt_text: string;
            spec_json: string;
            generation_profile_id: string;
            render_profile_version: string;
            seed: number | null;
            generation_id: string | null;
            attempt_count: number;
            max_attempts: number;
            source_path: string | null;
            source_hash: string | null;
          }
        >(
          `SELECT
            gj.id, gj.canonical_model_id, gj.model_id,
            mc.api_model_id, mc.display_name, mc.provider, mc.pricing_json,
            gj.prompt_id, gj.prompt_version, p.prompt_text, p.spec_json,
            gj.generation_profile_id, gj.render_profile_version, gj.seed,
            gj.generation_id, gj.attempt_count, gj.max_attempts,
            g.source_path, g.source_hash
           FROM generation_jobs gj
           JOIN prompts p ON p.id = gj.prompt_id
           LEFT JOIN model_catalog mc ON mc.canonical_model_id = gj.canonical_model_id
           LEFT JOIN generations g ON g.id = gj.generation_id
           WHERE gj.status = 'queued'
             AND gj.is_demo = 0
             AND (gj.next_retry_at IS NULL OR gj.next_retry_at <= ?)
           ORDER BY gj.created_at ASC
           LIMIT 20`,
        )
        .all(now);

      for (const row of candidates) {
        const hasSavedSource = Boolean(row.generation_id && row.source_path && row.source_hash);
        if (hasSavedSource && activeRenders >= runtime.globalRenderConcurrency) {
          continue;
        }
        if (!hasSavedSource) {
          const { todaySpendUsd } = getTodayUsageStats(this.db);
          if (todaySpendUsd >= runtime.dailyBudgetUsd) {
            continue;
          }
        }

        const activeForModel = this.db
          .prepare<[string, string], { cnt: number }>(
            `SELECT COUNT(*) AS cnt
             FROM generation_jobs
             WHERE canonical_model_id = ?
               AND status IN ('generating', 'rendering')
               AND (lease_expires_at IS NULL OR lease_expires_at >= ?)`,
          )
          .get(row.canonical_model_id, now)!.cnt;

        if (activeForModel >= runtime.perModelGenerationConcurrency) {
          continue;
        }

        const nextStatus: JobStatus = hasSavedSource ? 'rendering' : 'generating';
        const claimed = this.db
          .prepare(
            `UPDATE generation_jobs
             SET status = ?,
                 attempt_count = attempt_count + 1,
                 lease_owner = ?,
                 lease_expires_at = ?,
                 heartbeat_at = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'queued'`,
          )
          .run(nextStatus, this.workerId, leaseExpiresAt, now, now, row.id);

        if (claimed.changes === 0) continue;

        return {
          id: row.id,
          canonicalModelId: row.canonical_model_id,
          modelId: row.model_id,
          apiModelId: row.api_model_id ?? row.canonical_model_id,
          displayName: row.display_name ?? row.canonical_model_id,
          provider: row.provider ?? 'openrouter',
          pricingJson: row.pricing_json,
          promptId: row.prompt_id,
          promptVersion: row.prompt_version,
          promptText: row.prompt_text,
          specJson: row.spec_json,
          generationProfileId: row.generation_profile_id,
          renderProfileVersion: row.render_profile_version,
          seed: row.seed,
          generationId: row.generation_id,
          attemptCount: row.attempt_count + 1,
          maxAttempts: row.max_attempts,
          existingSourcePath: row.source_path,
          existingSourceHash: row.source_hash,
        };
      }

      return null;
    });

    return tx();
  }

  private refreshHeartbeat(jobId: string, status?: JobStatus): void {
    const runtime = getRuntimePoolConfig(this.db, this.config);
    const now = nowIso();
    const leaseExpiresAt = new Date(Date.now() + runtime.jobLeaseSeconds * 1000).toISOString();
    if (status) {
      this.db
        .prepare(
          `UPDATE generation_jobs
           SET status = ?, heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
           WHERE id = ? AND lease_owner = ?`,
        )
        .run(status, now, leaseExpiresAt, now, jobId, this.workerId);
    } else {
      this.db
        .prepare(
          `UPDATE generation_jobs
           SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
           WHERE id = ? AND lease_owner = ?`,
        )
        .run(now, leaseExpiresAt, now, jobId, this.workerId);
    }
  }

  private handleJobFailure(
    job: ClaimedJob,
    stage: 'generating' | 'linting' | 'rendering' | 'validating',
    category: string,
    message: string,
    retryable: boolean,
  ): JobStatus {
    const now = nowIso();
    const canRetry = retryable && job.attemptCount < job.maxAttempts;
    const finalStatus: JobStatus = canRetry ? 'queued' : 'failed';

    let nextRetryAt: string | null = null;
    if (canRetry) {
      const baseMs = 5_000 * Math.pow(2, Math.max(0, job.attemptCount - 1));
      const jitterMs = crypto.randomInt(250, 2_000);
      nextRetryAt = new Date(Date.now() + Math.min(300_000, baseMs + jitterMs)).toISOString();
    }

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE generation_jobs
           SET status = ?,
               next_retry_at = ?,
               lease_owner = NULL,
               lease_expires_at = NULL,
               error_stage = ?,
               error_category = ?,
               last_error = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(finalStatus, nextRetryAt, stage, category, message.slice(0, 1000), now, job.id);

      if (job.generationId) {
        // If source already exists and only rendering failed, keep generation status='generated'
        // so subsequent retry reuses saved source without calling LLM again (§2.3)!
        if (stage === 'generating') {
          this.db
            .prepare(
              `UPDATE generations
               SET status = 'failed', error_stage = ?, error_message = ?
               WHERE id = ?`,
            )
            .run(stage, message.slice(0, 1000), job.generationId);
        } else {
          this.db
            .prepare(
              `UPDATE generations
               SET error_stage = ?, error_message = ?
               WHERE id = ?`,
            )
            .run(stage, message.slice(0, 1000), job.generationId);
        }
      }
    });
    tx();

    return finalStatus;
  }

  private ensureModelRecordForJob(job: ClaimedJob): string {
    if (job.modelId) return job.modelId;

    const existing = this.db
      .prepare<[string], { id: string }>(
        'SELECT id FROM models WHERE canonical_model_id = ? AND is_demo = 0 LIMIT 1',
      )
      .get(job.canonicalModelId);
    if (existing) return existing.id;

    const modelId = createUlid();
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO models (
          id, provider, provider_model_id, display_name, model_version,
          canonical_model_id, is_active, is_demo, created_at
        ) VALUES (?, ?, ?, ?, NULL, ?, 1, 0, ?)`,
      )
      .run(modelId, job.provider, job.apiModelId, job.displayName, job.canonicalModelId, now);
    initializeModelRatingRow(this.db, modelId, this.config.eloInitialRating, false);
    return modelId;
  }

  async runSingleTick(): Promise<WorkerTickOutcome> {
    if (this.runningTick) {
      return {
        processed: false,
        jobId: null,
        finalStatus: null,
        calledLlm: false,
        calledRenderer: false,
        error: null,
      };
    }

    this.runningTick = true;
    try {
      this.recoverExpiredLeases();
      const job = this.claimNextJob();
      if (!job) {
        return {
          processed: false,
          jobId: null,
          finalStatus: null,
          calledLlm: false,
          calledRenderer: false,
          error: null,
        };
      }

      let calledLlm = false;
      let calledRenderer = false;
      let generationId = job.generationId;
      let sourceAbsPath = job.existingSourcePath
        ? path.resolve(process.cwd(), job.existingSourcePath)
        : '';
      let sourceHash = job.existingSourceHash ?? '';

      const canReuseSavedSource = Boolean(
        generationId && sourceAbsPath && sourceHash && fs.existsSync(sourceAbsPath),
      );

      // Stage 1: LLM code generation (ONLY when no saved source exists!)
      if (!canReuseSavedSource) {
        calledLlm = true;
        try {
          const llmResult = await this.llmProvider.generate({
            modelId: job.apiModelId,
            systemPrompt:
              'Return a single self-contained HTML5 HyperFrames animation file inside a ```html code block. Do not include external trackers, external HTTP scripts, or network calls.',
            userPrompt: job.promptText,
            temperature: 0.2,
            maxTokens: 8192,
            seed: job.seed,
            timeoutMs: 90_000,
          });

          const html = extractHyperframesHtml(llmResult.rawText);
          if (!html) {
            throw new LlmProviderError(
              'LLM output did not contain a complete HyperFrames HTML document.',
              'permanent_bad_response',
              200,
            );
          }

          const safety = scanGeneratedSourceSafety(html);
          if (!safety.safe) {
            throw new LlmProviderError(
              `Generated HTML failed static safety scan: ${safety.errors.join('; ')}`,
              'permanent_bad_response',
              200,
            );
          }

          generationId = createUlid();
          const projectDir = path.join(this.config.generationsDir, generationId);
          fs.mkdirSync(projectDir, { recursive: true });

          const rawPath = path.join(projectDir, 'raw-response.txt');
          sourceAbsPath = path.join(projectDir, 'index.html');
          fs.writeFileSync(rawPath, llmResult.rawText, 'utf8');
          fs.writeFileSync(sourceAbsPath, html, 'utf8');

          sourceHash = sha256Text(html);
          const costUsd =
            llmResult.costUsd ?? estimateCostFromPricing(job.pricingJson, llmResult.usage);
          const now = nowIso();

          const saveGenTx = this.db.transaction(() => {
            const modelId = this.ensureModelRecordForJob(job);
            this.db
              .prepare(
                `INSERT INTO generations (
                  id, model_id, prompt_id, provider_request_id, parameters_json,
                  raw_output_path, source_path, status, error_message, is_demo,
                  canonical_model_id, provider_model_id, prompt_version,
                  generation_profile_id, seed, source_hash, token_usage_json,
                  cost_estimate_usd, render_profile_version, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'generated', NULL, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                generationId,
                modelId,
                job.promptId,
                llmResult.requestId,
                JSON.stringify({ temperature: 0.2, maxTokens: 8192 }),
                path.relative(process.cwd(), rawPath),
                path.relative(process.cwd(), sourceAbsPath),
                job.canonicalModelId,
                job.apiModelId,
                job.promptVersion,
                job.generationProfileId,
                job.seed,
                sourceHash,
                JSON.stringify(llmResult.usage),
                costUsd,
                job.renderProfileVersion,
                now,
              );

            this.db
              .prepare(
                `UPDATE generation_jobs
                 SET generation_id = ?, model_id = ?, status = 'rendering', updated_at = ?
                 WHERE id = ?`,
              )
              .run(generationId, modelId, now, job.id);
          });
          saveGenTx();
          job.generationId = generationId;
          this.refreshHeartbeat(job.id, 'rendering');
        } catch (err) {
          const isLlmErr = err instanceof LlmProviderError;
          const msg = err instanceof Error ? err.message : 'LLM generation failed.';
          const status = this.handleJobFailure(
            job,
            'generating',
            isLlmErr ? err.category : 'unexpected_error',
            msg,
            isLlmErr ? err.retryable : true,
          );
          return {
            processed: true,
            jobId: job.id,
            finalStatus: status,
            calledLlm,
            calledRenderer: false,
            error: msg,
          };
        }
      } else {
        this.refreshHeartbeat(job.id, 'rendering');
      }

      // Stage 2: Isolated HyperFrames lint + render + ffprobe validation
      calledRenderer = true;
      const videoId = createUlid();
      const opaqueFilename = `${videoId}.mp4`;
      const finalMp4Path = path.join(this.config.mediaDir, opaqueFilename);
      const spec = VideoSpecSchema.parse(JSON.parse(job.specJson));

      try {
        const rendered = await this.renderer.renderProject({
          projectDir: path.dirname(sourceAbsPath),
          sourceFile: sourceAbsPath,
          outputMp4Path: finalMp4Path,
          spec,
          quality: this.config.hyperframesQuality,
          docker: this.config.hyperframesDocker,
          timeoutMs: this.config.hyperframesTimeoutMs,
        });

        const now = nowIso();
        const finalizeTx = this.db.transaction(() => {
          this.db
            .prepare(
              `INSERT INTO videos (
                id, generation_id, video_path, duration_ms, width, height, fps,
                sha256, file_size_bytes, renderer_version, render_profile_version,
                validation_status, is_eligible, is_demo, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', 1, 0, ?)`,
            )
            .run(
              videoId,
              generationId!,
              opaqueFilename,
              rendered.probed.durationMs,
              rendered.probed.width,
              rendered.probed.height,
              rendered.probed.fps,
              rendered.probed.sha256,
              rendered.probed.fileSizeBytes,
              rendered.hyperframesVersion,
              job.renderProfileVersion,
              now,
            );

          this.db
            .prepare(
              `INSERT INTO video_pool (
                id, video_id, generation_id, canonical_model_id, prompt_version,
                render_profile_version, status, source_hash, video_hash, file_path,
                duration_ms, width, height, fps, assigned_battle_uses,
                completed_battle_uses, is_demo, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`,
            )
            .run(
              createUlid(),
              videoId,
              generationId!,
              job.canonicalModelId,
              job.promptVersion,
              job.renderProfileVersion,
              sourceHash,
              rendered.probed.sha256,
              opaqueFilename,
              rendered.probed.durationMs,
              rendered.probed.width,
              rendered.probed.height,
              rendered.probed.fps,
              now,
            );

          this.db
            .prepare(
              `UPDATE generations
               SET status = 'rendered', hyperframes_version = ?, error_stage = NULL,
                   error_message = NULL, rendered_at = ?
               WHERE id = ?`,
            )
            .run(rendered.hyperframesVersion, now, generationId!);

          this.db
            .prepare(
              `UPDATE generation_jobs
               SET status = 'ready', lease_owner = NULL, lease_expires_at = NULL,
                   error_stage = NULL, error_category = NULL, last_error = NULL, updated_at = ?
               WHERE id = ?`,
            )
            .run(now, job.id);

          this.db
            .prepare(
              `INSERT INTO model_exposure_stats (
                canonical_model_id, ready_video_count, pending_job_count, updated_at
              ) VALUES (?, 1, 0, ?)
              ON CONFLICT(canonical_model_id) DO UPDATE SET
                ready_video_count = (
                  SELECT COUNT(*) FROM video_pool vp
                  WHERE vp.canonical_model_id = excluded.canonical_model_id
                    AND vp.is_demo = 0 AND vp.status = 'ready'
                ),
                pending_job_count = (
                  SELECT COUNT(*) FROM generation_jobs gj
                  WHERE gj.canonical_model_id = excluded.canonical_model_id
                    AND gj.is_demo = 0 AND gj.status IN ('queued', 'generating', 'rendering')
                ),
                updated_at = excluded.updated_at`,
            )
            .run(job.canonicalModelId, now);
        });
        finalizeTx();

        return {
          processed: true,
          jobId: job.id,
          finalStatus: 'ready',
          calledLlm,
          calledRenderer,
          error: null,
        };
      } catch (err) {
        const isRenderErr = err instanceof RenderPipelineError;
        const stage = isRenderErr ? err.stage : 'rendering';
        const retryable = isRenderErr ? err.retryable : true;
        const msg = err instanceof Error ? err.message : 'HyperFrames rendering failed.';
        const status = this.handleJobFailure(
          job,
          stage,
          `${stage}_failed`,
          msg,
          retryable,
        );
        return {
          processed: true,
          jobId: job.id,
          finalStatus: status,
          calledLlm,
          calledRenderer,
          error: msg,
        };
      }
    } finally {
      this.runningTick = false;
    }
  }
}
