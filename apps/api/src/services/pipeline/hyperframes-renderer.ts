import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { VideoSpec } from '@hma/shared';
import {
  getSanitizedSubprocessEnv,
  probeVideoMetadata,
  scanGeneratedSourceSafety,
  stripMp4Metadata,
  validateVideoAgainstSpec,
  type ProbedVideoMetadata,
} from './media-verifier.js';

export class RenderPipelineError extends Error {
  readonly stage: 'linting' | 'rendering' | 'validating';
  readonly retryable: boolean;

  constructor(
    stage: 'linting' | 'rendering' | 'validating',
    message: string,
    retryable = true,
  ) {
    super(message);
    this.name = 'RenderPipelineError';
    this.stage = stage;
    this.retryable = retryable;
  }
}

export interface RenderedMediaResult {
  probed: ProbedVideoMetadata;
  hyperframesVersion: string;
}

export interface HyperframesRenderer {
  renderProject(params: {
    projectDir: string;
    sourceFile: string;
    outputMp4Path: string;
    spec: VideoSpec;
    quality: string;
    docker: boolean;
    timeoutMs: number;
  }): Promise<RenderedMediaResult>;
}

export class CliHyperframesRenderer implements HyperframesRenderer {
  private getHyperframesVersion(env: NodeJS.ProcessEnv): string {
    try {
      const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      return execFileSync(cmd, ['--no-install', 'hyperframes', '--version'], {
        encoding: 'utf8',
        env,
        timeout: 15_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch {
      return 'hyperframes-cli-unknown';
    }
  }

  async renderProject(params: {
    projectDir: string;
    sourceFile: string;
    outputMp4Path: string;
    spec: VideoSpec;
    quality: string;
    docker: boolean;
    timeoutMs: number;
  }): Promise<RenderedMediaResult> {
    if (!fs.existsSync(params.sourceFile)) {
      throw new RenderPipelineError(
        'linting',
        `Saved HyperFrames source file does not exist: ${params.sourceFile}`,
        false,
      );
    }

    const html = fs.readFileSync(params.sourceFile, 'utf8');
    const safety = scanGeneratedSourceSafety(html);
    if (!safety.safe) {
      throw new RenderPipelineError(
        'linting',
        `Static safety check rejected source: ${safety.errors.join('; ')}`,
        false,
      );
    }

    const isolatedEnv = getSanitizedSubprocessEnv();
    const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const hyperframesVersion = this.getHyperframesVersion(isolatedEnv);

    // Step 1: HyperFrames static lint gate
    try {
      const lintStdout = execFileSync(
        cmd,
        ['--no-install', 'hyperframes', 'lint', params.projectDir, '--json'],
        {
          cwd: params.projectDir,
          env: isolatedEnv,
          encoding: 'utf8',
          timeout: 30_000,
          maxBuffer: 2 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      const lintJson = JSON.parse(lintStdout) as {
        ok?: boolean;
        errorCount?: number;
        findings?: Array<{ severity?: string; message?: string }>;
      };
      if (lintJson.ok === false || (lintJson.errorCount ?? 0) > 0) {
        const msg =
          lintJson.findings
            ?.filter((f) => f.severity === 'error')
            .map((f) => f.message)
            .slice(0, 3)
            .join('; ') || 'HyperFrames lint reported errors.';
        throw new RenderPipelineError('linting', msg, false);
      }
    } catch (err) {
      if (err instanceof RenderPipelineError) throw err;
      const msg = err instanceof Error ? err.message : 'HyperFrames lint failed.';
      throw new RenderPipelineError('linting', msg, true);
    }

    // Step 2: Isolated HyperFrames render
    const tempRawOut = path.join(params.projectDir, 'rendered-raw.mp4');
    const renderArgs = [
      '--no-install',
      'hyperframes',
      'render',
      params.projectDir,
      '--fps',
      String(params.spec.fps),
      '--quality',
      params.quality,
      '--output',
      tempRawOut,
      '--quiet',
    ];
    if (params.docker) {
      renderArgs.push('--docker');
    }

    try {
      execFileSync(cmd, renderArgs, {
        cwd: params.projectDir,
        env: isolatedEnv,
        timeout: params.timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'HyperFrames render process failed.';
      throw new RenderPipelineError('rendering', msg, true);
    }

    // Step 3: Strip MP4 metadata tags and validate via ffprobe against spec
    try {
      fs.mkdirSync(path.dirname(params.outputMp4Path), { recursive: true });
      stripMp4Metadata(tempRawOut, params.outputMp4Path);
      if (fs.existsSync(tempRawOut)) {
        fs.rmSync(tempRawOut, { force: true });
      }

      const probed = probeVideoMetadata(params.outputMp4Path);
      const check = validateVideoAgainstSpec(probed, params.spec);
      if (!check.valid) {
        if (fs.existsSync(params.outputMp4Path)) {
          fs.rmSync(params.outputMp4Path, { force: true });
        }
        throw new RenderPipelineError(
          'validating',
          `Rendered MP4 failed spec validation: ${check.errors.join('; ')}`,
          false,
        );
      }

      return { probed, hyperframesVersion };
    } catch (err) {
      if (err instanceof RenderPipelineError) throw err;
      const msg = err instanceof Error ? err.message : 'Media validation failed.';
      throw new RenderPipelineError('validating', msg, true);
    }
  }
}
