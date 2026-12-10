<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as Blockly from "blockly";
import { AlignLeft, ChevronsDownUp, ChevronsUpDown, Crosshair, Maximize2, ZoomIn, ZoomOut } from "@lucide/vue";
import { registerBlocks } from "@/blocks";
import { knitToolbox } from "@/blocks/toolbox";
import { loadWorkspaceJson, type WorkspaceJson } from "@/blocks/workspaceJson";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

const emit = defineEmits<{ "viewport-change": [] }>();
const store = useGlobalEditorStore();
const { t } = useI18n();
const blocklyDiv = ref<HTMLDivElement | null>(null);
const allCollapsed = ref(false);
let workspace: Blockly.WorkspaceSvg | null = null;
let lastSaved: WorkspaceJson | null = null;
let loadGroup = "";
let warnedBlockId: string | null = null;
const resizeObserver = new ResizeObserver(() => {
  if (!workspace || !blocklyDiv.value) return;
  const visible = blocklyDiv.value.clientWidth > 0 && blocklyDiv.value.clientHeight > 0;
  if (!visible) return;
  Blockly.svgResize(workspace);
  if (store.ui.selectedBlockId) {
    scrollToBlock(store.ui.selectedBlockId);
  }
  emit("viewport-change");
});

const selectedLabel = computed(() => {
  const id = store.ui.selectedBlockId;
  const block = id ? workspace?.getBlockById(id) : null;
  return block ? block.type.replace(/^knit_/, "").replace(/_/g, " ") : null;
});

const showError = () => {
  if (warnedBlockId) workspace?.getBlockById(warnedBlockId)?.setWarningText(null);
  const error = store.state.error;
  warnedBlockId = error?.blockId ?? null;
  if (error && warnedBlockId) workspace?.getBlockById(warnedBlockId)?.setWarningText(error.message);
};

const loadWorkspace = (json: WorkspaceJson, recordUndo: boolean) => {
  if (!workspace) return;
  loadGroup = Blockly.utils.idGenerator.genUid();
  try {
    loadWorkspaceJson(json, workspace, loadGroup, recordUndo);
  } catch (error) {
    console.warn("Workspace not loaded", error);
  }
  showError();
};

const stitchesOf = (blockId: string | null) => {
  const block = blockId ? workspace?.getBlockById(blockId) : null;
  if (!block) return [];
  const following = new Set(block.getNextBlock()?.getDescendants(false));
  return block
    .getDescendants(false)
    .filter((inner) => !following.has(inner))
    .flatMap((inner) => store.index.nodesOf(inner.id));
};

const blockLabel = (blockId: string | null) => {
  const block = blockId ? workspace?.getBlockById(blockId) : null;
  return block ? block.type.replace(/^knit_/, "").replace(/_/g, " ") : "block";
};

const onChange = (event: Blockly.Events.Abstract) => {
  if (event.type === Blockly.Events.VIEWPORT_CHANGE) {
    emit("viewport-change");
    return;
  }
  if (event.type === Blockly.Events.CLICK) {
    const click = event as Blockly.Events.Click;
    if (click.targetType === "workspace") {
      if (store.ui.selectionSource === "blocks") store.clearSelection();
      return;
    }
    if (click.targetType === "block" && click.blockId) {
      store.select({
        source: "blocks",
        blockId: click.blockId,
        stitchIds: stitchesOf(click.blockId),
        label: `Blockly · ${blockLabel(click.blockId)}`,
        toggle: true,
      });
    }
    return;
  }
  if (event.isUiEvent || event.group === loadGroup || !workspace) return;
  lastSaved = Blockly.serialization.workspaces.save(workspace) as WorkspaceJson;
  store.setWorkspace(lastSaved);
};

const scrollToBlock = (blockId: string | null) => {
  if (!workspace || !blockId) return;
  if (!blocklyDiv.value || blocklyDiv.value.clientWidth === 0 || blocklyDiv.value.clientHeight === 0) return;
  const block = workspace.getBlockById(blockId);
  if (!block) return;
  for (let parent = block.getSurroundParent(); parent; parent = parent.getSurroundParent()) {
    if (parent.isCollapsed()) parent.setCollapsed(false);
  }
  Blockly.svgResize(workspace);
  workspace.centerOnBlock(block.id);
  workspace.highlightBlock(block.id);
  emit("viewport-change");
};

const zoomBy = (amount: number) => workspace?.zoomCenter(amount);
const fitView = () => workspace?.zoomToFit();
const centerView = () => workspace?.scrollCenter();
const cleanUp = () => workspace?.cleanUp();

const toggleCollapseAll = () => {
  if (!workspace) return;
  allCollapsed.value = !allCollapsed.value;
  for (const block of workspace.getAllBlocks(false)) {
    if (block.type === "knit_row" || block.type === "knit_repeat") block.setCollapsed(allCollapsed.value);
  }
};

onMounted(() => {
  registerBlocks();
  workspace = Blockly.inject(blocklyDiv.value!, {
    toolbox: knitToolbox,
    scrollbars: true,
    trashcan: true,
    grid: { spacing: 20, length: 2, colour: "#e2e8f0", snap: true },
    zoom: { controls: false, wheel: true, startScale: 0.95, maxScale: 2, minScale: 0.4, scaleSpeed: 1.15 },
    move: { scrollbars: true, drag: true, wheel: true },
  });
  loadWorkspace(store.state.workspace, false);
  workspace.addChangeListener(onChange);
  resizeObserver.observe(blocklyDiv.value!);
});

onBeforeUnmount(() => {
  resizeObserver.disconnect();
  workspace?.dispose();
  workspace = null;
});

watch(() => store.state.workspace, (json) => json !== lastSaved && loadWorkspace(json, true));
watch(() => store.state.error, showError);
watch(() => store.index, () => {
  if (store.ui.selectionSource === "blocks" && store.ui.selectedBlockId) {
    store.ui.selectedStitchIds = stitchesOf(store.ui.selectedBlockId);
  }
});
watch(
  () => [store.ui.selectedBlockId, store.ui.selectionSource, store.ui.selectedStitchIds] as const,
  ([blockId, source]) => {
    if (!blockId) {
      if (store.ui.hoveredNodeId === null) workspace?.highlightBlock(null);
      return;
    }
    if (source !== "blocks") scrollToBlock(blockId);
  },
);
watch(
  () => store.ui.hoveredNodeId,
  (nodeId) => workspace?.highlightBlock(nodeId === null ? store.ui.selectedBlockId : store.index.blockOf(nodeId)),
);

const getBlockRect = (blockId: string): DOMRect | null => {
  const host = blocklyDiv.value?.getBoundingClientRect();
  const root = workspace?.getBlockById(blockId)?.getSvgRoot();
  if (!host || !root) return null;
  const rect = root.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const left = Math.max(rect.left, host.left);
  const top = Math.max(rect.top, host.top);
  const right = Math.min(rect.right, host.right);
  const bottom = Math.min(rect.bottom, host.bottom);
  return right > left && bottom > top ? new DOMRect(left, top, right - left, bottom - top) : null;
};

const revealSelection = () => {
  if (store.ui.selectedBlockId) scrollToBlock(store.ui.selectedBlockId);
};

defineExpose({ undo: (redo: boolean) => workspace?.undo(redo), getBlockRect, revealSelection });
</script>

<template>
  <section class="flex h-full min-h-0 flex-col gap-1.5 rounded-md border bg-background p-2">
    <header class="flex flex-wrap items-center gap-1 border-b pb-1.5 text-xs">
      <Button size="icon-xs" variant="outline" :title="t('blockly.zoomIn')" @click="zoomBy(1)">
        <ZoomIn />
      </Button>
      <Button size="icon-xs" variant="outline" :title="t('blockly.zoomOut')" @click="zoomBy(-1)">
        <ZoomOut />
      </Button>
      <Button size="xs" variant="outline" class="gap-1" @click="fitView">
        <Maximize2 class="size-3" />
        {{ t("blockly.fit") }}
      </Button>
      <Button size="xs" variant="outline" class="gap-1" @click="centerView">
        <Crosshair class="size-3" />
        {{ t("blockly.center") }}
      </Button>
      <Button size="xs" variant="outline" class="gap-1" @click="cleanUp">
        <AlignLeft class="size-3" />
        {{ t("blockly.tidy") }}
      </Button>
      <Button size="xs" variant="outline" class="gap-1" @click="toggleCollapseAll">
        <ChevronsUpDown v-if="allCollapsed" class="size-3" />
        <ChevronsDownUp v-else class="size-3" />
        {{ allCollapsed ? t("blockly.expand") : t("blockly.collapse") }}
      </Button>
      <span v-if="selectedLabel" class="ml-auto rounded bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground">
        {{ selectedLabel }}
      </span>
    </header>
    <div ref="blocklyDiv" class="visual-editor min-h-0 flex-1 overflow-hidden rounded-md border"></div>
  </section>
</template>

<style scoped>
.visual-editor {
  width: 100%;
  min-height: 0;
}
</style>
