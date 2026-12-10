<script setup lang="ts">
import { Copy, Minus, Plus, Trash2, Ungroup } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePatternEditorContext } from "@/composables/usePatternEditorContext";
import { useI18n } from "@/i18n";
import { MAX_REPEAT_TIMES, duplicateBlock, removeBlock, unwrapRepeat } from "@/knitting/pattern";

const { t } = useI18n();
const { popover, edits } = usePatternEditorContext();
const { panelBlock, editAndClose } = popover;
const { numberInputKey, setField, stepField, inputValue } = edits;
</script>

<template>
  <template v-if="panelBlock">
    <div class="font-semibold">{{ t("pattern.repeat") }}</div>
    <div class="flex items-center gap-1.5">
      <span class="text-muted-foreground">{{ t("pattern.times") }}</span>
      <Button
        size="icon-sm"
        variant="outline"
        class="size-7"
        :disabled="Number(panelBlock.fields?.TIMES ?? 1) <= 1"
        @click="stepField(panelBlock.id!, 'TIMES', Number(panelBlock.fields?.TIMES ?? 1), -1, MAX_REPEAT_TIMES)"
      >
        <Minus class="size-3" />
      </Button>
      <Input
        :key="`rep-${panelBlock.id}-${numberInputKey}`"
        type="number"
        min="1"
        :max="MAX_REPEAT_TIMES"
        class="h-7 w-16 text-center tabular-nums"
        :model-value="Number(panelBlock.fields?.TIMES ?? 1)"
        @change="setField(panelBlock.id!, 'TIMES', Number(inputValue($event)))"
      />
      <Button
        size="icon-sm"
        variant="outline"
        class="size-7"
        @click="stepField(panelBlock.id!, 'TIMES', Number(panelBlock.fields?.TIMES ?? 1), 1, MAX_REPEAT_TIMES)"
      >
        <Plus class="size-3" />
      </Button>
    </div>
    <div class="flex flex-wrap gap-1.5 border-t pt-2">
      <Button size="xs" variant="outline" class="h-7 gap-1 text-xs" @click="editAndClose((ws) => duplicateBlock(ws, panelBlock!.id!))">
        <Copy class="size-3" />
        {{ t("pattern.duplicate") }}
      </Button>
      <Button size="xs" variant="outline" class="h-7 gap-1 text-xs" @click="editAndClose((ws) => unwrapRepeat(ws, panelBlock!.id!))">
        <Ungroup class="size-3" />
        {{ t("pattern.unwrap") }}
      </Button>
      <Button
        size="xs"
        variant="destructive"
        class="ms-auto h-7 gap-1 text-xs"
        @click="editAndClose((ws) => removeBlock(ws, panelBlock!.id!))"
      >
        <Trash2 class="size-3" />
        {{ t("pattern.deleteAll") }}
      </Button>
    </div>
  </template>
</template>
