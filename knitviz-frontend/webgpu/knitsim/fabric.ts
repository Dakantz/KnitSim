/// <reference types="@webgpu/types" />
/// <reference types="vite/client" />
import { Matrix3, type Matrix4, Vector3 } from "three";
import shader from "./fabric.wgsl?raw";

type Edge = { a: number; b: number; kind: "row" | "column" | "seam" };
type Spring = Edge["kind"] | "shear" | "bendRow" | "bendColumn";
type Constraint = { a: number; b: number; kind: Spring };
export type ContactProfile = { origin: Vector3; clearance: number } &
  ({ scale: number; sections: number[][] } | { radii: Float64Array; spacing: number });

/** Spring stiffnesses in N/m (kg/s²); zero disables a family. */
export type FabricMaterial = Record<Spring, number> & {
  mass: number; // kg per vertex
  gravity: number; // cm/s², positive downward
  damping: number; // exponential velocity decay rate, 1/s
  viscosity: number; // illustrative course dashpot, N s/m
  friction: number;
};

export const physicsHz = 180;
export const maxFrameSeconds = 1 / 15;
const courseLoad = 5.5;

// Demonstration envelope, not a measured breaking strain. The reference
// traction is 1.5 times the test pulse; avoid extrapolating beyond R8.
export function stretchLimits(material: FabricMaterial) {
  const strain = (k: number, ceiling: number) => k > 0 ? Math.min(ceiling, 1.5 * courseLoad / k) : ceiling;
  const row = strain(material.row, 0.79);
  const column = strain(material.column, 0.52);
  return { row, column, seam: Math.max(row, column) };
}
export const defaultMaterial: FabricMaterial = {
  mass: 0.00002, gravity: 981, damping: 3, viscosity: 0, friction: 0.5,
  row: 12, column: 30, seam: 60, shear: 2, bendRow: 0.4, bendColumn: 0.4,
};

function buildConstraints(rest: Vector3[], edges: Edge[]) {
  const neighbors = rest.map(() => [] as { index: number; kind: Edge["kind"] }[]);
  const constraints: Constraint[] = [];
  const seen = new Set<number>();
  function add(a: number, b: number, kind: Spring) {
    const key = Math.min(a, b) * rest.length + Math.max(a, b);
    if (a === b || seen.has(key)) return false;
    seen.add(key);
    constraints.push({ a, b, kind });
    return true;
  }

  for (const { a, b, kind } of edges) {
    if (!add(a, b, kind) || kind === "seam") continue;
    neighbors[a].push({ index: b, kind });
    neighbors[b].push({ index: a, kind });
  }
  // Mixed-axis paths span cell diagonals. Chords across opposite neighbors
  // approximate bending; don't bridge same-side branches at decreases.
  const u = new Vector3(), v = new Vector3();
  neighbors.forEach((links, center) => {
    for (let i = 0; i < links.length; i++) {
      const a = links[i].index;
      u.subVectors(rest[a], rest[center]);
      for (let j = i + 1; j < links.length; j++) {
        const b = links[j].index;
        if (links[i].kind !== links[j].kind) add(a, b, "shear");
        else if (u.dot(v.subVectors(rest[b], rest[center])) < 0) {
          add(a, b, links[i].kind === "row" ? "bendRow" : "bendColumn");
        }
      }
    }
  });
  return constraints;
}

// Within one color no two lanes can write to the same particle.
function colorConstraints(constraints: Constraint[], count: number) {
  const used = Array.from({ length: count }, () => new Set<number>());
  const colors: Constraint[][] = [];
  for (const edge of constraints) {
    let color = 0;
    while (used[edge.a].has(color) || used[edge.b].has(color)) color++;
    used[edge.a].add(color);
    used[edge.b].add(color);
    (colors[color] ??= []).push(edge);
  }
  return colors;
}

const stride = 20; // Five aligned vec4 slots per Particle in fabric.wgsl.

export class Fabric {
  layerSpacing = 0;
  readonly pins = new Map<number, Vector3>();
  grab: { index: number; target: Vector3; offsets: Map<number, Vector3> } | null = null;
  private recoveryTarget: Vector3[] | null = null;
  private recovering = false;
  private readonly recoveryRate: number;
  private readonly rest: Vector3[];
  private readonly constraints: Constraint[];
  private readonly springs: Float32Array;
  private readonly velocity: Vector3[];
  private readonly quietStart: Vector3[];
  private quietSeconds = 0;
  private loadTime = 0;
  private courseTension = 0;
  private fittedStart?: Vector3[];
  private fittedCycle = false;
  private stretch = false;
  private readonly params = new Float32Array(20);
  private readonly state: Float32Array;
  private readonly buffers: GPUBuffer[] = [];
  private readonly pipeline: Promise<GPUComputePipeline>;
  private group?: GPUBindGroup;
  private readonly readback: GPUBuffer;
  private revision = 0;
  private pending: Promise<number> = Promise.resolve(0);

  constructor(readonly positions: Vector3[], edges: Edge[], readonly material: FabricMaterial,
    private readonly device: GPUDevice) {
    if (!device) throw new Error("WebGPU is required for fabric physics");
    // Scale return speed by normalized stiffness, mass, and damping. These are
    // solver estimates, since the references do not report post-release recovery times.
    const stiffnessRatio = (material.row + material.column) / (defaultMaterial.row + defaultMaterial.column);
    const massRatio = material.mass / defaultMaterial.mass;
    const dampingRatio = material.damping / defaultMaterial.damping;
    this.recoveryRate = 8 * Math.sqrt(stiffnessRatio / massRatio) / dampingRatio;
    this.rest = positions.map(p => p.clone());
    this.velocity = positions.map(() => new Vector3());
    this.quietStart = positions.map(p => p.clone());
    const colors = colorConstraints(buildConstraints(this.rest, edges), positions.length);
    this.constraints = colors.flat();
    const ranges = new Uint32Array(Math.max(1, colors.length) * 2);
    const springs = new Float32Array(Math.max(1, this.constraints.length) * 12);
    this.springs = springs;
    let offset = 0;
    colors.forEach((batch, i) => {
      ranges.set([offset, offset + batch.length], 2 * i);
      for (const { a, b, kind } of batch) {
        springs.set([a, b, material[kind], Number(kind === "row")], 12 * offset++);
      }
    });
    this.params[3] = colors.length;
    this.state = new Float32Array(positions.length * stride);
    const adjacent = positions.map(() => [] as number[]);
    for (const { a, b } of edges) {
      adjacent[a].push(b);
      adjacent[b].push(a);
    }
    const links = new Uint32Array(positions.length + 1 + edges.length * 2);
    offset = positions.length + 1;
    adjacent.forEach((row, i) => {
      links[i] = offset;
      links.set(row, offset);
      offset += row.length;
    });
    links[positions.length] = offset;
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    for (const [i, data] of [this.params, this.state, springs, ranges, links].entries()) {
      const usage = i === 0 ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST :
        i === 1 ? storage | GPUBufferUsage.COPY_SRC : storage;
      const buffer = device.createBuffer({ size: data.byteLength, usage });
      this.buffers.push(buffer);
      if (i >= 2) device.queue.writeBuffer(buffer, 0, data);
    }
    this.readback = device.createBuffer({
      size: this.state.byteLength, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    this.pipeline = device.createComputePipelineAsync({
      layout: "auto", compute: { module: device.createShaderModule({ code: shader }), entryPoint: "simulate" },
    });
  }

  private setStretchLimits(reference: Vector3[]) {
    this.params[15] = 1;
    const limits = stretchLimits(this.material);
    this.constraints.forEach(({ a, b, kind }, i) => {
      if (kind === "bendRow" || kind === "bendColumn" || kind === "shear") return;
      // Fit can already lengthen an edge, especially around the heel. Limit
      // additional strain without treating the saved pose as a new spring rest.
      const length = Math.max(this.rest[a].distanceTo(this.rest[b]), reference[a].distanceTo(reference[b]));
      this.springs[12 * i + 7] = length * (1 + limits[kind]);
      this.springs[12 * i + 8] = length * (1 + limits[kind] * 2 / 3);
    });
    this.device.queue.writeBuffer(this.buffers[2], 0, this.springs);
  }

  setContact(profile: ContactProfile) {
    const bust = "radii" in profile;
    const data = new Float32Array(bust ? profile.radii : profile.sections.flat());
    this.params.set([...profile.origin.toArray(), profile.clearance], 8);
    this.params.set([bust ? profile.spacing : profile.scale, bust ? data.length - 1 : -profile.sections.length], 12);
    this.bindProfile(data);
  }

  private bindProfile(data: Float32Array) {
    const buffer = this.device.createBuffer({
      size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.buffers[5] = buffer;
    this.device.queue.writeBuffer(buffer, 0, data);
  }

  startStretch() {
    this.stretch = true;
    this.setStretchLimits(this.rest);
    this.bindProfile(new Float32Array(1));
  }

  grabAt(index: number) {
    this.fittedCycle = false;
    this.courseTension = 0;
    this.recoveryTarget = this.positions.map(position => position.clone());
    this.recovering = false;
    this.quietSeconds = 0;
    const target = this.positions[index].clone();
    const offsets = new Map<number, Vector3>();
    for (const { a, b, kind } of this.constraints) {
      if (kind !== "row" || (a !== index && b !== index)) continue;
      const neighbor = a === index ? b : a;
      if (!this.pins.has(neighbor)) offsets.set(neighbor, this.positions[neighbor].clone().sub(target));
    }
    this.grab = { index, target, offsets };
  }

  releaseGrab() {
    if (!this.grab) return;
    this.grab = null;
    this.recovering = this.recoveryTarget !== null;
    this.quietSeconds = 0;
  }

  transform(delta: Matrix4) {
    this.revision++;
    const rotation = new Matrix3().setFromMatrix4(delta);
    for (const points of [this.positions, this.rest, this.quietStart, this.fittedStart, this.pins.values()]) {
      if (points) for (const point of points) point.applyMatrix4(delta);
    }
    for (const velocity of this.velocity) velocity.applyMatrix3(rotation);
  }

  saveSettledFit() {
    if (!this.params[13] || !this.settled) throw new Error("Cannot save an unsettled garment");
    this.fittedStart = this.positions.map(p => p.clone());
    this.setStretchLimits(this.fittedStart);
    this.velocity.forEach(v => v.set(0, 0, 0));
  }

  restart() {
    this.revision++;
    this.fittedCycle = !!this.fittedStart;
    this.loadTime = this.courseTension = this.quietSeconds = 0;
    this.grab = null;
    this.recoveryTarget = null;
    this.recovering = false;
    this.positions.forEach((p, i) => {
      p.copy(this.fittedStart?.[i] ?? this.rest[i]);
      this.velocity[i].set(0, 0, 0);
      this.quietStart[i].copy(p);
    });
  }

  get settled() {
    return !this.grab && (!(this.stretch || this.fittedCycle) ||
      (this.loadTime >= 2 && this.courseTension < courseLoad * 0.001)) && this.quietSeconds >= 0.75;
  }

  dispose() {
    this.revision++;
    for (const buffer of this.buffers) buffer.destroy();
    this.readback.destroy();
  }

  step(dt: number) {
    if (!Number.isFinite(dt) || dt <= 0) throw new Error("Invalid fabric time step");
    const revision = this.revision;
    // A stop/restart can occur before the preceding GPU readback completes.
    this.pending = this.pending.then(() => this.advance(Math.min(dt, maxFrameSeconds), revision));
    return this.pending;
  }

  private async advance(dt: number, revision: number) {
    const pipeline = await this.pipeline;
    if (revision !== this.revision) return 0;
    const { device, params, state, material, positions } = this;
    const steps = Math.ceil(dt * physicsHz);
    const h = dt / steps;
    params.set([h, steps, Number(this.stretch)]);
    params.set([material.mass / (h * h), Math.exp(-material.damping * h), material.gravity, material.friction], 4);
    params[14] = this.layerSpacing;
    const cycle = this.stretch || this.fittedCycle;
    const rate = material.viscosity > 0 ? -Math.expm1(-h * material.row / material.viscosity) : 1;
    params.set([this.loadTime, this.courseTension, rate, cycle ? courseLoad : 0], 16);
    positions.forEach((p, i) => {
      const base = stride * i;
      p.toArray(state, base);
      this.velocity[i].toArray(state, base + 4);
      this.rest[i].toArray(state, base + 8);
      const pin = this.pins.get(i);
      const offset = this.grab?.offsets.get(i);
      if (!pin && this.grab && (offset || this.grab.index === i)) {
        state[base + 3] = 2;
        this.grab.target.clone().add(offset ?? new Vector3()).toArray(state, base + 12);
      } else {
        state[base + 3] = pin ? 1 : 0;
        pin?.toArray(state, base + 12);
      }
    });
    this.group ??= device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: this.buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    device.queue.writeBuffer(this.buffers[0], 0, params);
    device.queue.writeBuffer(this.buffers[1], 0, state);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.group);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(this.buffers[1], 0, this.readback, 0, state.byteLength);
    device.queue.submit([encoder.finish()]);
    await this.readback.mapAsync(GPUMapMode.READ);
    try {
      if (revision !== this.revision) return 0;
      const result = new Float32Array(this.readback.getMappedRange());
      this.loadTime += dt;
      if (cycle && (this.stretch || this.fittedCycle)) this.courseTension = result[7];
      let maxSquared = 0;
      let moving = !!this.grab || (cycle && this.loadTime < 2);
      const next = new Vector3();
      positions.forEach((p, i) => {
        next.fromArray(result, i * stride);
        if (this.recovering && this.recoveryTarget) {
          next.lerp(this.recoveryTarget[i], 1 - Math.exp(-this.recoveryRate * dt));
        }
        maxSquared = Math.max(maxSquared, p.distanceToSquared(next));
        if (next.distanceToSquared(this.quietStart[i]) > 0.05 ** 2) moving = true;
        p.copy(next);
        if (this.recovering) this.velocity[i].set(0, 0, 0);
        else this.velocity[i].fromArray(result, i * stride + 4);
      });
      if (!Number.isFinite(maxSquared)) throw new Error("Invalid WebGPU fabric displacement");
      if (moving) {
        this.quietSeconds = 0;
        positions.forEach((p, i) => this.quietStart[i].copy(p));
      } else this.quietSeconds += dt;
      if (this.recovering && this.quietSeconds >= 0.75) {
        this.recovering = false;
        this.recoveryTarget = null;
      }
      if (this.stretch && this.settled) {
        positions.forEach((p, i) => p.copy(this.rest[i]));
        this.velocity.forEach(v => v.set(0, 0, 0));
        return 0;
      }
      return Math.sqrt(maxSquared);
    } finally {
      this.readback.unmap();
    }
  }
}
