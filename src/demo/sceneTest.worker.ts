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
import { ForwardRenderer } from "../renderer/ForwardRenderer";
import { OrbitControls } from "../controls/OrbitControls";
import { PointLight } from "../scene/Light";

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
  } else if (type === "zoom" && controls) {
    controls.onZoom(deltaY);
  } else if (type === "pan" && controls) {
    controls.onPan(dx, dy);
  }
};

async function initScene(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  // 1. 初始化底层 GPU 上下文
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);

  // 2. 初始化升级后的前向渲染器（Uniform 相机 + DynamicStorageBuffer 模型矩阵）
  const renderer = new ForwardRenderer(gpu);
  const scene = new Node3D();

  // 创建太阳点光源并加入渲染器
  const sunLight = new PointLight([0, 0, 0], [1.0, 0.85, 0.3], 3.0);
  renderer.addPointLight(sunLight);

  // 1. 关掉多余的全局平行光（让太阳点光源成为唯一的主光源）
  renderer.directionalLight.intensity = 0.0;
  // 2. 适当压低环境光（让背对太阳的一面进入深邃黑夜）
  renderer.ambientIntensity = 0.05;
  // 3. 初始化透视相机与轨道控制器
  camera = new PerspectiveCamera(55, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 4.5, 9.0).lookAt(0, 0, 0);
  controls = new OrbitControls(camera);

  // 4. 创建共享几何体与程序化纹理
  // const boxGeo = Geometry.createBox(gpu.device, 1, 1, 1);
  // const gridTex = await createGridTexture(gpu.device);
  const gridTex = await createGridTexture(gpu.device);

  // 1. 创建高精度共享球体几何体（太阳、地球、月球共用同一份顶点缓冲！）
  const sphereGeo = Geometry.createSphere(gpu.device, 0.5, 48, 32);

  // 2. 太阳（自发光 BasicMaterial）
  const sunMat = new BasicMaterial({
    color: [1.0, 0.85, 0.3, 1.0],
    map: gridTex,
  });
  const sun = new Mesh(sphereGeo, sunMat).setScale(1.8, 1.8, 1.8);
  scene.add(sun);

  const earthOrbit = new Node3D();
  sun.add(earthOrbit);

  // 3. 地球（光滑海洋质感 PhongMaterial，呈现耀眼的圆形高光弧度！）
  const earthMat = new PhongMaterial({
    color: [0.2, 0.6, 1.0, 1.0],
    map: gridTex,
    shininess: 64,
    specularStrength: 1.2,
  });
  const earth = new Mesh(sphereGeo, earthMat)
    .setPosition(2.8, 0, 0)
    .setScale(0.65, 0.65, 0.65);
  earthOrbit.add(earth);

  // 4. 月球（哑光岩石质感 LambertMaterial，无高光亮斑）
  const moonMat = new LambertMaterial({ color: [0.85, 0.85, 0.9, 1.0] });
  const moon = new Mesh(sphereGeo, moonMat)
    .setPosition(1.8, 0, 0)
    .setScale(0.35, 0.35, 0.35);
  earth.add(moon);

  // 6. 渲染主循环
  function animate(timeMs: number): void {
    if (!gpu || !camera || !controls) return;
    const t = timeMs * 0.001;

    // 更新星球自转与公转
    sun.setRotation(0, t * 0.4, 0);
    earthOrbit.setRotation(0, t * 0.8, 0);
    earth.setRotation(t * 1.2, t * 1.5, 0);
    moon.setRotation(0, t * 2.0, 0);

    // 循环中同步点光源位置
    sunLight.setPosition(
      sun.worldMatrix.at(12) ?? 0,
      sun.worldMatrix.at(13) ?? 0,
      sun.worldMatrix.at(14) ?? 0,
    );

    // 更新阻尼轨道相机
    controls.update();

    // 一行代码完成全场景渲染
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

// 1. 生成一张带有明确方向文字的测试贴图（一眼看出有没有倒立或拉伸）
// async function createLabeledUVTexture(device: GPUDevice): Promise<Texture2D> {
//   const off = new OffscreenCanvas(256, 256);
//   const ctx = off.getContext("2d")!;

//   // 四象限不同底色（左上红、右上绿、左下蓝、右下黄）
//   ctx.fillStyle = "#ff5252";
//   ctx.fillRect(0, 0, 128, 128); // 左上 (0, 0)
//   ctx.fillStyle = "#69f0ae";
//   ctx.fillRect(128, 0, 128, 128); // 右上 (1, 0)
//   ctx.fillStyle = "#448aff";
//   ctx.fillRect(0, 128, 128, 128); // 左下 (0, 1)
//   ctx.fillStyle = "#ffd740";
//   ctx.fillRect(128, 128, 128, 128); // 右下 (1, 1)

//   // 写上坐标文字，彻底消除抽象感
//   ctx.fillStyle = "#000000";
//   ctx.font = "bold 20px sans-serif";
//   ctx.fillText("左上 (0,0)", 16, 40);
//   ctx.fillText("右上 (1,0)", 140, 40);
//   ctx.fillText("左下 (0,1)", 16, 220);
//   ctx.fillText("右下 (1,1)", 140, 220);

//   const bitmap = await createImageBitmap(off);
//   const tex = Texture2D.fromImageBitmap(device, bitmap, {
//     generateMipmaps: true,
//   });
//   bitmap.close();
//   return tex;
// }
