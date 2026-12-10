<script setup lang="ts">
import { computed } from "vue";
import { FilePlus2, Merge, Plus, Repeat, RotateCcw, Wrench, X } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePatternEditorContext } from "@/composables/usePatternEditorContext";
import { useI18n } from "@/i18n";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

const store = useGlobalEditorStore();
const { t } = useI18n();
const { view, edits, selection, drag } = usePatternEditorContext();
const { plainLabels, pattern, hasMismatch } = view;
const { appendRowAtEnd } = edits;
const { draggingKind, ctrlHeld } = drag;
const {
  selectionCount,
  selectionUnit,
  canMergeSelected,
  mergeSelection,
  wrapSelection,
  clearSelection,
  startBlankPattern,
} = selection;

const selectionLabel = computed(() => {
  const count = selectionCount.value;
  const unit =
    selectionUnit.value === "row"
      ? count === 1
        ? t("pattern.rowSingle")
        : t("pattern.rows")
      : count === 1
        ? t("preview.stitch")
        : t("preview.stitchPlural");
  return `${count} ${unit}`;
});

const dragHint = computed(() => {
  if (!draggingKind.value) return "";
  if (draggingKind.value === "row") {
    return ctrlHeld.value ? t("pattern.dropReplace") : t("pattern.ctrlReplace");
  }
  return ctrlHeld.value ? t("pattern.dropSplit") : t("pattern.ctrlSplit");
});
</script>

<template>
<header class="flex flex-wrap items-center gap-1.5 border-b pb-1.5">
  <div class="inline-flex rounded-md bg-muted p-0.5">
    <button
      type="button"
      class="h-6 cursor-pointer rounded-sm px-2.5 text-xs transition-colors"
      :class="plainLabels ? 'bg-background font-medium text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'"
      @click="plainLabels = true"
    >
      {{ t("pattern.plain") }}
    </button>
    <button
      type="button"
      class="h-6 cursor-pointer rounded-sm px-2.5 text-xs transition-colors"
      :class="!plainLabels ? 'bg-background font-medium text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'"
      @click="plainLabels = false"
    >
      {{ t("pattern.shorthand") }}
    </button>
  </div>

  <template v-if="draggingKind">
    <span
      class="rounded-md border px-2 py-0.5 text-xs font-medium"
      :class="ctrlHeld ? 'border-fuchsia-400 bg-fuchsia-50 text-fuchsia-900' : 'border-border bg-muted/60 text-muted-foreground'"
    >
      {{ dragHint }}
    </span>
  </template>

  <template v-else-if="selectionCount > 0">
    <div class="flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs text-amber-950">
      <span class="font-medium tabular-nums">{{ selectionLabel }}</span>
      <Button v-if="canMergeSelected" size="xs" variant="secondary" class="h-6 gap-1 px-2 text-xs" @click="mergeSelection">
        <Merge class="size-3" />
        {{ t("pattern.merge") }}
      </Button>
      <Button size="xs" variant="default" class="h-6 gap-1 px-2 text-xs" @click="wrapSelection">
        <Repeat class="size-3" />
        ×2
      </Button>
      <Button size="xs" variant="ghost" class="h-6 px-1 text-xs" title="Esc" @click="clearSelection">
        <X class="size-3" />
      </Button>
    </div>
  </template>

  <div class="ms-auto flex items-center gap-1.5">
    <Button
      v-if="hasMismatch"
      size="xs"
      variant="outline"
      class="h-7 gap-1 border-amber-400 bg-amber-50 px-2 text-xs text-amber-950 hover:bg-amber-100"
      @click="store.fixCurrentPattern()"
    >
      <Wrench class="size-3.5" />
      {{ t("preview.fixPattern") }}
    </Button>
    <Button
      v-if="hasMismatch && store.canRevertToValid"
      size="xs"
      variant="outline"
      class="h-7 gap-1 px-2 text-xs"
      @click="store.revertToLastValid()"
    >
      <RotateCcw class="size-3.5" />
      {{ t("preview.revert") }}
    </Button>
    <Button v-if="pattern.castOn" size="xs" variant="outline" class="h-7 gap-1 px-2 text-xs" @click="appendRowAtEnd">
      <Plus class="size-3.5" />
      {{ t("pattern.row") }}
    </Button>
    <Button size="xs" variant="ghost" class="h-7 gap-1 px-2 text-xs text-muted-foreground" @click="startBlankPattern">
      <FilePlus2 class="size-3.5" />
      {{ t("pattern.blank") }}
    </Button>
  </div>
</header>
</template>
