import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createOrGetModelRecord, createUlid, loadConfig, nowIso, openDatabase } from '@hma/api';
import { PROMPT_V1, VideoSpecSchema } from '@hma/shared';
import { probeVideoMetadata, validateVideoAgainstSpec } from '../lib/media-probe.js';

const ImportManifestSchema = z.object({
  promptVersion: z.string().default(PROMPT_V1.version),
  rendererVersion: z.string().default('hyperframes-cli-0.10.0'),
  isDemo: z.boolean().default(false),
  entries: z.array(
    z.object({
      provider: z.string().min(1),
      providerModelId: z.string().min(1),
      displayName: z.string().min(1),
      modelVersion: z.string().nullable().optional(),
      notes: z.string().nullable().optional(),
      videoFile: z.string().min(1),
      sourceFile: z.string().optional(),
      parameters: z.record(z.string(), z.unknown()).default({}),
      skipStrictSpecCheck: z.boolean().default(false),
    }),
  ),
});

function parseManifestPath(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--manifest' && argv[i + 1]) {
      return path.resolve(argv[i + 1]!);
    }
  }
  throw new Error('Usage: pnpm cli:import -- --manifest <path-to-manifest.json>');
}

function main() {
  const manifestPath = parseManifestPath(process.argv.slice(2));
  const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown;
  const manifest = ImportManifestSchema.parse(raw);

  const config = loadConfig();
  const db = openDatabase({
    databasePath: config.databasePath,
    initialEloRating: config.eloInitialRating,
  });

  try {
    const prompt = db
      .prepare<[string], { id: string; spec_json: string }>(
        'SELECT id, spec_json FROM prompts WHERE version = ?',
      )
      .get(manifest.promptVersion);
    if (!prompt) {
      throw new Error(`Prompt version "${manifest.promptVersion}" not found.`);
    }

    const spec = VideoSpecSchema.parse(JSON.parse(prompt.spec_json));
    fs.mkdirSync(config.mediaDir, { recursive: true });
    const manifestDir = path.dirname(manifestPath);

    const imported: Array<{ modelId: string; videoId: string; displayName: string }> = [];

    for (const entry of manifest.entries) {
      const videoAbs = path.resolve(manifestDir, entry.videoFile);
      const probed = probeVideoMetadata(videoAbs);
      if (!entry.skipStrictSpecCheck) {
        const check = validateVideoAgainstSpec(probed, spec);
        if (!check.valid) {
          throw new Error(
            `Video "${entry.videoFile}" failed spec validation: ${check.errors.join('; ')}`,
          );
        }
      }

      const modelResult = createOrGetModelRecord(db, config, {
        provider: entry.provider,
        providerModelId: entry.providerModelId,
        displayName: entry.displayName,
        modelVersion: entry.modelVersion ?? null,
        notes: entry.notes ?? null,
        isActive: true,
        isDemo: manifest.isDemo,
      });

      const generationId = createUlid();
      const videoId = createUlid();
      const opaqueFilename = `${videoId}.mp4`;
      const destAbs = path.join(config.mediaDir, opaqueFilename);
      fs.copyFileSync(videoAbs, destAbs);

      const now = nowIso();
      const tx = db.transaction(() => {
        db.prepare(
          `INSERT INTO generations (
            id, model_id, prompt_id, parameters_json, source_path, status, is_demo, created_at, rendered_at
          ) VALUES (?, ?, ?, ?, ?, 'rendered', ?, ?, ?)`,
        ).run(
          generationId,
          modelResult.id,
          prompt.id,
          JSON.stringify(entry.parameters),
          entry.sourceFile ?? null,
          manifest.isDemo ? 1 : 0,
          now,
          now,
        );

        db.prepare(
          `INSERT INTO videos (
            id, generation_id, video_path, duration_ms, width, height, fps, sha256, file_size_bytes, renderer_version, render_profile_version, validation_status, is_eligible, is_demo, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', 1, ?, ?)`,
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
          manifest.rendererVersion,
          config.renderProfileVersion,
          manifest.isDemo ? 1 : 0,
          now,
        );

        db.prepare(
          `INSERT OR IGNORE INTO video_pool (
            id, video_id, generation_id, canonical_model_id, prompt_version, render_profile_version,
            status, video_hash, file_path, duration_ms, width, height, fps, is_demo, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          createUlid(),
          videoId,
          generationId,
          entry.providerModelId,
          manifest.promptVersion,
          config.renderProfileVersion,
          probed.sha256,
          opaqueFilename,
          probed.durationMs,
          probed.width,
          probed.height,
          probed.fps,
          manifest.isDemo ? 1 : 0,
          now,
        );
      });
      tx();

      imported.push({
        modelId: modelResult.id,
        videoId,
        displayName: entry.displayName,
      });
    }

    console.log(JSON.stringify({ importedCount: imported.length, imported }, null, 2));
  } finally {
    db.close();
  }
}

main();
