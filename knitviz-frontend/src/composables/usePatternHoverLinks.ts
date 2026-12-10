import { ref, watch } from "vue";
import type { usePatternView } from "@/composables/usePatternView";
import type { PatternRow } from "@/knitting/pattern";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

export const usePatternHoverLinks = (view: ReturnType<typeof usePatternView>) => {
  const store = useGlobalEditorStore();
  const { passesOf } = view;
  const hoveredPassBadge = ref<{ id: string; pass: number; total: number } | null>(null);

  let hoveredRepeat: { id: string; revision: number; passes: number[][] } | null = null;

  watch(
    () => store.state.revision,
    () => {
      hoveredRepeat = null;
    },
  );

  const showHover = (all: number[], strong: number[] = [], blockId: string | null = null) => {
    store.ui.hoveredStitchIds = all;
    store.ui.hoveredPassIds = strong;
    store.ui.hoveredBlockId = blockId;
    store.ui.hoverSource = "pattern";
  };

  const endHover = () => {
    hoveredRepeat = null;
    hoveredPassBadge.value = null;
    store.ui.hoveredStitchIds = [];
    store.ui.hoveredPassIds = [];
    store.ui.hoveredBlockId = null;
    if (store.ui.hoverSource === "pattern") store.ui.hoverSource = null;
  };

  const enterBlock = (id: string) => showHover(passesOf(id).flat(), [], id);

  const enterRow = (row: PatternRow) => {
    const ids = row.rowId ? passesOf(row.rowId).flat() : row.chips.flatMap((chip) => passesOf(chip.block.id!).flat());
    showHover(ids, [], row.rowId ?? row.first);
  };

  const hoverPass = (id: string, event: PointerEvent, vertical: boolean) => {
    if (hoveredRepeat?.id !== id || hoveredRepeat.revision !== store.state.revision)
      hoveredRepeat = { id, revision: store.state.revision, passes: passesOf(id) };
    const { passes } = hoveredRepeat;
    if (!passes.length) return;
    const box = (event.currentTarget as Element).getBoundingClientRect();
    const size = vertical ? box.height : box.width;
    const offset = size > 0 ? (vertical ? (event.clientY - box.top) / size : (event.clientX - box.left) / size) : 0;
    const band = Math.min(passes.length - 1, Math.max(0, Math.floor(offset * passes.length)));
    hoveredPassBadge.value = { id, pass: band + 1, total: passes.length };
    showHover(passes.flat(), passes[band] ?? [], id);
  };

  return {
    hoveredPassBadge,
    endHover,
    enterBlock,
    enterRow,
    hoverPass,
  };
};
