import { KnitEdgeDirection, KnitNodeType, KnitSide } from '..';
import * as THREE from "three";
import type { KnitNode3D } from "./node";
import type { KnitGraph3D } from "./graph";
import {
  addKnitPathPoint,
  resolveKnitPathPoints,
  type KnitPathValue,
} from "../../../webgpu/knitsim/graph/graph.paths";

export function getDecreaseNode(graph: KnitGraph3D, node: KnitNode3D, _is_round: boolean) {
  for (const edge of graph.edgesOf(node)) {
    if (edge.direction !== KnitEdgeDirection.COLUMN || edge.from !== node.id) continue;
    const target = graph.getNode(edge.to);
    if (target.type === KnitNodeType.DECREASE) return target;
  }
  return null;
}

export function checkForIncrease(graph: KnitGraph3D, frontnext_node: KnitNode3D) {
  const result: KnitNode3D[] = [];
  let node = frontnext_node;
  while (node && !node.has_above_node && !node.yarn_over && node.row_number === frontnext_node.row_number) {
    result.push(node);
    node = graph.nodes[node.id + 1];
  }
  return result;
}

export async function constructIncrease(
  graph: KnitGraph3D,
  node: KnitNode3D,
  front_nodes: KnitNode3D[],
  loop_width: number,
  is_round = false,
  row_knit_pos?: THREE.Vector3,
) {
  const path: THREE.Vector3[] = [];
  const typeMod = node.type === KnitNodeType.PURL ? -1 : 1;
  if (front_nodes.length === 0) return path;

  if (graph.graph_sim.useCPU) {
    const points: KnitPathValue[] = [];
    const width = is_round ? loop_width : -loop_width;
    if (row_knit_pos) addKnitPathPoint(points, node.knit_position, row_knit_pos, width);
    for (const front of front_nodes) {
      const prev = graph.getNode(front.previous_node_id);
      const next = graph.nodes[front.id + 1];
      const head = front.knit_position;
      const row = front.start_of_row && next && !next.start_of_row
        ? next.knit_position.clone().sub(head)
        : head.clone().sub(prev.knit_position);
      row.normalize().multiplyScalar(is_round ? 1 : -1);
      const column = head.clone().sub(node.knit_position).normalize();
      addKnitPathPoint(points, head, row, loop_width, column, -0.1 * loop_width, node.normal, 0.1 * typeMod);
      addKnitPathPoint(points, head, row, 0.7 * loop_width, column, 0.1 * loop_width, node.normal, -0.1 * typeMod);
      addKnitPathPoint(points, head, row, -loop_width, column, 0.1 * loop_width, node.normal, -0.1 * typeMod);
      addKnitPathPoint(points, head, row, -0.7 * loop_width, column, -0.1 * loop_width, node.normal, 0.1 * typeMod);
      addKnitPathPoint(points, node.knit_position, row, width);
    }
    return resolveKnitPathPoints(graph, points);
  }

  const inputData = new ArrayBuffer(front_nodes.length * 128);
  const inputView = new DataView(inputData);
  front_nodes.forEach((frontNode, index) => {
    const frontPrevNode = graph.getNode(frontNode.previous_node_id);
    const hasNext = !!graph.nodes[frontNode.id + 1];
    const frontNextNode = hasNext ? graph.getNode(frontNode.id + 1) : frontNode;
    const offset = index * 128;
    const vectors = [
      node.knit_position,
      frontNode.knit_position,
      frontPrevNode.knit_position,
      frontNextNode.knit_position,
      node.normal,
      row_knit_pos ?? new THREE.Vector3(),
    ];
    vectors.forEach((vector, vectorIndex) => {
      const vectorOffset = offset + vectorIndex * 16;
      inputView.setFloat32(vectorOffset, vector.x, true);
      inputView.setFloat32(vectorOffset + 4, vector.y, true);
      inputView.setFloat32(vectorOffset + 8, vector.z, true);
      inputView.setFloat32(vectorOffset + 12, 0, true);
    });
    inputView.setFloat32(offset + 96, loop_width, true);
    inputView.setFloat32(offset + 100, typeMod, true);
    inputView.setFloat32(offset + 104, row_knit_pos ? 1 : 0, true);
    inputView.setUint32(offset + 112, is_round ? 1 : 0, true);
    inputView.setUint32(offset + 116, frontNextNode.start_of_row ? 1 : 0, true);
    inputView.setUint32(offset + 120, frontNode.start_of_row ? 1 : 0, true);
    inputView.setUint32(offset + 124, hasNext ? 1 : 0, true);
  });

  const points = await graph.graph_sim.computeKnitIncreasePaths(inputData, front_nodes.length);
  if (row_knit_pos) {
    path.push(new THREE.Vector3(points[0], points[1], points[2]));
  }
  for (let index = 0; index < front_nodes.length; index++) {
    const pathOffset = index * 24;
    for (let point = 1; point < 6; point++) {
      const offset = pathOffset + point * 4;
      path.push(new THREE.Vector3(points[offset], points[offset + 1], points[offset + 2]));
    }
  }

  return path;
}

export function rowNeighbours(graph: KnitGraph3D, node: KnitNode3D, is_round: boolean): [KnitNode3D, KnitNode3D] {
  if (!is_round) {
    return [graph.getNode(node.previous_node_id), graph.nodes[node.id + 1] ?? node];
  }
  // A row marker can move between rounds. Numeric id + 1 is not a reliable
  // neighbour at a seam, and an open row must not acquire a closing strand.
  let previous = node;
  let next = node;
  for (const edge of graph.edgesOf(node)) {
    if (edge.direction !== KnitEdgeDirection.ROW) continue;
    if (edge.from === node.id) next = graph.nodes[edge.to];
    if (edge.to === node.id) previous = graph.nodes[edge.from];
  }
  return [previous, next];
}

export function resolveFrontNode(graph: KnitGraph3D, node: KnitNode3D, is_round: boolean, _yo_fix: number) {
  let front_node: KnitNode3D | undefined;
  let nearestDistance = Infinity;
  for (const edge of graph.edgesOf(node)) {
    if (edge.direction !== KnitEdgeDirection.COLUMN || edge.from !== node.id) continue;
    const candidate = graph.getNode(edge.to);
    if (candidate.yarn_over) continue;
    const distance = node.knit_position.distanceToSquared(candidate.knit_position);
    if (distance >= nearestDistance) continue;
    nearestDistance = distance;
    front_node = candidate;
  }

  node.target_node_id = front_node?.id ?? 0;
  const terminal_live = !front_node;
  const opposite = graph.graftPairs.get(node);
  if (terminal_live && opposite) {
    // Meet the opposite loop at the seam instead of extrapolating the taper.
    const head = node.knit_position.clone().lerp(opposite.knit_position, 0.5);
    if (graph.sockScale) head.z += graph.cfg.step_size_x / 2;
    else head.y += graph.cfg.step_size_y / 2;
    return { front_node: node, terminal_live, head };
  }
  let head = front_node?.knit_position;
  if (!front_node) {
    // Unworked loops (including internal openings) end locally. Never borrow a
    // neighbouring column, even when it is close in the deformed fabric.
    const rise = new THREE.Vector3();
    for (const edge of graph.edgesOf(node)) {
      if (edge.direction === KnitEdgeDirection.COLUMN && edge.to === node.id) {
        rise.add(node.position).sub(graph.nodes[edge.from].position);
      }
    }
    if (rise.lengthSq() < 1e-10) rise.crossVectors(graph.cfg.up_vector, graph.cfg.right_vector);
    rise.setLength(graph.cfg.step_size_y);
    front_node = node;
    head = rise.add(node.knit_position);
  }

  if (node.lean || (!terminal_live && front_node.lean)) {
    head = head.clone();
    const width = graph.cfg.loop_width;
    if (node.lean) {
      const [previous, next] = rowNeighbours(graph, node, is_round);
      const tangent = next.position.clone().sub(previous.position);
      if (tangent.lengthSq() < 1e-10) tangent.subVectors(next.position, node.position);
      tangent.normalize();
      const right = node.side === KnitSide.RIGHT ? -1 : 1;
      head.addScaledVector(tangent, (node.lean === "right" ? right : -right) * width * 0.6);
    }
    if (!terminal_live && front_node.lean) {
      // The two parent loops share an anchor, not a centreline. Reverse which
      // one passes over the other for K2tog versus SSK, even at a round seam.
      const first = graph.incoming(front_node, KnitEdgeDirection.COLUMN)[0];
      const onTop = (first?.from === node.id) === (front_node.lean === "left");
      head.addScaledVector(front_node.normal, (onTop ? 1 : -1) * graph.cfg.yarn_thickness);
    }
  }
  return { front_node, terminal_live, head };
}

export function resolveIncreaseNodes(graph: KnitGraph3D, node: KnitNode3D, front_node: KnitNode3D, next_node: KnitNode3D, is_round: boolean) {
  if (is_round ? !next_node.start_of_row : !node.start_of_row) return [];
  const next = graph.nodes[front_node.id + 1];
  if (!next || next.row_number !== front_node.row_number || next.yarn_over) return [];
  return graph.checkForIncrease(next);
}
