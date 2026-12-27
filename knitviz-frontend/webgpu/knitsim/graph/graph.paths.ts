/// <reference types="@webgpu/types" />
import * as THREE from "three";
import type { KnitGraph3D } from "../../../src/knitgraph/3d/graph";

export type KnitPathDirection = {
  vector: THREE.Vector3;
  normalize: boolean;
};

type KnitPathVector = THREE.Vector3 | KnitPathDirection;

export type KnitPathPoint = {
  position: THREE.Vector3;
  directionA?: KnitPathVector;
  directionB?: KnitPathVector;
  directionC?: KnitPathVector;
  coefficients: [number, number, number];
};

export type KnitPathValue = THREE.Vector3 | KnitPathPoint;
type KnitPathPointJob = {
  path: KnitPathValue[];
  resolve: (path: THREE.Vector3[]) => void;
  reject: (reason: unknown) => void;
};

export function normalizeKnitPathDirection(vector: THREE.Vector3): KnitPathDirection {
  return { vector, normalize: true };
}

export function addKnitPathPoint(
  path: KnitPathValue[],
  position: THREE.Vector3,
  directionA?: KnitPathVector,
  coefficientA = 0,
  directionB?: KnitPathVector,
  coefficientB = 0,
  directionC?: KnitPathVector,
  coefficientC = 0,
) {
  path.push({
    position,
    directionA,
    directionB,
    directionC,
    coefficients: [coefficientA, coefficientB, coefficientC],
  });
}

function createPathPointData(points: KnitPathPoint[]) {
  const inputData = new ArrayBuffer(points.length * 80);
  const inputView = new DataView(inputData);
  points.forEach((point, index) => {
    const offset = index * 80;
    const vectors = [point.position, point.directionA, point.directionB, point.directionC];
    vectors.forEach((vector, vectorIndex) => {
      const vectorOffset = offset + vectorIndex * 16;
      const direction = vector instanceof THREE.Vector3 ? { vector, normalize: false } : vector;
      inputView.setFloat32(vectorOffset, direction?.vector.x ?? 0, true);
      inputView.setFloat32(vectorOffset + 4, direction?.vector.y ?? 0, true);
      inputView.setFloat32(vectorOffset + 8, direction?.vector.z ?? 0, true);
      inputView.setFloat32(vectorOffset + 12, direction?.normalize ? 1 : 0, true);
    });
    inputView.setFloat32(offset + 64, point.coefficients[0], true);
    inputView.setFloat32(offset + 68, point.coefficients[1], true);
    inputView.setFloat32(offset + 72, point.coefficients[2], true);
  });
  return inputData;
}

function setPathPointValues(path: KnitPathValue[], pointIndexes: number[], values: Float32Array, start: number) {
  pointIndexes.forEach((pathIndex, pointIndex) => {
    const offset = (start + pointIndex) * 4;
    path[pathIndex] = new THREE.Vector3(values[offset], values[offset + 1], values[offset + 2]);
  });
  return path as THREE.Vector3[];
}

function evaluatePathPoint(point: KnitPathValue) {
  if (point instanceof THREE.Vector3) return point;
  const result = point.position.clone();
  const directions = [point.directionA, point.directionB, point.directionC];
  directions.forEach((direction, index) => {
    if (!direction) return;
    const raw = direction instanceof THREE.Vector3;
    const vector = raw ? direction : direction.vector;
    const length = !raw && direction.normalize ? vector.length() : 1;
    if (length > 0) result.addScaledVector(vector, point.coefficients[index] / length);
  });
  return result;
}

export class KnitPathPointBatch {
  private jobs: KnitPathPointJob[] = [];

  constructor(private readonly graph: KnitGraph3D) {}

  enqueue(path: KnitPathValue[]) {
    if (this.graph.graph_sim.useCPU) return Promise.resolve(path.map(evaluatePathPoint));
    if (!path.some((point) => !(point instanceof THREE.Vector3))) {
      return Promise.resolve(path as THREE.Vector3[]);
    }
    return new Promise<THREE.Vector3[]>((resolve, reject) => {
      this.jobs.push({ path, resolve, reject });
    });
  }

  async flush() {
    const jobs = this.jobs.splice(0);
    if (jobs.length === 0) return;

    const preparedJobs = jobs.map(({ path }) => {
      const pointIndexes: number[] = [];
      const points: KnitPathPoint[] = [];
      path.forEach((point, index) => {
        if (point instanceof THREE.Vector3) return;
        pointIndexes.push(index);
        points.push(point);
      });
      return { pointIndexes, points };
    });
    const points = preparedJobs.flatMap((job) => job.points);
    try {
      const values = await this.graph.graph_sim.computeKnitPathPoints(createPathPointData(points), points.length);
      let start = 0;
      jobs.forEach((job, index) => {
        const { pointIndexes, points: pathPoints } = preparedJobs[index];
        job.resolve(setPathPointValues(job.path, pointIndexes, values, start));
        start += pathPoints.length;
      });
    } catch (error) {
      jobs.forEach((job) => job.reject(error));
      throw error;
    }
  }
}

export async function resolveKnitPathPoints(graph: KnitGraph3D, path: KnitPathValue[], batch?: KnitPathPointBatch) {
  if (batch) return batch.enqueue(path);
  const pointBatch = new KnitPathPointBatch(graph);
  const result = pointBatch.enqueue(path);
  await pointBatch.flush();
  return result;
}

async function computePathData(
  device: GPUDevice,
  pipeline: GPUComputePipeline,
  inputData: ArrayBuffer,
  recordCount: number,
  inputBinding: number,
  outputBinding: number,
  outputBytes: number,
) {
  if (recordCount === 0) return new Float32Array();

  const input = device.createBuffer({
    size: inputData.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const output = device.createBuffer({
    size: outputBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readback = device.createBuffer({
    size: outputBytes,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(input, 0, inputData);

  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: inputBinding, resource: { buffer: input } },
      { binding: outputBinding, resource: { buffer: output } },
    ],
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(recordCount / 64));
  pass.end();
  encoder.copyBufferToBuffer(output, 0, readback, 0, outputBytes);
  device.queue.submit([encoder.finish()]);

  await readback.mapAsync(GPUMapMode.READ);
  const values = new Float32Array(readback.getMappedRange().slice(0));
  readback.unmap();
  input.destroy();
  output.destroy();
  readback.destroy();
  return values;
}

export function computeKnitPathTransforms(
  device: GPUDevice,
  pipeline: GPUComputePipeline,
  inputData: ArrayBuffer,
  transformCount: number,
) {
  return computePathData(device, pipeline, inputData, transformCount, 11, 12, transformCount * 5 * 16);
}

export function computeKnitIncreasePaths(
  device: GPUDevice,
  pipeline: GPUComputePipeline,
  inputData: ArrayBuffer,
  pathCount: number,
) {
  return computePathData(device, pipeline, inputData, pathCount, 13, 14, pathCount * 6 * 16);
}

export function computeKnitPathPoints(
  device: GPUDevice,
  pipeline: GPUComputePipeline,
  inputData: ArrayBuffer,
  pointCount: number,
) {
  return computePathData(device, pipeline, inputData, pointCount, 15, 16, pointCount * 16);
}

export function computeKnitPositions(
  device: GPUDevice,
  pipeline: GPUComputePipeline,
  inputData: ArrayBuffer,
  nodeCount: number,
) {
  return computePathData(device, pipeline, inputData, nodeCount, 18, 19, nodeCount * 16);
}
