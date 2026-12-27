import { KnitEdgeDirection, KnitSide } from '../../../src/knitgraph';
import * as THREE from "three";
import type { KnitGraph3D } from "../../../src/knitgraph/3d/graph";

export async function computeHeuristicLayout(graph: KnitGraph3D) {
  const nodes = Object.values(graph.nodes);
  if (nodes.length === 0) return;
  await graph.graph_sim.prepare();

  const nodeIndices = new Map<number, number>();
  nodes.forEach((node, index) => nodeIndices.set(node.id, index));
  const up = new THREE.Vector3(graph.cfg.up_vector.x, graph.cfg.up_vector.y, graph.cfg.up_vector.z);
  const right = new THREE.Vector3(graph.cfg.right_vector.x, graph.cfg.right_vector.y, graph.cfg.right_vector.z);
  const planeNormal = up.clone().cross(right);
  const roundRadii = new Map<number, number>();
  const roundSizes = new Map<number, number>();
  let firstRoundNumber = 0;
  let lastRoundNumber = 0;
  let lastRoundSize = 0;
  let hasClosedRound = false;

  for (const node of Object.values(graph.nodes)) {
    if (!node.start_of_row) continue;
    const row = graph.row(node);
    if (!row.closed) continue;

    const radius = (row.round.length * graph.cfg.step_size_x) / (2 * Math.PI);
    roundRadii.set(node.row_number, radius);
    roundSizes.set(node.row_number, row.round.length);

    if (!hasClosedRound || node.row_number < firstRoundNumber) {
      firstRoundNumber = node.row_number;
    }
    if (!hasClosedRound || node.row_number > lastRoundNumber) {
      lastRoundNumber = node.row_number;
      lastRoundSize = row.round.length;
    }
    hasClosedRound = true;
  }

  const roundCenter = new THREE.Vector3();
  if (graph.closure === "gather") roundRadii.set(lastRoundNumber, graph.cfg.yarn_thickness);

  if (graph.graph_sim.useCPU) {
    for (const node of nodes) {
      const radius = roundRadii.get(node.row_number);
      const sign = node.side === KnitSide.WRONG ? 1 : -1;
      if (radius !== undefined) {
        const progress = node.col_number / roundSizes.get(node.row_number)!;
        const angle = sign * progress * 2 * Math.PI;
        const rise = node.row_number === firstRoundNumber || node.row_number === lastRoundNumber ? 0 : progress;
        node.position.copy(up).multiplyScalar(radius * Math.cos(angle))
          .addScaledVector(right, radius * Math.sin(angle))
          .addScaledVector(planeNormal, (node.row_number - firstRoundNumber + rise) * graph.cfg.step_size_y);
        node.normal.set(Math.cos(angle), 0, -Math.sin(angle));
      } else {
        if (node.start_of_row && node.yarn_over && node.previous_node) {
          node.position.copy(graph.getNode(node.previous_node.id).position).addScaledVector(planeNormal, graph.cfg.step_size_y);
        }
        node.normal.set(0, 0, -1);
      }
      for (const edge of graph.outgoing(node)) {
        const target = graph.getNode(edge.to);
        if (edge.direction === KnitEdgeDirection.ROW && radius === undefined) {
          target.position.copy(node.position).addScaledVector(up, sign * graph.cfg.step_size_x);
        } else if (edge.direction === KnitEdgeDirection.COLUMN) {
          target.position.copy(node.position).addScaledVector(planeNormal, graph.cfg.step_size_y);
        }
      }
    }
    return;
  }

  const layoutNodeData = new ArrayBuffer(nodes.length * 32);
  const layoutNodeView = new DataView(layoutNodeData);
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    const row = graph.row(node);
    const xOffsetModifier = node.side === KnitSide.WRONG ? 1 : -1;
    const roundIndex = row.round.findIndex((rowNode) => rowNode.id === node.id);
    const startNode = row.round.find((rowNode) => rowNode.start_of_row);
    let flags = row.closed ? 1 : 0;
    if (startNode) flags |= 2;
    let previousNodeIndex = 0;
    if (!row.closed && node.start_of_row && node.yarn_over) {
      const incomingColumnEdges = graph.incoming(node, KnitEdgeDirection.COLUMN);
      const previousNode = node.previous_node;
      if (
        incomingColumnEdges.length === 0 &&
        previousNode &&
        previousNode.id !== node.id &&
        previousNode.row_number < node.row_number
      ) {
        const previousIndex = nodeIndices.get(previousNode.id);
        if (previousIndex !== undefined) {
          flags |= 4;
          previousNodeIndex = previousIndex;
        }
      }
    }

    const offset = index * 32;
    layoutNodeView.setUint32(offset, flags, true);
    layoutNodeView.setUint32(offset + 4, Math.max(0, roundIndex), true);
    layoutNodeView.setUint32(offset + 8, Math.max(1, row.round.length), true);
    layoutNodeView.setInt32(offset + 12, node.row_number, true);
    layoutNodeView.setUint32(offset + 16, previousNodeIndex, true);
    layoutNodeView.setUint32(offset + 20, 0, true);
    layoutNodeView.setFloat32(offset + 24, xOffsetModifier, true);
    layoutNodeView.setFloat32(
      offset + 28,
      roundRadii.get(node.row_number) ?? 0,
      true,
    );
  }

  const layoutParameters = new ArrayBuffer(112);
  const parametersView = new DataView(layoutParameters);
  parametersView.setUint32(0, nodes.length, true);
  parametersView.setInt32(4, firstRoundNumber, true);
  parametersView.setInt32(8, lastRoundNumber, true);
  parametersView.setUint32(12, lastRoundSize, true);
  parametersView.setUint32(16, roundSizes.get(lastRoundNumber - 1) ?? 0, true);
  parametersView.setUint32(20, graph.cfg.flatten_round_top ? 1 : 0, true);
  parametersView.setFloat32(32, graph.cfg.step_size_x, true);
  parametersView.setFloat32(36, graph.cfg.step_size_y, true);
  parametersView.setFloat32(48, up.x, true);
  parametersView.setFloat32(52, up.y, true);
  parametersView.setFloat32(56, up.z, true);
  parametersView.setFloat32(64, right.x, true);
  parametersView.setFloat32(68, right.y, true);
  parametersView.setFloat32(72, right.z, true);
  parametersView.setFloat32(80, planeNormal.x, true);
  parametersView.setFloat32(84, planeNormal.y, true);
  parametersView.setFloat32(88, planeNormal.z, true);
  parametersView.setFloat32(96, roundCenter.x, true);
  parametersView.setFloat32(100, roundCenter.y, true);
  parametersView.setFloat32(104, roundCenter.z, true);

  await graph.graph_sim.computeHeuristicLayout(layoutNodeData, layoutParameters);
}

export function calculateNormals(graph: KnitGraph3D) {
  return graph.graph_sim.calculateNormals();
}

