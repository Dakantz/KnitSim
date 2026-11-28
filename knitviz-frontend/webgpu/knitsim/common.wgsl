struct Node {
  position: vec4<f32>,
  normal: vec4<f32>,
  velocity: vec4<f32>,
  force: vec4<f32>,
};

struct Edge {
  source: u32,
  to: u32,
  direction: u32,
  padding: u32,
};

struct Parameters {
  nodeCount: u32,
  padding0: u32,
  padding1: u32,
  padding2: u32,
  dt: f32,
  damping: f32,
  forceDamping: f32,
  stepSizeX: f32,
  stepSizeY: f32,
  offsetScaler: f32,
  expansion: f32,
  flattening: f32,
  repel: f32,
  minimumDistanceSquared: f32,
  padding3: u32,
  padding4: u32,
  referenceCenter: vec4<f32>,
  upVector: vec4<f32>,
};

struct LayoutNode {
  flags: u32,
  nodeIndex: u32,
  rowSize: u32,
  rowNumber: i32,
  previousNodeIndex: u32,
  padding: u32,
  xOffsetModifier: f32,
  radius: f32,
};

struct LayoutParameters {
  nodeCount: u32,
  firstRoundNumber: i32,
  lastRoundNumber: i32,
  lastRoundSize: u32,
  previousRoundSize: u32,
  flattenRoundTop: u32,
  padding0: u32,
  padding1: u32,
  stepSizeX: f32,
  stepSizeY: f32,
  padding2: f32,
  padding3: f32,
  up: vec4<f32>,
  right: vec4<f32>,
  planeNormal: vec4<f32>,
  roundCenter: vec4<f32>,
};

struct KnitPathTransformInput {
  nodeKnitPosition: vec4<f32>,
  frontKnitPosition: vec4<f32>,
  nodePosition: vec4<f32>,
  previousPosition: vec4<f32>,
  nextPosition: vec4<f32>,
  nextKnitPosition: vec4<f32>,
  flags: vec4<u32>,
};

struct KnitIncreasePathInput {
  nodeKnitPosition: vec4<f32>,
  frontKnitPosition: vec4<f32>,
  frontPreviousKnitPosition: vec4<f32>,
  frontNextKnitPosition: vec4<f32>,
  nodeNormal: vec4<f32>,
  rowKnitPosition: vec4<f32>,
  parameters: vec4<f32>,
  flags: vec4<u32>,
};

struct KnitPathPointInput {
  position: vec4<f32>,
  directionA: vec4<f32>,
  directionB: vec4<f32>,
  directionC: vec4<f32>,
  coefficients: vec4<f32>,
};

struct KnitPositionInput {
  position: vec4<f32>,
  normal: vec4<f32>,
  offset: vec4<f32>,
};

struct RecenterParameters {
  nodeCount: u32,
  dampening: f32,
  padding0: u32,
  padding1: u32,
  offset: vec4<f32>,
};

@group(0) @binding(0) var<storage, read_write> nodes: array<Node>;
@group(0) @binding(1) var<storage, read> edges: array<Edge>;
@group(0) @binding(2) var<storage, read> edgeOffsets: array<u32>;
@group(0) @binding(3) var<storage, read> incidentEdges: array<u32>;
@group(0) @binding(4) var<uniform> parameters: Parameters;
@group(0) @binding(5) var<storage, read_write> nextPositions: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> nextVelocities: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> centerSums: array<vec4<f32>>;
@group(0) @binding(8) var<storage, read_write> calculatedNormals: array<vec4<f32>>;
@group(0) @binding(9) var<storage, read> layoutNodes: array<LayoutNode>;
@group(0) @binding(10) var<uniform> layoutParameters: LayoutParameters;
@group(0) @binding(11) var<storage, read> knitPathTransformInputs: array<KnitPathTransformInput>;
@group(0) @binding(12) var<storage, read_write> knitPathTransforms: array<vec4<f32>>;
@group(0) @binding(13) var<storage, read> knitIncreasePathInputs: array<KnitIncreasePathInput>;
@group(0) @binding(14) var<storage, read_write> knitIncreasePathPoints: array<vec4<f32>>;
@group(0) @binding(15) var<storage, read> knitPathPointInputs: array<KnitPathPointInput>;
@group(0) @binding(16) var<storage, read_write> knitPathPoints: array<vec4<f32>>;
@group(0) @binding(18) var<storage, read> knitPositionInputs: array<KnitPositionInput>;
@group(0) @binding(19) var<storage, read_write> knitPositions: array<vec4<f32>>;
@group(0) @binding(20) var<uniform> recenterParameters: RecenterParameters;
var<workgroup> workgroupSums: array<vec3<f32>, 64>;

fn safeNormalize(value: vec3<f32>) -> vec3<f32> {
  let lengthSquared = dot(value, value);
  if (lengthSquared <= 1e-20) {
    return vec3<f32>(0.0);
  }
  return value * inverseSqrt(lengthSquared);
}
