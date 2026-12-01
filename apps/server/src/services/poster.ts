import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ROOT, findBin } from '../infra/paths.js';
import { probeMedia } from '../infra/probe.js';

// 面板自用的封面抽帧：成片首帧常常是黑场，取 35% 位置当缩略图。
// 结果落在 studio/.cache/posters（gitignore），项目目录保持干净；文件比成片旧就重抽。

const CACHE_DIR = path.join(ROOT, 'studio', '.cache', 'posters');

export interface CachedPoster {
  /** 相对工程根的缓存放路径。 */
  rel: string;
  /** 抽帧位置（秒），便于排查。 */
  at: number;
}

function cacheRel(key: string): string {
  return path.join('studio', '.cache', 'posters', `${key}.jpg`).replace(/\\/g, '/');
}

function extractFrame(videoAbs: string, outAbs: string, at: number): Promise<boolean> {
  return new Promise((resolve) => {
    const ffmpeg = findBin('ffmpeg');
    if (!ffmpeg) {
      resolve(false);
      return;
    }
    execFile(
      ffmpeg,
      [
        '-y',
        '-ss', at.toFixed(2),
        '-i', videoAbs,
        '-frames:v', '1',
        '-vf', 'scale=720:-2',
        '-q:v', '4',
        outAbs,
      ],
      { timeout: 20000 },
      (err) => resolve(!err && fs.existsSync(outAbs)),
    );
  });
}

/**
 * 确保某个视频有一张缓存封面；已有且比视频新就直接复用，不重复抽帧。
 * key 由调用方给稳定值（project-<id> / template-<slug>），同一 key 不跨视频复用。
 */
export async function ensurePoster(videoAbs: string | null, key: string, atRatio = 0.35): Promise<CachedPoster | null> {
  if (!videoAbs || !fs.existsSync(videoAbs)) return null;
  const outAbs = path.join(ROOT, cacheRel(key));
  const videoMtime = fs.statSync(videoAbs).mtimeMs;
  if (fs.existsSync(outAbs) && fs.statSync(outAbs).mtimeMs >= videoMtime) {
    return { rel: cacheRel(key), at: -1 };
  }
  const probe = await probeMedia(videoAbs);
  const duration = probe.ok ? probe.duration ?? 0 : 0;
  const at = duration > 1 ? Math.round(duration * atRatio * 100) / 100 : Math.max(0, duration);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const okExtract = await extractFrame(videoAbs, outAbs, at);
  if (!okExtract) {
    // 抽帧失败也把空文件清掉，避免下次误判为已缓存。
    fs.rmSync(outAbs, { force: true });
    return null;
  }
  // 抽帧文件时间可能早于成片（源文件 mtime 更新），统一刷成当前时间保证缓存判定成立。
  const now = new Date();
  fs.utimesSync(outAbs, now, now);
  return { rel: cacheRel(key), at };
}
