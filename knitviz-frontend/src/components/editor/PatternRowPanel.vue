<script setup lang="ts">
import { computed } from "vue";
import { ArrowDown, ArrowUp, Copy, CornerDownRight, CornerUpLeft, Repeat, Trash2 } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePatternEditorContext } from "@/composables/usePatternEditorContext";
import { useI18n } from "@/i18n";
import { duplicateBlock, moveBlock, rowMoveTargets, wrapInRepeat } from "@/knitting/pattern";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

const store = useGlobalEditorStore();
const { t } = useI18n();
const { popover, edits } = usePatternEditorContext();
const { panelRow, editAndClose, deleteRow } = popover;
const { rowBlockIds } = edits;

const panelRowMoves = computed(() =>
  panelRow.value?.rowId ? rowMoveTargets(store.state.workspace, panelRow.value.rowId) : null,
);
</script>

<template>
  <template v-if="panelRow">
    <div class="font-semibold">{{ t("pattern.row") }}</div>
    <div v-if="panelRowMoves" class="grid grid-cols-2 gap-1.5">
      <Button
        v-if="panelRowMoves.up"
        size="sm"
        variant="outline"
        class="h-7 justify-start gap-1.5 text-xs"
        @click="editAndClose((ws) => moveBlock(ws, panelRow!.rowId!, panelRowMoves!.up!))"
      >
        <ArrowUp class="size-3.5" />
        {{ t("pattern.up") }}
      </Button>
      <Button
        v-if="panelRowMoves.down"
        size="sm"
        variant="outline"
        class="h-7 justify-start gap-1.5 text-xs"
        @click="editAndClose((ws) => moveBlock(ws, panelRow!.rowId!, panelRowMoves!.down!))"
      >
        <ArrowDown class="size-3.5" />
        {{ t("pattern.down") }}
      </Button>
      <Button
        v-if="panelRowMoves.intoAbove"
        size="sm"
        variant="outline"
        class="col-span-2 h-7 justify-start gap-1.5 text-xs"
        @click="editAndClose((ws) => moveBlock(ws, panelRow!.rowId!, panelRowMoves!.intoAbove!))"
      >
        <CornerDownRight class="size-3.5" />
        {{ t("pattern.intoRepeatAbove") }}
      </Button>
      <Button
        v-if="panelRowMoves.intoBelow"
        size="sm"
        variant="outline"
        class="col-span-2 h-7 justify-start gap-1.5 text-xs"
        @click="editAndClose((ws) => moveBlock(ws, panelRow!.rowId!, panelRowMoves!.intoBelow!))"
      >
        <CornerDownRight class="size-3.5" />
        {{ t("pattern.intoRepeatBelow") }}
      </Button>
      <Button
        v-if="panelRowMoves.outBefore"
        size="sm"
        variant="outline"
        class="h-7 justify-start gap-1.5 text-xs"
        @click="editAndClose((ws) => moveBlock(ws, panelRow!.rowId!, panelRowMoves!.outBefore!))"
      >
        <CornerUpLeft class="size-3.5" />
        {{ t("pattern.outAbove") }}
      </Button>
      <Button
        v-if="panelRowMoves.outAfter"
        size="sm"
        variant="outline"
        class="h-7 justify-start gap-1.5 text-xs"
        @click="editAndClose((ws) => moveBlock(ws, panelRow!.rowId!, panelRowMoves!.outAfter!))"
      >
        <CornerUpLeft class="size-3.5" />
        {{ t("pattern.outBelow") }}
      </Button>
    </div>
    <div class="flex flex-wrap gap-1.5 border-t pt-2">
      <Button
        v-if="panelRow.rowId"
        size="sm"
        variant="outline"
        class="h-7 gap-1 text-xs"
        @click="editAndClose((ws) => duplicateBlock(ws, panelRow!.rowId!))"
      >
        <Copy class="size-3" />
        {{ t("pattern.duplicate") }}
      </Button>
      <Button
        size="sm"
        variant="outline"
        class="h-7 gap-1 text-xs"
        @click="editAndClose((ws) => wrapInRepeat(ws, rowBlockIds(panelRow!)))"
      >
        <Repeat class="size-3" />
        ×2
      </Button>
      <Button size="sm" variant="destructive" class="ms-auto h-7 gap-1 text-xs" @click="deleteRow(panelRow)">
        <Trash2 class="size-3" />
        {{ t("pattern.delete") }}
      </Button>
    </div>
  </template>
</template>
