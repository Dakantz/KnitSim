import { computed, reactive, ref, watch } from "vue";
import type { BlockJson, WorkspaceJson } from "@/blocks/workspaceJson";
import type { usePatternEdits } from "@/composables/usePatternEdits";
import type { usePatternView } from "@/composables/usePatternView";
import {
  DEFAULT_YARN_COLOUR,
  MAX_RUN_STITCHES,
  findBlock,
  insertBlock,
  removeBlock,
  splitRun,
  stitchRun,
  type KnitModeValue,
  type PatternRow,
  type Place,
} from "@/knitting/pattern";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

export type PanelKind = "chip" | "castOn" | "repeat" | "row" | "insert";
export type AnchorRef = { getBoundingClientRect: () => DOMRect };

export const usePatternPopover = (view: ReturnType<typeof usePatternView>, edits: ReturnType<typeof usePatternEdits>) => {
  const store = useGlobalEditorStore();
  const { pattern, castOnColour, shortfallOf, passesOf } = view;
  const { edit, setField, rowBlockIds } = edits;
  const panel = reactive({
    open: false,
    kind: "chip" as PanelKind,
    id: "",
    anchorEl: undefined as AnchorRef | undefined,
    insertPlace: null as Place | null,
    insertRowFirst: null as string | null,
  });

  const splitAt = ref(1);
  const insertCount = ref(1);
  const insertColour = ref(DEFAULT_YARN_COLOUR);

  const panelBlock = computed(() =>
    panel.open && panel.id && panel.kind !== "insert" ? findBlock(store.state.workspace, panel.id) : undefined,
  );

  const panelRow = computed(() => pattern.value.rows.find((row) => row.first === panel.id));

  const panelStitches = computed(() => Number(panelBlock.value?.fields?.STITCHES ?? 0));

  const pointAnchor = (x: number, y: number): AnchorRef => ({
    getBoundingClientRect: () => new DOMRect(x, y, 0, 0),
  });

  watch(
    () => [panel.open, panel.kind, panelBlock.value, panelRow.value],
    () => {
      if (!panel.open || panel.kind === "insert") return;
      if (panel.kind === "row" && !panelRow.value) panel.open = false;
      else if (panel.kind !== "row" && !panelBlock.value) panel.open = false;
    },
  );

  const anchorOf = (event: Event): AnchorRef => {
    const el = event.currentTarget as HTMLElement;
    if (event instanceof MouseEvent && (event.clientX !== 0 || event.clientY !== 0)) {
      const clickX = event.clientX;
      return {
        getBoundingClientRect: () => {
          const rect = el.getBoundingClientRect();
          return new DOMRect(clickX, rect.top, 0, rect.height);
        },
      };
    }
    return { getBoundingClientRect: () => el.getBoundingClientRect() };
  };

  const openPanel = (kind: PanelKind, id: string, anchorEl: AnchorRef) => {
    if (kind !== "insert" && id) {
      const row = kind === "row" ? pattern.value.rows.find((candidate) => candidate.first === id) : undefined;
      const targetId = row?.rowId ?? id;
      const block = findBlock(store.state.workspace, targetId);
      const label = block ? `Pattern · ${block.type.replace(/^knit_/, "").replace(/_/g, " ")}` : `Pattern · ${kind}`;
      const stitchIds = row
        ? row.rowId
          ? passesOf(row.rowId).flat()
          : row.chips.flatMap((chip) => passesOf(chip.block.id!).flat())
        : passesOf(id).flat();
      const kept = store.select({ source: "pattern", blockId: targetId, stitchIds, label, toggle: true });
      if (!kept) {
        panel.open = false;
        return;
      }
    }
    Object.assign(panel, { open: true, kind, id, anchorEl, insertPlace: null, insertRowFirst: null });
    splitAt.value = 1;
  };

  const openChip = (chip: BlockJson, anchorEl: AnchorRef) => {
    openPanel("chip", chip.id!, anchorEl);
  };

  const openInsert = (rowFirst: string | null, place: Place, anchorEl: AnchorRef, left?: BlockJson) => {
    const row = rowFirst ? pattern.value.rows.find((candidate) => candidate.first === rowFirst) : undefined;
    const remaining = shortfallOf(row);
    insertCount.value = remaining > 0 ? remaining : 1;
    insertColour.value = String(left?.fields?.COLOR ?? castOnColour.value);
    Object.assign(panel, { open: true, kind: "insert" as PanelKind, id: "", anchorEl, insertPlace: place, insertRowFirst: rowFirst });
  };

  const commitInsert = (type: string) => {
    if (!panel.insertPlace) return;
    const count = Math.min(MAX_RUN_STITCHES, Math.max(1, Math.floor(Number(insertCount.value) || 1)));
    const chip = stitchRun(type, count, insertColour.value);
    if (edit((workspace) => insertBlock(workspace, panel.insertPlace!, chip))) panel.open = false;
  };

  const editAndClose = (change: (workspace: WorkspaceJson) => WorkspaceJson | null) => {
    edit(change);
    panel.open = false;
  };

  const split = (id: string) => {
    const maxSplit = Math.max(1, panelStitches.value - 1);
    const at = Math.min(maxSplit, Math.max(1, Math.floor(Number(splitAt.value) || 1)));
    if (edit((workspace) => splitRun(workspace, id, at))) {
      splitAt.value = 1;
      panel.open = false;
    }
  };

  const deleteRow = (row: PatternRow) =>
    editAndClose((workspace) =>
      rowBlockIds(row).reduce<WorkspaceJson | null>((next, id) => next && removeBlock(next, id), workspace),
    );

  const setMode = (mode: KnitModeValue) => {
    if (panelBlock.value) setField(panelBlock.value.id!, "MODE", mode);
  };

  return {
    panel,
    splitAt,
    insertCount,
    insertColour,
    panelBlock,
    panelRow,
    panelStitches,
    pointAnchor,
    anchorOf,
    openPanel,
    openChip,
    openInsert,
    commitInsert,
    editAndClose,
    split,
    deleteRow,
    setMode,
  };
};
