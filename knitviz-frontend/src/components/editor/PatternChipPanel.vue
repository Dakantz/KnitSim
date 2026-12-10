<script setup lang="ts">
import { computed } from "vue";
import { Copy, Merge, Minus, Plus, Repeat, Scissors, Trash2 } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import {
  DEFAULT_YARN_COLOUR,
  MAX_RUN_STITCHES,
  STITCH_TYPES,
  duplicateBlock,
  mergeRuns,
  mergeableNeighbors,
  removeBlock,
  wrapInRepeat,
} from "@/knitting/pattern";
import { usePatternEditorContext } from "@/composables/usePatternEditorContext";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

const emit = defineEmits<{ "show-block": [id: string] }>();

const store = useGlobalEditorStore();
const { t } = useI18n();
const { popover, edits, view } = usePatternEditorContext();
const { panel, panelBlock, panelStitches, splitAt, editAndClose, split } = popover;
const { numberInputKey, setField, stepField, setType, inputValue } = edits;
const { palette, rowContainingBlock, shortfallOf } = view;

const STITCH_ENTRIES = Object.entries(STITCH_TYPES);

const panelMergeNeighbors = computed(() =>
  panel.kind === "chip" && panelBlock.value?.id ? mergeableNeighbors(store.state.workspace, panelBlock.value.id) : { prev: null, next: null },
);

const panelChipRow = computed(() => (panel.kind === "chip" && panel.id ? rowContainingBlock(panel.id) : undefined));

const panelFixCount = computed(() => {
  if (panel.kind !== "chip" || !panelBlock.value || !STITCH_TYPES[panelBlock.value.type]) return null;
  const diff = shortfallOf(panelChipRow.value);
  if (diff === 0) return null;
  const meta = STITCH_TYPES[panelBlock.value.type];
  if (meta.delta !== 0) return null;
  const target = panelStitches.value + diff;
  return target >= 1 && target <= MAX_RUN_STITCHES ? target : null;
});
</script>

<template>
  <template v-if="panelBlock">
    <template v-if="panel.kind === 'chip' && !STITCH_TYPES[panelBlock.type]">
      <div class="font-semibold">{{ t("pattern.customBlock") }}</div>
      <div class="flex gap-2">
        <Button size="sm" variant="outline" class="h-7 text-xs" @click="panel.open = false; emit('show-block', panelBlock.id!)">
          {{ t("tabs.blocks") }}
        </Button>
        <Button size="sm" variant="destructive" class="ms-auto h-7 text-xs" @click="editAndClose((ws) => removeBlock(ws, panelBlock!.id!))">
          {{ t("pattern.delete") }}
        </Button>
      </div>
    </template>

    <template v-else-if="panel.kind === 'chip'">
      <div class="grid grid-cols-2 gap-1">
        <Button
          v-for="[type, meta] in STITCH_ENTRIES"
          :key="type"
          size="xs"
          :variant="panelBlock.type === type ? 'default' : 'outline'"
          class="h-7 justify-start gap-1.5 px-2 text-xs"
          @click="setType(panelBlock.id!, type)"
        >
          <span class="inline-flex w-3.5 justify-center font-semibold opacity-80">{{ meta.symbol || "k" }}</span>
          <span>{{ meta.plain }}</span>
        </Button>
      </div>

      <div class="flex items-center gap-1.5">
        <span class="w-12 text-muted-foreground">{{ t("pattern.count") }}</span>
        <Button
          size="icon-sm"
          variant="outline"
          class="size-7"
          :disabled="panelStitches <= 1"
          @click="stepField(panelBlock.id!, 'STITCHES', panelStitches, -1, MAX_RUN_STITCHES)"
        >
          <Minus class="size-3" />
        </Button>
        <Input
          :key="`st-${panelBlock.id}-${numberInputKey}`"
          type="number"
          min="1"
          :max="MAX_RUN_STITCHES"
          class="h-7 w-16 text-center tabular-nums"
          :model-value="panelStitches"
          @change="setField(panelBlock.id!, 'STITCHES', Number(inputValue($event)))"
        />
        <Button
          size="icon-sm"
          variant="outline"
          class="size-7"
          @click="stepField(panelBlock.id!, 'STITCHES', panelStitches, 1, MAX_RUN_STITCHES)"
        >
          <Plus class="size-3" />
        </Button>
        <Button
          v-if="panelFixCount"
          size="xs"
          variant="secondary"
          class="ms-auto h-7 px-2 text-[11px] tabular-nums"
          :title="t('pattern.matchCountHint')"
          @click="setField(panelBlock.id!, 'STITCHES', panelFixCount)"
        >{{ t("pattern.matchCount", { count: panelFixCount }) }}</Button>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <span class="w-12 text-muted-foreground">{{ t("pattern.yarn") }}</span>
        <button
          v-for="colour in palette"
          :key="colour"
          type="button"
          class="size-5 cursor-pointer rounded-full border border-black/20 transition-transform hover:scale-110"
          :class="{ 'ring-2 ring-foreground ring-offset-1': String(panelBlock.fields?.COLOR ?? '').toLowerCase() === colour }"
          :style="{ background: colour }"
          :title="colour"
          @click="setField(panelBlock.id!, 'COLOR', colour)"
        />
        <Input
          type="color"
          class="h-6 w-8 cursor-pointer p-0.5"
          :model-value="String(panelBlock.fields?.COLOR ?? DEFAULT_YARN_COLOUR)"
          @change="setField(panelBlock.id!, 'COLOR', inputValue($event))"
        />
      </div>

      <div v-if="panelStitches > 1" class="flex items-center gap-1.5 border-t pt-2">
        <Scissors class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="text-muted-foreground">{{ t("pattern.splitAfter") }}</span>
        <Input
          v-model.number="splitAt"
          type="number"
          min="1"
          :max="panelStitches - 1"
          class="h-7 w-14 text-center tabular-nums"
          @keydown.enter="split(panelBlock.id!)"
        />
        <Button size="xs" variant="outline" class="ms-auto h-7 px-2 text-xs" @click="split(panelBlock.id!)">{{ t("pattern.split") }}</Button>
      </div>

      <div v-if="panelMergeNeighbors.prev || panelMergeNeighbors.next" class="flex items-center gap-1.5 border-t pt-2">
        <Merge class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="text-muted-foreground">{{ t("pattern.combine") }}</span>
        <div class="ms-auto flex gap-1">
          <Button
            v-if="panelMergeNeighbors.prev"
            size="xs"
            variant="outline"
            class="h-7 px-2 text-xs"
            @click="editAndClose((ws) => mergeRuns(ws, [panelMergeNeighbors.prev!, panelBlock!.id!]))"
          >{{ t("pattern.left") }}</Button>
          <Button
            v-if="panelMergeNeighbors.next"
            size="xs"
            variant="outline"
            class="h-7 px-2 text-xs"
            @click="editAndClose((ws) => mergeRuns(ws, [panelBlock!.id!, panelMergeNeighbors.next!]))"
          >{{ t("pattern.right") }}</Button>
        </div>
      </div>

      <div class="flex flex-wrap gap-1.5 border-t pt-2">
        <Button size="xs" variant="outline" class="h-7 gap-1 text-xs" @click="editAndClose((ws) => duplicateBlock(ws, panelBlock!.id!))">
          <Copy class="size-3" />
          {{ t("pattern.duplicate") }}
        </Button>
        <Button size="xs" variant="outline" class="h-7 gap-1 text-xs" @click="editAndClose((ws) => wrapInRepeat(ws, [panelBlock!.id!]))">
          <Repeat class="size-3" />
          ×2
        </Button>
        <Button
          size="xs"
          variant="destructive"
          class="ms-auto h-7 gap-1 text-xs"
          @click="editAndClose((ws) => removeBlock(ws, panelBlock!.id!))"
        >
          <Trash2 class="size-3" />
          {{ t("pattern.delete") }}
        </Button>
      </div>
    </template>
  </template>
</template>
