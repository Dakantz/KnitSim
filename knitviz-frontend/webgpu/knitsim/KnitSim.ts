/// <reference types="@webgpu/types" />
import * as THREE from "three";
import { KnitEdgeDirection } from "../../src/knitgraph";
import commonShader from "./common.wgsl?raw";
import graphLayoutShader from "./graph/graph.layout.wgsl?raw";
import graphPathsShader from "./graph/graph.paths.wgsl?raw";
import * as graphPaths from "./graph/graph.paths";
import knitSimShader from "./KnitSim.wgsl?raw";
import type { KnitGraph3D } from "../../src/knitgraph/3d/graph";

const shader = [commonShader, graphLayoutShader, graphPathsShader, knitSimShader].join("\n");

export class KnitSim {
  private device: GPUDevice | null = null;
  private nodes: GPUBuffer | null = null;
  private edges: GPUBuffer | null = null;
  private edgeOffsets: GPUBuffer | null = null;
  private incidentEdges: GPUBuffer | null = null;
  private parameters: GPUBuffer | null = null;
  private nextPositions: GPUBuffer | null = null;
  private nextVelocities: GPUBuffer | null = null;
  private calculatedNormals: GPUBuffer | null = null;
  private centerSums: GPUBuffer | null = null;
  private nodeReadback: GPUBuffer | null = null;
  private movementReadback: GPUBuffer | null = null;
  private computeHeuristicLayoutPipeline: GPUComputePipeline | null = null;
  private computeKnitPathTransformsPipeline: GPUComputePipeline | null = null;
  private computeKnitIncreasePathsPipeline: GPUComputePipeline | null = null;
  private computeKnitPathPointsPipeline: GPUComputePipeline | null = null;
  private computeKnitPositionsPipeline: GPUComputePipeline | null = null;
  private recenterPipeline: GPUComputePipeline | null = null;
  private calculateNormalsPipeline: GPUComputePipeline | null = null;
  private orientNormalsPipeline: GPUComputePipeline | null = null;
  private computeForces: GPUComputePipeline | null = null;
  private integrate: GPUComputePipeline | null = null;
  private reduceCenter: GPUComputePipeline | null = null;
  private reduceCenterTotal: GPUComputePipeline | null = null;
  private stepPipeline: GPUComputePipeline | null = null;
  private calculateNormalsBindGroup: GPUBindGroup | null = null;
  private orientNormalsBindGroup: GPUBindGroup | null = null;
  private forceBindGroup: GPUBindGroup | null = null;
  private integrateBindGroup: GPUBindGroup | null = null;
  private reduceCenterBindGroup: GPUBindGroup | null = null;
  private reduceCenterTotalBindGroup: GPUBindGroup | null = null;
  private stepBindGroup: GPUBindGroup | null = null;
  private nodeOrder: number[] = [];
  private referenceCenter = new THREE.Vector3();
  private cycleTime = 0;
  private restPositions: Map<number, THREE.Vector3> | null = null;

  constructor(private readonly graph: KnitGraph3D) {}

  async step(time: number) {
    const nodes = Object.values(this.graph.nodes);
    if (nodes.length === 0) return 0;

    if (!this.restPositions) {
      this.restPositions = new Map();
      this.referenceCenter.set(0, 0, 0);
      for (const node of nodes) {
        this.referenceCenter.add(node.position);
        this.restPositions.set(node.id, node.position.clone());
      }
      this.referenceCenter.divideScalar(nodes.length);
    }
    const restPositions = this.restPositions;

    const deltaTime = Number.isFinite(time) ? Math.max(0, time) : 0;
    this.cycleTime += deltaTime;
    const stretch = 0.5 - 0.5 * Math.cos(this.cycleTime * Math.PI);
    const right = new THREE.Vector3(
      this.graph.cfg.right_vector.x,
      this.graph.cfg.right_vector.y,
      this.graph.cfg.right_vector.z,
    ).normalize();
    const up = new THREE.Vector3(
      this.graph.cfg.up_vector.x,
      this.graph.cfg.up_vector.y,
      this.graph.cfg.up_vector.z,
    ).normalize();
    const normal = up.clone().cross(right).normalize();
    const rightScale = 1 + 0.24 * stretch;
    const upScale = 1 + 0.12 * stretch;
    const normalScale = 1 + 0.04 * stretch;
    let accumulatedMovement = 0;

    for (const node of nodes) {
      const restPosition = restPositions.get(node.id);
      if (!restPosition) continue;
      const previousPosition = node.position.clone();
      const offset = restPosition.clone().sub(this.referenceCenter);
      node.position
        .copy(this.referenceCenter)
        .addScaledVector(right, offset.dot(right) * rightScale)
        .addScaledVector(up, offset.dot(up) * upScale)
        .addScaledVector(normal, offset.dot(normal) * normalScale);
      node.velocity.copy(node.position).sub(previousPosition);
      if (deltaTime > 0) node.velocity.divideScalar(deltaTime);
      node.force.set(0, 0, 0);
      accumulatedMovement += node.velocity.length();
    }

    return accumulatedMovement;
  }

  async computeHeuristicLayout(layoutNodeData: ArrayBuffer, layoutParameters: ArrayBuffer) {
    if (!this.device) {
      await this.initialize();
    }

    const device = this.device!;
    device.queue.writeBuffer(this.nodes!, 0, this.getNodeData());
    const layoutNodes = device.createBuffer({
      size: layoutNodeData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const layoutParameterBuffer = device.createBuffer({
      size: layoutParameters.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(layoutNodes, 0, layoutNodeData);
    device.queue.writeBuffer(layoutParameterBuffer, 0, layoutParameters);

    const bindGroup = device.createBindGroup({
      layout: this.computeHeuristicLayoutPipeline!.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.nodes! } },
        { binding: 1, resource: { buffer: this.edges! } },
        { binding: 2, resource: { buffer: this.edgeOffsets! } },
        { binding: 3, resource: { buffer: this.incidentEdges! } },
        { binding: 9, resource: { buffer: layoutNodes } },
        { binding: 10, resource: { buffer: layoutParameterBuffer } },
      ],
    });
    const encoder = device.createCommandEncoder();
    let pass = encoder.beginComputePass();
    pass.setPipeline(this.computeHeuristicLayoutPipeline!);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(this.nodes!, 0, this.nodeReadback!, 0, this.nodeOrder.length * 64);
    device.queue.submit([encoder.finish()]);

    await this.nodeReadback!.mapAsync(GPUMapMode.READ);
    const nodeValues = new Float32Array(this.nodeReadback!.getMappedRange().slice(0));
    this.nodeReadback!.unmap();
    layoutNodes.destroy();
    layoutParameterBuffer.destroy();

    this.referenceCenter.set(0, 0, 0);
    for (let index = 0; index < this.nodeOrder.length; index++) {
      const node = this.graph.getNode(this.nodeOrder[index]);
      const offset = index * 16;
      node.position.set(nodeValues[offset], nodeValues[offset + 1], nodeValues[offset + 2]);
      this.referenceCenter.add(node.position);
    }
    this.referenceCenter.divideScalar(this.nodeOrder.length);
  }

  async calculateNormals() {
    if (!this.device) {
      await this.initialize();
    }

    const device = this.device!;
    device.queue.writeBuffer(this.nodes!, 0, this.getNodeData());
    device.queue.writeBuffer(this.parameters!, 0, this.getParameters(0, 0, 0));

    const encoder = device.createCommandEncoder();
    let pass = encoder.beginComputePass();
    pass.setPipeline(this.calculateNormalsPipeline!);
    pass.setBindGroup(0, this.calculateNormalsBindGroup!);
    pass.dispatchWorkgroups(Math.ceil(this.nodeOrder.length / 64));
    pass.end();
    pass = encoder.beginComputePass();
    pass.setPipeline(this.orientNormalsPipeline!);
    pass.setBindGroup(0, this.orientNormalsBindGroup!);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(this.calculatedNormals!, 0, this.nodeReadback!, 0, this.nodeOrder.length * 16);
    device.queue.submit([encoder.finish()]);

    await this.nodeReadback!.mapAsync(GPUMapMode.READ);
    const normalValues = new Float32Array(this.nodeReadback!.getMappedRange().slice(0));
    this.nodeReadback!.unmap();
    for (let index = 0; index < this.nodeOrder.length; index++) {
      const node = this.graph.getNode(this.nodeOrder[index]);
      const offset = index * 4;
      node.normal.set(normalValues[offset], normalValues[offset + 1], normalValues[offset + 2]);
    }
  }

  async recenter(offset: THREE.Vector3, dampening = 0.1) {
    if (Object.keys(this.graph.nodes).length === 0) return;
    if (!this.device) {
      await this.initialize();
    }

    const device = this.device!;
    const recenterParameters = new ArrayBuffer(32);
    const parametersView = new DataView(recenterParameters);
    parametersView.setUint32(0, this.nodeOrder.length, true);
    parametersView.setFloat32(4, dampening, true);
    parametersView.setFloat32(16, offset.x, true);
    parametersView.setFloat32(20, offset.y, true);
    parametersView.setFloat32(24, offset.z, true);
    const parameterBuffer = device.createBuffer({
      size: recenterParameters.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.nodes!, 0, this.getNodeData());
    device.queue.writeBuffer(parameterBuffer, 0, recenterParameters);

    const bindGroup = device.createBindGroup({
      layout: this.recenterPipeline!.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.nodes! } },
        { binding: 20, resource: { buffer: parameterBuffer } },
      ],
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.recenterPipeline!);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(this.nodes!, 0, this.nodeReadback!, 0, this.nodeOrder.length * 64);
    device.queue.submit([encoder.finish()]);

    await this.nodeReadback!.mapAsync(GPUMapMode.READ);
    const nodeValues = new Float32Array(this.nodeReadback!.getMappedRange().slice(0));
    this.nodeReadback!.unmap();
    parameterBuffer.destroy();
    for (let index = 0; index < this.nodeOrder.length; index++) {
      const node = this.graph.getNode(this.nodeOrder[index]);
      const nodeOffset = index * 16;
      node.position.set(nodeValues[nodeOffset], nodeValues[nodeOffset + 1], nodeValues[nodeOffset + 2]);
    }
  }

  async computeKnitPathTransforms(inputData: ArrayBuffer, transformCount: number) {
    if (transformCount === 0) return new Float32Array();
    if (!this.device) {
      await this.initialize();
    }
    return graphPaths.computeKnitPathTransforms(
      this.device!,
      this.computeKnitPathTransformsPipeline!,
      inputData,
      transformCount,
    );
  }

  async computeKnitIncreasePaths(inputData: ArrayBuffer, pathCount: number) {
    if (pathCount === 0) return new Float32Array();
    if (!this.device) {
      await this.initialize();
    }
    return graphPaths.computeKnitIncreasePaths(
      this.device!,
      this.computeKnitIncreasePathsPipeline!,
      inputData,
      pathCount,
    );
  }

  async computeKnitPathPoints(inputData: ArrayBuffer, pointCount: number) {
    if (pointCount === 0) return new Float32Array();
    if (!this.device) {
      await this.initialize();
    }
    return graphPaths.computeKnitPathPoints(
      this.device!,
      this.computeKnitPathPointsPipeline!,
      inputData,
      pointCount,
    );
  }

  async computeKnitPositions(inputData: ArrayBuffer, nodeCount: number) {
    if (nodeCount === 0) return new Float32Array();
    if (!this.device) {
      await this.initialize();
    }
    return graphPaths.computeKnitPositions(
      this.device!,
      this.computeKnitPositionsPipeline!,
      inputData,
      nodeCount,
    );
  }

  dispose() {
    this.nodes?.destroy();
    this.edges?.destroy();
    this.edgeOffsets?.destroy();
    this.incidentEdges?.destroy();
    this.parameters?.destroy();
    this.nextPositions?.destroy();
    this.nextVelocities?.destroy();
    this.calculatedNormals?.destroy();
    this.centerSums?.destroy();
    this.nodeReadback?.destroy();
    this.movementReadback?.destroy();
    this.device?.destroy();
    this.device = null;
  }

  private async initialize() {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) {
      throw new Error("WebGPU is not available in this browser.");
    }
    this.device = await adapter.requestDevice();
    this.nodeOrder = Object.values(this.graph.nodes).map((node) => node.id);
    if (this.nodeOrder.length === 0) {
      throw new Error("Cannot simulate an empty graph.");
    }
    const nodeIndex = new Map<number, number>();
    this.nodeOrder.forEach((id, index) => nodeIndex.set(id, index));

    const edgeData = new Uint32Array(Math.max(1, this.graph.edges.length) * 4);
    const incidentByNode = this.nodeOrder.map(() => [] as number[]);
    this.graph.edges.forEach((edge, index) => {
      const from = nodeIndex.get(edge.from);
      const to = nodeIndex.get(edge.to);
      if (from === undefined || to === undefined) {
        throw new Error(`Graph edge ${edge.from} -> ${edge.to} references a missing node.`);
      }
      edgeData[index * 4] = from;
      edgeData[index * 4 + 1] = to;
      edgeData[index * 4 + 2] =
        edge.direction === KnitEdgeDirection.ROW ? 0 : edge.direction === KnitEdgeDirection.COLUMN ? 1 : 2;
      incidentByNode[from].push(index);
      if (to !== from) incidentByNode[to].push(index);
    });

    const edgeOffsets = new Uint32Array(this.nodeOrder.length + 1);
    for (let index = 0; index < incidentByNode.length; index++) {
      edgeOffsets[index + 1] = edgeOffsets[index] + incidentByNode[index].length;
    }
    const incidentEdges = new Uint32Array(Math.max(1, edgeOffsets[this.nodeOrder.length]));
    for (let index = 0; index < incidentByNode.length; index++) {
      incidentEdges.set(incidentByNode[index], edgeOffsets[index]);
    }

    const nodeBytes = this.nodeOrder.length * 64;
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.nodes = this.device.createBuffer({ size: nodeBytes, usage: storage });
    this.edges = this.device.createBuffer({ size: edgeData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.edgeOffsets = this.device.createBuffer({ size: edgeOffsets.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.incidentEdges = this.device.createBuffer({ size: incidentEdges.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.parameters = this.device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.nextPositions = this.device.createBuffer({ size: this.nodeOrder.length * 16, usage: storage });
    this.nextVelocities = this.device.createBuffer({ size: this.nodeOrder.length * 16, usage: storage });
    this.calculatedNormals = this.device.createBuffer({ size: this.nodeOrder.length * 16, usage: storage });
    const centerWorkgroups = Math.ceil(this.nodeOrder.length / 64);
    this.centerSums = this.device.createBuffer({ size: centerWorkgroups * 16, usage: storage });
    this.nodeReadback = this.device.createBuffer({ size: nodeBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.movementReadback = this.device.createBuffer({
      size: this.nodeOrder.length * 16,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    this.device.queue.writeBuffer(this.edges, 0, edgeData);
    this.device.queue.writeBuffer(this.edgeOffsets, 0, edgeOffsets);
    this.device.queue.writeBuffer(this.incidentEdges, 0, incidentEdges);

    const module = this.device.createShaderModule({ code: shader });
    const layout = "auto" as const;
    this.computeHeuristicLayoutPipeline = this.device.createComputePipeline({
      layout,
      compute: { module, entryPoint: "computeHeuristicLayout" },
    });
    this.computeKnitPathTransformsPipeline = this.device.createComputePipeline({
      layout,
      compute: { module, entryPoint: "computeKnitPathTransforms" },
    });
    this.computeKnitIncreasePathsPipeline = this.device.createComputePipeline({
      layout,
      compute: { module, entryPoint: "computeKnitIncreasePaths" },
    });
    this.computeKnitPathPointsPipeline = this.device.createComputePipeline({
      layout,
      compute: { module, entryPoint: "computeKnitPathPoints" },
    });
    this.computeKnitPositionsPipeline = this.device.createComputePipeline({
      layout,
      compute: { module, entryPoint: "computeKnitPositions" },
    });
    this.recenterPipeline = this.device.createComputePipeline({
      layout,
      compute: { module, entryPoint: "recenter" },
    });
    this.calculateNormalsPipeline = this.device.createComputePipeline({ layout, compute: { module, entryPoint: "calculateNormals" } });
    this.orientNormalsPipeline = this.device.createComputePipeline({ layout, compute: { module, entryPoint: "orientNormals" } });
    this.computeForces = this.device.createComputePipeline({ layout, compute: { module, entryPoint: "computeForces" } });
    this.integrate = this.device.createComputePipeline({ layout, compute: { module, entryPoint: "integrate" } });
    this.reduceCenter = this.device.createComputePipeline({ layout, compute: { module, entryPoint: "reduceCenter" } });
    this.reduceCenterTotal = this.device.createComputePipeline({ layout, compute: { module, entryPoint: "reduceCenterTotal" } });
    this.stepPipeline = this.device.createComputePipeline({ layout, compute: { module, entryPoint: "step" } });

    const forceBindings = [this.nodes, this.edges, this.edgeOffsets, this.incidentEdges, this.parameters];
    this.forceBindGroup = this.device.createBindGroup({
      layout: this.computeForces.getBindGroupLayout(0),
      entries: [
        ...forceBindings.map((buffer, binding) => ({ binding, resource: { buffer } })),
        { binding: 8, resource: { buffer: this.calculatedNormals } },
      ],
    });
    this.calculateNormalsBindGroup = this.device.createBindGroup({
      layout: this.calculateNormalsPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.nodes } },
        { binding: 1, resource: { buffer: this.edges } },
        { binding: 2, resource: { buffer: this.edgeOffsets } },
        { binding: 3, resource: { buffer: this.incidentEdges } },
        { binding: 4, resource: { buffer: this.parameters } },
        { binding: 8, resource: { buffer: this.calculatedNormals } },
      ],
    });
    this.orientNormalsBindGroup = this.device.createBindGroup({
      layout: this.orientNormalsPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.nodes } },
        { binding: 1, resource: { buffer: this.edges } },
        { binding: 2, resource: { buffer: this.edgeOffsets } },
        { binding: 3, resource: { buffer: this.incidentEdges } },
        { binding: 4, resource: { buffer: this.parameters } },
        { binding: 8, resource: { buffer: this.calculatedNormals } },
      ],
    });
    const integrateEntries = [this.nodes, this.parameters, this.nextPositions, this.nextVelocities].map(
      (buffer, index) => ({ binding: [0, 4, 5, 6][index], resource: { buffer } }),
    );
    this.integrateBindGroup = this.device.createBindGroup({
      layout: this.integrate.getBindGroupLayout(0),
      entries: integrateEntries,
    });
    this.reduceCenterBindGroup = this.device.createBindGroup({
      layout: this.reduceCenter.getBindGroupLayout(0),
      entries: [
        { binding: 4, resource: { buffer: this.parameters } },
        { binding: 5, resource: { buffer: this.nextPositions } },
        { binding: 7, resource: { buffer: this.centerSums } },
      ],
    });
    this.reduceCenterTotalBindGroup = this.device.createBindGroup({
      layout: this.reduceCenterTotal.getBindGroupLayout(0),
      entries: [
        { binding: 4, resource: { buffer: this.parameters } },
        { binding: 7, resource: { buffer: this.centerSums } },
      ],
    });
    this.stepBindGroup = this.device.createBindGroup({
      layout: this.stepPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.nodes } },
        { binding: 4, resource: { buffer: this.parameters } },
        { binding: 5, resource: { buffer: this.nextPositions } },
        { binding: 6, resource: { buffer: this.nextVelocities } },
        { binding: 7, resource: { buffer: this.centerSums } },
        { binding: 8, resource: { buffer: this.calculatedNormals } },
      ],
    });

    for (const node of this.graph.getNodes()) {
      this.referenceCenter.add(node.position);
    }
    this.referenceCenter.divideScalar(this.nodeOrder.length);
  }

  private getNodeData() {
    const data = new Float32Array(this.nodeOrder.length * 16);
    for (let index = 0; index < this.nodeOrder.length; index++) {
      const node = this.graph.getNode(this.nodeOrder[index]);
      const offset = index * 16;
      data.set([node.position.x, node.position.y, node.position.z, 0], offset);
      data.set([node.normal.x, node.normal.y, node.normal.z, 0], offset + 4);
      data.set([node.velocity.x, node.velocity.y, node.velocity.z, 0], offset + 8);
      data.set([node.force.x, node.force.y, node.force.z, 0], offset + 12);
    }
    return data;
  }

  private getParameters(time: number, damping: number, force_damping: number) {
    const data = new ArrayBuffer(96);
    const view = new DataView(data);
    view.setUint32(0, this.nodeOrder.length, true);
    view.setFloat32(16, time, true);
    view.setFloat32(20, damping, true);
    view.setFloat32(24, force_damping, true);
    view.setFloat32(28, this.graph.cfg.step_size_x, true);
    view.setFloat32(32, this.graph.cfg.step_size_y, true);
    view.setFloat32(36, 0.7, true);
    view.setFloat32(40, 0.8, true);
    view.setFloat32(44, 0.4, true);
    view.setFloat32(48, 0.05, true);
    const minimumDistance = Math.min(Math.abs(this.graph.cfg.step_size_x), Math.abs(this.graph.cfg.step_size_y)) * 0.2;
    view.setFloat32(52, minimumDistance * minimumDistance, true);
    view.setFloat32(64, this.referenceCenter.x, true);
    view.setFloat32(68, this.referenceCenter.y, true);
    view.setFloat32(72, this.referenceCenter.z, true);
    view.setFloat32(76, 0, true);
    view.setFloat32(80, this.graph.cfg.up_vector.x, true);
    view.setFloat32(84, this.graph.cfg.up_vector.y, true);
    view.setFloat32(88, this.graph.cfg.up_vector.z, true);
    view.setFloat32(92, 0, true);
    return data;
  }
}
