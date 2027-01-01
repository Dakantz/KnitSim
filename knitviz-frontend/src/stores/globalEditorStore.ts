import { computed, reactive, shallowReactive, toRaw } from "vue";
import { defineStore } from "pinia";
import { samples } from "@/blocks/samples";
import type { WorkspaceJson } from "@/blocks/workspaceJson";
import { buildFromCode, buildKnitting, type BuildError, type DisplayCode } from "@/knitting/build";
import { writeChartCells, type ChartChanges } from "@/knitting/chart";
import { fixPattern } from "@/knitting/pattern";
import { rowCounts } from "@/knitting/rowCounts";
import { createStitchIndex } from "@/knitting/stitchIndex";
import type { GraphSnapshot } from "@/knitgraph/snapshot";

const STORAGE_KEY = "knitsim.workspace";
const REBUILD_DELAY_MS = 300;
const DEFAULT_SAMPLE = "Striped Pattern";
const sampleJsonByName = Object.entries(samples).map(([name, workspace]) => [name, JSON.stringify(workspace)] as const);

export type EditorState = {
  workspace: WorkspaceJson;
  lastValidWorkspace: WorkspaceJson | null;
  graph: GraphSnapshot;
  displayCode: DisplayCode;
  codeOverride: string | null;
  error: BuildError | null;
  revision: number;
};

export type LinkViewId = "pattern" | "blocks" | "code" | "preview" | "chart" | (string & {});

export type SelectionRequest = {
  source: LinkViewId;
  blockId: string | null;
  stitchIds: number[];
  label?: string | null;
  toggle?: boolean;
};

export type EditorUi = {
  hoveredNodeId: number | null;
  hoveredBlockId: string | null;
  hoveredStitchIds: number[];
  selectedBlockId: string | null;
  selectedStitchIds: number[];
  hoveredPassIds: number[];
  selectionSource: LinkViewId | null;
  selectionLabel: string | null;
  hoverSource: LinkViewId | null;
};

const loadSavedWorkspace = (): WorkspaceJson => {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (isObject(saved) && isObject(saved.blocks)) return saved as WorkspaceJson;
  } catch {
    // broken JSON: fall through to the default sample
  }
  return structuredClone(samples[DEFAULT_SAMPLE]);
};

const saveWorkspace = (workspace: WorkspaceJson) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
  } catch (error) {
    console.warn("Workspace not saved", error);
  }
};

export const useGlobalEditorStore = defineStore("globalEditor", () => {
  const state = shallowReactive<EditorState>({
    workspace: loadSavedWorkspace(),
    lastValidWorkspace: null,
    graph: { nodes: [], edges: [] },
    displayCode: { text: "", regions: [] },
    codeOverride: null,
    error: null,
    revision: 0,
  });
  const ui = reactive<EditorUi>({
    hoveredNodeId: null,
    hoveredBlockId: null,
    hoveredStitchIds: [],
    selectedBlockId: null,
    selectedStitchIds: [],
    hoveredPassIds: [],
    selectionSource: null,
    selectionLabel: null,
    hoverSource: null,
  });

  const sameSelection = (req: SelectionRequest) =>
    ui.selectionSource === req.source &&
    ui.selectedBlockId === req.blockId &&
    ui.selectedStitchIds.length === req.stitchIds.length &&
    ui.selectedStitchIds.every((id, index) => id === req.stitchIds[index]);

  const clearSelection = () => {
    ui.selectedBlockId = null;
    ui.selectedStitchIds = [];
    ui.selectionSource = null;
    ui.selectionLabel = null;
  };

  const select = (req: SelectionRequest) => {
    if (req.toggle && sameSelection(req)) {
      clearSelection();
      return false;
    }
    ui.selectedBlockId = req.blockId;
    ui.selectedStitchIds = req.stitchIds;
    ui.selectionSource = req.source;
    ui.selectionLabel = req.label ?? null;
    return true;
  };
  const index = computed(() => createStitchIndex(state.graph));
  const matchingSample = computed(() => {
    const workspaceJson = JSON.stringify(state.workspace);
    return sampleJsonByName.find(([, sampleJson]) => sampleJson === workspaceJson)?.[0] ?? null;
  });
  let rebuildTimer: ReturnType<typeof setTimeout> | undefined;

  const rebuildNow = () => {
    clearTimeout(rebuildTimer);
    if (state.codeOverride !== null) {
      const result = buildFromCode(state.codeOverride, state.workspace);
      state.error = result.error;
      if (result.error) return;
      state.graph = result.graph;
      state.revision += 1;
      return;
    }
    const result = buildKnitting(state.workspace);
    state.error = result.error;
    if (result.code) state.displayCode = result.displayCode;
    if (result.error) return;
    state.graph = result.graph;
    state.revision += 1;
    if (result.graph.nodes.length > 0 && rowCounts(result.graph).every((row) => row.count === row.expected)) {
      state.lastValidWorkspace = structuredClone(toRaw(state.workspace));
    }
  };

  const canRevertToValid = computed(
    () =>
      state.lastValidWorkspace !== null &&
      JSON.stringify(state.lastValidWorkspace) !== JSON.stringify(state.workspace),
  );

  const revertToLastValid = () => {
    if (!state.lastValidWorkspace) return false;
    setWorkspace(structuredClone(toRaw(state.lastValidWorkspace)));
    return true;
  };

  const fixCurrentPattern = () => {
    const fixed = fixPattern(toRaw(state.workspace));
    if (!fixed) return false;
    setWorkspace(fixed);
    return true;
  };

  const setWorkspace = (workspace: WorkspaceJson) => {
    state.codeOverride = null;
    state.workspace = workspace;
    saveWorkspace(workspace);
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(rebuildNow, REBUILD_DELAY_MS);
  };

  const setCustomCode = (code: string, immediate = false) => {
    state.codeOverride = code;
    clearTimeout(rebuildTimer);
    if (immediate) rebuildNow();
    else rebuildTimer = setTimeout(rebuildNow, REBUILD_DELAY_MS);
  };

  const clearCustomCode = () => {
    if (state.codeOverride === null) return;
    state.codeOverride = null;
    rebuildNow();
  };

  const loadSample = (name: string) => {
    clearSelection();
    ui.hoveredNodeId = null;
    ui.hoveredStitchIds = [];
    ui.hoveredPassIds = [];
    ui.hoverSource = null;
    setWorkspace(structuredClone(samples[name]));
  };
  const paintChart = (changes: ChartChanges) => setWorkspace(writeChartCells(state.workspace, changes));

  rebuildNow();
  return {
    state,
    ui,
    index,
    matchingSample,
    canRevertToValid,
    select,
    clearSelection,
    revertToLastValid,
    fixCurrentPattern,
    setWorkspace,
    setCustomCode,
    clearCustomCode,
    rebuildNow,
    loadSample,
    paintChart,
  };
});
