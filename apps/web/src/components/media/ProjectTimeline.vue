<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import type { TimelineMediaItem, TimelineSnapshot } from '../../api/projects';
import { formatTimecode, type TimelineItem } from '../../lib/timeline';

const props = defineProps<{
  snapshot: TimelineSnapshot;
  currentTime?: number;
}>();

const emit = defineEmits<{ seek: [time: number] }>();

const duration = computed(() => (props.snapshot.duration > 0 ? props.snapshot.duration : 0));

const RULER_H = 26;
const ROW_H = 34;
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;

const stage = ref<HTMLElement | null>(null);
const width = ref(0);
const zoom = ref(1);

const fitPxPerSec = computed(() => (duration.value > 0 ? width.value / duration.value : 1));
const pxPerSec = computed(() => fitPxPerSec.value * zoom.value);
const viewStart = ref(0);

const viewEnd = computed(() => viewStart.value + width.value / pxPerSec.value);

function tToX(t: number): number {
  return (t - viewStart.value) * pxPerSec.value;
}

function xToT(x: number): number {
  return viewStart.value + x / pxPerSec.value;
}

function clampView(): void {
  if (duration.value <= 0) {
    viewStart.value = 0;
    return;
  }
  const maxStart = Math.max(0, duration.value - width.value / pxPerSec.value);
  viewStart.value = Math.min(Math.max(viewStart.value, 0), maxStart);
}

function zoomAt(anchorTime: number, factor: number): void {
  const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom.value * factor));
  if (nextZoom === zoom.value) return;
  const ratio = nextZoom / zoom.value;
  viewStart.value = anchorTime - (anchorTime - viewStart.value) * ratio;
  zoom.value = nextZoom;
  clampView();
}

function zoomCenter(factor: number): void {
  zoomAt(xToT(width.value / 2), factor);
}

function fitView(): void {
  zoom.value = 1;
  viewStart.value = 0;
}

/* ---------- 轨道片段 ---------- */

interface Block extends TimelineItem {
  sub?: string;
  /** 块太窄时退化的短标签（场景号、分段号等）。 */
  shortLabel?: string;
  thumb?: string | null;
  loose?: boolean;
  lane?: 0 | 1;
  active: boolean;
}

/** 素材行有叠层 + 未绑定两条子轨，整行给双倍高度，缩略图才看得清。 */
const MEDIA_ROW_H = ROW_H * 2;

function rowHeight(row: { key: string; blocks: Block[] }): number {
  return row.key === 'image' && row.blocks.some((b) => b.lane !== undefined) ? MEDIA_ROW_H : ROW_H;
}

/** 各轨顶部的累计 y 坐标，行高不等时不能再用 ri * ROW_H。 */
const rowTops = computed(() => {
  const tops: number[] = [];
  let y = RULER_H;
  for (const r of rows.value) {
    tops.push(y);
    y += rowHeight(r);
  }
  return tops;
});

function blockY(ri: number, b: Block): number {
  const top = (rowTops.value[ri] ?? RULER_H) + 4;
  if (b.lane === undefined) return top;
  const laneH = (rowHeight(rows.value[ri]!) - 8) / 2;
  return top + b.lane * laneH;
}

function blockH(ri: number, b: Block): number {
  const h = rowHeight(rows.value[ri]!);
  return b.lane === undefined ? h - 8 : (h - 8) / 2 - 1;
}

/** 按可见宽度决定文案：极窄留空、偏窄只留短标签，避免半个词卡在边上。 */
function labelFor(b: Block): string {
  const visL = Math.max(tToX(b.start), 0);
  const visR = Math.min(tToX(b.end), width.value);
  const px = Math.max(0, visR - visL);
  const text = b.shortLabel ?? b.label ?? '';
  if (px < 30) return '';
  if (px < 96) return text.slice(0, 4);
  return b.label ?? text;
}

function showThumb(b: Block): boolean {
  return Boolean(b.thumb) && (b.end - b.start) * pxPerSec.value >= 44;
}

/** 缩略图宽度跟随子轨高度，窄块不放图。 */
function thumbW(ri: number, b: Block): number {
  return showThumb(b) ? Math.min(32, blockH(ri, b) * 1.6) : 0;
}

/** 文字起点钉在可视区左边缘：块从屏幕外开始时不会只剩半截字。 */
function labelX(ri: number, b: Block): number {
  return Math.max(tToX(b.start), 0) + (thumbW(ri, b) > 0 ? thumbW(ri, b) + 6 : 6);
}

/** 缩略图同样钉左：块左端滑出视口后仍留一张图当锚点。 */
function thumbX(b: Block): number {
  return Math.max(tToX(b.start) + 3, 3);
}

function isActive(start: number, end: number): boolean {
  const t = props.currentTime ?? 0;
  return duration.value > 0 && t >= start && t < end;
}

const sceneBlocks = computed<Block[]>(() =>
  props.snapshot.scenes.map((s) => ({
    id: s.id,
    start: s.start,
    end: s.end,
    label: `${s.id} ${s.title}`,
    shortLabel: s.id,
    active: isActive(s.start, s.end),
  })),
);

const voiceBlocks = computed<Block[]>(() =>
  props.snapshot.voiceSegments.map((v) => ({
    id: v.id,
    start: v.start,
    end: v.end,
    label: v.text,
    // 分段 id 与场景 id 同名（B1/S03…），窄块用台词开头区分，避免两行看起来一样。
    shortLabel: v.text,
    sub: v.id,
    active: isActive(v.start, v.end),
  })),
);

const captionBlocks = computed<Block[]>(() =>
  props.snapshot.captions.map((c, i) => ({
    id: `cap-${i}`,
    start: c.start,
    end: c.end,
    label: c.text,
    active: isActive(c.start, c.end),
  })),
);

const musicBlock = computed<Block | null>(() => {
  const m = props.snapshot.audio.music;
  if (!m) return null;
  const file = m.file ?? m.role;
  return {
    id: 'music',
    start: 0,
    end: duration.value,
    label: file,
    shortLabel: 'BGM',
    sub: `${m.role} · 循环铺满全片`,
    active: isActive(0, duration.value),
  };
});

const imageBlocks = computed<Block[]>(() => {
  const placed: Block[] = [];
  const loose: TimelineMediaItem[] = [];
  for (const m of props.snapshot.media) {
    if (m.kind !== 'image' && m.kind !== 'video') continue;
    const scene = m.sceneId ? props.snapshot.scenes.find((s) => s.id === m.sceneId) : undefined;
    if (m.overlay) {
      placed.push({
        id: m.role,
        start: 0,
        end: duration.value,
        label: m.file ?? m.role,
        sub: `${m.role} · 全程叠层`,
        thumb: m.url,
        lane: 0,
        active: isActive(0, duration.value),
      });
    } else if (scene) {
      placed.push({
        id: m.role,
        start: scene.start,
        end: scene.end,
        label: m.file ?? m.role,
        sub: m.role,
        thumb: m.url,
        lane: 0,
        active: isActive(scene.start, scene.end),
      });
    } else {
      loose.push(m);
    }
  }
  const n = loose.length;
  loose.forEach((m, i) => {
    const start = (duration.value / n) * i;
    const end = (duration.value / n) * (i + 1);
    placed.push({
      id: m.role,
      start,
      end,
      label: m.file ?? m.role,
      sub: `${m.role} · 未绑定场景`,
      thumb: m.url,
      loose: true,
      lane: 1,
      active: isActive(start, end),
    });
  });
  return placed;
});

const rows = computed(() => [
  { key: 'scene', label: '画面场景', blocks: sceneBlocks.value },
  { key: 'voice', label: '配音分段', blocks: voiceBlocks.value },
  { key: 'caption', label: '字幕', blocks: captionBlocks.value },
  { key: 'music', label: 'BGM', blocks: musicBlock.value ? [musicBlock.value] : [] },
  { key: 'image', label: '素材图片', blocks: imageBlocks.value },
]);

const ticks = computed(() => {
  if (duration.value <= 0 || width.value <= 0) return [];
  const targetPx = 64;
  const steps = [1, 2, 5, 10, 15, 30, 60];
  const step = steps.find((s) => s * pxPerSec.value >= targetPx) ?? 60;
  const list: Array<{ t: number; label: string }> = [];
  const first = Math.ceil(viewStart.value / step) * step;
  for (let t = first; t <= viewEnd.value && t <= duration.value; t += step) {
    list.push({ t, label: formatTimecode(t) });
  }
  return list;
});

const playheadX = computed(() => tToX(props.currentTime ?? 0));

const svgHeight = computed(() => RULER_H + rows.value.reduce((sum, r) => sum + rowHeight(r), 0));

/* ---------- 缩放与平移 ---------- */

let ro: ResizeObserver | null = null;
let pan: { startX: number; startView: number; moved: number; captured: boolean; pointerId: number } | null = null;
let suppressClick = false;

function onWheel(e: WheelEvent): void {
  e.preventDefault();
  const rect = stage.value?.getBoundingClientRect();
  const x = rect ? e.clientX - rect.left : width.value / 2;
  zoomAt(xToT(x), e.deltaY < 0 ? 1.25 : 0.8);
}

function onPointerDown(e: PointerEvent): void {
  if (e.button !== 0) return;
  suppressClick = false;
  // 只记录起点，不在这里抓指针：pointer capture 会把后续 click 一起改派到 svg，
  // 片段自己的 @click 永远收不到，表现就是「点了没反应」。真按下去拖起来了再抓。
  pan = { startX: e.clientX, startView: viewStart.value, moved: 0, captured: false, pointerId: e.pointerId };
}

function onPointerMove(e: PointerEvent): void {
  if (!pan) return;
  const dx = e.clientX - pan.startX;
  pan.moved = Math.max(pan.moved, Math.abs(dx));
  if (pan.moved > 4 && !pan.captured) {
    // 指针已释放、合成事件或非可信事件时 setPointerCapture 会抛 NotFoundError，
    // 拖拽本身不依赖捕获，用 svg 自身的 pointermove 照样能平移。
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(pan.pointerId);
      pan.captured = true;
    } catch {
      pan.captured = true;
    }
  }
  viewStart.value = pan.startView - dx / pxPerSec.value;
  clampView();
}

function onPointerUp(e: PointerEvent): void {
  if (pan) {
    if (pan.moved > 4) suppressClick = true;
    if (pan.captured) {
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(pan.pointerId);
      } catch {
        /* 已隐式释放 */
      }
    }
  }
  pan = null;
}

function onBlockClick(b: Block): void {
  if (suppressClick) return;
  emit('seek', b.start);
}

function onResize(entries: ResizeObserverEntry[]): void {
  const entry = entries[0];
  if (!entry) return;
  width.value = entry.contentRect.width;
  clampView();
}

onMounted(() => {
  if (stage.value) {
    ro = new ResizeObserver(onResize);
    ro.observe(stage.value);
    width.value = stage.value.clientWidth;
  }
  stage.value?.addEventListener('wheel', onWheel, { passive: false });
});

onUnmounted(() => {
  ro?.disconnect();
  stage.value?.removeEventListener('wheel', onWheel);
});

const zoomLabel = computed(() => `${Math.round(zoom.value * 100)}%`);
</script>

<template>
  <div class="flex flex-col gap-2">
    <slot />

    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs text-ink-3 num">总时长 {{ formatTimecode(duration) }} · 滚轮缩放 · 拖拽平移 · 点击片段定位</span>
      <div class="flex items-center gap-1">
        <button type="button" class="text-xs text-ink-2 border border-border rounded-control px-2 py-1 whitespace-nowrap" @click="zoomCenter(0.8)">缩小</button>
        <span class="text-xs text-ink-3 num w-10 text-center">{{ zoomLabel }}</span>
        <button type="button" class="text-xs text-ink-2 border border-border rounded-control px-2 py-1 whitespace-nowrap" @click="zoomCenter(1.25)">放大</button>
        <button type="button" class="text-xs text-ink-2 border border-border rounded-control px-2 py-1 whitespace-nowrap" @click="fitView">适应全片</button>
      </div>
    </div>

    <div ref="stage" class="min-w-0 select-none overflow-hidden">
        <svg
          class="block overflow-hidden rounded-control bg-divider"
          :width="width"
          :height="svgHeight"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
        >
        <!-- 标尺 -->
        <g>
          <line
            v-for="tick in ticks"
            :key="tick.t"
            :x1="tToX(tick.t)"
            :x2="tToX(tick.t)"
            y1="0"
            :y2="RULER_H"
            stroke="var(--color-divider)"
            stroke-width="1"
          />
          <text
            v-for="tick in ticks"
            :key="`${tick.t}-label`"
            :x="tToX(tick.t) + 4"
            y="17"
            font-size="10"
            fill="var(--color-text-tertiary)"
            class="num"
          >
            {{ tick.label }}
          </text>
        </g>

        <!-- 轨道 -->
        <g v-for="(row, ri) in rows" :key="row.key">
          <rect
            :x="0"
            :y="rowTops[ri]"
            :width="width"
            :height="rowHeight(row)"
            fill="var(--color-bg)"
            opacity="0.4"
          />
          <g v-for="b in row.blocks" :key="b.id">
            <defs>
              <clipPath :id="`clip-${row.key}-${b.id}`">
                <rect
                  :x="tToX(b.start)"
                  :y="blockY(ri, b)"
                  :width="Math.max(2, (b.end - b.start) * pxPerSec)"
                  :height="blockH(ri, b)"
                  rx="4"
                />
              </clipPath>
            </defs>
            <g
              :clip-path="`url(#clip-${row.key}-${b.id})`"
              class="cursor-pointer"
              @click="onBlockClick(b)"
            >
              <rect
                :x="tToX(b.start)"
                :y="blockY(ri, b)"
                :width="Math.max(2, (b.end - b.start) * pxPerSec)"
                :height="blockH(ri, b)"
                rx="4"
                :fill="b.active ? 'var(--color-brand)' : 'var(--color-brand-soft)'"
                :stroke="b.loose ? 'var(--color-border)' : 'none'"
                stroke-dasharray="4 3"
              />
              <image
                v-if="showThumb(b)"
                :href="b.thumb ?? ''"
                :x="thumbX(b)"
                :y="blockY(ri, b) + 3"
                :width="thumbW(ri, b)"
                :height="blockH(ri, b) - 6"
                preserveAspectRatio="xMidYMid slice"
                pointer-events="none"
              />
              <text
                :x="labelX(ri, b)"
                :y="blockY(ri, b) + blockH(ri, b) / 2 + 4"
                font-size="11"
                :fill="b.active ? '#fff' : 'var(--color-text-secondary)'"
                pointer-events="none"
              >
                {{ labelFor(b) }}
              </text>
            </g>
            <title>{{ `${b.label} ${b.sub ?? ''} · ${formatTimecode(b.start)}–${formatTimecode(b.end)}` }}</title>
          </g>
          <text
            v-if="!row.blocks.length"
            :x="8"
            :y="rowTops[ri] + ROW_H / 2 + 4"
            font-size="11"
            fill="var(--color-text-tertiary)"
          >
            暂无片段
          </text>
        </g>

        <!-- 播放头 -->
        <line
          v-if="playheadX >= 0 && playheadX <= width"
          :x1="playheadX"
          :x2="playheadX"
          y1="0"
          :y2="svgHeight"
          stroke="var(--color-brand)"
          stroke-width="2"
          pointer-events="none"
        />
      </svg>
      </div>
  </div>
</template>
