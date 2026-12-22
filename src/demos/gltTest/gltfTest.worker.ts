/// <reference lib="webworker" />
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { Node3D } from "../../scene/Node3D";
import { PerspectiveCamera } from "../../scene/Camera";
import { Geometry } from "../../scene/Geometry";
import { BasicMaterial, LambertMaterial } from "../../scene/Material";
import { Mesh } from "../../scene/Mesh";
import { PointLight, SpotLight } from "../../scene/Light";
import { ForwardRenderer } from "../../renderer/ForwardRenderers";
import { installDefaultPlugins } from "../../plugins";
import { OrbitControls } from "../../app/controls/OrbitControls";
import { GLTFLoader } from "../../loader/GLTFLoader";
import helmetUrl from "../../../public/models/DamagedHelmet.glb?url";
import { fitModelToSize } from "../../scene/BoundingBox";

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
installWorkerErrorReporting("gltfTest.worker");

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
    await initGLTFScene(canvas as RenderCanvas, width, height);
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
    await replaceModelFromBuffer(e.data.buffer as ArrayBuffer);
  } else if (type === "render-settings") {
    pendingSettings = normalizeRenderSettings(e.data.settings);
    if (activeRenderer) applyRenderSettings(activeRenderer, pendingSettings);
  }
};

// 封装无缝切换新模型并回收旧模型显存的函数：
async function replaceModelFromBuffer(buffer: ArrayBuffer): Promise<void> {
  if (!gpu || !activeScene || !gltfLoader) return;

  try {
    // 1. 先在后台解析新模型并计算包围盒（此时旧模型仍在正常流畅渲染，画面不卡顿）
    const rawModel = await gltfLoader.parseGLB(buffer);
    const fittedModel = fitModelToSize(rawModel, 2.2);

    // 2. 等待当前已提交给显卡的渲染指令全部执行完毕，避免破坏正在渲染的显存
    await gpu.device.queue.onSubmittedWorkDone();

    // 3. 瞬间替换场景节点，并安全销毁旧模型显存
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

async function initGLTFScene(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);

  const renderer = new ForwardRenderer(gpu);
  // 线性 HDR 清屏色（经 TonemapPass 后近似原来的暗蓝背景）
  renderer.clearColor = { r: 0.012, g: 0.0138, b: 0.0194, a: 1.0 };
  const plugins = installDefaultPlugins(renderer, { skyboxSize: 256 });

  // 1. 配置三点布光：一盏柔和的斜上方平行光 + 两盏彩色环绕点光源
  renderer.directionalLight.setDirection(0.8, 1.0, 0.5);
  renderer.directionalLight.intensity = 0.2;
  renderer.ambientIntensity = 0.04;
  renderer.enableShadows = false;
  plugins.shadowSpot.near = 0.1;
  plugins.shadowSpot.far = 30;
  if (pendingSettings) applyRenderSettings(renderer, pendingSettings);
  activeRenderer = renderer;
  self.postMessage({
    type: "render-settings-snapshot",
    settings: captureRenderSettings(renderer),
  });

  activeScene = new Node3D();

  // 2. 创建平面几何体（默认竖直立在 XY 平面，法线朝 +Z）
  const groundGeo = Geometry.createPlane(gpu.device, 80, 80);
  const groundMat = new LambertMaterial({
    color: [0.65, 0.68, 0.72, 1.0],
    cullMode: "none",
  });
  const ground = new Mesh(groundGeo, groundMat, "地面").setPosition(0, -2.2, 0);
  activeScene.add(ground);

  // 2. 初始化相机与轨道控制器（近距离观察高精度模型）
  camera = new PerspectiveCamera(65, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 2.5, 8.8).lookAt(0, 0, 0);
  controls = new OrbitControls(camera);
  controls.minRadius = 1.2;

  // 两个点光源
  const warmLight = new PointLight([2.5, 1.0, 0], [1.0, 0.75, 0.35], 0.8);
  const coolLight = new PointLight([-2.5, -0.5, 0], [0.25, 0.65, 1.0], 0.8);
  renderer.addPointLight(warmLight);
  renderer.addPointLight(coolLight);

  // 主舞台暖白聚光灯：从后上方照向头盔列，实时投射透视阴影（阴影随头盔旋转更新）
  const stageSpot = new SpotLight(
    [0, 7, -3.5],
    [0, -1, 0],
    [1.0, 0.93, 0.8],
    4.5,
    (28 * Math.PI) / 180,
    (42 * Math.PI) / 180,
  );
  stageSpot.lookAt(0, 0.4, 0.2);
  renderer.addSpotLight(stageSpot);

  // 3. 创建两个小发光球体，用来可视化两盏点光源在空间中的实时飞行轨迹
  const lightBulbGeo = Geometry.createSphere(gpu.device, 0.08, 16, 12);
  const warmOrb = new Mesh(
    lightBulbGeo,
    new BasicMaterial({
      color: [1.0, 0.85, 0.45, 1.0],
    }),
    "红色光点",
  );
  const coolOrb = new Mesh(
    lightBulbGeo,
    new BasicMaterial({
      color: [0.35, 0.75, 1.0, 1.0],
    }),
    "蓝色光点",
  );
  activeScene.add(warmOrb);
  activeScene.add(coolOrb);

  // 4. 使用 GLTFLoader 异步加载外部 .glb 高精度模型
  gltfLoader = new GLTFLoader(gpu.device);
  const rawRoot = await gltfLoader.load(helmetUrl);
  const modelRoot = fitModelToSize(rawRoot, 2.2);
  modelRoot.setScale(1.0, 1.0, 1.0).setPosition(0.0, 1.0, 0.0);
  modelRoot.name = "战盔";

  //  Define a palette of distinct instance tint colors [R, G, B]
  const tintPalette: Array<[number, number, number]> = [
    [1.0, 0.25, 0.25], // Crimson Red
    [1.0, 0.85, 0.25], // Royal Gold
    [1.0, 1.0, 1.0], // Original Default (Unmodified)
    [0.25, 0.95, 0.55], // Emerald Green
    [0.3, 0.75, 1.0], // Cyber Cyan
  ];

  // 2. Group all cloned helmets into a parent container
  const helmetRow = new Node3D();
  const spacing = 2.6;
  const startX = -((tintPalette.length - 1) * spacing) * 0.5;

  for (let i = 0; i < tintPalette.length; i++) {
    const tint = tintPalette.at(i);
    if (!tint) continue;

    // Clone shares the exact same Geometry & PBRMaterial references!
    const helmetClone = modelRoot
      .clone()
      .setPosition(startX + i * spacing, 0, 0)
      .setTintColor(tint[0], tint[1], tint[2], 1.0);

    helmetRow.add(helmetClone);
  }
  activeScene.add(helmetRow);
  currentModelRoot = helmetRow;

  // 预先算好 30° 方向的单位向量与最大移动距离
  // const angleRad = (30 * Math.PI) / 180; // 30度转弧度
  // const dirX = Math.cos(angleRad); // X 轴分量 (≈ 0.866)
  // const dirZ = Math.sin(angleRad); // Z 轴分量 (= 0.5，若想往屏幕里面走可改为 -Math.sin(angleRad))
  // const maxDistance = 20.0; // 最大移动距离 5 米

  // 5. 渲染主循环
  let lastTimeMs: number | null = null;
  function animate(timeMs: number): void {
    if (!gpu || !camera || !controls) return;
    const t = timeMs * 0.001;
    const dt =
      lastTimeMs === null ? 0 : (timeMs - lastTimeMs) * 0.001;
    lastTimeMs = timeMs;

    // 模型缓慢左右展示旋转
    // currentModelRoot!.setRotation(0, Math.sin(t * 0.5) * 0.6, 0);
    // 1. 计算当前时刻在 0 ~ 5 米之间的往返距离（两头带自然加减速）
    // const progress = (1 - Math.cos(t * 1.2)) * 0.5; // 0 -> 1 -> 0 循环
    // const currentDist = progress * maxDistance;
    // let hX = dirX * currentDist;
    // let hZ = dirZ * currentDist;
    // modelRoot.setPosition(hX, 0, -hZ); // 更新头盔在 XZ 平面上的位置（Y 轴保持 0 不变）
    // renderer.shadowCameraTarget.set([hX, 0, -hZ]); // 更新阴影相机的观察点位置

    // stageSpot.lookAt(0.0, 0.0, 0.0);

    for (let i = 0; i < helmetRow.children.length; i++) {
      const child = helmetRow.children.at(i);
      child?.setRotation(0, t * 0.6 + i * 0.4, 0);
    }

    // 两盏彩色点光源一高一低围绕模型交错公转
    const wx = Math.cos(t * 1.1) * 2.4;
    const wy = Math.sin(t * 1.6) * 0.9 + 0.4;
    const wz = Math.sin(t * 1.1) * 2.4;
    warmLight.setPosition(wx, wy, wz);
    warmOrb.setPosition(wx, wy, wz);

    const cx = Math.cos(t * 0.9 + Math.PI) * 2.4;
    const cy = Math.cos(t * 1.4) * 0.8 - 0.3;
    const cz = Math.sin(t * 0.9 + Math.PI) * 2.4;
    coolLight.setPosition(cx, cy, cz);
    coolOrb.setPosition(cx, cy, cz);

    controls.update(dt);
    renderer.render(activeScene!, camera);
    requestAnimationFrame(animate);
  }

  requestAnimationFrame(animate);
}
