/// <reference lib="webworker" />
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { Node3D } from "../../scene/Node3D";
import { PerspectiveCamera } from "../../scene/Camera";
import { Geometry } from "../../scene/Geometry";
import { BasicMaterial } from "../../scene/Material";
import { Mesh } from "../../scene/Mesh";
import { ForwardRenderer } from "../../renderer/ForwardRenderers";
import { installDefaultPlugins } from "../../plugins";
import { OrbitControls } from "../../app/controls/OrbitControls";

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("robotArm.worker");

let gpu: GPUContext | null = null;
let camera: PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height, dx, dy, deltaY } = e.data;
  if (type === "init") {
    await startRobotArm(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu && camera) {
    gpu.resize(width, height);
    camera.aspect = gpu.aspect;
    camera.updateProjectionMatrix();
  } else if (type === "orbit" && controls) {
    controls.onRotate(dx, dy);
  } else if (type === "zoom" && controls) {
    controls.onZoom(deltaY);
  }
};

async function startRobotArm(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);

  const renderer = new ForwardRenderer(gpu);
  installDefaultPlugins(renderer, { skyboxSize: null });
  const scene = new Node3D();

  camera = new PerspectiveCamera(50, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 3.5, 7.5).lookAt(0, 1.2, 0);
  controls = new OrbitControls(camera);
  controls.target.set([0, 1.2, 0]);
  controls.syncFromCamera();

  const boxGeo = Geometry.createBox(gpu.device, 1, 1, 1);

  // 1. 地面参考板（灰色扁平盒子）
  const groundMat = new BasicMaterial({ color: [0.25, 0.28, 0.32, 1.0] });
  const ground = new Mesh(boxGeo, groundMat)
    .setPosition(0, -0.1, 0)
    .setScale(6, 0.2, 6);
  scene.add(ground);

  // 2. 机械臂底座（红色，负责 Y 轴左右水平旋转）
  const baseMat = new BasicMaterial({ color: [0.95, 0.3, 0.3, 1.0] });
  const baseNode = new Mesh(boxGeo, baseMat)
    .setPosition(0, 0.25, 0)
    .setScale(1.2, 0.5, 1.2);
  scene.add(baseNode);

  // 3. 肩关节逻辑节点（挂载在底座顶部，注意：逻辑节点不需要是 Mesh，纯 Node3D 即可！）
  // 为什么用纯 Node3D 当关节？因为 Mesh 如果设了 scale，会把所有子节点也一起压扁拉伸！
  const shoulderJoint = new Node3D().setPosition(0, 0.5, 0);
  // 注意：这里不直接 add 到被 scale 过的 baseNode，而是新建一个无缩放的转盘根节点，避免非均匀缩放畸变！
  const turretRoot = new Node3D();
  scene.add(turretRoot);
  turretRoot.add(baseNode);
  turretRoot.add(shoulderJoint);

  // 大臂实体（绿色长条，中心往上偏 1.0，使肩关节正好位于大臂底部转轴处）
  const upperArmMat = new BasicMaterial({ color: [0.25, 0.85, 0.45, 1.0] });
  const upperArmMesh = new Mesh(boxGeo, upperArmMat)
    .setPosition(0, 1.0, 0)
    .setScale(0.35, 2.0, 0.35);
  shoulderJoint.add(upperArmMesh);

  // 4. 肘关节逻辑节点（挂载在肩关节上方 2.0 米处，即大臂的顶端！）
  const elbowJoint = new Node3D().setPosition(0, 2.0, 0);
  shoulderJoint.add(elbowJoint);

  // 小臂实体（蓝色长条，中心往上偏 0.8，使肘关节位于小臂底部转轴处）
  const forearmMat = new BasicMaterial({ color: [0.25, 0.65, 1.0, 1.0] });
  const forearmMesh = new Mesh(boxGeo, forearmMat)
    .setPosition(0, 0.8, 0)
    .setScale(0.25, 1.6, 0.25);
  elbowJoint.add(forearmMesh);

  let lastTimeMs: number | null = null;
  function animate(timeMs: number): void {
    if (!gpu || !camera || !controls) return;
    const t = timeMs * 0.001;
    const dt = lastTimeMs === null ? 0 : (timeMs - lastTimeMs) * 0.001;
    lastTimeMs = timeMs;

    // 1. 底座转盘：绕 Y 轴左右扫动
    turretRoot.setRotation(0, Math.sin(t * 0.8) * 1.2, 0);

    // 2. 肩关节：绕 X 轴前后俯仰摆动
    shoulderJoint.setRotation(Math.sin(t * 1.5) * 0.6, 0, 0);

    // 3. 肘关节：绕 X 轴弯曲（自动继承了底座的 Y 旋转 + 肩关节的 X 旋转！）
    elbowJoint.setRotation(0.5 + Math.sin(t * 2.5) * 0.7, 0, 0);

    controls.update(dt);
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }

  requestAnimationFrame(animate);
}
