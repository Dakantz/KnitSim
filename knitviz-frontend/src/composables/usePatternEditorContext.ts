import { inject, provide, type InjectionKey } from "vue";
import { usePatternContextMenu } from "@/composables/usePatternContextMenu";
import { usePatternDrag } from "@/composables/usePatternDrag";
import { usePatternEdits } from "@/composables/usePatternEdits";
import { usePatternHoverLinks } from "@/composables/usePatternHoverLinks";
import { usePatternPopover } from "@/composables/usePatternPopover";
import { usePatternSelection } from "@/composables/usePatternSelection";
import { usePatternView } from "@/composables/usePatternView";

export type PatternEditorContext = {
  view: ReturnType<typeof usePatternView>;
  edits: ReturnType<typeof usePatternEdits>;
  popover: ReturnType<typeof usePatternPopover>;
  hoverLinks: ReturnType<typeof usePatternHoverLinks>;
  menu: ReturnType<typeof usePatternContextMenu>;
  selection: ReturnType<typeof usePatternSelection>;
  drag: ReturnType<typeof usePatternDrag>;
};

const PATTERN_EDITOR_KEY: InjectionKey<PatternEditorContext> = Symbol("pattern-editor");

export const providePatternEditorContext = (): PatternEditorContext => {
  const view = usePatternView();
  const edits = usePatternEdits(view);
  const popover = usePatternPopover(view, edits);
  const hoverLinks = usePatternHoverLinks(view);
  const menu = usePatternContextMenu(popover);
  const selection = usePatternSelection(view, edits, popover);
  const drag = usePatternDrag(edits, popover, hoverLinks);
  const context: PatternEditorContext = { view, edits, popover, hoverLinks, menu, selection, drag };
  provide(PATTERN_EDITOR_KEY, context);
  return context;
};

export const usePatternEditorContext = (): PatternEditorContext => {
  const context = inject(PATTERN_EDITOR_KEY);
  if (!context) {
    throw new Error("usePatternEditorContext must be called inside PatternEditor");
  }
  return context;
};
