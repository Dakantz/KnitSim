<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useGlobalEditorStore, type LinkViewId } from "@/stores/globalEditorStore";

export type LinkQuery = {
  blockId: string | null;
  stitchIds: number[];
};

type LinkCurve = {
  key: string;
  d: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
};

type ActiveLink = {
  kind: "selection" | "hover";
  source: LinkViewId;
  query: LinkQuery;
  color: string;
};

const SELECTION_COLOR = "#d946ef";
const HOVER_COLOR = "#0ea5e9";

const props = defineProps<{
  container: HTMLElement | null;
  visibleViews: LinkViewId[];
  resolveAnchor: (view: LinkViewId, query: LinkQuery) => DOMRect | null;
  enabled: boolean;
}>();

const store = useGlobalEditorStore();
const curves = ref<LinkCurve[]>([]);
let rafId = 0;
let resizeObserver: ResizeObserver | null = null;

const edgePoint = (from: DOMRect, to: DOMRect, origin: DOMRect) => {
  const fx = from.left + from.width / 2;
  const fy = from.top + from.height / 2;
  const tx = to.left + to.width / 2;
  const ty = to.top + to.height / 2;
  const dx = tx - fx;
  const dy = ty - fy;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const x = horizontal ? (dx >= 0 ? from.right : from.left) : fx;
  const y = horizontal ? fy : dy >= 0 ? from.bottom : from.top;
  return { x: x - origin.left, y: y - origin.top, horizontal };
};

const buildCurve = (key: string, from: DOMRect, to: DOMRect, origin: DOMRect, color: string): LinkCurve => {
  const start = edgePoint(from, to, origin);
  const end = edgePoint(to, from, origin);
  const bend = Math.min(120, Math.max(36, Math.hypot(end.x - start.x, end.y - start.y) * 0.35));
  const c1x = start.horizontal ? start.x + (end.x >= start.x ? bend : -bend) : start.x;
  const c1y = start.horizontal ? start.y : start.y + (end.y >= start.y ? bend : -bend);
  const c2x = end.horizontal ? end.x + (start.x >= end.x ? bend : -bend) : end.x;
  const c2y = end.horizontal ? end.y : end.y + (start.y >= end.y ? bend : -bend);
  return {
    key,
    d: `M ${start.x} ${start.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${end.x} ${end.y}`,
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
    color,
  };
};

const sameQuery = (a: LinkQuery, b: LinkQuery) =>
  a.blockId === b.blockId &&
  a.stitchIds.length === b.stitchIds.length &&
  a.stitchIds.every((id, idx) => id === b.stitchIds[idx]);

const activeLinks = (): ActiveLink[] => {
  const visible = new Set(props.visibleViews);
  const {
    hoverSource,
    selectionSource,
    hoveredNodeId,
    hoveredBlockId,
    hoveredStitchIds,
    hoveredPassIds,
    selectedBlockId,
    selectedStitchIds,
  } = store.ui;
  const list: ActiveLink[] = [];

  if (selectionSource && props.visibleViews.length > 0) {
    const stitchIds = selectedStitchIds.length > 0 ? selectedStitchIds : selectedBlockId ? store.index.nodesOf(selectedBlockId) : [];
    const activeSource = visible.has(selectionSource) ? selectionSource : props.visibleViews[0];
    if (selectedBlockId || stitchIds.length > 0) {
      list.push({
        kind: "selection",
        source: activeSource,
        query: { blockId: selectedBlockId, stitchIds },
        color: SELECTION_COLOR,
      });
    }
  }

  if (hoverSource && visible.has(hoverSource)) {
    let query: LinkQuery | null = null;
    if (hoveredNodeId !== null) {
      query = { blockId: store.index.blockOf(hoveredNodeId), stitchIds: [hoveredNodeId] };
    } else {
      const stitchIds = hoveredPassIds.length > 0 ? hoveredPassIds : hoveredStitchIds;
      if (hoveredBlockId || stitchIds.length > 0) {
        query = { blockId: hoveredBlockId, stitchIds };
      }
    }
    const sel = list[0];
    if (query && (!sel || sel.source !== hoverSource || !sameQuery(sel.query, query))) {
      list.push({ kind: "hover", source: hoverSource, query, color: HOVER_COLOR });
    }
  }

  return list;
};

const recompute = () => {
  rafId = 0;
  if (!props.enabled || !props.container) {
    curves.value = [];
    return;
  }
  const links = activeLinks();
  if (links.length === 0) {
    curves.value = [];
    return;
  }
  const origin = props.container.getBoundingClientRect();
  const next: LinkCurve[] = [];
  for (const active of links) {
    const sourceRect = props.resolveAnchor(active.source, active.query);
    if (!sourceRect) continue;
    for (const target of props.visibleViews) {
      if (target === active.source) continue;
      const targetRect = props.resolveAnchor(target, active.query);
      if (!targetRect) continue;
      next.push(buildCurve(`${active.kind}:${active.source}->${target}`, sourceRect, targetRect, origin, active.color));
    }
  }
  curves.value = next;
};

const schedule = () => {
  if (!rafId) rafId = window.requestAnimationFrame(recompute);
};

watch(
  () => [
    props.enabled,
    props.visibleViews,
    store.ui.hoverSource,
    store.ui.selectionSource,
    store.ui.hoveredNodeId,
    store.ui.hoveredBlockId,
    store.ui.hoveredStitchIds,
    store.ui.selectedBlockId,
    store.ui.selectedStitchIds,
    store.ui.hoveredPassIds,
    store.state.revision,
  ],
  schedule,
  { deep: false },
);

watch(
  () => props.container,
  (el, prev) => {
    prev?.removeEventListener("scroll", schedule, true);
    resizeObserver?.disconnect();
    if (!el) return;
    el.addEventListener("scroll", schedule, true);
    resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(el);
    schedule();
  },
  { immediate: true },
);

onMounted(() => {
  window.addEventListener("resize", schedule);
  schedule();
});

onBeforeUnmount(() => {
  if (rafId) window.cancelAnimationFrame(rafId);
  window.removeEventListener("resize", schedule);
  props.container?.removeEventListener("scroll", schedule, true);
  resizeObserver?.disconnect();
});

defineExpose({ refresh: schedule });
</script>

<template>
  <svg v-if="enabled && curves.length > 0" class="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible">
    <g v-for="curve in curves" :key="curve.key">
      <path :d="curve.d" fill="none" stroke="white" stroke-opacity="0.8" stroke-width="4" stroke-linecap="round" />
      <path :d="curve.d" fill="none" :stroke="curve.color" stroke-opacity="0.9" stroke-width="2" stroke-linecap="round" />
      <circle :cx="curve.x1" :cy="curve.y1" r="4" :fill="curve.color" stroke="white" stroke-width="1.5" />
      <circle :cx="curve.x2" :cy="curve.y2" r="4" :fill="curve.color" stroke="white" stroke-width="1.5" />
    </g>
  </svg>
</template>
