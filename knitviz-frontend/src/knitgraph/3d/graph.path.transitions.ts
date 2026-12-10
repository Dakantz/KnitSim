import { KnitEdgeDirection, KnitNodeType } from '..';
import * as THREE from "three";
import { KnitNode3D } from "./node";
import type { KnitGraph3D } from "./graph";

export function getDecreaseNode(graph: KnitGraph3D, node: KnitNode3D, is_round: boolean) {
  const nodes = graph.getNodes();
  if (node.id + 1 >= nodes.length) return null;

  let iterNode = node;
  let frontNode: KnitNode3D | undefined;
  let iterDirection = 1;
  while (!frontNode) {
    if (iterNode.start_of_row) {
      if (iterDirection < 0) break;
      iterNode = graph.getNode(node.id + 1);
      iterDirection = -1;
      continue;
    }

    for (const edge of graph.edgesOf(iterNode)) {
      if (edge.direction !== KnitEdgeDirection.COLUMN || edge.from !== iterNode.id) continue;
      const candidate = graph.getNode(edge.to);
      if (candidate.yarn_over) continue;
      frontNode = candidate;
    }

    const nextId = iterNode.id - iterDirection;
    if (nextId > 0 && nextId < nodes.length - 1) {
      iterNode = graph.getNode(nextId);
    } else {
      break;
    }
  }

  if (!frontNode) return null;
  const yoFix = graph.yo_fix_map.get(iterNode.id);
  if (!is_round && node.start_of_row && yoFix !== undefined) {
    if (frontNode.id + yoFix + 1 < nodes.length - 1) {
      const next = graph.getNode(frontNode.id + yoFix + 1);
      const shifted = graph.getNode(frontNode.id + yoFix);
      frontNode = next.row_number === shifted.row_number ? next : shifted;
    }
  } else if (is_round && yoFix !== undefined) {
    const currentRowLength = graph.row_length_list[node.row_number - 1] ?? 0;
    const frontRowLength = graph.row_length_list[frontNode.row_number - 1] ?? 0;
    const correctedYoFix = Math.max(0, yoFix - (currentRowLength - frontRowLength));
    if (frontNode.id + correctedYoFix < nodes.length - 1) {
      frontNode = graph.getNode(frontNode.id + correctedYoFix);
      let closestNode = frontNode;
      for (let offset = -3; offset <= 3; offset++) {
        const candidateId = frontNode.id + offset;
        if (candidateId < 0 || candidateId >= nodes.length) continue;
        const candidate = graph.getNode(candidateId);
        if (candidate.yarn_over) continue;
        if (node.knit_position.distanceTo(closestNode.knit_position) > node.knit_position.distanceTo(candidate.knit_position)) {
          closestNode = candidate;
        }
      }
      frontNode = closestNode;
    }
  }

  return frontNode;
}

export function checkForIncrease(graph: KnitGraph3D, frontnext_node: KnitNode3D) {
  const nodes = graph.getNodes();
  const result: KnitNode3D[] = [];
  if (!frontnext_node.has_above_node) {
    result.push(frontnext_node);
    let node = frontnext_node;
    while (
      node.id + 1 < nodes.length - 1 &&
      !graph.getNode(node.id + 1).start_of_row &&
      graph.getNode(node.id + 1).position.y - frontnext_node.position.y < 1
    ) {
      node = graph.getNode(node.id + 1);
      if (!node.has_above_node) result.push(node);
    }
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

  const inputData = new ArrayBuffer(front_nodes.length * 128);
  const inputView = new DataView(inputData);
  front_nodes.forEach((frontNode, index) => {
    const frontPrevNode = graph.getNode(frontNode.previous_node_id);
    const hasNext = frontNode.id < graph.getNodes().length - 1;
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
  const nodes = graph.getNodes();
  let prevNode: KnitNode3D;
  let nextNode: KnitNode3D;
  if (is_round) {
    prevNode = node.id === 1 ? graph.getNode(0) : graph.getNode(node.previous_node_id);
    if (node.id < nodes.length - 1) {
      nextNode = graph.getNode(node.id + 1);
    } else {
      const row = graph.row(node).round;
      nextNode = row.find((candidate) => candidate.start_of_row) ?? prevNode;
    }
    return [prevNode, nextNode];
  }

  prevNode = node.id === 1 ? graph.getNode(0) : graph.getNode(node.previous_node_id);
  nextNode = graph.getNode(node.id + 1);
  return [prevNode, nextNode];
}

export function resolveFrontNode(graph: KnitGraph3D, node: KnitNode3D, is_round: boolean, yo_fix: number) {
  const nodes = graph.getNodes();
  let terminal_live = false;
  if (node.target_node_id !== 0) {
    return { front_node: graph.getNode(node.target_node_id), terminal_live };
  }

  let front_node: KnitNode3D | undefined;
  let yarn_over = false;
  let nearestDistance = Infinity;
  for (const edge of graph.edgesOf(node)) {
    if (edge.direction !== KnitEdgeDirection.COLUMN || edge.from !== node.id) continue;
    const candidate = graph.getNode(edge.to);
    const distance = node.knit_position.distanceTo(candidate.knit_position);
    if (distance >= nearestDistance) continue;
    nearestDistance = distance;

    if (edge.to + yo_fix < nodes.length - 1) {
      const shifted = graph.getNode(edge.to + yo_fix);
      front_node = shifted.position.distanceTo(node.knit_position) < distance ? shifted : candidate;
    } else {
      const lastNode = graph.getNode(nodes.length - 1);
      front_node = lastNode.position.distanceTo(node.knit_position) < distance ? lastNode : candidate;
    }
    yarn_over = front_node.yarn_over;
    node.target_node_id = front_node.id;
  }

  if (
    !front_node &&
    is_round &&
    node.row_number === graph.getNode(nodes.length - 1).row_number &&
    node.type !== KnitNodeType.BIND_OFF
  ) {
    const planeNormal = new THREE.Vector3(graph.cfg.up_vector.x, graph.cfg.up_vector.y, graph.cfg.up_vector.z)
      .cross(new THREE.Vector3(graph.cfg.right_vector.x, graph.cfg.right_vector.y, graph.cfg.right_vector.z))
      .normalize();
    const rise = planeNormal.multiplyScalar(graph.cfg.step_size_y);
    const liveNode = new KnitNode3D(node, new THREE.Vector3());
    liveNode.position.copy(node.position).add(rise);
    liveNode.knit_position = node.knit_position.clone().add(rise);
    terminal_live = true;
    return { front_node: liveNode, terminal_live };
  }

  if (!front_node) {
    front_node = graph.getDecreaseNode(node, is_round) ?? undefined;
    if (front_node) node.target_node_id = front_node.id;
  }

  if (front_node && (yarn_over || front_node.yarn_over)) {
    if (front_node.id + 1 >= nodes.length) return null;
    front_node = graph.getNode(front_node.id + 1);
    node.target_node_id = front_node.id;
  }

  return front_node ? { front_node, terminal_live } : null;
}

export function resolveIncreaseNodes(graph: KnitGraph3D, node: KnitNode3D, front_node: KnitNode3D, next_node: KnitNode3D, is_round: boolean) {
  const nodes: KnitNode3D[] = [];
  const count = graph.getNodes().length;
  if (node.inc_node_ids.length === 0) {
    if (front_node.id < count - 1) {
      const frontnextNode = graph.getNode(front_node.id + 1);
      if (
        front_node.position.y - frontnextNode.position.y < 1 &&
        ((is_round && next_node.start_of_row) || (!is_round && node.start_of_row))
      ) {
        const increases = graph.checkForIncrease(frontnextNode);
        if (increases.length > 0) {
          node.inc_node_ids.push(...increases.map((increase) => increase.id));
        } else {
          node.inc_node_ids.push(0);
        }
      }
    }
  } else if (node.inc_node_ids[0] !== 0) {
    for (const id of node.inc_node_ids) {
      if (id >= 0 && id < count) nodes.push(graph.getNode(id));
    }
  }
  return nodes;
}
