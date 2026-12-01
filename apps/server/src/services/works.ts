import path from 'node:path';
import { ROOT } from '../infra/paths.js';
import { config } from '../config.js';
import { listProjects, readPublish } from './projects.js';
import type { Project, ProjectPublish } from './projects.js';
import { ensurePoster } from './poster.js';

// 作品 = 已出成片的项目。独立清单接口只回作品字段与发布状态，
// 不复用旧 studio/videos 条目，避免制作中项目混入作品边界。
export interface WorkItem extends Project {
  publish: ProjectPublish | null;
  publishReady: boolean;
  cover: { horizontal: string | null; vertical: string | null };
  /** 成片抽帧封面（35% 位置），作品卡片与视频未播放时的占位图。 */
  posterUrl: string | null;
}

function assetUrl(rel: string): string {
  return `${config.apiPrefix}/assets?path=${encodeURIComponent(rel)}`;
}

export async function listWorks(): Promise<WorkItem[]> {
  return Promise.all(
    listProjects()
      .filter((p) => Boolean(p.artifactRel))
      .map(async (p) => {
        const publish = readPublish(p.id);
        const videoAbs = p.artifactRel ? path.join(ROOT, p.artifactRel) : null;
        const poster = await ensurePoster(videoAbs, `project-${p.id}`);
        return {
          ...p,
          publish,
          publishReady: Boolean(publish?.title && publish?.body),
          cover: publish?.covers ?? { horizontal: null, vertical: null },
          posterUrl: poster ? assetUrl(poster.rel) : null,
        };
      }),
  );
}
