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
  get physicsDevice() {
    return this.device;
  }
  private nodes: GPUBuffer | null = null;
  private edges: GPUBuffer | null = null;
  private edgeOffsets: GPUBuffer | null = null;
  private incidentEdges: GPUBuffer | null = null;
  private parameters: GPUBuffer | null = null;
  private calculatedNormals: GPUBuffer | null = null;
  private nodeReadback: GPUBuffer | null = null;
  private computeHeuristicLayoutPipeline: GPUComputePipeline | null = null;
  private computeKnitPathTransformsPipeline: GPUComputePipeline | null = null;
  private computeKnitIncreasePathsPipeline: GPUComputePipeline | null = null;
  private computeKnitPathPointsPipeline: GPUComputePipeline | null = null;
  private computeKnitPositionsPipeline: GPUComputePipeline | null = null;
  private calculateNormalsPipeline: GPUComputePipeline | null = null;
  private orientNormalsPipeline: GPUComputePipeline | null = null;
  private calculateNormalsBindGroup: GPUBindGroup | null = null;
  private orientNormalsBindGroup: GPUBindGroup | null = null;
  private nodeOrder: number[] = [];
  private referenceCenter = new THREE.Vector3();
  private cycleTime = 0;
  private restPositions: Map<number, THREE.Vector3> | null = null;

  useCPU = false;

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
      accumulatedMovement += node.velocity.length();
    }

    return accumulatedMovement;
  }

  async prepare() {
    if (!this.device && !this.useCPU) await this.initialize();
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
    encoder.copyBufferToBuffer(this.nodes!, 0, this.nodeReadback!, 0, this.nodeOrder.length * 32);
    device.queue.submit([encoder.finish()]);

    await this.nodeReadback!.mapAsync(GPUMapMode.READ);
    const nodeValues = new Float32Array(this.nodeReadback!.getMappedRange().slice(0));
    this.nodeReadback!.unmap();
    layoutNodes.destroy();
    layoutParameterBuffer.destroy();

    this.referenceCenter.set(0, 0, 0);
    for (let index = 0; index < this.nodeOrder.length; index++) {
      const node = this.graph.getNode(this.nodeOrder[index]);
      const offset = index * 8;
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
    device.queue.writeBuffer(this.parameters!, 0, this.getParameters());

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
    this.calculatedNormals?.destroy();
    this.nodeReadback?.destroy();
    this.device?.destroy();
    this.device = null;
  }

  private async initialize() {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) {
      this.useCPU = true;
      console.info("No WebGPU adapter; using CPU layout with WebGL rendering.");
      return;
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

    const nodeBytes = this.nodeOrder.length * 32;
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.nodes = this.device.createBuffer({ size: nodeBytes, usage: storage });
    this.edges = this.device.createBuffer({ size: edgeData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.edgeOffsets = this.device.createBuffer({ size: edgeOffsets.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.incidentEdges = this.device.createBuffer({ size: incidentEdges.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.parameters = this.device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.calculatedNormals = this.device.createBuffer({ size: this.nodeOrder.length * 16, usage: storage });
    this.nodeReadback = this.device.createBuffer({ size: nodeBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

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
    this.calculateNormalsPipeline = this.device.createComputePipeline({ layout, compute: { module, entryPoint: "calculateNormals" } });
    this.orientNormalsPipeline = this.device.createComputePipeline({ layout, compute: { module, entryPoint: "orientNormals" } });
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
    for (const node of this.graph.getNodes()) {
      this.referenceCenter.add(node.position);
    }
    this.referenceCenter.divideScalar(this.nodeOrder.length);
  }

  private getNodeData() {
    const data = new Float32Array(this.nodeOrder.length * 8);
    for (let index = 0; index < this.nodeOrder.length; index++) {
      const node = this.graph.getNode(this.nodeOrder[index]);
      const offset = index * 8;
      data.set([node.position.x, node.position.y, node.position.z, 0], offset);
      data.set([node.normal.x, node.normal.y, node.normal.z, 0], offset + 4);
    }
    return data;
  }

  private getParameters() {
    const data = new ArrayBuffer(32);
    const view = new DataView(data);
    view.setUint32(0, this.nodeOrder.length, true);
    view.setFloat32(16, this.graph.cfg.up_vector.x, true);
    view.setFloat32(20, this.graph.cfg.up_vector.y, true);
    view.setFloat32(24, this.graph.cfg.up_vector.z, true);
    view.setFloat32(28, 0, true);
    return data;
  }
}
