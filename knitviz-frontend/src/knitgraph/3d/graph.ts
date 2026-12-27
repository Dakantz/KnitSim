import { toRaw } from "vue";
import { KnitEdge, KnitEdgeDirection, KnitGraph, KnitNodeType } from "..";
import type { GraphConfig } from "../sim/graph.types";
import { KnitSim } from "../../../webgpu/knitsim/KnitSim";

import * as THREE from "three";
import { KnitNode3D } from "./node";
import { fitSock } from "./foot";
import * as pathCast from "./graph.path.cast";
import * as pathTransitions from "./graph.path.transitions";
import * as pathKnits from "./graph.path.knits";
import * as graphPaths from "./graph.paths";
import * as graphLayout from "../../../webgpu/knitsim/graph/graph.layout";
import type { KnitPathPointBatch } from "../../../webgpu/knitsim/graph/graph.paths";

export class KnitGraph3D extends KnitGraph<KnitNode3D, KnitEdge> {
  graph_sim: KnitSim;
  cfg: GraphConfig;
  round: boolean = false;
  knitpaths: Record<number, THREE.Vector3[]> = {};
  cuffRounds = 0;
  sockScale?: THREE.Vector3;
  footScale = 1;
  readonly graftPairs = new Map<KnitNode3D, KnitNode3D>();

  constructor(graph: KnitGraph) {
    super();
    for (let key in graph) {
      this[key] = toRaw(graph[key]);
    }

    this.edges = [...graph.edges];
    this.edges = this.edges.map((edge) => toRaw(edge));
    this.nodes = {};
    for (let key in graph.nodes) {
      let node = graph.nodes[key];
      this.nodes[node.id] = new KnitNode3D(toRaw(node), new THREE.Vector3());
    }

    this.assertIntegrity();
    this.detectRound();
  }

  private detectRound() {
    this.round = this.edges.some((edge) => {
      const from = this.nodes[edge.from];
      const to = this.nodes[edge.to];
      return (
        edge.direction === KnitEdgeDirection.ROW &&
        to.start_of_row &&
        from.row_number === to.row_number &&
        from.col_number > to.col_number
      );
    });
  }

  private assertIntegrity() {
    const nodeIds = new Set<number>();
    for (const key in this.nodes) {
      const node = this.nodes[key];
      if (nodeIds.has(node.id)) {
        throw new Error(`Invalid graph: duplicate node id ${node.id}`);
      }
      nodeIds.add(node.id);
    }

    for (const edge of this.edges) {
      if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
        throw new Error(
          `Invalid graph: edge ${edge.from} -> ${edge.to} references missing node(s)`,
        );
      }
    }
  }

  async step(time: number) {
    if (!this.graph_sim) {
      return;
    }
    const accumulated_movement = await this.graph_sim.step(time);
    if (!Number.isFinite(accumulated_movement)) {
      throw new Error("Simulation produced an invalid physics state.");
    }
    await this.syncGraph();
    return accumulated_movement;
  }

  knitPathPoints(node: KnitNode3D) {
    return this.knitPath(node.id).map((point) => point.clone());
  }

  hasIncreaseAfter(node: KnitNode3D) {
    const currentRow = Object.values(this.nodes).filter(
      (candidate) => candidate.row_number === node.row_number,
    );
    const nextRowNumber = Math.min(
      ...Object.values(this.nodes)
        .map((candidate) => candidate.row_number)
        .filter((rowNumber) => rowNumber > node.row_number),
    );
    if (!Number.isFinite(nextRowNumber)) {
      return false;
    }

    const nextRow = Object.values(this.nodes).filter(
      (candidate) => candidate.row_number === nextRowNumber,
    );
    if (nextRow.length > currentRow.length) {
      return true;
    }

    const currentIds = new Set(currentRow.map((candidate) => candidate.id));
    const nextIds = new Set(nextRow.map((candidate) => candidate.id));
    const columnTargets = new Map<number, number>();
    for (const edge of this.edges) {
      if (
        edge.direction === KnitEdgeDirection.COLUMN &&
        currentIds.has(edge.from) &&
        nextIds.has(edge.to)
      ) {
        columnTargets.set(edge.from, (columnTargets.get(edge.from) ?? 0) + 1);
      }
    }
    return [...columnTargets.values()].some((count) => count > 1);
  }

  async syncGraph() {
    await this.computeKnitPaths(this.cfg.loop_width, true);

    for (let key in this.nodes) {
      let node = this.nodes[key];
      const knitPathPoints = this.knitPathPoints(node);
      if (node.mesh) {
        node.curve.points = knitPathPoints;
        node.yarn_geometry.dispose();
        node.yarn_geometry = new THREE.TubeGeometry(
          node.curve,
          knitPathPoints.length * 4,
          node.yarnSpec.weight * this.cfg.yarn_thickness,
          4,
          true,
        );
        node.mesh.geometry = node.yarn_geometry;
      }
      if (node.node_sphere_mesh) {
        node.node_sphere_mesh.position.set(node.position.x, node.position.y, node.position.z);
        node.node_sphere_mesh.updateMatrix();
      }
      if (node.normal_helper) {
        node.normal_helper.position.set(node.position.x, node.position.y, node.position.z);
        node.normal_helper.setDirection(node.normal);
        node.normal_helper.updateMatrix();
      }
      if (node.force_helper) {
        node.force_helper.position.set(node.position.x, node.position.y, node.position.z);
        node.force_helper.setDirection(node.force);
        node.force_helper.updateMatrix();
      }
      let outgoing = this.outgoing(node);
      for (let i = 0; i < node.outgoing_helpers.length; i++) {
        let helper = node.outgoing_helpers[i];
        let edge = outgoing[i];
        let to = this.nodes[edge.to];
        let dir = to.position.clone().sub(node.position);
        helper.setDirection(dir.clone().normalize());
        helper.setLength(dir.length());
        helper.position.set(node.position.x, node.position.y, node.position.z);
        helper.updateMatrix();
      }
    }
  }
  initGraph(cfg: GraphConfig) {
    this.assertIntegrity();
    this.cfg = cfg;
    for (const node of Object.values(this.nodes)) {
      if (node.type === KnitNodeType.YARN_OVER) {
        node.yarn_over = true;
      }
    }
    this.graph_sim = new KnitSim(this);
  }

  knitPath(node_id: number) {
    return this.knitpaths[node_id] ?? [];
  }

  constructCastOn(node: KnitNode3D, loop_width = 0.2, instancing = true, batch?: KnitPathPointBatch) {
    return pathCast.constructCastOn(this, node, loop_width, instancing, batch);
  }

  constructBindOff(node: KnitNode3D, loop_width = 0.2, batch?: KnitPathPointBatch) {
    return pathCast.constructBindOff(this, node, loop_width, batch);
  }

  getDecreaseNode(node: KnitNode3D, is_round: boolean) {
    return pathTransitions.getDecreaseNode(this, node, is_round);
  }

  checkForIncrease(frontnext_node: KnitNode3D) {
    return pathTransitions.checkForIncrease(this, frontnext_node);
  }

  constructIncrease(
    node: KnitNode3D,
    front_nodes: KnitNode3D[],
    loop_width: number,
    is_round = false,
    row_knit_pos?: THREE.Vector3,
  ) {
    return pathTransitions.constructIncrease(this, node, front_nodes, loop_width, is_round, row_knit_pos);
  }

  rowNeighbours(node: KnitNode3D, is_round: boolean): [KnitNode3D, KnitNode3D] {
    return pathTransitions.rowNeighbours(this, node, is_round);
  }

  resolveFrontNode(node: KnitNode3D, is_round: boolean, yo_fix: number) {
    return pathTransitions.resolveFrontNode(this, node, is_round, yo_fix);
  }

  resolveIncreaseNodes(node: KnitNode3D, front_node: KnitNode3D, next_node: KnitNode3D, is_round: boolean) {
    return pathTransitions.resolveIncreaseNodes(this, node, front_node, next_node, is_round);
  }

  getInstanceTransforms(node: KnitNode3D, is_round: boolean, loop_width = 0.2, yo_fix = 0) {
    return pathKnits.getInstanceTransforms(this, node, is_round, loop_width, yo_fix);
  }

  getExtendedKnits(node: KnitNode3D, is_round: boolean, loop_width = 0.2, yo_fix = 0) {
    return pathKnits.getExtendedKnits(this, node, is_round, loop_width, yo_fix);
  }

  async computeKnitPaths(loop_width = 0.2, instancing = true) {
    return graphPaths.computeKnitPaths(this, loop_width, instancing);
  }

  isRecessed(node: KnitNode3D) {
    const turned = this.round && this.closure === "gather" && node.row_number < this.cuffRounds;
    return (node.type === KnitNodeType.PURL) !== turned;
  }

  private shapeGatheredCrown(nodes: KnitNode3D[]) {
    const rows = nodes.filter(n => n.start_of_row).map(n => this.row(n).round);
    const last = rows.length - 1;
    let base = last;
    while (base > 0 && rows[base].length <= rows[base - 1].length) base--;
    while (base < last && rows[base + 1].length === rows[base].length) base++;
    if (base === last) return;

    // Distribute the decreasing courses along a quarter ellipse instead of
    // making a stepped cone from the live stitch count of each round.
    const radius = rows[base].length * this.cfg.step_size_x / (2 * Math.PI);
    // Row gauge measures distance along the cap, not vertical height.
    const height = (last - base) * this.cfg.step_size_y * 2 / Math.PI;
    for (let r = base; r <= last; r++) {
      const angle = (r - base) / (last - base) * Math.PI / 2;
      const width = Math.max(this.cfg.yarn_thickness, radius * Math.cos(angle));
      for (const { position } of rows[r]) {
        position.y = 0;
        position.setLength(width);
        position.y = base * this.cfg.step_size_y + height * Math.sin(angle);
      }
    }
  }

  async computeHeuristics() {
    await this.computeHeuristicLayout();
    if (this.round && this.closure === "gather") {
      const nodes = this.getNodes();
      this.shapeGatheredCrown(nodes);
      const fold = Math.min(this.cuffRounds, Math.floor(nodes[nodes.length - 1].row_number / 2));
      this.cuffRounds = fold;
      for (const { position } of nodes) {
        const height = position.y - fold * this.cfg.step_size_y;
        if (height < 0) {
          const spacing = this.cfg.yarn_thickness * 5 * Math.min(1, -height);
          const scale = 1 + spacing / Math.max(this.cfg.yarn_thickness, Math.hypot(position.x, position.z));
          position.x *= scale;
          position.z *= scale;
        }
        position.y = Math.abs(height);
      }
    }
    if (this.closure === "graft") {
      const nodes = this.getNodes();
      const end = this.row(nodes[nodes.length - 1]).round;
      if (end.length % 2) throw new Error("Grafting requires an even number of live stitches.");
      if (this.sockScale) {
        const rows = nodes.filter(n => n.start_of_row).map(n => this.row(n).round);
        this.footScale = fitSock(rows, this.sockScale, this.cfg.yarn_thickness * this.sockScale.x * 2);
      }
      for (let i = 0; i < end.length / 2; i++) {
        const opposite = end[end.length - i - 1];
        if (!this.sockScale) {
          const x = (i - (end.length / 2 - 1) / 2) * this.cfg.step_size_x;
          end[i].position.set(x, end[i].position.y, this.cfg.yarn_thickness);
          opposite.position.set(x, end[i].position.y, -this.cfg.yarn_thickness);
        }
        this.graftPairs.set(end[i], opposite);
        this.graftPairs.set(opposite, end[i]);
      }
    }
    if (!this.graph_sim.useCPU && !this.sockScale) await this.calculateNormals();
    for (const [node, opposite] of this.graftPairs) {
      node.normal.subVectors(node.position, opposite.position).normalize();
    }
    await this.computeKnitPaths(this.cfg.loop_width);
  }

  async computeHeuristicLayout() {
    return graphLayout.computeHeuristicLayout(this);
  }

  calculateNormals() {
    return graphLayout.calculateNormals(this);
  }

  dispose() {
    if (this.graph_sim) {
      this.graph_sim.dispose();
      this.graph_sim = null;
    }
  }
}
