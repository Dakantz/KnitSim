import { KnitEdgeDirection, KnitNodeType } from "@/knitgraph";
import type { GraphSnapshot } from "@/knitgraph/snapshot";

export type RowCount = { row: number; count: number; expected: number };

export type FitTarget = "bust" | "foot" | null;

export function fitTarget(graph: GraphSnapshot, rows = rowCounts(graph)): FitTarget {
  if (!rows.length || rows.some(r => !r.count || r.count !== r.expected)) return null;
  const first = graph.nodes[0];
  if (!first || !graph.edges.length) return null;
  const joined = graph.edges.some(e => e.direction === KnitEdgeDirection.ROW && e.to === first.id && e.from !== first.id);
  const end = rows[rows.length - 1];
  const castOn = graph.nodes.filter(n => n.rowNumber === 0).length;
  if (!joined && !graph.closure) {
    // At the default flat gauge, reserve 55 cm for wrapping and leave two free ends.
    return castOn >= 3 && rows.length >= 55 * 2.8 + 2 * castOn && rows.every(r => r.count === castOn) ? "bust" : null;
  }
  if (!joined || !graph.closure) return null;
  if (end.count >= castOn) return null;
  if (graph.closure === "gather") return "bust";
  return end.count % 2 === 0 ? "foot" : null;
}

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
