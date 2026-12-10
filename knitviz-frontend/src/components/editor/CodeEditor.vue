<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { Check, Copy, Play, RotateCcw } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

const SNIPPETS: [label: string, code: string][] = [
  ["knit", "this.knit(4);\n"],
  ["purl", "this.purl(4);\n"],
  ["yo", "this.yo(1);\n"],
  ["k2tog", "this.k2tog(1);\n"],
  ["ssk", "this.ssk(1);\n"],
  ["m1", "this.m1(1);\n"],
  ["end_row", "this.end_row();\n"],
  ["repeat", "this.repeat(3, () => {\n  this.knit(4);\n  this.end_row();\n});\n"],
  ["color", 'this.color("#3366ff");\n'],
];

const emit = defineEmits<{ "viewport-change": [] }>();
const store = useGlobalEditorStore();
const { t } = useI18n();
const editorDiv = ref<HTMLDivElement | null>(null);
const copied = ref(false);
let view: EditorView | null = null;
let resizeObserver: ResizeObserver | null = null;
let syncingFromStore = false;
let copiedTimer: number | undefined;

const activeSpans = () => store.state.displayCode.spans ?? store.state.displayCode.regions;

const isCustom = computed(() => store.state.codeOverride !== null);

const syncDoc = (nextText: string) => {
  if (!view) return;
  const current = view.state.doc.toString();
  if (current === nextText) return;
  syncingFromStore = true;
  try {
    view.dispatch({
      changes: { from: 0, to: current.length, insert: nextText },
      annotations: Transaction.addToHistory.of(false),
    });
  } finally {
    syncingFromStore = false;
  }
};

const runNow = () => {
  if (!view) return;
  store.setCustomCode(view.state.doc.toString(), true);
};

const resetToMain = () => {
  store.clearCustomCode();
  syncDoc(store.state.displayCode.text);
};

const insertSnippet = (snippet: string) => {
  if (!view) return;
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: snippet },
    selection: { anchor: from + snippet.length },
  });
  view.focus();
};

const copyCode = async () => {
  if (!view) return;
  try {
    await navigator.clipboard.writeText(view.state.doc.toString());
    copied.value = true;
    window.clearTimeout(copiedTimer);
    copiedTimer = window.setTimeout(() => (copied.value = false), 1500);
  } catch {}
};

onMounted(() => {
  const runShortcut = keymap.of([
    {
      key: "Mod-Enter",
      run: () => {
        runNow();
        return true;
      },
    },
  ]);

  view = new EditorView({
    parent: editorDiv.value!,
    state: EditorState.create({
      doc: store.state.codeOverride ?? store.state.displayCode.text,
      extensions: [
        basicSetup,
        javascript(),
        runShortcut,
        EditorView.domEventHandlers({
          mousedown(event, editorView) {
            if (store.state.codeOverride !== null) return false;
            const pos = editorView.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos === null) return false;
            const spans = activeSpans();
            const region = [...spans].reverse().find((item) => pos >= item.from && pos <= item.to);
            if (!region) {
              if (store.ui.selectionSource === "code") store.clearSelection();
              return false;
            }
            const line = editorView.state.doc.lineAt(pos).number;
            store.select({
              source: "code",
              blockId: region.blockId,
              stitchIds: store.index.nodesOf(region.blockId),
              label: `Code · L${line}`,
              toggle: true,
            });
            return false;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.geometryChanged || update.viewportChanged) emit("viewport-change");
          if (!update.docChanged || syncingFromStore) return;
          store.setCustomCode(update.state.doc.toString());
        }),
      ],
    }),
  });

  resizeObserver = new ResizeObserver(() => {
    if (!view || !editorDiv.value) return;
    if (editorDiv.value.clientWidth === 0 || editorDiv.value.clientHeight === 0) return;
    view.requestMeasure();
    if (store.ui.selectedBlockId) revealSelection();
    window.requestAnimationFrame(() => emit("viewport-change"));
  });
  resizeObserver.observe(editorDiv.value!);
});

onBeforeUnmount(() => {
  window.clearTimeout(copiedTimer);
  resizeObserver?.disconnect();
  resizeObserver = null;
  view?.destroy();
  view = null;
});

watch(
  () => [store.state.displayCode.text, store.state.codeOverride] as const,
  ([generated, override]) => {
    if (override === null) syncDoc(generated);
  },
);
const getBlockRect = (blockId: string): DOMRect | null => {
  if (!view || !editorDiv.value || store.state.codeOverride !== null) return null;
  const region = activeSpans().find((item) => item.blockId === blockId);
  if (!region) return null;
  const doc = view.state.doc;
  const fromPos = Math.min(region.from, doc.length);
  const toPos = Math.min(Math.max(region.to, fromPos), doc.length);
  const firstLine = doc.lineAt(fromPos);
  const lastLine = doc.lineAt(toPos);
  const host = editorDiv.value.getBoundingClientRect();

  let minLeft = Infinity;
  let maxRight = -Infinity;
  let minTop = Infinity;
  let maxBottom = -Infinity;

  for (let lineNo = firstLine.number; lineNo <= lastLine.number; lineNo++) {
    const line = doc.line(lineNo);
    const trimmedOffset = line.text.search(/\S/);
    const startPos = trimmedOffset >= 0 ? line.from + trimmedOffset : line.from;
    const startCoords = view.coordsAtPos(startPos);
    const endCoords = view.coordsAtPos(line.to) ?? startCoords;
    if (!startCoords || !endCoords) continue;
    minLeft = Math.min(minLeft, startCoords.left, endCoords.left);
    maxRight = Math.max(maxRight, startCoords.right, endCoords.right);
    minTop = Math.min(minTop, startCoords.top, endCoords.top);
    maxBottom = Math.max(maxBottom, startCoords.bottom, endCoords.bottom);
  }

  if (!Number.isFinite(minTop) || maxBottom < host.top || minTop > host.bottom) return null;
  const left = Math.max(minLeft, host.left);
  const right = Math.min(maxRight + 4, host.right);
  const top = Math.max(minTop, host.top);
  const bottom = Math.min(maxBottom, host.bottom);
  if (right <= left || bottom <= top) return null;
  return new DOMRect(left, top, Math.max(12, right - left), Math.max(14, bottom - top));
};

const revealSelection = () => {
  const blockId = store.ui.selectedBlockId;
  if (!view || !blockId || store.state.codeOverride !== null) return;
  if (!editorDiv.value || editorDiv.value.offsetParent === null) return;
  const region = activeSpans().find((item) => item.blockId === blockId);
  if (!region) return;
  const from = Math.min(region.from, view.state.doc.length);
  const to = Math.min(Math.max(region.to, from), view.state.doc.length);
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from, { y: "center" }),
  });
  window.requestAnimationFrame(() => emit("viewport-change"));
};

watch(
  () => [store.ui.selectedBlockId, store.ui.selectionSource] as const,
  ([blockId, source]) => {
    if (!blockId || source === "code") return;
    revealSelection();
  },
);

defineExpose({ getBlockRect, revealSelection });
</script>

<template>
  <section class="flex h-full min-h-0 flex-col gap-2 rounded-md border bg-background p-2.5 text-xs">
    <header class="flex flex-wrap items-center gap-2 border-b pb-2">
      <span
        class="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-medium"
        :class="
          isCustom
            ? 'border-amber-300 bg-amber-50 text-amber-950'
            : 'border-border bg-muted/60 text-muted-foreground'
        "
      >
        <span class="size-1.5 rounded-full" :class="isCustom ? 'bg-amber-500' : 'bg-emerald-500'" />
        {{ isCustom ? t("code.custom") : t("code.synced") }}
      </span>
      <span class="text-muted-foreground">{{ t("code.previewOnly") }}</span>
      <div class="ml-auto flex items-center gap-1.5">
        <Button v-if="isCustom" size="xs" variant="outline" class="h-7 gap-1 text-xs" @click="resetToMain">
          <RotateCcw class="size-3" />
          {{ t("code.reset") }}
        </Button>
        <Button size="xs" variant="outline" class="h-7 gap-1 text-xs" title="Ctrl+Enter" @click="runNow">
          <Play class="size-3" />
          {{ t("code.run") }}
        </Button>
        <Button size="xs" variant="ghost" class="h-7 gap-1 text-xs" @click="copyCode">
          <Check v-if="copied" class="size-3 text-emerald-600" />
          <Copy v-else class="size-3" />
          {{ copied ? t("code.copied") : t("code.copy") }}
        </Button>
      </div>
    </header>

    <div class="flex flex-wrap items-center gap-1">
      <span class="mr-1 text-[11px] text-muted-foreground">{{ t("code.insert") }}</span>
      <button
        v-for="[label, snippet] in SNIPPETS"
        :key="label"
        type="button"
        class="h-6 cursor-pointer rounded border bg-muted/40 px-1.5 font-mono text-[11px] text-foreground transition-colors hover:border-foreground/40 hover:bg-accent"
        @click="insertSnippet(snippet)"
      >{{ label }}</button>
    </div>

    <div ref="editorDiv" class="code-view min-h-0 flex-1 overflow-auto rounded-md border"></div>
  </section>
</template>

<style scoped>
.code-view :deep(.cm-editor) {
  height: 100%;
}
</style>
