import { ref, toRaw } from "vue";
import type { BlockJson, WorkspaceJson } from "@/blocks/workspaceJson";
import type { usePatternView } from "@/composables/usePatternView";
import {
  createCastOn,
  DEFAULT_YARN_COLOUR,
  insertBlock,
  setField as setBlockField,
  setRunType,
  stitchRun,
  type PatternRow,
  type Place,
} from "@/knitting/pattern";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

export const usePatternEdits = (view: ReturnType<typeof usePatternView>) => {
  const store = useGlobalEditorStore();
  const { pattern, castOnStitches, castOnColour, rowGaps } = view;
  const numberInputKey = ref(0);

  const edit = (change: (workspace: WorkspaceJson) => WorkspaceJson | null) => {
    const current = toRaw(store.state.workspace);
    const next = change(current);
    if (next && JSON.stringify(next) !== JSON.stringify(current)) store.setWorkspace(next);
    return next !== null;
  };

  const setField = (id: string, field: string, value: string | number) => {
    const ok = edit((workspace) => setBlockField(workspace, id, field, value));
    if (!ok) numberInputKey.value += 1;
    return ok;
  };

  const stepField = (id: string, field: "STITCHES" | "TIMES", current: number, delta: number, max: number) => {
    const next = Math.min(max, Math.max(1, Math.floor(current) + delta));
    if (next !== current) setField(id, field, next);
  };

  const setType = (id: string, type: string) => edit((workspace) => setRunType(workspace, id, type));

  const inputValue = (event: Event) => (event.target as HTMLInputElement).value;

  const rowBlockIds = (row: PatternRow) => {
    if (row.rowId) return [row.rowId];
    const chipIds = row.chips.map((chip) => chip.block.id!);
    return chipIds.includes(row.last) ? chipIds : [...chipIds, row.last];
  };

  const lastRowColour = (row?: PatternRow) => {
    const lastChip = row?.chips[row.chips.length - 1];
    const inner = lastChip?.chips?.[lastChip.chips.length - 1] ?? lastChip;
    return String(inner?.block.fields?.COLOR ?? castOnColour.value);
  };

  const insertRow = (gapIndex: number, place: Place) => {
    const previous = pattern.value.rows[gapIndex - 1];
    const lastCount = previous?.counts[previous.counts.length - 1]?.count;
    const stitches = lastCount ?? (castOnStitches.value || 20);
    const colour = lastRowColour(previous);
    const row: BlockJson = {
      type: "knit_row",
      id: crypto.randomUUID(),
      inputs: { DO: { block: stitchRun("knit_knit_color", stitches, colour) } },
    };
    edit((workspace) => insertBlock(workspace, place, row));
  };

  const appendRowAtEnd = () => {
    const zones = rowGaps.value[pattern.value.rows.length];
    const outer = zones?.find((zone) => zone.depth === 0) ?? zones?.[0];
    if (outer) insertRow(pattern.value.rows.length, outer.place);
  };

  const addMissingCastOn = () => {
    edit((workspace) => createCastOn(workspace, 20, "FLAT", DEFAULT_YARN_COLOUR));
  };

  return {
    numberInputKey,
    edit,
    setField,
    stepField,
    setType,
    inputValue,
    rowBlockIds,
    insertRow,
    appendRowAtEnd,
    addMissingCastOn,
  };
};
