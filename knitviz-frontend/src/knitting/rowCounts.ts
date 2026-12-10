import { KnitNodeType } from "@/knitgraph";
import type { GraphSnapshot } from "@/knitgraph/snapshot";

export type RowCount = { row: number; count: number; expected: number };

const CHANGE: Partial<Record<KnitNodeType, number>> = {
  [KnitNodeType.DECREASE]: -1,
  [KnitNodeType.YARN_OVER]: 1,
  [KnitNodeType.INCREASE]: 1,
  [KnitNodeType.BIND_OFF]: -1,
};

export const rowCounts = (graph: GraphSnapshot): RowCount[] => {
  const rows: { count: number; change: number }[] = [];
  for (const node of graph.nodes) {
    const row = (rows[node.rowNumber] ??= { count: 0, change: 0 });
    if (node.type !== KnitNodeType.BIND_OFF) row.count++;
    row.change += CHANGE[node.type] ?? 0;
  }
  const result: RowCount[] = [];
  for (let row = 1; row < rows.length; row++) {
    const count = rows[row]?.count ?? 0;
    const expected = (rows[row - 1]?.count ?? 0) + (rows[row]?.change ?? 0);
    result.push({ row, count, expected });
  }
  return result;
};
