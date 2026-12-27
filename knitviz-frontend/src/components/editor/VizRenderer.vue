<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Move, RotateCcw, Rotate3d, Scale3d } from "@lucide/vue";
import { snapshotToGraph, type GraphSnapshot } from "@/knitgraph/snapshot";
import { PatternViz3D } from "@/knitgraph/3d/viz";
import { frontViewFrameOptions, PreviewOrbit } from "@/three/previewOrbit";
import { applyPreviewEnvironment, createPreviewFloor } from "@/three/previewFloor";
import type { VizRendererStage } from "@/three/vizRendererStage";
import type { VizStatus } from "@/components/editor/editor.types";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";

const initialStatus: VizStatus = {
  isLoading: false,
  isReady: false,
  isRunning: false,
  step: 0,
  accDelta: 0,
};

const HUMAN_REFERENCE_WIDTH = 12;

type TransformSnapshot = {
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
};

type ViewSnapshot = {
  position: THREE.Vector3;
  target: THREE.Vector3;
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

const props = withDefaults(
  defineProps<{
    showHumanTarget?: boolean;
    gizmosVisible?: boolean;
  }>(),
  { showHumanTarget: false, gizmosVisible: true },
);

const emit = defineEmits<{
  (e: "status", payload: VizStatus): void;
  (e: "viz-ready", payload: PatternViz3D): void;
  (e: "error", payload: string): void;
  (e: "viewport-change"): void;
}>();

const { t } = useI18n();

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

const hasWebGpu = () => typeof navigator !== "undefined" && Boolean((navigator as Navigator & { gpu?: unknown }).gpu);

const containerRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const hostId = `pattern_viz_${Math.random().toString(36).slice(2, 9)}`;
const resizeObserver = ref<ResizeObserver | null>(null);
const isMounted = ref(false);
const viz = shallowRef<PatternViz3D | null>(null);
const simulationFrameId = ref<number | null>(null);
const simulationRunning = ref(false);
const simulationStepCount = ref(0);
const webGpuUnavailable = ref(false);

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
// Set while a gizmo drag is in progress and for the click event that immediately follows it.
let transformInteraction = false;
// User-applied transforms survive live pattern rebuilds until explicitly reset.
let userKnitTransform: TransformSnapshot | null = null;
let userHumanTransformed = false;
// Camera is auto-framed only on the first render of a run, on target toggles and on explicit resets.
let hasFramedPreview = false;
let waitingForHost = false;

const gizmoTarget = ref<"human" | "knit">("knit");
const gizmoMode = ref<"translate" | "rotate" | "scale">("translate");
const gizmoTargets = computed(() => [
  { value: "knit" as const, label: t("preview.targetKnit") },
  { value: "human" as const, label: t("preview.targetHuman") },
]);
const gizmoModes = computed(() => [
  { value: "translate" as const, label: t("gizmo.move"), icon: Move },
  { value: "rotate" as const, label: t("gizmo.rotate"), icon: Rotate3d },
  { value: "scale" as const, label: t("gizmo.scale"), icon: Scale3d },
]);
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

const renderStage = () => sharedStage?.render();

const notifyViewportChange = () => {
  renderStage();
  emit("viewport-change");
};

const saveView = (): ViewSnapshot | null =>
  sharedStage
    ? { position: sharedStage.camera.position.clone(), target: sharedStage.controls.target.clone() }
    : null;

const restoreView = (view: ViewSnapshot) => {
  if (!sharedStage) return;
  sharedStage.camera.position.copy(view.position);
  sharedStage.controls.target.copy(view.target);
  sharedStage.controls.update();
  sharedStage.setViewDistance(view.position.distanceTo(view.target));
  sharedStage.render();
};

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
  props.showHumanTarget && gizmoTarget.value === "human" ? humanTransformRoot : knitTransformRoot;

const hasTransformTarget = ref(false);

const updateTransformTarget = () => {
  if (!transformControls) return;
  const target = selectedTransformTarget();
  if (target) transformControls.attach(target);
  else transformControls.detach();
  hasTransformTarget.value = Boolean(target);
  transformControls.setSpace("world");
  transformControls.setMode(gizmoMode.value);
  renderStage();
};

const detachKnitTransformRoot = () => {
  if (transformControls?.object === knitTransformRoot) transformControls.detach();
  viz.value?.contentRoot.removeFromParent();
  knitTransformRoot?.removeFromParent();
  knitTransformRoot = null;
  hasTransformTarget.value = false;
};

const resetSelectedTransform = () => {
  if (props.showHumanTarget && gizmoTarget.value === "human") {
    userHumanTransformed = false;
    if (humanTransformRoot && humanBaseTransform) restoreTransform(humanTransformRoot, humanBaseTransform);
  } else if (knitTransformRoot && knitBaseTransform) {
    userKnitTransform = null;
    restoreTransform(knitTransformRoot, knitBaseTransform);
    const contentRoot = viz.value?.contentRoot;
    if (contentRoot && knitContentBaseTransform) restoreTransform(contentRoot, knitContentBaseTransform);
  }
  notifyViewportChange();
};

const panPreview = (horizontal: number, vertical: number) => {
  sharedStage?.controls.orbit(horizontal, vertical);
  notifyViewportChange();
};

const rememberUserTransform = () => {
  const target = transformControls?.object;
  if (!target) return;
  if (target === knitTransformRoot) userKnitTransform = snapshotTransform(target);
  else if (target === humanTransformRoot) userHumanTransformed = true;
};

const keepTransformAboveFloor = () => {
  const target = transformControls?.object;
  if (target && gizmoMode.value === "translate") {
    target.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(target);
    const floorHeight = sharedStage?.floor.group.position.y ?? 0;
    if (!bounds.isEmpty() && bounds.min.y < floorHeight) {
      target.position.y += floorHeight - bounds.min.y;
      target.updateMatrixWorld(true);
    }
  }
  rememberUserTransform();
  renderStage();
};

const centerKnitTransform = (currentViz: PatternViz3D) => {
  if (!sharedStage) return;
  detachKnitTransformRoot();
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
  contentRoot.removeFromParent();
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
  const alignedHuman = new THREE.Vector3(knitCenter.x, humanY, knitCenter.z);
  if (!userHumanTransformed) {
    humanTransformRoot.position.copy(alignedHuman);
    humanTransformRoot.rotation.set(0, 0, 0);
    humanTransformRoot.scale.set(1, 1, 1);
    humanTransformRoot.updateMatrixWorld(true);
  }

  // A short, even round tube reads as a collar: lift it to the bust's neck height.
  const rowLengths = currentViz.graph.getNodes().filter(n => n.start_of_row).map(n => currentViz.graph.row(n).round.length);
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

  humanBaseTransform = {
    position: alignedHuman,
    rotation: new THREE.Euler(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
  };
  humanTargetNeedsKnitAlignment = false;
  return true;
};

const applyUserKnitTransform = () => {
  if (knitTransformRoot && userKnitTransform) restoreTransform(knitTransformRoot, userKnitTransform);
};

const framePreviewContents = () => {
  if (!sharedStage || !viz.value) return;

  const bounds = viz.value.graphBounds();
  if (humanTransformRoot?.visible) {
    humanTransformRoot.updateMatrixWorld(true);
    bounds.union(new THREE.Box3().setFromObject(humanTransformRoot));
  }
  if (!bounds.isEmpty()) sharedStage.frame(bounds, frontViewFrameOptions());
  hasFramedPreview = true;
};

const resetView = () => {
  framePreviewContents();
  emit("viewport-change");
};

const setCanvasVisible = (isVisible: boolean) => {
  isCanvasVisible.value = isVisible;
  if (isVisible) {
    void nextTick(() => {
      sharedStage?.resize();
      renderStage();
    });
  }
};

const setGizmosVisible = (visible: boolean) => {
  if (transformControls) {
    transformControls.enabled = visible;
    transformControls.getHelper().visible = visible;
  }
  renderStage();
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
      if (viz.value?.highlighted_node) viz.value.updateLabels();
      emit("viewport-change");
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
      if (viz.value?.highlighted_node) viz.value.updateLabels();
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
  if (props.showHumanTarget && viz.value && !humanTarget && !humanLoadPromise) {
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
        humanTargetNeedsKnitAlignment = true;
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
  if (humanTargetNeedsKnitAlignment && alignHumanTargetToKnit()) applyUserKnitTransform();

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

const createTransformControls = (stage: VizRendererStage) => {
  const controls = new TransformControls(stage.camera, stage.canvas);
  controls.setSize(0.8);
  const gizmoHelper = controls.getHelper();
  gizmoHelper.name = "transform-gizmo";
  gizmoHelper.visible = props.gizmosVisible;
  stage.scene.add(gizmoHelper);
  controls.enabled = props.gizmosVisible;
  controls.addEventListener("dragging-changed", (event) => {
    const dragging = Boolean(event.value);
    stage.controls.enabled = !dragging && !(viz.value?.isDrawingMode ?? false);
    if (dragging) {
      transformInteraction = true;
    } else {
      // The browser fires `click` right after `pointerup`; keep the guard up until it has been handled.
      window.setTimeout(() => (transformInteraction = false), 0);
    }
  });
  controls.addEventListener("objectChange", keepTransformAboveFloor);
  controls.addEventListener("change", notifyViewportChange);
  return controls;
};

onMounted(() => {
  isMounted.value = true;

  if (!containerRef.value) {
    return;
  }

  if (!hasWebGpu()) {
    webGpuUnavailable.value = true;
    emitStatus();
    return;
  }

  sharedStage = createSharedStage();
  if (!sharedStage) {
    emitError("Preview failed", "VizRenderer could not create its shared 3D stage");
    return;
  }
  transformControls = createTransformControls(sharedStage);

  resizeObserver.value = new ResizeObserver(() => {
    if (viz.value) {
      viz.value.resize();
      emit("viewport-change");
    } else if (waitingForHost && currentRunSnapshot.value && isHostReady()) {
      startRun(currentRunSnapshot.value);
    } else {
      sharedStage?.resize();
    }
  });

  resizeObserver.value.observe(containerRef.value);
  emitStatus();

  if (pendingSnapshot.value) {
    const queued = pendingSnapshot.value;
    pendingSnapshot.value = null;
    startRun(queued);
  }
});

const disposeViz = () => {
  stopSimulationLoop();
  detachKnitTransformRoot();
  if (viz.value) {
    viz.value.dispose();
    viz.value = null;
  }
};

const startRun = (snapshot: GraphSnapshot) => {
  if (webGpuUnavailable.value) {
    setStatus(cloneInitialStatus());
    return;
  }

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
  waitingForHost = false;
  const currentRunId = runId.value;
  currentRunSnapshot.value = cloneSnapshot(snapshot);
  const preservedView = hasFramedPreview ? saveView() : null;
  disposeViz();

  setStatusLoading();

  const currentSnapshot = currentRunSnapshot.value;
  if (!currentSnapshot) {
    setStatus(cloneInitialStatus());
    return;
  }
  void createRenderer(currentSnapshot, currentRunId, preservedView)
    .then((isRendererReady) => {
      if (runId.value !== currentRunId) {
        return;
      }
      if (!isRendererReady) {
        setStatus(cloneInitialStatus());
        return;
      }
      setStatusReady();
    })
    .catch((error) => {
      if (runId.value !== currentRunId) {
        return;
      }
      console.error("Failed to create renderer:", error);
      setCanvasVisible(false);
      // navigator.gpu can exist without a usable adapter; show the same panel state as a missing API.
      if (/webgpu/i.test(toErrorMessage(error, ""))) webGpuUnavailable.value = true;
      emitError("Render failed", error);
      setStatus(cloneInitialStatus());
    });
};

const cancelRun = () => {
  if (!status.isLoading && !status.isReady) {
    return;
  }
  runId.value += 1;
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
  let stepInFlight = false;
  simulationRunning.value = true;
  simulationStepCount.value = status.step;

  setStatus({
    isRunning: true,
  });

  const tick = (now: number) => {
    if (!viz.value || !simulationRunning.value) {
      stopSimulationLoop();
      setStatus({
        isRunning: false,
      });
      return;
    }

    const elapsed = now - lastStepAt;
    if (elapsed >= normalizedTimeStepMs && !stepInFlight) {
      lastStepAt = now;
      stepInFlight = true;
      const steppedViz = viz.value;
      steppedViz
        .stepSim(physicsDelta)
        .then((accDeltaRaw) => {
          if (viz.value !== steppedViz || !simulationRunning.value) {
            return;
          }
          if (typeof accDeltaRaw !== "number" || !Number.isFinite(accDeltaRaw)) {
            throw new Error("Simulation produced an invalid physics state.");
          }
          simulationStepCount.value += 1;
          setStatus({
            isRunning: true,
            step: simulationStepCount.value,
            accDelta: accDeltaRaw,
          });
          emit("viewport-change");
        })
        .catch((error) => {
          if (viz.value !== steppedViz) {
            return;
          }
          console.error("Simulation step failed:", error);
          emitError("Simulation failed", error);
          stopSimulationLoop();
          setStatus({
            isRunning: false,
          });
        })
        .finally(() => {
          stepInFlight = false;
        });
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

const setStatus = (patch: Partial<VizStatus>) => {
  Object.assign(status, patch);
  emitStatus();
};

const setStatusLoading = () => {
  setStatus({
    ...cloneInitialStatus(),
    isLoading: true,
  });
};

const setStatusReady = () => {
  setStatus({
    ...cloneInitialStatus(),
    isReady: true,
  });
};

const cloneSnapshot = (snapshot: GraphSnapshot) => {
  return JSON.parse(JSON.stringify(snapshot)) as GraphSnapshot;
};

const clearRunState = (clearSnapshot = true) => {
  disposeViz();
  hasFramedPreview = false;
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

const createRenderer = async (snapshot: GraphSnapshot, startedRunId: number, preservedView: ViewSnapshot | null) => {
  if (!(await waitForHostToStart())) {
    waitingForHost = true;
    return false;
  }
  if (!canvasRef.value || !sharedStage || runId.value !== startedRunId) {
    return false;
  }
  const stage = sharedStage;

  setCanvasVisible(true);
  const graph = snapshotToGraph(snapshot);
  const nextViz = new PatternViz3D(`#${hostId}`, graph, {
    stage,
    deferCompute: true,
  });
  try {
    await nextViz.computeKnits();
    if (runId.value !== startedRunId) {
      nextViz.dispose();
      return false;
    }
    nextViz.resize();
    nextViz.clickGuard = () =>
      transformInteraction || Boolean(transformControls?.dragging) || (transformControls?.enabled === true && transformControls.axis !== null);
    viz.value = nextViz;
    centerKnitTransform(nextViz);
    applyUserKnitTransform();
    humanTargetNeedsKnitAlignment = true;
    syncHumanTarget();
    if (humanLoadPromise) await humanLoadPromise;
    if (viz.value !== nextViz) return false;
    if (preservedView) restoreView(preservedView);
    else framePreviewContents();
  } catch (error) {
    if (viz.value === nextViz) {
      disposeViz();
    } else {
      nextViz.dispose();
    }
    throw error;
  }
  emit("viz-ready", nextViz);
  return true;
};

watch(
  () => props.showHumanTarget,
  async () => {
    syncHumanTarget();
    if (humanLoadPromise) await humanLoadPromise;
    framePreviewContents();
    emit("viewport-change");
  },
  { flush: "post" },
);

watch(() => props.gizmosVisible, setGizmosVisible);

watch([gizmoTarget, gizmoMode], updateTransformTarget);

onBeforeUnmount(() => {
  isMounted.value = false;
  if (resizeObserver.value) {
    resizeObserver.value.disconnect();
    resizeObserver.value = null;
  }
  stopSimulationLoop();
  disposeHumanTarget();
  cancelRun();
  disposeViz();
  disposeSharedStage();
});

defineExpose({
  startRun,
  cancelRun,
  toggleRun,
  startSimulation,
  stopSimulation,
  toggleSimulation,
  resetView,
  getStatus: () => status,
  getViz: () => viz.value,
});
</script>

<template>
  <div class="viz-renderer @container rounded-md" ref="containerRef">
    <div :id="hostId" class="viz-host">
      <canvas ref="canvasRef" class="shared-viz-canvas" :class="{ hidden: !isCanvasVisible }"></canvas>
    </div>
    <div
      v-if="webGpuUnavailable"
      role="status"
      aria-live="polite"
      class="absolute inset-0 z-5 flex flex-col items-center justify-center gap-1.5 bg-muted/40 p-6 text-center"
    >
      <span class="text-sm font-medium text-foreground">{{ t("preview.webgpuUnavailableTitle") }}</span>
      <span class="max-w-sm text-xs text-muted-foreground">{{ t("preview.webgpuUnavailableHint") }}</span>
    </div>
    <div
      v-if="isCanvasVisible"
      class="pointer-events-none absolute inset-x-2 bottom-2 z-4 flex items-end justify-between gap-2"
      :aria-label="t('gizmo.toolbar')"
    >
      <div
        class="pointer-events-auto grid shrink-0 grid-cols-3 grid-rows-3 gap-0.5 rounded-xl border border-border/80 bg-background/90 p-1 shadow-sm backdrop-blur-sm"
        role="group"
        :aria-label="t('gizmo.pan')"
      >
        <span></span>
        <Button size="icon-xs" variant="ghost" :aria-label="t('gizmo.panUp')" :title="t('gizmo.panUp')" @click="panPreview(0, 1)"><ChevronUp /></Button>
        <span></span>
        <Button size="icon-xs" variant="ghost" :aria-label="t('gizmo.panLeft')" :title="t('gizmo.panLeft')" @click="panPreview(-1, 0)"><ChevronLeft /></Button>
        <span class="size-1.5 place-self-center rounded-full bg-border" aria-hidden="true"></span>
        <Button size="icon-xs" variant="ghost" :aria-label="t('gizmo.panRight')" :title="t('gizmo.panRight')" @click="panPreview(1, 0)"><ChevronRight /></Button>
        <span></span>
        <Button size="icon-xs" variant="ghost" :aria-label="t('gizmo.panDown')" :title="t('gizmo.panDown')" @click="panPreview(0, -1)"><ChevronDown /></Button>
        <span></span>
      </div>
      <div
        v-if="gizmosVisible"
        class="pointer-events-auto ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1 rounded-xl border border-border/80 bg-background/90 p-1 shadow-sm backdrop-blur-sm"
      >
        <div v-if="showHumanTarget" class="flex items-center gap-1 border-e pe-1" role="group" :aria-label="t('gizmo.object')">
          <Button
            v-for="target in gizmoTargets"
            :key="target.value"
            size="xs"
            :variant="gizmoTarget === target.value ? 'secondary' : 'ghost'"
            :aria-pressed="gizmoTarget === target.value"
            @click="gizmoTarget = target.value"
          >
            {{ target.label }}
          </Button>
        </div>
        <Button
          v-for="mode in gizmoModes"
          :key="mode.value"
          size="xs"
          :variant="gizmoMode === mode.value ? 'secondary' : 'ghost'"
          :aria-pressed="gizmoMode === mode.value"
          :title="mode.label"
          @click="gizmoMode = mode.value"
        >
          <component :is="mode.icon" />
          <span class="hidden @md:inline">{{ mode.label }}</span>
        </Button>
        <Button size="xs" variant="outline" :disabled="!hasTransformTarget" @click="resetSelectedTransform">
          <RotateCcw />
          <span class="hidden @sm:inline">{{ t("gizmo.resetTransform") }}</span>
        </Button>
      </div>
    </div>
    <div v-if="status.isLoading" role="status" aria-live="polite" class="viz-loading">
      <div class="spinner" aria-hidden="true"></div>
      <span class="text-xs text-muted-foreground">{{ t("preview.preparingGraph") }}</span>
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
  overflow: hidden;
}

.viz-host {
  position: relative;
  flex: 1;
  width: 100%;
  min-height: 0;
}

.shared-viz-canvas {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--color-background-soft);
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

@media (prefers-reduced-motion: reduce) {
  .spinner {
    animation: none;
  }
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
