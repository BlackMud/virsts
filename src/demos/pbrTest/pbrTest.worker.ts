/// <reference lib="webworker" />
/**
 * PBR 材质 / GLTFLoader 完整贴图接入演示（H3）
 *
 * 演示内容：
 * 1. DamagedHelmet.glb 走 GLTFLoader 默认工厂（PBRMaterial）：
 *    baseColor / metallicRoughness / normal / emissive / occlusion 五张贴图全部生效。
 * 2. 一排金属度、粗糙度不同的 PBR 对照球，用于观察直接光与基于天空盒 Mipmap 的 IBL 响应。
 * 3. 阴影使用 ForwardRenderer 默认开启的平行光阴影。
 *
 * 操作：左键拖拽旋转、右键拖拽平移、滚轮缩放；拖入 / 选择新的 .glb 可热替换中间的头盔。
 */
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { Node3D } from "../../scene/Node3D";
import { PerspectiveCamera } from "../../scene/Camera";
import { Geometry } from "../../scene/Geometry";
import { PBRMaterial } from "../../scene/Material";
import { Mesh } from "../../scene/Mesh";
import { ForwardRenderer } from "../../renderer/ForwardRenderers";
import { installDefaultPlugins } from "../../plugins";
import { OrbitControls } from "../../app/controls/OrbitControls";
import { GLTFLoader } from "../../loader/GLTFLoader";
import { Box3, fitModelToSize } from "../../scene/BoundingBox";
import helmetUrl from "../../../public/models/DamagedHelmet.glb?url";

const MODEL_SIZE = 2.2;

import {
  installWorkerErrorReporting,
  reportWorkerError,
} from "../../app/workerErrorReporting";
import {
  applyRenderSettings,
  captureRenderSettings,
  normalizeRenderSettings,
  type RenderSettings,
} from "../../app/renderSettings";
installWorkerErrorReporting("pbrTest.worker");

let gpu: GPUContext | null = null;
let camera: PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;
let activeScene: Node3D | null = null;
let currentModelRoot: Node3D | null = null;
let gltfLoader: GLTFLoader | null = null;
let activeRenderer: ForwardRenderer | null = null;
let pendingSettings: RenderSettings | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height, dx, dy, deltaY } = e.data;
  if (type === "init") {
    await initPBRDemo(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu && camera) {
    gpu.resize(width, height);
    camera.aspect = gpu.aspect;
    camera.updateProjectionMatrix();
  } else if (type === "orbit" && controls) {
    controls.onRotate(dx, dy);
  } else if (type === "pan" && controls) {
    controls.onPan(dx, dy);
  } else if (type === "zoom" && controls) {
    controls.onZoom(deltaY);
  } else if (type === "load-glb-buffer" && e.data.buffer) {
    await replaceHeroModel(e.data.buffer as ArrayBuffer);
  } else if (type === "render-settings") {
    pendingSettings = normalizeRenderSettings(e.data.settings);
    if (activeRenderer) applyRenderSettings(activeRenderer, pendingSettings);
  }
};

/**
 * 解析并替换中间展示的头盔模型，等待上一帧 GPU 工作完成后再销毁旧模型显存
 */
async function replaceHeroModel(buffer: ArrayBuffer): Promise<void> {
  if (!gpu || !activeScene || !gltfLoader) return;

  try {
    const rawModel = await gltfLoader.parseGLB(buffer);
    const fittedModel = fitModelToSize(rawModel, MODEL_SIZE);

    await gpu.device.queue.onSubmittedWorkDone();

    if (currentModelRoot) {
      activeScene.remove(currentModelRoot);
      currentModelRoot.dispose();
    }
    activeScene.add(fittedModel);
    currentModelRoot = fittedModel;
  } catch (err) {
    reportWorkerError(err, "glb-load");
  }
}

async function initPBRDemo(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);

  const renderer = new ForwardRenderer(gpu);
  // 线性 HDR 清屏色（经 TonemapPass 后近似原来的暗蓝背景）
  renderer.clearColor = { r: 0.0095, g: 0.0111, b: 0.0147, a: 1.0 };
  installDefaultPlugins(renderer, { skyboxSize: 256 });

  // 一盏带阴影的平行光 + 环境光（同时控制 PBR 的 IBL 强度）
  renderer.directionalLight.setDirection(0.75, 1.0, 0.55);
  renderer.directionalLight.color = [1.0, 0.96, 0.9];
  renderer.directionalLight.intensity = 1.6;
  renderer.ambientIntensity = 0.1;
  if (pendingSettings) applyRenderSettings(renderer, pendingSettings);
  activeRenderer = renderer;
  self.postMessage({
    type: "render-settings-snapshot",
    settings: captureRenderSettings(renderer),
  });

  activeScene = new Node3D();
  activeScene.name = "PBR_Demo_Scene";

  camera = new PerspectiveCamera(50, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 1.05, 8.2).lookAt(0, 0, 0);
  controls = new OrbitControls(camera);
  controls.minRadius = 2.2;
  controls.maxRadius = 24;

  // 1. 默认工厂加载 GLTF：非 Unlit 材质现在统一是 PBRMaterial
  gltfLoader = new GLTFLoader(gpu.device);
  const rawModel = await gltfLoader.load(helmetUrl);
  const heroModel = fitModelToSize(rawModel, MODEL_SIZE);
  activeScene.add(heroModel);
  currentModelRoot = heroModel;

  const materialTypes = new Set<string>();
  heroModel.traverse((node) => {
    if (node instanceof Mesh) {
      materialTypes.add(node.material.constructor.name);
    }
  });
  console.info("[pbrTest] DamagedHelmet 默认加载材质:", [...materialTypes]);

  // 2. 根据模型实际底部计算地面高度，让球排与头盔都能稳稳落在地面上
  const heroBox = new Box3().setFromObject(heroModel);
  const groundY = (heroBox.min.at(1) ?? -1.2) - 0.02;

  const groundGeo = Geometry.createPlane(gpu.device, 30, 30);
  const groundMat = new PBRMaterial({
    color: [0.16, 0.18, 0.22, 1],
    metallic: 0.0,
    roughness: 0.8,
    cullMode: "none",
  });
  const ground = new Mesh(groundGeo, groundMat, "PBR 地面");
  ground.setPosition(0, groundY, 0);
  activeScene.add(ground);

  // 3. 金属度 / 粗糙度对照球：同一排的位置只由材质参数与光照决定观感
  const sphereRadius = 0.28;
  const sphereGeo = Geometry.createSphere(gpu.device, sphereRadius, 48, 32);
  const presets: Array<{
    label: string;
    color: [number, number, number, number];
    metallic: number;
    roughness: number;
  }> = [
    {
      label: "粗糙电介质(红)",
      color: [0.85, 0.25, 0.2, 1],
      metallic: 0.0,
      roughness: 0.9,
    },
    {
      label: "光滑电介质(蓝)",
      color: [0.15, 0.45, 0.85, 1],
      metallic: 0.0,
      roughness: 0.12,
    },
    {
      label: "半金属(绿)",
      color: [0.3, 0.72, 0.48, 1],
      metallic: 0.5,
      roughness: 0.35,
    },
    {
      label: "粗糙黄金",
      color: [1.0, 0.77, 0.34, 1],
      metallic: 1.0,
      roughness: 0.55,
    },
    {
      label: "光滑黄金",
      color: [1.0, 0.77, 0.34, 1],
      metallic: 1.0,
      roughness: 0.12,
    },
    {
      label: "镜面铬",
      color: [0.95, 0.96, 0.98, 1],
      metallic: 1.0,
      roughness: 0.06,
    },
  ];

  const spacing = 0.78;
  const startX = -((presets.length - 1) * spacing) * 0.5;
  const sphereY = groundY + sphereRadius + 0.002;

  for (let i = 0; i < presets.length; i++) {
    const preset = presets[i];
    if (!preset) continue;

    const material = new PBRMaterial({
      color: preset.color,
      metallic: preset.metallic,
      roughness: preset.roughness,
    });
    const sphere = new Mesh(sphereGeo, material, preset.label);
    sphere.setPosition(startX + i * spacing, sphereY, 1.85);
    activeScene.add(sphere);
  }

  // 4. 渲染主循环：中间的头盔缓慢旋转，相机由 OrbitControls 阻尼驱动
  let lastTimeMs: number | null = null;
  function animate(timeMs: number): void {
    if (!gpu || !camera || !controls || !activeScene) return;
    const t = timeMs * 0.001;
    const dt =
      lastTimeMs === null ? 0 : (timeMs - lastTimeMs) * 0.001;
    lastTimeMs = timeMs;

    currentModelRoot?.setRotation(0, t * 0.35, 0);

    controls.update(dt);
    renderer.render(activeScene, camera);
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
}
