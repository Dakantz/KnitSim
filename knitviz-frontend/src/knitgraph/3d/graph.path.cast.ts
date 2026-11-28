import { KnitEdgeDirection, KnitMode, KnitNodeType } from '..';
import * as THREE from "three";
import type { KnitNode3D } from "./node";
import type { KnitGraph3D } from "./graph";
import {
  addKnitPathPoint,
  normalizeKnitPathDirection,
  resolveKnitPathPoints,
  type KnitPathPointBatch,
  type KnitPathValue,
} from "../../../webgpu/knitsim/graph/graph.paths";

export async function constructCastOn(
  graph: KnitGraph3D,
  node: KnitNode3D,
  loop_width = 0.2,
  instancing = true,
  batch?: KnitPathPointBatch,
) {
  const path: KnitPathValue[] = [];
  const nodes = graph.getNodes();
  if (nodes.length < 2) return resolveKnitPathPoints(graph, path, batch);

  const nextNode = graph.getNode(1);
  const rowPosMod = normalizeKnitPathDirection(nextNode.knit_position.clone().sub(node.knit_position));
  let frontNode: KnitNode3D | undefined;

  if (node.target_node_id === 0) {
    let shortestDistance = Infinity;
    for (const edge of graph.edgesOf(node)) {
      if (edge.direction !== KnitEdgeDirection.COLUMN || edge.from !== node.id) continue;
      const candidate = graph.getNode(edge.to);
      if (candidate.yarn_over) continue;
      const distance = node.knit_position.distanceTo(candidate.knit_position);
      if (distance < shortestDistance) {
        shortestDistance = distance;
        frontNode = candidate;
        node.target_node_id = candidate.id;
      }
    }
  } else {
    frontNode = graph.getNode(node.target_node_id);
  }

  if (!frontNode) return graph.constructBindOff(node, loop_width, batch);
  frontNode.has_above_node = true;
  const colPosMod = normalizeKnitPathDirection(frontNode.knit_position.clone().sub(node.knit_position));
  const nextVector = nextNode.knit_position.clone().sub(node.knit_position);

  addKnitPathPoint(path, node.knit_position, nextVector, instancing ? 0.85 : 0.55);
  addKnitPathPoint(path, node.knit_position, rowPosMod, -0.05);
  addKnitPathPoint(path, frontNode.knit_position, rowPosMod, -loop_width, colPosMod, -0.1, node.normal, 0.1);
  addKnitPathPoint(path, frontNode.knit_position, rowPosMod, -0.7 * loop_width, colPosMod, 0.1, node.normal, -0.1);
  addKnitPathPoint(path, frontNode.knit_position, rowPosMod, 0.7 * loop_width, colPosMod, 0.1, node.normal, -0.1);
  addKnitPathPoint(path, frontNode.knit_position, rowPosMod, loop_width, colPosMod, -0.1, node.normal, 0.1);
  addKnitPathPoint(path, node.knit_position, rowPosMod, 0.075, colPosMod, 0.05);
  addKnitPathPoint(path, node.knit_position, rowPosMod, loop_width * 0.8, colPosMod, 0.15, node.normal, 0.05);
  addKnitPathPoint(path, node.knit_position, colPosMod, 0.1, node.normal, 0.1);
  addKnitPathPoint(path, node.knit_position, rowPosMod, -loop_width, colPosMod, 0.1);
  addKnitPathPoint(path, node.knit_position, colPosMod, 0.1, node.normal, -0.1);
  addKnitPathPoint(path, node.knit_position, rowPosMod, loop_width * 0.5, colPosMod, 0.1, node.normal, -0.05);
  addKnitPathPoint(path, node.knit_position, rowPosMod, loop_width * 0.5, colPosMod, 0.1, node.normal, 0.05);
  addKnitPathPoint(path, node.knit_position, nextVector, 0.5, colPosMod, -0.1, node.normal, 0.05);

  for (let index = 1; index < nodes.length; index++) {
    const castOnNode = nodes[index];
    if (castOnNode.has_above_node) break;
    const previousNode = index === 1 ? node : nodes[index - 1];
    const castOnRowMod = normalizeKnitPathDirection(castOnNode.knit_position.clone().sub(previousNode.knit_position));
    addKnitPathPoint(path, castOnNode.knit_position, castOnNode.normal, -0.05);
    addKnitPathPoint(path, castOnNode.knit_position, castOnRowMod, 0.8 * loop_width, colPosMod, 0.1);
    addKnitPathPoint(path, castOnNode.knit_position, colPosMod, 0.2, castOnNode.normal, 0.1);
    addKnitPathPoint(path, castOnNode.knit_position, castOnRowMod, -0.8 * loop_width, colPosMod, 0.1);
    addKnitPathPoint(path, castOnNode.knit_position, castOnNode.normal, 0.05);
    addKnitPathPoint(
      path,
      castOnNode.knit_position,
      castOnNode.knit_position.clone().sub(previousNode.knit_position),
      0.5,
      colPosMod,
      -0.1,
      castOnNode.normal,
      0.05,
    );
  }

  return resolveKnitPathPoints(graph, path, batch);
}

export async function constructBindOff(graph: KnitGraph3D, node: KnitNode3D, loop_width = 0.2, batch?: KnitPathPointBatch) {
  const path: KnitPathValue[] = [];
  const nodes = graph.getNodes();

  if (node.mode === KnitMode.ROUND) {
    const currentRow = graph.row(node);
    if (currentRow.closed && currentRow.round.length > 1) {
      const index = currentRow.round.findIndex((candidate) => candidate.id === node.id);
      if (index >= 0) {
        const prevNode = currentRow.round[(index + currentRow.round.length - 1) % currentRow.round.length];
        const nextNode = currentRow.round[(index + 1) % currentRow.round.length];
        const rowPosMod = normalizeKnitPathDirection(nextNode.knit_position.clone().sub(node.knit_position));
        const previousConnection = node.knit_position.clone().sub(prevNode.knit_position);

        addKnitPathPoint(
          path,
          node.knit_position,
          node.start_of_row ? rowPosMod : undefined,
          node.start_of_row ? -0.4 * loop_width : 0,
          previousConnection,
          -0.55,
        );
        addKnitPathPoint(path, node.knit_position, rowPosMod, -0.6 * loop_width);

        let backNode: KnitNode3D | undefined;
        if (node.target_node_id === 0) {
          const edge = graph.edgesOf(node).find(
            (candidate) => candidate.direction === KnitEdgeDirection.COLUMN && candidate.to === node.id,
          );
          if (edge) {
            backNode = graph.getNode(edge.from);
            node.target_node_id = backNode.id;
          }
        } else {
          backNode = graph.getNode(node.target_node_id);
        }

        let colPosMod = new THREE.Vector3(0, -1, 0);
        if (backNode) {
          backNode.has_above_node = true;
          colPosMod = node.knit_position.clone().sub(backNode.knit_position);
        }
        const colPosDirection = normalizeKnitPathDirection(colPosMod);

        addKnitPathPoint(path, node.knit_position, rowPosMod, -0.1, colPosDirection, 0.25, node.normal, 0.05);
        addKnitPathPoint(path, nextNode.knit_position, colPosDirection, 0.2, node.normal, loop_width);
        addKnitPathPoint(path, nextNode.knit_position, rowPosMod, 0.3, colPosDirection, 0.2, node.normal, 0.5 * loop_width);
        addKnitPathPoint(path, nextNode.knit_position, rowPosMod, 0.3, colPosDirection, 0.2, node.normal, -0.5 * loop_width);
        addKnitPathPoint(path, nextNode.knit_position, colPosDirection, 0.2, node.normal, -loop_width);
        addKnitPathPoint(path, node.knit_position, rowPosMod, 0.1, colPosDirection, 0.25, node.normal, -0.05);
        addKnitPathPoint(path, node.knit_position, rowPosMod, 0.6 * loop_width);
        addKnitPathPoint(path, node.knit_position, nextNode.knit_position.clone().sub(node.knit_position), 0.55);
        return resolveKnitPathPoints(graph, path, batch);
      }
    }
  }

  let nextNode: KnitNode3D;
  let rowPosMod: THREE.Vector3;
  if (node.id < nodes.length - 1) {
    nextNode = graph.getNode(node.id + 1);
    rowPosMod = nextNode.knit_position.clone().sub(node.knit_position);
  } else {
    const prevNode = graph.getNode(node.id - 1);
    rowPosMod = node.knit_position.clone().sub(prevNode.knit_position);
    const colPosMod = new THREE.Vector3(0, -1, 0);
    addKnitPathPoint(path, node.knit_position, prevNode.knit_position.clone().sub(node.knit_position), 0.5);
    addKnitPathPoint(path, node.knit_position, normalizeKnitPathDirection(rowPosMod), -0.6 * loop_width);
    addKnitPathPoint(path, node.knit_position, colPosMod, 0.5);
    addKnitPathPoint(path, node.knit_position, normalizeKnitPathDirection(rowPosMod), 0.5, colPosMod, 0.7);
    return resolveKnitPathPoints(graph, path, batch);
  }

  const rowPosDirection = normalizeKnitPathDirection(rowPosMod);
  const prevNode = graph.getNode(node.id - 1);
  const previousConnection = node.knit_position.clone().sub(prevNode.knit_position);
  addKnitPathPoint(
    path,
    node.knit_position,
    node.start_of_row ? rowPosDirection : undefined,
    node.start_of_row ? -0.4 * loop_width : 0,
    previousConnection,
    -0.55,
  );
  addKnitPathPoint(path, node.knit_position, rowPosDirection, -0.6 * loop_width);

  let backNode: KnitNode3D | undefined;
  if (node.target_node_id === 0) {
    for (const edge of graph.edgesOf(node)) {
      if (edge.direction === KnitEdgeDirection.COLUMN && edge.to === node.id) {
        backNode = graph.getNode(edge.from);
        node.target_node_id = backNode.id;
      }
    }
  } else {
    backNode = graph.getNode(node.target_node_id);
  }

  let colPosMod = new THREE.Vector3(0, -1, 0);
  if (backNode) {
    backNode.has_above_node = true;
    colPosMod = node.knit_position.clone().sub(backNode.knit_position);
  }
  const colPosDirection = normalizeKnitPathDirection(colPosMod);

  addKnitPathPoint(path, node.knit_position, rowPosDirection, -0.1, colPosDirection, 0.25, node.normal, 0.05);
  addKnitPathPoint(path, nextNode.knit_position, colPosDirection, 0.2, node.normal, loop_width);
  addKnitPathPoint(path, nextNode.knit_position, rowPosDirection, 0.3, colPosDirection, 0.2, node.normal, 0.5 * loop_width);
  addKnitPathPoint(path, nextNode.knit_position, rowPosDirection, 0.3, colPosDirection, 0.2, node.normal, -0.5 * loop_width);
  addKnitPathPoint(path, nextNode.knit_position, colPosDirection, 0.2, node.normal, -loop_width);
  addKnitPathPoint(path, node.knit_position, rowPosDirection, 0.1, colPosDirection, 0.25, node.normal, -0.05);
  addKnitPathPoint(path, node.knit_position, rowPosDirection, 0.6 * loop_width);
  addKnitPathPoint(path, node.knit_position, nextNode.knit_position.clone().sub(node.knit_position), 0.55);
  return resolveKnitPathPoints(graph, path, batch);
}
