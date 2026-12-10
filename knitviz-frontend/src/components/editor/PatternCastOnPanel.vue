<script setup lang="ts">
import { computed } from "vue";
import { Minus, Plus } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePatternEditorContext } from "@/composables/usePatternEditorContext";
import { useI18n } from "@/i18n";
import { MAX_RUN_STITCHES } from "@/knitting/pattern";

const { t } = useI18n();
const { popover, edits, view } = usePatternEditorContext();
const { panelBlock, panelStitches, setMode } = popover;
const { numberInputKey, setField, stepField, inputValue } = edits;
const { pattern, palette, castOnStitches, castOnColour } = view;

const castOnMatchRow1 = computed(() => {
  const firstCount = pattern.value.rows[0]?.counts[0];
  if (!firstCount || firstCount.count === firstCount.expected) return null;
  const target = castOnStitches.value + (firstCount.count - firstCount.expected);
  return target >= 1 && target <= MAX_RUN_STITCHES ? target : null;
});
</script>

<template>
  <template v-if="panelBlock">
    <div class="font-semibold">{{ t("pattern.castOn") }}</div>
    <div class="flex items-center gap-1.5">
      <span class="w-14 text-muted-foreground">{{ t("pattern.stitches") }}</span>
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
        :key="`co-${panelBlock.id}-${numberInputKey}`"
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
        v-if="castOnMatchRow1"
        size="xs"
        variant="secondary"
        class="ms-auto h-7 px-2 text-[11px] tabular-nums"
        :title="t('pattern.matchRow1Hint')"
        @click="setField(panelBlock.id!, 'STITCHES', castOnMatchRow1)"
      >{{ t("pattern.matchRow1", { count: castOnMatchRow1 }) }}</Button>
    </div>

    <div class="flex items-center gap-1.5">
      <span class="w-14 text-muted-foreground">{{ t("pattern.mode") }}</span>
      <div class="grid flex-1 grid-cols-2 gap-1">
        <Button size="xs" :variant="panelBlock.fields?.MODE !== 'ROUND' ? 'default' : 'outline'" class="h-7 text-xs" @click="setMode('FLAT')">
          {{ t("pattern.flat") }}
        </Button>
        <Button size="xs" :variant="panelBlock.fields?.MODE === 'ROUND' ? 'default' : 'outline'" class="h-7 text-xs" @click="setMode('ROUND')">
          {{ t("pattern.round") }}
        </Button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <span class="w-14 text-muted-foreground">{{ t("pattern.yarn") }}</span>
      <button
        v-for="colour in palette"
        :key="colour"
        type="button"
        class="size-5 cursor-pointer rounded-full border border-black/20 transition-transform hover:scale-110"
        :class="{ 'ring-2 ring-foreground ring-offset-1': castOnColour.toLowerCase() === colour }"
        :style="{ background: colour }"
        :title="colour"
        @click="setField(panelBlock.id!, 'COLOR', colour)"
      />
      <Input
        type="color"
        class="h-6 w-8 cursor-pointer p-0.5"
        :model-value="castOnColour"
        @change="setField(panelBlock.id!, 'COLOR', inputValue($event))"
      />
    </div>
  </template>
</template>
