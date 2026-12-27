@compute @workgroup_size(1)
fn computeHeuristicLayout(@builtin(global_invocation_id) invocation: vec3<u32>) {
  if (invocation.x != 0u) {
    return;
  }

  for (var nodeId = 0u; nodeId < layoutParameters.nodeCount; nodeId += 1u) {
    let layoutNode = layoutNodes[nodeId];
    let rowClosed = (layoutNode.flags & 1u) != 0u;
    let hasStartNode = (layoutNode.flags & 2u) != 0u;
    let moveYarnOver = (layoutNode.flags & 4u) != 0u;
    var position = nodes[nodeId].position.xyz;

    if (moveYarnOver) {
      position = nodes[layoutNode.previousNodeIndex].position.xyz +
        layoutParameters.planeNormal.xyz * layoutParameters.stepSizeY;
      nodes[nodeId].position = vec4<f32>(position, 0.0);
    }

    var offsetPosition = vec3<f32>(0.0);
    if (rowClosed) {
      if (hasStartNode && layoutNode.nodeIndex < layoutNode.rowSize) {
        let progress = f32(layoutNode.nodeIndex) / f32(layoutNode.rowSize);
        let angle = layoutNode.xOffsetModifier * progress * 6.28318530718;
        let radius = layoutNode.radius;
        let x = radius * cos(angle);
        let y = radius * sin(angle);
        let courseIndex = layoutNode.rowNumber - layoutParameters.firstRoundNumber;
        let levelGridTop = layoutParameters.flattenRoundTop != 0u &&
          layoutNode.rowNumber == layoutParameters.lastRoundNumber;
        let height = (f32(courseIndex) + select(progress, 0.0, levelGridTop || courseIndex == 0)) * layoutParameters.stepSizeY;

        position = layoutParameters.roundCenter.xyz +
          layoutParameters.up.xyz * x +
          layoutParameters.right.xyz * y +
          layoutParameters.planeNormal.xyz * height;
        nodes[nodeId].position = vec4<f32>(position, 0.0);
      }
    } else {
      offsetPosition = layoutParameters.up.xyz *
        (layoutNode.xOffsetModifier * layoutParameters.stepSizeX);
    }

    position = nodes[nodeId].position.xyz;
    let start = edgeOffsets[nodeId];
    let end = edgeOffsets[nodeId + 1u];
    for (var cursor = start; cursor < end; cursor += 1u) {
      let edge = edges[incidentEdges[cursor]];
      if (edge.source != nodeId) {
        continue;
      }
      if (edge.direction == 0u && !rowClosed) {
        nodes[edge.to].position = vec4<f32>(position + offsetPosition, 0.0);
      } else if (edge.direction == 1u) {
        nodes[edge.to].position = vec4<f32>(
          position + layoutParameters.planeNormal.xyz * layoutParameters.stepSizeY,
          0.0,
        );
      }
    }
  }
}

