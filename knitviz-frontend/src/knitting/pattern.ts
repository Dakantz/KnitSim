import { eachBlock, type BlockJson, type WorkspaceJson } from "@/blocks/workspaceJson";
import type { KnitClosure } from "@/knitgraph";
import type { GraphSnapshot } from "@/knitgraph/snapshot";
import { CHART_BLOCK, splitPaint } from "@/knitting/chart";
import { rowCounts, type RowCount } from "@/knitting/rowCounts";

export type StitchMeta = {
  plain: string;
  short: string;
  symbol: string;
  weight: number;
  delta: number;
  defaultCount: number;
};

export const STITCH_TYPES: Record<string, StitchMeta> = {
  knit_knit_color: { plain: "Knit", short: "k", symbol: "", weight: 1, delta: 0, defaultCount: 4 },
  knit_purl_color: { plain: "Purl", short: "p", symbol: "•", weight: 1, delta: 0, defaultCount: 4 },
  knit_yo: { plain: "Yarn over", short: "yo", symbol: "○", weight: 0.5, delta: 1, defaultCount: 1 },
  knit_k2tog: { plain: "K2tog", short: "k2tog", symbol: "/", weight: 2, delta: -1, defaultCount: 1 },
  knit_ssk: { plain: "SSK", short: "ssk", symbol: "\\", weight: 2, delta: -1, defaultCount: 1 },
  knit_m1: { plain: "Make 1", short: "m", symbol: "M", weight: 0.5, delta: 1, defaultCount: 1 },
  knit_slip: { plain: "Slip", short: "sl", symbol: "V", weight: 1, delta: 0, defaultCount: 1 },
  knit_bind_off: { plain: "Bind off", short: "BO", symbol: "⌒", weight: 1, delta: -1, defaultCount: 4 },
};

export const CUSTOM_WEIGHT = 2;

const DECREASE_TYPES = ["knit_k2tog", "knit_ssk"];

export const chipStitchWidth = (chip: PatternChip): number => {
  if (chip.chips) return chip.chips.reduce((sum, inner) => sum + chipStitchWidth(inner), 0) * (chip.times ?? 0);
  if (!STITCH_TYPES[chip.block.type]) return CUSTOM_WEIGHT;
  const perStitch = DECREASE_TYPES.includes(chip.block.type) ? 2 : 1;
  return perStitch * Math.max(0, Number(chip.block.fields?.STITCHES ?? 0));
};

export const repeatStitchWidth = (repeat: PatternChip) => chipStitchWidth(repeat);

export const rowStitchWidth = (row: Pick<PatternRow, "chips">) =>
  row.chips.reduce((sum, chip) => sum + chipStitchWidth(chip), 0);
export const MAX_RUN_STITCHES = 5000;
export const MAX_REPEAT_TIMES = 500;
export const DEFAULT_YARN_COLOUR = "#3366ff";

export type KnitModeValue = "FLAT" | "ROUND";
export type PatternChip = { block: BlockJson; weight: number; times?: number; chips?: PatternChip[] };
export type PatternRow = {
  markerOffset: number;
  first: string;
  last: string;
  rowId: string | null;
  chips: PatternChip[];
  depth: number;
  parentRepeatId: string | null;
  rowNumber: number | null;
  rowNumbers: number[];
  counts: RowCount[];
};
export type PatternRepeat = { block: BlockJson; depth: number; from: number; to: number };
export type PatternModel = {
  castOn: BlockJson | null;
  closure: KnitClosure;
  mode: KnitModeValue;
  rows: PatternRow[];
  repeats: PatternRepeat[];
  depth: number;
  loose: { count: number; firstId: string | null };
};
export type Place = { before: string } | { after: string } | { into: string };
export type RowMoveTargets = {
  up: Place | null;
  down: Place | null;
  intoAbove: Place | null;
  intoBelow: Place | null;
  outBefore: Place | null;
  outAfter: Place | null;
};

const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

const chainOf = (block: BlockJson | undefined) => {
  const blocks: BlockJson[] = [];
  for (let current = block; current; current = current.next?.block) blocks.push(current);
  return blocks;
};

const isInlineGroup = (block: BlockJson): boolean => {
  if (block.type !== "knit_repeat") return false;
  const body = chainOf(block.inputs?.DO?.block);
  return (
    body.length > 0 &&
    body.every(
      (inner) => inner.type !== "knit_row" && inner.type !== "knit_end_row" && (inner.type !== "knit_repeat" || isInlineGroup(inner)),
    )
  );
};

const readChip = (block: BlockJson): PatternChip => {
  if (block.type === "knit_repeat") {
    const chips = chainOf(block.inputs?.DO?.block).map(readChip);
    const weight = chips.reduce((sum, chip) => sum + chip.weight, 0);
    return { block, weight, times: Math.max(0, Math.floor(Number(block.fields?.TIMES ?? 0))), chips };
  }
  const meta = STITCH_TYPES[block.type];
  return { block, weight: meta ? meta.weight * Math.max(0, Number(block.fields?.STITCHES ?? 0)) : CUSTOM_WEIGHT };
};

const idsOf = (chips: PatternChip[]): string[] =>
  chips.flatMap((chip) => (chip.block.id ? [chip.block.id, ...idsOf(chip.chips ?? [])] : idsOf(chip.chips ?? [])));

const graphRowsOf = (graph?: GraphSnapshot) => {
  const rows = new Map<string, number[]>();
  for (const node of graph?.nodes ?? []) {
    if (!node.blockId) continue;
    const list = rows.get(node.blockId);
    if (list) list.push(node.rowNumber);
    else rows.set(node.blockId, [node.rowNumber]);
  }
  return rows;
};

export const readPattern = (workspace: WorkspaceJson, graph?: GraphSnapshot): PatternModel => {
  const pattern: PatternModel = {
    castOn: null,
    closure: null,
    mode: "FLAT",
    rows: [],
    repeats: [],
    depth: 0,
    loose: { count: 0, firstId: null },
  };
  const top = workspace.blocks?.blocks ?? [];
  const head = top.find((block) => block.type === "knit_cast_on");
  const graphRows = graphRowsOf(graph);
  const counts = graph ? rowCounts(graph) : [];
  const addRow = (
    first: string,
    last: string,
    rowId: string | null,
    chips: PatternChip[],
    depth: number,
    parentRepeatId: string | null,
    markerOffset = 0,
  ) => {
    const passes = [...new Set(idsOf(chips).flatMap((id) => graphRows.get(id) ?? []))].sort((a, b) => a - b);
    const rowCounted = passes.flatMap((row) => counts.filter((count) => count.row === row));
    pattern.rows.push({
      first,
      last,
      rowId,
      markerOffset,
      chips,
      depth,
      parentRepeatId,
      rowNumber: passes[0] ?? null,
      rowNumbers: passes,
      counts: rowCounted,
    });
  };
  const walk = (blocks: BlockJson[], depth: number, parentRepeatId: string | null) => {
    pattern.depth = Math.max(pattern.depth, depth);
    let loose: BlockJson[] = [];
    const closeLoose = (endRow?: BlockJson) => {
      if (loose.length) addRow(loose[0].id!, (endRow ?? loose[loose.length - 1]).id!, null, loose.map(readChip), depth, parentRepeatId);
      loose = [];
    };
    for (const block of blocks) {
      if (block.type === "knit_row") {
        closeLoose();
        const chips = chainOf(block.inputs?.DO?.block).map(readChip);
        addRow(block.id!, block.id!, block.id!, chips, depth, parentRepeatId, Number(block.fields?.OFFSET ?? 0));
      } else if (block.type === "knit_repeat" && !isInlineGroup(block)) {
        closeLoose();
        const from = pattern.rows.length;
        walk(chainOf(block.inputs?.DO?.block), depth + 1, block.id ?? null);
        pattern.repeats.push({ block, depth, from, to: pattern.rows.length });
      } else if (block.type === "knit_end_row") closeLoose(block);
      else loose.push(block);
    }
    closeLoose();
  };
  if (head) {
    pattern.castOn = head;
    const closure = head.fields?.CLOSURE;
    if (closure === "gather" || closure === "graft") pattern.closure = closure;
    pattern.mode = head.fields?.MODE === "ROUND" ? "ROUND" : "FLAT";
    walk(chainOf(head.next?.block), 0, null);
  }
  const others = top.filter((block) => block !== head && block.type !== CHART_BLOCK);
  eachBlock({ blocks: { languageVersion: 0, blocks: others } }, () => pattern.loose.count++);
  pattern.loose.firstId = others[0]?.id ?? null;
  return pattern;
};

export const patternPalette = (workspace: WorkspaceJson): string[] => {
  const colours: string[] = [];
  const seen = new Set<string>();
  eachBlock(workspace, (block) => {
    const raw = block.fields?.COLOR;
    if (typeof raw !== "string" || !HEX_COLOUR.test(raw)) return;
    const normalized = raw.toLowerCase();
    if (seen.has(normalized)) return;
    seen.add(normalized);
    colours.push(normalized);
  });
  return colours;
};

type Slot = { block?: BlockJson; top: boolean; set: (block: BlockJson | undefined) => void };

const wrap = (...blocks: BlockJson[]): WorkspaceJson => ({ blocks: { languageVersion: 0, blocks } });

const slotOf = (workspace: WorkspaceJson, id: string): Slot | undefined => {
  const top = workspace.blocks?.blocks ?? [];
  const index = top.findIndex((block) => block.id === id);
  if (index >= 0) return { block: top[index], top: true, set: (block) => (block ? (top[index] = block) : top.splice(index, 1)) };
  let found: Slot | undefined;
  eachBlock(workspace, (parent) => {
    if (parent.next?.block?.id === id)
      found = { block: parent.next.block, top: false, set: (block) => (block ? (parent.next = { block }) : delete parent.next) };
    for (const input of Object.values(parent.inputs ?? {}))
      if (input.block?.id === id) found = { block: input.block, top: false, set: (block) => (block ? (input.block = block) : delete input.block) };
  });
  return found;
};

export const findBlock = (workspace: WorkspaceJson, id: string) => {
  let found: BlockJson | undefined;
  eachBlock(workspace, (block) => {
    if (block.id === id) found = block;
  });
  return found;
};

const newId = () => crypto.randomUUID();

export const stitchRun = (type: string, STITCHES: number, COLOR: string): BlockJson => ({
  type,
  id: newId(),
  fields: { STITCHES, COLOR },
});

const unpin = (block: BlockJson) => {
  delete block.x;
  delete block.y;
  return block;
};

const reidSubtree = (block: BlockJson): BlockJson => {
  const clone = unpin(structuredClone(block));
  delete clone.next;
  eachBlock(wrap(clone), (inner) => {
    inner.id = newId();
  });
  return clone;
};

const fill = (slot: Slot, block: BlockJson | undefined) => {
  if (block) unpin(block);
  if (block && slot.top && slot.block?.x !== undefined) Object.assign(block, { x: slot.block.x, y: slot.block.y });
  slot.set(block);
};

const linkNext = (block: BlockJson, next: BlockJson | undefined) => {
  if (next) block.next = { block: unpin(next) };
  else delete block.next;
};

const lastOf = (block: BlockJson) => chainOf(block).pop()!;

const insertAfter = (block: BlockJson, added: BlockJson) => {
  linkNext(lastOf(added), block.next?.block);
  linkNext(block, added);
};

const insertBefore = (slot: Slot, added: BlockJson) => {
  const old = slot.block;
  fill(slot, added);
  linkNext(lastOf(added), old);
};

const hasBody = (block: BlockJson) => block.type === "knit_row" || block.type === "knit_repeat";

const appendInto = (block: BlockJson, added: BlockJson) => {
  const last = chainOf(block.inputs?.DO?.block).pop();
  if (last) insertAfter(last, added);
  else block.inputs = { ...block.inputs, DO: { block: unpin(added) } };
};

const remove = (workspace: WorkspaceJson, id: string) => {
  const slot = slotOf(workspace, id)!;
  const block = slot.block!;
  fill(slot, block.next?.block);
  delete block.next;
  return block;
};

const targetOf = (place: Place) => ("into" in place ? place.into : "after" in place ? place.after : place.before);

const rowContained = (workspace: WorkspaceJson) => {
  const ids = new Set<string>();
  const visit = (first: BlockJson | undefined, inRow: boolean) => {
    for (const block of chainOf(first)) {
      if (inRow && block.id) ids.add(block.id);
      Object.values(block.inputs ?? {}).forEach((input) => visit(input.block, inRow || block.type === "knit_row"));
    }
  };
  workspace.blocks?.blocks.forEach((block) => visit(block, false));
  return ids;
};

const containsRowBlock = (block: BlockJson) => {
  let hasRow = false;
  eachBlock(wrap({ ...block, next: undefined }), (inner) => {
    if (inner.type === "knit_row" || inner.type === "knit_end_row") hasRow = true;
  });
  return hasRow;
};

const landsInsideRow = (workspace: WorkspaceJson, place: Place) => {
  const target = findBlock(workspace, targetOf(place));
  if (!target) return false;
  if ("into" in place && target.type === "knit_row") return true;
  return rowContained(workspace).has(target.id!);
};

const insertAt = (workspace: WorkspaceJson, place: Place, added: BlockJson) => {
  if (containsRowBlock(added) && landsInsideRow(workspace, place)) return false;
  if ("before" in place) {
    const slot = slotOf(workspace, place.before);
    if (!slot || slot.top) return false;
    insertBefore(slot, added);
    return true;
  }
  const target = findBlock(workspace, targetOf(place));
  if (!target || ("into" in place && !hasBody(target))) return false;
  if ("into" in place) appendInto(target, added);
  else insertAfter(target, added);
  return true;
};

const edited = (workspace: WorkspaceJson, change: (copy: WorkspaceJson) => boolean): WorkspaceJson | null => {
  const copy = structuredClone(workspace);
  return change(copy) ? copy : null;
};

const isRunType = (type: string) => Object.prototype.hasOwnProperty.call(STITCH_TYPES, type);
const isRunOrCastOn = (type: string) => isRunType(type) || type === "knit_cast_on";
const isBoundedInt = (max: number) => (value: string | number) =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;

const FIELD_RULES: Record<string, [owner: (type: string) => boolean, valid: (value: string | number) => boolean]> = {
  STITCHES: [isRunOrCastOn, isBoundedInt(MAX_RUN_STITCHES)],
  COLOR: [isRunOrCastOn, (value) => typeof value === "string" && HEX_COLOUR.test(value)],
  MODE: [(type) => type === "knit_cast_on", (value) => value === "FLAT" || value === "ROUND"],
  CLOSURE: [(type) => type === "knit_cast_on", (value) => value === "open" || value === "gather" || value === "graft"],
  OFFSET: [(type) => type === "knit_row", (value) => value === 0 || isBoundedInt(MAX_RUN_STITCHES)(value)],
  TIMES: [(type) => type === "knit_repeat", isBoundedInt(MAX_REPEAT_TIMES)],
};

const idsWithin = (block: BlockJson) => {
  const ids: string[] = [];
  eachBlock(wrap(block), (inner) => {
    if (inner.id) ids.push(inner.id);
  });
  return ids;
};

const locate = (workspace: WorkspaceJson, id: string) => {
  let found: { block: BlockJson; repeats: number } | undefined;
  const visit = (first: BlockJson | undefined, repeats: number) => {
    for (const block of chainOf(first)) {
      if (block.id === id) found = { block, repeats };
      Object.values(block.inputs ?? {}).forEach((input) => visit(input.block, repeats + Number(block.type === "knit_repeat")));
    }
  };
  workspace.blocks?.blocks.forEach((block) => visit(block, 0));
  return found;
};

export const stitchPasses = (workspace: WorkspaceJson, graph: GraphSnapshot, id: string): number[][] => {
  const found = locate(workspace, id);
  if (!found) return [];
  const within = new Set(idsWithin({ ...found.block, next: undefined }));
  const nodes = graph.nodes.filter((node) => node.blockId !== null && within.has(node.blockId));
  if (found.block.type !== "knit_repeat") return [nodes.map((node) => node.id)];
  const times = Math.max(0, Math.floor(Number(found.block.fields?.TIMES ?? 0)));
  return Array.from({ length: times }, (_, pass) =>
    nodes.filter((node) => node.iterations[found.repeats] === pass).map((node) => node.id),
  );
};

const isBetweenRows = (workspace: WorkspaceJson, place: Place) => {
  const target = findBlock(workspace, targetOf(place));
  if (!target || rowContained(workspace).has(target.id!)) return false;
  if ("into" in place) return target.type === "knit_repeat";
  if ("after" in place && target.type === "knit_cast_on") return true;
  return ["knit_row", "knit_end_row", "knit_repeat"].includes(target.type);
};

export const createStarterPattern = (
  stitches = 20,
  mode: KnitModeValue = "FLAT",
  color = DEFAULT_YARN_COLOUR,
): WorkspaceJson => {
  const safeStitches = isBoundedInt(MAX_RUN_STITCHES)(stitches) ? stitches : 20;
  const safeColor = HEX_COLOUR.test(color) ? color : DEFAULT_YARN_COLOUR;
  const firstRow: BlockJson = {
    type: "knit_row",
    id: newId(),
    inputs: { DO: { block: stitchRun("knit_knit_color", safeStitches, safeColor) } },
  };
  const castOn: BlockJson = {
    type: "knit_cast_on",
    id: newId(),
    x: 22,
    y: 24,
    fields: { STITCHES: safeStitches, MODE: mode, COLOR: safeColor },
    next: { block: firstRow },
  };
  return { blocks: { languageVersion: 0, blocks: [castOn] } };
};

export const createCastOn = (
  workspace: WorkspaceJson,
  stitches = 20,
  mode: KnitModeValue = "FLAT",
  color = DEFAULT_YARN_COLOUR,
) =>
  edited(workspace, (copy) => {
    if (!isBoundedInt(MAX_RUN_STITCHES)(stitches) || (mode !== "FLAT" && mode !== "ROUND") || !HEX_COLOUR.test(color)) return false;
    copy.blocks ??= { languageVersion: 0, blocks: [] };
    if (copy.blocks.blocks.some((block) => block.type === "knit_cast_on")) return false;
    const starter = createStarterPattern(stitches, mode, color).blocks!.blocks[0];
    copy.blocks.blocks.unshift(starter);
    return true;
  });

export const setRunType = (workspace: WorkspaceJson, id: string, type: string) =>
  edited(workspace, (copy) => {
    const block = findBlock(copy, id);
    if (!block || !isRunType(block.type) || !isRunType(type)) return false;
    block.type = type;
    return true;
  });

export const setField = (workspace: WorkspaceJson, id: string, field: string, value: string | number) =>
  edited(workspace, (copy) => {
    const block = findBlock(copy, id);
    const rule = FIELD_RULES[field];
    if (!block || !rule || !rule[0](block.type) || !rule[1](value)) return false;
    block.fields = { ...block.fields, [field]: value };
    return true;
  });

const sameRunStyle = (a: BlockJson, b: BlockJson) =>
  isRunType(a.type) &&
  a.type === b.type &&
  String(a.fields?.COLOR ?? "").toLowerCase() === String(b.fields?.COLOR ?? "").toLowerCase();

export const mergeRuns = (workspace: WorkspaceJson, ids: string[]): WorkspaceJson | null => {
  const wanted = new Set(ids);
  if (ids.length < 2 || wanted.size !== ids.length) return null;
  const copy = structuredClone(workspace);
  for (const id of ids) {
    const slot = slotOf(copy, id);
    const stretch = chainOf(slot?.block).slice(0, ids.length);
    if (!slot || stretch.length !== ids.length || !stretch.every((block) => wanted.has(block.id!))) continue;
    const first = stretch[0];
    if (!stretch.every((block) => sameRunStyle(first, block))) return null;
    const total = stretch.reduce((sum, block) => sum + Math.max(0, Number(block.fields?.STITCHES ?? 0)), 0);
    if (!isBoundedInt(MAX_RUN_STITCHES)(total)) return null;
    const last = stretch[stretch.length - 1];
    first.fields = { ...first.fields, STITCHES: total };
    linkNext(first, last.next?.block);
    return copy;
  }
  return null;
};

export const mergeableNeighbors = (workspace: WorkspaceJson, id: string): { prev: string | null; next: string | null } => {
  const empty = { prev: null, next: null };
  let result = empty;
  const visit = (first: BlockJson | undefined) => {
    const chain = chainOf(first);
    const index = chain.findIndex((block) => block.id === id);
    if (index >= 0) {
      const current = chain[index];
      const count = Number(current.fields?.STITCHES ?? 0);
      const prev = chain[index - 1];
      const next = chain[index + 1];
      result = {
        prev:
          prev && sameRunStyle(current, prev) && count + Number(prev.fields?.STITCHES ?? 0) <= MAX_RUN_STITCHES
            ? prev.id ?? null
            : null,
        next:
          next && sameRunStyle(current, next) && count + Number(next.fields?.STITCHES ?? 0) <= MAX_RUN_STITCHES
            ? next.id ?? null
            : null,
      };
      return true;
    }
    return chain.some((block) => Object.values(block.inputs ?? {}).some((input) => visit(input.block)));
  };
  workspace.blocks?.blocks.some((block) => visit(block));
  return result;
};

export const splitRun = (workspace: WorkspaceJson, id: string, at: number): WorkspaceJson | null => {
  const copy = structuredClone(workspace);
  const block = findBlock(copy, id);
  const total = Number(block?.fields?.STITCHES);
  if (!block || !isRunType(block.type) || !Number.isInteger(at) || at <= 0 || at >= total) return null;
  const tail: BlockJson = { type: block.type, id: newId(), fields: { ...block.fields, STITCHES: total - at } };
  block.fields = { ...block.fields, STITCHES: at };
  insertAfter(block, tail);
  return splitPaint(copy, id, tail.id!, at);
};

export const duplicateBlock = (workspace: WorkspaceJson, id: string) =>
  edited(workspace, (copy) => {
    const block = findBlock(copy, id);
    if (!block || block.type === "knit_cast_on") return false;
    insertAfter(block, reidSubtree(block));
    return true;
  });

export const removeBlock = (workspace: WorkspaceJson, id: string) =>
  edited(workspace, (copy) => {
    const block = findBlock(copy, id);
    if (!block || block.type === "knit_cast_on") return false;
    remove(copy, id);
    return true;
  });

export const insertBlock = (workspace: WorkspaceJson, place: Place, block: BlockJson) =>
  edited(
    workspace,
    (copy) =>
      block.type !== "knit_cast_on" &&
      !idsWithin(block).some((id) => findBlock(copy, id)) &&
      insertAt(copy, place, structuredClone(block)),
  );

export const moveBlock = (workspace: WorkspaceJson, id: string, place: Place) =>
  edited(workspace, (copy) => {
    const block = findBlock(copy, id);
    if (!block || block.type === "knit_cast_on" || idsWithin({ ...block, next: undefined }).includes(targetOf(place))) return false;
    return insertAt(copy, place, remove(copy, id));
  });

export const insertSplittingBlock = (
  workspace: WorkspaceJson,
  sourceId: string,
  targetId: string,
  ratio = 0.5,
): WorkspaceJson | null => {
  if (sourceId === targetId) return null;
  let copy = structuredClone(workspace);
  const source = findBlock(copy, sourceId);
  const target = findBlock(copy, targetId);
  if (!source || !target || source.type === "knit_cast_on" || target.type === "knit_cast_on") return null;
  if (containsRowBlock(source)) return null;
  const sourceSubtree = idsWithin({ ...source, next: undefined });
  const targetSubtree = idsWithin({ ...target, next: undefined });
  if (sourceSubtree.includes(targetId) || targetSubtree.includes(sourceId)) return null;

  if (isInlineGroup(target)) {
    const moved = unpin(remove(copy, sourceId));
    const freshTarget = findBlock(copy, targetId);
    if (!freshTarget) return null;
    appendInto(freshTarget, moved);
    return copy;
  }

  if (!isRunType(target.type)) return null;
  const total = Number(target.fields?.STITCHES ?? 0);
  const moved = unpin(remove(copy, sourceId));
  const freshTarget = findBlock(copy, targetId);
  if (!freshTarget) return null;

  if (total >= 2) {
    const clamped = Math.min(1, Math.max(0, ratio));
    const at = Math.max(1, Math.min(total - 1, Math.round(clamped * total)));
    const tail: BlockJson = { type: freshTarget.type, id: newId(), fields: { ...freshTarget.fields, STITCHES: total - at } };
    freshTarget.fields = { ...freshTarget.fields, STITCHES: at };
    insertAfter(freshTarget, moved);
    insertAfter(moved, tail);
    copy = splitPaint(copy, targetId, tail.id!, at);
    return copy;
  }

  if (ratio < 0.5) {
    const slot = slotOf(copy, targetId);
    if (!slot || slot.top) return null;
    insertBefore(slot, moved);
    return copy;
  }
  insertAfter(freshTarget, moved);
  return copy;
};

export const replaceBlock = (workspace: WorkspaceJson, sourceId: string, targetId: string) =>
  edited(workspace, (copy) => {
    if (sourceId === targetId) return false;
    const source = findBlock(copy, sourceId);
    const target = findBlock(copy, targetId);
    if (!source || !target || source.type === "knit_cast_on" || target.type === "knit_cast_on") return false;
    const sourceSubtree = idsWithin({ ...source, next: undefined });
    const targetSubtree = idsWithin({ ...target, next: undefined });
    if (sourceSubtree.includes(targetId) || targetSubtree.includes(sourceId)) return false;
    const sourceIsRow = source.type === "knit_row" || isRowRepeat(source);
    const targetIsRow = target.type === "knit_row" || isRowRepeat(target);
    if (sourceIsRow !== targetIsRow) return false;
    const moved = remove(copy, sourceId);
    const targetSlot = slotOf(copy, targetId);
    if (!targetSlot?.block) return false;
    linkNext(moved, targetSlot.block.next?.block);
    fill(targetSlot, moved);
    return true;
  });

export const moveRunToNewRow = (workspace: WorkspaceJson, id: string, place: Place) =>
  edited(workspace, (copy) => {
    const block = findBlock(copy, id);
    if (!block || (!isRunType(block.type) && !isInlineGroup(block)) || !isBetweenRows(copy, place)) return false;
    const run = unpin(remove(copy, id));
    return insertAt(copy, place, { type: "knit_row", id: newId(), inputs: { DO: { block: run } } });
  });

export const wrapInRepeat = (workspace: WorkspaceJson, ids: string[], times = 2) =>
  edited(workspace, (copy) => {
    const wanted = new Set(ids);
    if (!ids.length || wanted.size !== ids.length || !isBoundedInt(MAX_REPEAT_TIMES)(times)) return false;
    for (const id of ids) {
      const slot = slotOf(copy, id);
      const stretch = chainOf(slot?.block).slice(0, ids.length);
      if (!slot || stretch.length !== ids.length || !stretch.every((block) => wanted.has(block.id!))) continue;
      if (stretch.some((block) => block.type === "knit_cast_on")) return false;
      const last = stretch[stretch.length - 1];
      const repeat: BlockJson = { type: "knit_repeat", id: newId(), fields: { TIMES: times }, inputs: { DO: { block: stretch[0] } } };
      linkNext(repeat, last.next?.block);
      delete last.next;
      fill(slot, repeat);
      unpin(stretch[0]);
      return true;
    }
    return false;
  });

export const unwrapRepeat = (workspace: WorkspaceJson, id: string) =>
  edited(workspace, (copy) => {
    const block = findBlock(copy, id);
    if (block?.type !== "knit_repeat") return false;
    const body = block.inputs?.DO?.block;
    if (body) linkNext(lastOf(body), block.next?.block);
    fill(slotOf(copy, id)!, body ?? block.next?.block);
    return true;
  });

const isRowRepeat = (block: BlockJson) => block.type === "knit_repeat" && !isInlineGroup(block);

const LOOP_COST: Record<string, [consumed: number, produced: number]> = {
  knit_knit_color: [1, 1],
  knit_purl_color: [1, 1],
  knit_slip: [1, 1],
  knit_k2tog: [2, 1],
  knit_ssk: [2, 1],
  knit_yo: [0, 1],
  knit_m1: [0, 1],
  knit_bind_off: [1, 0],
};

const isNeutralRun = (type: string) => type === "knit_knit_color" || type === "knit_purl_color" || type === "knit_slip";

const measureChain = (first: BlockJson | undefined): { consumed: number; produced: number } => {
  let consumed = 0;
  let produced = 0;
  const walk = (head: BlockJson | undefined) => {
    for (const block of chainOf(head)) {
      if (block.type === "knit_repeat") {
        const times = Math.max(1, Math.floor(Number(block.fields?.TIMES ?? 1)));
        for (let i = 0; i < times; i++) walk(block.inputs?.DO?.block);
      } else if (LOOP_COST[block.type]) {
        const [c, p] = LOOP_COST[block.type];
        const count = Math.max(0, Math.floor(Number(block.fields?.STITCHES ?? 0)));
        consumed += count * c;
        produced += count * p;
      }
    }
  };
  walk(first);
  return { consumed, produced };
};

const repairRowBody = (row: BlockJson, live: number, fallbackColour: string): number => {
  if (live <= 0) return 0;
  let body = row.inputs?.DO?.block;
  if (!body) {
    row.inputs = { ...row.inputs, DO: { block: stitchRun("knit_knit_color", live, fallbackColour) } };
    return live;
  }

  const topBlocks = () => chainOf(row.inputs?.DO?.block);
  const topRuns = topBlocks();
  if (topRuns.length === 1 && topRuns[0].type === "knit_bind_off") {
    topRuns[0].fields = { ...topRuns[0].fields, STITCHES: Math.min(MAX_RUN_STITCHES, live) };
    return 0;
  }

  let stats = measureChain(row.inputs?.DO?.block);
  let diff = live - stats.consumed;
  if (diff === 0) return stats.produced;

  if (diff > 0) {
    const neutral = topBlocks()
      .filter((b) => isNeutralRun(b.type))
      .sort((a, b) => Number(b.fields?.STITCHES ?? 0) - Number(a.fields?.STITCHES ?? 0))[0];
    if (neutral) {
      const nextCount = Math.min(MAX_RUN_STITCHES, Number(neutral.fields?.STITCHES ?? 0) + diff);
      neutral.fields = { ...neutral.fields, STITCHES: nextCount };
    } else {
      const colour = String(topBlocks()[0]?.fields?.COLOR ?? fallbackColour);
      appendInto(row, stitchRun("knit_knit_color", Math.min(MAX_RUN_STITCHES, diff), colour));
    }
    return measureChain(row.inputs?.DO?.block).produced;
  }

  let excess = -diff;

  const repeats = topBlocks().filter((b) => b.type === "knit_repeat");
  if (repeats.length === 1 && topBlocks().length === 1) {
    const rep = repeats[0];
    const times = Math.max(1, Math.floor(Number(rep.fields?.TIMES ?? 1)));
    const perPass = measureChain(rep.inputs?.DO?.block).consumed;
    if (perPass > 0 && excess % perPass === 0) {
      const nextTimes = times - excess / perPass;
      if (nextTimes >= 1) {
        rep.fields = { ...rep.fields, TIMES: nextTimes };
        return measureChain(row.inputs?.DO?.block).produced;
      }
    }
  }

  const shrinkRuns = (blocks: BlockJson[], predicate: (b: BlockJson) => boolean, minKeep: number) => {
    const candidates = blocks
      .filter(predicate)
      .sort((a, b) => Number(b.fields?.STITCHES ?? 0) - Number(a.fields?.STITCHES ?? 0));
    for (const block of candidates) {
      if (excess <= 0) break;
      const [c] = LOOP_COST[block.type] ?? [0, 0];
      if (c <= 0) continue;
      const count = Math.max(0, Math.floor(Number(block.fields?.STITCHES ?? 0)));
      const removable = Math.max(0, count - minKeep);
      const cut = Math.min(removable, Math.ceil(excess / c));
      if (cut > 0) {
        block.fields = { ...block.fields, STITCHES: count - cut };
        excess -= cut * c;
      }
    }
  };

  shrinkRuns(topBlocks(), (b) => isNeutralRun(b.type), 1);
  if (excess > 0) {
    for (const rep of topBlocks().filter((b) => b.type === "knit_repeat")) {
      if (excess <= 0) break;
      const times = Math.max(1, Math.floor(Number(rep.fields?.TIMES ?? 1)));
      const perPass = measureChain(rep.inputs?.DO?.block).consumed;
      if (times > 1 && perPass > 0) {
        const drop = Math.min(times - 1, Math.floor(excess / perPass));
        if (drop > 0) {
          rep.fields = { ...rep.fields, TIMES: times - drop };
          excess -= drop * perPass;
        }
      }
    }
  }

  const pruneZeroRuns = (head: BlockJson | undefined): BlockJson | undefined => {
    const kept: BlockJson[] = [];
    for (const block of chainOf(head)) {
      if (block.type === "knit_repeat") {
        const inner = pruneZeroRuns(block.inputs?.DO?.block);
        if (inner) {
          block.inputs = { ...block.inputs, DO: { block: inner } };
          kept.push(block);
        }
      } else if (LOOP_COST[block.type] && Number(block.fields?.STITCHES ?? 0) <= 0) {
        continue;
      } else {
        kept.push(block);
      }
    }
    for (let i = 0; i < kept.length; i++) linkNext(kept[i], kept[i + 1]);
    return kept[0];
  };

  if (excess > 0) {
    const allRuns: BlockJson[] = [];
    eachBlock(wrap({ ...row, next: undefined }), (b) => {
      if (b !== row && LOOP_COST[b.type]) allRuns.push(b);
    });
    shrinkRuns(allRuns, (b) => isNeutralRun(b.type), 0);
    if (excess > 0) shrinkRuns(allRuns, (b) => (LOOP_COST[b.type]?.[0] ?? 0) > 0, 0);
    const cleaned = pruneZeroRuns(row.inputs?.DO?.block);
    if (cleaned) row.inputs = { ...row.inputs, DO: { block: cleaned } };
    else {
      const colour = String(body.fields?.COLOR ?? fallbackColour);
      row.inputs = { ...row.inputs, DO: { block: stitchRun("knit_knit_color", live, colour) } };
    }
  }

  stats = measureChain(row.inputs?.DO?.block);
  const remaining = live - stats.consumed;
  if (remaining > 0) {
    const colour = String(topBlocks()[0]?.fields?.COLOR ?? fallbackColour);
    appendInto(row, stitchRun("knit_knit_color", Math.min(MAX_RUN_STITCHES, remaining), colour));
    stats = measureChain(row.inputs?.DO?.block);
  }
  return stats.produced;
};

export const fixPattern = (workspace: WorkspaceJson): WorkspaceJson | null => {
  const copy = structuredClone(workspace);
  const castOn = copy.blocks?.blocks.find((block) => block.type === "knit_cast_on");
  if (!castOn) return null;
  let live = Math.max(1, Math.floor(Number(castOn.fields?.STITCHES ?? 0)));
  const fallbackColour = String(castOn.fields?.COLOR ?? DEFAULT_YARN_COLOUR);

  const walkRows = (first: BlockJson | undefined) => {
    for (const block of chainOf(first)) {
      if (block.type === "knit_row") {
        live = repairRowBody(block, Math.max(1, live), fallbackColour);
      } else if (block.type === "knit_repeat") {
        const times = Math.max(1, Math.floor(Number(block.fields?.TIMES ?? 1)));
        const before = live;
        walkRows(block.inputs?.DO?.block);
        if (times > 1 && live !== before) {
          const delta = live - before;
          live = Math.max(1, before + delta * times);
        }
      }
    }
  };

  walkRows(castOn.next?.block);
  return JSON.stringify(copy) === JSON.stringify(workspace) ? null : copy;
};

export const rowMoveTargets = (workspace: WorkspaceJson, id: string): RowMoveTargets => {
  const empty: RowMoveTargets = { up: null, down: null, intoAbove: null, intoBelow: null, outBefore: null, outAfter: null };
  const head = workspace.blocks?.blocks.find((block) => block.type === "knit_cast_on");
  if (!head) return empty;
  let result = empty;
  const search = (chain: BlockJson[], parentRepeatId: string | null) => {
    const index = chain.findIndex((block) => block.id === id);
    if (index >= 0) {
      const prev = chain[index - 1];
      const next = chain[index + 1];
      const belowFirst = next && isRowRepeat(next) ? next.inputs?.DO?.block : undefined;
      result = {
        up: prev ? { before: prev.id! } : null,
        down: next ? { after: next.id! } : null,
        intoAbove: prev && isRowRepeat(prev) ? { into: prev.id! } : null,
        intoBelow: next && isRowRepeat(next) ? (belowFirst?.id ? { before: belowFirst.id } : { into: next.id! }) : null,
        outBefore: parentRepeatId ? { before: parentRepeatId } : null,
        outAfter: parentRepeatId ? { after: parentRepeatId } : null,
      };
      return true;
    }
    for (const block of chain) {
      if (isRowRepeat(block) && search(chainOf(block.inputs?.DO?.block), block.id!)) return true;
    }
    return false;
  };
  search(chainOf(head.next?.block), null);
  return result;
};
