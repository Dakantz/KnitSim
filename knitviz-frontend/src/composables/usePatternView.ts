import { computed, ref } from "vue";
import {
  DEFAULT_YARN_COLOUR,
  patternPalette,
  readPattern,
  stitchPasses,
  type PatternChip,
  type PatternRow,
  type Place,
} from "@/knitting/pattern";
import { useGlobalEditorStore } from "@/stores/globalEditorStore";

export const usePatternView = () => {
  const store = useGlobalEditorStore();
  const plainLabels = ref(true);

  const pattern = computed(() =>
    readPattern(store.state.workspace, store.state.codeOverride !== null ? undefined : store.state.graph),
  );

  const palette = computed(() => patternPalette(store.state.workspace));

  const castOnStitches = computed(() => Number(pattern.value.castOn?.fields?.STITCHES ?? 0));
  const castOnColour = computed(() => String(pattern.value.castOn?.fields?.COLOR ?? DEFAULT_YARN_COLOUR));

  const totalGraphRows = computed(() => {
    const fromGraph = Math.max(0, ...pattern.value.rows.flatMap((row) => row.rowNumbers));
    return fromGraph || pattern.value.rows.length;
  });

  const activeRepeats = computed(() => pattern.value.repeats.filter((repeat) => repeat.from < repeat.to));
  const emptyRepeatsAt = (gapIndex: number) =>
    pattern.value.repeats.filter((repeat) => repeat.from === gapIndex && repeat.to === gapIndex);

  const hasMismatch = computed(() =>
    pattern.value.rows.some((row) => row.counts.some((count) => count.count !== count.expected)),
  );

  const gridColumns = computed(() => `${"2.5rem ".repeat(pattern.value.depth)}3.1rem minmax(0, 1fr) auto`);

  const rowContainingBlock = (blockId: string): PatternRow | undefined => {
    const hasChip = (chips: PatternChip[]): boolean =>
      chips.some((chip) => chip.block.id === blockId || (chip.chips ? hasChip(chip.chips) : false));
    return pattern.value.rows.find((row) => row.first === blockId || hasChip(row.chips));
  };

  const shortfallOf = (row?: PatternRow) => {
    if (!row || !row.counts.length) return 0;
    const mismatch = row.counts.find((count) => count.count !== count.expected);
    if (!mismatch) return 0;
    return mismatch.expected - mismatch.count;
  };

  const rowGaps = computed(() => {
    const { rows, repeats, castOn } = pattern.value;
    return Array.from({ length: rows.length + 1 }, (_, gapIndex) => {
      const candidates: { depth: number; place: Place }[] = [];
      if (gapIndex > 0) candidates.push({ depth: rows[gapIndex - 1].depth, place: { after: rows[gapIndex - 1].last } });
      repeats
        .filter((repeat) => repeat.to === gapIndex && repeat.from < repeat.to)
        .sort((a, b) => b.depth - a.depth)
        .forEach((repeat) => candidates.push({ depth: repeat.depth, place: { after: repeat.block.id! } }));
      if (gapIndex === 0 && castOn) candidates.push({ depth: 0, place: { after: castOn.id! } });
      if (gapIndex < rows.length) candidates.push({ depth: rows[gapIndex].depth, place: { before: rows[gapIndex].first } });
      const zones = candidates
        .filter((zone, index) => candidates.findIndex((other) => other.depth === zone.depth) === index)
        .sort((a, b) => a.depth - b.depth);
      return zones.map((zone, index) => ({
        ...zone,
        key: JSON.stringify(zone.place),
        gridColumn: `${zone.depth + 1} / ${index + 1 < zones.length ? zones[index + 1].depth + 1 : -1}`,
      }));
    });
  });

  const rowRangeLabel = (row: PatternRow, index: number) => {
    if (!row.rowNumbers.length) return `R${index + 1}`;
    const first = row.rowNumbers[0];
    const last = row.rowNumbers[row.rowNumbers.length - 1];
    return first === last ? `R${first}` : `R${first}–${last}`;
  };

  const countOf = (row: PatternRow) => {
    const counts = row.counts;
    if (!counts.length) return { text: store.state.codeOverride !== null ? "—" : "0 sts", wrong: false, detail: "No stitches built yet" };
    const wrongPass = counts.findIndex((count) => count.count !== count.expected);
    if (wrongPass >= 0) {
      const { count, expected } = counts[wrongPass];
      const diff = expected - count;
      const detail =
        diff > 0
          ? `${diff} stitch${diff === 1 ? "" : "es"} short of expected ${expected}`
          : `${Math.abs(diff)} extra stitch${diff === -1 ? "" : "es"} beyond expected ${expected}`;
      const shortText = counts.length > 1 ? `p${wrongPass + 1}: ${count}/${expected}` : `${count}/${expected} sts`;
      return { text: shortText, wrong: true, detail };
    }
    const first = counts[0].count;
    const last = counts[counts.length - 1].count;
    const text = counts.every((count) => count.count === first) ? `${first} sts` : `${first}→${last} sts`;
    return { text, wrong: false, detail: "Stitch count matches previous row" };
  };

  const passesOf = (id: string) => stitchPasses(store.state.workspace, store.state.graph, id);

  return {
    plainLabels,
    pattern,
    palette,
    castOnStitches,
    castOnColour,
    totalGraphRows,
    activeRepeats,
    emptyRepeatsAt,
    hasMismatch,
    gridColumns,
    rowGaps,
    rowRangeLabel,
    countOf,
    rowContainingBlock,
    shortfallOf,
    passesOf,
  };
};
