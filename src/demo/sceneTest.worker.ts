/// <reference lib="webworker" />
import { GPUContext, type RenderCanvas } from "../core/GPUContext";
import { Texture2D } from "../core/Texture";
import { Node3D } from "../scene/Node3D";
import { PerspectiveCamera } from "../scene/Camera";
import { Geometry } from "../scene/Geometry";
import {
  BasicMaterial,
  LambertMaterial,
  PhongMaterial,
} from "../scene/Material";
import { Mesh } from "../scene/Mesh";
import { PointLight } from "../scene/Light";
import { ForwardRenderer } from "../renderer/ForwardRenderers";
import { OrbitControls } from "../controls/OrbitControls";

let gpu: GPUContext | null = null;
let camera: PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height, dx, dy, deltaY } = e.data;
  if (type === "init") {
    await initScene(canvas as RenderCanvas, width, height);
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
  }
};

async function initScene(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);

  const renderer = new ForwardRenderer(gpu);
  // 关掉多余全局平行光，突出中心太阳点光源的昼夜明暗效果
  renderer.directionalLight.intensity = 0.0;
  renderer.ambientIntensity = 0.08;

  // 添加太阳点光源
  const sunLight = new PointLight([0, 0, 0], [1.0, 0.92, 0.75], 3.2);
  renderer.addPointLight(sunLight);

  const scene = new Node3D();

  camera = new PerspectiveCamera(55, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 5.0, 9.5).lookAt(0, 0, 0);
  controls = new OrbitControls(camera);

  // 创建共享高精度球体与网格贴图
  const sphereGeo = Geometry.createSphere(gpu.device, 0.5, 48, 32);
  const gridTex = await createGridTexture(gpu.device);

  // 1. 太阳（自发光 BasicMaterial）
  const sunMat = new BasicMaterial({
    color: [1.0, 0.85, 0.3, 1.0],
    map: gridTex,
  });
  const sun = new Mesh(sphereGeo, sunMat).setScale(2.5, 2.5, 2.5);
  scene.add(sun);

  // 2. 地球公转轨道节点（无缩放纯容器）
  const earthOrbit = new Node3D();
  sun.add(earthOrbit);

  // 3. 地月系统中心节点（无缩放纯容器，定位在距离太阳 3.0 米处）
  const earthSystem = new Node3D().setPosition(3.0, 0, 0);
  earthOrbit.add(earthSystem);

  // 4. 地球网格实体（作为叶子节点单独非均匀压扁成飞碟，且带倾斜角度验证 NormalMatrix！）
  const earthMat = new PhongMaterial({
    color: [0.2, 0.6, 1.0, 1.0],
    map: gridTex,
    shininess: 64,
    specularStrength: 1.2,
  });
  const earth = new Mesh(sphereGeo, earthMat)
    .setScale(0.65, 0.65, 0.65) // 压扁成飞碟状
    .setRotation(0.35, 0, 0); // 微微倾斜 20°，验证 NormalMatrix 法线修正
  earthSystem.add(earth);

  // 5. 月球公转轨道节点（挂载在无缩放的 earthSystem 下，彻底绝缘地球的压扁变形）
  const moonOrbit = new Node3D();
  earthSystem.add(moonOrbit);

  // 6. 月球网格实体（保持圆滚滚的均匀缩放，距离地心 1.6 米）
  const moonMat = new LambertMaterial({ color: [0.88, 0.88, 0.92, 1.0] });
  const moon = new Mesh(sphereGeo, moonMat)
    .setPosition(1.0, 0, 0)
    .setScale(0.25, 0.25, 0.25);
  moonOrbit.add(moon);

  function animate(timeMs: number): void {
    if (!gpu || !camera || !controls) return;
    const t = timeMs * 0.001;

    // 太阳自转
    sun.setRotation(0, t * 0.3, 0);

    // 地球公转
    earthOrbit.setRotation(0, t * 0.6, 0);

    // 飞碟地球原地自转（保留 X 轴倾斜角，绕 Y 轴自转）
    earth.setRotation(0.35, t * 1.4, 0);

    // 月球独立绕地球公转，且自身保持正圆球体不被压扁！
    moonOrbit.setRotation(0, t * 2.2, 0);
    moon.setRotation(0, t * 1.0, 0);

    // 同步点光源位置
    sunLight.setPosition(
      sun.worldMatrix.at(12) ?? 0,
      sun.worldMatrix.at(13) ?? 0,
      sun.worldMatrix.at(14) ?? 0,
    );

    controls.update();
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }

  requestAnimationFrame(animate);
}

async function createGridTexture(device: GPUDevice): Promise<Texture2D> {
  const off = new OffscreenCanvas(128, 128);
  const ctx = off.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = "#78909c";
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 122, 122);

  const bitmap = await createImageBitmap(off);
  const tex = Texture2D.fromImageBitmap(device, bitmap, {
    generateMipmaps: true,
  });
  bitmap.close();
  return tex;
}
