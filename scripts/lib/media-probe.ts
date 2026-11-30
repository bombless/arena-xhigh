import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { VideoSpec } from '@hma/shared';
import { sha256File } from '@hma/api';

const require = createRequire(import.meta.url);

export function resolveFfmpegBin(): string {
  try {
    const mod = require('@ffmpeg-installer/ffmpeg') as { path?: string };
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
    const mod = require('@ffprobe-installer/ffprobe') as { path?: string };
    if (mod?.path && fs.existsSync(mod.path)) {
      return mod.path;
    }
  } catch {
    // fallback to system ffprobe
  }
  return 'ffprobe';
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
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    size?: string;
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
    { encoding: 'utf8' },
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
  };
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

export function getToolPathEnv(): NodeJS.ProcessEnv {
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
  };
}
