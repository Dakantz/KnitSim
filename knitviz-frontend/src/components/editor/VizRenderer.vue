<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Hand, Move, RotateCcw, Rotate3d, SlidersHorizontal } from "@lucide/vue";
import { bustProfile, Drape, type Swatch } from "@/knitgraph/3d/drape";
import { footCollider, sections } from "@/knitgraph/3d/foot";
import { defaultMaterial, maxFrameSeconds, physicsHz } from "../../../webgpu/knitsim/fabric";
import { snapshotToGraph, type GraphSnapshot } from "@/knitgraph/snapshot";
import { PatternViz3D } from "@/knitgraph/3d/viz";
import { frontViewFrameOptions, PreviewOrbit } from "@/three/previewOrbit";
import { applyPreviewEnvironment, createPreviewFloor } from "@/three/previewFloor";
import type { VizRendererStage } from "@/three/vizRendererStage";
import type { VizStatus } from "@/components/editor/editor.types";
import type { FitTarget } from "@/knitting/rowCounts";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";

const initialStatus: VizStatus = {
  isLoading: false,
  isReady: false,
  isRunning: false,
  isSettled: false,
  step: 0,
  accDelta: 0,
};

const swatch = ref<Swatch>({
  stitches: 22, rows: 28, diameter: 1.8, head: 55, cuff: 5, holdBrim: true, yarn: "merino",
  row: defaultMaterial.row, column: defaultMaterial.column,
  bend: defaultMaterial.bend, friction: defaultMaterial.friction,
});
const draft = reactive({ ...swatch.value });
let swatchApplied = false;
const settingsOpen = ref(false);
const grabbing = ref(false);
const handOverKnit = ref(false);
const holding = ref(false);
const fps = ref(0);
let profile: ReturnType<typeof bustProfile> | null = null;
const bustOrigin = new THREE.Vector3();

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
    target: FitTarget;
    gizmosVisible?: boolean;
  }>(),
  { gizmosVisible: true },
);
let renderedTarget: FitTarget = null;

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

const containerRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const hostId = `pattern_viz_${Math.random().toString(36).slice(2, 9)}`;
const resizeObserver = ref<ResizeObserver | null>(null);
const isMounted = ref(false);
const viz = shallowRef<PatternViz3D | null>(null);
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
let humanTargetNeedsKnitAlignment = true;
let humanLoadPromise: Promise<void> | null = null;
let transformControls: TransformControls | null = null;
// Set while a gizmo drag is in progress and for the click event that immediately follows it.
let transformInteraction = false;
// User-applied transforms survive live pattern rebuilds until explicitly reset.
let userKnitTransform: TransformSnapshot | null = null;
// Camera is auto-framed only on the first render of a run, on target toggles and on explicit resets.
let hasFramedPreview = false;
let waitingForHost = false;

const gizmoMode = ref<"translate" | "rotate">("translate");
const gizmoModes = computed(() => [
  { value: "translate" as const, label: t("gizmo.move"), icon: Move },
  { value: "rotate" as const, label: t("gizmo.rotate"), icon: Rotate3d },
]);
const isCanvasVisible = ref(false);

const runId = ref(0);
const currentRunSnapshot = shallowRef<GraphSnapshot | null>(null);
const pendingSnapshot = shallowRef<GraphSnapshot | null>(null);

const status = reactive<VizStatus>({ ...initialStatus });

let simulationGeneration = 0;
const stopSimulationLoop = () => {
  simulationGeneration++;
  releaseGrab();
  if (!props.target) grabbing.value = false;
  fps.value = 0;
  simulationRunning.value = false;
  if (simulationFrameId.value !== null) {
    window.cancelAnimationFrame(simulationFrameId.value);
    simulationFrameId.value = null;
  }
};

const cloneInitialStatus = (): VizStatus => ({ ...initialStatus });

const renderStage = () => {
  sharedStage?.render();
  if (viz.value?.highlighted_node) viz.value.updateLabels();
};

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
  profile = null;
  humanLoadPromise = null;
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

const hasTransformTarget = ref(false);

const updateTransformTarget = () => {
  if (!transformControls) return;
  const target = grabbing.value || !props.gizmosVisible ? null : knitTransformRoot;
  if (target) transformControls.attach(target);
  else transformControls.detach();
  hasTransformTarget.value = Boolean(knitTransformRoot);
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
  userKnitTransform = null;
  gizmoMode.value = "translate";
  if (viz.value?.drape && currentRunSnapshot.value) {
    hasFramedPreview = false;
    startRun(currentRunSnapshot.value);
    return;
  }
  if (knitTransformRoot && knitBaseTransform) {
    restoreTransform(knitTransformRoot, knitBaseTransform);
    const contentRoot = viz.value?.contentRoot;
    if (contentRoot && knitContentBaseTransform) restoreTransform(contentRoot, knitContentBaseTransform);
  }
  resetView();
};

const panPreview = (horizontal: number, vertical: number) => {
  sharedStage?.controls.orbit(horizontal, vertical);
  notifyViewportChange();
};

const rememberUserTransform = () => {
  const target = transformControls?.object;
  if (!target) return;
  if (target === knitTransformRoot) userKnitTransform = snapshotTransform(target);
};

const keepTransformAboveFloor = () => {
  const target = transformControls?.object;
  if (target && gizmoMode.value === "translate") {
    target.updateMatrixWorld(true);
    const bounds = viz.value?.drape ? viz.value.graphBounds() : new THREE.Box3().setFromObject(target);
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
  if (!props.target || !currentViz || !humanTarget || !humanTransformRoot || !knitTransformRoot) return false;

  knitTransformRoot.updateMatrixWorld(true);
  currentViz.contentRoot.updateMatrixWorld(true);
  const knitBounds = currentViz.graphBounds();
  if (knitBounds.isEmpty()) return false;

  humanTransformRoot.position.set(0, 0, 0);
  humanTarget.scale.setScalar(1);
  humanTarget.position.set(0, 0, 0);
  humanTransformRoot.updateMatrixWorld(true);
  bustOrigin.set(0, sharedStage.floor.group.position.y, 0);
  if (props.target === "foot") {
    humanTarget.scale.setScalar(currentViz.graph.footScale);
    bustOrigin.y += swatch.value.diameter / 5;
    humanTransformRoot.position.copy(bustOrigin);
    knitTransformRoot.position.copy(bustOrigin).sub(currentViz.contentRoot.position);
    humanTransformRoot.updateMatrixWorld(true);
    knitTransformRoot.updateMatrixWorld(true);
    knitBaseTransform = snapshotTransform(knitTransformRoot);
    humanTargetNeedsKnitAlignment = false;
    return true;
  }
  profile = bustProfile(humanTarget, swatch.value.head);
  humanTarget.scale.setScalar(profile.scale);
  humanTarget.position.copy(profile.center).multiplyScalar(-profile.scale);
  humanTransformRoot.position.copy(bustOrigin);
  humanTransformRoot.position.y += profile.height / 2;
  humanTransformRoot.updateMatrixWorld(true);
  const center = knitBounds.getCenter(new THREE.Vector3());
  knitTransformRoot.position.x -= center.x;
  knitTransformRoot.position.z -= center.z;
  knitTransformRoot.position.y += bustOrigin.y + profile.brow - knitBounds.min.y;
  knitTransformRoot.updateMatrixWorld(true);
  knitBaseTransform = snapshotTransform(knitTransformRoot);
  humanTargetNeedsKnitAlignment = false;
  return true;
};

const applyUserKnitTransform = () => {
  if (knitTransformRoot && userKnitTransform) restoreTransform(knitTransformRoot, userKnitTransform);
};

const framePreviewContents = () => {
  if (!sharedStage || !viz.value) return;

  const bounds = viz.value.graphBounds();
  const options = frontViewFrameOptions();
  if (props.target === "foot" && humanTransformRoot?.visible) {
    bounds.union(new THREE.Box3().setFromObject(humanTransformRoot));
    options.direction = new THREE.Vector3(1, 0.33, 0.55);
    options.padding = 1;
  } else if (viz.value.graph.closure === "gather") {
    options.direction = new THREE.Vector3(0.35, 0.45, -1);
    options.padding = 1;
  } else if (humanTransformRoot?.visible) {
    humanTransformRoot.updateMatrixWorld(true);
    bounds.union(new THREE.Box3().setFromObject(humanTransformRoot));
  }
  if (!bounds.isEmpty()) sharedStage.frame(bounds, options);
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
    updateTransformTarget();
  }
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
  if (props.target && viz.value && !humanTarget && !humanLoadPromise) {
    humanTargetMaterial = new THREE.MeshStandardMaterial({
      color: 0x71858b,
      roughness: 0.65,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const material = humanTargetMaterial;
    const name = `human-${props.target}`;
    humanLoadPromise = new OBJLoader()
      .loadAsync(`${import.meta.env.BASE_URL}models/${name}.obj`)
      .then((model) => {
        if (!sharedStage || humanTargetMaterial !== material) {
          model.traverse((child) => {
            if (child instanceof THREE.Mesh) child.geometry.dispose();
          });
          return;
        }
        model.name = `androgynous-${name}`;
        model.updateMatrixWorld(true);
        model.traverse((child) => {
          if (child instanceof THREE.Mesh) child.material = material;
        });
        humanTarget = model;
        humanTransformRoot = new THREE.Group();
        humanTransformRoot.name = `${name}-transform`;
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
        if (humanTargetMaterial === material) humanLoadPromise = null;
      });
  }
  const showHuman = Boolean(props.target && viz.value);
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
      if (controls.object === knitTransformRoot) viz.value?.drape?.syncTransform();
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
  const previous = currentRunSnapshot.value;
  if (renderedTarget !== props.target) {
    disposeHumanTarget();
    renderedTarget = props.target;
    userKnitTransform = null;
    hasFramedPreview = false;
  }
  if (!swatchApplied) {
    const sock = snapshot.closure === "graft";
    draft.diameter = swatch.value.diameter = snapshot.closure === "gather" ? 2.5 : 1.8;
    draft.stitches = swatch.value.stitches = sock ? 28 : 22;
    draft.rows = swatch.value.rows = sock ? 40 : 28;
  }
  const sameGarment = previous && previous.closure === snapshot.closure &&
    previous.nodes.length === snapshot.nodes.length;
  if (!sameGarment) userKnitTransform = null;
  currentRunSnapshot.value = cloneSnapshot(snapshot);
  const preservedView = hasFramedPreview && sameGarment ? saveView() : null;
  disposeViz();

  grabbing.value = !!props.target;
  handOverKnit.value = false;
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

const startSimulation = (timeStep: number, resume = false) => {
  if (!status.isReady || !viz.value || simulationRunning.value) {
    return;
  }

  stopSimulationLoop();

  const current = viz.value;
  if (!current.graph.graph_sim.physicsDevice) {
    emitError("Simulation", t("preview.webgpuRequired"));
    return;
  }
  if (!current.drape) {
    if (props.target) {
      emitError("Simulation", t("preview.preparingGraph"));
      return;
    }
    current.drape = new Drape(current, swatch.value);
    updateTransformTarget();
  } else if (!resume) {
    current.drape.restart();
    current.render();
  }
  const fabric = current.drape.fabric;
  const generation = simulationGeneration;
  const normalizedTimeStepMs = Math.max(0, timeStep);
  // Keep XPBD substeps constant: even small frame-time changes can excite a resting mesh.
  let pendingSteps = 0;
  let lastStepAt = performance.now();
  let sampleStart = lastStepAt;
  let frames = 0;
  let stepInFlight = false;
  simulationRunning.value = true;
  simulationStepCount.value = resume ? status.step : 0;

  setStatus({
    isRunning: true,
    isSettled: false,
    step: simulationStepCount.value,
    accDelta: 0,
  });

  const tick = (now: number) => {
    if (!viz.value || !simulationRunning.value) {
      stopSimulationLoop();
      setStatus({
        isRunning: false,
      });
      return;
    }

    if (transformControls?.dragging) lastStepAt = now;
    const elapsed = now - lastStepAt;
    if (elapsed >= Math.max(normalizedTimeStepMs, 1000 / physicsHz) && !stepInFlight) {
      lastStepAt = now;
      pendingSteps += Math.min(elapsed / 1000, maxFrameSeconds) * physicsHz;
      const steps = Math.floor(pendingSteps);
      pendingSteps -= steps;
      stepInFlight = true;
      const steppedViz = viz.value;
      steppedViz
        .stepSim(steps / physicsHz)
        .then((accDeltaRaw) => {
          if (generation !== simulationGeneration || viz.value !== steppedViz || !simulationRunning.value) {
            return;
          }
          if (typeof accDeltaRaw !== "number" || !Number.isFinite(accDeltaRaw)) {
            throw new Error("Simulation produced an invalid physics state.");
          }
          simulationStepCount.value += 1;
          frames++;
          const end = performance.now();
          if (end - sampleStart >= 1000) {
            fps.value = Math.round(1000 * frames / (end - sampleStart));
            frames = 0;
            sampleStart = end;
          }
          const settled = fabric.settled;
          if (settled) stopSimulationLoop();
          setStatus({
            isRunning: !settled,
            isSettled: settled,
            step: simulationStepCount.value,
            accDelta: accDeltaRaw,
          });
          emit("viewport-change");
        })
        .catch((error) => {
          if (generation !== simulationGeneration || viz.value !== steppedViz) {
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

const prepareFit = (current: PatternViz3D, target: NonNullable<FitTarget>) => {
  if (!humanTarget) throw new Error("Mannequin unavailable");
  const clearance = swatch.value.diameter / 10;
  const scarf = target === "bust" && !current.graph.round;
  const neck = scarf && profile ? {
    center: bustOrigin.clone().add(new THREE.Vector3(0, profile.neckHeight, 0)),
    radius: profile.neckRadius,
  } : undefined;
  const drape = new Drape(current, swatch.value, true, neck);
  if (target === "foot") {
    drape.fit(footCollider(bustOrigin, clearance, current.graph.footScale), false,
      { origin: bustOrigin, clearance, scale: current.graph.footScale, sections });
  } else {
    if (!profile) throw new Error("Bust profile unavailable");
    const collide = profile.collider(bustOrigin, clearance);
    drape.fit(point => {
      const floor = scarf && point.y < bustOrigin.y + clearance;
      if (floor) point.y = bustOrigin.y + clearance;
      return collide(point) || floor;
    }, swatch.value.holdBrim, { origin: bustOrigin, clearance, radii: profile.radii, spacing: profile.spacing });
  }
  return drape;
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
    swatch: swatch.value,
    deferCompute: true,
  });
  try {
    if (props.target === "foot") {
      nextViz.graph.sockScale = nextViz.contentRoot.scale.clone();
    }
    await nextViz.computeKnits();
    if (props.target && !nextViz.graph.graph_sim.physicsDevice) throw new Error(t("preview.webgpuRequired"));
    if (runId.value !== startedRunId) {
      nextViz.dispose();
      return false;
    }
    nextViz.resize();
    nextViz.clickGuard = () =>
      grabbing.value || transformInteraction || Boolean(transformControls?.dragging) || (transformControls?.enabled === true && transformControls.axis !== null);
    viz.value = nextViz;
    centerKnitTransform(nextViz);
    applyUserKnitTransform();
    humanTargetNeedsKnitAlignment = true;
    syncHumanTarget();
    if (humanLoadPromise) await humanLoadPromise;
    if (viz.value !== nextViz) return false;
    if (props.target) {
      const cancelled = () => runId.value !== startedRunId || viz.value !== nextViz;
      nextViz.drape = prepareFit(nextViz, props.target);
      await nextViz.drape.settleFit(cancelled);
      if (cancelled()) return false;
      // The settled garment (especially the scarf) can be far from the construction pivot.
      if (knitTransformRoot) {
        const center = nextViz.graphBounds().getCenter(new THREE.Vector3());
        nextViz.contentRoot.position.sub(knitTransformRoot.worldToLocal(center.clone()));
        knitTransformRoot.position.copy(center);
        knitTransformRoot.updateMatrixWorld(true);
      }
      updateTransformTarget();
    }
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

watch(() => props.gizmosVisible, setGizmosVisible);

watch(gizmoMode, updateTransformTarget);
watch(grabbing, () => {
  handOverKnit.value = false;
  updateTransformTarget();
});

const applySwatch = () => {
  swatchApplied = true;
  swatch.value = { ...draft };
  settingsOpen.value = false;
  userKnitTransform = null;
  hasFramedPreview = false;
  if (currentRunSnapshot.value) startRun(currentRunSnapshot.value);
};

const dragPlane = new THREE.Plane();
const dragOffset = new THREE.Vector3();
const dragPoint = new THREE.Vector3();
let grabbedPointer: number | null = null;
let grabFrameId: number | null = null;
let grabPhysicsActive = false;
const stepGrab = async () => {
  if (!grabPhysicsActive || simulationRunning.value || !viz.value?.drape) return;
  const current = viz.value;
  try {
    await current.stepSim(1 / physicsHz);
  } catch (error) {
    console.error("Fabric grab step failed:", error);
    grabPhysicsActive = false;
    grabFrameId = null;
    releaseGrab();
    return;
  }
  if (viz.value !== current || simulationRunning.value) {
    grabPhysicsActive = false;
    return;
  }
  if (grabbedPointer === null && current.drape?.fabric.settled) {
    grabPhysicsActive = false;
    grabFrameId = null;
    return;
  }
  if (grabPhysicsActive) {
    grabFrameId = window.requestAnimationFrame(() => void stepGrab());
  }
};
const pickFabric = (event: PointerEvent) => {
  const current = viz.value;
  if (!current || current.isDrawingMode || !grabbing.value) return null;
  const { stitches, rows, diameter } = swatch.value;
  const node = current.pickNode(event, Math.hypot(5 / stitches, 5 / rows) + diameter / 20);
  if (node && humanTarget) {
    const body = current.raycaster.intersectObject(humanTarget, true)[0];
    const point = dragPoint.copy(node.position).applyMatrix4(current.contentRoot.matrixWorld);
    if (body && body.distance + swatch.value.diameter / 10 < point.distanceTo(current.camera.position)) return null;
  }
  return node;
};

const beginGrab = (event: PointerEvent) => {
  const current = viz.value;
  if (!current || !status.isReady || event.button !== 0 || grabbedPointer !== null) return;
  const node = pickFabric(event);
  if (!node) return;
  event.stopImmediatePropagation();
  if (!current.drape) return;
  const index = current.drape.particle(current.graph.getNodes().indexOf(node));
  const fabric = current.drape.fabric;
  const target = fabric.positions[index];
  dragPlane.setFromNormalAndCoplanarPoint(current.camera.getWorldDirection(new THREE.Vector3()), target);
  if (!current.raycaster.ray.intersectPlane(dragPlane, dragPoint)) return;
  dragOffset.subVectors(target, dragPoint);
  fabric.grabAt(index);
  grabbedPointer = event.pointerId;
  holding.value = true;
  canvasRef.value.setPointerCapture(event.pointerId);
  if (!simulationRunning.value) {
    grabPhysicsActive = true;
    grabFrameId = window.requestAnimationFrame(() => void stepGrab());
  }
};

const moveGrab = (event: PointerEvent) => {
  if (grabbedPointer === null) {
    handOverKnit.value = event.buttons === 0 && !!pickFabric(event);
    return;
  }
  if (event.pointerId !== grabbedPointer) return;
  dragTo(event);
};

const dragTo = (event: MouseEvent) => {
  const current = viz.value;
  const grab = current?.drape?.fabric.grab;
  if (!grab) return;
  const bounds = canvasRef.value.getBoundingClientRect();
  current.pointer.set(2 * (event.clientX - bounds.x) / bounds.width - 1, 1 - 2 * (event.clientY - bounds.y) / bounds.height);
  current.raycaster.setFromCamera(current.pointer, current.camera);
  if (current.raycaster.ray.intersectPlane(dragPlane, dragPoint)) grab.target.copy(dragPoint).add(dragOffset);
};

const changeGrabDepth = (event: WheelEvent) => {
  if (grabbedPointer === null) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  dragPlane.constant -= THREE.MathUtils.clamp(event.deltaY * 0.02, -2, 2);
  dragTo(event);
};

function releaseGrab(event?: PointerEvent) {
  if (grabbedPointer === null || (event && event.pointerId !== grabbedPointer)) return;
  const id = grabbedPointer;
  grabbedPointer = null;
  holding.value = false;
  if (canvasRef.value?.hasPointerCapture(id)) canvasRef.value.releasePointerCapture(id);
  if (viz.value?.drape) viz.value.drape.fabric.grab = null;
}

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
      <canvas ref="canvasRef" class="shared-viz-canvas" :class="{ hidden: !isCanvasVisible, invisible: status.isLoading && !!props.target }"
        :style="{ cursor: holding ? 'grabbing' : handOverKnit ? 'grab' : '' }"
        @wheel.capture="changeGrabDepth" @pointerleave="handOverKnit = false"
        @pointerdown.capture="beginGrab" @pointermove="moveGrab" @pointerup="releaseGrab"
        @pointercancel="releaseGrab" @lostpointercapture="releaseGrab"></canvas>
    </div>
    <div v-if="status.isReady" class="absolute top-2 end-2 z-5 flex flex-col items-end gap-1">
      <div class="flex items-center gap-2 rounded-lg bg-background/90 p-1 text-xs">
        <span v-if="fps">{{ fps }} FPS</span>
        <Button v-if="props.target || simulationRunning" size="icon-xs" :variant="grabbing ? 'secondary' : 'ghost'"
          :aria-label="t('gizmo.grab')" :title="t('gizmo.grab')" :aria-pressed="grabbing"
          @click="grabbing = !grabbing"><Hand /></Button>
        <Button size="icon-xs" variant="ghost" :title="t('gizmo.fabric')" :aria-label="t('gizmo.fabric')"
          :aria-expanded="settingsOpen" @click="settingsOpen = !settingsOpen"><SlidersHorizontal /></Button>
      </div>
      <form v-if="settingsOpen" class="fabric-panel" @submit.prevent="applySwatch">
        <strong>{{ t('gizmo.fabric') }}</strong>
        <select v-model="draft.yarn" :aria-label="t('gizmo.fabric')">
          <option value="merino">{{ t('gizmo.merino') }} · 100%</option>
          <option value="alpaca">Berroco Ultra Alpaca · 500 tex</option>
          <option value="conventional">{{ t('gizmo.wool') }} · 43.75 tex</option>
          <option value="organic">{{ t('gizmo.organic') }} · 39.58 tex</option>
        </select>
        <span>{{ t('gizmo.gauge') }}</span>
        <div class="flex gap-1">
          <input v-model.number="draft.stitches" type="number" min="1" max="200" step="any" required :aria-label="t('preview.stitches')" />
          <input v-model.number="draft.rows" type="number" min="1" max="200" step="any" required :aria-label="t('footer.rows')" />
        </div>
        <label>{{ t('gizmo.diameter') }}<input v-model.number="draft.diameter" type="number" min="0.1" max="10" step="any" required /></label>
        <label v-if="target === 'bust'">{{ t('gizmo.head') }}<input v-model.number="draft.head" type="number" min="20" max="90" step="any" required /></label>
        <label v-if="viz?.graph.closure === 'gather'">{{ t('gizmo.cuff') }}<input v-model.number="draft.cuff" type="number" min="0" step="any" required /></label>
        <label v-if="target === 'bust'">
          <input v-model="draft.holdBrim" type="checkbox" /> {{ t('gizmo.holdBrim') }}
        </label>
        <details>
          <summary>{{ t('gizmo.solver') }}</summary>
          <label>{{ t('gizmo.row') }}<input v-model.number="draft.row" type="number" min="0" step="any" required /></label>
          <label>{{ t('gizmo.column') }}<input v-model.number="draft.column" type="number" min="0" step="any" required /></label>
          <label>{{ t('gizmo.bend') }}<input v-model.number="draft.bend" type="number" min="0" step="any" required /></label>
          <label>{{ t('gizmo.friction') }}<input v-model.number="draft.friction" type="number" min="0" step="any" required /></label>
        </details>
        <span>{{ t('gizmo.estimate') }}</span>
        <Button size="xs" type="submit">{{ t('gizmo.apply') }}</Button>
      </form>
    </div>
    <div
      v-if="isCanvasVisible && status.isReady"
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
        <Button
          v-for="mode in gizmoModes"
          :key="mode.value"
          size="xs"
          :variant="!grabbing && gizmoMode === mode.value ? 'secondary' : 'ghost'"
          :aria-pressed="!grabbing && gizmoMode === mode.value"
          :title="mode.label"
          @click="grabbing = false; gizmoMode = mode.value"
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
.fabric-panel {
  display: grid;
  gap: 0.4rem;
  width: min(16rem, 80cqw);
  max-height: 65cqh;
  overflow: auto;
  padding: 0.75rem;
  border-radius: 0.75rem;
  background: var(--background);
  font-size: 0.75rem;
  input[type="number"], select {
    width: 100%;
    min-width: 0;
    border: 1px solid var(--border);
    padding: 0.25rem;
    border-radius: 0.25rem;
  }
}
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
