import { KnitEdgeDirection, KnitMode, KnitNodeType, KnitSide } from '..';
import * as THREE from "three";
import type { KnitGraph3D } from "./graph";
import type { KnitNode3D } from "./node";
import { KnitPathPointBatch } from "../../../webgpu/knitsim/graph/graph.paths";

async function setKnitPositions(graph: KnitGraph3D, nodes: KnitNode3D[]) {
  const offsetFor = (node: KnitNode3D) =>
    node.side === KnitSide.RIGHT ? graph.cfg.offset_knit * 0.5 : graph.cfg.offset_purl * -0.45;
  if (graph.graph_sim.useCPU) {
    for (const node of nodes) node.knit_position.copy(node.position).addScaledVector(node.normal, offsetFor(node));
    return;
  }

  const knitPositionData = new ArrayBuffer(nodes.length * 48);
  const knitPositionView = new DataView(knitPositionData);
  nodes.forEach((node, index) => {
    const recordOffset = index * 48;
    [node.position, node.normal].forEach((vector, vectorIndex) => {
      const vectorOffset = recordOffset + vectorIndex * 16;
      knitPositionView.setFloat32(vectorOffset, vector.x, true);
      knitPositionView.setFloat32(vectorOffset + 4, vector.y, true);
      knitPositionView.setFloat32(vectorOffset + 8, vector.z, true);
      knitPositionView.setFloat32(vectorOffset + 12, 0, true);
    });
    knitPositionView.setFloat32(recordOffset + 32, offsetFor(node), true);
  });
  const knitPositionValues = await graph.graph_sim.computeKnitPositions(knitPositionData, nodes.length);
  nodes.forEach((node, index) => {
    const offset = index * 4;
    node.knit_position.set(knitPositionValues[offset], knitPositionValues[offset + 1], knitPositionValues[offset + 2]);
  });
}

export async function computeKnitPaths(graph: KnitGraph3D, loop_width = 0.2, instancing = true) {
  const nodes = graph.getNodes();
  const paths: Record<number, THREE.Vector3[]> = {};
  if (nodes.length === 0) {
    graph.knitpaths = paths;
    return;
  }

  const is_round = graph.round;
  await setKnitPositions(graph, nodes);
  if (graph.sockScale) {
    for (const node of nodes) {
      const relief = graph.cfg.yarn_thickness * (node.type === KnitNodeType.PURL ? -0.5 : 0.5);
      node.knit_position.copy(node.position).addScaledVector(node.normal, relief);
    }
  } else if (is_round && graph.closure === "gather") {
    // The turned cuff exposes the reverse face. Keep the rib relief on the
    // yarn only, so it does not change the rest lengths of the drape mesh.
    for (const node of nodes) {
      const { x, z } = node.position;
      const radius = Math.hypot(x, z);
      if (!radius) continue;
      const recessed = graph.isRecessed(node);
      const relief = Math.min(graph.cfg.yarn_thickness * 1.5, radius / 2);
      const scale = 1 + (recessed ? -relief : relief) / radius;
      node.knit_position.set(x * scale, node.position.y, z * scale);
    }
  }
  for (const node of graph.graftPairs.keys()) node.knit_position.copy(node.position);
  const lastRow = nodes[nodes.length - 1].row_number;
  for (const node of nodes) {
    node.mode = is_round ? KnitMode.ROUND : KnitMode.FLAT;
    node.has_above_node = false;
  }

  for (const edge of graph.edges) {
    if (edge.direction !== KnitEdgeDirection.COLUMN) continue;
    const target = graph.nodes[edge.to];
    target.has_above_node = true;
    const source = graph.nodes[edge.from];
    // The yarn runs over the needle, not through a loop below. Lift the
    // connecting strand with the fabric to expose the eyelet underneath.
    if (source.yarn_over) source.knit_position.lerp(target.knit_position, 0.24);
  }

  const pathPointBatch = new KnitPathPointBatch(graph);
  const pendingPaths: Promise<void>[] = [];
  const gpuTransforms: { node: KnitNode3D; previous: KnitNode3D; next: KnitNode3D; head: THREE.Vector3 }[] = [];
  for (const node of nodes) {
    if (node.id === 0) {
      node.instanced = false;
      pendingPaths.push(
        graph.constructCastOn(node, loop_width, instancing, pathPointBatch).then((path) => {
          paths[node.id] = path;
        }),
      );
      continue;
    } else if (
      node.type === KnitNodeType.BIND_OFF ||
      (!is_round && node.row_number === lastRow)
    ) {
      node.instanced = false;
      pendingPaths.push(
        graph.constructBindOff(node, loop_width, pathPointBatch).then((path) => {
          paths[node.id] = path;
        }),
      );
      continue;
    }

    node.instanced = instancing;
    if (!instancing) {
      paths[node.id] = await graph.getExtendedKnits(node, is_round, loop_width);
      continue;
    }
    const [previous, next] = graph.rowNeighbours(node, is_round);
    const { head, front_node, terminal_live } = graph.resolveFrontNode(node, is_round, 0);
    if (!terminal_live && (is_round ? next.start_of_row : node.start_of_row) &&
        graph.resolveIncreaseNodes(node, front_node, next, is_round).length > 0) {
      paths[node.id] = await graph.getInstanceTransforms(node, is_round, loop_width);
      continue;
    }
    if (!graph.graph_sim.useCPU) {
      gpuTransforms.push({ node, previous, next, head });
      continue;
    }
    // Keep the five-vector instance ABI and reuse frame storage. A Promise,
    // typed-array round trip or TubeGeometry per stitch is costly at 9k loops.
    const cached = graph.knitpaths[node.id];
    const path = cached?.length === 5 ? cached : Array.from({ length: 5 }, () => new THREE.Vector3());
    path[0].copy(node.knit_position);
    path[1].copy(head);
    path[2].subVectors(next.position, node.start_of_row ? node.position : previous.position);
    path[3].subVectors(path[1], path[0]);
    path[4].subVectors(next.knit_position, path[0]);
    paths[node.id] = path;
  }

  if (gpuTransforms.length > 0) {
    const inputData = new ArrayBuffer(gpuTransforms.length * 112);
    const inputView = new DataView(inputData);
    gpuTransforms.forEach(({ node, previous, next, head }, index) => {
      const offset = index * 112;
      const vectors = [
        node.knit_position,
        head,
        node.position,
        previous.position,
        next.position,
        next.knit_position,
      ];
      vectors.forEach((vector, vectorIndex) => {
        const vectorOffset = offset + vectorIndex * 16;
        inputView.setFloat32(vectorOffset, vector.x, true);
        inputView.setFloat32(vectorOffset + 4, vector.y, true);
        inputView.setFloat32(vectorOffset + 8, vector.z, true);
        inputView.setFloat32(vectorOffset + 12, 0, true);
      });
      inputView.setUint32(offset + 96, node.start_of_row ? 1 : 0, true);
    });
    const transforms = await graph.graph_sim.computeKnitPathTransforms(inputData, gpuTransforms.length);
    gpuTransforms.forEach(({ node }, index) => {
      const path: THREE.Vector3[] = [];
      const transformOffset = index * 20;
      for (let point = 0; point < 5; point++) {
        const offset = transformOffset + point * 4;
        path.push(new THREE.Vector3(transforms[offset], transforms[offset + 1], transforms[offset + 2]));
      }
      paths[node.id] = path;
    });
  }

  await pathPointBatch.flush();
  await Promise.all(pendingPaths);

  graph.knitpaths = paths;
}
