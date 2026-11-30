import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createUlid, loadConfig, nowIso, openDatabase } from '@hma/api';
import { VideoSpecSchema } from '@hma/shared';
import {
  getToolPathEnv,
  probeVideoMetadata,
  validateVideoAgainstSpec,
} from '../lib/media-probe.js';

function parseArgs(argv: string[]): { generationId: string; quality: string } {
  let generationId = '';
  let quality = 'high';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--generation-id' && argv[i + 1]) {
      generationId = argv[i + 1]!;
      i++;
    } else if (argv[i] === '--quality' && argv[i + 1]) {
      quality = argv[i + 1]!;
      i++;
    }
  }
  if (!generationId) {
    throw new Error(
      'Usage: pnpm cli:render -- --generation-id <ULID> [--quality draft|standard|high]',
    );
  }
  return { generationId, quality };
}

function getHyperframesVersion(env: NodeJS.ProcessEnv): string {
  try {
    const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    return execFileSync(cmd, ['--no-install', 'hyperframes', '--version'], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return 'hyperframes-cli-unknown';
  }
}

function main() {
  const { generationId, quality } = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const db = openDatabase({
    databasePath: config.databasePath,
    initialEloRating: config.eloInitialRating,
  });

  try {
    const row = db
      .prepare<
        [string],
        {
          id: string;
          source_path: string | null;
          spec_json: string;
          is_demo: number;
        }
      >(
        `SELECT g.id, g.source_path, p.spec_json, g.is_demo
         FROM generations g
         JOIN prompts p ON p.id = g.prompt_id
         WHERE g.id = ?`,
      )
      .get(generationId);

    if (!row || !row.source_path) {
      throw new Error(`Generation "${generationId}" or its source_path was not found.`);
    }

    const sourceAbs = path.resolve(process.cwd(), row.source_path);
    const projectDir = path.dirname(sourceAbs);
    const spec = VideoSpecSchema.parse(JSON.parse(row.spec_json));

    const videoId = createUlid();
    const opaqueFilename = `${videoId}.mp4`;
    fs.mkdirSync(config.mediaDir, { recursive: true });
    const tempOut = path.join(projectDir, 'rendered.mp4');
    const finalPath = path.join(config.mediaDir, opaqueFilename);

    // Strip all API secrets from the isolated HyperFrames render subprocess environment
    const isolatedEnv = getToolPathEnv();
    const rendererVersion = getHyperframesVersion(isolatedEnv);

    const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    execFileSync(
      cmd,
      [
        'hyperframes',
        'render',
        '--fps',
        String(spec.fps),
        '--quality',
        quality,
        '--output',
        tempOut,
      ],
      {
        cwd: projectDir,
        env: isolatedEnv,
        stdio: 'inherit',
      },
    );

    const probed = probeVideoMetadata(tempOut);
    const check = validateVideoAgainstSpec(probed, spec);
    if (!check.valid) {
      throw new Error(`Rendered video failed spec validation: ${check.errors.join('; ')}`);
    }

    fs.copyFileSync(tempOut, finalPath);

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO videos (
          id, generation_id, video_path, duration_ms, width, height, fps, sha256, file_size_bytes, renderer_version, is_eligible, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(
        videoId,
        generationId,
        opaqueFilename,
        probed.durationMs,
        probed.width,
        probed.height,
        probed.fps,
        probed.sha256,
        probed.fileSizeBytes,
        rendererVersion,
        row.is_demo,
        nowIso(),
      );

      db.prepare(`UPDATE generations SET status = 'rendered', rendered_at = ? WHERE id = ?`).run(
        nowIso(),
        generationId,
      );
    });
    tx();

    console.log(JSON.stringify({ videoId, opaqueFilename, probed, rendererVersion }, null, 2));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare(`UPDATE generations SET status = 'failed', error_message = ? WHERE id = ?`).run(
      msg,
      generationId,
    );
    throw err;
  } finally {
    db.close();
  }
}

main();
