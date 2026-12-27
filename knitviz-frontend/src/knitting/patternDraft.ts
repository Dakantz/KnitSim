import type { WorkspaceJson } from "@/blocks/workspaceJson";
import type { GraphNodeSnapshot } from "@/knitgraph/snapshot";
import { buildKnitting } from "@/knitting/build";
import { LLM_STITCH_MAP, type LlmPattern, type LlmStitchStep, type LlmStitchType } from "@/knitting/llmPattern";
import { DEFAULT_YARN_COLOUR, readPattern, type PatternChip } from "@/knitting/pattern";

const LLM_STITCH_OF = new Map<string, LlmStitchType>(
  Object.entries(LLM_STITCH_MAP).map(([name, blockType]) => [blockType, name as LlmStitchType]),
);

const colourOf = (node: GraphNodeSnapshot): string =>
  typeof node.color === "number" ? `#${node.color.toString(16).padStart(6, "0")}` : node.color.toLowerCase();

/** Inline repeats unrolled into the row's stitch-block occurrences, in knitting order. */
const leafChips = (chips: PatternChip[]): PatternChip[] =>
  chips.flatMap((chip) => (chip.chips ? Array.from({ length: chip.times ?? 0 }, () => leafChips(chip.chips!)).flat() : [chip]));

/**
 * The workspace as a fully expanded LLM pattern draft (one `row` section per knitted row), the inverse of
 * `compileLlmPattern`. Stitch colours come from the built graph, so colour-chart overrides are kept.
 * Returns null when the workspace cannot be expressed in the draft schema (no cast-on, no rows, build
 * error, or a block type outside `LLM_STITCH_MAP`).
 */
export const workspaceToDraft = (workspace: WorkspaceJson): LlmPattern | null => {
  const built = buildKnitting(workspace);
  if (built.error) return null;
  const parsed = readPattern(workspace, built.graph);
  const castOn = parsed.castOn;
  const castOnCount = Math.floor(Number(castOn?.fields?.STITCHES));
  if (!castOn || !Number.isInteger(castOnCount) || castOnCount < 1) return null;
  // Graph nodes of each (row, block) in knitting order; every stitch unit of a run knits exactly one node.
  const nodes = [...built.graph.nodes].sort((a, b) => a.id - b.id);
  // The graph colour, not the field: a cast-on without COLOR knits in the Blockly field default.
  const castOnNode = nodes.find((node) => node.blockId === castOn.id);
  const baseColour = castOnNode ? colourOf(castOnNode) : DEFAULT_YARN_COLOUR;
  const nodeQueues = new Map<string, GraphNodeSnapshot[]>();
  for (const node of nodes) {
    if (!node.blockId) continue;
    const key = `${node.rowNumber}|${node.blockId}`;
    const queue = nodeQueues.get(key);
    if (queue) queue.push(node);
    else nodeQueues.set(key, [node]);
  }

  const expanded = parsed.rows
    .flatMap((row) => row.rowNumbers.map((rowNumber) => ({ rowNumber, row })))
    .sort((a, b) => a.rowNumber - b.rowNumber);

  const sections: LlmPattern["sections"] = [];
  for (const { rowNumber, row } of expanded) {
    const steps: LlmStitchStep[] = [];
    const taken = new Map<string, number>();
    for (const chip of leafChips(row.chips)) {
      const stitch = LLM_STITCH_OF.get(chip.block.type);
      if (!stitch) return null;
      const count = Math.max(0, Math.floor(Number(chip.block.fields?.STITCHES ?? 0)));
      const blockColour = String(chip.block.fields?.COLOR ?? baseColour).toLowerCase();
      const key = `${rowNumber}|${chip.block.id}`;
      const queue = nodeQueues.get(key) ?? [];
      const offset = taken.get(key) ?? 0;
      taken.set(key, offset + count);
      for (let i = 0; i < count; i++) {
        const node = queue[offset + i];
        const colour = node ? colourOf(node) : blockColour;
        const last = steps[steps.length - 1];
        const stepColour = colour === baseColour ? undefined : colour;
        if (last?.kind === "stitch" && last.stitch === stitch && last.color === stepColour) last.count += 1;
        else steps.push({ kind: "stitch", stitch, count: 1, ...(stepColour ? { color: stepColour } : {}) });
      }
    }
    if (steps.length > 0) sections.push({ kind: "row", steps, ...(row.markerOffset && { offset: row.markerOffset }) });
  }
  if (sections.length === 0) return null;

  return { cast_on: castOnCount, mode: parsed.mode, color: baseColour, sections, ...(parsed.closure && { closure: parsed.closure }) };
};
