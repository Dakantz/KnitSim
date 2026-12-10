<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { Check, Copy, Download, Loader2, Printer, RotateCcw, Sparkles, X } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { buildPatternGuide, openPrintableGuide, renderGuideHtml } from "@/knitting/exportGuide";
import { BACKEND_URL, BackendApiError, fetchBackendHealth, polishPatternGuide } from "@/services/backendApi";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

const props = defineProps<{
  open: boolean;
  capturePreview: () => string | null;
  captureUvSvg: () => string | null;
}>();
const emit = defineEmits<{ close: [] }>();

const store = useGlobalEditorStore();
const { locale, t } = useI18n();
const previewDataUrl = ref<string | null>(null);
const uvSvgMarkup = ref<string | null>(null);
const polishAvailable = ref(Boolean(BACKEND_URL));
const polishedText = ref<string | null>(null);
const polishing = ref(false);
const polishError = ref("");
const copied = ref(false);
let polishController: AbortController | null = null;
let polishRunId = 0;

const cancelPolish = () => {
  polishRunId += 1;
  polishController?.abort();
  polishController = null;
  polishing.value = false;
};

const title = computed(() => store.matchingSample ?? t("export.customTitle"));
const guideText = computed(() =>
  buildPatternGuide(
    store.state.workspace,
    store.state.codeOverride !== null ? undefined : store.state.graph,
    locale.value,
  ),
);
const activeGuideText = computed(() => polishedText.value ?? guideText.value);
const renderedGuideHtml = computed(() => renderGuideHtml(activeGuideText.value));

watch(locale, () => {
  cancelPolish();
  polishedText.value = null;
  polishError.value = "";
});

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) {
      cancelPolish();
      return;
    }
    previewDataUrl.value = props.capturePreview();
    uvSvgMarkup.value = props.captureUvSvg();
    polishedText.value = null;
    polishError.value = "";
    copied.value = false;
    if (BACKEND_URL) {
      void fetchBackendHealth()
        .then((health) => {
          polishAvailable.value = Boolean(health.features?.polish);
        })
        .catch(() => {
          polishAvailable.value = false;
        });
    }
  },
);

onUnmounted(cancelPolish);

const polishWithAi = async () => {
  if (polishing.value) return;
  const myRun = ++polishRunId;
  const myController = new AbortController();
  polishController = myController;
  polishError.value = "";
  polishing.value = true;
  try {
    const result = await polishPatternGuide(title.value, guideText.value, locale.value, myController.signal);
    if (polishRunId !== myRun || myController.signal.aborted) return;
    polishedText.value = result;
  } catch (error) {
    if (polishRunId !== myRun || myController.signal.aborted || (error as Error)?.name === "AbortError") return;
    if (error instanceof BackendApiError && error.code === "rate_limited") {
      polishError.value = error.retryAfterSeconds > 0
        ? t("ai.errRateLimitedWait", { seconds: error.retryAfterSeconds })
        : t("ai.errRateLimited");
    } else if (error instanceof BackendApiError && error.code === "offline") {
      polishError.value = t("ai.errOffline");
    } else {
      polishError.value = error instanceof Error ? error.message : t("ai.errGeneric");
    }
  } finally {
    if (polishController === myController) {
      polishing.value = false;
      polishController = null;
    }
  }
};

const copyText = async () => {
  try {
    await navigator.clipboard.writeText(`${title.value}\n\n${activeGuideText.value}`);
    copied.value = true;
    window.setTimeout(() => (copied.value = false), 1500);
  } catch {}
};

const downloadText = () => {
  const blob = new Blob([`# ${title.value}\n\n${activeGuideText.value}\n`], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${title.value.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.md`;
  link.click();
  URL.revokeObjectURL(url);
};

const printPdf = () => {
  openPrintableGuide({
    title: title.value,
    guideText: activeGuideText.value,
    previewDataUrl: previewDataUrl.value,
    uvSvgMarkup: uvSvgMarkup.value,
    locale: locale.value,
  });
};

useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (props.open && event.key === "Escape") emit("close");
});
</script>

<template>
  <div
    v-if="open"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
    @click.self="emit('close')"
  >
    <div class="flex max-h-[92vh] w-full max-w-4xl flex-col gap-3 overflow-hidden rounded-xl border bg-background p-5 text-xs shadow-2xl">
      <header class="flex items-center justify-between border-b pb-3">
        <div class="flex items-center gap-2">
          <Printer class="size-4 text-muted-foreground" />
          <h2 class="text-base font-semibold">{{ t("export.title") }}</h2>
          <span class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{{ title }}</span>
        </div>
        <Button size="icon-xs" variant="ghost" @click="emit('close')">
          <X />
        </Button>
      </header>

      <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
        <div v-if="previewDataUrl || uvSvgMarkup" class="grid grid-cols-1 gap-3" :class="previewDataUrl && uvSvgMarkup ? 'lg:grid-cols-[1.45fr_1fr]' : ''">
          <div v-if="previewDataUrl" class="flex flex-col gap-2 rounded-lg border bg-slate-50/80 p-3">
            <span class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{{ t("export.preview3d") }}</span>
            <img :src="previewDataUrl" alt="3D preview" class="max-h-80 w-full rounded-md bg-slate-50 object-contain" />
          </div>
          <div v-if="uvSvgMarkup" class="flex flex-col gap-2 overflow-auto rounded-lg border bg-muted/20 p-3">
            <span class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{{ t("export.uvChart") }}</span>
            <div class="flex flex-1 items-center justify-center overflow-auto" v-html="uvSvgMarkup" />
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t("export.instructions") }}</span>
              <span
                v-if="polishedText"
                class="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900"
              >{{ t("export.aiPolished") }}</span>
            </div>
            <div v-if="polishAvailable || polishedText" class="flex flex-wrap items-center gap-1.5">
              <Button
                v-if="polishedText"
                size="xs"
                variant="ghost"
                class="h-7 gap-1 px-2 text-[11px]"
                @click="polishedText = null"
              >
                <RotateCcw class="size-3" />
                {{ t("export.useExact") }}
              </Button>
              <Button
                v-if="polishAvailable"
                size="xs"
                variant="outline"
                class="h-7 gap-1 px-2.5 text-[11px]"
                :disabled="polishing"
                @click="polishWithAi"
              >
                <Loader2 v-if="polishing" class="size-3 animate-spin motion-reduce:animate-none" />
                <Sparkles v-else class="size-3 text-amber-600" />
                {{ polishing ? t("export.polishing") : t("export.polish") }}
              </Button>
            </div>
          </div>
          <div v-if="polishError" role="alert" class="rounded-md border border-red-300 bg-red-50 px-2.5 py-1.5 text-red-900">
            {{ polishError }}
          </div>
          <div class="guide-preview guide-content max-h-80 overflow-y-auto overscroll-contain rounded-lg border bg-white p-4 text-[13px] shadow-2xs" v-html="renderedGuideHtml" />
        </div>
      </div>

      <footer class="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
        <Button size="sm" variant="outline" class="gap-1.5" @click="copyText">
          <Check v-if="copied" class="size-3.5 text-emerald-600" />
          <Copy v-else class="size-3.5" />
          {{ copied ? t("export.copied") : t("export.copy") }}
        </Button>
        <Button size="sm" variant="outline" class="gap-1.5" @click="downloadText">
          <Download class="size-3.5" />
          {{ t("export.download") }}
        </Button>
        <Button size="sm" class="gap-1.5" @click="printPdf">
          <Printer class="size-3.5" />
          {{ t("export.printPdf") }}
        </Button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.guide-preview :deep(.guide-h1) {
  font-size: 1.05rem;
  font-weight: 700;
  margin: 0.75rem 0 0.35rem;
  color: #0f172a;
}

.guide-preview :deep(.guide-h2) {
  font-size: 0.92rem;
  font-weight: 700;
  margin: 0.75rem 0 0.35rem;
  color: #1e293b;
  border-bottom: 1px solid #e2e8f0;
  padding-bottom: 0.2rem;
}

.guide-preview :deep(.guide-h3) {
  font-size: 0.85rem;
  font-weight: 600;
  margin: 0.6rem 0 0.25rem;
  color: #334155;
}

.guide-preview :deep(.guide-p) {
  margin: 0 0 0.5rem;
  color: #0f172a;
  line-height: 1.6;
}

.guide-preview :deep(.guide-list) {
  margin: 0.25rem 0 0.65rem;
  padding-left: 1.25rem;
  list-style: disc;
  color: #0f172a;
}

.guide-preview :deep(.guide-ol) {
  list-style: decimal;
}

.guide-preview :deep(.guide-list li) {
  margin: 0.2rem 0;
}

.guide-preview :deep(.guide-row) {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5rem;
  padding: 0.4rem 0.65rem;
  margin: 0.3rem 0;
  border-radius: 0.45rem;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
}

.guide-preview :deep(.guide-row-label) {
  font-weight: 600;
  font-size: 0.75rem;
  color: #1e293b;
  background: #e2e8f0;
  padding: 0.1rem 0.5rem;
  border-radius: 999px;
  white-space: nowrap;
}

.guide-preview :deep(.guide-row-body) {
  flex: 1;
  min-width: 12rem;
  color: #0f172a;
  line-height: 1.55;
}

.guide-preview :deep(.guide-repeat) {
  background: #fef3c7;
  color: #92400e;
  padding: 0.05rem 0.4rem;
  border-radius: 0.25rem;
  font-weight: 500;
}

.guide-preview :deep(.guide-times) {
  font-weight: 700;
  color: #b45309;
}

.guide-preview :deep(.guide-count) {
  display: inline-block;
  margin-left: 0.4rem;
  font-size: 0.72rem;
  font-weight: 600;
  color: #475569;
  background: #f1f5f9;
  border: 1px solid #cbd5e1;
  border-radius: 0.25rem;
  padding: 0 0.35rem;
}

.guide-preview :deep(.guide-swatch) {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.75rem;
  color: #475569;
}

.guide-preview :deep(.guide-dot) {
  display: inline-block;
  width: 0.65rem;
  height: 0.65rem;
  border-radius: 999px;
  border: 1px solid rgb(0 0 0 / 0.25);
}

.guide-preview :deep(.guide-code) {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.8em;
  background: #f1f5f9;
  padding: 0.05rem 0.3rem;
  border-radius: 0.25rem;
}
</style>
