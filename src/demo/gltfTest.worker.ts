/// <reference lib="webworker" />
import { GPUContext, type RenderCanvas } from "../core/GPUContext";
import { Node3D } from "../scene/Node3D";
import { PerspectiveCamera } from "../scene/Camera";
import { Geometry } from "../scene/Geometry";
import { BasicMaterial } from "../scene/Material";
import { Mesh } from "../scene/Mesh";
import { PointLight } from "../scene/Light";
import { ForwardRenderer } from "../renderer/ForwardRenderer";
import { OrbitControls } from "../controls/OrbitControls";
import { GLTFLoader } from "../loader/GLTFLoader";
import helmetUrl from "../../public/models/DamagedHelmet.glb?url";
import { fitModelToSize } from "../scene/BoundingBox";

let gpu: GPUContext | null = null;
let camera: PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;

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
  }
};

async function initGLTFScene(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);

  const renderer = new ForwardRenderer(gpu);
  renderer.clearColor = { r: 0.06, g: 0.07, b: 0.1, a: 1.0 };

  // 1. 配置三点布光：一盏柔和的斜上方平行光 + 两盏彩色环绕点光源
  renderer.directionalLight.setDirection(0.4, 1.0, 0.5);
  renderer.directionalLight.intensity = 0.7;
  renderer.ambientIntensity = 0.15;

  const warmLight = new PointLight([2.5, 1.0, 0], [1.0, 0.75, 0.35], 3.5);
  const coolLight = new PointLight([-2.5, -0.5, 0], [0.25, 0.65, 1.0], 3.5);
  renderer.addPointLight(warmLight);
  renderer.addPointLight(coolLight);

  const scene = new Node3D();

  // 2. 初始化相机与轨道控制器（近距离观察高精度模型）
  camera = new PerspectiveCamera(65, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 0.4, 3.8).lookAt(0, 0, 0);
  controls = new OrbitControls(camera);
  controls.minRadius = 1.2;

  // 3. 创建两个小发光球体，用来可视化两盏点光源在空间中的实时飞行轨迹
  const lightBulbGeo = Geometry.createSphere(gpu.device, 0.08, 16, 12);
  const warmOrb = new Mesh(
    lightBulbGeo,
    new BasicMaterial({
      color: [1.0, 0.85, 0.45, 1.0],
    }),
  );
  const coolOrb = new Mesh(
    lightBulbGeo,
    new BasicMaterial({
      color: [0.35, 0.75, 1.0, 1.0],
    }),
  );
  scene.add(warmOrb);
  scene.add(coolOrb);

  // 4. 使用 GLTFLoader 异步加载外部 .glb 高精度模型
  const loader = new GLTFLoader(gpu.device);
  const rawRoot = await loader.load(helmetUrl);
  const modelRoot = fitModelToSize(rawRoot, 2.0);
  modelRoot.setScale(1.2, 1.2, 1.2);
  scene.add(modelRoot);

  // 5. 渲染主循环
  function animate(timeMs: number): void {
    if (!gpu || !camera || !controls) return;
    const t = timeMs * 0.001;

    // 模型缓慢左右展示旋转
    modelRoot.setRotation(0, Math.sin(t * 0.5) * 0.6, 0);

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

    controls.update();
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }

  requestAnimationFrame(animate);
}
