<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import * as THREE from "three";
import type { VizStatus } from "@/components/editor/editor.types";
import { snapshotToGraph, type GraphSnapshot } from "@/knitgraph/snapshot";
import { PatternViz3D } from "@/knitgraph/3d/viz";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { frontViewFrameOptions, PreviewOrbit } from "@/three/previewOrbit";
import { applyPreviewEnvironment, createPreviewFloor } from "@/three/previewFloor";
import type { VizRendererStage } from "@/three/vizRendererStage";

const initialStatus: VizStatus = {
  isLoading: false,
  isReady: false,
  isRunning: false,
  isCancelling: false,
  step: 0,
  accDelta: 0,
};

const CANCEL_TIMEOUT_MS = 800;
const HUMAN_REFERENCE_WIDTH = 12;

type TransformSnapshot = {
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
};

const snapshotTransform = (object: THREE.Object3D): TransformSnapshot => ({
  position: object.position.clone(),
  rotation: object.rotation.clone(),
  scale: object.scale.clone(),
});

const restoreTransform = (object: THREE.Object3D, snapshot: TransformSnapshot) => {
  object.position.copy(snapshot.position);
  object.rotation.copy(snapshot.rotation);
  object.scale.copy(snapshot.scale);
  object.updateMatrixWorld(true);
};

const props = defineProps<{
  showHumanTarget?: boolean;
}>();

const emit = defineEmits<{
  (e: "status", payload: VizStatus): void;
  (e: "viz-ready", payload: PatternViz3D): void;
  (e: "error", payload: string): void;
}>();

const toErrorMessage = (error: unknown, fallback: string) => {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  if (typeof error === "string" && error.length > 0) {
    return error;
  }

  return fallback;
};

const emitError = (context: string, error: unknown) => {
  const reason = toErrorMessage(error, "Unknown error");
  emit("error", `${context}: ${reason}`);
};

const containerRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const hostId = `pattern_viz_${Math.random().toString(36).slice(2, 9)}`;
const resizeObserver = ref<ResizeObserver | null>(null);
const isMounted = ref(false);
const viz = shallowRef<PatternViz3D | null>(null);
const cancelTimeoutId = ref<number | null>(null);
const simulationFrameId = ref<number | null>(null);
const simulationRunning = ref(false);
const simulationStepCount = ref(0);

let sharedStage: VizRendererStage | null = null;
let humanTarget: THREE.Object3D | null = null;
let humanTransformRoot: THREE.Group | null = null;
let humanTargetMaterial: THREE.MeshStandardMaterial | null = null;
let knitTransformRoot: THREE.Group | null = null;
let knitBaseTransform: TransformSnapshot | null = null;
let knitContentBaseTransform: TransformSnapshot | null = null;
let humanBaseTransform: TransformSnapshot | null = null;
let humanTargetNeedsKnitAlignment = true;
let humanLoadPromise: Promise<void> | null = null;
const humanModelCenter = new THREE.Vector3();
let humanModelWidth = 0;
let humanModelHeight = 0;
let transformControls: TransformControls | null = null;
const gizmosVisible = ref(true);
const gizmoTarget = ref<"human" | "knit">("knit");
const gizmoMode = ref<"translate" | "rotate" | "scale">("translate");
const gizmoTargets = [
  { value: "knit", label: "Knitted pattern" },
  { value: "human", label: "Human bust" },
] as const;
const gizmoModes = [
  { value: "translate", label: "Move" },
  { value: "rotate", label: "Rotate" },
  { value: "scale", label: "Scale" },
] as const;
const isCanvasVisible = ref(false);

const runId = ref(0);
const currentRunSnapshot = shallowRef<GraphSnapshot | null>(null);
const pendingSnapshot = shallowRef<GraphSnapshot | null>(null);

const status = reactive<VizStatus>({ ...initialStatus });

const stopSimulationLoop = () => {
  simulationRunning.value = false;
  if (simulationFrameId.value !== null) {
    window.cancelAnimationFrame(simulationFrameId.value);
    simulationFrameId.value = null;
  }
};

const cloneInitialStatus = (): VizStatus => ({ ...initialStatus });

const disposeHumanTarget = () => {
  if (humanTarget) {
    sharedStage?.scene.remove(humanTransformRoot ?? humanTarget);
    humanTarget.traverse((child) => {
      if (child instanceof THREE.Mesh) child.geometry.dispose();
    });
    humanTarget = null;
  }
  humanTransformRoot = null;
  humanTargetMaterial?.dispose();
  humanTargetMaterial = null;
};

const selectedTransformTarget = () =>
  gizmoTarget.value === "human" ? humanTransformRoot : knitTransformRoot;

const updateTransformTarget = () => {
  if (!transformControls) return;
  const target = props.showHumanTarget ? selectedTransformTarget() : knitTransformRoot;
  if (target) transformControls.attach(target);
  else transformControls.detach();
  transformControls.enabled = gizmosVisible.value;
  transformControls.getHelper().visible = gizmosVisible.value;
  transformControls.setSpace("world");
  transformControls.setMode(gizmoMode.value);
  sharedStage?.render();
};

const resetSelectedTransform = () => {
  if (props.showHumanTarget && gizmoTarget.value === "human") {
    if (humanTransformRoot && humanBaseTransform) restoreTransform(humanTransformRoot, humanBaseTransform);
  } else if (knitTransformRoot && knitBaseTransform) {
    restoreTransform(knitTransformRoot, knitBaseTransform);
    const contentRoot = viz.value?.contentRoot;
    if (contentRoot && knitContentBaseTransform) restoreTransform(contentRoot, knitContentBaseTransform);
  }
  sharedStage?.render();
};

const panPreview = (horizontal: number, vertical: number) => {
  sharedStage?.controls.panScreen(horizontal, vertical);
};

const keepTransformAboveFloor = () => {
  if (gizmoMode.value !== "translate") {
    sharedStage?.render();
    return;
  }
  const target = transformControls?.object;
  if (!target) return;
  target.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(target);
  const floorHeight = sharedStage?.floor.group.position.y ?? 0;
  if (!bounds.isEmpty() && bounds.min.y < floorHeight) {
    target.position.y += floorHeight - bounds.min.y;
    target.updateMatrixWorld(true);
  }
  sharedStage?.render();
};

const centerKnitTransform = (currentViz: PatternViz3D) => {
  if (!sharedStage) return;
  humanTargetNeedsKnitAlignment = true;
  if (knitTransformRoot) sharedStage.scene.remove(knitTransformRoot);
  const contentRoot = currentViz.contentRoot;
  contentRoot.position.set(0, 0, 0);
  contentRoot.updateMatrixWorld(true);
  const bounds = new THREE.Box3();
  for (const node of Object.values(currentViz.graph.nodes)) {
    const point = node.position.clone().applyMatrix4(contentRoot.matrixWorld);
    if (Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)) {
      bounds.expandByPoint(point);
    }
  }
  if (bounds.isEmpty()) return;
  const center = bounds.getCenter(new THREE.Vector3());
  sharedStage.scene.remove(contentRoot);
  knitTransformRoot = new THREE.Group();
  knitTransformRoot.name = "knit-pattern-transform";
  knitTransformRoot.position.copy(center);
  contentRoot.position.copy(center).negate();
  knitTransformRoot.add(contentRoot);
  sharedStage.scene.add(knitTransformRoot);
  knitBaseTransform = snapshotTransform(knitTransformRoot);
  knitContentBaseTransform = snapshotTransform(contentRoot);
};

const alignHumanTargetToKnit = () => {
  const currentViz = viz.value;
  if (!currentViz || !humanTarget || !humanTransformRoot || !knitTransformRoot) return false;

  knitTransformRoot.updateMatrixWorld(true);
  currentViz.contentRoot.updateMatrixWorld(true);
  const knitBounds = currentViz.graphBounds();
  if (knitBounds.isEmpty()) return false;

  const knitSize = knitBounds.getSize(new THREE.Vector3());
  const knitWidth = Math.max(knitSize.x, knitSize.z);
  if (humanModelWidth < 1e-6 || knitWidth < 1e-6) return false;

  const scale = HUMAN_REFERENCE_WIDTH / humanModelWidth;
  humanTarget.scale.setScalar(scale);
  humanTarget.position.copy(humanModelCenter).multiplyScalar(-scale);
  const knitCenter = knitBounds.getCenter(new THREE.Vector3());
  const floorY = sharedStage?.floor.group.position.y ?? knitBounds.min.y;
  const humanY = floorY + (humanModelHeight * scale) / 2;
  humanTransformRoot.position.set(knitCenter.x, humanY, knitCenter.z);
  humanTransformRoot.rotation.set(0, 0, 0);
  humanTransformRoot.scale.set(1, 1, 1);
  humanTransformRoot.updateMatrixWorld(true);

  const rowLengths = currentViz.graph.row_length_list;
  const isShortTube =
    currentViz.graph.round &&
    rowLengths.length >= 3 &&
    rowLengths.length <= 8 &&
    Math.max(...rowLengths) - Math.min(...rowLengths) <= 1;
  if (isShortTube) {
    const neckCenterY = floorY + humanModelHeight * scale * 0.74;
    knitTransformRoot.position.y += neckCenterY - knitCenter.y;
    knitTransformRoot.updateMatrixWorld(true);
    knitBaseTransform = snapshotTransform(knitTransformRoot);
  }

  humanBaseTransform = snapshotTransform(humanTransformRoot);
  humanTargetNeedsKnitAlignment = false;
  return true;
};

const framePreviewContents = () => {
  if (!sharedStage || !viz.value) return;

  const bounds = viz.value.graphBounds();
  if (humanTransformRoot) {
    humanTransformRoot.updateMatrixWorld(true);
    bounds.union(new THREE.Box3().setFromObject(humanTransformRoot));
  }
  if (!bounds.isEmpty()) sharedStage.frame(bounds, frontViewFrameOptions());
};

const setCanvasVisible = (isVisible: boolean) => {
  isCanvasVisible.value = isVisible;
  if (isVisible) {
    void nextTick(() => sharedStage?.render());
  }
};

const setGizmosVisible = (visible: boolean) => {
  gizmosVisible.value = visible;
  if (transformControls) {
    transformControls.enabled = visible;
    transformControls.getHelper().visible = visible;
  }
  sharedStage?.render();
};

const emitStatus = () => {
  emit("status", { ...status });
};

const createSharedStage = (): VizRendererStage | null => {
  const canvas = canvasRef.value;
  const host = canvas?.parentElement;
  if (!canvas || !host) return null;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setClearAlpha(0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1500);
  camera.position.set(0, 8, -22);
  const floor = createPreviewFloor();
  scene.add(floor.group);
  applyPreviewEnvironment(scene, 22);

  scene.add(new THREE.AmbientLight(0xffffff, 0.42));
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb0bcc4, 0.9));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
  keyLight.position.set(-12, 24, -18);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  Object.assign(keyLight.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 100 });
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xdfe8ff, 0.55);
  fillLight.position.set(18, 12, 16);
  scene.add(fillLight);

  let orbitRef: PreviewOrbit | null = null;
  const controls = new PreviewOrbit(camera, canvas, {
    target: new THREE.Vector3(0, 3, 0),
    minDistance: 1,
    maxDistance: 650,
    onChange: () => {
      if (orbitRef) {
        applyPreviewEnvironment(scene, camera.position.distanceTo(orbitRef.target));
      }
      renderer.render(scene, camera);
    },
  });
  orbitRef = controls;

  const stage: VizRendererStage = {
    canvas,
    renderer,
    scene,
    camera,
    controls,
    floor,
    resize() {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
    },
    render() {
      renderer.render(scene, camera);
    },
    frame(bounds, options = {}) {
      controls.frame(bounds, options);
      this.setViewDistance(camera.position.distanceTo(controls.target));
      renderer.render(scene, camera);
    },
    setFloorPosition(x, y, z) {
      floor.group.position.set(x, y, z);
    },
    setViewDistance(distance) {
      applyPreviewEnvironment(scene, distance);
    },
  };
  stage.resize();
  return stage;
};

const syncHumanTarget = () => {
  if (!sharedStage) return;
  if (viz.value && !humanTarget && !humanLoadPromise) {
    humanTargetMaterial = new THREE.MeshStandardMaterial({
      color: 0x71858b,
      roughness: 0.65,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const material = humanTargetMaterial;
    humanLoadPromise = new OBJLoader()
      .loadAsync(`${import.meta.env.BASE_URL}models/human-bust.obj`)
      .then((model) => {
        if (!sharedStage || humanTargetMaterial !== material) {
          model.traverse((child) => {
            if (child instanceof THREE.Mesh) child.geometry.dispose();
          });
          return;
        }
        model.name = "androgynous-human-bust";
        model.updateMatrixWorld(true);
        model.traverse((child) => {
          if (child instanceof THREE.Mesh) child.material = material;
        });
        const bounds = new THREE.Box3().setFromObject(model);
        humanModelCenter.copy(bounds.getCenter(new THREE.Vector3()));
        const size = bounds.getSize(new THREE.Vector3());
        humanModelWidth = Math.max(size.x, size.z);
        humanModelHeight = size.y;
        humanTarget = model;
        humanTransformRoot = new THREE.Group();
        humanTransformRoot.name = "human-bust-transform";
        humanTransformRoot.position.copy(humanModelCenter);
        humanTarget.position.copy(humanModelCenter).negate();
        humanTransformRoot.add(humanTarget);
        sharedStage.scene.add(humanTransformRoot);
        syncHumanTarget();
      })
      .catch((error: unknown) => {
        if (humanTargetMaterial === material) {
          material.dispose();
          humanTargetMaterial = null;
        }
        emitError("Human preview failed to load", error);
      })
      .finally(() => {
        humanLoadPromise = null;
      });
  }
  const showHuman = Boolean(props.showHumanTarget && viz.value);
  if (humanTransformRoot) humanTransformRoot.visible = showHuman;
  if (humanTarget) humanTarget.visible = true;
  if (humanTargetNeedsKnitAlignment) alignHumanTargetToKnit();

  setCanvasVisible(Boolean(viz.value));
  updateTransformTarget();
};

const disposeSharedStage = () => {
  if (!sharedStage) return;
  if (transformControls) {
    transformControls.detach();
    transformControls.dispose();
    transformControls = null;
  }
  sharedStage.controls.dispose();
  sharedStage.scene.remove(sharedStage.floor.group);
  sharedStage.floor.dispose();
  sharedStage.scene.clear();
  sharedStage.renderer.setAnimationLoop(null);
  sharedStage.renderer.dispose();
  sharedStage = null;
};

onMounted(() => {
  isMounted.value = true;

  if (!containerRef.value) {
    return;
  }

  sharedStage = createSharedStage();
  if (!sharedStage) {
    emitError("Preview failed", "VizRenderer could not create its shared 3D stage");
    return;
  }
  transformControls = new TransformControls(sharedStage.camera, sharedStage.canvas);
  transformControls.setSize(0.8);
  const gizmoHelper = transformControls.getHelper();
  gizmoHelper.visible = gizmosVisible.value;
  sharedStage.scene.add(gizmoHelper);
  transformControls.enabled = gizmosVisible.value;
  transformControls.addEventListener("dragging-changed", (event) => {
    if (sharedStage) sharedStage.controls.enabled = !event.value;
  });
  transformControls.addEventListener("objectChange", keepTransformAboveFloor);
  transformControls.addEventListener("change", () => sharedStage?.render());
  syncHumanTarget();

  resizeObserver.value = new ResizeObserver(() => {
    sharedStage?.resize();
  });

  resizeObserver.value.observe(containerRef.value);
  emitStatus();

  if (pendingSnapshot.value) {
    const queued = pendingSnapshot.value;
    pendingSnapshot.value = null;
    startRun(queued);
  }
});

const startRun = (snapshot: GraphSnapshot) => {
  if (snapshot.nodes.length === 0) {
    setCanvasVisible(false);
    setStatus(cloneInitialStatus());
    return;
  }

  if (!isMounted.value) {
    pendingSnapshot.value = cloneSnapshot(snapshot);
    return;
  }

  runId.value += 1;
  const currentRunId = runId.value;
  currentRunSnapshot.value = cloneSnapshot(snapshot);
  setCanvasVisible(true);
  if (viz.value) {
    if (knitTransformRoot) sharedStage?.scene.remove(knitTransformRoot);
    knitTransformRoot = null;
    viz.value.dispose();
    viz.value = null;
  }

  setStatusLoading();

  const currentSnapshot = currentRunSnapshot.value;
  if (!currentSnapshot) {
    setStatus(cloneInitialStatus());
    return;
  }
  void createRendererWithoutWorker(currentSnapshot).then((isRendererReady) => {
    if (runId.value !== currentRunId) {
      return;
    }
    if (!isRendererReady) {
      setCanvasVisible(false);
      setStatus(cloneInitialStatus());
      return;
    }
    setStatusReady();
  }).catch((error) => {
    if (runId.value !== currentRunId) {
      return;
    }
    console.error("Failed to create renderer:", error);
    setCanvasVisible(false);
    emitError("Render failed", error);
    setStatus(cloneInitialStatus());
  });
};

const cancelRun = () => {
  if (!status.isLoading && !status.isReady) {
    return;
  }
  runId.value += 1;
  clearCancelTimeout();
  setStatus({
    isCancelling: true,
  });
  clearRunState();
};

const toggleRun = (snapshot: GraphSnapshot) => {
  if (status.isLoading || status.isReady) {
    cancelRun();
    return;
  }

  startRun(snapshot);
};

const startSimulation = (timeStep: number) => {
  if (!status.isReady || !viz.value || simulationRunning.value) {
    return;
  }

  stopSimulationLoop();

  const normalizedTimeStepMs = Number.isFinite(timeStep) && timeStep > 0 ? timeStep : 100;
  const physicsDelta = 0.1;
  let lastStepAt = performance.now();
  simulationRunning.value = true;
  simulationStepCount.value = status.step;

  setStatus({
    isRunning: true,
  });

  const tick = async (now: number) => {
    if (!viz.value || !simulationRunning.value) {
      stopSimulationLoop();
      setStatus({
        isRunning: false,
      });
      return;
    }

    const elapsed = now - lastStepAt;
    if (elapsed >= normalizedTimeStepMs) {
      lastStepAt = now;
      try {
        const accDeltaRaw = await viz.value.stepSim(physicsDelta);
        if (typeof accDeltaRaw !== "number" || !Number.isFinite(accDeltaRaw)) {
          throw new Error("Simulation produced an invalid physics state.");
        }
        simulationStepCount.value += 1;
        setStatus({
          isRunning: true,
          step: simulationStepCount.value,
          accDelta: accDeltaRaw,
        });
      } catch (error) {
        console.error("Simulation step failed:", error);
        emitError("Simulation failed", error);
        stopSimulationLoop();
        setStatus({
          isRunning: false,
        });
        return;
      }
    }

    simulationFrameId.value = window.requestAnimationFrame(tick);
  };

  simulationFrameId.value = window.requestAnimationFrame(tick);
};

const stopSimulation = () => {
  if (!status.isReady || !simulationRunning.value) {
    return;
  }
  stopSimulationLoop();
  setStatus({
    isRunning: false,
  });
};

const toggleSimulation = (timeStep: number) => {
  if (status.isRunning) {
    stopSimulation();
    return;
  }
  startSimulation(timeStep);
};

const clearCancelTimeout = () => {
  if (cancelTimeoutId.value === null) {
    return;
  }

  window.clearTimeout(cancelTimeoutId.value);
  cancelTimeoutId.value = null;
};

const setStatus = (patch: Partial<VizStatus>) => {
  Object.assign(status, patch);
  emitStatus();
};

const setStatusLoading = () => {
  clearCancelTimeout();
  setStatus({
    ...cloneInitialStatus(),
    isLoading: true,
  });
};

const setStatusReady = () => {
  clearCancelTimeout();
  setStatus({
    ...cloneInitialStatus(),
    isReady: true,
  });
};

const cloneSnapshot = (snapshot: GraphSnapshot) => {
  return JSON.parse(JSON.stringify(snapshot)) as GraphSnapshot;
};

const clearRunState = (clearSnapshot = true) => {
  clearCancelTimeout();
  stopSimulationLoop();
  if (knitTransformRoot) sharedStage?.scene.remove(knitTransformRoot);
  knitTransformRoot = null;
  if (viz.value) {
    viz.value.dispose();
    viz.value = null;
  }
  updateTransformTarget();
  setCanvasVisible(false);

  if (clearSnapshot) {
    currentRunSnapshot.value = null;
  }

  setStatus(cloneInitialStatus());
};

const isHostReady = () => {
  const host = document.getElementById(hostId);
  if (!host) {
    return false;
  }

  const bounds = host.getBoundingClientRect();
  return bounds.width > 0 && bounds.height > 0;
};

const waitForHostToStart = async () => {
  for (let i = 0; i < 8; i += 1) {
    if (isHostReady()) {
      return true;
    }

    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  }

  return false;
};

const createRendererWithoutWorker = async (snapshot: GraphSnapshot) => {
  if (!(await waitForHostToStart()) || !canvasRef.value || !sharedStage) {
    return false;
  }
  const stage = sharedStage;

  if (viz.value) {
    viz.value.dispose();
    viz.value = null;
  }
  const graph = snapshotToGraph(snapshot);
  const nextViz = new PatternViz3D(`#${hostId}`, graph, {
    stage,
    deferCompute: true,
  });
  try {
    await nextViz.computeKnits();
    nextViz.resize();
    viz.value = nextViz;
    centerKnitTransform(nextViz);
    humanTargetNeedsKnitAlignment = true;
    syncHumanTarget();
    if (humanLoadPromise) await humanLoadPromise;
    framePreviewContents();
  } catch (error) {
    nextViz.dispose();
    throw error;
  }
  emit("viz-ready", nextViz);
  return true;
};

watch(
  () => props.showHumanTarget,
  () => {
    syncHumanTarget();
    framePreviewContents();
  },
  { flush: "post" },
);

watch([gizmoTarget, gizmoMode], updateTransformTarget);

onBeforeUnmount(() => {
  isMounted.value = false;
  if (resizeObserver.value) {
    resizeObserver.value.disconnect();
    resizeObserver.value = null;
  }
  clearCancelTimeout();
  stopSimulationLoop();
  disposeHumanTarget();
  cancelRun();
  disposeSharedStage();
});

defineExpose({
  startRun,
  cancelRun,
  toggleRun,
  startSimulation,
  stopSimulation,
  toggleSimulation,
  setGizmosVisible,
  // No direct expose for dispose/resize; use viz.value methods if needed
  getStatus: () => status,
  getViz: () => viz.value,
});
</script>

<template>
  <div class="viz-renderer" ref="containerRef">
    <div :id="hostId" class="viz-host">
      <canvas ref="canvasRef" class="shared-viz-canvas" :class="{ hidden: !isCanvasVisible }"></canvas>
    </div>
    <div class="gizmo-toolbar" v-if="isCanvasVisible" aria-label="Preview controls">
      <div class="gizmo-toolbar-main" v-if="gizmosVisible">
        <div v-if="showHumanTarget" class="gizmo-target" role="group" aria-label="Object to transform">
          <button
            v-for="target in gizmoTargets"
            :key="target.value"
            type="button"
            :class="{ active: gizmoTarget === target.value }"
            :aria-pressed="gizmoTarget === target.value"
            @click="gizmoTarget = target.value"
          >
            {{ target.label }}
          </button>
        </div>
        <button
          v-for="mode in gizmoModes"
          :key="mode.value"
          type="button"
          :class="{ active: gizmoMode === mode.value }"
          :aria-pressed="gizmoMode === mode.value"
          @click="gizmoMode = mode.value"
        >
          {{ mode.label }}
        </button>
        <button type="button" :disabled="!selectedTransformTarget()" @click="resetSelectedTransform">
          Reset Transform
        </button>
      </div>
      <div class="camera-pad" role="group" aria-label="Pan camera view">
        <span></span>
        <button type="button" aria-label="Pan view up" title="Pan view up" @click="panPreview(0, 1)">▲</button>
        <span></span>
        <button type="button" aria-label="Pan view left" title="Pan view left" @click="panPreview(-1, 0)">◀</button>
        <span class="camera-pad-center" aria-hidden="true"></span>
        <button type="button" aria-label="Pan view right" title="Pan view right" @click="panPreview(1, 0)">▶</button>
        <span></span>
        <button type="button" aria-label="Pan view down" title="Pan view down" @click="panPreview(0, -1)">▼</button>
        <span></span>
      </div>
    </div>
    <div class="viz-loading" v-if="status.isLoading || status.isCancelling">
      <div class="spinner"></div>
      <span>{{ status.isCancelling ? "Cancelling..." : "Preparing graph..." }}</span>
    </div>
  </div>
</template>

<style scoped lang="scss">
.viz-renderer {
  position: relative;
  width: 100%;
  flex: 1;
  min-height: 300px;
  display: flex;
  flex-direction: column;
  border: var(--border-container);
  padding-right: 1px;
  overflow: hidden;
}

.viz-host {
  position: relative;
  flex: 1;
  width: 100%;
  min-height: 0;
}

.gizmo-toolbar {
  position: absolute;
  inset: 0;
  z-index: 4;
  pointer-events: none;
}

.gizmo-toolbar-main {
  position: absolute;
  right: 0.7rem;
  bottom: 0.7rem;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.35rem;
  max-width: calc(100% - 6rem);
  padding: 0.4rem;
  border: 1px solid var(--color-border);
  border-radius: 0.35rem;
  background: rgb(255 255 255 / 92%);
  box-shadow: 0 1px 5px rgb(0 0 0 / 12%);
  pointer-events: auto;
}

.gizmo-toolbar button,
.gizmo-target button {
  min-height: 2rem;
  padding: 0.25rem 0.55rem;
  border: 1px solid var(--color-border);
  border-radius: 0.25rem;
  background: var(--color-background);
  color: var(--color-text);
  cursor: pointer;
}

.gizmo-toolbar button.active {
  background: var(--color-background-mute);
  border-color: var(--color-heading);
}

.gizmo-target {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin-right: 0.2rem;
}

.camera-pad {
  position: absolute;
  left: 0.7rem;
  bottom: 0.7rem;
  display: grid;
  grid-template-columns: repeat(3, 2rem);
  grid-template-rows: repeat(3, 2rem);
  gap: 0.12rem;
  padding: 0.4rem;
  border: 1px solid var(--color-border);
  border-radius: 0.35rem;
  background: rgb(255 255 255 / 92%);
  box-shadow: 0 1px 5px rgb(0 0 0 / 12%);
  pointer-events: auto;
}

.camera-pad button {
  min-height: 0;
  padding: 0;
  font-size: 0.8rem;
  line-height: 1;
}

.camera-pad-center {
  align-self: center;
  justify-self: center;
  width: 0.35rem;
  height: 0.35rem;
  border-radius: 50%;
  background: var(--color-border);
}

.shared-viz-canvas {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--color-background-soft);
}

.hidden {
  display: none !important;
}

:deep(.threed_graph) {
  width: 100%;
  height: 100%;
}

:deep(.threed_graph canvas) {
  display: block;
  width: 100%;
  height: 100%;
}

.viz-loading {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.6rem;
  background: var(--color-background-soft);
  z-index: 5;
}

.spinner {
  width: 1.5rem;
  height: 1.5rem;
  border: 2px solid var(--color-border);
  border-top-color: var(--color-heading);
  border-radius: 50%;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>
