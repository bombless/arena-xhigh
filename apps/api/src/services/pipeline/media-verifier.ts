import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { VideoSpec } from '@hma/shared';
import { sha256File } from '../../utils/crypto.js';

const rootRequire = createRequire(path.resolve(process.cwd(), 'package.json'));

export function resolveFfmpegBin(): string {
  try {
    const mod = rootRequire('@ffmpeg-installer/ffmpeg') as { path?: string };
    if (mod?.path && fs.existsSync(mod.path)) {
      return mod.path;
    }
  } catch {
    // fallback to system ffmpeg
  }
  return 'ffmpeg';
}

export function resolveFfprobeBin(): string {
  try {
    const mod = rootRequire('@ffprobe-installer/ffprobe') as { path?: string };
    if (mod?.path && fs.existsSync(mod.path)) {
      return mod.path;
    }
  } catch {
    // fallback to system ffprobe
  }
  return 'ffprobe';
}

/**
 * Produces an isolated subprocess environment stripped of all API keys,
 * admin tokens, database salts, and provider credentials (§8.1).
 */
export function getSanitizedSubprocessEnv(): NodeJS.ProcessEnv {
  const ffmpegDir = path.dirname(resolveFfmpegBin());
  const ffprobeDir = path.dirname(resolveFfprobeBin());
  const delimiter = process.platform === 'win32' ? ';' : ':';
  const existingPath = process.env.PATH ?? '';
  return {
    PATH: [ffmpegDir, ffprobeDir, existingPath].filter(Boolean).join(delimiter),
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    NODE_ENV: 'production',
  };
}

export interface ProbedVideoMetadata {
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  codec: string;
  hasAudio: boolean;
  fileSizeBytes: number;
  sha256: string;
  formatTags: Record<string, string>;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  tags?: Record<string, string>;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    size?: string;
    tags?: Record<string, string>;
  };
}

function parseFrameRate(rateStr: string | undefined): number {
  if (!rateStr) return 0;
  const parts = rateStr.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return num / den;
    }
  }
  const single = Number(rateStr);
  return Number.isFinite(single) ? single : 0;
}

export function probeVideoMetadata(mp4Path: string): ProbedVideoMetadata {
  if (!fs.existsSync(mp4Path)) {
    throw new Error(`Video file not found: ${mp4Path}`);
  }

  const ffprobe = resolveFfprobeBin();
  const stdout = execFileSync(
    ffprobe,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', mp4Path],
    { encoding: 'utf8', env: getSanitizedSubprocessEnv(), timeout: 30_000 },
  );

  const parsed = JSON.parse(stdout) as FfprobeOutput;
  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw new Error(`No video stream found in ${mp4Path}`);
  }

  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  const width = videoStream.width ?? 0;
  const height = videoStream.height ?? 0;
  const fps = parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate);
  const durationSec = Number(parsed.format?.duration ?? videoStream.duration ?? 0);
  const durationMs = Math.round(durationSec * 1000);
  const stat = fs.statSync(mp4Path);

  return {
    width,
    height,
    fps: Number(fps.toFixed(2)),
    durationMs,
    codec: (videoStream.codec_name ?? 'unknown').toLowerCase(),
    hasAudio,
    fileSizeBytes: stat.size,
    sha256: sha256File(mp4Path),
    formatTags: parsed.format?.tags ?? {},
  };
}

/**
 * Strips container metadata tags (encoder notes, titles, comments) so rendered MP4
 * files never expose model identity, provider names, or internal paths (§14).
 */
export function stripMp4Metadata(inputPath: string, outputPath: string): void {
  const ffmpeg = resolveFfmpegBin();
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-i',
      inputPath,
      '-c',
      'copy',
      '-map_metadata',
      '-1',
      '-fflags',
      '+bitexact',
      '-movflags',
      '+faststart',
      outputPath,
    ],
    {
      env: getSanitizedSubprocessEnv(),
      stdio: 'pipe',
      timeout: 30_000,
    },
  );
}

export function validateVideoAgainstSpec(
  meta: ProbedVideoMetadata,
  spec: VideoSpec,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (meta.width !== spec.width || meta.height !== spec.height) {
    errors.push(
      `Resolution mismatch: expected ${spec.width}x${spec.height}, got ${meta.width}x${meta.height}`,
    );
  }

  if (Math.abs(meta.fps - spec.fps) > 1.0) {
    errors.push(`FPS mismatch: expected ~${spec.fps}, got ${meta.fps}`);
  }

  if (meta.durationMs < spec.minDurationMs || meta.durationMs > spec.maxDurationMs) {
    errors.push(
      `Duration ${meta.durationMs}ms outside allowed window [${spec.minDurationMs}ms, ${spec.maxDurationMs}ms]`,
    );
  }

  if (spec.codec.toLowerCase() === 'h264' && meta.codec !== 'h264') {
    errors.push(`Codec mismatch: expected h264, got ${meta.codec}`);
  }

  if (spec.audioPolicy === 'silent' && meta.hasAudio) {
    errors.push('Audio stream detected, but prompt spec requires silent video.');
  }

  if (meta.fileSizeBytes > spec.maxFileSizeBytes) {
    errors.push(
      `File size ${meta.fileSizeBytes} bytes exceeds max ${spec.maxFileSizeBytes} bytes.`,
    );
  }

  return { valid: errors.length === 0, errors };
}

export interface SourceSafetyCheckResult {
  safe: boolean;
  errors: string[];
  warnings: string[];
}

export function scanGeneratedSourceSafety(
  html: string,
  maxBytes = 512 * 1024,
): SourceSafetyCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const byteSize = Buffer.byteLength(html, 'utf8');
  if (byteSize === 0) {
    errors.push('Generated HTML is empty.');
  }
  if (byteSize > maxBytes) {
    errors.push(`Generated source size ${byteSize} bytes exceeds limit (${maxBytes} bytes).`);
  }

  if (/\.\.[\\/]/.test(html) || /\/etc\/|\/var\/lib\/|arena\.sqlite/i.test(html)) {
    errors.push('Disallowed filesystem path reference detected in generated HTML.');
  }
  if (/\b(child_process|process\.env|require\s*\(\s*['"]fs['"]\s*\))/i.test(html)) {
    errors.push('Disallowed Node runtime primitive detected in generated HTML.');
  }
  if (/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/i.test(html)) {
    errors.push('Network call primitive detected in generated HTML/JS.');
  }
  if (/\beval\s*\(|new\s+Function\s*\(/i.test(html)) {
    errors.push('Dynamic code evaluation (eval / new Function) detected.');
  }
  if (/<script[^>]+src\s*=\s*["']https?:\/\//i.test(html)) {
    warnings.push('External HTTP script tag detected; ensure offline/sandbox safety.');
  }

  return {
    safe: errors.length === 0,
    errors,
    warnings,
  };
}
