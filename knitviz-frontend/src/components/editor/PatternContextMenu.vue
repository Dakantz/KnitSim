<script setup lang="ts">
import { computed } from "vue";
import { ArrowDown, ArrowUp, Copy, Merge, Minus, Plus, Repeat, Scissors, Trash2, Ungroup, Wrench } from "@lucide/vue";
import { useI18n } from "@/i18n";
import {
  MAX_REPEAT_TIMES,
  MAX_RUN_STITCHES,
  STITCH_TYPES,
  duplicateBlock,
  findBlock,
  mergeRuns,
  mergeableNeighbors,
  moveBlock,
  removeBlock,
  rowMoveTargets,
  splitRun,
  unwrapRepeat,
  wrapInRepeat,
} from "@/knitting/pattern";
import { usePatternEditorContext } from "@/composables/usePatternEditorContext";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";
import type { WorkspaceJson } from "@/blocks/workspaceJson";

const store = useGlobalEditorStore();
const { t } = useI18n();
const { menu, popover, edits, view } = usePatternEditorContext();
const { contextMenu, closeContextMenu } = menu;
const { pointAnchor, openChip, openPanel, openInsert, deleteRow } = popover;
const { edit, setField, stepField, insertRow, appendRowAtEnd, rowBlockIds } = edits;
const { pattern } = view;

const runAndClose = (change: (workspace: WorkspaceJson) => WorkspaceJson | null) => {
  edit(change);
  closeContextMenu();
};

const contextBlock = computed(() => {
  const target = contextMenu.target;
  if (!target || target.kind === "row") return undefined;
  return target.block.id ? findBlock(store.state.workspace, target.block.id) ?? target.block : target.block;
});

const contextRow = computed(() => (contextMenu.target?.kind === "row" ? contextMenu.target.row : null));

const contextRowMoves = computed(() =>
  contextRow.value?.rowId ? rowMoveTargets(store.state.workspace, contextRow.value.rowId) : null,
);

const contextMergeNeighbors = computed(() =>
  contextMenu.target?.kind === "chip" && contextMenu.target.block.id
    ? mergeableNeighbors(store.state.workspace, contextMenu.target.block.id)
    : { prev: null, next: null },
);
</script>

<template>
<div
  v-if="contextMenu.open && contextMenu.target"
  data-context-menu
  role="menu"
  :aria-label="t('pattern.menuLabel')"
  class="fixed z-50 min-w-44 max-h-[80vh] overflow-y-auto overscroll-contain rounded-md border bg-popover p-1 text-xs text-popover-foreground shadow-lg"
  :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
>
  <template v-if="contextMenu.target.kind === 'chip'">
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="openChip(contextMenu.target.block, pointAnchor(contextMenu.x, contextMenu.y)); closeContextMenu()"
    >
      <Wrench class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.editStitch") }}</span>
    </button>
    <div v-if="STITCH_TYPES[contextMenu.target.block.type]" class="flex items-center gap-1 px-2 py-1">
      <span class="text-muted-foreground">{{ t("pattern.count") }}</span>
      <button
        type="button"
        class="ms-auto flex size-5 items-center justify-center rounded border hover:bg-accent"
        @click="stepField(contextMenu.target.block.id!, 'STITCHES', Number(contextBlock?.fields?.STITCHES ?? 1), -1, MAX_RUN_STITCHES)"
      ><Minus class="size-3" /></button>
      <span class="w-6 text-center font-medium tabular-nums">{{ contextBlock?.fields?.STITCHES }}</span>
      <button
        type="button"
        class="flex size-5 items-center justify-center rounded border hover:bg-accent"
        @click="stepField(contextMenu.target.block.id!, 'STITCHES', Number(contextBlock?.fields?.STITCHES ?? 1), 1, MAX_RUN_STITCHES)"
      ><Plus class="size-3" /></button>
    </div>
    <button
      v-if="Number(contextMenu.target.block.fields?.STITCHES ?? 0) > 1"
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => splitRun(ws, contextBlock!.id!, Math.floor(Number(contextBlock?.fields?.STITCHES ?? 2) / 2)))"
    >
      <Scissors class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.split") }} (½)</span>
    </button>
    <button
      v-if="contextMergeNeighbors.prev"
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => mergeRuns(ws, [contextMergeNeighbors.prev!, contextBlock!.id!]))"
    >
      <Merge class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.combine") }} {{ t("pattern.left") }}</span>
    </button>
    <button
      v-if="contextMergeNeighbors.next"
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => mergeRuns(ws, [contextBlock!.id!, contextMergeNeighbors.next!]))"
    >
      <Merge class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.combine") }} {{ t("pattern.right") }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => duplicateBlock(ws, contextBlock!.id!))"
    >
      <Copy class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.duplicate") }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => wrapInRepeat(ws, [contextBlock!.id!]))"
    >
      <Repeat class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.repeat") }} ×2</span>
    </button>
    <div class="my-1 border-t" role="separator" />
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-destructive hover:bg-destructive/10"
      @click="runAndClose((ws) => removeBlock(ws, contextBlock!.id!))"
    >
      <Trash2 class="size-3.5" />
      <span>{{ t("pattern.delete") }}</span>
    </button>
  </template>

  <template v-else-if="contextMenu.target.kind === 'repeat'">
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="openPanel('repeat', contextMenu.target.block.id!, pointAnchor(contextMenu.x, contextMenu.y)); closeContextMenu()"
    >
      <Wrench class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.editRepeat") }}</span>
    </button>
    <div class="flex items-center gap-1 px-2 py-1">
      <span class="text-muted-foreground">{{ t("pattern.times") }}</span>
      <button
        type="button"
        class="ms-auto flex size-5 items-center justify-center rounded border hover:bg-accent"
        @click="stepField(contextMenu.target.block.id!, 'TIMES', Number(contextBlock?.fields?.TIMES ?? 1), -1, MAX_REPEAT_TIMES)"
      ><Minus class="size-3" /></button>
      <span class="w-6 text-center font-medium tabular-nums">×{{ contextBlock?.fields?.TIMES }}</span>
      <button
        type="button"
        class="flex size-5 items-center justify-center rounded border hover:bg-accent"
        @click="stepField(contextMenu.target.block.id!, 'TIMES', Number(contextBlock?.fields?.TIMES ?? 1), 1, MAX_REPEAT_TIMES)"
      ><Plus class="size-3" /></button>
    </div>
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => duplicateBlock(ws, contextBlock!.id!))"
    >
      <Copy class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.duplicate") }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => unwrapRepeat(ws, contextBlock!.id!))"
    >
      <Ungroup class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.unwrap") }}</span>
    </button>
    <div class="my-1 border-t" role="separator" />
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-destructive hover:bg-destructive/10"
      @click="runAndClose((ws) => removeBlock(ws, contextBlock!.id!))"
    >
      <Trash2 class="size-3.5" />
      <span>{{ t("pattern.deleteAll") }}</span>
    </button>
  </template>

  <template v-else-if="contextMenu.target.kind === 'row'">
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="openPanel('row', contextMenu.target.row.first, pointAnchor(contextMenu.x, contextMenu.y)); closeContextMenu()"
    >
      <Wrench class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.rowActions") }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="openInsert(contextMenu.target.row.first, contextMenu.target.row.rowId ? { into: contextMenu.target.row.rowId } : { after: contextMenu.target.row.last }, pointAnchor(contextMenu.x, contextMenu.y), contextMenu.target.row.chips[contextMenu.target.row.chips.length - 1]?.block); closeContextMenu()"
    >
      <Plus class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.addStitch") }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="insertRow(contextMenu.target.index, { before: contextMenu.target.row.first }); closeContextMenu()"
    >
      <ArrowUp class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.insertRowAbove") }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="insertRow(contextMenu.target.index + 1, { after: contextMenu.target.row.last }); closeContextMenu()"
    >
      <ArrowDown class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.insertRowBelow") }}</span>
    </button>
    <button
      v-if="contextRowMoves?.up && contextRow?.rowId"
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => moveBlock(ws, contextRow!.rowId!, contextRowMoves!.up!))"
    >
      <ArrowUp class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.moveUp") }}</span>
    </button>
    <button
      v-if="contextRowMoves?.down && contextRow?.rowId"
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => moveBlock(ws, contextRow!.rowId!, contextRowMoves!.down!))"
    >
      <ArrowDown class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.moveDown") }}</span>
    </button>
    <button
      v-if="contextRow?.rowId"
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => duplicateBlock(ws, contextRow!.rowId!))"
    >
      <Copy class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.duplicate") }}</span>
    </button>
    <button
      v-if="contextRow"
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="runAndClose((ws) => wrapInRepeat(ws, rowBlockIds(contextRow!)))"
    >
      <Repeat class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.repeat") }} ×2</span>
    </button>
    <div class="my-1 border-t" role="separator" />
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-destructive hover:bg-destructive/10"
      @click="deleteRow(contextMenu.target.row); closeContextMenu()"
    >
      <Trash2 class="size-3.5" />
      <span>{{ t("pattern.delete") }}</span>
    </button>
  </template>

  <template v-else-if="contextMenu.target.kind === 'castOn'">
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="openPanel('castOn', contextMenu.target.block.id!, pointAnchor(contextMenu.x, contextMenu.y)); closeContextMenu()"
    >
      <Wrench class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.editCastOn") }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="setField(contextMenu.target.block.id!, 'MODE', pattern.mode === 'ROUND' ? 'FLAT' : 'ROUND'); closeContextMenu()"
    >
      <Repeat class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.switchToMode", { mode: pattern.mode === "ROUND" ? t("pattern.flat") : t("pattern.round") }) }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent"
      @click="appendRowAtEnd(); closeContextMenu()"
    >
      <Plus class="size-3.5 text-muted-foreground" />
      <span>{{ t("pattern.addRow") }}</span>
    </button>
  </template>
</div>
</template>
