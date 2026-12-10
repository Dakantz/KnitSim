<script setup lang="ts">
import { computed } from "vue";
import { Minus, Plus } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePatternEditorContext } from "@/composables/usePatternEditorContext";
import { useI18n } from "@/i18n";
import { MAX_RUN_STITCHES, STITCH_TYPES } from "@/knitting/pattern";

const { t } = useI18n();
const { popover, view } = usePatternEditorContext();
const { panel, insertCount, insertColour, commitInsert } = popover;
const { pattern, palette, shortfallOf } = view;

const STITCH_ENTRIES = Object.entries(STITCH_TYPES);

const insertRowObj = computed(() =>
  panel.kind === "insert" && panel.insertRowFirst
    ? pattern.value.rows.find((row) => row.first === panel.insertRowFirst)
    : undefined,
);

const insertRemaining = computed(() => {
  const diff = shortfallOf(insertRowObj.value);
  return diff > 0 ? diff : null;
});
</script>

<template>
  <div class="flex items-center justify-between">
    <span class="font-semibold">{{ t("pattern.addStitch") }}</span>
    <Button
      v-if="insertRemaining"
      size="xs"
      variant="secondary"
      class="h-6 px-2 text-[11px] tabular-nums"
      @click="insertCount = insertRemaining"
    >{{ t("pattern.fillCount", { count: insertRemaining }) }}</Button>
  </div>

  <div class="flex items-center gap-1.5">
    <span class="w-12 text-muted-foreground">{{ t("pattern.count") }}</span>
    <Button size="icon-sm" variant="outline" class="size-7" @click="insertCount = Math.max(1, insertCount - 1)">
      <Minus class="size-3" />
    </Button>
    <Input
      v-model.number="insertCount"
      type="number"
      min="1"
      :max="MAX_RUN_STITCHES"
      class="h-7 w-16 text-center tabular-nums"
    />
    <Button size="icon-sm" variant="outline" class="size-7" @click="insertCount = Math.min(MAX_RUN_STITCHES, insertCount + 1)">
      <Plus class="size-3" />
    </Button>
    <div class="ms-auto flex gap-1">
      <button
        v-for="preset in [1, 2, 4]"
        :key="preset"
        type="button"
        class="h-6 cursor-pointer rounded border px-1.5 text-[11px] tabular-nums transition-colors hover:bg-accent"
        :class="{ 'bg-secondary font-semibold': insertCount === preset }"
        @click="insertCount = preset"
      >{{ preset }}</button>
    </div>
  </div>

  <div class="flex flex-wrap items-center gap-1.5">
    <span class="w-12 text-muted-foreground">{{ t("pattern.yarn") }}</span>
    <button
      v-for="colour in palette"
      :key="colour"
      type="button"
      class="size-5 cursor-pointer rounded-full border border-black/20 transition-transform hover:scale-110"
      :class="{ 'ring-2 ring-foreground ring-offset-1': insertColour.toLowerCase() === colour }"
      :style="{ background: colour }"
      :title="colour"
      @click="insertColour = colour"
    />
    <Input v-model="insertColour" type="color" class="h-6 w-8 cursor-pointer p-0.5" :title="t('pattern.customYarn')" />
  </div>

  <div class="grid grid-cols-2 gap-1.5">
    <Button
      v-for="[type, meta] in STITCH_ENTRIES"
      :key="type"
      size="sm"
      variant="outline"
      class="h-8 justify-start gap-1.5 px-2 text-xs"
      @click="commitInsert(type)"
    >
      <span class="inline-flex w-4 justify-center font-semibold text-muted-foreground">{{ meta.symbol || "k" }}</span>
      <span>{{ meta.plain }}</span>
    </Button>
  </div>
</template>
