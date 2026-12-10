import { reactive } from "vue";
import { useEventListener } from "@vueuse/core";
import type { BlockJson } from "@/blocks/workspaceJson";
import type { usePatternPopover } from "@/composables/usePatternPopover";
import type { PatternRow } from "@/knitting/pattern";

type ContextMenuTarget =
  | { kind: "chip"; block: BlockJson }
  | { kind: "repeat"; block: BlockJson }
  | { kind: "row"; row: PatternRow; index: number }
  | { kind: "castOn"; block: BlockJson };

export const usePatternContextMenu = (popover: ReturnType<typeof usePatternPopover>) => {
  const { panel } = popover;
  const contextMenu = reactive<{
    open: boolean;
    x: number;
    y: number;
    target: ContextMenuTarget | null;
  }>({ open: false, x: 0, y: 0, target: null });

  const closeContextMenu = () => {
    contextMenu.open = false;
    contextMenu.target = null;
  };

  const openContextMenu = (target: ContextMenuTarget, event: MouseEvent) => {
    panel.open = false;
    const menuW = 196;
    const menuH = 240;
    const x = Math.min(event.clientX, Math.max(8, window.innerWidth - menuW - 8));
    const y = Math.min(event.clientY, Math.max(8, window.innerHeight - menuH - 8));
    contextMenu.x = x;
    contextMenu.y = y;
    contextMenu.target = target;
    contextMenu.open = true;
  };

  useEventListener(window, "pointerdown", (event: PointerEvent) => {
    if (!contextMenu.open) return;
    if ((event.target as Element | null)?.closest("[data-context-menu]")) return;
    closeContextMenu();
  });

  useEventListener(window, "scroll", closeContextMenu, true);

  return {
    contextMenu,
    closeContextMenu,
    openContextMenu,
  };
};
