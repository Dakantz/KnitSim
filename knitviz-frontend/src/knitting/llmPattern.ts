import type { BlockJson, WorkspaceJson } from "@/blocks/workspaceJson";
import type { KnitClosure } from "@/knitgraph";
import type { GraphSnapshot } from "@/knitgraph/snapshot";
import { buildKnitting } from "@/knitting/build";
import {
  DEFAULT_YARN_COLOUR,
  MAX_REPEAT_TIMES,
  MAX_RUN_STITCHES,
  STITCH_TYPES,
  readPattern,
  stitchRun,
  type KnitModeValue,
  type PatternChip,
} from "@/knitting/pattern";
import { rowCounts } from "@/knitting/rowCounts";
import { createStitchIndex } from "@/knitting/stitchIndex";

export const LLM_STITCH_MAP = {
  knit: "knit_knit_color",
  purl: "knit_purl_color",
  yo: "knit_yo",
  k2tog: "knit_k2tog",
  ssk: "knit_ssk",
  m1: "knit_m1",
  slip: "knit_slip",
  bind_off: "knit_bind_off",
} as const;

export type LlmStitchType = keyof typeof LLM_STITCH_MAP;

export type LlmLeafStep = {
  stitch: LlmStitchType;
  count: number;
  color?: string;
};

export type LlmStitchStep =
  | ({ kind: "stitch" } & LlmLeafStep)
  | { kind: "repeat"; times: number; steps: LlmLeafStep[] };

export type LlmRowDef = {
  offset?: number;
  steps: LlmStitchStep[];
};

export type LlmSection =
  | ({ kind: "row" } & LlmRowDef)
  | { kind: "repeat_rows"; times: number; rows: LlmRowDef[] };

export type LlmPattern = {
  name?: string;
  cast_on: number;
  mode: KnitModeValue;
  closure?: KnitClosure;
  color?: string;
  sections: LlmSection[];
};

export type AgentPatternContext = {
  cast_on: number;
  mode: string;
  total_rows: number;
  mismatches: string[];
  rows_summary: string[];
};

export type AgentToolStep = {
  tool: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
};

export type VisualsPatch = {
  show_links?: boolean;
  show_uv?: boolean;
  show_nodes?: boolean;
  show_forces?: boolean;
  show_edges?: boolean;
  show_normals?: boolean;
};

export type AgentUiAction =
  | { type: "set_pattern"; pattern: LlmPattern }
  | { type: "load_sample"; name: string }
  | { type: "set_cast_on"; stitches?: number; mode?: KnitModeValue; color?: string }
  | { type: "add_row"; stitch: string; count?: number | null; color?: string | null; repeat_times?: number; position?: "start" | "end" }
  | { type: "remove_row"; row: number }
  | { type: "duplicate_row"; row: number }
  | { type: "set_color"; color?: string; row?: number; changes?: { row: number; color: string }[] }
  | { type: "fix_pattern" }
  | { type: "paint_uv"; changes: Record<string, string | null> }
  | { type: "clear_uv_paint" }
  | { type: "history"; action: "undo" | "redo" | "revert_valid" }
  | { type: "control_simulation"; action: "start" | "stop" }
  | ({ type: "set_visuals" } & VisualsPatch)
  | { type: "export_guide" }
  | { type: "focus_view"; view: string; row?: number };

const HEX = /^#[0-9a-f]{6}$/i;
const isObj = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isIntIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const isStitchType = (value: unknown): value is LlmStitchType =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(LLM_STITCH_MAP, value);

const safeColour = (value: unknown, fallback: string) =>
  typeof value === "string" && HEX.test(value) ? value : fallback;

const chain = (blocks: BlockJson[]): BlockJson =>
  blocks.reduceRight((next, block) => ({ ...block, next: { block: next } }));

const parseLeaf = (raw: unknown, fallbackColour: string): { leaf: LlmLeafStep; block: BlockJson } | { error: string } => {
  if (!isObj(raw)) return { error: "Stitch step must be an object" };
  if (!isStitchType(raw.stitch)) return { error: `Unknown stitch type: ${String(raw.stitch)}` };
  if (!isIntIn(raw.count, 1, MAX_RUN_STITCHES)) return { error: `Invalid stitch count: ${String(raw.count)}` };
  const color = safeColour(raw.color, fallbackColour);
  return {
    leaf: { stitch: raw.stitch, count: raw.count, ...(raw.color ? { color } : {}) },
    block: stitchRun(LLM_STITCH_MAP[raw.stitch], raw.count, color),
  };
};

const parseStep = (raw: unknown, fallbackColour: string): { step: LlmStitchStep; block: BlockJson } | { error: string } => {
  if (!isObj(raw)) return { error: "Row step must be an object" };
  if (raw.kind === "repeat") {
    if (!isIntIn(raw.times, 1, MAX_REPEAT_TIMES)) return { error: `Invalid repeat times: ${String(raw.times)}` };
    if (!Array.isArray(raw.steps) || raw.steps.length === 0) return { error: "Repeat step needs at least one stitch" };
    const leaves: LlmLeafStep[] = [];
    const blocks: BlockJson[] = [];
    for (const item of raw.steps) {
      const parsed = parseLeaf(item, fallbackColour);
      if ("error" in parsed) return parsed;
      leaves.push(parsed.leaf);
      blocks.push(parsed.block);
    }
    return {
      step: { kind: "repeat", times: raw.times, steps: leaves },
      block: {
        type: "knit_repeat",
        id: crypto.randomUUID(),
        fields: { TIMES: raw.times },
        inputs: { DO: { block: chain(blocks) } },
      },
    };
  }
  const parsed = parseLeaf(raw, fallbackColour);
  if ("error" in parsed) return parsed;
  return { step: { kind: "stitch", ...parsed.leaf }, block: parsed.block };
};

const parseRow = (rawSteps: unknown, fallbackColour: string, rawOffset: unknown = 0): { row: LlmRowDef; block: BlockJson } | { error: string } => {
  if (!isIntIn(rawOffset, 0, MAX_RUN_STITCHES)) return { error: "Invalid round marker offset" };
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return { error: "Each row needs at least one stitch step" };
  const steps: LlmStitchStep[] = [];
  const blocks: BlockJson[] = [];
  for (const item of rawSteps) {
    const parsed = parseStep(item, fallbackColour);
    if ("error" in parsed) return parsed;
    steps.push(parsed.step);
    blocks.push(parsed.block);
  }
  return {
    row: { steps, ...(rawOffset && { offset: rawOffset }) },
    block: {
      type: "knit_row",
      id: crypto.randomUUID(),
      ...(rawOffset && { fields: { OFFSET: rawOffset } }),
      inputs: { DO: { block: chain(blocks) } },
    },
  };
};

export const extractJsonText = (raw: string): string => {
  const trimmed = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  return start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
};

export const compileLlmPattern = (input: unknown): { workspace: WorkspaceJson; pattern: LlmPattern } | { error: string } => {
  let raw: unknown = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(extractJsonText(raw));
    } catch (error) {
      return { error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  if (!isObj(raw)) return { error: "Pattern JSON must be an object" };
  if (!isIntIn(raw.cast_on, 1, MAX_RUN_STITCHES)) return { error: `Invalid cast_on: ${String(raw.cast_on)}` };
  if (raw.mode !== "FLAT" && raw.mode !== "ROUND") return { error: `Invalid mode: ${String(raw.mode)}` };
  const closure = raw.closure === "gather" || raw.closure === "graft" ? raw.closure : null;
  if (raw.closure != null && !closure) return { error: "Invalid end closure" };
  if (!Array.isArray(raw.sections) || raw.sections.length === 0 || raw.sections.length > 200) {
    return { error: "Pattern must contain between 1 and 200 sections" };
  }

  const baseColour = safeColour(raw.color, DEFAULT_YARN_COLOUR);
  const sections: LlmSection[] = [];
  const bodyBlocks: BlockJson[] = [];

  for (const section of raw.sections) {
    if (!isObj(section)) return { error: "Section must be an object" };
    if (section.kind === "repeat_rows") {
      if (!isIntIn(section.times, 1, MAX_REPEAT_TIMES)) return { error: `Invalid repeat_rows times: ${String(section.times)}` };
      if (!Array.isArray(section.rows) || section.rows.length === 0) return { error: "repeat_rows needs at least one row" };
      const rows: LlmRowDef[] = [];
      const rowBlocks: BlockJson[] = [];
      for (const row of section.rows) {
        if (!isObj(row)) return { error: "Row definition must be an object" };
        const parsed = parseRow(row.steps, baseColour, row.offset);
        if ("error" in parsed) return parsed;
        rows.push(parsed.row);
        rowBlocks.push(parsed.block);
      }
      sections.push({ kind: "repeat_rows", times: section.times, rows });
      bodyBlocks.push({
        type: "knit_repeat",
        id: crypto.randomUUID(),
        fields: { TIMES: section.times },
        inputs: { DO: { block: chain(rowBlocks) } },
      });
    } else if (section.kind === "row") {
      const parsed = parseRow(section.steps, baseColour, section.offset);
      if ("error" in parsed) return parsed;
      sections.push({ kind: "row", ...parsed.row });
      bodyBlocks.push(parsed.block);
    } else {
      return { error: `Unknown section kind: ${String(section.kind)}` };
    }
  }

  const castOnBlock: BlockJson = {
    type: "knit_cast_on",
    id: crypto.randomUUID(),
    x: 22,
    y: 24,
    fields: { STITCHES: raw.cast_on, MODE: raw.mode, COLOR: baseColour, ...(closure && { CLOSURE: closure }) },
    next: { block: chain(bodyBlocks) },
  };

  return {
    pattern: {
      ...(typeof raw.name === "string" && raw.name.trim() ? { name: raw.name.trim() } : {}),
      cast_on: raw.cast_on,
      mode: raw.mode,
      ...(closure && { closure }),
      color: baseColour,
      sections,
    },
    workspace: { blocks: { languageVersion: 0, blocks: [castOnBlock] } },
  };
};

const summarizeChip = (chip: PatternChip): string => {
  if (chip.chips) return `*${chip.chips.map(summarizeChip).join(", ")}* ×${chip.times ?? 1}`;
  const meta = STITCH_TYPES[chip.block.type];
  const count = Number(chip.block.fields?.STITCHES ?? 0);
  const color = chip.block.fields?.COLOR ? ` (${chip.block.fields.COLOR})` : "";
  return `${meta?.short ?? "custom"}${count}${color}`;
};

export const buildAgentContext = (workspace: WorkspaceJson, existingGraph?: GraphSnapshot): AgentPatternContext => {
  const graph = existingGraph && existingGraph.nodes.length > 0 ? existingGraph : buildKnitting(workspace).graph;
  const parsed = readPattern(workspace, graph);
  const index = createStitchIndex(graph);
  const totalRows = Math.max(0, index.rows.length - 1);
  const mismatches = rowCounts(graph)
    .filter((row) => row.count !== row.expected)
    .slice(0, 6)
    .map((row) => `R${row.row}: ${row.count}/${row.expected}`);
  const rowsSummary = parsed.rows.slice(0, 30).map((row, idx) => {
    const first = row.rowNumbers[0] ?? idx + 1;
    const last = row.rowNumbers[row.rowNumbers.length - 1] ?? first;
    const label = first === last ? `R${first}` : `R${first}–${last}`;
    return `${label}: ${row.chips.map(summarizeChip).join(", ")}`;
  });
  return {
    cast_on: Number(parsed.castOn?.fields?.STITCHES ?? 0),
    mode: parsed.mode,
    total_rows: totalRows,
    mismatches,
    rows_summary: rowsSummary,
  };
};

export const formatAgentContext = (ctx: AgentPatternContext): string => {
  const lines = [
    `Current pattern: cast_on=${ctx.cast_on}, mode=${ctx.mode}, total_rows=${ctx.total_rows} (valid row numbers: 1..${ctx.total_rows}).`,
  ];
  if (ctx.mismatches.length > 0) lines.push(`Mismatches: ${ctx.mismatches.join(", ")}`);
  if (ctx.rows_summary.length > 0) lines.push(`Rows:\n${ctx.rows_summary.join("\n")}`);
  return lines.join("\n");
};
