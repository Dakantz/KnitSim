import { KnitEdgeDirection, KnitMode, KnitNodeType, KnitSide } from '..';
import * as THREE from "three";
import type { KnitGraph3D } from "./graph";
import { KnitPathPointBatch } from "../../../webgpu/knitsim/graph/graph.paths";

export async function computeKnitPaths(graph: KnitGraph3D, loop_width = 0.2, instancing = true) {
  const nodes = graph.getNodes();
  graph.knitpaths = {};
  graph.yo_fix_map.clear();
  graph.row_length_list = [];
  if (nodes.length === 0) return;

  let is_round = false;
  const sampleIndex = Math.min(2, nodes.length - 1);
  if (nodes[0].mode === KnitMode.ROUND || nodes[sampleIndex].position.z !== 0) is_round = true;

  const has_explicit_stitch_topology = nodes.some((node) => {
    const incomingColumnEdges = graph.incoming(node, KnitEdgeDirection.COLUMN);
    return (node.yarn_over && incomingColumnEdges.length === 0) || incomingColumnEdges.length > 1;
  });

  const knitPositionData = new ArrayBuffer(nodes.length * 48);
  const knitPositionView = new DataView(knitPositionData);
  nodes.forEach((node, index) => {
    let offset = node.side === KnitSide.RIGHT ? graph.cfg.offset_knit : graph.cfg.offset_purl;
    if (node.side === KnitSide.WRONG) offset *= -0.9;
    const recordOffset = index * 48;
    [node.position, node.normal].forEach((vector, vectorIndex) => {
      const vectorOffset = recordOffset + vectorIndex * 16;
      knitPositionView.setFloat32(vectorOffset, vector.x, true);
      knitPositionView.setFloat32(vectorOffset + 4, vector.y, true);
      knitPositionView.setFloat32(vectorOffset + 8, vector.z, true);
      knitPositionView.setFloat32(vectorOffset + 12, 0, true);
    });
    knitPositionView.setFloat32(recordOffset + 32, offset * 0.5, true);
  });
  const knitPositionValues = await graph.graph_sim.computeKnitPositions(knitPositionData, nodes.length);
  nodes.forEach((node, index) => {
    const offset = index * 4;
    node.knit_position.set(knitPositionValues[offset], knitPositionValues[offset + 1], knitPositionValues[offset + 2]);
  });

  let row_yo_num = 0;
  for (const node of nodes) {
    if (node.start_of_row) row_yo_num = 0;
    if (!has_explicit_stitch_topology && node.yarn_over) row_yo_num++;

    const edges = graph.edgesOf(node);
    if (!has_explicit_stitch_topology && row_yo_num > 0) {
      for (const edge of edges) {
        if (edge.to === node.id && edge.direction === KnitEdgeDirection.COLUMN && !graph.yo_fix_map.has(edge.from)) {
          graph.yo_fix_map.set(edge.from, row_yo_num);
        }
      }
    }

    node.has_above_node = edges.some(
      (edge) => edge.to === node.id && edge.direction === KnitEdgeDirection.COLUMN,
    );
    if (graph.row_length_list.length > 0 && graph.row_length_list[graph.row_length_list.length - 1] < node.col_number) {
      node.has_above_node = false;
    }

    if ((node.id < nodes.length - 1 && graph.getNode(node.id + 1).start_of_row) || node.id === nodes.length - 1) {
      graph.row_length_list.push(node.col_number);
    }
    if (is_round) node.mode = KnitMode.ROUND;
  }

  const paths: Record<number, THREE.Vector3[]> = {};
  const pathPointBatch = new KnitPathPointBatch(graph);
  const pendingPaths: Promise<void>[] = [];
  const gpuTransforms: { node: (typeof nodes)[number]; previous: (typeof nodes)[number]; next: (typeof nodes)[number]; front: (typeof nodes)[number] }[] = [];
  for (const node of nodes) {
    let path: THREE.Vector3[];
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
      (!is_round && node.row_number === graph.getNode(nodes.length - 1).row_number)
    ) {
      node.instanced = false;
      pendingPaths.push(
        graph.constructBindOff(node, loop_width, pathPointBatch).then((path) => {
          paths[node.id] = path;
        }),
      );
      continue;
    } else {
      const yo_fix = graph.yo_fix_map.get(node.id) ?? 0;
      if (instancing) {
        const [previous, next] = graph.rowNeighbours(node, is_round);
        const resolved = graph.resolveFrontNode(node, is_round, yo_fix);
        if (!resolved) {
          path = [];
        } else {
          const { front_node, terminal_live } = resolved;
          const increaseNodes = terminal_live
            ? []
            : graph.resolveIncreaseNodes(node, front_node, next, is_round);
          if (!terminal_live) front_node.has_above_node = true;
          if (increaseNodes.length > 0) {
            path = await graph.getInstanceTransforms(node, is_round, loop_width, yo_fix);
          } else {
            gpuTransforms.push({ node, previous, next, front: front_node });
            continue;
          }
        }
      } else {
        path = await graph.getExtendedKnits(node, is_round, loop_width, yo_fix);
        node.instanced = false;
      }
    }
    paths[node.id] = path;
  }

  if (gpuTransforms.length > 0) {
    const inputData = new ArrayBuffer(gpuTransforms.length * 112);
    const inputView = new DataView(inputData);
    gpuTransforms.forEach(({ node, previous, next, front }, index) => {
      const offset = index * 112;
      const vectors = [
        node.knit_position,
        front.knit_position,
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

  graph.yo_fix_map.clear();
  graph.row_length_list = [];
}
