import {
  KnitEdge,
  KnitEdgeDirection,
  KnitGraph,
  KnitNode,
  KnitNodeType,
  KnitSide,
  type KnitLean,
  type YarnSpec,
} from "@/knitgraph";

export type GraphNodeSnapshot = {
  id: number;
  blockId: string | null;
  iterations: number[];
  rowNumber: number;
  colNumber: number;
  type: KnitNodeType;
  color: number | string;
  weight: number;
  startOfRow: boolean;
  side: KnitSide;
  previousNodeId: number | null;
  lean: KnitLean;
};

export type GraphEdgeSnapshot = {
  from: number;
  to: number;
  direction: KnitEdgeDirection;
};

export type GraphSnapshot = {
  closure?: KnitGraph["closure"];
  nodes: GraphNodeSnapshot[];
  edges: GraphEdgeSnapshot[];
};

export const graphToSnapshot = (graph: KnitGraph): GraphSnapshot => {
  const nodes = Object.values(graph.nodes).map((node) => ({
    id: node.id,
    blockId: node.blockId,
    iterations: [...node.iterations],
    rowNumber: node.row_number,
    colNumber: node.col_number,
    type: node.type,
    color: node.yarnSpec.color,
    weight: node.yarnSpec.weight,
    startOfRow: node.start_of_row,
    side: node.side,
    previousNodeId: node.previous_node?.id ?? null,
    lean: node.lean ?? null,
  }));

  const edges = graph.edges.map((edge) => ({
    from: edge.from,
    to: edge.to,
    direction: edge.direction,
  }));

  return { nodes, edges, closure: graph.closure };
};

export const snapshotToGraph = (snapshot: GraphSnapshot): KnitGraph => {
  const graph = new KnitGraph();
  graph.closure = snapshot.closure ?? null;
  graph.nodes = {};
  graph.edges = [];

  const previousByNodeId = new Map<number, number | null>();

  for (const node of snapshot.nodes) {
    const yarn = {
      color: node.color,
      weight: node.weight,
    } as YarnSpec;

    const knitNode = new KnitNode(node.type, yarn, node.startOfRow, node.side, node.id);
    knitNode.blockId = node.blockId;
    knitNode.iterations = [...node.iterations];
    knitNode.row_number = node.rowNumber;
    knitNode.col_number = node.colNumber;
    knitNode.lean = node.lean ?? null;

    graph.nodes[knitNode.id] = knitNode;
    previousByNodeId.set(node.id, node.previousNodeId);

    // Keep the global id counter ahead of restored IDs.
    KnitNode.idCounter = Math.max(KnitNode.idCounter, knitNode.id + 1);
  }

  for (const [id, previousNodeId] of previousByNodeId) {
    if (previousNodeId !== null && graph.nodes[id] && graph.nodes[previousNodeId]) {
      graph.nodes[id].previous_node = graph.nodes[previousNodeId];
    }
  }

  graph.edges = snapshot.edges.map((edge) => new KnitEdge(edge.from, edge.to, edge.direction));
  return graph;
};
