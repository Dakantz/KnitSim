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
import { Drape, type Swatch } from "./drape";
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
  show_normals = false;
  show_edges = false;
  show_forces = false;
  show_nodes = false;
  drape: Drape | null = null;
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
    options: { deferCompute?: boolean; stage: VizRendererStage; gui?: boolean; swatch?: Swatch },
  ) {
    this.graph = new KnitGraph3D(graph);
    if (options.swatch) {
      const { stitches, diameter, cuff, rows } = options.swatch;
      this.graph.cuffRounds = Math.round(cuff * rows / 10);
      this.knit_dimensions.yarn_thickness = diameter * stitches * this.knit_dimensions.step_size_x / 200;
    }
    this.deferCompute = options.deferCompute ?? false;
    this.sharedStage = options.stage;
    this.useGui = options.gui ?? false;
    this.init();
    if (options.swatch) {
      const { stitches, rows } = options.swatch;
      const width = 10 / (stitches * this.knit_dimensions.step_size_x);
      this.contentRoot.scale.set(width, 10 / rows, width);
    }
  }
  /** Resolves once the knit geometry has been computed (or immediately if computation has not started). */
  get ready(): Promise<void> {
    return this.computePromise ?? Promise.resolve();
  }
  async stepSim(time: number) {
    await this.ready;
    if (!this.drape) throw new Error("Fabric has not been initialized");
    const accumulated_movement = await this.drape.step(time);
    if (this.drape) this.render();
    return accumulated_movement;
  }
  private initGraph() {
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
      flatten_round_top: this.graph.round,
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
    return new THREE.MeshStandardMaterial({ color, roughness: 0.9, side: THREE.DoubleSide });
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
    const sphereGeometry = new THREE.SphereGeometry(0.1, 8, 6);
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
        4,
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
        knit_path_arr.length * 3,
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

  updateInstancedMeshes(node : KnitNode3D) {

    let knit_matrix = new THREE.Matrix4();
    let tube_matrix = new THREE.Matrix4();
    
    let transform_array = this.graph.knitPath(node.id).map((point) => point.clone());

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

    const [origin, , tangent, rise, link] = transform_array;
    tangent.normalize();
    const recessed = this.graph.isRecessed(node);
    const depth = node.normal.clone().multiplyScalar(recessed ? -1 : 1);
    if (node.yarn_over) tangent.multiplyScalar(1.4);
    // Template heads point along -Y. Preserve the signed lean and crossing depth.
    knit_matrix.makeBasis(tangent, rise.negate(), depth).setPosition(origin);

    this.inst_knitmesh.setMatrixAt(node.id, knit_matrix);
    this.inst_knitmesh.instanceMatrix.needsUpdate = true;

    // yarn color change
      const yarn = new THREE.Color(node.yarnSpec.color);
      // Approximate the shadow between raised ribs without a shadow-map pass.
      if (this.graph.closure === "gather" && recessed) yarn.multiplyScalar(0.65);
      this.inst_knitmesh.setColorAt(node.id, yarn);
      this.inst_knitmesh.instanceColor.needsUpdate = true;


    // tube connection
    const length = link.length();
    const inset = Math.min(length / 2, 0.6 * this.graph.cfg.loop_width);
    if (length <= 2 * inset) {
      tube_matrix.makeScale(0, 0, 0);
    } else {
      link.normalize();
      tube_matrix.compose(origin.addScaledVector(link, inset),
        new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), link),
        new THREE.Vector3(length - 2 * inset, 1, 1));
    }
    this.inst_tubemesh.setMatrixAt(node.id, tube_matrix);
    this.inst_tubemesh.instanceMatrix.needsUpdate = true;

    this.inst_tubemesh.setColorAt(node.id, yarn);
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

  computeKnits(): Promise<void> {
    this.computePromise ??= this.buildKnits();
    return this.computePromise;
  }

  private async buildKnits() {
    this.initGraph();
    this.initPool();
    await this.graph.computeHeuristics();
    this.initInstancedMeshes();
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

      this.inst_nodemesh.visible = this.show_nodes;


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
        mesh.userData.nodeId = node.id;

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
      if (this.show_normals && !node.normal_helper) {
        node.normal_helper = new THREE.ArrowHelper(node.normal, node.position, 1, 0xff0000);
        this.contentRoot.add(node.normal_helper);
      }
      if (this.show_forces && !node.force_helper) {
        node.force_helper = new THREE.ArrowHelper(node.force, node.position, 1, 0x00ff00);
        this.contentRoot.add(node.force_helper);
      }
      if (this.show_edges && !node.outgoing_helpers.length) {
        for (const edge of this.graph.outgoing(node)) {
          const dir = this.graph.nodes[edge.to].position.clone().sub(node.position);
          const helper = new THREE.ArrowHelper(dir.clone().normalize(), node.position, dir.length(), 0xffff00);
          this.contentRoot.add(helper);
          node.outgoing_helpers.push(helper);
        }
      }
      node.preRender(this);
    }
    for (const listener of this.eventListeners.render) {
      listener(this.highlighted_node);
    }
    this.renderer.render(this.scene, this.camera);
    this.updateLabels();
  }

  updateLabels() {
    const selected = this.highlighted_node;
    const labels: { node: KnitNode3D; x: number; y: number; width: number }[] = [];
    const height = 34;
    if (selected && this.show_labels) {
      const row = this.graph.row(selected).round;
      const canvas = this.renderer.domElement.getBoundingClientRect();
      const host = this.three_div.getBoundingClientRect();

      for (const node of [selected, ...row]) {
        const p = node.position.clone().applyMatrix4(this.contentRoot.matrixWorld).project(this.camera);
        if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || Math.abs(p.z) > 1) continue;
        const width = 8 + 9 * (1 + Math.max(String(node.row_number).length, String(node.col_number).length));
        const x = THREE.MathUtils.clamp((p.x + 1) * canvas.width / 2 - width / 2, 0, canvas.width - width);
        const y = THREE.MathUtils.clamp((1 - p.y) * canvas.height / 2 - height - 3, 0, canvas.height - height);
        if (labels.some(l => x < l.x + l.width + 4 && l.x < x + width + 4 && Math.abs(y - l.y) < height + 4)) continue;
        labels.push({ node, x, y, width });
      }
      for (const label of labels) {
        label.x += canvas.left - host.left;
        label.y += canvas.top - host.top;
      }
    }

    d3.select(this.three_div)
      .selectAll(".overlay-text")
      .data(labels)
      .join("div")
      .attr("class", "overlay-text")
      .style("position", "absolute")
      .style("color", "darkred")
      .style("pointer-events", "none")
      .style("font-size", "15px")
      .style("line-height", "17px")
      .style("text-align", "center")
      .style("z-index", "2")
      .style("width", d => `${d.width}px`)
      .style("left", d => `${d.x}px`)
      .style("top", d => `${d.y}px`)
      .html(d => `R${d.node.row_number}<br>C${d.node.col_number}`);
  }

  setShowNodeLabels(enabled: boolean) {
    this.show_labels = enabled;
    this.render();
  }

  highlightNode(node: KnitNode3D | null) {
    if (!this.inst_nodemesh) {
      return;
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
  pickNode(event: MouseEvent, grabRadius = 0): KnitNode3D | null {
    if (!this.camera || !this.renderer) {
      return null;
    }

    const bounds = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - bounds.x) / bounds.width) * 2 - 1;
    this.pointer.y = -((event.clientY - bounds.y) / bounds.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);
    if (grabRadius > 0) {
      // Pick through the gaps inside a loop, but prefer the front layer.
      const point = new THREE.Vector3();
      const ray = this.raycaster.ray;
      let closest: KnitNode3D | null = null;
      let distance = Infinity;
      for (const node of this.graph.getNodes()) {
        point.copy(node.position).applyMatrix4(this.contentRoot.matrixWorld);
        const offset = ray.distanceSqToPoint(point);
        if (offset > grabRadius * grabRadius) continue;
        const hit = point.sub(ray.origin).dot(ray.direction) - Math.sqrt(grabRadius * grabRadius - offset);
        if (hit >= 0 && hit < distance) {
          closest = node;
          distance = hit;
        }
      }
      return closest;
    }
    const intersects = this.raycaster.intersectObjects([this.contentRoot], true);
    if (intersects.length === 0) {
      return null;
    }

    for (const entry of intersects) {
      if (!entry.object.visible) continue;
      const node = this.graph.nodes[entry.instanceId ?? entry.object.userData.nodeId];
      if (node) return node;
    }
    return null;
  }

  onPointerMove(event: MouseEvent) {
    if (this.drape?.fabric.grab || this.clickGuard?.()) return;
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
    if (event.button !== 0 || this.wasDragged(event) || this.clickGuard?.()) {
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
    this.drape?.fabric.dispose();
    this.drape = null;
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
    const materials = new Set<THREE.Material>();
    this.contentRoot.traverse(child => {
      if (child instanceof THREE.InstancedMesh) child.dispose();
      if (child instanceof THREE.ArrowHelper) child.dispose();
      if (!(child instanceof THREE.Mesh)) return;
      child.geometry.dispose();
      for (const material of Array.isArray(child.material) ? child.material : [child.material]) materials.add(material);
    });
    materials.forEach(material => material.dispose());
    if (this.gui) {
      this.gui.destroy();
      this.gui = null;
    }
    this.graph.dispose();
  }
}
