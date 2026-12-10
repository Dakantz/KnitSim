import { KnitNodeType } from '..';
import * as THREE from "three";
import type { KnitNode3D } from "./node";
import type { KnitGraph3D } from "./graph";
import {
  addKnitPathPoint,
  normalizeKnitPathDirection,
  resolveKnitPathPoints,
  type KnitPathValue,
} from "../../../webgpu/knitsim/graph/graph.paths";

export async function getInstanceTransforms(graph: KnitGraph3D, node: KnitNode3D, is_round: boolean, loop_width = 0.2, yo_fix = 0) {
  const transform_arr: THREE.Vector3[] = [];
  const [prev_node, next_node] = graph.rowNeighbours(node, is_round);
  const row_pos_mod = node.start_of_row
    ? next_node.position.clone().sub(node.position)
    : next_node.position.clone().sub(prev_node.position);
  const resolved = graph.resolveFrontNode(node, is_round, yo_fix);
  if (!resolved) return transform_arr;

  const { front_node, terminal_live } = resolved;
  const col_pos_mod = front_node.knit_position.clone().sub(node.knit_position);
  const row_knit_pos = next_node.knit_position.clone().sub(node.knit_position);
  let inc_nodes: KnitNode3D[] = [];
  let aux_path: THREE.Vector3[] = [];
  if (!terminal_live) {
    inc_nodes = graph.resolveIncreaseNodes(node, front_node, next_node, is_round);
    if (inc_nodes.length > 0) {
      aux_path = await graph.constructIncrease(node, inc_nodes, loop_width, is_round, row_knit_pos);
    }
    front_node.has_above_node = true;
  }

  transform_arr.push(
    node.knit_position.clone(),
    front_node.knit_position.clone(),
    row_pos_mod,
    col_pos_mod,
    row_knit_pos.clone(),
  );

  if (inc_nodes.length > 0) {
    const increaseStart = aux_path.shift();
    if (increaseStart) {
      transform_arr.push(increaseStart, ...aux_path.map((point) => point.clone()), increaseStart.clone(), increaseStart.clone());
    }
  }

  return transform_arr;
}

export async function getExtendedKnits(graph: KnitGraph3D, node: KnitNode3D, is_round: boolean, loop_width = 0.2, yo_fix = 0) {
  const path: KnitPathValue[] = [];
  const [prev_node, next_node] = graph.rowNeighbours(node, is_round);
  const type_mod = node.type === KnitNodeType.PURL ? -1 : 1;
  let row_pos_mod: THREE.Vector3;
  if (node.start_of_row) {
    row_pos_mod = next_node.position.clone().sub(node.position);
  } else if (next_node.start_of_row) {
    row_pos_mod = node.position.clone().sub(prev_node.position);
  } else {
    row_pos_mod = next_node.position.clone().sub(prev_node.position);
  }
  const rowPosDirection = normalizeKnitPathDirection(row_pos_mod);

  const resolved = graph.resolveFrontNode(node, is_round, yo_fix);
  if (!resolved) return resolveKnitPathPoints(graph, path);
  const { front_node, terminal_live } = resolved;
  const col_pos_mod = front_node.knit_position.clone().sub(node.knit_position);
  let inc_nodes: KnitNode3D[] = [];
  let aux_path: THREE.Vector3[] = [];
  if (!terminal_live) {
    inc_nodes = graph.resolveIncreaseNodes(node, front_node, next_node, is_round);
    if (inc_nodes.length > 0) aux_path = await graph.constructIncrease(node, inc_nodes, loop_width, is_round);
    front_node.has_above_node = true;
  }

  const frontprev_node = graph.getNode(front_node.previous_node_id);
  let corrected_row_mod: THREE.Vector3;
  if (front_node.id < graph.getNodes().length - 1) {
    const frontnext_node = graph.getNode(front_node.id + 1);
    if (frontnext_node.start_of_row) {
      corrected_row_mod = front_node.knit_position.clone().sub(frontprev_node.knit_position);
    } else if (front_node.start_of_row) {
      corrected_row_mod = frontnext_node.knit_position.clone().sub(front_node.knit_position);
    } else {
      corrected_row_mod = frontnext_node.knit_position.clone().sub(frontprev_node.knit_position);
    }
  } else {
    corrected_row_mod = front_node.knit_position.clone().sub(frontprev_node.knit_position);
  }
  if (is_round) corrected_row_mod.negate();
  const correctedRowDirection = normalizeKnitPathDirection(corrected_row_mod);

  const previousConnection = node.knit_position.clone().sub(prev_node.knit_position);
  addKnitPathPoint(
    path,
    node.knit_position,
    node.start_of_row ? rowPosDirection : undefined,
    node.start_of_row ? -0.4 * loop_width : 0,
    previousConnection,
    -0.55,
  );
  addKnitPathPoint(path, node.knit_position, rowPosDirection, -0.6 * loop_width);

  if (inc_nodes.length > 0 && !is_round) {
    path.push(...aux_path.map((point) => point.clone()));
    addKnitPathPoint(path, node.knit_position, correctedRowDirection, 0.3 * loop_width, node.normal, -0.1 * type_mod);
    addKnitPathPoint(path, node.knit_position, correctedRowDirection, 0.3 * loop_width, node.normal, 0.1 * type_mod);
  }

  addKnitPathPoint(path, front_node.knit_position, correctedRowDirection, loop_width, col_pos_mod, -0.1, node.normal, 0.1 * type_mod);
  addKnitPathPoint(path, front_node.knit_position, correctedRowDirection, 0.7 * loop_width, col_pos_mod, 0.1, node.normal, -0.1 * type_mod);
  addKnitPathPoint(path, front_node.knit_position, correctedRowDirection, -0.7 * loop_width, col_pos_mod, 0.1, node.normal, -0.1 * type_mod);
  addKnitPathPoint(path, front_node.knit_position, correctedRowDirection, -loop_width, col_pos_mod, -0.1, node.normal, 0.1 * type_mod);

  if (inc_nodes.length > 0 && is_round) {
    addKnitPathPoint(path, node.knit_position, correctedRowDirection, 0.3 * loop_width, node.normal, 0.1 * type_mod);
    addKnitPathPoint(path, node.knit_position, correctedRowDirection, 0.3 * loop_width, node.normal, -0.1 * type_mod);
    path.push(...aux_path.map((point) => point.clone()));
  }

  if (next_node.start_of_row && !is_round) {
    addKnitPathPoint(path, node.knit_position, rowPosDirection, 0.6 * loop_width, node.normal, 0.15 * type_mod);
    addKnitPathPoint(path, node.knit_position, rowPosDirection, 0.6 * loop_width, node.normal, -0.05 * type_mod);
    addKnitPathPoint(
      path,
      node.knit_position,
      rowPosDirection,
      0.4 * loop_width,
      next_node.knit_position.clone().sub(node.knit_position),
      0.55,
    );
  } else {
    addKnitPathPoint(path, node.knit_position, rowPosDirection, 0.6 * loop_width);
    addKnitPathPoint(path, node.knit_position, next_node.knit_position.clone().sub(node.knit_position), 0.55);
  }

  return resolveKnitPathPoints(graph, path);
}
