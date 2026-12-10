<script setup lang="ts">
import { useTemplateRef, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { Plus, X } from "@lucide/vue";
import PatternContextMenu from "@/components/editor/PatternContextMenu.vue";
import PatternPopover from "@/components/editor/PatternPopover.vue";
import PatternRows from "@/components/editor/PatternRows.vue";
import PatternToolbar from "@/components/editor/PatternToolbar.vue";
import { Button } from "@/components/ui/button";
import { providePatternEditorContext } from "@/composables/usePatternEditorContext";
import { useI18n } from "@/i18n";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

const emit = defineEmits<{ "show-block": [id: string] }>();

const store = useGlobalEditorStore();
const { t } = useI18n();
const editorRoot = useTemplateRef<HTMLElement>("editorRoot");
const { view, edits, popover, menu, selection } = providePatternEditorContext();
const { pattern } = view;
const { addMissingCastOn } = edits;
const { panel } = popover;
const { closeContextMenu } = menu;
const { hint, clearSelection } = selection;

useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (event.key === "Escape") {
    panel.open = false;
    closeContextMenu();
    clearSelection();
  }
});

const getBlockRect = (blockId: string): DOMRect | null => {
  const host = editorRoot.value?.getBoundingClientRect();
  const el = editorRoot.value?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`);
  if (!host || !el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const left = Math.max(rect.left, host.left);
  const top = Math.max(rect.top, host.top);
  const right = Math.min(rect.right, host.right);
  const bottom = Math.min(rect.bottom, host.bottom);
  return right > left && bottom > top ? new DOMRect(left, top, right - left, bottom - top) : null;
};

const revealSelection = () => {
  const blockId = store.ui.selectedBlockId;
  if (!blockId || !editorRoot.value || editorRoot.value.offsetParent === null) return;
  const el = editorRoot.value.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`);
  el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
};

watch(
  () => [store.ui.selectedBlockId, store.ui.selectionSource] as const,
  ([blockId, source]) => {
    if (!blockId || source === "pattern") return;
    revealSelection();
  },
);

defineExpose({ getBlockRect, revealSelection });
</script>

<template>
  <div
    ref="editorRoot"
    class="flex h-full min-h-0 flex-col gap-1.5 overflow-auto rounded-md border bg-background p-2 text-xs"
    @click.self="clearSelection"
  >
    <PatternToolbar />

    <div v-if="hint" class="flex items-center justify-between rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs text-amber-900">
      <span>{{ hint }}</span>
      <button type="button" class="cursor-pointer rounded p-0.5 hover:bg-amber-200/60" @click="hint = ''">
        <X class="size-3" />
      </button>
    </div>

    <div
      v-if="pattern.loose.count > 0"
      class="flex items-center justify-between gap-2 rounded-md border border-dashed bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground"
    >
      <span>
        {{ pattern.loose.count }} {{ t("pattern.detached") }}
        {{ pattern.loose.count === 1 ? t("pattern.block") : t("pattern.blocks") }}
      </span>
      <Button size="xs" variant="outline" class="h-6 text-xs" @click="emit('show-block', pattern.loose.firstId!)">
        {{ t("tabs.blocks") }}
      </Button>
    </div>

    <div
      v-if="!pattern.castOn"
      class="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed bg-muted/20 p-8 text-center"
    >
      <p class="text-sm font-medium">{{ t("pattern.noCastOn") }}</p>
      <Button size="sm" class="gap-1.5" @click="addMissingCastOn">
        <Plus class="size-4" />
        {{ t("pattern.castOn20") }}
      </Button>
    </div>

    <PatternRows v-else />

    <PatternContextMenu />

    <PatternPopover @show-block="emit('show-block', $event)" />
  </div>
</template>
