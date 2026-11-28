import { toRaw } from "vue";
import { KnitEdge, KnitEdgeDirection, KnitGraph, KnitNodeType } from "..";
import type { GraphConfig } from "../sim/graph.types";
import { KnitSim } from "../../../webgpu/knitsim/KnitSim";

import * as THREE from "three";
import { KnitNode3D } from "./node";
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
  yo_fix_map = new Map<number, number>();
  row_length_list: number[] = [];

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
    this.markDecreaseMerges();
  }

  private markDecreaseMerges() {
    const columnTargetCount = new Map<number, number>();
    for (const edge of this.edges) {
      if (edge.direction !== KnitEdgeDirection.COLUMN) continue;
      columnTargetCount.set(edge.to, (columnTargetCount.get(edge.to) ?? 0) + 1);
    }
    for (const edge of this.edges) {
      if (edge.direction !== KnitEdgeDirection.COLUMN) continue;
      const fanIn = columnTargetCount.get(edge.to) ?? 1;
      if (fanIn > 1) this.nodes[edge.from].mergeFanIn = fanIn;
    }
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

  async computeHeuristics() {
    let time = Date.now();
    await this.computeHeuristicLayout();
    await this.calculateNormals();
    await this.syncGraph();
    console.log("Computed heuristics in", Date.now() - time);
  }

  async computeHeuristicLayout() {
    return graphLayout.computeHeuristicLayout(this);
  }

  calculateNormals() {
    return graphLayout.calculateNormals(this);
  }

  recenter(offset = new THREE.Vector3(), dampening = 0.1) {
    return graphLayout.recenter(this, offset, dampening);
  }

  dispose() {
    if (this.graph_sim) {
      this.graph_sim.dispose();
      this.graph_sim = null;
    }
  }
}
