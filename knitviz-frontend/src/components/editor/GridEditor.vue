<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { Check, Eraser, Eye, EyeOff, ImagePlus, Move, PaintBucket, Paintbrush, Pipette, RotateCcw, Trash2, X, ZoomIn, ZoomOut } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { KnitNodeType } from "@/knitgraph";
import type { GraphNodeSnapshot } from "@/knitgraph/snapshot";
import { everyPassAddress, readChart, type ChartChanges } from "@/knitting/chart";
import { computeImageRect, mapRgbaToGrid, type ImageFitMode } from "@/knitting/imageMap";
import { patternPalette } from "@/knitting/pattern";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

type PaintTool = "brush" | "fill" | "eyedropper" | "eraser";

const MISSING_CELL_COLOUR = "#e2e8f0";
const AXIS_LEFT = 32;
const AXIS_BOTTOM = 18;
const MIN_CELL = 12;
const MAX_CELL = 36;

const store = useGlobalEditorStore();
const { t } = useI18n();
const gridScroll = ref<HTMLDivElement | null>(null);
const gridSvg = ref<SVGSVGElement | null>(null);
const imageInput = ref<HTMLInputElement | null>(null);
const tool = ref<PaintTool>("brush");
const brushColour = ref("#ff0000");
const everyPass = ref(false);
const showSymbols = ref(true);
const cellSize = ref(22);
const pending = reactive<ChartChanges>({});
let isPainting = false;
let strokeEveryPass = false;

type OverlayImage = {
  url: string;
  name: string;
  width: number;
  height: number;
  el: HTMLImageElement;
};

const overlayImage = ref<OverlayImage | null>(null);
const imageFit = ref<ImageFitMode>("cover");
const imageScale = ref(1);
const imageOpacity = ref(0.55);
const imageMaxColors = ref(4);
const imageOffsetX = ref(0);
const imageOffsetY = ref(0);
const movingImage = ref(false);
let imageDragStart: { x: number; y: number; ox: number; oy: number } | null = null;

const nodesById = computed(() => new Map(store.state.graph.nodes.map((node) => [node.id, node])));
const litIds = computed(() => new Set(store.ui.selectedStitchIds));
const hoveredIds = computed(() =>
  new Set(store.ui.hoveredNodeId !== null ? [store.ui.hoveredNodeId] : store.ui.hoveredStitchIds),
);
const passIds = computed(() => new Set(store.ui.hoveredPassIds));
const palette = computed(() => patternPalette(store.state.workspace));
const paintedEntries = computed(() => Object.keys(readChart(store.state.workspace)));
const rowCount = computed(() => store.index.rows.length);
const columnCount = computed(() => Math.max(0, ...store.index.rows.map((row) => row?.length ?? 0)));

const gridWidth = computed(() => columnCount.value * cellSize.value);
const gridHeight = computed(() => rowCount.value * cellSize.value);

const cells = computed(() =>
  store.index.rows.flatMap((stitches, row) =>
    Array.from({ length: columnCount.value }, (_, stitch) => {
      const node = nodesById.value.get(stitches?.[stitch] ?? -1);
      const address = node && store.index.addressOf(node.id);
      return {
        key: `${row}:${stitch}`,
        row,
        stitch,
        address,
        node,
        x: AXIS_LEFT + stitch * cellSize.value,
        y: row * cellSize.value,
      };
    }),
  ),
);

const rowAxes = computed(() =>
  Array.from({ length: rowCount.value }, (_, row) => ({
    row,
    label: row === 0 ? "CO" : `R${row}`,
    y: row * cellSize.value + cellSize.value / 2,
  })),
);

const colAxes = computed(() =>
  Array.from({ length: columnCount.value }, (_, stitch) => ({
    stitch,
    label: stitch === 0 || (stitch + 1) % 5 === 0 ? String(stitch + 1) : "",
    x: AXIS_LEFT + stitch * cellSize.value + cellSize.value / 2,
  })).filter((item) => item.label),
);

const cssColour = (colour: GraphNodeSnapshot["color"]) =>
  typeof colour === "number" ? `#${colour.toString(16).padStart(6, "0")}` : colour;

const symbolColour = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) || 0);
  return r * 0.299 + g * 0.587 + b * 0.114 > 145 ? "#0f172a" : "#ffffff";
};

const orphanKeys = computed(() => paintedEntries.value.filter((key) => !store.index.paintKeys.has(key)));

const clearOrphans = () => store.paintChart(Object.fromEntries(orphanKeys.value.map((key) => [key, null])));
const clearAllPaint = () => store.paintChart(Object.fromEntries(paintedEntries.value.map((key) => [key, null])));

const fillOf = (address: string | undefined, node: GraphNodeSnapshot | undefined) => {
  if (!node) return MISSING_CELL_COLOUR;
  const colour = address && (pending[address] ?? pending[everyPassAddress(address)]);
  return colour || cssColour(node.color);
};

const symbolOf = (node: GraphNodeSnapshot) => {
  if (node.type === KnitNodeType.PURL) return "•";
  if (node.type === KnitNodeType.YARN_OVER) return "○";
  if (node.type === KnitNodeType.INCREASE) return "M";
  if (node.type === KnitNodeType.SLIP) return "V";
  if (node.type === KnitNodeType.BIND_OFF) return "⌒";
  if (node.type === KnitNodeType.DECREASE) return node.lean === "left" ? "\\" : "/";
  return "";
};

const paintAddress = (address: string | undefined, allPasses: boolean) => {
  if (!address) return;
  pending[allPasses ? everyPassAddress(address) : address] = tool.value === "eraser" ? null : brushColour.value;
};

const fillRow = (rowIndex: number, allPasses: boolean) => {
  const rowNodes = store.index.rows[rowIndex] ?? [];
  const changes: ChartChanges = {};
  for (const nodeId of rowNodes) {
    const address = store.index.addressOf(nodeId);
    if (address) changes[allPasses ? everyPassAddress(address) : address] = brushColour.value;
  }
  if (Object.keys(changes).length > 0) store.paintChart(changes);
};

const startStroke = (event: PointerEvent, row: number, address: string | undefined, node: GraphNodeSnapshot | undefined) => {
  if (node) {
    const pos = store.index.positionOf(node.id);
    const place = pos ? `${pos.row === 0 ? "Cast on" : `R${pos.row}`} · S${pos.stitch + 1}` : `#${node.id}`;
    store.select({
      source: "chart",
      blockId: store.index.blockOf(node.id),
      stitchIds: [node.id],
      label: `UV · ${place}`,
      toggle: true,
    });
  }
  const allPasses = everyPass.value || event.shiftKey;
  if (tool.value === "eyedropper") {
    if (node) {
      brushColour.value = fillOf(address, node);
      tool.value = "brush";
    }
    return;
  }
  if (tool.value === "fill") {
    fillRow(row, allPasses);
    return;
  }
  isPainting = true;
  strokeEveryPass = allPasses;
  paintAddress(address, strokeEveryPass);
};

const continueStroke = (address: string | undefined) => {
  if (isPainting) paintAddress(address, strokeEveryPass);
};

const endStroke = () => {
  if (!isPainting) return;
  isPainting = false;
  if (Object.keys(pending).length > 0) store.paintChart({ ...pending });
};

const clearPending = () => Object.keys(pending).forEach((key) => delete pending[key]);

const zoom = (delta: number) => {
  cellSize.value = Math.min(MAX_CELL, Math.max(MIN_CELL, cellSize.value + delta));
};

const overlayRect = computed(() => {
  if (!overlayImage.value) return null;
  return computeImageRect(
    overlayImage.value.width,
    overlayImage.value.height,
    gridWidth.value,
    gridHeight.value,
    imageFit.value,
    imageScale.value,
    imageOffsetX.value,
    imageOffsetY.value,
  );
});

const resetImageTransform = () => {
  imageScale.value = 1;
  imageOffsetX.value = 0;
  imageOffsetY.value = 0;
};

const clearOverlayImage = () => {
  if (overlayImage.value) URL.revokeObjectURL(overlayImage.value.url);
  overlayImage.value = null;
  movingImage.value = false;
  imageDragStart = null;
  if (imageInput.value) imageInput.value.value = "";
};

const onImageSelected = (event: Event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    clearOverlayImage();
    overlayImage.value = { url, name: file.name, width: img.naturalWidth, height: img.naturalHeight, el: img };
    resetImageTransform();
    imageOpacity.value = 0.55;
    movingImage.value = true;
  };
  img.onerror = () => URL.revokeObjectURL(url);
  img.src = url;
};

const startImageDrag = (event: PointerEvent) => {
  if (!overlayImage.value || !movingImage.value) return;
  event.preventDefault();
  event.stopPropagation();
  imageDragStart = {
    x: event.clientX,
    y: event.clientY,
    ox: imageOffsetX.value,
    oy: imageOffsetY.value,
  };
};

const moveImageDrag = (event: PointerEvent) => {
  if (!imageDragStart || gridWidth.value <= 0 || gridHeight.value <= 0) return;
  const dx = (event.clientX - imageDragStart.x) / gridWidth.value;
  const dy = (event.clientY - imageDragStart.y) / gridHeight.value;
  imageOffsetX.value = imageDragStart.ox + dx;
  imageOffsetY.value = imageDragStart.oy + dy;
};

const endImageDrag = () => {
  imageDragStart = null;
};

const applyOverlayImage = () => {
  const img = overlayImage.value;
  const cols = columnCount.value;
  const rows = rowCount.value;
  if (!img || cols <= 0 || rows <= 0) return;

  const canvas = document.createElement("canvas");
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.clearRect(0, 0, cols, rows);
  const rect = computeImageRect(
    img.width,
    img.height,
    cols,
    rows,
    imageFit.value,
    imageScale.value,
    imageOffsetX.value,
    imageOffsetY.value,
  );
  ctx.drawImage(img.el, rect.x, rect.y, rect.width, rect.height);

  const rgba = ctx.getImageData(0, 0, cols, rows).data;
  const mapped = mapRgbaToGrid(rgba, cols, rows, imageMaxColors.value);
  const changes: ChartChanges = {};
  for (const cell of cells.value) {
    if (!cell.address) continue;
    const vx = cell.stitch;
    const vy = cell.row;
    const color = mapped[vy]?.[vx];
    if (color) changes[cell.address] = color;
  }
  if (Object.keys(changes).length > 0) {
    store.paintChart(changes);
    imageOpacity.value = 0;
    movingImage.value = false;
  }
};

window.addEventListener("pointermove", moveImageDrag);
window.addEventListener("pointerup", endStroke);
window.addEventListener("pointerup", endImageDrag);
onBeforeUnmount(() => {
  window.removeEventListener("pointermove", moveImageDrag);
  window.removeEventListener("pointerup", endStroke);
  window.removeEventListener("pointerup", endImageDrag);
  clearOverlayImage();
});
watch(() => [store.state.graph, store.state.error], clearPending);
const getNodesRect = (nodeIds: number[]): DOMRect | null => {
  const host = gridScroll.value?.getBoundingClientRect();
  if (!host || !gridScroll.value || nodeIds.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const id of nodeIds) {
    const el = gridScroll.value.querySelector<SVGRectElement>(`rect[data-node-id="${id}"]`);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.right <= host.left || rect.left >= host.right || rect.bottom <= host.top || rect.top >= host.bottom) continue;
    if (rect.left < minX) minX = rect.left;
    if (rect.top < minY) minY = rect.top;
    if (rect.right > maxX) maxX = rect.right;
    if (rect.bottom > maxY) maxY = rect.bottom;
  }
  if (!Number.isFinite(minX)) return null;
  const left = Math.max(minX, host.left);
  const top = Math.max(minY, host.top);
  const right = Math.min(maxX, host.right);
  const bottom = Math.min(maxY, host.bottom);
  return right > left && bottom > top ? new DOMRect(left, top, right - left, bottom - top) : null;
};

const revealSelection = () => {
  const ids = store.ui.selectedStitchIds;
  if (ids.length === 0 || !gridScroll.value || gridScroll.value.offsetParent === null) return;
  const el = gridScroll.value.querySelector<SVGRectElement>(`rect[data-node-id="${ids[0]}"]`);
  el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
};

watch(
  () => [store.ui.selectedStitchIds, store.ui.selectionSource] as const,
  ([ids, source]) => {
    if (ids.length === 0 || source === "chart") return;
    revealSelection();
  },
);

const getSvgMarkup = () => gridSvg.value?.outerHTML ?? null;

defineExpose({ getNodesRect, getSvgMarkup, revealSelection });
</script>

<template>
  <section class="flex h-full min-h-0 flex-col gap-1.5 rounded-md border bg-background p-2 text-xs">
    <header class="flex flex-wrap items-center gap-1.5 border-b pb-1.5">
      <div class="inline-flex rounded-md bg-muted p-0.5">
        <button
          type="button"
          class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm px-2 transition-colors"
          :class="tool === 'brush' ? 'bg-background font-medium text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'"
          @click="tool = 'brush'"
        >
          <Paintbrush class="size-3" />
          {{ t("grid.brush") }}
        </button>
        <button
          type="button"
          class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm px-2 transition-colors"
          :class="tool === 'fill' ? 'bg-background font-medium text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'"
          @click="tool = 'fill'"
        >
          <PaintBucket class="size-3" />
          {{ t("grid.row") }}
        </button>
        <button
          type="button"
          class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm px-2 transition-colors"
          :class="tool === 'eyedropper' ? 'bg-background font-medium text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'"
          @click="tool = 'eyedropper'"
        >
          <Pipette class="size-3" />
          {{ t("grid.pick") }}
        </button>
        <button
          type="button"
          class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm px-2 transition-colors"
          :class="tool === 'eraser' ? 'bg-background font-medium text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'"
          @click="tool = 'eraser'"
        >
          <Eraser class="size-3" />
          {{ t("grid.erase") }}
        </button>
      </div>

      <div class="flex items-center gap-1">
        <button
          v-for="colour in palette"
          :key="colour"
          type="button"
          class="size-4.5 cursor-pointer rounded-full border border-black/20 transition-transform hover:scale-110"
          :class="{ 'ring-2 ring-foreground ring-offset-1': brushColour.toLowerCase() === colour }"
          :style="{ background: colour }"
          :title="`Use yarn ${colour}`"
          @click="brushColour = colour; if (tool === 'eraser') tool = 'brush'"
        />
        <input
          v-model="brushColour"
          type="color"
          class="h-6 w-7 cursor-pointer rounded border p-0.5"
          title="Custom UV colour"
        />
      </div>

      <Button
        size="xs"
        :variant="everyPass ? 'secondary' : 'outline'"
        class="h-6 text-[11px]"
        @click="everyPass = !everyPass"
      >
        {{ t("grid.allPasses") }}
      </Button>

      <input ref="imageInput" type="file" accept="image/*" class="hidden" @change="onImageSelected" />
      <Button
        size="xs"
        :variant="overlayImage ? 'secondary' : 'outline'"
        class="h-6 gap-1 px-2 text-[11px]"
        @click="imageInput?.click()"
      >
        <ImagePlus class="size-3" />
        {{ t("grid.image") }}
      </Button>

      <div class="ml-auto flex items-center gap-1">
        <Button size="icon-xs" variant="outline" :title="t('grid.zoomOut')" :disabled="cellSize <= MIN_CELL" @click="zoom(-4)">
          <ZoomOut />
        </Button>
        <Button size="icon-xs" variant="outline" :title="t('grid.zoomIn')" :disabled="cellSize >= MAX_CELL" @click="zoom(4)">
          <ZoomIn />
        </Button>
        <Button
          size="xs"
          variant="ghost"
          class="h-6 gap-1 px-1.5 text-[11px]"
          @click="showSymbols = !showSymbols"
        >
          <Eye v-if="showSymbols" class="size-3" />
          <EyeOff v-else class="size-3" />
          {{ t("grid.symbols") }}
        </Button>
        <Button
          v-if="paintedEntries.length > 0"
          size="xs"
          variant="ghost"
          class="h-6 gap-1 px-1.5 text-[11px] text-destructive"
          @click="clearAllPaint"
        >
          <Trash2 class="size-3" />
          {{ t("grid.clear") }} ({{ paintedEntries.length }})
        </Button>
      </div>
    </header>

    <div v-if="overlayImage" class="flex flex-wrap items-center gap-2 rounded-md border bg-muted/35 px-2.5 py-1.5 text-[11px]">
      <img :src="overlayImage.url" :alt="overlayImage.name" class="size-7 rounded border object-cover" />
      <span class="max-w-28 truncate font-medium" :title="overlayImage.name">{{ overlayImage.name }}</span>
      <select v-model="imageFit" class="h-6 rounded border bg-background px-1.5 text-[11px]">
        <option value="cover">{{ t("grid.fitCover") }}</option>
        <option value="contain">{{ t("grid.fitContain") }}</option>
        <option value="stretch">{{ t("grid.fitStretch") }}</option>
      </select>
      <label class="flex items-center gap-1">
        <span class="text-muted-foreground">{{ t("grid.scale") }}</span>
        <input v-model.number="imageScale" type="range" min="0.5" max="2" step="0.05" class="w-16" />
      </label>
      <label class="flex items-center gap-1">
        <span class="text-muted-foreground">{{ t("grid.opacity") }}</span>
        <input v-model.number="imageOpacity" type="range" min="0" max="1" step="0.05" class="w-16" />
      </label>
      <label class="flex items-center gap-1">
        <span class="text-muted-foreground">{{ t("grid.colors") }}</span>
        <select v-model.number="imageMaxColors" class="h-6 rounded border bg-background px-1 text-[11px]">
          <option :value="2">2</option>
          <option :value="3">3</option>
          <option :value="4">4</option>
          <option :value="6">6</option>
          <option :value="8">8</option>
          <option :value="0">{{ t("grid.colorsFull") }}</option>
        </select>
      </label>
      <div class="ml-auto flex items-center gap-1">
        <Button
          size="xs"
          :variant="movingImage ? 'secondary' : 'outline'"
          class="h-6 gap-1 px-2 text-[11px]"
          @click="movingImage = !movingImage; if (movingImage && imageOpacity === 0) imageOpacity = 0.55"
        >
          <Move class="size-3" />
          {{ t("grid.moveImage") }}
        </Button>
        <Button size="icon-xs" variant="ghost" :title="t('grid.resetImage')" @click="resetImageTransform">
          <RotateCcw class="size-3" />
        </Button>
        <Button size="xs" class="h-6 gap-1 px-2 text-[11px]" @click="applyOverlayImage">
          <Check class="size-3" />
          {{ t("grid.applyImage") }}
        </Button>
        <Button size="icon-xs" variant="ghost" :title="t('grid.removeImage')" @click="clearOverlayImage">
          <X />
        </Button>
      </div>
    </div>

    <div v-if="orphanKeys.length > 0" class="flex items-center justify-between gap-2 rounded bg-muted/50 px-2 py-1 text-[11px] text-muted-foreground">
      <span>{{ orphanKeys.length }} {{ orphanKeys.length === 1 ? t("grid.unusedPaint") : t("grid.unusedPaints") }}</span>
      <Button size="xs" variant="outline" class="h-5 text-[11px]" @click="clearOrphans">{{ t("grid.clean") }}</Button>
    </div>

    <div ref="gridScroll" class="grid-scroll min-h-0 flex-1 overflow-auto">
      <svg
        v-if="rowCount > 0 && columnCount > 0"
        ref="gridSvg"
        :viewBox="`0 0 ${AXIS_LEFT + gridWidth + 4} ${gridHeight + AXIS_BOTTOM}`"
        :width="AXIS_LEFT + gridWidth + 4"
        :height="gridHeight + AXIS_BOTTOM"
        @pointerleave="store.ui.hoveredNodeId = null; if (store.ui.hoverSource === 'chart') store.ui.hoverSource = null"
      >
        <defs>
          <clipPath id="uv-grid-clip">
            <rect :x="AXIS_LEFT" y="0" :width="gridWidth" :height="gridHeight" />
          </clipPath>
        </defs>
        <text
          v-for="axis in rowAxes"
          :key="`r-${axis.row}`"
          class="axis-label"
          :x="AXIS_LEFT - 5"
          :y="axis.y"
          text-anchor="end"
        >{{ axis.label }}</text>
        <text
          v-for="axis in colAxes"
          :key="`c-${axis.stitch}`"
          class="axis-label"
          :x="axis.x"
          :y="gridHeight + 11"
          text-anchor="middle"
        >{{ axis.label }}</text>

        <g
          v-for="cell in cells"
          :key="cell.key"
          @pointerdown.prevent="startStroke($event, cell.row, cell.address, cell.node)"
          @pointerenter="store.ui.hoveredNodeId = cell.node?.id ?? null; store.ui.hoverSource = cell.node ? 'chart' : null; continueStroke(cell.address)"
        >
          <rect
            :data-node-id="cell.node?.id"
            :x="cell.x"
            :y="cell.y"
            :width="cellSize"
            :height="cellSize"
            :fill="fillOf(cell.address, cell.node)"
            :class="{
              hovered: cell.node && hoveredIds.has(cell.node.id),
              lit: cell.node && litIds.has(cell.node.id),
              pass: cell.node && passIds.has(cell.node.id),
              eyedropper: tool === 'eyedropper',
            }"
          />
          <rect
            v-if="cell.node && passIds.has(cell.node.id)"
            class="pass-overlay"
            :x="cell.x"
            :y="cell.y"
            :width="cellSize"
            :height="cellSize"
          />
          <text
            v-if="showSymbols && cell.node"
            class="symbol"
            :x="cell.x + cellSize / 2"
            :y="cell.y + cellSize / 2"
            :fill="symbolColour(fillOf(cell.address, cell.node))"
            :font-size="Math.max(10, Math.round(cellSize * 0.6))"
          >{{ symbolOf(cell.node) }}</text>
        </g>
        <image
          v-if="overlayImage && overlayRect && imageOpacity > 0"
          :href="overlayImage.url"
          :x="AXIS_LEFT + overlayRect.x"
          :y="overlayRect.y"
          :width="overlayRect.width"
          :height="overlayRect.height"
          preserveAspectRatio="none"
          clip-path="url(#uv-grid-clip)"
          :opacity="imageOpacity"
          :class="movingImage ? 'cursor-grab active:cursor-grabbing' : 'pointer-events-none'"
          @pointerdown="startImageDrag"
        />
        <rect
          v-if="overlayImage && overlayRect && movingImage && imageOpacity > 0"
          :x="AXIS_LEFT + overlayRect.x"
          :y="overlayRect.y"
          :width="overlayRect.width"
          :height="overlayRect.height"
          fill="none"
          stroke="#4f46e5"
          stroke-width="1.5"
          stroke-dasharray="4 3"
          clip-path="url(#uv-grid-clip)"
          class="pointer-events-none"
        />
      </svg>
    </div>
  </section>
</template>

<style scoped>
.grid-scroll {
  touch-action: none;
}

rect {
  stroke: rgb(0 0 0 / 0.22);
  stroke-width: 0.6;
  cursor: crosshair;
}

rect.eyedropper {
  cursor: copy;
}

rect.lit {
  stroke: #d946ef;
  stroke-width: 2;
}

rect.hovered {
  stroke: #0ea5e9;
  stroke-width: 2.2;
}

rect.pass {
  stroke-width: 3;
}

rect.pass-overlay {
  fill: #0ea5e9;
  fill-opacity: 0.28;
  stroke: none;
  pointer-events: none;
}

text.symbol {
  text-anchor: middle;
  dominant-baseline: central;
  pointer-events: none;
  user-select: none;
}

text.axis-label {
  font-size: 10px;
  fill: var(--muted-foreground);
  dominant-baseline: central;
  pointer-events: none;
  user-select: none;
}
</style>
