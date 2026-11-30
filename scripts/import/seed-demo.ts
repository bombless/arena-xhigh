import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  createOrGetModelRecord,
  createUlid,
  ensureBaselinePrompt,
  loadConfig,
  nowIso,
  openDatabase,
} from '@hma/api';
import { PROMPT_V1 } from '@hma/shared';
import {
  probeVideoMetadata,
  resolveFfmpegBin,
  validateVideoAgainstSpec,
} from '../lib/media-probe.js';

interface DemoModelSpec {
  provider: string;
  providerModelId: string;
  displayName: string;
  modelVersion: string;
  notes: string;
  variants: Array<{
    theme: 'trapezoid' | 'ladders' | 'semicircle' | 'roundtrip';
    accentRgb: [number, number, number];
    secondaryRgb: [number, number, number];
    speedFactor: number;
  }>;
}

const DEMO_MODELS: DemoModelSpec[] = [
  {
    provider: 'demo-sandbox',
    providerModelId: 'demo/gemini-geometric-placeholder',
    displayName: 'Demo Model Alpha (Trapezoid)',
    modelVersion: 'demo-v1',
    notes: 'Synthetic local placeholder animation for Phase 1 & 2 verification.',
    variants: [
      {
        theme: 'trapezoid',
        accentRgb: [45, 212, 191],
        secondaryRgb: [251, 191, 36],
        speedFactor: 1.0,
      },
      {
        theme: 'semicircle',
        accentRgb: [56, 189, 248],
        secondaryRgb: [251, 191, 36],
        speedFactor: 1.15,
      },
    ],
  },
  {
    provider: 'demo-sandbox',
    providerModelId: 'demo/claude-geometric-placeholder',
    displayName: 'Demo Model Beta (Crossed Ladders)',
    modelVersion: 'demo-v1',
    notes: 'Synthetic local placeholder animation for Phase 1 & 2 verification.',
    variants: [
      {
        theme: 'ladders',
        accentRgb: [251, 191, 36],
        secondaryRgb: [45, 212, 191],
        speedFactor: 1.0,
      },
      {
        theme: 'trapezoid',
        accentRgb: [129, 140, 248],
        secondaryRgb: [45, 212, 191],
        speedFactor: 0.9,
      },
    ],
  },
  {
    provider: 'demo-sandbox',
    providerModelId: 'demo/gpt-geometric-placeholder',
    displayName: 'Demo Model Gamma (Semicircle AM-GM-HM)',
    modelVersion: 'demo-v1',
    notes: 'Synthetic local placeholder animation for Phase 1 & 2 verification.',
    variants: [
      {
        theme: 'semicircle',
        accentRgb: [45, 212, 191],
        secondaryRgb: [244, 114, 182],
        speedFactor: 1.0,
      },
      {
        theme: 'roundtrip',
        accentRgb: [52, 211, 153],
        secondaryRgb: [251, 191, 36],
        speedFactor: 1.1,
      },
    ],
  },
  {
    provider: 'demo-sandbox',
    providerModelId: 'demo/deepseek-geometric-placeholder',
    displayName: 'Demo Model Delta (Dual-Rate Motion)',
    modelVersion: 'demo-v1',
    notes: 'Synthetic local placeholder animation for Phase 1 & 2 verification.',
    variants: [
      {
        theme: 'roundtrip',
        accentRgb: [251, 146, 60],
        secondaryRgb: [56, 189, 248],
        speedFactor: 1.0,
      },
      {
        theme: 'ladders',
        accentRgb: [167, 139, 250],
        secondaryRgb: [52, 211, 153],
        speedFactor: 1.2,
      },
    ],
  },
];

// Minimal 5x7 uppercase bitmap font for clean crisp rasterized geometric labels
// without requiring OS-specific font paths.
const FONT_5X7: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  ',': ['00000', '00000', '00000', '00000', '00000', '00100', '01000'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function setPixel(
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  rgb: [number, number, number],
) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= w || iy >= h) return;
  const idx = (iy * w + ix) * 3;
  buf[idx] = rgb[0];
  buf[idx + 1] = rgb[1];
  buf[idx + 2] = rgb[2];
}

function drawLine(
  buf: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rgb: [number, number, number],
  thickness = 2,
) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = x0 + (x1 - x0) * t;
    const cy = y0 + (y1 - y0) * t;
    for (let dx = -thickness; dx <= thickness; dx++) {
      for (let dy = -thickness; dy <= thickness; dy++) {
        if (dx * dx + dy * dy <= thickness * thickness) {
          setPixel(buf, w, h, cx + dx, cy + dy, rgb);
        }
      }
    }
  }
}

function drawCircle(
  buf: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number,
  rgb: [number, number, number],
  filled = false,
) {
  const r2 = r * r;
  for (let dy = -r - 2; dy <= r + 2; dy++) {
    for (let dx = -r - 2; dx <= r + 2; dx++) {
      const dist2 = dx * dx + dy * dy;
      if (filled ? dist2 <= r2 : Math.abs(Math.sqrt(dist2) - r) <= 1.4) {
        setPixel(buf, w, h, cx + dx, cy + dy, rgb);
      }
    }
  }
}

function drawText(
  buf: Uint8Array,
  w: number,
  h: number,
  text: string,
  startX: number,
  startY: number,
  scale: number,
  rgb: [number, number, number],
) {
  let cursor = startX;
  for (const ch of text.toUpperCase()) {
    const glyph = FONT_5X7[ch] ?? FONT_5X7[' ']!;
    for (let row = 0; row < glyph.length; row++) {
      const line = glyph[row]!;
      for (let col = 0; col < line.length; col++) {
        if (line[col] === '1') {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              setPixel(buf, w, h, cursor + col * scale + sx, startY + row * scale + sy, rgb);
            }
          }
        }
      }
    }
    cursor += 6 * scale;
  }
}

async function renderPlaceholderMp4(
  outPath: string,
  variant: DemoModelSpec['variants'][number],
): Promise<void> {
  const renderW = 640;
  const renderH = 360;
  const fps = 30;
  const durationSec = 15;
  const totalFrames = fps * durationSec;
  const ffmpeg = resolveFfmpegBin();

  const args = [
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    `${renderW}x${renderH}`,
    '-r',
    String(fps),
    '-i',
    'pipe:0',
    '-vf',
    'scale=1920:1080:flags=lanczos',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    outPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-600)}`));
    });

    const frame = new Uint8Array(renderW * renderH * 3);
    const bgTemplate = new Uint8Array(renderW * renderH * 3);

    // Pre-paint subtle dark geometric grid background
    for (let y = 0; y < renderH; y++) {
      for (let x = 0; x < renderW; x++) {
        const idx = (y * renderW + x) * 3;
        const isGrid = x % 32 === 0 || y % 32 === 0;
        bgTemplate[idx] = isGrid ? 22 : 11;
        bgTemplate[idx + 1] = isGrid ? 30 : 15;
        bgTemplate[idx + 2] = isGrid ? 44 : 24;
      }
    }

    const writeNextFrame = (f: number) => {
      if (f >= totalFrames) {
        child.stdin.end();
        return;
      }

      frame.set(bgTemplate);
      const t = (f / totalFrames) * variant.speedFactor;
      const phase = Math.min(1, t);
      const osc = 0.5 + 0.5 * Math.sin(t * Math.PI * 2);

      // Header labels (strictly anonymous — never print model name in demo video!)
      drawText(frame, renderW, renderH, 'DEMO PLACEHOLDER', 24, 18, 2, [245, 158, 11]);
      drawText(frame, renderW, renderH, 'H(A,B) = 2AB / (A + B)', 24, 320, 2, [226, 232, 240]);

      if (variant.theme === 'trapezoid') {
        const xL = 160;
        const xR = 480;
        const yBase = 275;
        const hA = 185;
        const hB = Math.round(90 + 40 * osc);
        const topA = yBase - hA;
        const topB = yBase - hB;
        const hHarm = (2 * hA * hB) / (hA + hB);
        const xCross = xL + ((xR - xL) * hA) / (hA + hB);
        const yHarm = yBase - hHarm;

        drawLine(frame, renderW, renderH, xL, yBase, xR, yBase, [148, 163, 184], 2);
        drawLine(frame, renderW, renderH, xL, yBase, xL, topA, variant.accentRgb, 3);
        drawLine(frame, renderW, renderH, xR, yBase, xR, topB, variant.secondaryRgb, 3);
        drawLine(frame, renderW, renderH, xL, topA, xR, topB, [100, 116, 139], 1);

        if (phase > 0.15) {
          drawLine(frame, renderW, renderH, xL, topA, xR, yBase, [148, 163, 184], 1);
          drawLine(frame, renderW, renderH, xL, yBase, xR, topB, [148, 163, 184], 1);
        }
        if (phase > 0.35) {
          drawLine(frame, renderW, renderH, xL, yHarm, xR, yHarm, [244, 114, 182], 2);
          drawLine(
            frame,
            renderW,
            renderH,
            xCross,
            yBase,
            xCross,
            yBase - hHarm / 2,
            [248, 250, 252],
            2,
          );
          drawCircle(
            frame,
            renderW,
            renderH,
            xCross,
            yBase - hHarm / 2,
            5,
            variant.accentRgb,
            true,
          );
        }
        drawText(frame, renderW, renderH, 'A', xL - 18, topA, 2, variant.accentRgb);
        drawText(frame, renderW, renderH, 'B', xR + 10, topB, 2, variant.secondaryRgb);
        drawText(frame, renderW, renderH, 'H', xL - 18, yHarm - 6, 2, [244, 114, 182]);
      } else if (variant.theme === 'ladders') {
        const xL = 170;
        const xR = 470;
        const yBase = 275;
        const hA = 190;
        const hB = Math.round(105 + 35 * osc);
        const hCross = (hA * hB) / (hA + hB);
        const xCross = xL + ((xR - xL) * hA) / (hA + hB);

        drawLine(frame, renderW, renderH, xL, yBase, xR, yBase, [148, 163, 184], 2);
        drawLine(frame, renderW, renderH, xL, yBase, xL, yBase - hA, variant.accentRgb, 2);
        drawLine(frame, renderW, renderH, xR, yBase, xR, yBase - hB, variant.secondaryRgb, 2);
        drawLine(frame, renderW, renderH, xL, yBase - hA, xR, yBase, variant.accentRgb, 3);
        drawLine(frame, renderW, renderH, xL, yBase, xR, yBase - hB, variant.secondaryRgb, 3);

        if (phase > 0.25) {
          drawLine(
            frame,
            renderW,
            renderH,
            xCross,
            yBase,
            xCross,
            yBase - hCross,
            [248, 250, 252],
            3,
          );
          drawCircle(frame, renderW, renderH, xCross, yBase - hCross, 6, [244, 114, 182], true);
        }
        drawText(frame, renderW, renderH, 'A', xL - 18, yBase - hA, 2, variant.accentRgb);
        drawText(frame, renderW, renderH, 'B', xR + 10, yBase - hB, 2, variant.secondaryRgb);
      } else if (variant.theme === 'semicircle') {
        const cx = 320;
        const cy = 250;
        const r = 135;
        const splitX = cx - r + Math.round((0.45 + 0.35 * osc) * (2 * r));
        const aLen = splitX - (cx - r);
        const bLen = cx + r - splitX;
        const gm = Math.sqrt(aLen * bLen);
        const hm = (2 * aLen * bLen) / (aLen + bLen);
        const hmEndX = cx + ((splitX - cx) * (r - hm)) / r;
        const hmEndY = cy - Math.sqrt(Math.max(0, gm * gm - (splitX - hmEndX) ** 2));

        // Semicircle arc
        for (let deg = 0; deg <= 180; deg += 1) {
          const rad = (deg * Math.PI) / 180;
          const px = cx + Math.cos(rad) * r;
          const py = cy - Math.sin(rad) * r;
          drawCircle(frame, renderW, renderH, px, py, 1, [148, 163, 184], true);
        }
        drawLine(frame, renderW, renderH, cx - r, cy, splitX, cy, variant.accentRgb, 3);
        drawLine(frame, renderW, renderH, splitX, cy, cx + r, cy, variant.secondaryRgb, 3);
        drawLine(frame, renderW, renderH, splitX, cy, splitX, cy - gm, [129, 140, 248], 2);
        drawLine(frame, renderW, renderH, cx, cy, splitX, cy - gm, [100, 116, 139], 1);
        if (phase > 0.2) {
          drawCircle(frame, renderW, renderH, splitX, cy - gm, 5, [248, 250, 252], true);
          drawLine(frame, renderW, renderH, splitX, cy - gm, hmEndX, hmEndY, [244, 114, 182], 2);
        }
        drawText(frame, renderW, renderH, 'A', cx - r / 2, cy + 12, 2, variant.accentRgb);
        drawText(frame, renderW, renderH, 'B', cx + r / 2, cy + 12, 2, variant.secondaryRgb);
      } else {
        // Dual-rate round-trip progress visual
        const trackL = 100;
        const trackR = 540;
        const y1 = 135;
        const y2 = 205;
        const y3 = 265;
        drawLine(frame, renderW, renderH, trackL, y1, trackR, y1, [71, 85, 105], 2);
        drawLine(frame, renderW, renderH, trackL, y2, trackR, y2, [71, 85, 105], 2);
        drawLine(frame, renderW, renderH, trackL, y3, trackR, y3, [148, 163, 184], 2);

        const posA = trackL + (trackR - trackL) * ((t * 1.4) % 1);
        const posB = trackL + (trackR - trackL) * ((t * 0.7) % 1);
        const posH = trackL + (trackR - trackL) * ((t * 0.933) % 1);

        drawCircle(frame, renderW, renderH, posA, y1, 8, variant.accentRgb, true);
        drawCircle(frame, renderW, renderH, posB, y2, 8, variant.secondaryRgb, true);
        drawCircle(frame, renderW, renderH, posH, y3, 9, [248, 250, 252], true);

        drawText(frame, renderW, renderH, 'A', 64, y1 - 6, 2, variant.accentRgb);
        drawText(frame, renderW, renderH, 'B', 64, y2 - 6, 2, variant.secondaryRgb);
        drawText(frame, renderW, renderH, 'H', 64, y3 - 6, 2, [248, 250, 252]);
      }

      // Timeline scrubber bar at bottom
      drawLine(
        frame,
        renderW,
        renderH,
        24,
        345,
        24 + Math.round((renderW - 48) * (f / totalFrames)),
        345,
        variant.accentRgb,
        2,
      );

      const ok = child.stdin.write(frame);
      if (ok) {
        setImmediate(() => writeNextFrame(f + 1));
      } else {
        child.stdin.once('drain', () => writeNextFrame(f + 1));
      }
    };

    writeNextFrame(0);
  });
}

async function main() {
  const config = loadConfig();
  const db = openDatabase({
    databasePath: config.databasePath,
    initialEloRating: config.eloInitialRating,
  });

  try {
    const promptId = ensureBaselinePrompt(db);
    fs.mkdirSync(config.mediaDir, { recursive: true });

    const existingDemoVideos = db
      .prepare<[], { cnt: number }>('SELECT COUNT(*) AS cnt FROM videos WHERE is_demo = 1')
      .get()!.cnt;

    if (existingDemoVideos >= 8) {
      console.log(
        `Demo dataset already seeded (${existingDemoVideos} demo videos present). Nothing to do.`,
      );
      return;
    }

    let createdVideos = 0;

    for (const modelSpec of DEMO_MODELS) {
      const modelRes = createOrGetModelRecord(db, config, {
        provider: modelSpec.provider,
        providerModelId: modelSpec.providerModelId,
        displayName: modelSpec.displayName,
        modelVersion: modelSpec.modelVersion,
        notes: modelSpec.notes,
        isActive: true,
        isDemo: true,
      });

      for (const variant of modelSpec.variants) {
        const generationId = createUlid();
        const videoId = createUlid();
        const opaqueFilename = `${videoId}.mp4`;
        const videoAbsPath = path.join(config.mediaDir, opaqueFilename);

        console.log(
          `Rendering demo placeholder MP4: ${modelSpec.displayName} (${variant.theme})...`,
        );
        await renderPlaceholderMp4(videoAbsPath, variant);

        const probed = probeVideoMetadata(videoAbsPath);
        const check = validateVideoAgainstSpec(probed, PROMPT_V1.spec);
        if (!check.valid) {
          throw new Error(`Demo video failed spec validation: ${check.errors.join('; ')}`);
        }

        const now = nowIso();
        const tx = db.transaction(() => {
          db.prepare(
            `INSERT INTO generations (
              id, model_id, prompt_id, parameters_json, status, is_demo, created_at, rendered_at
            ) VALUES (?, ?, ?, ?, 'rendered', 1, ?, ?)`,
          ).run(
            generationId,
            modelRes.id,
            promptId,
            JSON.stringify({ demoTheme: variant.theme }),
            now,
            now,
          );

          db.prepare(
            `INSERT INTO videos (
              id, generation_id, video_path, duration_ms, width, height, fps, sha256, file_size_bytes, renderer_version, render_profile_version, validation_status, is_eligible, is_demo, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', 1, 1, ?)`,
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
            'demo-ffmpeg-placeholder-v1',
            config.renderProfileVersion,
            now,
          );

          db.prepare(
            `INSERT OR IGNORE INTO video_pool (
              id, video_id, generation_id, canonical_model_id, prompt_version, render_profile_version,
              status, video_hash, file_path, duration_ms, width, height, fps, is_demo, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, 1, ?)`,
          ).run(
            createUlid(),
            videoId,
            generationId,
            modelSpec.providerModelId,
            PROMPT_V1.version,
            config.renderProfileVersion,
            probed.sha256,
            opaqueFilename,
            probed.durationMs,
            probed.width,
            probed.height,
            probed.fps,
            now,
          );
        });
        tx();
        createdVideos += 1;
      }
    }

    console.log(
      JSON.stringify(
        {
          seededDemoModels: DEMO_MODELS.length,
          createdDemoVideos: createdVideos,
          mediaDir: config.mediaDir,
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
  }
}

void main();
