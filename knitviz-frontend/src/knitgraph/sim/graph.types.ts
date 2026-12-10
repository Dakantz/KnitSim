import type { KnitEdgeDirection, KnitMode, KnitNodeType, KnitSide } from "..";

export type Vector3f = {
  x: number;
  y: number;
  z: number;
};

export type NodeC = {
  id: number;
  line_number: number;
  row_number: number;
  col_number: number;
  start_of_row: boolean;
  type: KnitNodeType;
  yarn_over: boolean;
  mode: KnitMode;
  side: KnitSide;
  previous_node_id: number;
  position: Vector3f;
  normal: Vector3f;
  next_dir: Vector3f;
  instanced: boolean;
};

export type Edge = {
  id: number;
  from: number;
  to: number;
  direction: KnitEdgeDirection;
};

export type YarnSpecC = {
  color: number;
  weight: number;
};

export type GraphConfig = {
  step_size_x: number;
  step_size_y: number;
  offset_bidirectional: number;
  offset_purl: number;
  offset_knit: number;
  yarn_thickness: number;
  loop_width: number;
  up_vector: Vector3f;
  right_vector: Vector3f;
  flatten_round_top: boolean;
};

export type KnitSimConfig = {
  offset_scaler: number;
  f_flattening_factor: number;
  f_expansion_factor: number;
  f_repel_factor: number;
};

export type TraversalInstruction = {
  in: boolean;
  direction: KnitEdgeDirection;
};

export type TraversalResult = {
  nodes: NodeC[];
  edges: Edge[];
};

export type RowResult = {
  nodes: NodeC[];
  closed: boolean;
};
