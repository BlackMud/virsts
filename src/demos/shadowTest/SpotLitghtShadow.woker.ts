/// <reference lib="webworker" />
/**
 * 独立 SpotLight 实时阴影测试 Demo（ShadowTest）。
 *
 * 场景：Lambert 地板 + PBR 旋转方块 + Phong 蓝球 + Lambert 绿球；
 * 主聚光灯从后上方照向舞台并缓慢左右扫动，所有受光材质都参与 3×3 PCF 聚光灯阴影。
 * 操作：左键拖拽旋转、右键拖拽平移、滚轮缩放；右侧参数面板可实时调光/阴影/曝光/Bloom。
 */
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { Node3D } from "../../scene/Node3D";
import { PerspectiveCamera } from "../../scene/Camera";
import { Geometry } from "../../scene/Geometry";
import {
  LambertMaterial,
  PBRMaterial,
  PhongMaterial,
} from "../../scene/Material";
import { Mesh } from "../../scene/Mesh";
import { SpotLight } from "../../scene/Light";
import { ForwardRenderer } from "../../renderer/ForwardRenderers";
import { OrbitControls } from "../../app/controls/OrbitControls";
import { Skybox } from "../../scene/Skybox";
import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
import {
  applyRenderSettings,
  captureRenderSettings,
  normalizeRenderSettings,
  type RenderSettings,
} from "../../app/renderSettings";

installWorkerErrorReporting("shadowTest.SpotLitghtShadow.woker");

let gpu: GPUContext | null = null;
let camera: PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;
let activeScene: Node3D | null = null;
let activeRenderer: ForwardRenderer | null = null;
let pendingSettings: RenderSettings | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height, dx, dy, deltaY } = e.data;
  if (type === "init") {
    await initShadowTest(canvas as RenderCanvas, width, height);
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
  } else if (type === "render-settings") {
    pendingSettings = normalizeRenderSettings(e.data.settings);
    if (activeRenderer) applyRenderSettings(activeRenderer, pendingSettings);
  }
};

async function initShadowTest(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);

  const renderer = new ForwardRenderer(gpu);
  renderer.clearColor = { r: 0.012, g: 0.014, b: 0.02, a: 1.0 };
  renderer.skybox = Skybox.createProceduralSky(gpu.device, 256);

  // 方向光只做很弱的补光，并关闭它的阴影：画面阴影只来自主 SpotLight。
  renderer.directionalLight.setDirection(0.6, 1.0, 0.4);
  renderer.directionalLight.intensity = 0.12;
  renderer.directionalLight.color = [1.0, 0.96, 0.9];
  renderer.ambientIntensity = 0.06;
  renderer.enableShadows = false;
  renderer.spotShadowEnabled = true;
  renderer.spotShadowManager.near = 0.1;
  renderer.spotShadowManager.far = 30;
  renderer.spotShadowManager.shadowBias = 0.15;

  activeScene = new Node3D();

  const device = gpu.device;
  const ground = new Mesh(
    Geometry.createPlane(device, 50, 50),
    new LambertMaterial({ color: [0.58, 0.62, 0.68, 1.0], cullMode: "none" }),
    "聚光灯阴影地面",
  );
  activeScene.add(ground);

  const centerBox = new Mesh(
    Geometry.createBox(device, 1.55, 1.55, 1.55),
    new PBRMaterial({
      color: [0.9, 0.55, 0.2, 1.0],
      metallic: 0.25,
      roughness: 0.28,
    }),
  ).setPosition(0, 0.78, 0.45);
  activeScene.add(centerBox);

  const leftSphere = new Mesh(
    Geometry.createSphere(device, 0.62, 40, 28),
    new PhongMaterial({
      color: [0.16, 0.52, 0.95, 1.0],
      shininess: 48,
      specularStrength: 0.65,
    }),
  ).setPosition(-2.05, 0.64, 1.05);
  activeScene.add(leftSphere);

  const rightSphere = new Mesh(
    Geometry.createSphere(device, 0.56, 40, 28),
    new LambertMaterial({ color: [0.22, 0.78, 0.38, 1.0] }),
  ).setPosition(2.05, 0.58, 0.85);
  activeScene.add(rightSphere);

  const backCube = new Mesh(
    Geometry.createBox(device, 0.7, 0.7, 0.7),
    new PBRMaterial({
      color: [0.68, 0.2, 0.22, 1.0],
      metallic: 0.6,
      roughness: 0.35,
    }),
  ).setPosition(-1.25, 0.36, -0.95);
  activeScene.add(backCube);

  // 主舞台聚光灯：内角 28°、外角 44°，向后上方照亮舞台，影子朝相机方向落下。
  const stageSpot = new SpotLight(
    [0, 7, -4.0],
    [0, -1, 0],
    [1.0, 0.92, 0.78],
    5.5,
    (28 * Math.PI) / 180,
    (44 * Math.PI) / 180,
  );
  stageSpot.lookAt(0, 0.42, 0.3);
  renderer.addSpotLight(stageSpot);

  camera = new PerspectiveCamera(55, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 3.25, 6.8).lookAt(0, 0.55, 0.2);
  controls = new OrbitControls(camera);
  controls.minRadius = 2.6;
  controls.maxRadius = 18;

  if (pendingSettings) applyRenderSettings(renderer, pendingSettings);
  activeRenderer = renderer;
  self.postMessage({
    type: "render-settings-snapshot",
    settings: captureRenderSettings(renderer),
  });

  let lastTimeMs: number | null = null;
  function animate(timeMs: number): void {
    if (!gpu || !camera || !controls || !activeScene) return;
    const t = timeMs * 0.001;
    const dt = lastTimeMs === null ? 0 : (timeMs - lastTimeMs) * 0.001;
    lastTimeMs = timeMs;

    // 物体持续运动 + 聚光灯缓慢摆动：阴影每帧变化，展示实时透视阴影。
    centerBox.setRotation(0, t * 0.55, 0);
    backCube.setRotation(t * 0.35, t * 0.8, 0);
    leftSphere.setPosition(
      -2.05,
      0.64 + Math.sin(t * 1.4) * 0.12,
      1.05 + Math.sin(t * 0.7) * 0.3,
    );
    rightSphere.setPosition(
      2.05,
      0.58 + Math.sin(t * 1.7 + 1.2) * 0.1,
      0.85 + Math.cos(t * 0.8) * 0.25,
    );
    stageSpot.lookAt(Math.sin(t * 0.35) * 0.8, 0.42, 0.3);

    controls.update(dt);
    renderer.render(activeScene, camera);
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
}
