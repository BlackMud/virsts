// 主聚光灯透视阴影的真实 GPU 回归：Pass 调度 / 缓存 / 关闭重开 / 移动失效 / 双阴影 / 像素变暗
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { ForwardRenderer } from "../../../src/renderer/ForwardRenderers.ts";
import { installDefaultPlugins } from "../../../src/plugins/index.ts";
import { Node3D } from "../../../src/scene/Node3D.ts";
import { Mesh } from "../../../src/scene/Mesh.ts";
import { Geometry } from "../../../src/scene/Geometry.ts";
import { PerspectiveCamera } from "../../../src/scene/Camera.ts";
import {
  LambertMaterial,
  PBRMaterial,
  PhongMaterial,
} from "../../../src/scene/Material.ts";
import { SpotLight } from "../../../src/scene/Light.ts";
import { halfToFloat } from "../half.ts";

const SIZE = 64;

async function readHdr(device: GPUDevice, texture: GPUTexture) {
  const bytesPerRow = SIZE * 8; // 64 * 8 = 512，满足 copyTextureToBuffer 256 对齐
  const buffer = device.createBuffer({
    label: "spot-shadow-readback",
    size: bytesPerRow * SIZE,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer(
    { texture },
    { buffer, bytesPerRow, rowsPerImage: SIZE },
    { width: SIZE, height: SIZE, depthOrArrayLayers: 1 },
  );
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const raw = new Uint16Array((buffer.getMappedRange() as ArrayBuffer).slice(0));
  buffer.unmap();
  buffer.destroy();
  return (x: number, y: number) => {
    const offset = y * (bytesPerRow / 2) + x * 4;
    return [
      halfToFloat(raw[offset]),
      halfToFloat(raw[offset + 1]),
      halfToFloat(raw[offset + 2]),
      halfToFloat(raw[offset + 3]),
    ];
  };
}

function luma(p: number[]): number {
  return 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
}

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-spot-shadow");
  gpu.resize(SIZE, SIZE);
  const device = gpu.device;
  const uncaptured: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  const renderer = new ForwardRenderer(gpu);
  const { bloom, shadowSpot } = installDefaultPlugins(renderer, { skyboxSize: null });
  renderer.enableShadows = false; // 方向光阴影关闭，只观察聚光灯阴影
  shadowSpot.enabled = true;
  bloom.enabled = false;
  renderer.sortOpaqueBatches = false;
  renderer.exposure = 1.0;
  renderer.clearColor = { r: 0.008, g: 0.01, b: 0.018, a: 1.0 };
  renderer.directionalLight.intensity = 0.05;
  renderer.ambientIntensity = 0.04;
  shadowSpot.near = 0.1;
  shadowSpot.far = 30;
  shadowSpot.shadowBias = 0.15;

  const scene = new Node3D();
  // 三份受光材质都加入场景，确保 PBR / Lambert / Phong 的聚光灯阴影路径都实际执行。
  const floor = new Mesh(
    Geometry.createPlane(device, 6, 6),
    new LambertMaterial({ color: [0.78, 0.78, 0.78, 1], cullMode: "none" }),
  );
  const box = new Mesh(
    Geometry.createBox(device, 1.4, 1.4, 1.4),
    new PBRMaterial({ color: [0.8, 0.25, 0.18, 1], metallic: 0.1, roughness: 0.55 }),
  ).setPosition(0, 0.7, 0.9);
  const sphere = new Mesh(
    Geometry.createSphere(device, 0.55, 32, 20),
    new PhongMaterial({ color: [0.2, 0.55, 0.9, 1], shininess: 48, specularStrength: 0.6 }),
  ).setPosition(-1.5, 0.58, 1.1);
  scene.add(floor);
  scene.add(box);
  scene.add(sphere);

  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.setPosition(0, 3.0, 6.2).lookAt(0, 0.5, 0.3);
  camera.updateCameraMatrices();

  const stageSpot = new SpotLight(
    [0, 7, -3.5],
    [0, -1, 0],
    [1.0, 0.93, 0.8],
    6.0,
    (28 * Math.PI) / 180,
    (42 * Math.PI) / 180,
  );
  stageSpot.lookAt(0, 0.3, 0.2);
  renderer.addSpotLight(stageSpot);

  device.pushErrorScope("validation");
  renderer.render(scene, camera);
  await device.queue.onSubmittedWorkDone();
  const first = { ...renderer.stats };
  const shadowOn = await readHdr(device, renderer.hdrColorTexture);
  check(
    "first frame records one perspective SpotShadowMap pass for all opaque casters",
    first.shadowBatches === 3 && first.shadowDrawCalls === 3 && first.mainDrawCalls === 3,
    first,
  );

  renderer.render(scene, camera);
  const cached = { ...renderer.stats };
  check(
    "unchanged spot shadow inputs reuse the cached depth map (shadowDrawCalls=0)",
    cached.shadowDrawCalls === 0 && cached.shadowBatches === 3,
    cached,
  );

  shadowSpot.enabled = false;
  renderer.render(scene, camera);
  await device.queue.onSubmittedWorkDone();
  const disabledStats = { ...renderer.stats };
  const shadowOff = await readHdr(device, renderer.hdrColorTexture);
  let darkenedPixels = 0;
  let deltaSum = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const on = luma(shadowOn(x, y));
      const off = luma(shadowOff(x, y));
      if (on < off - 0.02) darkenedPixels++;
      deltaSum += off - on;
    }
  }
  check(
    "disabling spotShadowEnabled skips the pass and removes visible cast shadows",
    disabledStats.shadowDrawCalls === 0 && darkenedPixels >= 20 && darkenedPixels < SIZE * SIZE * 0.8 && deltaSum > 0,
    { disabledStats, darkenedPixels, deltaSum },
  );

  shadowSpot.enabled = true;
  renderer.render(scene, camera);
  const reEnabled = { ...renderer.stats };
  check(
    "re-enabling spotShadowEnabled invalidates cache and redraws the spot shadow map",
    reEnabled.shadowDrawCalls === 3 && reEnabled.shadowBatches === 3,
    reEnabled,
  );

  stageSpot.setPosition(0.25, 7, -3.5);
  renderer.render(scene, camera);
  const movedLight = { ...renderer.stats };
  check(
    "moving the main SpotLight invalidates and redraws its shadow pass",
    movedLight.shadowDrawCalls === 3 && movedLight.shadowBatches === 3,
    movedLight,
  );

  renderer.enableShadows = true;
  box.setPosition(0.12, 0.7, 0.9);
  renderer.render(scene, camera);
  const both = { ...renderer.stats };
  check(
    "directional + spot shadows can run together: both passes redraw after a caster moves",
    both.shadowBatches === 3 && both.shadowDrawCalls === 6 && both.mainDrawCalls === 3,
    both,
  );

  const err = await device.popErrorScope();
  await device.queue.onSubmittedWorkDone();
  check("SpotLight shadow frames have no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);
  data.samples = {
    first,
    cached,
    disabledStats,
    reEnabled,
    movedLight,
    both,
    darkenedPixels,
    deltaSum,
  };

  renderer.destroy();
  scene.dispose();
  gpu.destroy();
});
