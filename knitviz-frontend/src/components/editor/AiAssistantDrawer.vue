<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, toRaw, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { AlertCircle, ArrowUp, FileText, Loader2, RotateCcw, Sparkles, Square, Undo2, X } from "@lucide/vue";
import type { WorkspaceJson } from "@/blocks/workspaceJson";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { applyAgentAction, type StudioActionContext } from "@/knitting/agentActions";
import {
  buildAgentContext,
  type AgentToolStep,
  type AgentUiAction,
  type VisualsPatch,
} from "@/knitting/llmPattern";
import {
  BACKEND_URL,
  BackendApiError,
  createChatSession,
  deleteChatSession,
  sendChatTurn,
} from "@/services/backendApi";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

type ActionReceipt = {
  label: string;
  swatch?: string;
};

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  receipts?: ActionReceipt[];
  mutated?: boolean;
};

const props = defineProps<{
  open: boolean;
  importSignal: number;
}>();

const emit = defineEmits<{
  close: [];
  "focus-view": [view: string, row?: number];
  undo: [];
  redo: [];
  "control-simulation": [action: "start" | "stop"];
  "set-visuals": [patch: VisualsPatch];
  "open-export": [];
  "activity-change": [state: { busy: boolean; unread: boolean }];
}>();

const store = useGlobalEditorStore();
const { t } = useI18n();

const sessionId = ref<string | null>(null);
const messages = ref<ChatMessage[]>([]);
const draftInput = ref("");
const importHint = ref(false);
const loading = ref(false);
const unread = ref(false);
const errorText = ref("");
const feedRef = ref<HTMLDivElement | null>(null);
const composerRef = ref<HTMLTextAreaElement | null>(null);
let controller: AbortController | null = null;
let chatRunId = 0;

const MAX_INPUT_CHARS = 12_000;
const showCharCount = computed(() => draftInput.value.length > MAX_INPUT_CHARS * 0.75);
const inputTooLong = computed(() => draftInput.value.length > MAX_INPUT_CHARS);
const canSend = computed(() => Boolean(draftInput.value.trim()) && !loading.value && !inputTooLong.value && Boolean(BACKEND_URL));

const starterPrompts = computed(() => [
  t("ai.prompt1"),
  t("ai.prompt2"),
  t("ai.prompt3"),
]);

const emitActivity = () => {
  emit("activity-change", { busy: loading.value, unread: unread.value });
};

const scrollFeedToBottom = async () => {
  await nextTick();
  if (feedRef.value) {
    feedRef.value.scrollTop = feedRef.value.scrollHeight;
  }
};

const resizeComposer = () => {
  const el = composerRef.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
};

const focusComposer = async () => {
  await nextTick();
  composerRef.value?.focus();
};

const activateImportMode = async () => {
  importHint.value = true;
  await focusComposer();
};

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      unread.value = false;
      emitActivity();
      void focusComposer();
      void scrollFeedToBottom();
    }
  },
);

watch(
  () => props.importSignal,
  (sig) => {
    if (sig > 0) {
      void activateImportMode();
    }
  },
);

watch(draftInput, () => {
  void nextTick(resizeComposer);
});

const actionContext = (): StudioActionContext => ({
  getWorkspace: () => toRaw(store.state.workspace),
  setWorkspace: (ws: WorkspaceJson) => store.setWorkspace(ws),
  paintChart: (changes) => store.paintChart(changes),
  focusView: (view, row) => emit("focus-view", view, row),
  undo: () => emit("undo"),
  redo: () => emit("redo"),
  revertValid: () => store.revertToLastValid(),
  controlSimulation: (action) => emit("control-simulation", action),
  setVisuals: (patch) => emit("set-visuals", patch),
  openExport: () => emit("open-export"),
});

const buildReceipts = (actions: AgentUiAction[], steps: AgentToolStep[]): ActionReceipt[] => {
  const receipts: ActionReceipt[] = [];
  for (const action of actions) {
    if (action.type === "set_pattern") {
      const mode = action.pattern.mode === "ROUND" ? t("ai.modeRound") : t("ai.modeFlat");
      const sections = action.pattern.sections.length;
      receipts.push({
        label: t("ai.receiptPattern", {
          stitches: action.pattern.cast_on,
          mode,
          sections,
        }),
        swatch: action.pattern.color,
      });
    } else if (action.type === "load_sample") {
      receipts.push({ label: t("ai.receiptSample", { name: action.name }) });
    } else if (action.type === "set_color") {
      if (action.changes?.length) {
        for (const change of action.changes.slice(0, 4)) {
          receipts.push({
            label: t("ai.receiptRowColor", { row: change.row }),
            swatch: change.color,
          });
        }
      } else if (action.color) {
        receipts.push({
          label: action.row ? t("ai.receiptRowColor", { row: action.row }) : t("ai.receiptAllColor"),
          swatch: action.color,
        });
      }
    } else if (action.type === "add_row") {
      receipts.push({
        label: t("ai.receiptAddRow", { count: action.repeat_times ?? 1 }),
        swatch: action.color ?? undefined,
      });
    } else if (action.type === "remove_row") {
      receipts.push({ label: t("ai.receiptRemoveRow", { row: action.row }) });
    } else if (action.type === "duplicate_row") {
      receipts.push({ label: t("ai.receiptDuplicateRow", { row: action.row }) });
    } else if (action.type === "fix_pattern") {
      receipts.push({ label: t("ai.receiptFixPattern") });
    } else if (action.type === "set_cast_on") {
      receipts.push({
        label: t("ai.receiptCastOn"),
        swatch: action.color,
      });
    } else if (action.type === "paint_uv") {
      receipts.push({ label: t("ai.receiptPaintUv", { count: Object.keys(action.changes).length }) });
    }
  }
  if (receipts.length === 0) {
    const extracted = steps.find((s) => s.tool === "extract_pattern" && s.result?.ok);
    if (extracted) {
      receipts.push({ label: t("ai.receiptExtracted") });
    }
  }
  return receipts;
};

const formatError = (error: unknown): string => {
  if (error instanceof BackendApiError) {
    switch (error.code) {
      case "unconfigured":
        return t("ai.errUnconfigured");
      case "offline":
        return t("ai.errOffline");
      case "rate_limited":
        return error.retryAfterSeconds > 0
          ? t("ai.errRateLimitedWait", { seconds: error.retryAfterSeconds })
          : t("ai.errRateLimited");
      case "turn_limit":
        return t("ai.errTurnLimit");
      case "busy":
        return t("ai.errBusy");
      case "too_large":
        return t("ai.errTooLarge");
      case "unavailable":
        return t("ai.errUnavailable");
      default:
        return error.message || t("ai.errGeneric");
    }
  }
  return error instanceof Error ? error.message : t("ai.errGeneric");
};

const send = async () => {
  const text = draftInput.value.trim();
  if (!text || loading.value || inputTooLong.value) return;

  const myRun = ++chatRunId;
  const myController = new AbortController();
  controller = myController;
  const signal = myController.signal;

  errorText.value = "";
  importHint.value = false;
  loading.value = true;
  emitActivity();

  messages.value.push({ id: crypto.randomUUID(), role: "user", text });
  draftInput.value = "";
  void nextTick(resizeComposer);
  void scrollFeedToBottom();

  try {
    if (!sessionId.value) {
      const created = await createChatSession(signal);
      if (chatRunId !== myRun || signal.aborted) return;
      sessionId.value = created.session_id;
    }
    const activeSessionId = sessionId.value;
    const context = buildAgentContext(toRaw(store.state.workspace), store.state.graph);

    let response;
    try {
      response = await sendChatTurn(activeSessionId, text, context, signal);
    } catch (error) {
      if (chatRunId !== myRun || signal.aborted) return;
      // Session may have expired (TTL/LRU eviction); create a fresh session once and retry seamlessly.
      if (!(error instanceof BackendApiError) || error.code !== "not_found") throw error;
      const recreated = await createChatSession(signal);
      if (chatRunId !== myRun || signal.aborted) return;
      sessionId.value = recreated.session_id;
      response = await sendChatTurn(recreated.session_id, text, context, signal);
    }

    if (chatRunId !== myRun || signal.aborted) return;

    const ctx = actionContext();
    let mutated = false;
    for (const action of response.ui_actions) {
      if (applyAgentAction(ctx, action)) mutated = true;
    }

    const receipts = buildReceipts(response.ui_actions, response.steps);
    messages.value.push({
      id: crypto.randomUUID(),
      role: "assistant",
      text: response.reply || t("ai.doneFallback"),
      receipts: receipts.length > 0 ? receipts : undefined,
      mutated,
    });
    if (!props.open) {
      unread.value = true;
    }
    void scrollFeedToBottom();
  } catch (error) {
    if (chatRunId !== myRun || signal.aborted || (error as Error)?.name === "AbortError") return;
    errorText.value = formatError(error);
  } finally {
    if (controller === myController) {
      loading.value = false;
      controller = null;
      emitActivity();
    }
  }
};

const stop = () => {
  chatRunId += 1;
  const active = controller;
  controller = null;
  loading.value = false;
  active?.abort();
  emitActivity();
};

const resetConversation = () => {
  chatRunId += 1;
  const active = controller;
  controller = null;
  loading.value = false;
  active?.abort();
  if (sessionId.value) {
    void deleteChatSession(sessionId.value);
    sessionId.value = null;
  }
  messages.value = [];
  errorText.value = "";
  importHint.value = false;
  unread.value = false;
  emitActivity();
  void focusComposer();
};

onUnmounted(() => {
  controller?.abort();
  controller = null;
});

const pickStarter = (promptText: string) => {
  draftInput.value = promptText;
  void send();
};

const onComposerKeydown = (event: KeyboardEvent) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void send();
  }
};

useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (props.open && event.key === "Escape") {
    emit("close");
  }
});
</script>

<template>
  <aside
    :inert="!open"
    :aria-hidden="!open"
    role="complementary"
    :aria-label="t('ai.title')"
    class="ai-drawer absolute inset-y-2 end-2 z-30 flex w-[min(400px,calc(100%-1rem))] flex-col overflow-hidden rounded-xl border border-transparent bg-background text-xs text-foreground shadow-[0_0_0_1px_oklch(0_0_0/0.08),0_14px_36px_-10px_oklch(0_0_0/0.16)] transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
    :class="open ? 'pointer-events-auto translate-x-0 opacity-100' : 'pointer-events-none translate-x-4 opacity-0 rtl:-translate-x-4'"
  >
    <header class="flex shrink-0 items-center justify-between gap-2 border-b px-3.5 py-2.5">
      <div class="flex min-w-0 items-center gap-2">
        <Sparkles class="size-4 shrink-0 text-amber-600" />
        <h2 class="truncate text-sm font-semibold tracking-[-0.01em]">{{ t("ai.title") }}</h2>
        <span
          v-if="loading"
          class="size-2 shrink-0 rounded-full bg-amber-500 animate-pulse motion-reduce:animate-none"
          aria-hidden="true"
        />
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <Button
          v-if="messages.length > 0 || errorText"
          variant="ghost"
          size="icon-xs"
          :title="t('ai.newChat')"
          :aria-label="t('ai.newChat')"
          @click="resetConversation"
        >
          <RotateCcw class="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          :title="t('ai.close')"
          :aria-label="t('ai.close')"
          @click="emit('close')"
        >
          <X class="size-4" />
        </Button>
      </div>
    </header>

    <div
      ref="feedRef"
      class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-3.5 py-3"
    >
      <div v-if="messages.length === 0" class="my-auto flex flex-col gap-4 py-2">
        <div class="flex flex-col gap-1.5">
          <p class="text-[13px] font-medium text-foreground">{{ t("ai.emptyHeading") }}</p>
          <p class="text-xs leading-relaxed text-muted-foreground">{{ t("ai.emptyBody") }}</p>
        </div>

        <button
          type="button"
          class="flex items-start gap-2.5 rounded-lg border bg-muted/35 p-2.5 text-start transition-colors hover:bg-muted/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          @click="activateImportMode"
        >
          <FileText class="mt-0.5 size-4 shrink-0 text-amber-600" />
          <span class="flex min-w-0 flex-col gap-0.5">
            <span class="font-medium text-foreground">{{ t("ai.importCardTitle") }}</span>
            <span class="text-[11px] leading-snug text-muted-foreground">{{ t("ai.importCardDesc") }}</span>
          </span>
        </button>

        <div class="flex flex-col gap-1.5">
          <span class="text-[11px] font-medium text-muted-foreground">{{ t("ai.tryHeading") }}</span>
          <div class="flex flex-col gap-1.5">
            <button
              v-for="promptText in starterPrompts"
              :key="promptText"
              type="button"
              class="rounded-lg border bg-background px-2.5 py-2 text-start text-xs text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              :disabled="!BACKEND_URL || loading"
              @click="pickStarter(promptText)"
            >
              {{ promptText }}
            </button>
          </div>
        </div>
      </div>

      <template v-else>
        <div
          v-for="entry in messages"
          :key="entry.id"
          class="flex flex-col gap-1.5"
          :class="entry.role === 'user' ? 'items-end' : 'items-start'"
        >
          <div
            class="max-w-[90%] rounded-lg px-3 py-2 text-[13px] leading-relaxed whitespace-pre-wrap break-words"
            :class="
              entry.role === 'user'
                ? 'bg-primary text-primary-foreground'
                : 'border bg-muted/35 text-foreground'
            "
          >
            {{ entry.text }}
          </div>

          <div
            v-if="entry.receipts?.length || entry.mutated"
            class="flex max-w-[92%] flex-wrap items-center gap-1.5 rounded-lg border bg-background px-2 py-1.5"
          >
            <span
              v-for="(receipt, idx) in entry.receipts"
              :key="idx"
              class="inline-flex items-center gap-1.5 rounded-md bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground tabular-nums"
            >
              <span
                v-if="receipt.swatch"
                class="size-2.5 shrink-0 rounded-full border border-black/15"
                :style="{ backgroundColor: receipt.swatch }"
              />
              <span>{{ receipt.label }}</span>
            </span>
            <button
              v-if="entry.mutated"
              type="button"
              class="ms-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              @click="emit('undo')"
            >
              <Undo2 class="size-3" />
              <span>{{ t("ai.undoChange") }}</span>
            </button>
          </div>
        </div>
      </template>

      <div
        v-if="loading"
        role="status"
        aria-live="polite"
        class="inline-flex items-center gap-2 self-start rounded-lg border bg-muted/35 px-3 py-2 text-xs text-muted-foreground"
      >
        <Loader2 class="size-3.5 animate-spin motion-reduce:animate-none" />
        <span>{{ t("ai.thinking") }}</span>
      </div>
    </div>

    <div class="flex shrink-0 flex-col gap-2 border-t bg-muted/20 p-2.5">
      <div
        v-if="!BACKEND_URL"
        role="status"
        class="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-950"
      >
        <AlertCircle class="mt-0.5 size-3.5 shrink-0" />
        <span>{{ t("ai.errUnconfigured") }}</span>
      </div>

      <div
        v-else-if="errorText"
        role="alert"
        class="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-2.5 py-2 text-[11px] text-red-900"
      >
        <AlertCircle class="mt-0.5 size-3.5 shrink-0" />
        <span>{{ errorText }}</span>
      </div>

      <div
        v-if="importHint"
        class="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-950"
      >
        <span>{{ t("ai.importHint") }}</span>
        <button
          type="button"
          class="shrink-0 text-amber-800 hover:text-amber-950"
          :aria-label="t('ai.close')"
          @click="importHint = false"
        >
          <X class="size-3" />
        </button>
      </div>

      <form class="flex items-end gap-2" @submit.prevent="send">
        <div class="relative flex min-w-0 flex-1 flex-col">
          <textarea
            ref="composerRef"
            v-model="draftInput"
            rows="1"
            :placeholder="importHint ? t('ai.placeholderImport') : t('ai.placeholder')"
            :disabled="!BACKEND_URL"
            :aria-label="t('ai.placeholder')"
            class="max-h-44 min-h-9 w-full resize-none rounded-lg border border-input bg-background px-2.5 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50"
            @keydown="onComposerKeydown"
          />
          <span
            v-if="showCharCount"
            class="mt-1 self-end text-[10px] tabular-nums"
            :class="inputTooLong ? 'font-medium text-red-600' : 'text-muted-foreground'"
          >
            {{ draftInput.length }} / {{ MAX_INPUT_CHARS }}
          </span>
        </div>

        <Button
          v-if="!loading"
          type="submit"
          size="icon-sm"
          class="size-9 shrink-0"
          :disabled="!canSend"
          :title="t('ai.send')"
          :aria-label="t('ai.send')"
        >
          <ArrowUp class="size-4" />
        </Button>
        <Button
          v-else
          type="button"
          variant="destructive"
          size="icon-sm"
          class="size-9 shrink-0"
          :title="t('ai.stop')"
          :aria-label="t('ai.stop')"
          @click="stop"
        >
          <Square class="size-3.5 fill-current" />
        </Button>
      </form>
    </div>
  </aside>
</template>
