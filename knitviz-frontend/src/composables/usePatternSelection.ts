import { computed, ref, toRaw } from "vue";
import type { BlockJson } from "@/blocks/workspaceJson";
import type { usePatternEdits } from "@/composables/usePatternEdits";
import type { usePatternPopover } from "@/composables/usePatternPopover";
import type { usePatternView } from "@/composables/usePatternView";
import { DEFAULT_YARN_COLOUR, createStarterPattern, mergeRuns, wrapInRepeat, type PatternChip, type PatternRow } from "@/knitting/pattern";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

export const usePatternSelection = (
  view: ReturnType<typeof usePatternView>,
  edits: ReturnType<typeof usePatternEdits>,
  popover: ReturnType<typeof usePatternPopover>,
) => {
  const store = useGlobalEditorStore();
  const { pattern, rowRangeLabel, passesOf } = view;
  const { edit, rowBlockIds } = edits;
  const { panel, openChip, openPanel, anchorOf } = popover;
  const selectedRows = ref(new Set<string>());
  const selectedChips = ref(new Set<string>());
  const hint = ref("");

  let rowAnchor: number | null = null;
  let chipRow: string | null = null;
  let chipAnchor: string | null = null;

  const canMergeSelected = computed(
    () => selectedChips.value.size >= 2 && mergeRuns(toRaw(store.state.workspace), [...selectedChips.value]) !== null,
  );

  const selectionCount = computed(() => selectedRows.value.size || selectedChips.value.size);
  const selectionUnit = computed(() => (selectedRows.value.size > 0 ? "row" : "stitch"));

  const startBlankPattern = () => {
    clearSelection();
    panel.open = false;
    store.setWorkspace(createStarterPattern(20, "FLAT", DEFAULT_YARN_COLOUR));
  };

  const clearSelection = () => {
    selectedRows.value = new Set();
    selectedChips.value = new Set();
    rowAnchor = chipRow = chipAnchor = null;
    hint.value = "";
    if (store.ui.selectionSource === "pattern") store.clearSelection();
  };

  const hasModifier = (event: MouseEvent) => event.shiftKey || event.ctrlKey || event.metaKey;

  const clickRowLabel = (index: number, event: MouseEvent) => {
    const rows = pattern.value.rows;
    const anchor = rowAnchor;
    const ranging = event.shiftKey && anchor !== null && anchor < rows.length;
    let picked = event.ctrlKey || event.metaKey ? new Set(selectedRows.value) : new Set<string>();
    if (ranging) picked = new Set(rows.slice(Math.min(anchor, index), Math.max(anchor, index) + 1).map((row) => row.first));
    else if (!picked.delete(rows[index].first)) picked.add(rows[index].first);
    clearSelection();
    rowAnchor = ranging ? anchor : index;
    selectedRows.value = picked;
    const row = rows[index];
    if (picked.size > 0 && row) {
      const stitchIds = row.rowId
        ? passesOf(row.rowId).flat()
        : row.chips.flatMap((chip) => passesOf(chip.block.id!).flat());
      store.select({
        source: "pattern",
        blockId: row.rowId ?? row.first,
        stitchIds,
        label: `Pattern · ${rowRangeLabel(row, index)}`,
        toggle: true,
      });
    }
  };

  const siblingRunIdsOf = (chips: PatternChip[], targetId: string): string[] | null => {
    if (chips.some((chip) => chip.block.id === targetId)) return chips.map((chip) => chip.block.id!);
    for (const chip of chips) {
      if (!chip.chips) continue;
      const nested = siblingRunIdsOf(chip.chips, targetId);
      if (nested) return nested;
    }
    return null;
  };

  const pickChip = (row: PatternRow, block: BlockJson, event: MouseEvent) => {
    const sameRow = chipRow === row.first;
    const anchor = sameRow ? chipAnchor : null;
    const siblings = siblingRunIdsOf(row.chips, block.id!) ?? [];
    const from = anchor ? siblings.indexOf(anchor) : -1;
    const to = siblings.indexOf(block.id!);
    const ranging = event.shiftKey && from >= 0 && to >= 0;
    let picked = sameRow ? new Set(selectedChips.value) : new Set<string>();
    if (ranging) picked = new Set(siblings.slice(Math.min(from, to), Math.max(from, to) + 1));
    else if (!picked.delete(block.id!)) picked.add(block.id!);
    clearSelection();
    chipRow = row.first;
    chipAnchor = ranging ? anchor : block.id!;
    selectedChips.value = picked;
  };

  const clickChip = (row: PatternRow, block: BlockJson, event: MouseEvent, kind: "chip" | "repeat") => {
    if (hasModifier(event)) return pickChip(row, block, event);
    selectedChips.value = new Set();
    chipRow = row.first;
    chipAnchor = block.id!;
    if (kind === "chip") openChip(block, anchorOf(event));
    else openPanel("repeat", block.id!, anchorOf(event));
  };

  const mergeSelection = () => {
    if (edit((workspace) => mergeRuns(workspace, [...selectedChips.value]))) clearSelection();
    else hint.value = "Select adjacent stitches of the same type and color";
  };

  const wrapSelection = () => {
    const pickingRows = selectedRows.value.size > 0;
    const ids = pickingRows
      ? pattern.value.rows.filter((row) => selectedRows.value.has(row.first)).flatMap(rowBlockIds)
      : [...selectedChips.value];
    if (edit((workspace) => wrapInRepeat(workspace, ids))) clearSelection();
    else hint.value = pickingRows ? "Select adjacent rows" : "Select adjacent stitches";
  };

  return {
    selectedRows,
    selectedChips,
    hint,
    canMergeSelected,
    selectionCount,
    selectionUnit,
    startBlankPattern,
    clearSelection,
    clickRowLabel,
    clickChip,
    mergeSelection,
    wrapSelection,
  };
};
