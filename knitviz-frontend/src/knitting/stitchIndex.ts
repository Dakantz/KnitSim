import type { GraphSnapshot } from "@/knitgraph/snapshot";
import { chartPosition, everyPassAddress, stitchAddress, type StitchPosition } from "@/knitting/chart";

export type StitchIndex = {
  rows: number[][];
  paintKeys: Set<string>;
  blockOf(nodeId: number): string | null;
  nodesOf(blockId: string): number[];
  nodeAt(row: number, stitch: number): number | undefined;
  positionOf(nodeId: number): StitchPosition | undefined;
  addressOf(nodeId: number): string | undefined;
};

export const createStitchIndex = (graph: GraphSnapshot): StitchIndex => {
  const rowWidths = new Map<number, number>();
  graph.nodes.forEach((node) => rowWidths.set(node.rowNumber, (rowWidths.get(node.rowNumber) ?? 0) + 1));

  const rows: number[][] = [];
  const positions = new Map<number, StitchPosition>();
  const blocks = new Map<number, string | null>();
  for (const node of graph.nodes) {
    const position = chartPosition(node, rowWidths.get(node.rowNumber)!);
    (rows[position.row] ??= [])[position.stitch] = node.id;
    positions.set(node.id, position);
    blocks.set(node.id, node.blockId);
  }

  const addresses = new Map<number, string>();
  const ordinals = new Map<string, number>();
  for (const node of [...graph.nodes].sort((a, b) => a.id - b.id)) {
    if (node.blockId === null) continue;
    const pass = stitchAddress(node.blockId, node.iterations, 0);
    const ordinal = ordinals.get(pass) ?? 0;
    ordinals.set(pass, ordinal + 1);
    addresses.set(node.id, stitchAddress(node.blockId, node.iterations, ordinal));
  }
  const paintKeys = new Set([...addresses.values()].flatMap((address) => [address, everyPassAddress(address)]));

  return {
    rows,
    paintKeys,
    blockOf: (nodeId) => blocks.get(nodeId) ?? null,
    nodesOf: (blockId) => graph.nodes.filter((node) => node.blockId === blockId).map((node) => node.id),
    nodeAt: (row, stitch) => rows[row]?.[stitch],
    positionOf: (nodeId) => positions.get(nodeId),
    addressOf: (nodeId) => addresses.get(nodeId),
  };
};
