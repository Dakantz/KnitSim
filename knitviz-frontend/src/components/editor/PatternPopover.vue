<script setup lang="ts">
import PatternCastOnPanel from "@/components/editor/PatternCastOnPanel.vue";
import PatternChipPanel from "@/components/editor/PatternChipPanel.vue";
import PatternInsertPanel from "@/components/editor/PatternInsertPanel.vue";
import PatternRepeatPanel from "@/components/editor/PatternRepeatPanel.vue";
import PatternRowPanel from "@/components/editor/PatternRowPanel.vue";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { usePatternEditorContext } from "@/composables/usePatternEditorContext";

const emit = defineEmits<{ "show-block": [id: string] }>();

const { popover } = usePatternEditorContext();
const { panel, panelRow, panelBlock } = popover;
</script>

<template>
<Popover v-model:open="panel.open">
  <PopoverAnchor :reference="panel.anchorEl" class="hidden" />
  <PopoverContent
    side="bottom"
    align="center"
    :side-offset="6"
    :collision-padding="12"
    class="w-[min(18rem,calc(100vw-1.5rem))] max-h-[80vh] overflow-y-auto overscroll-contain space-y-3 p-3 text-xs"
  >
      <PatternInsertPanel v-if="panel.kind === 'insert'" />

      <PatternRowPanel v-else-if="panel.kind === 'row' && panelRow" />

      <template v-else-if="panelBlock">
        <PatternChipPanel
          v-if="panel.kind === 'chip'"
          @show-block="emit('show-block', $event)"
        />

        <PatternCastOnPanel v-else-if="panel.kind === 'castOn'" />

        <PatternRepeatPanel v-else-if="panel.kind === 'repeat'" />
      </template>
  </PopoverContent>
</Popover>
</template>
