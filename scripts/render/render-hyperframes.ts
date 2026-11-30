import path from 'node:path';
import {
  CliHyperframesRenderer,
  createUlid,
  loadConfig,
  nowIso,
  openDatabase,
} from '@hma/api';
import { VideoSpecSchema } from '@hma/shared';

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
      'Usage: pnpm cli:render -- --generation-id <ULID> [--quality draft|looks|delivery|standard|high]',
    );
  }
  return { generationId, quality };
}

async function main() {
  const { generationId, quality } = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const db = openDatabase({
    databasePath: config.databasePath,
    initialEloRating: config.eloInitialRating,
    config,
  });

  try {
    const row = db
      .prepare<
        [string],
        {
          id: string;
          source_path: string | null;
          source_hash: string | null;
          canonical_model_id: string | null;
          provider_model_id: string | null;
          prompt_version: string | null;
          version: string;
          spec_json: string;
          is_demo: number;
        }
      >(
        `SELECT g.id, g.source_path, g.source_hash, g.canonical_model_id, g.provider_model_id,
                g.prompt_version, p.version, p.spec_json, g.is_demo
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
    const finalPath = path.join(config.mediaDir, opaqueFilename);

    const renderer = new CliHyperframesRenderer();
    const rendered = await renderer.renderProject({
      projectDir,
      sourceFile: sourceAbs,
      outputMp4Path: finalPath,
      spec,
      quality,
      docker: config.hyperframesDocker,
      timeoutMs: config.hyperframesTimeoutMs,
    });

    const now = nowIso();
    const canonicalId = row.canonical_model_id ?? row.provider_model_id ?? 'manual';
    const promptVersion = row.prompt_version ?? row.version;

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO videos (
          id, generation_id, video_path, duration_ms, width, height, fps, sha256, file_size_bytes,
          renderer_version, render_profile_version, validation_status, is_eligible, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', 1, ?, ?)`,
      ).run(
        videoId,
        generationId,
        opaqueFilename,
        rendered.probed.durationMs,
        rendered.probed.width,
        rendered.probed.height,
        rendered.probed.fps,
        rendered.probed.sha256,
        rendered.probed.fileSizeBytes,
        rendered.hyperframesVersion,
        config.renderProfileVersion,
        row.is_demo,
        now,
      );

      db.prepare(
        `INSERT OR IGNORE INTO video_pool (
          id, video_id, generation_id, canonical_model_id, prompt_version, render_profile_version,
          status, source_hash, video_hash, file_path, duration_ms, width, height, fps, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        createUlid(),
        videoId,
        generationId,
        canonicalId,
        promptVersion,
        config.renderProfileVersion,
        row.source_hash,
        rendered.probed.sha256,
        opaqueFilename,
        rendered.probed.durationMs,
        rendered.probed.width,
        rendered.probed.height,
        rendered.probed.fps,
        row.is_demo,
        now,
      );

      db.prepare(
        `UPDATE generations
         SET status = 'rendered', hyperframes_version = ?, error_stage = NULL, error_message = NULL, rendered_at = ?
         WHERE id = ?`,
      ).run(rendered.hyperframesVersion, now, generationId);
    });
    tx();

    console.log(
      JSON.stringify(
        {
          videoId,
          opaqueFilename,
          probed: rendered.probed,
          rendererVersion: rendered.hyperframesVersion,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare(
      `UPDATE generations SET error_stage = 'rendering', error_message = ? WHERE id = ?`,
    ).run(msg, generationId);
    throw err;
  } finally {
    db.close();
  }
}

void main();
