<script setup lang="ts">
import { computed, useTemplateRef } from "vue";
import { useElementSize } from "@vueuse/core";
import { Check, GripVertical, Plus, Trash2 } from "@lucide/vue";
import { vDraggable } from "vue-draggable-plus";
import PatternChips from "@/components/editor/PatternChips.vue";
import { Button } from "@/components/ui/button";
import { usePatternEditorContext } from "@/composables/usePatternEditorContext";
import { useI18n } from "@/i18n";
import { removeBlock, rowStitchWidth, unwrapRepeat, type PatternRepeat, type Place } from "@/knitting/pattern";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

const store = useGlobalEditorStore();
const { t } = useI18n();
const { view, edits, popover, hoverLinks, selection, drag, menu } = usePatternEditorContext();
const {
  plainLabels,
  pattern,
  castOnStitches,
  castOnColour,
  totalGraphRows,
  activeRepeats,
  emptyRepeatsAt,
  gridColumns,
  rowGaps,
  rowRangeLabel,
  countOf,
} = view;
const { edit, insertRow, appendRowAtEnd } = edits;
const { openPanel, openInsert, anchorOf } = popover;
const { hoveredPassBadge, endHover, enterBlock, enterRow, hoverPass } = hoverLinks;
const { selectedRows, selectedChips, clearSelection, clickRowLabel, clickChip } = selection;
const {
  draggingKind,
  replaceTargetId,
  splitRatio,
  dragOverRowReplace,
  chipDrag,
  rowGapDrag,
  rowHandleDrag,
} = drag;
const { openContextMenu } = menu;
const chipTracks = useTemplateRef<HTMLElement[]>("chipTracks");
const { width: chipTrackWidth } = useElementSize(computed(() => chipTracks.value?.[0]));

const chipScale = computed(() => {
  const widest = Math.max(1, ...pattern.value.rows.map(rowStitchWidth));
  return ((chipTrackWidth.value || 560) - 1) / widest;
});

const repeatDepthStyle = (depth: number) =>
  depth % 2 === 0
    ? "border-indigo-500/80 bg-indigo-50/75 text-indigo-900 hover:border-indigo-600 hover:bg-indigo-100/75"
    : "border-amber-500/80 bg-amber-50/75 text-amber-900 hover:border-amber-600 hover:bg-amber-100/75";

const repeatBadgeStyle = (depth: number) =>
  depth % 2 === 0 ? "bg-indigo-600 text-white" : "bg-amber-600 text-white";

const isDropActive = computed(() => draggingKind.value !== null);

const repeatPlaceInto = (repeat: PatternRepeat): Place => ({ into: repeat.block.id! });
</script>

<template>
<div class="grid items-stretch gap-x-1 gap-y-0" :style="{ gridTemplateColumns: gridColumns }" @click.self="clearSelection">
  <button
    type="button"
    class="col-span-full flex cursor-pointer items-center gap-2 rounded-md border bg-muted/55 px-2.5 py-1.5 text-start transition-colors hover:border-foreground/35 hover:bg-muted/80"
    :class="{ 'ring-2 ring-fuchsia-500': pattern.castOn.id === store.ui.selectedBlockId }"
    :style="{ gridRow: 1 }"
    :data-block-id="pattern.castOn.id"
    :title="t('pattern.castOnHint')"
    @click="openPanel('castOn', pattern.castOn.id!, anchorOf($event))"
    @contextmenu.prevent="openContextMenu({ kind: 'castOn', block: pattern.castOn! }, $event)"
  >
    <span class="size-3 shrink-0 rounded-full border border-black/20 shadow-xs" :style="{ background: castOnColour }" />
    <span class="font-semibold">{{ t("pattern.castOn") }} {{ castOnStitches }}</span>
    <span class="rounded border bg-background px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
      {{ pattern.mode === "ROUND" ? t("pattern.round") : t("pattern.flat") }}
    </span>
    <span class="ms-auto text-[11px] text-muted-foreground tabular-nums">
      {{ totalGraphRows }} {{ totalGraphRows === 1 ? t("pattern.rowSingle") : t("pattern.rows") }}
    </span>
  </button>

  <template v-for="(zones, gapIndex) in rowGaps" :key="`gap-${gapIndex}`">
    <div
      v-for="emptyRepeat in emptyRepeatsAt(gapIndex)"
      :key="`empty-${emptyRepeat.block.id}`"
      class="my-1 flex items-center gap-2 rounded-md border border-dashed border-foreground/40 bg-muted/30 px-2 py-1 text-xs"
      :style="{ gridColumn: `${emptyRepeat.depth + 1} / -1`, gridRow: 2 * gapIndex + 2 }"
    >
      <button
        type="button"
        class="cursor-pointer rounded border bg-background px-1.5 py-0.5 font-semibold tabular-nums hover:bg-accent"
        @click="openPanel('repeat', emptyRepeat.block.id!, anchorOf($event))"
      >×{{ emptyRepeat.block.fields?.TIMES }}</button>
      <span class="text-muted-foreground">{{ t("pattern.emptyRepeat") }}</span>
      <div
        v-draggable="[rowGapDrag]"
        class="flex flex-1 items-center gap-1.5"
        :data-place="JSON.stringify(repeatPlaceInto(emptyRepeat))"
        data-row-gap
      >
        <Button size="xs" variant="outline" class="h-6 gap-1 text-xs" @click="insertRow(gapIndex, repeatPlaceInto(emptyRepeat))">
          <Plus class="size-3" />
          {{ t("pattern.addRow") }}
        </Button>
      </div>
      <Button size="xs" variant="ghost" class="h-6 text-xs" @click="edit((ws) => unwrapRepeat(ws, emptyRepeat.block.id!))">
        {{ t("pattern.unwrap") }}
      </Button>
      <Button size="xs" variant="ghost" class="h-6 px-1.5 text-xs text-destructive" @click="edit((ws) => removeBlock(ws, emptyRepeat.block.id!))">
        <Trash2 class="size-3" />
      </Button>
    </div>

    <button
      v-for="zone in zones"
      v-show="!emptyRepeatsAt(gapIndex).length"
      :key="zone.key"
      v-draggable="[rowGapDrag]"
      type="button"
      class="group/gap relative w-full cursor-pointer transition-all"
      :class="isDropActive ? 'h-4 rounded-sm border border-dashed border-primary/40 bg-primary/5' : 'h-1.5'"
      :style="{ gridColumn: zone.gridColumn, gridRow: 2 * gapIndex + 2 }"
      :data-place="zone.key"
      data-row-gap
      :title="t('pattern.rowGapHint')"
      @click="insertRow(gapIndex, zone.place)"
    >
      <span
        class="pointer-events-none absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full transition-colors group-hover/gap:bg-foreground/55"
      />
      <span
        class="pointer-events-none absolute top-1/2 start-1 flex h-3.5 -translate-y-1/2 items-center gap-0.5 rounded-full bg-foreground px-1.5 text-[10px] leading-none text-background opacity-0 transition-opacity group-hover/gap:opacity-100"
      >{{ t("pattern.insertRowShort") }}</span>
    </button>
  </template>

  <div
    v-for="repeat in activeRepeats"
    :key="repeat.block.id"
    class="relative flex cursor-pointer items-center justify-center self-stretch rounded-s-md border-y-2 border-s-[3px] px-0.5 transition-colors"
    :class="[
      repeatDepthStyle(repeat.depth),
      repeat.block.id === store.ui.selectedBlockId ? 'ring-2 ring-fuchsia-500' : '',
      replaceTargetId === repeat.block.id ? 'border-destructive bg-destructive/10 ring-2 ring-destructive' : '',
    ]"
    :style="{ gridColumn: repeat.depth + 1, gridRow: `${2 * repeat.from + 3} / ${2 * repeat.to + 2}` }"
    :title="t('pattern.repeatHint')"
    data-ghost
    @click="openPanel('repeat', repeat.block.id!, anchorOf($event))"
    @contextmenu.prevent="openContextMenu({ kind: 'repeat', block: repeat.block }, $event)"
    @dragover="dragOverRowReplace(repeat.block.id ?? null, $event)"
    @pointerenter="hoverPass(repeat.block.id!, $event, true)"
    @pointermove="hoverPass(repeat.block.id!, $event, true)"
    @pointerleave="endHover"
  >
    <div v-draggable="[rowHandleDrag]" class="flex flex-col items-center gap-0.5">
      <span
        class="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-bold tabular-nums shadow-2xs"
        :class="repeatBadgeStyle(repeat.depth)"
        data-kind="row"
        :data-block-id="repeat.block.id"
      >×{{ repeat.block.fields?.TIMES }}</span>
      <span
        v-if="hoveredPassBadge?.id === repeat.block.id"
        class="text-[9px] leading-none font-semibold tabular-nums"
      >{{ hoveredPassBadge.pass }}/{{ hoveredPassBadge.total }}</span>
    </div>
  </div>

  <template v-for="(row, index) in pattern.rows" :key="row.first">
    <button
      type="button"
      class="flex min-h-7 cursor-pointer items-center justify-end rounded px-1 text-[11px] font-medium tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      :class="{
        'bg-amber-100 text-amber-950 ring-1 ring-amber-400 hover:bg-amber-100': selectedRows.has(row.first),
        'border-s-2 border-indigo-200': row.depth > 0 && !selectedRows.has(row.first),
      }"
      :style="{ gridColumn: pattern.depth + 1, gridRow: 2 * index + 3 }"
      :title="t('pattern.rowLabelHint')"
      @click="clickRowLabel(index, $event)"
      @contextmenu.prevent="openContextMenu({ kind: 'row', row, index }, $event)"
      @mouseenter="enterRow(row)"
      @mouseleave="endHover"
    >{{ rowRangeLabel(row, index) }}</button>

    <div
      class="group/row flex min-h-7 min-w-0 items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-muted/40"
      :class="{
        'bg-amber-50/70': selectedRows.has(row.first),
        'bg-indigo-50/30': row.depth > 0 && !selectedRows.has(row.first),
        'ring-2 ring-fuchsia-500': row.rowId && row.rowId === store.ui.selectedBlockId,
        'bg-destructive/10 ring-2 ring-destructive': row.rowId && replaceTargetId === row.rowId,
      }"
      :style="{ gridColumn: pattern.depth + 2, gridRow: 2 * index + 3 }"
      data-ghost
      @contextmenu.prevent="openContextMenu({ kind: 'row', row, index }, $event)"
      @dragover="dragOverRowReplace(row.rowId, $event)"
    >
      <div v-draggable="[rowHandleDrag]" class="flex shrink-0">
        <button
          type="button"
          class="flex size-5 cursor-grab items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground active:cursor-grabbing"
          :title="row.rowId ? t('pattern.rowDragHint') : t('pattern.rowActionsHint')"
          :data-kind="row.rowId ? 'row' : undefined"
          :data-block-id="row.rowId ?? undefined"
          @click="openPanel('row', row.first, anchorOf($event))"
          @contextmenu.prevent.stop="openContextMenu({ kind: 'row', row, index }, $event)"
        >
          <GripVertical class="size-3" />
        </button>
      </div>

      <div
        ref="chipTracks"
        v-draggable="[chipDrag]"
        class="flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-x-0 gap-y-1"
        :data-parent-id="row.rowId ?? ''"
        @click.self="clearSelection"
      >
        <PatternChips
          :drag="chipDrag"
          :chips="row.chips"
          :plain-labels="plainLabels"
          :chip-scale="chipScale"
          :parent-id="row.rowId"
          :last-id="row.chips[row.chips.length - 1]?.block.id ?? null"
          :picked-ids="selectedChips"
          :replace-target-id="replaceTargetId"
          :split-ratio="splitRatio"
          @open="(block, event) => clickChip(row, block, event, 'chip')"
          @enter="(block) => enterBlock(block.id!)"
          @leave="endHover"
          @hover-repeat="(block, event) => hoverPass(block.id!, event, false)"
          @open-repeat="(block, event) => clickChip(row, block, event, 'repeat')"
          @context-chip="(block, event) => openContextMenu({ kind: 'chip', block }, event)"
          @context-repeat="(block, event) => openContextMenu({ kind: 'repeat', block }, event)"
          @insert="(place, anchorEl, left) => openInsert(row.first, place, anchorEl, left)"
        />
      </div>
    </div>

    <div
      class="flex items-center justify-end gap-1 ps-1 text-end text-[11px] tabular-nums whitespace-nowrap"
      :style="{ gridColumn: pattern.depth + 3, gridRow: 2 * index + 3 }"
      :title="countOf(row).detail"
      @contextmenu.prevent="openContextMenu({ kind: 'row', row, index }, $event)"
    >
      <span
        v-if="countOf(row).wrong"
        class="rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700"
      >{{ countOf(row).text }}</span>
      <span v-else class="flex items-center gap-0.5 text-muted-foreground">
        <span>{{ countOf(row).text }}</span>
        <Check v-if="row.counts.length > 0" class="size-3 text-emerald-600" />
      </span>
    </div>
  </template>

  <button
    type="button"
    class="col-span-full mt-1.5 flex cursor-pointer items-center justify-center gap-1 rounded-md border border-dashed py-1 text-xs text-muted-foreground transition-colors hover:border-foreground/50 hover:bg-muted/40 hover:text-foreground"
    :style="{ gridRow: 2 * pattern.rows.length + 4 }"
    @click="appendRowAtEnd"
  >
    <Plus class="size-3.5" />
    {{ t("pattern.addRow") }}
  </button>
</div>
</template>
