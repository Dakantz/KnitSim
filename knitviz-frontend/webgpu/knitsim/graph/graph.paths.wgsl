@compute @workgroup_size(64)
fn computeKnitPathTransforms(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let transformId = invocation.x;
  if (transformId >= arrayLength(&knitPathTransformInputs)) {
    return;
  }

  let transform = knitPathTransformInputs[transformId];
  var rowPosition = transform.nextPosition.xyz - transform.previousPosition.xyz;
  if (transform.flags.x != 0u) {
    rowPosition = transform.nextPosition.xyz - transform.nodePosition.xyz;
  }
  let columnPosition = transform.frontKnitPosition.xyz - transform.nodeKnitPosition.xyz;
  let rowKnitPosition = transform.nextKnitPosition.xyz - transform.nodeKnitPosition.xyz;
  let outputOffset = transformId * 5u;
  knitPathTransforms[outputOffset] = transform.nodeKnitPosition;
  knitPathTransforms[outputOffset + 1u] = transform.frontKnitPosition;
  knitPathTransforms[outputOffset + 2u] = vec4<f32>(rowPosition, 0.0);
  knitPathTransforms[outputOffset + 3u] = vec4<f32>(columnPosition, 0.0);
  knitPathTransforms[outputOffset + 4u] = vec4<f32>(rowKnitPosition, 0.0);
}

@compute @workgroup_size(64)
fn computeKnitIncreasePaths(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pathId = invocation.x;
  if (pathId >= arrayLength(&knitIncreasePathInputs)) {
    return;
  }

  let path = knitIncreasePathInputs[pathId];
  var rowPosition = path.frontKnitPosition.xyz - path.frontPreviousKnitPosition.xyz;
  if (path.flags.w != 0u && path.flags.y == 0u && path.flags.z != 0u) {
    rowPosition = path.frontNextKnitPosition.xyz - path.frontKnitPosition.xyz;
  }
  if (path.flags.x == 0u) {
    rowPosition *= -1.0;
  }
  rowPosition = safeNormalize(rowPosition);

  let columnPosition = safeNormalize(path.frontKnitPosition.xyz - path.nodeKnitPosition.xyz);
  let loopWidth = path.parameters.x;
  let typeMod = path.parameters.y;
  let outputOffset = pathId * 6u;
  let nodeRowWidth = select(-loopWidth, loopWidth, path.flags.x != 0u);
  var increaseStart = vec4<f32>(0.0);
  if (path.parameters.z != 0.0) {
    increaseStart = vec4<f32>(
      path.nodeKnitPosition.xyz + path.rowKnitPosition.xyz * nodeRowWidth,
      0.0,
    );
  }
  knitIncreasePathPoints[outputOffset] = increaseStart;
  knitIncreasePathPoints[outputOffset + 1u] = vec4<f32>(
    path.frontKnitPosition.xyz + rowPosition * loopWidth - columnPosition * (0.1 * loopWidth) + path.nodeNormal.xyz * (0.1 * typeMod),
    0.0,
  );
  knitIncreasePathPoints[outputOffset + 2u] = vec4<f32>(
    path.frontKnitPosition.xyz + rowPosition * (0.7 * loopWidth) + columnPosition * (0.1 * loopWidth) - path.nodeNormal.xyz * (0.1 * typeMod),
    0.0,
  );
  knitIncreasePathPoints[outputOffset + 3u] = vec4<f32>(
    path.frontKnitPosition.xyz - rowPosition * loopWidth + columnPosition * (0.1 * loopWidth) - path.nodeNormal.xyz * (0.1 * typeMod),
    0.0,
  );
  knitIncreasePathPoints[outputOffset + 4u] = vec4<f32>(
    path.frontKnitPosition.xyz - rowPosition * (0.7 * loopWidth) - columnPosition * (0.1 * loopWidth) + path.nodeNormal.xyz * (0.1 * typeMod),
    0.0,
  );
  knitIncreasePathPoints[outputOffset + 5u] = vec4<f32>(
    path.nodeKnitPosition.xyz + rowPosition * nodeRowWidth,
    0.0,
  );
}

@compute @workgroup_size(64)
fn computeKnitPathPoints(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pointId = invocation.x;
  if (pointId >= arrayLength(&knitPathPointInputs)) {
    return;
  }

  let point = knitPathPointInputs[pointId];
  var directionA = point.directionA.xyz;
  var directionB = point.directionB.xyz;
  var directionC = point.directionC.xyz;
  if (point.directionA.w != 0.0) {
    directionA = safeNormalize(directionA);
  }
  if (point.directionB.w != 0.0) {
    directionB = safeNormalize(directionB);
  }
  if (point.directionC.w != 0.0) {
    directionC = safeNormalize(directionC);
  }
  let position = point.position.xyz +
    directionA * point.coefficients.x +
    directionB * point.coefficients.y +
    directionC * point.coefficients.z;
  knitPathPoints[pointId] = vec4<f32>(position, 0.0);
}

@compute @workgroup_size(64)
fn computeKnitPositions(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let nodeId = invocation.x;
  if (nodeId >= arrayLength(&knitPositionInputs)) {
    return;
  }

  let input = knitPositionInputs[nodeId];
  knitPositions[nodeId] = vec4<f32>(input.position.xyz + input.normal.xyz * input.offset.x, 0.0);
}
