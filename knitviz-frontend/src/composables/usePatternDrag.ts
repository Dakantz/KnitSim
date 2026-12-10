import { ref } from "vue";
import { useEventListener } from "@vueuse/core";
import { type DraggableEvent, type UseDraggableOptions } from "vue-draggable-plus";
import type { usePatternEdits } from "@/composables/usePatternEdits";
import type { usePatternHoverLinks } from "@/composables/usePatternHoverLinks";
import type { usePatternPopover } from "@/composables/usePatternPopover";
import { insertSplittingBlock, moveBlock, moveRunToNewRow, replaceBlock, type Place } from "@/knitting/pattern";

export const usePatternDrag = (
  edits: ReturnType<typeof usePatternEdits>,
  popover: ReturnType<typeof usePatternPopover>,
  hoverLinks: ReturnType<typeof usePatternHoverLinks>,
) => {
  const { edit } = edits;
  const { panel } = popover;
  const { endHover } = hoverLinks;
  const draggingKind = ref<"run" | "group" | "row" | null>(null);
  const draggingId = ref<string | null>(null);
  const ctrlHeld = ref(false);
  const replaceTargetId = ref<string | null>(null);
  const splitRatio = ref(0.5);

  let dragHome: Node | null = null;

  const placeAmong = (list: HTMLElement, item: HTMLElement): Place | null => {
    const chips = [...list.children].filter((child): child is HTMLElement => child.matches("[data-kind]"));
    const index = chips.indexOf(item);
    if (chips[index - 1]) return { after: chips[index - 1].dataset.blockId! };
    if (chips[index + 1]) return { before: chips[index + 1].dataset.blockId! };
    const parentId = list.dataset.parentId;
    return parentId ? { into: parentId } : null;
  };

  const restoreDraggedNode = (from: HTMLElement, item: HTMLElement) => {
    if (dragHome && dragHome.parentNode === from) from.insertBefore(item, dragHome);
    else if (item.parentNode !== from) from.appendChild(item);
  };

  const updateCtrlTargetAt = (clientX: number, clientY: number) => {
    if (!draggingKind.value || !ctrlHeld.value) {
      replaceTargetId.value = null;
      return;
    }
    const elements = document.elementsFromPoint(clientX, clientY);
    for (const el of elements) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.closest(".sortable-fallback")) continue;
      const target = el.closest<HTMLElement>("[data-kind][data-block-id]");
      if (!target) continue;
      const targetId = target.dataset.blockId;
      const targetKind = target.dataset.kind;
      if (!targetId || targetId === draggingId.value) continue;
      if (
        (draggingKind.value === "run" || draggingKind.value === "group") &&
        (targetKind === "run" || targetKind === "group")
      ) {
        const rect = target.getBoundingClientRect();
        splitRatio.value = rect.width > 0 ? Math.min(0.95, Math.max(0.05, (clientX - rect.left) / rect.width)) : 0.5;
        replaceTargetId.value = targetId;
        return;
      }
      if (draggingKind.value === "row" && targetKind === "row") {
        replaceTargetId.value = targetId;
        return;
      }
    }
    replaceTargetId.value = null;
  };

  useEventListener(window, "keydown", (event: KeyboardEvent) => {
    if (event.key === "Control") ctrlHeld.value = true;
  });
  useEventListener(window, "keyup", (event: KeyboardEvent) => {
    if (event.key === "Control") {
      ctrlHeld.value = false;
      replaceTargetId.value = null;
    }
  });
  useEventListener(window, "pointermove", (event: PointerEvent) => {
    if (!draggingKind.value) return;
    ctrlHeld.value = event.ctrlKey;
    updateCtrlTargetAt(event.clientX, event.clientY);
  });
  useEventListener(window, "dragover", (event: DragEvent) => {
    if (!draggingKind.value) return;
    ctrlHeld.value = event.ctrlKey;
    updateCtrlTargetAt(event.clientX, event.clientY);
  });
  useEventListener(window, "blur", () => {
    ctrlHeld.value = false;
    replaceTargetId.value = null;
  });

  const startDrag = ({ item }: DraggableEvent) => {
    dragHome = item.nextSibling;
    draggingKind.value = (item.dataset.kind as "run" | "group" | "row") ?? null;
    draggingId.value = item.dataset.blockId ?? null;
    replaceTargetId.value = null;
    splitRatio.value = 0.5;
    panel.open = false;
    endHover();
  };

  const handleSortableMove = (evt: { related?: HTMLElement | null }, originalEvent?: Event) => {
    const pointer = originalEvent as MouseEvent | DragEvent | undefined;
    const ctrl = Boolean(pointer?.ctrlKey) || ctrlHeld.value;
    ctrlHeld.value = ctrl;
    if (!ctrl) {
      replaceTargetId.value = null;
      return true;
    }
    if (pointer && typeof pointer.clientX === "number" && typeof pointer.clientY === "number") {
      updateCtrlTargetAt(pointer.clientX, pointer.clientY);
    }
    return false;
  };

  const dragOverRowReplace = (targetId: string | null, event: DragEvent) => {
    if (draggingKind.value !== "row" || !targetId || targetId === draggingId.value) return;
    const ctrl = event.ctrlKey || ctrlHeld.value;
    if (!ctrl) {
      if (replaceTargetId.value === targetId) replaceTargetId.value = null;
      return;
    }
    event.preventDefault();
    replaceTargetId.value = targetId;
  };

  const dropChip = (event: DraggableEvent) => {
    const { item, from, to, oldDraggableIndex, newDraggableIndex } = event;
    const id = item.dataset.blockId;
    const kind = item.dataset.kind;
    const nativeEvent = (event as DraggableEvent & { originalEvent?: MouseEvent | DragEvent }).originalEvent;
    const ctrl = Boolean(nativeEvent?.ctrlKey) || ctrlHeld.value;
    const targetId = replaceTargetId.value;
    const ratio = splitRatio.value;
    const ontoRowGap = "rowGap" in to.dataset;
    const place: Place | null = ontoRowGap && to.dataset.place ? JSON.parse(to.dataset.place) : placeAmong(to, item);
    restoreDraggedNode(from, item);
    dragHome = null;
    draggingKind.value = null;
    draggingId.value = null;
    replaceTargetId.value = null;
    if (!id) return;
    if (ctrl && targetId && targetId !== id) {
      if (kind === "run" || kind === "group") {
        edit((workspace) => insertSplittingBlock(workspace, id, targetId, ratio));
      } else {
        edit((workspace) => replaceBlock(workspace, id, targetId));
      }
      return;
    }
    if (!place || (from === to && oldDraggableIndex === newDraggableIndex)) return;
    const newRow = ontoRowGap && (kind === "run" || kind === "group");
    edit((workspace) => (newRow ? moveRunToNewRow(workspace, id, place) : moveBlock(workspace, id, place)));
  };

  const takesKinds =
    (...kinds: string[]) =>
    (_to: unknown, _from: unknown, dragEl: HTMLElement) =>
      kinds.includes(dragEl.dataset.kind ?? "");

  const chipDrag: UseDraggableOptions<unknown> = {
    draggable: "[data-kind]",
    group: { name: "pattern", put: takesKinds("run", "group") },
    onStart: startDrag,
    onMove: handleSortableMove,
    onEnd: dropChip,
  };

  const rowGapDrag: UseDraggableOptions<unknown> = {
    ...chipDrag,
    group: { name: "pattern", pull: false, put: takesKinds("run", "group", "row") },
    sort: false,
  };

  const rowHandleDrag: UseDraggableOptions<unknown> = {
    ...chipDrag,
    group: { name: "pattern", pull: true, put: false },
    sort: false,
    revertOnSpill: true,
    setData: (dataTransfer, dragEl) => dataTransfer.setDragImage(dragEl.closest<HTMLElement>("[data-ghost]") ?? dragEl, 0, 0),
  };

  return {
    draggingKind,
    ctrlHeld,
    replaceTargetId,
    splitRatio,
    dragOverRowReplace,
    chipDrag,
    rowGapDrag,
    rowHandleDrag,
  };
};
