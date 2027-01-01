<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { useEventListener, useMediaQuery, useStorage } from "@vueuse/core";
import { Axis3d, Focus, Footprints, Globe, Grid2x2, Printer, Redo2, RotateCcw, SlidersHorizontal, Sparkles, Undo2, UserRound, Wrench, X } from "@lucide/vue";
import { PatternViz3D, PatternViz3DEvents } from "@/knitgraph/3d/viz";
import AiAssistantDrawer from "@/components/editor/AiAssistantDrawer.vue";
import CodeEditor from "@/components/editor/CodeEditor.vue";
import ExportGuideModal from "@/components/editor/ExportGuideModal.vue";
import GridEditor from "@/components/editor/GridEditor.vue";
import LinkLinesOverlay, { type LinkQuery } from "@/components/editor/LinkLinesOverlay.vue";
import PatternEditor from "@/components/editor/PatternEditor.vue";
import VisualEditor from "@/components/editor/VisualEditor.vue";
import VizRenderer from "@/components/editor/VizRenderer.vue";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UI_CONFIG } from "@/constants/ui";
import { samples } from "@/blocks/samples";
import { eachBlock } from "@/blocks/workspaceJson";
import type { VisualsPatch } from "@/knitting/llmPattern";
import { fitTarget, rowCounts } from "@/knitting/rowCounts";
import { useI18n } from "@/i18n";
import { useGlobalEditorStore, type LinkViewId } from "@/stores/globalEditorStore";
import type { VizStatus } from "@/components/editor/editor.types";

const store = useGlobalEditorStore();
const { locale, t, toggleLocale } = useI18n();
const sampleNames = Object.keys(samples);
const pendingSample = ref<string | null>(null);
const sampleDialogOpen = ref(false);
const stacked = useMediaQuery("(max-width: 899px)");
const editorTab = ref("pattern");
const showLinks = useStorage("knitsim.showLinks", true);
const visualSettings = useStorage("knitsim.visualSettings.v1", {
  showNodes: false,
  showForces: false,
  showEdges: false,
  showNormals: false,
});
const showBust = ref(false);
const showFoot = ref(false);
const showGizmos = useStorage("knitsim.showGizmos", true);
const aiOpen = ref(false);
const aiImportSignal = ref(0);
const aiActivity = reactive({ busy: false, unread: false });
const exportOpen = ref(false);
const IMPORT_WRITTEN_VALUE = "__import_written__";
const workspaceHost = ref<HTMLDivElement | null>(null);
const linkOverlayRef = ref<{ refresh: () => void } | null>(null);
const patternEditorRef = ref<{ getBlockRect: (blockId: string) => DOMRect | null; revealSelection: () => void } | null>(null);
const codeEditorRef = ref<{ getBlockRect: (blockId: string) => DOMRect | null; revealSelection: () => void } | null>(null);
const gridEditorRef = ref<{ getNodesRect: (nodeIds: number[]) => DOMRect | null; getSvgMarkup: () => string | null; revealSelection: () => void } | null>(null);

const visualEditorRef = ref<{ undo: (redo: boolean) => void; getBlockRect: (blockId: string) => DOMRect | null; revealSelection: () => void } | null>(null);

watch(editorTab, async (tab) => {
  await nextTick();
  if (tab === "pattern") patternEditorRef.value?.revealSelection();
  else if (tab === "blocks") visualEditorRef.value?.revealSelection();
  else if (tab === "code") codeEditorRef.value?.revealSelection();
  else if (tab === "chart") gridEditorRef.value?.revealSelection();
  refreshLinks();
});

const visibleViews = computed<LinkViewId[]>(() => {
  const views: LinkViewId[] = [editorTab.value as LinkViewId];
  if (preview.isReady) views.push("preview");
  return views;
});

const resolveLinkAnchor = (view: LinkViewId, query: LinkQuery): DOMRect | null => {
  if (view === "blocks") return query.blockId ? visualEditorRef.value?.getBlockRect(query.blockId) ?? null : null;
  if (view === "pattern") return query.blockId ? patternEditorRef.value?.getBlockRect(query.blockId) ?? null : null;
  if (view === "code") return query.blockId ? codeEditorRef.value?.getBlockRect(query.blockId) ?? null : null;
  if (view === "chart") return gridEditorRef.value?.getNodesRect(query.stitchIds) ?? null;
  if (view === "preview") return viz()?.projectNodesRect(query.stitchIds) ?? null;
  return null;
};

const refreshLinks = () => linkOverlayRef.value?.refresh();

const isEditableElement = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (event.key === "Escape" && !isEditableElement(event.target)) {
    store.clearSelection();
    return;
  }
  if (editorTab.value !== "pattern" || isEditableElement(event.target)) return;
  const mod = event.ctrlKey || event.metaKey;
  if (!mod || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === "z") {
    event.preventDefault();
    visualEditorRef.value?.undo(event.shiftKey);
  } else if (key === "y" && !event.shiftKey) {
    event.preventDefault();
    visualEditorRef.value?.undo(true);
  }
});

const focusView = (view: string, row?: number) => {
  if (view === "pattern" || view === "blocks" || view === "code" || view === "chart") {
    editorTab.value = view;
  }
  if (row && row >= 1) {
    const stitchIds = store.index.rows[row] ?? [];
    if (stitchIds.length > 0) {
      store.select({
        source: view === "chart" || view === "preview" ? view : (editorTab.value as LinkViewId),
        blockId: store.index.blockOf(stitchIds[0]),
        stitchIds,
        label: `Row ${row}`,
      });
    }
  }
  refreshLinks();
};

const controlSimulation = (action: "start" | "stop") => {
  if (action === "start" && !preview.isRunning && !simulationDisabled.value) toggleSimulation();
  else if (action === "stop" && preview.isRunning) toggleSimulation();
};

const applyVisualsPatch = (patch: VisualsPatch) => {
  if (patch.show_links !== undefined) showLinks.value = patch.show_links;
  if (patch.show_uv === true) editorTab.value = "chart";
  if (patch.show_nodes !== undefined) visualSettings.value.showNodes = patch.show_nodes;
  if (patch.show_forces !== undefined) visualSettings.value.showForces = patch.show_forces;
  if (patch.show_edges !== undefined) visualSettings.value.showEdges = patch.show_edges;
  if (patch.show_normals !== undefined) visualSettings.value.showNormals = patch.show_normals;
  refreshLinks();
};

const showBlock = async (id: string) => {
  store.ui.selectedBlockId = null;
  editorTab.value = "blocks";
  await nextTick();
  store.ui.selectedBlockId = id;
};
const vizRendererRef = ref<{
  startRun: (snapshot: typeof store.state.graph) => void;
  cancelRun: () => void;
  toggleSimulation: (timeStep: number) => void;
  resetView: () => void;
  getViz: () => PatternViz3D | null;
} | null>(null);

const preview = reactive<VizStatus>({
  isLoading: false,
  isReady: false,
  isRunning: false,
  isSettled: false,
  step: 0,
  accDelta: 0,
});

const simulationTimeStep = ref(0);
const toastMessage = ref("");
const toastVisible = ref(false);
let toastTimerId: number | undefined;

const isRunActive = computed(() => preview.isLoading || preview.isReady);
const runLabel = computed(() => (isRunActive.value ? t("preview.hidePreview") : t("preview.showPreview")));
const simulationDisabled = computed(() => !preview.isReady);
const simulationLabel = computed(() => {
  if (!preview.isReady) return t("preview.unavailable");
  return preview.isRunning ? t("preview.stop") : t("preview.start");
});
const previewStatusLabel = computed(() => {
  if (preview.isLoading) return t("preview.preparing");
  if (preview.isRunning) return t("preview.simulating");
  if (preview.isSettled) return t("preview.settled");
  if (preview.isReady) return t("preview.ready");
  return t("preview.idle");
});

const blockTypes = computed(() => {
  const types = new Map<string, string>();
  eachBlock(store.state.workspace, (block) => block.id && types.set(block.id, block.type.replace(/^knit_/, "")));
  return types;
});

const hoveredStitch = computed(() => {
  const nodeId = store.ui.hoveredNodeId;
  const node = nodeId === null ? undefined : store.state.graph.nodes.find((candidate) => candidate.id === nodeId);
  const position = nodeId === null ? undefined : store.index.positionOf(nodeId);
  if (!node || !position) return null;
  return {
    block: (node.blockId && blockTypes.value.get(node.blockId)) ?? "code",
    place: `${position.row === 0 ? t("pattern.castOn") : `R${position.row}`} · S${position.stitch + 1}`,
    passes: node.iterations.map((pass) => pass + 1).join("/"),
  };
});

const counts = computed(() => rowCounts(store.state.graph));
const compatibleTarget = computed(() => fitTarget(store.state.graph, counts.value));
watch(() => store.state.revision, () => {
  showBust.value = false;
  showFoot.value = false;
});
const activeTarget = computed(() => {
  if (compatibleTarget.value === "bust" && showBust.value) return "bust";
  if (compatibleTarget.value === "foot" && showFoot.value) return "foot";
  return null;
});
const stitchesOnNeedle = computed(
  () => counts.value[counts.value.length - 1]?.count ?? store.state.graph.nodes.filter((node) => node.rowNumber === 0).length,
);
const firstMismatch = computed(() => counts.value.find((row) => row.count !== row.expected));

const viz = () => vizRendererRef.value?.getViz() ?? null;

const startRun = () => {
  if (store.state.graph.nodes.length > 0) vizRendererRef.value?.startRun(store.state.graph);
  else vizRendererRef.value?.cancelRun();
};

const togglePreview = () => (isRunActive.value ? vizRendererRef.value?.cancelRun() : startRun());

const toggleSimulation = () => {
  if (!simulationDisabled.value) vizRendererRef.value?.toggleSimulation(simulationTimeStep.value);
};

const onSamplePicked = (name: unknown) => {
  if (typeof name !== "string") return;
  if (name === IMPORT_WRITTEN_VALUE) {
    aiOpen.value = true;
    aiImportSignal.value += 1;
    return;
  }
  if (store.matchingSample !== null) return store.loadSample(name);
  pendingSample.value = name;
  sampleDialogOpen.value = true;
};

const confirmSample = () => {
  if (pendingSample.value) store.loadSample(pendingSample.value);
  pendingSample.value = null;
};

const applyVisualSettings = (vizInstance: PatternViz3D | null) => {
  if (!vizInstance) return;
  vizInstance.show_nodes = visualSettings.value.showNodes;
  vizInstance.show_forces = visualSettings.value.showForces;
  vizInstance.show_edges = visualSettings.value.showEdges;
  vizInstance.show_normals = visualSettings.value.showNormals;
  vizInstance.render();
};

const onVizReady = (vizInstance: PatternViz3D) => {
  vizInstance.on(PatternViz3DEvents.mouseover, (node) => {
    store.ui.hoveredNodeId = node?.id ?? null;
    store.ui.hoverSource = node ? "preview" : null;
  });
  vizInstance.on(PatternViz3DEvents.mouseout, () => {
    store.ui.hoveredNodeId = null;
    if (store.ui.hoverSource === "preview") store.ui.hoverSource = null;
  });
  vizInstance.on(PatternViz3DEvents.click, (node) => {
    if (!node) {
      store.clearSelection();
      return;
    }
    const pos = store.index.positionOf(node.id);
    const place = pos ? `${pos.row === 0 ? t("pattern.castOn") : `R${pos.row}`} · S${pos.stitch + 1}` : `#${node.id}`;
    const kept = store.select({
      source: "preview",
      blockId: store.index.blockOf(node.id),
      stitchIds: [node.id],
      label: `3D · ${place}`,
      toggle: true,
    });
    if (!kept) vizInstance.highlightNode(null);
  });
  vizInstance.on(PatternViz3DEvents.render, refreshLinks);
  applyVisualSettings(vizInstance);
  vizInstance.highlightNodes(store.ui.selectedStitchIds);
  vizInstance.hoverNodes(store.ui.hoveredStitchIds);
  toastVisible.value = false;
  refreshLinks();
};

const showToast = (message: string) => {
  window.clearTimeout(toastTimerId);
  toastMessage.value = message;
  toastVisible.value = true;
  toastTimerId = window.setTimeout(() => (toastVisible.value = false), UI_CONFIG.TOAST_DURATION_MS);
};

const onVizError = (message: string) => showToast(t("preview.errorPrefix", { message }));

onMounted(startRun);
onUnmounted(() => {
  window.clearTimeout(toastTimerId);
  vizRendererRef.value?.cancelRun();
});

watch([() => store.state.revision, activeTarget], ([revision], [previous]) => {
  if (revision !== previous || isRunActive.value) startRun();
}, { flush: "post" });
watch(() => store.ui.selectedStitchIds, (ids) => {
  viz()?.highlightNodes(ids);
  if (ids.length === 0 && store.ui.hoveredNodeId === null) viz()?.highlightNode(null);
});
watch(() => store.ui.hoveredStitchIds, (ids) => viz()?.hoverNodes(ids));
watch(
  () => store.ui.hoveredNodeId,
  (nodeId) => viz()?.highlightNode(nodeId === null ? null : viz()?.graph.nodes[nodeId] ?? null),
);
watch(visualSettings, () => applyVisualSettings(viz()), { deep: true });
</script>

<template>
  <div class="flex h-dvh min-h-0 w-full flex-1 flex-col overflow-hidden">
    <header class="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b px-2.5 py-1.5 sm:flex-nowrap sm:gap-3 sm:px-3">
      <RouterLink to="/" class="shrink-0 text-base font-semibold sm:text-lg">KnitSim</RouterLink>
      <Select :model-value="store.matchingSample" @update:model-value="onSamplePicked">
        <SelectTrigger class="h-8 w-36 min-w-0 flex-1 sm:h-9 sm:w-52 sm:flex-none">
          <SelectValue :placeholder="t('header.samplePlaceholder')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="name in sampleNames" :key="name" :value="name">{{ name }}</SelectItem>
          <SelectSeparator />
          <SelectItem :value="IMPORT_WRITTEN_VALUE" class="font-medium text-amber-700">
            {{ t("header.importWritten") }}
          </SelectItem>
        </SelectContent>
      </Select>
      <div class="flex shrink-0 items-center gap-1">
        <Button variant="outline" size="icon-sm" class="sm:size-9" :title="t('header.undo')" @click="visualEditorRef?.undo(false)"><Undo2 /></Button>
        <Button variant="outline" size="icon-sm" class="sm:size-9" :title="t('header.redo')" @click="visualEditorRef?.undo(true)"><Redo2 /></Button>
      </div>
      <div class="ms-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
        <Button variant="outline" size="sm" class="gap-1.5 px-2 sm:px-3" :title="t('header.export')" @click="exportOpen = true">
          <Printer class="size-4" />
          <span class="hidden sm:inline">{{ t("header.export") }}</span>
        </Button>
        <Button
          variant="outline"
          size="sm"
          class="relative gap-1.5 px-2 sm:px-3"
          :class="aiOpen ? 'bg-accent text-accent-foreground' : ''"
          :title="t('header.useAi')"
          :aria-expanded="aiOpen"
          @click="aiOpen = !aiOpen"
        >
          <Sparkles class="size-4 text-amber-600" />
          <span class="hidden sm:inline">{{ t("header.useAi") }}</span>
          <span
            v-if="aiActivity.busy || aiActivity.unread"
            class="absolute -end-0.5 -top-0.5 size-2 rounded-full bg-amber-500"
            :class="aiActivity.busy ? 'animate-pulse motion-reduce:animate-none' : ''"
            aria-hidden="true"
          />
        </Button>
        <Button variant="outline" size="sm" class="gap-1 px-2 text-xs uppercase" :title="t('header.language')" @click="toggleLocale">
          <Globe class="size-3.5" />
          <span>{{ locale }}</span>
        </Button>
        <Popover>
          <PopoverTrigger as-child>
            <Button variant="outline" size="sm" class="gap-1.5 px-2 sm:px-3" :title="t('header.visuals')">
              <SlidersHorizontal class="size-4" />
              <span class="hidden sm:inline">{{ t("header.visuals") }}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" class="w-56 p-3 text-xs">
            <div class="flex flex-col gap-3">
              <div class="flex flex-col gap-1.5">
                <span class="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">{{ t("visuals.workspace") }}</span>
                <label class="flex cursor-pointer items-center justify-between gap-2">
                  <span>{{ t("visuals.linkLines") }}</span>
                  <input v-model="showLinks" type="checkbox" />
                </label>
              </div>
              <div class="flex flex-col gap-1.5 border-t pt-2.5">
                <span class="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">{{ t("visuals.preview3d") }}</span>
                <label class="flex cursor-pointer items-center justify-between gap-2">
                  <span>{{ t("visuals.stitchNodes") }}</span>
                  <input v-model="visualSettings.showNodes" type="checkbox" />
                </label>
                <label class="flex cursor-pointer items-center justify-between gap-2">
                  <span>{{ t("visuals.forces") }}</span>
                  <input v-model="visualSettings.showForces" type="checkbox" />
                </label>
                <label class="flex cursor-pointer items-center justify-between gap-2">
                  <span>{{ t("visuals.edges") }}</span>
                  <input v-model="visualSettings.showEdges" type="checkbox" />
                </label>
                <label class="flex cursor-pointer items-center justify-between gap-2">
                  <span>{{ t("visuals.normals") }}</span>
                  <input v-model="visualSettings.showNormals" type="checkbox" />
                </label>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </header>

    <div ref="workspaceHost" class="relative flex min-h-0 flex-1">
    <ResizablePanelGroup :direction="stacked ? 'vertical' : 'horizontal'" auto-save-id="knitsim.studio" class="min-h-0 flex-1" @layout="refreshLinks">
      <ResizablePanel id="editors" :default-size="45" :min-size="20" class="flex min-h-0 flex-col gap-2 p-2">
        <div v-if="store.state.error" role="alert" class="rounded-md border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs text-red-900">
          {{ store.state.error.message }}
        </div>
        <div
          v-if="store.state.codeOverride !== null && editorTab !== 'code'"
          class="flex items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs text-amber-950"
        >
          <span>{{ t("preview.customCode") }}</span>
          <Button size="xs" variant="outline" class="h-6 bg-background text-xs" @click="store.clearCustomCode()">
            {{ t("preview.sync") }}
          </Button>
        </div>
        <Tabs v-model="editorTab" class="min-h-0 flex-1">
          <div class="flex items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="pattern">{{ t("tabs.pattern") }}</TabsTrigger>
              <TabsTrigger value="blocks">{{ t("tabs.blocks") }}</TabsTrigger>
              <TabsTrigger value="code" class="gap-1.5">
                <span>{{ t("tabs.code") }}</span>
                <span v-if="store.state.codeOverride !== null" class="size-1.5 rounded-full bg-amber-500" :title="t('preview.customCodeTitle')" />
              </TabsTrigger>
            </TabsList>
            <Button
              size="sm"
              :variant="editorTab === 'chart' ? 'secondary' : 'outline'"
              class="h-8 gap-1.5 px-2.5 text-xs"
              :title="t('tabs.chart')"
              @click="editorTab = editorTab === 'chart' ? 'pattern' : 'chart'"
            >
              <Grid2x2 class="size-3.5" />
              <span class="hidden sm:inline">{{ t("tabs.chart") }}</span>
            </Button>
          </div>
          <TabsContent value="pattern" force-mount class="min-h-0 data-[state=inactive]:hidden">
            <PatternEditor ref="patternEditorRef" @show-block="showBlock" />
          </TabsContent>
          <TabsContent value="blocks" force-mount class="min-h-0 data-[state=inactive]:hidden">
            <VisualEditor ref="visualEditorRef" @viewport-change="refreshLinks" />
          </TabsContent>
          <TabsContent value="code" force-mount class="min-h-0 data-[state=inactive]:hidden">
            <CodeEditor ref="codeEditorRef" @viewport-change="refreshLinks" />
          </TabsContent>
          <TabsContent value="chart" force-mount class="min-h-0 data-[state=inactive]:hidden">
            <GridEditor ref="gridEditorRef" />
          </TabsContent>
        </Tabs>
      </ResizablePanel>
      <ResizableHandle with-handle />
      <ResizablePanel id="views" :default-size="55" :min-size="20" class="flex min-h-0 flex-col gap-2 p-2">
              <div class="flex flex-wrap items-center gap-1.5">
                <Button size="sm" :disabled="simulationDisabled" @click="toggleSimulation">{{ simulationLabel }}</Button>
                <Button size="sm" variant="outline" @click="togglePreview">{{ runLabel }}</Button>
                <div class="ms-auto flex flex-wrap items-center gap-1.5">
                  <Button
                    v-if="compatibleTarget === 'bust'"
                    size="sm"
                    :variant="showBust ? 'secondary' : 'outline'"
                    class="gap-1.5 text-xs"
                    :aria-pressed="showBust"
                    :title="t('preview.bustHint')"
                    @click="showBust = !showBust"
                  >
                    <UserRound class="size-3.5" />
                    <span>{{ t("preview.bust") }}</span>
                  </Button>
                  <Button
                    v-if="compatibleTarget === 'foot'"
                    size="sm"
                    :variant="showFoot ? 'secondary' : 'outline'"
                    class="gap-1.5 text-xs"
                    :aria-pressed="showFoot"
                    :title="t('preview.footHint')"
                    @click="showFoot = !showFoot"
                  >
                    <Footprints class="size-3.5" />
                    <span>{{ t("preview.foot") }}</span>
                  </Button>
                  <Button
                    size="sm"
                    :variant="showGizmos ? 'secondary' : 'outline'"
                    class="gap-1.5 text-xs"
                    :aria-pressed="showGizmos"
                    :title="t('preview.gizmosHint')"
                    @click="showGizmos = !showGizmos"
                  >
                    <Axis3d class="size-3.5" />
                    <span>{{ t("preview.gizmos") }}</span>
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="outline"
                    :disabled="!preview.isReady"
                    :aria-label="t('preview.resetView')"
                    :title="t('preview.resetView')"
                    @click="vizRendererRef?.resetView()"
                  >
                    <Focus class="size-3.5" />
                  </Button>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                <span>{{ t("preview.status") }} <span class="font-medium text-foreground">{{ previewStatusLabel }}</span></span>
                <span>{{ t("preview.stitches") }} <span class="font-medium text-foreground tabular-nums">{{ store.state.graph.nodes.length }}</span></span>
                <span>{{ t("preview.step") }} <span class="font-medium text-foreground tabular-nums">{{ preview.step }}</span></span>
                <span class="hidden sm:inline">{{ t("preview.delta") }} <span class="font-medium text-foreground tabular-nums">{{ preview.accDelta.toFixed(6) }}</span></span>
              </div>
              <div
                v-if="toastVisible"
                role="status"
                aria-live="polite"
                class="flex flex-wrap items-center gap-2 rounded border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs text-red-900"
              >
                <span class="min-w-0 flex-1">{{ toastMessage }}</span>
                <div class="flex shrink-0 items-center gap-1.5">
                  <Button
                    v-if="firstMismatch"
                    size="xs"
                    variant="outline"
                    class="h-6 gap-1 border-red-300 bg-background text-xs text-red-900 hover:bg-red-100"
                    @click="store.fixCurrentPattern()"
                  >
                    <Wrench class="size-3" />
                    {{ t("preview.fixPattern") }}
                  </Button>
                  <Button
                    v-if="store.canRevertToValid"
                    size="xs"
                    variant="outline"
                    class="h-6 gap-1 border-red-300 bg-background text-xs text-red-900 hover:bg-red-100"
                    @click="store.revertToLastValid()"
                  >
                    <RotateCcw class="size-3" />
                    {{ t("preview.revert") }}
                  </Button>
                  <button type="button" class="cursor-pointer rounded p-0.5 hover:bg-red-200/70" @click="toastVisible = false">
                    <X class="size-3.5" />
                  </button>
                </div>
              </div>
              <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
                <VizRenderer
                  ref="vizRendererRef"
                  :target="activeTarget"
                  :gizmos-visible="showGizmos"
                  @status="Object.assign(preview, $event)"
                  @viz-ready="onVizReady"
                  @error="onVizError"
                  @viewport-change="refreshLinks"
                />
              </div>
              <div
                v-if="store.ui.selectionSource"
                class="flex shrink-0 items-center justify-between gap-2 rounded-md border border-fuchsia-300 bg-fuchsia-50/90 px-2.5 py-1 text-xs text-fuchsia-950"
              >
                <div class="flex min-w-0 items-center gap-2">
                  <span class="size-2 shrink-0 rounded-full bg-fuchsia-500" />
                  <span class="truncate font-medium">{{ store.ui.selectionLabel ?? store.ui.selectionSource }}</span>
                  <span v-if="store.ui.selectedStitchIds.length" class="shrink-0 text-[11px] text-fuchsia-700">
                    ({{ store.ui.selectedStitchIds.length }} {{ store.ui.selectedStitchIds.length === 1 ? t("preview.stitch") : t("preview.stitchPlural") }})
                  </span>
                </div>
                <Button
                  size="xs"
                  variant="ghost"
                  class="h-6 gap-1 px-1.5 text-xs text-fuchsia-800 hover:bg-fuchsia-200/60 hover:text-fuchsia-950"
                  title="Esc"
                  @click="store.clearSelection()"
                >
                  <X class="size-3" />
                  {{ t("preview.unselect") }}
                </Button>
              </div>
      </ResizablePanel>
    </ResizablePanelGroup>
    <LinkLinesOverlay
      ref="linkOverlayRef"
      :container="workspaceHost"
      :visible-views="visibleViews"
      :resolve-anchor="resolveLinkAnchor"
      :enabled="showLinks"
    />
    <AiAssistantDrawer
      :open="aiOpen"
      :import-signal="aiImportSignal"
      @close="aiOpen = false"
      @focus-view="focusView"
      @undo="visualEditorRef?.undo(false)"
      @redo="visualEditorRef?.undo(true)"
      @control-simulation="controlSimulation"
      @set-visuals="applyVisualsPatch"
      @open-export="exportOpen = true"
      @activity-change="(s) => { aiActivity.busy = s.busy; aiActivity.unread = s.unread; }"
    />
    </div>

    <footer class="flex min-h-7 shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-t px-2.5 py-1 text-xs sm:px-3">
      <span>{{ t("footer.rows") }}: {{ counts.length }}</span>
      <span>{{ t("footer.needle") }}: {{ stitchesOnNeedle }}</span>
      <span v-if="firstMismatch" class="text-red-700">
        R{{ firstMismatch.row }}: {{ firstMismatch.count }}/{{ firstMismatch.expected }}
      </span>
      <span v-else class="text-green-700">✓</span>
      <span v-if="hoveredStitch" class="ms-auto">
        {{ hoveredStitch.block }} · {{ hoveredStitch.place }}<template v-if="hoveredStitch.passes"> · p{{ hoveredStitch.passes }}</template>
      </span>
    </footer>

    <ExportGuideModal
      :open="exportOpen"
      :capture-preview="() => viz()?.captureScreenshot() ?? null"
      :capture-uv-svg="() => gridEditorRef?.getSvgMarkup() ?? null"
      @close="exportOpen = false"
    />

    <AlertDialog v-model:open="sampleDialogOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ t("dialog.loadSampleTitle", { name: pendingSample ?? "" }) }}</AlertDialogTitle>
          <AlertDialogDescription>{{ t("dialog.loadSampleDesc") }}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel @click="pendingSample = null">{{ t("dialog.cancel") }}</AlertDialogCancel>
          <AlertDialogAction @click="confirmSample">{{ t("dialog.load") }}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
