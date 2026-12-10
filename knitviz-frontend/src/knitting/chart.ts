import { KnitSide } from "@/knitgraph";
import type { GraphNodeSnapshot, GraphSnapshot } from "@/knitgraph/snapshot";
import type { WorkspaceJson } from "@/blocks/workspaceJson";
import type { StitchIndex } from "@/knitting/stitchIndex";

export const CHART_BLOCK = "knit_colour_chart";
export type ChartCells = Record<string, string>;
export type ChartChanges = Record<string, string | null>;
export type StitchPosition = { row: number; stitch: number };

export const stitchAddress = (blockId: string, iterations: number[], ordinal: number) =>
  `${blockId}|${iterations.join("/")}|${ordinal}`;

export const splitPaint = (workspace: WorkspaceJson, fromId: string, toId: string, at: number): WorkspaceJson => {
  const changes: ChartChanges = {};
  for (const [key, colour] of Object.entries(readChart(workspace))) {
    const [, blockId, passes, ordinal] = key.match(/^(.*)\|([^|]*)\|(\d+)$/) ?? [];
    if (blockId !== fromId || Number(ordinal) < at) continue;
    changes[key] = null;
    changes[`${toId}|${passes}|${Number(ordinal) - at}`] = colour;
  }
  return Object.keys(changes).length ? writeChartCells(workspace, changes) : workspace;
};

export const everyPassAddress = (address: string) => address.replace(/\|[^|]*\|(\d+)$/, "|*|$1");

export const chartPosition = (
  node: Pick<GraphNodeSnapshot, "rowNumber" | "colNumber" | "side">,
  rowWidth: number,
): StitchPosition => ({
  row: node.rowNumber,
  stitch: node.side === KnitSide.WRONG ? rowWidth - 1 - node.colNumber : node.colNumber,
});

const findChart = (workspace: WorkspaceJson) => workspace.blocks?.blocks.find((block) => block.type === CHART_BLOCK);

export const readChart = (workspace: WorkspaceJson): ChartCells => ({ ...findChart(workspace)?.extraState?.cells });

export const writeChartCells = (workspace: WorkspaceJson, changes: ChartChanges): WorkspaceJson => {
  const copy = structuredClone(workspace);
  copy.blocks ??= { languageVersion: 0, blocks: [] };
  let chart = findChart(copy);
  if (!chart) {
    chart = { type: CHART_BLOCK, x: 22, y: -40 };
    copy.blocks.blocks.push(chart);
  }
  const cells = readChart(copy);
  for (const [key, colour] of Object.entries(changes)) {
    if (colour === null) delete cells[key];
    else cells[key] = colour;
  }
  chart.extraState = { cells };
  return copy;
};

export const applyChart = (graph: GraphSnapshot, cells: ChartCells, index: StitchIndex): GraphSnapshot => ({
  ...graph,
  nodes: graph.nodes.map((node) => {
    const address = index.addressOf(node.id);
    const colour = address && (cells[address] ?? cells[everyPassAddress(address)]);
    return colour ? { ...node, color: colour } : node;
  }),
});
