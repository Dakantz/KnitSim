import * as d3 from "d3";
import * as THREE from "three";
import { KnitEdge, KnitEdgeDirection, KnitGraph, KnitMode, KnitNode, KnitNodeType, KnitSide, KnittingState } from "..";
import { frontViewFrameOptions, PreviewOrbit } from "@/three/previewOrbit";
import type { VizRendererStage } from "@/three/vizRendererStage";
import { fromVec3, toVec3 } from "../helpers";
import * as mjs from "mathjs";
import GUI from "three/examples/jsm/libs/lil-gui.module.min.js";
import type { GraphConfig } from "../sim/graph.types";
import { KnitGraph3D } from "./graph";
import type { KnitNode3D } from "./node";
const CLICK_DRAG_TOLERANCE_PX = 4;
const HIGHLIGHT_COLOR = new THREE.Color(0xd946ef);
const HOVER_COLOR = new THREE.Color(0x0ea5e9);
const SCREENSHOT_SIZE = { width: 1400, height: 900 };
const SCREENSHOT_BACKGROUND = 0xf8fafc;

// 3D circle packing based upon https://observablehq.com/@analyzer2004/3d-circle-packing
// expanded with Topic links and fixed height of nodes (TODO)
export enum PatternViz3DEvents {
  click = "click",
  mouseover = "mouseover",
  mouseout = "mouseout",
  render = "render",
  paint = "paint",
}
export class PatternViz3D {
  width = 1000;
  height = 500;

  three_div: HTMLElement = null;
  camera: THREE.PerspectiveCamera = null;
  scene: THREE.Scene = null;
  renderer: THREE.WebGLRenderer = null;
  raycaster = new THREE.Raycaster();
  inst_nodemesh: THREE.InstancedMesh = null;
  inst_knitmesh: THREE.InstancedMesh = null;
  inst_tubemesh: THREE.InstancedMesh = null;
  dimensions = {
    width: 100,
    height: 20,
    depth: 1000,
  };

  knit_dimensions = {
    step_size_x: 0.5,
    step_size_y: 1,
    offset_bidirectional: 0.1,
    offset_purl: 0.4,
    offset_knit: -0.3,
    yarn_thickness: 0.03,
    loop_width: 0.20
  };

  pool = {
    materials: {} as Record<number, THREE.Material>,
    yarn_material: {} as Record<string, THREE.Material>,
    sphere_mesh: {} as Record<number, THREE.Mesh>,
    sphere_material: {} as Record<KnitSide, THREE.MeshBasicMaterial>,
  };
  graph: KnitGraph3D;

  gui = null;
  highlighted_node: KnitNode3D = null;
  highlighted_ids: number[] = [];
  hovered_ids: number[] = [];
  changed_highlighted_node = false;
  show_normals = false;
  show_edges = false;
  show_forces = false;
  show_nodes = true;
  show_labels = true;
  deferCompute = false;
  controls: PreviewOrbit | null = null;
  private sharedStage: VizRendererStage;
  contentRoot = new THREE.Group();

  isDrawingMode = false;
  activeDrawColor = "#000000";
  isPainting = false;
  hovered_node: KnitNode3D | null = null;
  /** Returns true while another scene interaction (e.g. a transform gizmo) owns the pointer. */
  clickGuard: (() => boolean) | null = null;
  private pressPosition: { x: number; y: number } | null = null;
  private computePromise: Promise<void> | null = null;
  private useGui = false;

  private pointerMoveHandler = (event: MouseEvent) => this.onPointerMove(event);
  private clickHandler = (event: MouseEvent) => this.updateClickedNode(event);
  private mouseDownHandler = (event: MouseEvent) => this.onMouseDown(event);
  private mouseUpHandler = (event: MouseEvent) => this.onMouseUp(event);

  constructor(
    public query_renderer: string,
    graph: KnitGraph,
    options: { deferCompute?: boolean; stage: VizRendererStage; gui?: boolean },
  ) {
    this.graph = new KnitGraph3D(graph);
    this.show_forces = !this.graph.round;
    this.deferCompute = options.deferCompute ?? false;
    this.sharedStage = options.stage;
    this.useGui = options.gui ?? false;
    this.init();
  }
  /** Resolves once the knit geometry has been computed (or immediately if computation has not started). */
  get ready(): Promise<void> {
    return this.computePromise ?? Promise.resolve();
  }
  async stepSim(time: number) {
    await this.ready;
    const accumulated_movement = await this.graph.step(time);
    for (const node_id in this.graph.nodes) {
      const node = this.graph.nodes[node_id];
      let sphere_matrix = new THREE.Matrix4().makeTranslation(node.position.x, node.position.y, node.position.z)
      this.inst_nodemesh.setMatrixAt(node.id, sphere_matrix);
      if (node.instanced) {
        this.updateInstancedMeshes(node);
      }
      this.inst_nodemesh.instanceMatrix.needsUpdate = true;
    }

    this.render();
    return accumulated_movement;
  }
  private initGraph() {
    const rowSizes = new Map<number, number>();
    for (const node of Object.values(this.graph.nodes)) {
      rowSizes.set(node.row_number, (rowSizes.get(node.row_number) ?? 0) + 1);
    }
    const rowNumbers = [...rowSizes.keys()].sort((a, b) => a - b);
    const lastRowNumber = rowNumbers[rowNumbers.length - 1];
    const previousRowNumber = rowNumbers[rowNumbers.length - 2];
    const lastRoundSize = rowSizes.get(lastRowNumber) ?? 0;
    const previousRoundSize = rowSizes.get(previousRowNumber) ?? lastRoundSize;
    const hasShapedCrown = this.graph.round && lastRoundSize <= 4 && previousRoundSize > lastRoundSize;

    this.graph.initGraph({
      step_size_x: this.knit_dimensions.step_size_x,
      step_size_y: this.knit_dimensions.step_size_y,
      offset_bidirectional: this.knit_dimensions.offset_bidirectional,
      offset_purl: this.knit_dimensions.offset_purl,
      offset_knit: this.knit_dimensions.offset_knit,
      yarn_thickness: this.knit_dimensions.yarn_thickness,
      loop_width: this.knit_dimensions.loop_width,
      up_vector: { x: 1, y: 0, z: 0 },
      right_vector: { x: 0, y: 0, z: this.graph.round ? -1 : 1 },
      flatten_round_top: this.graph.round && !hasShapedCrown,
    });
  }
  private initPool() {
    for (const side in KnitSide) {
      this.pool.sphere_material[KnitSide[side]] = new THREE.MeshBasicMaterial({
        color: side == KnitSide.RIGHT ? 0x00ff00 : 0xff0000,
        transparent: true,
        opacity: 0.7,
      });
    }
  }

  private createYarnMaterial(color: number | string): THREE.Material {
    return new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
  }

  private constructTemplateKnit(loop_width: number): Array<THREE.Vector3> {
    let knit_path_arr = []
    // connection to prev node
    // knit_path_arr.push(new THREE.Vector3(0.5*0.5, 0, 0));
    knit_path_arr.push(new THREE.Vector3(0.6*loop_width, 0, 0));

    // loop
    knit_path_arr.push(new THREE.Vector3(loop_width, -0.9, 0.1));
    knit_path_arr.push(new THREE.Vector3(0.7*loop_width, -1.1, -0.1));
    knit_path_arr.push(new THREE.Vector3(-0.7*loop_width, -1.1, -0.1));
    knit_path_arr.push(new THREE.Vector3(-loop_width, -0.9, 0.1));
    // connection to next node
    knit_path_arr.push(new THREE.Vector3(-0.6*loop_width, 0, 0));
    // knit_path_arr.push(new THREE.Vector3(-0.5*0.5, 0, 0));

    return knit_path_arr;
  }

  private initInstancedMeshes() {

    // init instanced node sphere mesh
    const sphereGeometry = new THREE.SphereGeometry(0.1);
    // let sphereMaterial = this.pool.sphere_material[KnitSide.RIGHT];
    let sphereMaterial = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.7,
      });
    this.inst_nodemesh = new THREE.InstancedMesh(sphereGeometry, sphereMaterial, Object.keys(this.graph.nodes).length)

    // init tube connection between stitches
    let tube_path_arr = []
    tube_path_arr.push(new THREE.Vector3(0, 0, 0));
    tube_path_arr.push(new THREE.Vector3(0.5, 0.05, 0));
    tube_path_arr.push(new THREE.Vector3(1, 0, 0));

    let curve_tube = new THREE.CatmullRomCurve3(tube_path_arr);

    const tube_geometry = new THREE.TubeGeometry(
        curve_tube,
        tube_path_arr.length * 8,
        1 * this.knit_dimensions.yarn_thickness,
        6,
        false,
      );
      let tube_material = this.createYarnMaterial(0xffffff);
    this.inst_tubemesh = new THREE.InstancedMesh(tube_geometry, tube_material, Object.keys(this.graph.nodes).length)


    // init instanced basic knit/purl mesh
    let knit_path_arr = this.constructTemplateKnit(this.graph.cfg.loop_width)

    let curve_stitch = new THREE.CatmullRomCurve3(knit_path_arr);

    const stitch_geometry = new THREE.TubeGeometry(
        curve_stitch,
        knit_path_arr.length * 8,
        1 * this.knit_dimensions.yarn_thickness,
        6,
        false,
      );
      let stitch_material = this.createYarnMaterial(0xffffff);
      this.inst_knitmesh = new THREE.InstancedMesh(stitch_geometry, stitch_material, Object.keys(this.graph.nodes).length);

    this.contentRoot.add(this.inst_nodemesh);
    this.contentRoot.add(this.inst_tubemesh);
    this.contentRoot.add(this.inst_knitmesh);

  }

  private stabilizeTerminalRoundTransform(node: KnitNode3D, transformArray: THREE.Vector3[]) {
    if (!this.graph.round || node.type === KnitNodeType.BIND_OFF || transformArray.length < 5) return;

    const hasColumnAbove = this.graph.edges.some(
      (edge) => edge.direction === KnitEdgeDirection.COLUMN && edge.from === node.id,
    );
    if (hasColumnAbove) return;

    const row = Object.values(this.graph.nodes)
      .filter((candidate) => candidate.row_number === node.row_number)
      .sort((a, b) => a.col_number - b.col_number);
    if (row.length < 2) return;

    const index = row.findIndex((candidate) => candidate.id === node.id);
    if (index < 0) return;
    const previous = row[(index + row.length - 1) % row.length];
    const next = row[(index + 1) % row.length];

    const rowDirection = node.start_of_row
      ? next.position.clone().sub(node.position)
      : next.position.clone().sub(previous.position);
    const yarnDirection = next.position.clone().sub(node.position);
    if (rowDirection.lengthSq() > 1e-10) transformArray[2] = rowDirection;
    if (yarnDirection.lengthSq() > 1e-10) transformArray[4] = yarnDirection;

    const below = this.graph.edges
      .filter((edge) => edge.direction === KnitEdgeDirection.COLUMN && edge.to === node.id)
      .map((edge) => this.graph.nodes[edge.from])
      .filter(Boolean);
    if (below.length === 0) return;

    const belowCentre = below.reduce(
      (sum, candidate) => sum.add(candidate.position),
      new THREE.Vector3(),
    ).divideScalar(below.length);
    const columnDirection = node.position.clone().sub(belowCentre);
    if (columnDirection.lengthSq() <= 1e-10) return;
    columnDirection.normalize();
    transformArray[3] = columnDirection;
    transformArray[1] = transformArray[0].clone().add(columnDirection);
  }

  updateInstancedMeshes(node : KnitNode3D) {

    let knit_matrix = new THREE.Matrix4();
    let tube_matrix = new THREE.Matrix4();
    
    let transform_array = this.graph.knitPath(node.id).map((point) => point.clone());

    this.stabilizeTerminalRoundTransform(node, transform_array);

    // Some stitches (e.g., cast-on/degenerated paths) can yield incomplete paths.
    // Skip instanced transform updates for those nodes instead.
    if (!transform_array || transform_array.length < 5) {
      return null;
    }

    for (const vec of transform_array) {
      if (!vec) {
        return null;
      }
    }

    knit_matrix.multiply(new THREE.Matrix4().makeTranslation(transform_array[0]));

    let rot_quat = new THREE.Quaternion();
    let tmp = new THREE.Vector3();

    if (node.mode === KnitMode.ROUND) {
      // rotate facing centre
      tmp.copy(transform_array[2]).normalize();

      if(node.type == KnitNodeType.PURL) {
        rot_quat.setFromUnitVectors(new THREE.Vector3(-1, 0, 0), tmp);
      }
      else {
        // apply quaternion rotation to matrix
        rot_quat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), tmp);
      }
      rot_quat.z = 0;
      knit_matrix.multiply(new THREE.Matrix4().makeRotationFromQuaternion(rot_quat));

      // shearing
      tmp.copy(transform_array[3]);
      rot_quat.invert();
      tmp.applyQuaternion(rot_quat);
      let yx_shear = -tmp.x;
      let yz_shear = -tmp.z;

      knit_matrix.multiply(new THREE.Matrix4().makeShear(0, 0, yx_shear, yz_shear, 0, 0));
    } else { // if FLAT KnitModeC
      // rotate if PURL
      if(node.type == KnitNodeType.PURL) {
        // apply simple rotation to matrix
        knit_matrix.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
      }

      // shearing
      let yx_shear = -transform_array[3].x;
      let yz_shear = -transform_array[3].z;
      if  (node.type == KnitNodeType.PURL) { // invert shearing because previously rotated
        yx_shear = -yx_shear;
        yz_shear = -yz_shear;
      }
      knit_matrix.multiply(new THREE.Matrix4().makeShear(0, 0, yx_shear, yz_shear, 0, 0));
    }

    if (node.mergeFanIn > 1) {
      const widen = 1 + 0.75 * (node.mergeFanIn - 1);
      knit_matrix.multiply(new THREE.Matrix4().makeScale(widen, 1, 1));
    }

    this.inst_knitmesh.setMatrixAt(node.id, knit_matrix);
    this.inst_knitmesh.instanceMatrix.needsUpdate = true;

    // yarn color change
      this.inst_knitmesh.setColorAt(node.id, new THREE.Color(node.yarnSpec.color));
      this.inst_knitmesh.instanceColor.needsUpdate = true;


    // tube connection
    tmp.copy(transform_array[4]).normalize();
    let tmp2 = new THREE.Vector3().copy(tmp).multiplyScalar(0.6*this.graph.cfg.loop_width);

    if (node.mode === KnitMode.ROUND) {
      let tmp3 = new THREE.Vector3().copy(node.normal).multiplyScalar(0.02);
      tube_matrix.multiply(new THREE.Matrix4().makeTranslation(transform_array[0].add(tmp2).add(tmp3)));
      tube_matrix.multiply(new THREE.Matrix4().makeScale(transform_array[4].length() - tmp2.length()*2, 1, 1));
      rot_quat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), tmp);
      // rot_quat.w = rot_quat.w*0.75;
    } else { // if FLAT KnitModeC
      if (this.graph.getNode(node.id + 1).start_of_row) {
        if (node.position.x >= 0) {
          tube_matrix.multiply(new THREE.Matrix4().makeTranslation(transform_array[0].add(new THREE.Vector3(0.6*this.graph.cfg.loop_width, 0, 0))));
        } else {
          tube_matrix.multiply(new THREE.Matrix4().makeTranslation(transform_array[0].sub(new THREE.Vector3(0.6*this.graph.cfg.loop_width, 0, 0))));
        }
        tube_matrix.multiply(new THREE.Matrix4().makeScale(transform_array[3].length() - tmp2.length()*2, 1, 1));
        tmp.copy(transform_array[3]).normalize();
        rot_quat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), tmp);

      } else if (node.start_of_row) {
        tube_matrix.multiply(new THREE.Matrix4().makeTranslation(transform_array[0].add(tmp2)));
        tube_matrix.multiply(new THREE.Matrix4().makeScale(transform_array[4].length() - tmp2.length()*2, 1, 1));
        rot_quat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), tmp);
      } else {
        tube_matrix.multiply(new THREE.Matrix4().makeTranslation(transform_array[0].add(tmp2)));
        tube_matrix.multiply(new THREE.Matrix4().makeScale(transform_array[4].length() - tmp2.length()*2, 1, 1));
        rot_quat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), tmp);
        rot_quat.w = rot_quat.w*0.5;
      }
    }
    tube_matrix.multiply(new THREE.Matrix4().makeRotationFromQuaternion(rot_quat));
    this.inst_tubemesh.setMatrixAt(node.id, tube_matrix);
    this.inst_tubemesh.instanceMatrix.needsUpdate = true;

    this.inst_tubemesh.setColorAt(node.id, new THREE.Color(node.yarnSpec.color));
    this.inst_tubemesh.instanceColor.needsUpdate = true;

    // check for increase
    if (transform_array.length > 6) {
      if (this.graph.round && !this.graph.hasIncreaseAfter(node)) {
        return null;
      }
      return transform_array.slice(5, -1);
    }
    return null;
  }

  graphBounds() {
    const box = new THREE.Box3();
    this.contentRoot.updateMatrixWorld(true);
    const worldPoint = new THREE.Vector3();
    for (const key in this.graph.nodes) {
      worldPoint.copy(this.graph.nodes[key].position).applyMatrix4(this.contentRoot.matrixWorld);
      box.expandByPoint(worldPoint);
    }
    return box;
  }

  private updateFloor(box: THREE.Box3) {
    const centre = box.getCenter(new THREE.Vector3());
    const floorY = box.min.y - Math.max(this.graph.cfg.yarn_thickness * 2, 0.03);
    this.sharedStage.setFloorPosition(centre.x, floorY, centre.z);
  }

  centreOrbit() {
    const box = this.yarnBounds();
    if (box.isEmpty() || !this.controls) return;
    this.updateFloor(box);
    this.sharedStage.frame(box, frontViewFrameOptions());
  }

  frameGraph() {
    const box = this.yarnBounds();
    if (box.isEmpty()) return;
    this.updateFloor(box);
    this.sharedStage.frame(box, frontViewFrameOptions());
  }

  private yarnBounds() {
    const box = this.graphBounds();

    const includeObject = (object: THREE.Object3D | null | undefined) => {
      if (!object) return;
      object.updateMatrixWorld(true);
      if (object instanceof THREE.InstancedMesh) {
        object.computeBoundingBox();
        if (object.boundingBox) {
          box.union(object.boundingBox.clone().applyMatrix4(object.matrixWorld));
        }
      } else {
        box.expandByObject(object, true);
      }
    };

    includeObject(this.inst_knitmesh);
    includeObject(this.inst_tubemesh);
    for (const key in this.graph.nodes) includeObject(this.graph.nodes[key].mesh);
    return box;
  }

  private applyDisplayRotation() {
    // Keep row 0 (cast-on) at the top to match the top-to-bottom row order of all editors:
    // flat layout already grows downward (-Y), while round layout grows upward (+Y) and flips via rotation.x = PI.
    this.contentRoot.rotation.x = this.graph.round ? Math.PI : 0;
    this.contentRoot.updateMatrixWorld(true);
  }

  computeKnits(): Promise<void> {
    this.computePromise ??= this.buildKnits();
    return this.computePromise;
  }

  private async buildKnits() {
    this.initGraph();
    this.initPool();
    await this.graph.computeHeuristics();
    this.initInstancedMeshes();
    this.applyDisplayRotation();
    console.log("Computed graph", this.graph);
    let id = 0;
    let sphere_matrix = new THREE.Matrix4();
    let leftover_path = null;
    for (const node_id in this.graph.nodes) {
      const node = this.graph.nodes[node_id];

      // modify sphere instance matrix
      this.inst_nodemesh.setColorAt(node.id, this.pool.sphere_material[node.side].color);

      sphere_matrix.setPosition(node.position.x, node.position.y, node.position.z);
      if (node.start_of_row && !this.graph.round)
      {
        sphere_matrix.scale(new THREE.Vector3(3, 3, 3));
      }

      this.inst_nodemesh.setMatrixAt(node.id, sphere_matrix);

      if (node.start_of_row && !this.graph.round)
      {
        sphere_matrix.scale(new THREE.Vector3(1/3, 1/3, 1/3));
      }

      for (let edges of this.graph.outgoing(node)) {
        let to = this.graph.nodes[edges.to];
        let dir = to.position.clone().sub(node.position);
        let outgoing_helper = new THREE.ArrowHelper(
          dir.clone().divideScalar(dir.length()),
          node.position,
          dir.length(),
          0xffff00 + id,
        );
        outgoing_helper.visible = this.show_edges;
        this.contentRoot.add(outgoing_helper);
        node.outgoing_helpers.push(outgoing_helper);
      }
      this.inst_nodemesh.visible = this.show_nodes;


      node.normal_helper = new THREE.ArrowHelper(node.normal, node.position, 1, 0xff0000);
      node.normal_helper.visible = this.show_normals;
      this.contentRoot.add(node.normal_helper);
      node.force_helper = new THREE.ArrowHelper(node.force, node.position, 1, 0x00ff00);
      node.force_helper.visible = this.show_forces;
      this.contentRoot.add(node.force_helper);

      leftover_path = null;
      if(node.instanced) {
        leftover_path = this.updateInstancedMeshes(node);
      }
      // console.log(leftover_path);
      if(!node.instanced || leftover_path != null) { // if not instanced or increase, make new mesh


        let knit_path_arr = null
        if(leftover_path == null) {

          // make instanced mesh at this node invisible, IF NOT increase
          this.inst_knitmesh.setMatrixAt(node.id, new THREE.Matrix4().scale(new THREE.Vector3(0, 0, 0)));
          this.inst_knitmesh.instanceMatrix.needsUpdate = true;
          this.inst_tubemesh.setMatrixAt(node.id, new THREE.Matrix4().scale(new THREE.Vector3(0, 0, 0)));
          this.inst_tubemesh.instanceMatrix.needsUpdate = true;

          // impose order on points by projecting them onto the plane and sorting them, first one is the 'reference' for the coordinate system
          knit_path_arr = this.graph.knitPathPoints(node);
        } else {
          knit_path_arr = leftover_path;
        }

        let curve = new THREE.CatmullRomCurve3(knit_path_arr);

        // yarn geometry
        let geometry = new THREE.TubeGeometry(
          curve,
          knit_path_arr.length * 8,
          node.yarnSpec.weight * this.graph.cfg.yarn_thickness,
          6,
          false,
        );

        let material =
          this.pool.yarn_material[node.yarnSpec.color] ||
          this.createYarnMaterial(node.yarnSpec.color);


        let mesh = new THREE.Mesh(geometry, material);

        node.curve = curve;
        node.yarn_geometry = geometry;
        node.material = material;
        node.mesh = mesh;
        this.contentRoot.add(mesh);

      this.pool.yarn_material[node.yarnSpec.color] = material;
      id++;
    }
  }

    // this.inst_nodemesh.instanceColor.needsUpdate = true;
    this.inst_nodemesh.instanceMatrix.needsUpdate = true;

    // let color = new THREE.Color();
    // this.inst_nodemesh.getColorAt(25, color);
    // console.log("Color at id ", 25, " ", color);
    if (this.graph.round) {
      this.frameGraph();
    } else {
      this.centreOrbit();
    }
    this.render();
  }

  init() {
    const host = document.querySelector(this.query_renderer) as HTMLElement | null;
    if (!host) {
      throw new Error(`Preview host not found: ${this.query_renderer}`);
    }
    d3.select(host).selectAll(".threed_graph").remove();

    this.three_div = host;
    this.width = host.clientWidth;
    this.height = host.clientHeight;
    this.renderer = this.sharedStage.renderer;
    this.camera = this.sharedStage.camera;
    this.scene = this.sharedStage.scene;
    this.controls = this.sharedStage.controls;
    this.contentRoot = new THREE.Group();
    this.contentRoot.name = "knit-graph-content";
    this.scene.add(this.contentRoot);

    this.three_div.addEventListener("mousemove", this.pointerMoveHandler);
    this.three_div.addEventListener("click", this.clickHandler);
    this.three_div.addEventListener("mousedown", this.mouseDownHandler);
    this.three_div.addEventListener("mouseup", this.mouseUpHandler);

    // Studio header owns the visual toggles; lil-gui is opt-in for standalone debugging only.
    if (this.useGui) {
      this.gui = new GUI();
      this.gui.add(this, "show_normals", this.show_normals).onChange(() => this.render());
      this.gui.add(this, "show_edges", this.show_edges).onChange(() => this.render());
      this.gui.add(this, "show_nodes", this.show_nodes).onChange(() => this.render());
      this.gui.add(this, "show_forces", this.show_forces).onChange(() => this.render());
      this.gui.add(this, "show_labels").onChange(() => this.render());
    }

    this.initPool();
    if (!this.deferCompute) {
      void this.computeKnits().catch((error) => {
        console.error("Could not compute knit preview", error);
      });
    }
    this.renderer.render(this.scene, this.camera);
  }
  render() {
    if (!this.renderer || !this.scene || !this.camera || !this.three_div) {
      return;
    }

    if (this.inst_nodemesh) this.inst_nodemesh.visible = this.show_nodes || this.hasMarkedNodes();
    for (const node_id in this.graph.nodes) {
      const node = this.graph.nodes[node_id];
      node.preRender(this);
    }
    for (const listener of this.eventListeners.render) {
      listener(this.highlighted_node);
    }
    let row_nodes: KnitNode3D[] = [];
    let positions: Record<number, THREE.Vector2Like> = {};
    if (this.highlighted_node && this.show_labels) {
      row_nodes = this.graph.row(this.highlighted_node).round;
      const canvasBounds = this.renderer.domElement.getBoundingClientRect();
      const hostBounds = this.three_div.getBoundingClientRect();
      for (let i = 0; i < row_nodes.length; i++) {
        let node = row_nodes[i];
        //node.highlightPreRender(this, node.id == this.highlighted_node.id ? 0xff00ff : 0x00ffff);
        const worldPosition = this.contentRoot.localToWorld(node.position.clone());
        const vector = worldPosition.project(this.camera);
        const x = canvasBounds.left - hostBounds.left + (vector.x * 0.5 + 0.5) * canvasBounds.width;
        const y = canvasBounds.top - hostBounds.top + (vector.y * -0.5 + 0.5) * canvasBounds.height;
        positions[node.id] = {
          x: x,
          y: y,
        };
      }

    }

    d3.select(this.three_div)
      .selectAll(".overlay-text")
      .data(row_nodes)
      .join("div")
      .attr("class", "overlay-text")
      .style("position", "absolute")
      .style("color", "darkred")
      .style("pointer-events", "none")
      .style("font-size", "15px")
      .style("z-index", "1000")
      .style("left", (d) => {
        let pos = positions[d.id];
        if (pos) {
          return `${pos.x}px`;
        }
        return "0px";
      })
      .style("top", (d) => {
        let pos = positions[d.id];
        if (pos) {
          return `${pos.y}px`;
        }
        return "0px";
      })
      .html((d) => {
        return `R${d.row_number}<br>C${d.col_number}`;
      })
      .each((d, i, g) => {
        d.row_number_text = g[i] as HTMLElement;
      });

    this.changed_highlighted_node = false;
    this.renderer.render(this.scene, this.camera);
  }

  setShowNodeLabels(enabled: boolean) {
    this.show_labels = enabled;
    this.render();
  }

  highlightNode(node: KnitNode3D | null) {
    if (!this.inst_nodemesh) {
      return;
    }
    if (node?.id != this.highlighted_node?.id) {
      this.changed_highlighted_node = true;
    }
    if (this.highlighted_node) {
      const previous = this.highlighted_node;
      this.highlighted_node = null;
      this.inst_nodemesh.setColorAt(previous.id, this.colorOf(previous));
      this.inst_nodemesh.instanceColor.needsUpdate = true;
    }
    if (node) {
      this.highlighted_node = node;
      this.inst_nodemesh.setColorAt(node.id, this.colorOf(node));
      this.inst_nodemesh.instanceColor.needsUpdate = true;
    }
    this.inst_nodemesh.visible = this.show_nodes || this.hasMarkedNodes();
    this.render();
  }

  private hasMarkedNodes() {
    return this.highlighted_ids.length > 0 || this.hovered_ids.length > 0 || this.highlighted_node !== null;
  }

  private colorOf(node: KnitNode3D) {
    if (this.highlighted_ids.includes(node.id)) return HIGHLIGHT_COLOR;
    if (this.highlighted_node?.id === node.id || this.hovered_ids.includes(node.id)) return HOVER_COLOR;
    return this.pool.sphere_material[node.side].color;
  }

  private recolorNodes(ids: number[]) {
    for (const id of ids) {
      const node = this.graph.nodes[id];
      if (node) this.inst_nodemesh.setColorAt(id, this.colorOf(node));
    }
  }

  highlightNodes(ids: number[]) {
    if (!this.inst_nodemesh) {
      return;
    }
    const previous = this.highlighted_ids;
    this.highlighted_ids = ids;
    this.recolorNodes(previous);
    this.recolorNodes(ids);
    this.inst_nodemesh.instanceColor.needsUpdate = true;
    this.inst_nodemesh.visible = this.show_nodes || this.hasMarkedNodes();
    this.render();
  }

  hoverNodes(ids: number[]) {
    if (!this.inst_nodemesh) {
      return;
    }
    const previous = this.hovered_ids;
    this.hovered_ids = ids;
    this.recolorNodes(previous);
    this.recolorNodes(ids);
    this.inst_nodemesh.instanceColor.needsUpdate = true;
    this.inst_nodemesh.visible = this.show_nodes || this.hasMarkedNodes();
    this.render();
  }

  pointer = new THREE.Vector2();
  private pickNode(event: MouseEvent): KnitNode3D | null {
    if (!this.camera || !this.renderer) {
      return null;
    }

    const bounds = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - bounds.x) / bounds.width) * 2 - 1;
    this.pointer.y = -((event.clientY - bounds.y) / bounds.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);
    const intersects = this.raycaster.intersectObjects([this.contentRoot], true);
    if (intersects.length === 0) {
      return null;
    }

    const intersect = intersects.find(
      (entry) => entry.object.name != undefined && entry.instanceId != undefined,
    );
    if (!intersect || intersect.instanceId === undefined) {
      return null;
    }

    return this.graph.nodes[intersect.instanceId] ?? null;
  }

  onPointerMove(event: MouseEvent) {
    const node = this.pickNode(event);

    if (this.hovered_node && (!node || node.id !== this.hovered_node.id)) {
      for (const listener of this.eventListeners.mouseout) {
        listener(this.hovered_node);
      }
    }

    this.hovered_node = node;

    if (!node) {
      return;
    }

    if (this.isDrawingMode && this.isPainting) {
      this.paintNode(node);
      return;
    }

    for (const listener of this.eventListeners.mouseover) {
      listener(node);
    }
    this.render();
  }
  
  paintNode(node: KnitNode3D) {
    if (!node || !node.mesh) {
      return;
    }

    const colorValue = parseInt(this.activeDrawColor.replace("#", ""), 16);
    node.yarnSpec.color = this.activeDrawColor;

    const material =
      this.pool.yarn_material[this.activeDrawColor] ||
      this.createYarnMaterial(colorValue);
    
    node.material = material;
    node.mesh.material = material;
    this.pool.yarn_material[this.activeDrawColor] = material;

    for (const listener of this.eventListeners.paint) {
      listener(node);
    }

    this.render();
  }

  onMouseDown(event: MouseEvent) {
    this.pressPosition = { x: event.clientX, y: event.clientY };
    if (!this.isDrawingMode) {
      return;
    }

    this.isPainting = true;
    this.onPointerMove(event);
  }

  onMouseUp(event: MouseEvent) {
    this.isPainting = false;
  }

  setDrawingMode(enabled: boolean) {
    this.isDrawingMode = enabled;
    this.isPainting = false;

    if (this.controls) {
      this.controls.enabled = !enabled;
    }
  }

  setDrawingColor(hexColor: string) {
    this.activeDrawColor = hexColor;
  }
  
  private wasDragged(event: MouseEvent) {
    const press = this.pressPosition;
    return press !== null && Math.hypot(event.clientX - press.x, event.clientY - press.y) > CLICK_DRAG_TOLERANCE_PX;
  }

  updateClickedNode(event: MouseEvent) {
    if (this.wasDragged(event) || this.clickGuard?.()) {
      return;
    }
    const clickedNode = this.pickNode(event);
    this.highlightNode(clickedNode);

    for (const listener of this.eventListeners.click) {
      listener(clickedNode);
    }
    this.render();
  }
  eventListeners: Record<PatternViz3DEvents, ((node: KnitNode3D | null) => void)[]> = Object.keys(PatternViz3DEvents)
    .map((event) => {
      return {
        [event]: [],
      };
    })
    .reduce((acc, curr) => {
      return { ...acc, ...curr };
    }, {}) as Record<PatternViz3DEvents, ((node: KnitNode3D | null) => void)[]>;
  on(event: PatternViz3DEvents, callback: (node: KnitNode3D | null) => void) {
    switch (event) {
      case PatternViz3DEvents.click:
        this.eventListeners.click.push(callback);
        break;
      case PatternViz3DEvents.mouseover:
        this.eventListeners.mouseover.push(callback);
        break;
      case PatternViz3DEvents.mouseout:
        this.eventListeners.mouseout.push(callback);
        break;
      case PatternViz3DEvents.render:
        this.eventListeners.render.push(callback);
        break;
      case PatternViz3DEvents.paint:
        this.eventListeners.paint.push(callback);
        break;
      default:
        throw new Error(`Event ${event} not supported`);
    }
  }
  /** Renders the knit piece alone (no floor, fog, bust, gizmos or debug helpers) and returns a PNG data URL. */
  captureScreenshot(): string | null {
    if (!this.renderer || !this.scene || !this.camera) return null;
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;

    const prevBackground = scene.background;
    const prevFog = scene.fog;
    const prevPixelRatio = renderer.getPixelRatio();
    const prevPosition = camera.position.clone();
    const prevQuaternion = camera.quaternion.clone();
    const prevAspect = camera.aspect;
    const prevFov = camera.fov;

    const hidden: { object: THREE.Object3D; visible: boolean }[] = [];
    const hide = (object: THREE.Object3D | null | undefined) => {
      if (!object) return;
      hidden.push({ object, visible: object.visible });
      object.visible = false;
    };
    // Hide every top-level scene object that is neither a light nor an ancestor of the knit content
    // (floor grid, human bust, transform gizmos, ...).
    for (const child of scene.children) {
      let containsKnit = false;
      this.contentRoot.traverseAncestors((ancestor) => {
        if (ancestor === child) containsKnit = true;
      });
      if (child === this.contentRoot || containsKnit || child instanceof THREE.Light) continue;
      hide(child);
    }
    for (const node of Object.values(this.graph.nodes)) {
      hide(node.force_helper);
      hide(node.normal_helper);
      for (const helper of node.outgoing_helpers) hide(helper);
    }
    hide(this.inst_nodemesh);
    const labels = this.three_div ? d3.select(this.three_div).selectAll<HTMLElement, unknown>(".overlay-text") : null;
    labels?.style("display", "none");

    try {
      const box = this.yarnBounds();
      renderer.setPixelRatio(1);
      renderer.setSize(SCREENSHOT_SIZE.width, SCREENSHOT_SIZE.height, false);
      scene.background = new THREE.Color(SCREENSHOT_BACKGROUND);
      scene.fog = null;
      camera.aspect = SCREENSHOT_SIZE.width / SCREENSHOT_SIZE.height;
      camera.fov = 45;

      if (!box.isEmpty()) {
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const target = this.controls?.target ?? center;
        const direction = prevPosition.clone().sub(target);
        if (direction.lengthSq() < 1e-4) direction.set(0, 0, -1);
        direction.normalize();

        const vFov = THREE.MathUtils.degToRad(camera.fov);
        const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
        const radius = Math.max(size.length() * 0.5, 1);
        const fitHeight = (Math.max(size.y, 1) * 0.5) / Math.tan(vFov / 2);
        const fitWidth = (Math.max(size.x, 1) * 0.5) / Math.tan(hFov / 2);
        const distance = Math.max(fitHeight, fitWidth, radius * 1.15) * 1.18 + size.z * 0.5;

        camera.position.copy(center).addScaledVector(direction, distance);
        camera.lookAt(center);
      }

      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL("image/png");
    } finally {
      scene.background = prevBackground;
      scene.fog = prevFog;
      for (const entry of hidden) entry.object.visible = entry.visible;
      labels?.style("display", null);
      camera.position.copy(prevPosition);
      camera.quaternion.copy(prevQuaternion);
      camera.aspect = prevAspect;
      camera.fov = prevFov;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(prevPixelRatio);
      this.sharedStage.resize();
      this.render();
    }
  }

  /** Screen-space (client px) bounding rect of the given stitches, in world space so content transforms are honoured. */
  projectNodesRect(nodeIds: number[]): DOMRect | null {
    if (!this.camera || !this.renderer?.domElement || nodeIds.length === 0) return null;
    const canvasRect = this.renderer.domElement.getBoundingClientRect();
    if (canvasRect.width === 0 || canvasRect.height === 0) return null;
    this.camera.updateMatrixWorld();
    this.contentRoot.updateMatrixWorld(true);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const vec = new THREE.Vector3();
    for (const id of nodeIds) {
      const node = this.graph.nodes[id];
      if (!node) continue;
      vec.copy(node.position);
      this.contentRoot.localToWorld(vec).project(this.camera);
      if (vec.z < -1 || vec.z > 1) continue;
      const x = canvasRect.left + (vec.x * 0.5 + 0.5) * canvasRect.width;
      const y = canvasRect.top + (-vec.y * 0.5 + 0.5) * canvasRect.height;
      if (x < canvasRect.left || x > canvasRect.right || y < canvasRect.top || y > canvasRect.bottom) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX)) return null;
    const pad = 4;
    return new DOMRect(minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2);
  }

  resize() {
    if (!this.three_div || !this.renderer || !this.camera) {
      return;
    }

    const nextWidth = this.three_div.clientWidth;
    const nextHeight = this.three_div.clientHeight;
    if (!nextWidth || !nextHeight) {
      return;
    }

    this.width = nextWidth;
    this.height = nextHeight;
    this.sharedStage.resize();
  }
  dispose() {
    if (this.three_div) {
      d3.select(this.three_div).selectAll(".overlay-text").remove();
      this.three_div.removeEventListener("mousemove", this.pointerMoveHandler);
      this.three_div.removeEventListener("click", this.clickHandler);
      this.three_div.removeEventListener("mousedown", this.mouseDownHandler);
      this.three_div.removeEventListener("mouseup", this.mouseUpHandler);
      this.three_div = null;
    }
    this.hovered_node = null;
    this.clickGuard = null;
    // contentRoot may be re-parented under a transform group, so detach from whatever owns it.
    this.contentRoot.removeFromParent();
    if (this.gui) {
      this.gui.destroy();
      this.gui = null;
    }
    this.graph.dispose();
  }
}
