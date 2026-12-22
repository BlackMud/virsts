/// <reference lib="webworker" />
/**
 * SkinsAnimalTest：骨骼蒙皮 / 关键帧动画 + 实时阴影 综合 Demo。
 *
 * - Fox.glb：24 关节、Survey / Walk / Run 三段 LINEAR 动画，按 Run → Walk → Survey 自动循环；
 * - CesiumMan.glb：19 关节、translation / rotation / scale 三段通道的完整 skin 示例，循环播放；
 * - 两者的蒙皮顶点由 PBR shader 的 vs_skinned 在 GPU 上做 4 骨骼加权；方向光与舞台 SpotLight
 *   的阴影 Pass 也用蒙皮后的顶点位置，动画时影子随关节实时变化；
 * - 操作：左键旋转 / 右键平移 / 滚轮缩放；右侧渲染参数面板实时调整光照、Bloom、曝光、阴影；
 * - 模型来源：Khronos glTF-Sample-Assets（Fox：CC0/CC-BY4.0；CesiumMan：CC-BY4.0，详见 README）。
 */
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { Node3D } from "../../scene/Node3D";
import { PerspectiveCamera } from "../../scene/Camera";
import { Geometry } from "../../scene/Geometry";
import { LambertMaterial } from "../../scene/Material";
import { Mesh } from "../../scene/Mesh";
import { SpotLight } from "../../scene/Light";
import { ForwardRenderer } from "../../renderer/ForwardRenderers";
import { installDefaultPlugins } from "../../plugins";
import { OrbitControls } from "../../app/controls/OrbitControls";
import { GLTFLoader } from "../../loader/GLTFLoader";
import { fitModelToSize } from "../../scene/BoundingBox";
import { AnimationMixer } from "../../animation/Animation";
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
import foxUrl from "../../../public/models/Fox.glb?url";
import cesiumManUrl from "../../../public/models/CesiumMan.glb?url";

installWorkerErrorReporting("SkinsAnimalTest.worker");

let gpu: GPUContext | null = null;
let camera: PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;
let activeScene: Node3D | null = null;
let activeRenderer: ForwardRenderer | null = null;
let pendingSettings: RenderSettings | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height, dx, dy, deltaY } = e.data;
  if (type === "init") {
    try {
      await initSkinScene(canvas as RenderCanvas, width, height);
    } catch (error) {
      reportWorkerError(error, "skins-animal-init");
    }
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

async function initSkinScene(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);

  const renderer = new ForwardRenderer(gpu);
  renderer.clearColor = { r: 0.012, g: 0.016, b: 0.024, a: 1.0 };
  const plugins = installDefaultPlugins(renderer, { skyboxSize: 256 });
  renderer.directionalLight.setDirection(0.55, 1.0, 0.55);
  renderer.directionalLight.color = [1.0, 0.96, 0.88];
  renderer.directionalLight.intensity = 0.8;
  renderer.ambientIntensity = 0.1;
  renderer.enableShadows = true;
  plugins.shadowSpot.enabled = true;
  plugins.shadowSpot.near = 0.1;
  plugins.shadowSpot.far = 40;

  activeScene = new Node3D();

  const ground = new Mesh(
    Geometry.createPlane(gpu.device, 24, 24),
    new LambertMaterial({ color: [0.22, 0.26, 0.33, 1.0], cullMode: "none" }),
    "蒙皮阴影地面",
  );
  activeScene.add(ground);

  // 舞台主聚光灯：暖白光从后上方照向两个角色，与方向光阴影叠加展示蒙皮阴影。
  const stageSpot = new SpotLight(
    [0, 7.2, -4.5],
    [0, -1, 0],
    [1.0, 0.9, 0.76],
    5.0,
    (24 * Math.PI) / 180,
    (41 * Math.PI) / 180,
  );
  stageSpot.lookAt(0, 0.9, 0.2);
  renderer.addSpotLight(stageSpot);

  camera = new PerspectiveCamera(48, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 2.1, 7.0).lookAt(0, 0.95, 0.1);
  controls = new OrbitControls(camera);
  controls.minRadius = 3;
  controls.maxRadius = 20;

  const loader = new GLTFLoader(gpu.device);
  let foxMixer: AnimationMixer | null = null;
  let manMixer: AnimationMixer | null = null;
  let foxOrder: number[] = [];
  let foxCursor = 0;
  let foxRemaining = 1;

  try {
    const [foxRaw, manRaw] = await Promise.all([
      loader.load(foxUrl),
      loader.load(cesiumManUrl),
    ]);

    // fitModelToSize 返回的 wrapper 统一承载位置/缩放到公共祖先，
    // 蒙皮顶点直接使用 jointWorld × inverseBind（世界空间），因此 wrapper 的缩放/平移会同时作用于 Mesh 与骨骼。
    const fox = fitModelToSize(foxRaw, 2.1);
    fox.setPosition(-1.45, 1.05, 0.15);
    const man = fitModelToSize(manRaw, 2.5);
    man.setPosition(1.45, 1.25, -0.15);
    activeScene.add(fox);
    activeScene.add(man);

    const foxClips = loader.getAnimations(foxRaw);
    const manClips = loader.getAnimations(manRaw);
    foxMixer = new AnimationMixer(foxClips);
    manMixer = new AnimationMixer(manClips);

    const byName = (name: string) => foxClips.findIndex((clip) => clip.name === name);
    const ordered = ["Run", "Walk", "Survey"]
      .map(byName)
      .filter((index) => index >= 0);
    foxOrder = ordered.length > 0 ? ordered : foxClips.map((_, index) => index);
    if (foxOrder.length > 0) {
      foxCursor = 0;
      foxMixer.play(foxOrder[0]!, 0);
      foxRemaining = foxMixer.clip?.duration ?? 1;
    }
    if (manClips.length > 0) manMixer.play(0, 0);
  } catch (error) {
    reportWorkerError(error, "glb-load");
    return;
  }

  if (pendingSettings) applyRenderSettings(renderer, pendingSettings);
  activeRenderer = renderer;
  self.postMessage({
    type: "render-settings-snapshot",
    settings: captureRenderSettings(renderer),
  });

  let lastTimeMs: number | null = null;
  function animate(timeMs: number): void {
    if (!gpu || !camera || !controls || !activeScene) return;
    const dt = lastTimeMs === null ? 0 : (timeMs - lastTimeMs) * 0.001;
    lastTimeMs = timeMs;
    const safeDt = Math.min(Math.max(dt, 0), 0.1);

    controls.update(safeDt);

    if (foxMixer && foxMixer.clip) {
      if (foxOrder.length > 1) {
        foxRemaining -= safeDt;
        if (foxRemaining <= 0) {
          foxCursor = (foxCursor + 1) % foxOrder.length;
          foxMixer.play(foxOrder[foxCursor]!, 0);
          foxRemaining = foxMixer.clip?.duration ?? 1;
        } else {
          foxMixer.update(safeDt);
        }
      } else {
        foxMixer.update(safeDt);
      }
    }
    manMixer?.update(safeDt);

    renderer.render(activeScene, camera);
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
}
