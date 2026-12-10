export enum KnitNodeType {
  PURL = "PURL",
  KNIT = "KNIT",
  SLIP = "SLIP",
  YARN_OVER = "YARN_OVER",
  INCREASE = "INCREASE",
  DECREASE = "DECREASE",
  BIND_OFF = "BIND_OFF",
  CAST_ON = "CAST_ON",
}
export const LOOPS_WORKED: Record<KnitNodeType, number> = {
  [KnitNodeType.KNIT]: 1,
  [KnitNodeType.PURL]: 1,
  [KnitNodeType.SLIP]: 1,
  [KnitNodeType.YARN_OVER]: 0,
  [KnitNodeType.INCREASE]: 0,
  [KnitNodeType.DECREASE]: 2,
  [KnitNodeType.BIND_OFF]: 1,
  [KnitNodeType.CAST_ON]: 0,
};
export type KnitLean = "left" | "right" | null;
export const MAX_STITCHES = 20_000;
export enum KnitMode {
  ROUND = "ROUND",
  FLAT = "FLAT",
}
export enum KnitEdgeDirection {
  ROW = "ROW",
  COLUMN = "COLUMN",
  BOTH = "BOTH",
  STITCH = "STITCH",
  START = "START",
}
export enum KnitSide {
  RIGHT = "RIGHT",
  WRONG = "WRONG",
}
export class YarnSpec {
  color: number | string;
  weight: number;
  constructor(color: number | string, weight: number) {
    this.color = color;
    this.weight = weight;
  }
}
export class KnitNode {
  id: number = 0;
  blockId: string | null = null;
  iterations: number[] = [];
  row_number: number = 0;
  col_number: number = 0;
  static idCounter: number = 0;
  type: KnitNodeType;
  yarn_over: boolean = false;
  lean: KnitLean = null;
  yarnSpec: YarnSpec;
  start_of_row: boolean = false;
  side: KnitSide = KnitSide.RIGHT;
  previous_node?: KnitNode;
  constructor(
    type: KnitNodeType = KnitNodeType.KNIT,
    yarnSpec: YarnSpec = new YarnSpec(0x0011ff, 1),
    start_row: boolean = false,
    side: KnitSide = KnitSide.RIGHT,
    id: number = null
  ) {
    this.yarnSpec = yarnSpec;
    this.type = type;
    this.id = id ?? KnitNode.idCounter++;
    this.start_of_row = start_row;
    this.side = side;
  }
}
export class KnitEdge {
  from: number;
  to: number;
  direction: KnitEdgeDirection = KnitEdgeDirection.ROW;
  constructor(
    from: number,
    to: number,
    direction: KnitEdgeDirection = KnitEdgeDirection.ROW,
    side: KnitSide = KnitSide.RIGHT
  ) {
    this.from = from;
    this.direction = direction;
    this.to = to;
  }
}
export class KnittingState {
  graph: KnitGraph;
  previous_node?: KnitNode;

  side: KnitSide = KnitSide.RIGHT;
  round_knit: boolean = false;
  last_end_node?: KnitNode;
  private needle: KnitNode[] = [];
  private currentRow: KnitNode[] = [];
  private needlePointer = 0;
  row_number: number = 0;
  col_number: number = 0;
  current_yarn = new YarnSpec(0x0011ff, 1);
  blockId: string | null = null;
  private passes: number[] = [];
  private stitchCount = 0;
  constructor(graph: KnitGraph) {
    this.graph = graph;
  }
  at(blockId: string) {
    this.blockId = blockId;
  }
  repeat(times: number, body: () => void) {
    this.passes.push(0);
    try {
      for (let pass = 0; pass < times; pass++) {
        this.passes[this.passes.length - 1] = pass;
        body();
      }
    } finally {
      this.passes.pop();
    }
  }
  do_round_knit() {
    this.round_knit = true;
  }
  do_flat_knit() {
    this.round_knit = false;
  }
  add_edge(edge: KnitEdge) {
    // console.log('add edge', edge);
    this.graph.edges.push(edge);
  }
  cast_on(n: number, mode: KnitMode = KnitMode.FLAT) {
    mode = (mode as string).toUpperCase() as KnitMode;
    this.previous_node = undefined;
    this.last_end_node = undefined;
    this.row_number = 0;
    this.col_number = 0;
    this.round_knit = mode == KnitMode.ROUND;
    this.needle = [];
    this.currentRow = [];
    this.needlePointer = 0;
    this.knit(n, KnitNodeType.CAST_ON);
    this.end_row();
  }
  color(color: number | string, weight: number = 1) {
    this.current_yarn = new YarnSpec(color, weight);
  }
  private loopAt(index: number): KnitNode | undefined {
    if (this.needle.length === 0) {
      return undefined;
    }
    return this.round_knit ? this.needle[index % this.needle.length] : this.needle[index];
  }
  private linkLoopsBelow(node: KnitNode, type: KnitNodeType, procedal: KnitNodeType, atRowStart: boolean) {
    const yarnOver = procedal == KnitNodeType.YARN_OVER && !atRowStart;
    const linked = yarnOver ? LOOPS_WORKED[KnitNodeType.YARN_OVER] : LOOPS_WORKED[type];
    const roundUsedUp = this.round_knit && this.needlePointer >= this.needle.length;
    for (let offset = 0; offset < linked && !roundUsedUp; offset++) {
      const loop = this.loopAt(this.needlePointer + offset);
      if (loop) {
        this.add_edge(new KnitEdge(loop.id, node.id, KnitEdgeDirection.COLUMN, this.side));
      }
    }
    this.needlePointer += linked;
  }
  purl(n = 1) {
    this.knit(n, KnitNodeType.PURL);
  }
  yo(n = 1) {
    this.knit(n, KnitNodeType.KNIT, KnitNodeType.YARN_OVER);
  }
  k2tog(n = 1) {
    this.knit(n, KnitNodeType.DECREASE, KnitNodeType.KNIT, "right");
  }
  ssk(n = 1) {
    this.knit(n, KnitNodeType.DECREASE, KnitNodeType.KNIT, "left");
  }
  m1(n = 1) {
    this.knit(n, KnitNodeType.INCREASE);
  }
  knit(n: number, type = KnitNodeType.KNIT, procedal = KnitNodeType.KNIT, lean: KnitLean = null) {
    type = (type as string).toUpperCase() as KnitNodeType;
    procedal = (procedal as string).toUpperCase() as KnitNodeType;
    for (let i = 0; i < n; i++) {
      if (++this.stitchCount > MAX_STITCHES) {
        throw new Error(`Too many stitches (max ${MAX_STITCHES})`);
      }
      let node = new KnitNode(type, this.current_yarn, false, this.side);
      node.blockId = this.blockId;
      node.iterations = [...this.passes];
      node.row_number = this.row_number;
      node.col_number = this.col_number;
      node.lean = lean;
      this.col_number++;
      const atRowStart = !this.previous_node;
      node.start_of_row = atRowStart;
      this.graph.nodes[node.id] = node;
      this.currentRow.push(node);
      this.linkLoopsBelow(node, type, procedal, atRowStart);
      if (this.last_end_node) {
        node.previous_node = this.last_end_node;
        this.last_end_node = null;
      }
      if (this.previous_node) {
        if (procedal == KnitNodeType.YARN_OVER) {
          node.type = procedal;
          node.yarn_over = true;
        }
        this.add_edge(new KnitEdge(this.previous_node.id, node.id, KnitEdgeDirection.ROW, this.side));
        node.previous_node = this.previous_node;
      }
      this.previous_node = node;
    }
  }
  end_row() {
    if (this.previous_node) {
      this.last_end_node = this.previous_node;
      let start_node = this.graph.beginOfRow(this.previous_node);
      if (start_node) {
        if (this.round_knit) {
          //questionable, is this edge really needed?
          this.add_edge(new KnitEdge(this.previous_node.id, start_node.id, KnitEdgeDirection.ROW, this.side));
        }
      }
    }
    this.needle = this.round_knit ? this.currentRow : [...this.currentRow].reverse();
    this.currentRow = [];
    this.needlePointer = 0;
    this.row_number++;
    this.col_number = 0;
    if (!this.round_knit) {
      switch (this.side) {
        case KnitSide.RIGHT:
          this.side = KnitSide.WRONG;
          break;
        case KnitSide.WRONG:
          this.side = KnitSide.RIGHT;
          break;
      }
    }
    this.previous_node = undefined;
  }
}
export class KnitGraph<N extends KnitNode = KnitNode, E extends KnitEdge = KnitEdge> {
  nodes: Record<number, N>;
  edges: E[];
  state: KnittingState;
  constructor() {
    this.nodes = [];
    this.edges = [];
    this.state = new KnittingState(this);
  }
  getNode(id: number): N {
    const node = this.nodes[id];
    if (!node) {
      throw new Error(`Graph node ${id} does not exist`);
    }
    return node;
  }
  getNodes(): N[] {
    return Object.values(this.nodes);
  }
  getEdges(): E[] {
    return this.edges;
  }
  edgesof(node: N, direction?: KnitEdgeDirection): E[] {
    let edges = this.edges.filter((edge) => edge.from == node.id || edge.to == node.id);
    if (direction) {
      return edges.filter((edge) => edge.direction == direction);
    }
    return edges;
  }
  edgesOf(node: N, direction?: KnitEdgeDirection): E[] {
    return this.edgesof(node, direction);
  }
  incoming(node: N, direction?: KnitEdgeDirection): E[] {
    let edges = this.edges.filter((edge) => edge.to == node.id);
    if (direction) {
      return edges.filter((edge) => edge.direction == direction);
    }
    return edges;
  }
  outgoing(node: N, direction?: KnitEdgeDirection): E[] {
    let edges = this.edges.filter((edge) => edge.from == node.id);
    if (direction) {
      return edges.filter((edge) => edge.direction == direction);
    }
    return edges;
  }

  outgiongNode(node: N, direction?: KnitEdgeDirection): N {
    let nodes = this.edgesof(node).map((edge) => this.nodes[edge.to]) as N[];
    if (direction) {
      // console.log('filtering nodes (out)', nodes, direction);
      nodes = nodes.filter((n) =>
        this.edges.find((e) => e.to == n.id && e.from == node.id && e.direction == direction)
      );
    }
    nodes.sort((a, b) => a.id - b.id);
    return nodes.pop() as N;
  }

  incomingNode(node: N, direction?: KnitEdgeDirection): N {
    let nodes = this.edgesof(node).map((edge) => this.nodes[edge.from]) as N[];
    if (direction) {
      // console.log('filtering nodes (in)', nodes, direction);
      nodes = nodes.filter((n) =>
        this.edges.find((e) => e.from == n.id && e.to == node.id && e.direction == direction)
      );
    }
    nodes.sort((a, b) => a.id - b.id);
    return nodes.pop() as N;
  }
  traverseGraph(node: N, directions: { dir: KnitEdgeDirection; in: boolean }[]): { nodes: N[]; edges: E[] } | null {
    let nodes = [node];
    let edges = [];
    let current = node;
    for (const dir of directions) {
      let next;
      if (dir.in) {
        next = this.incomingNode(current, dir.dir);
      } else {
        next = this.outgiongNode(current, dir.dir);
      }
      if (next) {
        nodes.push(next);
        if (dir.in) {
          edges.push(this.edges.filter((edge) => edge.to == current.id && edge.from == next.id));
        } else {
          edges.push(this.edges.filter((edge) => edge.from == current.id && edge.to == next.id));
        }
        current = next;
      } else {
        // console.log('no next node', current, dir, nodes);
        return null;
      }
    }
    return { nodes, edges };
  }
  neighbours(node: N): N[] {
    return this.edgesof(node)
      .map((edge) => Object.values(this.nodes).find((n) => node.id != n.id && (n.id == edge.from || n.id == edge.to)))
      .filter((node) => node) as N[];
  }
  row(node: N): { round: N[]; closed: boolean } {
    let current_node = node;
    let forward_nodes = [node];
    let visited = new Set([node.id]);
    let closed = false;
    while (current_node) {
      let col_edges = this.incoming(current_node, KnitEdgeDirection.COLUMN);
      if (col_edges.some((edge) => edge.from == node.id)) {
        break;
      }
      let next_edge = this.outgoing(current_node, KnitEdgeDirection.ROW)[0];
      if (!next_edge) {
        break;
      }
      if (next_edge.to == node.id) {
        closed = true;
        break;
      }
      if (visited.has(next_edge.to)) {
        break;
      }
      current_node = this.nodes[next_edge.to];
      if (!current_node) {
        break;
      }
      visited.add(current_node.id);
      forward_nodes.push(current_node);
    }
    let start_node = forward_nodes.find((node) => node.start_of_row);
    if (start_node) {
      let start_index = forward_nodes.indexOf(start_node);
      forward_nodes = forward_nodes.slice(start_index).concat(forward_nodes.slice(0, start_index));
    }
    return { round: forward_nodes, closed };
  }
  beginOfRow(node: N): N | undefined {
    let current_node = node;
    while (current_node) {
      if (current_node.start_of_row) {
        return current_node;
      }
      let next_edge = this.edges.find(
        (edges) => edges.direction == KnitEdgeDirection.ROW && edges.to == current_node.id
      );
      if (next_edge && next_edge.from != node.id) {
        current_node = this.nodes[next_edge.from];
      } else {
        return current_node;
      }
    }
  }
  execute(code: string) {
    this.state = new KnittingState(this);
    this.edges = [];
    this.nodes = [];

    let pattern_function = new Function(code) as () => void;
    pattern_function.apply(this.state);
  }
}
