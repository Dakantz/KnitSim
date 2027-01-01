import { KnitMode, KnitNode } from "..";
import type { PatternViz3D } from "./viz";

import * as d3 from "d3";
import * as THREE from "three";

export class KnitNode3D extends KnitNode {
  boundLoop = new THREE.Matrix4();
  boundLink = new THREE.Matrix4();
  position: THREE.Vector3 = new THREE.Vector3();
  knit_position: THREE.Vector3 = new THREE.Vector3();
  curve: THREE.CatmullRomCurve3;
  yarn_geometry: THREE.TubeGeometry;
  material: THREE.Material;
  mesh: THREE.Mesh;
  normal: THREE.Vector3 = new THREE.Vector3();
  force: THREE.Vector3 = new THREE.Vector3();
  velocity: THREE.Vector3 = new THREE.Vector3();
  next_dir: THREE.Vector3 = new THREE.Vector3();
  mode: KnitMode = KnitMode.FLAT;
  previous_node_id: number;
  target_node_id: number = 0;
  inc_node_ids: number[] = [];
  has_above_node: boolean = false;
  instanced: boolean = true;

  node_sphere_mesh: THREE.Mesh;
  normal_helper: THREE.ArrowHelper;
  force_helper: THREE.ArrowHelper;
  outgoing_helpers: THREE.ArrowHelper[] = [];

  line_number_element: HTMLElement = null;
  constructor(node: KnitNode, position: THREE.Vector3) {
    super(node.type, node.yarnSpec, node.start_of_row, node.side, node.id);
    for (let key in node) {
      this[key] = node[key];
    }
    this.previous_node_id = this.previous_node?.id ?? this.id;
    this.position = new THREE.Vector3();
  }

  preRender(viz: PatternViz3D) {
    if (this.node_sphere_mesh) this.node_sphere_mesh.visible = viz.show_nodes;
    if (this.normal_helper) this.normal_helper.visible = viz.show_normals;
    if (this.force_helper) this.force_helper.visible = viz.show_forces;
    for (let helper of this.outgoing_helpers) {
      helper.visible = viz.show_edges;
    }
  }
  highlightPreRender(viz: PatternViz3D, color: number) {
    if (this.node_sphere_mesh) {
      this.node_sphere_mesh.material = new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.7 });
      this.node_sphere_mesh.visible = true;
    }
  }
}
