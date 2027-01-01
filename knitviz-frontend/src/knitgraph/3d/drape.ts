import { Box3, Matrix4, Mesh, Object3D, Vector3 } from "three";
import { Fabric, defaultMaterial, type ContactProfile } from "../../../webgpu/knitsim/fabric";
import { KnitEdgeDirection } from "..";
import type { PatternViz3D } from "./viz";
import type { KnitNode3D } from "./node";

export type Swatch = {
  stitches: number;
  rows: number;
  diameter: number;
  head: number;
  cuff: number;
  holdBrim: boolean;
  row: number;
  column: number;
  bend: number;
  friction: number;
  yarn: "merino" | "conventional" | "organic";
};

export function swatchMaterial(swatch: Swatch, loopsPerParticle: number) {
  const area = 0.01 / (swatch.rows * swatch.stitches);
  // Areal mass densities in kg/m²: R7 dry-relaxed Milano samples and R8 Merino jersey.
  const density = { merino: 0.504, conventional: 0.31505, organic: 0.27770 }[swatch.yarn];
  // R8 Table 10 gives untreated Merino elongations of 79% coursewise and 52% walewise.
  // Milano tensile stiffness is not reported by R7, so its shared specific-stiffness
  // scaling remains an explicit estimate rather than a measured stretch curve.
  const ratio = density / 0.31505;
  const row = swatch.row * ratio;
  const column = swatch.yarn === "merino"
    ? swatch.column * ratio * (79 / 52) * (defaultMaterial.row / defaultMaterial.column)
    : swatch.column * ratio;
  // R7 Table 3 dry-relaxed bending stiffness (N·m²), normalized to conventional
  // wool. Row follows course direction; column follows wale direction.
  const bendRowRatio = swatch.yarn === "organic" ? 1.01 / 1.44 : 1;
  const bendColumnRatio = swatch.yarn === "organic" ? 3.00 / 3.08 : 1;
  return {
    ...defaultMaterial, mass: density * area * loopsPerParticle,
    row, column, viscosity: 5, damping: defaultMaterial.damping / ratio,
    bendRow: swatch.bend * bendRowRatio,
    bendColumn: swatch.bend * bendColumnRatio,
    friction: swatch.friction,
  };
}

// World distances are centimetres. Sample the fixed upright OBJ in horizontal
// bands. A radial envelope is conservative at the cheeks and beneath the chin.
export function bustProfile(model: Object3D, circumference: number) {
  const bounds = new Box3().setFromObject(model);
  const center = bounds.getCenter(new Vector3());
  const height = bounds.max.y - bounds.min.y;
  const bands = 96;
  const radii = new Float64Array(bands + 1);
  const point = new Vector3();
  model.traverse(child => {
    if (!(child instanceof Mesh)) return;
    const vertices = child.geometry.getAttribute("position");
    for (let i = 0; i < vertices.count; i++) {
      point.fromBufferAttribute(vertices, i).applyMatrix4(child.matrixWorld);
      const j = Math.round((point.y - bounds.min.y) / height * bands);
      radii[j] = Math.max(radii[j], Math.hypot(point.x - center.x, point.z - center.z));
    }
  });
  const headRadius = Math.max(...radii.subarray(bands / 2));
  if (!(headRadius > 0)) throw new Error("Invalid bust dimensions");
  const scale = circumference / (2 * Math.PI * headRadius);
  const spacing = height * scale / bands;
  const peak = radii.lastIndexOf(headRadius);
  for (let i = 0; i <= bands; i++) {
    if (!radii[i] && i > 0) radii[i] = radii[i - 1];
  }
  const neck = radii.indexOf(Math.min(...radii.slice(bands / 4, bands / 2)), bands / 4);
  return {
    scale, center, height: height * scale, brow: peak * spacing, spacing, radii: radii.map(r => r * scale),
    neckHeight: neck * spacing, neckRadius: radii[neck] * scale,
    collider(origin: Vector3, clearance: number) {
      return (p: Vector3) => {
        const y = p.y - origin.y;
        if (y < 0 || y >= height * scale + clearance) return false;
        const x = p.x - origin.x, z = p.z - origin.z;
        const r = Math.hypot(x, z);
        const f = Math.min(bands, y / spacing);
        const i = Math.min(bands - 1, Math.floor(f));
        const radius = scale * (radii[i] + (radii[i + 1] - radii[i]) * (f - i)) + clearance;
        if (r >= radius) return false;
        const vertical = height * scale + clearance - y;
        const slope = (radii[i + 1] - radii[i]) * scale / spacing;
        if (vertical < radius - r) {
          p.y += vertical;
        } else {
          const depth = (radius - r) / (1 + slope * slope);
          const projected = r + depth;
          p.x = origin.x + (r ? x / r : 1) * projected;
          p.z = origin.z + (r ? z / r : 0) * projected;
          p.y -= depth * slope;
        }
        return true;
      };
    },
  };
}

type Edge = ConstructorParameters<typeof Fabric>[1][number];
type Weight = { index: number; weight: number };

// Use a periodic coarse surface for dense hats and fitted socks. Interpolate
// displacements rather than positions so the original round stays smooth.
function sampleGarment(nodes: KnitNode3D[], rest: Vector3[], fold: number, support: boolean, sock: boolean, flat = false) {
  const rows: number[][] = [];
  nodes.forEach((node, i) => (rows[node.row_number] ??= []).push(i));
  if (flat) {
    for (const row of rows) row.sort((a, b) => nodes[a].position.x - nodes[b].position.x);
  }
  const edges: Edge[] = [];
  const positions: Vector3[] = [];
  const weights: Weight[][] = nodes.map(() => []);
  let previous: number[] = [];
  let castOn: number[] = [];
  let brim: number[] = [];
  let crownBase: number[] = [];
  const brace = (from: number[], to: number[]) => from.forEach((a, j) => {
    const b = to[Math.round(j * to.length / from.length) % to.length];
    if (a !== b) edges.push({ a, b, kind: "seam" });
  });
  const cuff = new Map<number, number[]>();
  let last = 0;
  for (let r = 0; r < rows.length; r++) {
    if (r % 4 && r !== rows.length - 1 && r !== fold) continue;
    const row = rows[r];
    const count = flat ? Math.ceil((row.length - 1) / 4) + 1 : r === rows.length - 1
      ? (sock ? 2 * Math.ceil(row.length / 8) : 1)
      : Math.max(3, Math.ceil(row.length / 4));
    const ring = Array.from({ length: count }, (_, j) => {
      const p = rest[row[flat ? Math.round(j * (row.length - 1) / (count - 1)) : Math.floor(j * row.length / count)]];
      return positions.push(p.clone()) - 1;
    });
    if (support) {
      // Long chords keep the supported cuff upright and prevent the crown
      // from buckling through the body. They do not anchor it in world space.
      if (r === 0) castOn = ring;
      if (r === fold) {
        brim = ring;
        brace(castOn, brim);
      } else if (r > fold) {
        if (!crownBase.length && previous.length > count) {
          crownBase = previous;
          brace(brim, crownBase);
        }
        if (crownBase.length) {
          brace(brim, ring);
          if (count === 1) brace(crownBase, ring);
        }
      }
    }
    if (count > 1) ring.forEach((a, j) => {
      if (!flat || j < count - 1) edges.push({ a, b: ring[(j + 1) % count], kind: "row" });
    });
    if (sock && r === rows.length - 1) {
      for (let i = 0; i < count / 2; i++) edges.push({ a: ring[i], b: ring[count - 1 - i], kind: "seam" });
    }
    // Model a turned-up cuff as tacked layers, not general self-collision.
    // Pair each outer sample with the nearest course across the fold.
    if (r < fold) cuff.set(4 * Math.round((2 * fold - r) / 4), ring);
    const outer = cuff.get(r);
    if (outer && outer !== ring && count === outer.length) {
      ring.forEach((a, j) => edges.push({ a, b: outer[j], kind: "seam" }));
    }
    previous.forEach((a, j) => edges.push({
      a, b: ring[Math.round(j * count / previous.length) % count], kind: count === 1 ? "seam" : "column",
    }));
    for (let k = last + (r ? 1 : 0); k <= r; k++) {
      const t = r ? (k - last) / (r - last) : 1;
      rows[k].forEach((id, j) => {
        function blend(indices: number[], fraction: number) {
          if (!fraction) return;
          const f = flat ? j * (indices.length - 1) / (rows[k].length - 1) : j / rows[k].length * indices.length;
          const left = Math.floor(f), u = f - left;
          weights[id].push({ index: indices[left], weight: fraction * (1 - u) });
          if (u) weights[id].push({ index: indices[(left + 1) % indices.length], weight: fraction * u });
        }
        blend(previous, 1 - t);
        blend(ring, t);
      });
    }
    previous = ring;
    last = r;
  }
  return { positions, edges, weights };
}

// Bind each yarn mesh once to its stitch and two neighbouring surface axes.
// Read back particle motion for the WebGL instances without remeshing the tubes.
export class Drape {
  readonly fabric: Fabric;
  private readonly nodes: KnitNode3D[];
  private readonly bindings: { row?: KnitNode3D; column?: KnitNode3D; inverse: Matrix4 }[];
  private readonly weights?: Weight[][];
  private readonly rest: Vector3[];
  private readonly samples: Vector3[];
  private readonly inverse = new Matrix4();
  private readonly x = new Vector3();
  private readonly y = new Vector3();
  private readonly z = new Vector3();
  private readonly matrix = new Matrix4();
  private readonly temp = new Matrix4();

  constructor(private readonly viz: PatternViz3D, swatch: Swatch, private readonly fitted = false,
    neck?: { center: Vector3; radius: number }) {
    const { graph, contentRoot } = viz;
    contentRoot.updateWorldMatrix(true, false);
    this.inverse.copy(contentRoot.matrixWorld).invert();
    const nodes = this.nodes = graph.getNodes();
    const indices = new Map(nodes.map((n, i) => [n.id, i]));
    const positions = this.rest = nodes.map(n => n.position.clone().applyMatrix4(contentRoot.matrixWorld));
    if (neck) {
      // A half turn at the nape, then two free ends over the shoulders.
      const center = new Box3().setFromPoints(positions).getCenter(new Vector3());
      const radius = neck.radius + swatch.diameter / 5;
      for (const p of positions) {
        const width = p.x - center.x, along = p.y - center.y;
        const arc = Math.min(Math.abs(along) / radius, Math.PI / 2);
        const tail = Math.abs(along) - arc * radius;
        const twist = Math.min(1, tail / radius) * Math.PI / 2;
        p.set(Math.sign(along) * (radius * Math.sin(arc) + width * Math.sin(twist)),
          width * Math.cos(twist) - Math.max(0, tail - radius) * 0.65,
          radius * Math.cos(arc) - Math.min(radius, tail) - Math.max(0, tail - radius) * 0.76).add(neck.center);
      }
    }
    const edges: Edge[] = [];
    for (const e of graph.edges) {
      if (e.direction !== KnitEdgeDirection.ROW && e.direction !== KnitEdgeDirection.COLUMN) continue;
      edges.push({ a: indices.get(e.from)!, b: indices.get(e.to)!, kind: e.direction === KnitEdgeDirection.ROW ? "row" : "column" });
    }
    if (graph.closure) {
      const end = graph.row(nodes[nodes.length - 1]).round;
      for (let i = 0; i < Math.floor(end.length / 2); i++) {
        const j = graph.closure === "graft" ? end.length - 1 - i : i + Math.floor(end.length / 2);
        edges.push({ a: indices.get(end[i].id)!, b: indices.get(end[j].id)!, kind: "seam" });
      }
    }
    const sock = Boolean(graph.sockScale);
    const mesh = neck || (graph.round && (graph.closure === "gather" || sock) && nodes.length > 1000)
      ? sampleGarment(nodes, positions, sock || neck ? 0 : graph.cuffRounds, !neck && !sock && fitted && swatch.holdBrim, sock, !!neck)
      : { positions, edges, weights: undefined };
    this.weights = mesh.weights;
    this.samples = mesh.positions.map(p => p.clone());
    this.fabric = new Fabric(mesh.positions, mesh.edges, swatchMaterial(swatch, nodes.length / mesh.positions.length),
      graph.graph_sim.physicsDevice);
    if (neck) this.fabric.layerSpacing = Math.max(swatch.diameter / 5, 40 / Math.max(swatch.stitches, swatch.rows));
    if (!fitted) this.fabric.startStretch();
    this.bindings = nodes.map(n => {
      const neighbor = (direction: KnitEdgeDirection) => {
        const edge = graph.outgoing(n, direction)[0] ?? graph.incoming(n, direction)[0];
        return edge && graph.nodes[edge.from === n.id ? edge.to : edge.from];
      };
      const row = neighbor(KnitEdgeDirection.ROW), column = neighbor(KnitEdgeDirection.COLUMN);
      const inverse = this.frame(n.position, row?.position, column?.position).clone().invert();
      return { row, column, inverse };
    });
    this.apply(true);
  }

  particle(index: number) {
    return this.weights ? this.weights[index].reduce((a,b) => a.weight > b.weight ? a : b).index : index;
  }

  fit(collider: (p: Vector3) => boolean, holdBrim: boolean, profile: ContactProfile) {
    const { fabric, viz } = this;
    fabric.setContact(profile);
    this.projectYarn = collider;
    for (const point of fabric.positions) collider(point);
    if (viz.graph.sockScale) {
      this.nodes.forEach((n, i) => {
        if (n.row_number !== 0) return;
        const index = this.particle(i);
        fabric.pins.set(index, fabric.positions[index].clone());
      });
    }
    if (holdBrim && viz.graph.closure === "gather") {
      const brim = this.nodes.filter(n => n.row_number === viz.graph.cuffRounds);
      // Four supports, one at each quarter of the band. This is an explicit
      // fitting aid, not a claim that unmeasured friction will hold the hat.
      for (let i = 0; i < brim.length; i += Math.ceil(brim.length / 4)) {
        const index = this.particle(this.nodes.indexOf(brim[i]));
        fabric.pins.set(index, fabric.positions[index].clone());
      }
    }
  }

  async settleFit(cancelled: () => boolean) {
    let deadline = performance.now() + 12;
    for (let frame = 0; frame < 600 && !this.fabric.settled; frame++) {
      const movement = await this.fabric.step(1 / 60);
      if (cancelled()) return;
      if (!Number.isFinite(movement)) throw new Error("Invalid garment displacement");
      if (performance.now() >= deadline) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        if (cancelled()) return;
        deadline = performance.now() + 12;
      }
    }
    this.fabric.saveSettledFit();
    this.updateYarn();
  }

  restart() {
    this.fabric.restart();
    this.updateYarn();
  }

  syncTransform() {
    const { contentRoot } = this.viz;
    contentRoot.updateWorldMatrix(true, false);
    const delta = this.matrix.multiplyMatrices(contentRoot.matrixWorld, this.inverse);
    this.fabric.transform(delta);
    if (this.weights) {
      for (const p of this.rest) p.applyMatrix4(delta);
      for (const p of this.samples) p.applyMatrix4(delta);
    }
    this.inverse.copy(contentRoot.matrixWorld).invert();
  }

  private frame(p: Vector3, row?: Vector3, column?: Vector3) {
    if (row && column) {
      this.x.subVectors(row, p);
      const width = this.x.length();
      this.x.normalize();
      this.y.subVectors(column, p).normalize();
      this.z.crossVectors(this.x, this.y);
      if (this.z.lengthSq() > 1e-8) {
        this.z.normalize();
        this.y.crossVectors(this.z, this.x);
        if (!this.fitted) this.x.multiplyScalar(width);
        return this.matrix.makeBasis(this.x, this.y, this.z).setPosition(p);
      }
    }
    return this.matrix.makeTranslation(p);
  }

  private apply(bind = false) {
    const { inst_knitmesh, inst_tubemesh, inst_nodemesh } = this.viz;
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i], { row, column, inverse } = this.bindings[i];
      const matrix = bind ? inverse : this.frame(node.position, row?.position, column?.position);
      if (bind) {
        inst_knitmesh.getMatrixAt(node.id, this.temp);
        node.boundLoop.copy(this.temp).premultiply(matrix);
        inst_tubemesh.getMatrixAt(node.id, this.temp);
        node.boundLink.copy(this.temp).premultiply(matrix);
        continue;
      }
      inst_knitmesh.setMatrixAt(node.id, this.temp.multiplyMatrices(matrix, node.boundLoop));
      inst_tubemesh.setMatrixAt(node.id, this.temp.multiplyMatrices(matrix, node.boundLink));
      inst_nodemesh.setMatrixAt(node.id, this.temp.makeTranslation(node.position));
      if (node.mesh) {
        node.mesh.matrixAutoUpdate = false;
        node.mesh.matrix.multiplyMatrices(matrix, inverse);
        node.mesh.matrixWorldNeedsUpdate = true;
      }
      node.normal_helper?.position.copy(node.position);
      node.force_helper?.position.copy(node.position);
      if (node.outgoing_helpers.length) {
        const edges = this.viz.graph.outgoing(node);
        node.outgoing_helpers.forEach((helper, j) => {
          this.x.subVectors(this.viz.graph.nodes[edges[j].to].position, node.position);
          helper.position.copy(node.position);
          helper.setLength(this.x.length());
          helper.setDirection(this.x.normalize());
        });
      }
    }
    for (const mesh of [inst_knitmesh, inst_tubemesh, inst_nodemesh]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingSphere = null;
      mesh.boundingBox = null;
    }
  }

  async step(dt: number) {
    const movement = await this.fabric.step(dt);
    if (!Number.isFinite(movement)) throw new Error("Invalid fabric displacement");
    if (this.viz.drape === this) this.updateYarn();
    return movement;
  }

  private projectYarn?: (point: Vector3) => boolean;

  private updateYarn() {
    for (let i = 0; i < this.nodes.length; i++) {
      const point = this.nodes[i].position;
      if (this.weights) {
        point.copy(this.rest[i]);
        for (const { index, weight } of this.weights[i]) {
          this.tempVector.subVectors(this.fabric.positions[index], this.samples[index]);
          point.addScaledVector(this.tempVector, weight);
        }
        this.projectYarn?.(point);
      } else {
        point.copy(this.fabric.positions[i]);
      }
      point.applyMatrix4(this.inverse);
    }
    this.apply();
  }
  private readonly tempVector = new Vector3();
}
