import { samples } from "@/blocks/samples";
import { eachBlock, type BlockJson, type WorkspaceJson } from "@/blocks/workspaceJson";
import { buildKnitting } from "@/knitting/build";
import { readChart, writeChartCells, type ChartChanges } from "@/knitting/chart";
import {
  LLM_STITCH_MAP,
  compileLlmPattern,
  type AgentUiAction,
  type LlmStitchType,
  type VisualsPatch,
} from "@/knitting/llmPattern";
import {
  DEFAULT_YARN_COLOUR,
  duplicateBlock,
  fixPattern,
  insertBlock,
  readPattern,
  removeBlock,
  setField,
  stitchRun,
} from "@/knitting/pattern";
import { createStitchIndex } from "@/knitting/stitchIndex";

const MAX_STITCH_COUNT = 500;
const MAX_REPEAT_TIMES = 100;
const MAX_COLOR_CHANGES = 200;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const SAFE_UV_KEY_RE = /^[A-Za-z0-9_\-:.]{1,64}\|[0-9,]{1,32}\|[0-9]{1,8}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const clampInt = (value: unknown, min: number, max: number): number => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
};

const safeHex = (value: unknown): string | null => {
  const cleaned = String(value ?? "").trim().toLowerCase();
  return HEX_RE.test(cleaned) ? cleaned : null;
};

export type StudioActionContext = {
  getWorkspace: () => WorkspaceJson;
  setWorkspace: (workspace: WorkspaceJson) => void;
  paintChart: (changes: Record<string, string | null>) => void;
  focusView: (view: string, row?: number) => void;
  undo: () => void;
  redo: () => void;
  revertValid: () => void;
  controlSimulation: (action: "start" | "stop") => void;
  setVisuals: (patch: VisualsPatch) => void;
  openExport: () => void;
};

const recolorSingleRow = (workspace: WorkspaceJson, hex: string, rowNumber: number): WorkspaceJson => {
  const built = buildKnitting(workspace);
  const index = createStitchIndex(built.graph);
  const totalRows = Math.max(0, index.rows.length - 1);
  if (rowNumber < 1 || rowNumber > totalRows) return workspace;

  const copy = structuredClone(workspace);
  const parsed = readPattern(copy, built.graph);
  const matchingRow = parsed.rows.find((row) => row.rowNumbers.includes(rowNumber));

  if (matchingRow && matchingRow.rowNumbers.length === 1) {
    const targetIds = new Set<string>();
    const collect = (chips: typeof matchingRow.chips) => {
      for (const chip of chips) {
        if (chip.block.id) targetIds.add(chip.block.id);
        if (chip.chips) collect(chip.chips);
      }
    };
    collect(matchingRow.chips);
    eachBlock(copy, (block) => {
      if (block.id && targetIds.has(block.id) && block.fields && "COLOR" in block.fields) {
        block.fields = { ...block.fields, COLOR: hex };
      }
    });
    const clearOverrides: ChartChanges = {};
    for (const nodeId of index.rows[rowNumber] ?? []) {
      const address = index.addressOf(nodeId);
      if (address) clearOverrides[address] = null;
    }
    return Object.keys(clearOverrides).length > 0 ? writeChartCells(copy, clearOverrides) : copy;
  }

  const changes: ChartChanges = {};
  for (const nodeId of index.rows[rowNumber] ?? []) {
    const address = index.addressOf(nodeId);
    if (address) changes[address] = hex;
  }
  return Object.keys(changes).length > 0 ? writeChartCells(copy, changes) : workspace;
};

const recolorAll = (workspace: WorkspaceJson, hex: string): WorkspaceJson => {
  const copy = structuredClone(workspace);
  eachBlock(copy, (block) => {
    if (block.fields && "COLOR" in block.fields) {
      block.fields = { ...block.fields, COLOR: hex };
    }
  });
  return copy;
};

/** Apply one server-returned UI action to the studio and report whether it mutated the pattern workspace. */
export const applyAgentAction = (ctx: StudioActionContext, action: AgentUiAction): boolean => {
  switch (action.type) {
    case "set_pattern": {
      const compiled = compileLlmPattern(action.pattern);
      if ("error" in compiled) return false;
      ctx.setWorkspace(compiled.workspace);
      return true;
    }
    case "load_sample": {
      const match = Object.keys(samples).find((key) => key.toLowerCase() === action.name.trim().toLowerCase());
      if (!match) return false;
      ctx.setWorkspace(structuredClone(samples[match]));
      return true;
    }
    case "set_cast_on": {
      let ws = ctx.getWorkspace();
      const castOn = readPattern(ws).castOn;
      if (!castOn?.id) return false;
      if (action.stitches !== undefined) {
        ws = setField(ws, castOn.id, "STITCHES", clampInt(action.stitches, 1, MAX_STITCH_COUNT)) ?? ws;
      }
      if (action.mode === "FLAT" || action.mode === "ROUND") {
        ws = setField(ws, castOn.id, "MODE", action.mode) ?? ws;
      }
      const hex = safeHex(action.color);
      if (hex) {
        ws = setField(ws, castOn.id, "COLOR", hex) ?? ws;
      }
      ctx.setWorkspace(ws);
      return true;
    }
    case "add_row": {
      const ws = ctx.getWorkspace();
      const built = buildKnitting(ws);
      const parsed = readPattern(ws, built.graph);
      const castOn = parsed.castOn;
      if (!castOn?.id) return false;
      const stitchKey = action.stitch.trim().toLowerCase() as LlmStitchType;
      const blockType = LLM_STITCH_MAP[stitchKey] ?? "knit_knit_color";
      const lastRow = parsed.rows[parsed.rows.length - 1];
      const defaultCount = lastRow?.counts[lastRow.counts.length - 1]?.count ?? (Number(castOn.fields?.STITCHES ?? 16) || 16);
      const count = action.count ? clampInt(action.count, 1, MAX_STITCH_COUNT) : defaultCount;
      const color = safeHex(action.color) ?? String(castOn.fields?.COLOR ?? DEFAULT_YARN_COLOUR);
      const repeatTimes = clampInt(action.repeat_times ?? 1, 1, MAX_REPEAT_TIMES);
      const rowBlock: BlockJson = {
        type: "knit_row",
        id: crypto.randomUUID(),
        inputs: { DO: { block: stitchRun(blockType, count, color) } },
      };
      const toInsert: BlockJson =
        repeatTimes > 1
          ? { type: "knit_repeat", id: crypto.randomUUID(), fields: { TIMES: repeatTimes }, inputs: { DO: { block: rowBlock } } }
          : rowBlock;
      const place =
        action.position === "start" || !lastRow
          ? { after: castOn.id }
          : { after: parsed.repeats.find((r) => r.depth === 0 && r.to === parsed.rows.length)?.block.id ?? lastRow.last };
      const next = insertBlock(ws, place, toInsert);
      if (!next) return false;
      ctx.setWorkspace(next);
      return true;
    }
    case "remove_row":
    case "duplicate_row": {
      const ws = ctx.getWorkspace();
      const built = buildKnitting(ws);
      const parsed = readPattern(ws, built.graph);
      const target = parsed.rows.find((r) => r.rowNumbers.includes(action.row)) ?? parsed.rows[action.row - 1];
      const targetId = target?.rowId ?? target?.first;
      if (!targetId) return false;
      const next = action.type === "remove_row" ? removeBlock(ws, targetId) : duplicateBlock(ws, targetId);
      if (!next) return false;
      ctx.setWorkspace(next);
      return true;
    }
    case "set_color": {
      if (Array.isArray(action.changes) && action.changes.length > 0) {
        let ws = ctx.getWorkspace();
        let changed = false;
        for (const item of action.changes.slice(0, MAX_COLOR_CHANGES)) {
          const hex = safeHex(item.color);
          if (hex && Number.isInteger(item.row) && item.row >= 1) {
            ws = recolorSingleRow(ws, hex, item.row);
            changed = true;
          }
        }
        if (changed) ctx.setWorkspace(ws);
        return changed;
      }
      const hex = safeHex(action.color);
      if (!hex) return false;
      const ws = action.row !== undefined ? recolorSingleRow(ctx.getWorkspace(), hex, action.row) : recolorAll(ctx.getWorkspace(), hex);
      ctx.setWorkspace(ws);
      return true;
    }
    case "fix_pattern": {
      const fixed = fixPattern(ctx.getWorkspace());
      if (!fixed) return false;
      ctx.setWorkspace(fixed);
      return true;
    }
    case "paint_uv": {
      const sanitized: Record<string, string | null> = Object.create(null);
      let count = 0;
      for (const [key, val] of Object.entries(action.changes)) {
        if (count >= MAX_COLOR_CHANGES) break;
        if (FORBIDDEN_KEYS.has(key) || !SAFE_UV_KEY_RE.test(key)) continue;
        if (val === null) {
          sanitized[key] = null;
          count += 1;
        } else {
          const hex = safeHex(val);
          if (hex) {
            sanitized[key] = hex;
            count += 1;
          }
        }
      }
      if (count === 0) return false;
      ctx.paintChart(sanitized);
      return true;
    }
    case "clear_uv_paint": {
      const ws = ctx.getWorkspace();
      const keys = Object.keys(readChart(ws));
      if (keys.length === 0) return false;
      ctx.setWorkspace(writeChartCells(ws, Object.fromEntries(keys.map((k) => [k, null]))));
      return true;
    }
    case "history": {
      if (action.action === "undo") ctx.undo();
      else if (action.action === "redo") ctx.redo();
      else if (action.action === "revert_valid") ctx.revertValid();
      return false;
    }
    case "control_simulation": {
      ctx.controlSimulation(action.action);
      return false;
    }
    case "set_visuals": {
      const { type: _, ...patch } = action;
      ctx.setVisuals(patch);
      return false;
    }
    case "export_guide": {
      ctx.openExport();
      return false;
    }
    case "focus_view": {
      ctx.focusView(action.view, action.row);
      return false;
    }
  }
};
