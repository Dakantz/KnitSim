<script setup lang="ts">
import { computed } from "vue";
import { Plus, Repeat } from "@lucide/vue";
import { vDraggable, type UseDraggableOptions } from "vue-draggable-plus";
import type { BlockJson } from "@/blocks/workspaceJson";
import { useI18n } from "@/i18n";
import { chipStitchWidth, STITCH_TYPES, type PatternChip, type Place } from "@/knitting/pattern";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

const props = defineProps<{
  chips: PatternChip[];
  plainLabels: boolean;
  chipScale: number;
  parentId: string | null;
  lastId: string | null;
  pickedIds: Set<string>;
  replaceTargetId: string | null;
  splitRatio?: number;
  drag: UseDraggableOptions<unknown>;
  nested?: boolean;
}>();

const LABEL_CHAR_PX = 6.8;
const LABEL_PADDING_PX = 14;
const MIN_CHIP_PX = 38;
const CHIP_GAP_PX = 4;

const emit = defineEmits<{
  open: [block: BlockJson, event: MouseEvent];
  enter: [block: BlockJson];
  leave: [];
  "hover-repeat": [block: BlockJson, event: PointerEvent];
  "open-repeat": [block: BlockJson, event: MouseEvent];
  "context-chip": [block: BlockJson, event: MouseEvent];
  "context-repeat": [block: BlockJson, event: MouseEvent];
  insert: [place: Place, anchorEl: HTMLElement, left?: BlockJson];
}>();

const store = useGlobalEditorStore();
const { t } = useI18n();
const hoveredBlockId = computed(() =>
  store.ui.hoveredNodeId === null ? null : store.index.blockOf(store.ui.hoveredNodeId),
);

const hoverGroup = (block: BlockJson, event: PointerEvent) => {
  if ((event.target as Element).closest("[data-kind]") === event.currentTarget) emit("hover-repeat", block, event);
};

const slotPx = (chip: PatternChip) => chipStitchWidth(chip) * props.chipScale;

const chipWidthPx = (chip: PatternChip) => Math.max(MIN_CHIP_PX, slotPx(chip) - CHIP_GAP_PX);

const spacing = { marginRight: `${CHIP_GAP_PX}px` };

const groupStyle = (chip: PatternChip) => ({ ...spacing, minWidth: `${Math.max(MIN_CHIP_PX, slotPx(chip) - CHIP_GAP_PX)}px` });

const chipLabel = (block: BlockJson, plain: boolean) => {
  const meta = STITCH_TYPES[block.type];
  if (!meta) return t("pattern.customCode");
  const count = Number(block.fields?.STITCHES ?? 0);
  if (plain) return `${meta.plain} ${count}`;
  return ["k", "p"].includes(meta.short) || count > 1 ? `${meta.short}${count}` : meta.short;
};

const fittedLabel = (chip: PatternChip) => {
  const plain = chipLabel(chip.block, props.plainLabels);
  if (!props.plainLabels) return plain;
  const symbolExtra = STITCH_TYPES[chip.block.type]?.symbol ? 12 : 0;
  const needed = plain.length * LABEL_CHAR_PX + LABEL_PADDING_PX + symbolExtra;
  return needed <= chipWidthPx(chip) ? plain : chipLabel(chip.block, false);
};

const chipTitle = (block: BlockJson) => {
  const meta = STITCH_TYPES[block.type];
  if (!meta) return t("pattern.customBlockHint");
  const count = Number(block.fields?.STITCHES ?? 0);
  const symbol = meta.symbol ? ` (${meta.symbol})` : "";
  return t("pattern.chipHint", { label: `${meta.plain} ${count}${symbol}` });
};

const textColour = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) || 0);
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? "#111827" : "#ffffff";
};

const runStyle = (chip: PatternChip) => {
  const base = { ...spacing, minWidth: `${chipWidthPx(chip)}px` };
  const meta = STITCH_TYPES[chip.block.type];
  if (!meta) return base;
  const colour = String(chip.block.fields?.COLOR ?? "#cbd5e1");
  return { ...base, background: colour, color: textColour(colour) };
};

const endPlace = computed<Place | null>(() => {
  if (props.parentId) return { into: props.parentId };
  if (props.lastId) return { after: props.lastId };
  return null;
});

const lastChipBlock = computed(() => props.chips[props.chips.length - 1]?.block);

const requestInsert = (place: Place, event: MouseEvent, left?: BlockJson) => {
  emit("insert", place, event.currentTarget as HTMLElement, left);
};
</script>

<template>
  <template v-for="(chip, index) in chips" :key="chip.block.id">
    <div
      v-if="chip.chips"
      class="group-box relative inline-flex max-w-full shrink-0 items-center gap-1 rounded-md border border-indigo-400/80 bg-indigo-50/75 px-1 py-0.5 transition-colors hover:border-indigo-600"
      :class="{
        'ring-2 ring-amber-500 ring-offset-1': pickedIds.has(chip.block.id!),
        'ring-2 ring-foreground': chip.block.id === store.ui.selectedBlockId,
        'ring-2 ring-destructive ring-offset-1 bg-destructive/10': chip.block.id === replaceTargetId,
      }"
      :data-block-id="chip.block.id"
      data-kind="group"
      :style="groupStyle(chip)"
      :title="t('pattern.groupRepeatHint')"
      @click.self="emit('open-repeat', chip.block, $event)"
      @contextmenu.prevent.stop="emit('context-repeat', chip.block, $event)"
      @pointermove="hoverGroup(chip.block, $event)"
      @pointerleave="emit('leave')"
    >
      <button
        type="button"
        class="gutter-insert group/ins absolute inset-y-0 -left-1.5 z-20 flex w-2 cursor-pointer items-center justify-center"
        :title="t('pattern.insertBeforeRepeatHint')"
        @click.stop="requestInsert({ before: chip.block.id! }, $event, chips[index - 1]?.block)"
      >
        <span class="flex size-3 items-center justify-center rounded-full bg-foreground text-background opacity-0 shadow-xs transition-opacity group-hover/ins:opacity-100">
          <Plus class="size-2" />
        </span>
      </button>
      <button
        type="button"
        class="flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded bg-indigo-600 px-1.5 text-[10px] font-semibold text-white tabular-nums shadow-2xs transition-colors hover:bg-indigo-700"
        :title="t('pattern.editRepeatHint')"
        @click.stop="emit('open-repeat', chip.block, $event)"
        @contextmenu.prevent.stop="emit('context-repeat', chip.block, $event)"
      >
        <Repeat class="size-2.5" />
        <span>×{{ chip.times }}</span>
      </button>
      <div
        v-draggable="[drag]"
        class="flex min-h-6 min-w-6 flex-wrap items-center gap-x-0 gap-y-1"
        :data-parent-id="chip.block.id"
      >
        <PatternChips
          :drag="drag"
          :chips="chip.chips"
          :plain-labels="plainLabels"
          :chip-scale="chipScale"
          :parent-id="chip.block.id!"
          :last-id="chip.chips[chip.chips.length - 1]?.block.id ?? null"
          :picked-ids="pickedIds"
          :replace-target-id="replaceTargetId"
          :split-ratio="splitRatio"
          nested
          @open="(block, event) => emit('open', block, event)"
          @enter="(block) => emit('enter', block)"
          @leave="emit('leave')"
          @hover-repeat="(block, event) => emit('hover-repeat', block, event)"
          @open-repeat="(block, event) => emit('open-repeat', block, event)"
          @context-chip="(block, event) => emit('context-chip', block, event)"
          @context-repeat="(block, event) => emit('context-repeat', block, event)"
          @insert="(place, anchorEl, left) => emit('insert', place, anchorEl, left)"
        />
      </div>
    </div>

    <div
      v-else
      class="chip relative flex h-6 shrink-0 cursor-pointer items-center justify-center rounded px-1.5 text-[11px] font-medium select-none transition-[transform,filter]"
      :class="{
        custom: !STITCH_TYPES[chip.block.type],
        linked: chip.block.id === hoveredBlockId,
        selected: chip.block.id === store.ui.selectedBlockId,
        picked: pickedIds.has(chip.block.id!),
        replacing: chip.block.id === replaceTargetId,
      }"
      :data-block-id="chip.block.id"
      data-kind="run"
      :style="runStyle(chip)"
      :title="chipTitle(chip.block)"
      @click="emit('open', chip.block, $event)"
      @contextmenu.prevent.stop="emit('context-chip', chip.block, $event)"
      @mouseenter="emit('enter', chip.block)"
      @mouseleave="emit('leave')"
    >
      <button
        type="button"
        class="gutter-insert group/ins absolute inset-y-0 -left-1.5 z-20 flex w-2 cursor-pointer items-center justify-center"
        :title="t('pattern.insertStitchHint')"
        @click.stop="requestInsert({ before: chip.block.id! }, $event, chips[index - 1]?.block)"
      >
        <span class="flex size-3 items-center justify-center rounded-full bg-foreground text-background opacity-0 shadow-xs transition-opacity group-hover/ins:opacity-100">
          <Plus class="size-2" />
        </span>
      </button>
      <span
        v-if="chip.block.id === replaceTargetId"
        class="pointer-events-none absolute inset-y-0 z-30 w-0.5 -translate-x-1/2 bg-fuchsia-500 shadow-[0_0_6px_#d946ef]"
        :style="{ left: `${Math.round((splitRatio ?? 0.5) * 100)}%` }"
      />
      <span class="flex min-w-0 items-center gap-0.5 truncate">
        <span v-if="STITCH_TYPES[chip.block.type]?.symbol" class="shrink-0 opacity-85">{{ STITCH_TYPES[chip.block.type].symbol }}</span>
        <span class="truncate">{{ fittedLabel(chip) }}</span>
      </span>
    </div>
  </template>

  <button
    v-if="endPlace"
    type="button"
    class="flex shrink-0 cursor-pointer items-center gap-1 rounded border border-dashed border-border text-[11px] text-muted-foreground transition-colors hover:border-foreground/50 hover:bg-accent hover:text-foreground"
    :class="[
      chips.length === 0 ? 'h-6 px-2' : nested ? 'size-5 justify-center opacity-60 hover:opacity-100' : 'size-6 justify-center opacity-70 hover:opacity-100',
    ]"
    :title="nested ? t('pattern.addStitchInRepeat') : t('pattern.addStitch')"
    @click.stop="requestInsert(endPlace, $event, lastChipBlock)"
  >
    <Plus class="size-3" />
    <span v-if="chips.length === 0">{{ t("pattern.addStitch") }}</span>
  </button>
</template>

<style scoped>
.chip {
  box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.16);
}

.chip:hover {
  z-index: 10;
  filter: brightness(0.95);
  box-shadow: inset 0 0 0 1.5px rgb(0 0 0 / 0.45);
}

.chip.custom {
  background: #e2e8f0;
  color: #1e293b;
  font-style: italic;
}

.chip.selected {
  z-index: 10;
  box-shadow: 0 0 0 2.5px #d946ef;
}

.chip.picked {
  z-index: 10;
  box-shadow: 0 0 0 2.5px #f59e0b;
}

.chip.linked {
  z-index: 15;
  transform: scale(1.02);
  box-shadow: 0 0 0 2.5px #0ea5e9;
}

.chip.replacing {
  z-index: 20;
  opacity: 0.85;
  box-shadow: 0 0 0 2.5px #dc2626;
}
</style>
