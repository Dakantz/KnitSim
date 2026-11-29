@compute @workgroup_size(64)
fn calculateNormals(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let nodeId = invocation.x;
  if (nodeId >= parameters.nodeCount) {
    return;
  }

  let start = edgeOffsets[nodeId];
  let end = edgeOffsets[nodeId + 1u];
  var neighborCount = 0u;
  var center = nodes[nodeId].position.xyz;
  for (var cursor = start; cursor < end; cursor += 1u) {
    let edge = edges[incidentEdges[cursor]];
    var otherId = edge.source;
    if (edge.source == nodeId) {
      otherId = edge.to;
    }
    if (otherId == nodeId) {
      continue;
    }
    center += nodes[otherId].position.xyz;
    neighborCount += 1u;
  }

  if (neighborCount < 2u) {
    calculatedNormals[nodeId] = nodes[nodeId].normal;
    return;
  }

  center /= f32(neighborCount + 1u);
  var covariance = array<vec3<f32>, 3>(
    vec3<f32>(0.0),
    vec3<f32>(0.0),
    vec3<f32>(0.0),
  );

  var difference = nodes[nodeId].position.xyz - center;
  for (var row = 0u; row < 3u; row += 1u) {
    for (var column = 0u; column < 3u; column += 1u) {
      covariance[row][column] += difference[row] * difference[column];
    }
  }

  for (var cursor = start; cursor < end; cursor += 1u) {
    let edge = edges[incidentEdges[cursor]];
    var otherId = edge.source;
    if (edge.source == nodeId) {
      otherId = edge.to;
    }
    if (otherId == nodeId) {
      continue;
    }
    difference = nodes[otherId].position.xyz - center;
    for (var row = 0u; row < 3u; row += 1u) {
      for (var column = 0u; column < 3u; column += 1u) {
        covariance[row][column] += difference[row] * difference[column];
      }
    }
  }

  var eigenvectors = array<vec3<f32>, 3>(
    vec3<f32>(1.0, 0.0, 0.0),
    vec3<f32>(0.0, 1.0, 0.0),
    vec3<f32>(0.0, 0.0, 1.0),
  );
  for (var iteration = 0u; iteration < 32u; iteration += 1u) {
    var p = 0u;
    var q = 1u;
    var largest = abs(covariance[p][q]);
    let value02 = abs(covariance[0u][2u]);
    if (value02 > largest) {
      p = 0u;
      q = 2u;
      largest = value02;
    }
    let value12 = abs(covariance[1u][2u]);
    if (value12 > largest) {
      p = 1u;
      q = 2u;
      largest = value12;
    }
    if (largest < 1e-12) {
      break;
    }

    let angle = 0.5 * atan2(2.0 * covariance[p][q], covariance[q][q] - covariance[p][p]);
    let cosine = cos(angle);
    let sine = sin(angle);
    let pp = covariance[p][p];
    let qq = covariance[q][q];
    let pq = covariance[p][q];

    for (var index = 0u; index < 3u; index += 1u) {
      if (index == p || index == q) {
        continue;
      }
      let ip = covariance[index][p];
      let iq = covariance[index][q];
      covariance[index][p] = cosine * ip - sine * iq;
      covariance[p][index] = covariance[index][p];
      covariance[index][q] = sine * ip + cosine * iq;
      covariance[q][index] = covariance[index][q];
    }
    covariance[p][p] = cosine * cosine * pp - 2.0 * sine * cosine * pq + sine * sine * qq;
    covariance[q][q] = sine * sine * pp + 2.0 * sine * cosine * pq + cosine * cosine * qq;
    covariance[p][q] = 0.0;
    covariance[q][p] = 0.0;

    let eigenvectorP = eigenvectors[p];
    let eigenvectorQ = eigenvectors[q];
    eigenvectors[p] = cosine * eigenvectorP - sine * eigenvectorQ;
    eigenvectors[q] = sine * eigenvectorP + cosine * eigenvectorQ;
  }

  var smallest = 0u;
  if (covariance[1u][1u] < covariance[smallest][smallest]) {
    smallest = 1u;
  }
  if (covariance[2u][2u] < covariance[smallest][smallest]) {
    smallest = 2u;
  }
  calculatedNormals[nodeId] = vec4<f32>(eigenvectors[smallest], 0.0);
}

@compute @workgroup_size(1)
fn orientNormals(@builtin(global_invocation_id) invocation: vec3<u32>) {
  if (invocation.x != 0u) {
    return;
  }

  for (var nodeId = 0u; nodeId < parameters.nodeCount; nodeId += 1u) {
    let start = edgeOffsets[nodeId];
    let end = edgeOffsets[nodeId + 1u];
    var neighborCount = 0u;
    for (var cursor = start; cursor < end; cursor += 1u) {
      let edge = edges[incidentEdges[cursor]];
      var otherId = edge.source;
      if (edge.source == nodeId) {
        otherId = edge.to;
      }
      if (otherId != nodeId) {
        neighborCount += 1u;
      }
    }
    if (neighborCount < 2u) {
      continue;
    }

    var normal = calculatedNormals[nodeId].xyz;
    var orientation = parameters.upVector.xyz;
    for (var cursor = start; cursor < end; cursor += 1u) {
      let edge = edges[incidentEdges[cursor]];
      var otherId = edge.source;
      if (edge.source == nodeId) {
        otherId = edge.to;
      }
      if (otherId == nodeId) {
        continue;
      }
      let otherNormal = nodes[otherId].normal.xyz;
      if (dot(otherNormal, otherNormal) > 0.0) {
        orientation = otherNormal;
        break;
      }
    }
    if (dot(normal, orientation) < 0.0) {
      normal = -normal;
    }
    calculatedNormals[nodeId] = vec4<f32>(normal, 0.0);
    nodes[nodeId].normal = vec4<f32>(normal, 0.0);
  }
}


