// 真实 GPU timestamp-query 基准：shadow / main / bloom / tonemap 的 GPU 时长（ms）
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { ForwardRenderer } from "../../../src/renderer/ForwardRenderers.ts";
import { Node3D } from "../../../src/scene/Node3D.ts";
import { Mesh } from "../../../src/scene/Mesh.ts";
import { Geometry } from "../../../src/scene/Geometry.ts";
import { PerspectiveCamera } from "../../../src/scene/Camera.ts";
import { BasicMaterial } from "../../../src/scene/Material.ts";
import { Skybox } from "../../../src/scene/Skybox.ts";
import type { GpuFrameTimings } from "../../../src/renderer/GpuTimestampProfiler.ts";

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function summarize(samples: GpuFrameTimings[]) {
  const value = (key: string) =>
    median(samples.filter((s) => typeof s[key] === "number").map((s) => s[key] as number));
  const presentKeys = Object.keys(samples[0] ?? {});
  const totals = samples.map((s) =>
    Object.values(s).reduce<number>((sum, v) => sum + (v ?? 0), 0),
  );
  const result: Record<string, any> = {
    frames: samples.length,
    medianFrameGpuMs: median(totals),
  };
  for (const key of presentKeys) result[`${key}Ms`] = value(key);
  return result;
}

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 240;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-gpu-timing", {
    enableTimestampQuery: true,
  });
  gpu.resize(320, 240);
  if (!gpu.timestampQueryEnabled) {
    check("timestamp-query unsupported: GPU timing scenario skipped", true, { skipped: true });
    gpu.destroy();
    return;
  }
  check("timestamp-query enabled on device", gpu.timestampQueryEnabled === true);

  const device = gpu.device;
  const uncaptured: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  const renderer = new ForwardRenderer(gpu);
  renderer.batcher.frustumCulling = false;
  renderer.skybox = Skybox.createProceduralSky(device, 64);
  const scene = new Node3D();
  const camera = new PerspectiveCamera(60, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 2.5, 10).lookAt(0, 0, 0);
  camera.updateCameraMatrices();

  const cube = Geometry.createBox(device, 0.5, 0.5, 0.5);
  const sphere = Geometry.createSphere(device, 0.3, 8, 6);
  const plane = Geometry.createPlane(device, 0.6, 0.6);
  const geometries = [cube, sphere, plane];

  // 64 个共享 Geometry+Material 的实例 + 4 材质 × 3 Geometry 的 12 个不透明批次 + 6 个透明物体。
  const instancedMaterial = new BasicMaterial().setColor(0.5, 0.65, 0.8, 1);
  for (let i = 0; i < 64; i++) {
    const x = (i % 8 - 3.5) * 0.8;
    const y = (Math.floor(i / 8) - 3.5) * 0.55;
    scene.add(new Mesh(cube, instancedMaterial).setPosition(x, y, 0));
  }
  const uniqueMaterials = [
    new BasicMaterial().setColor(0.9, 0.25, 0.2, 1),
    new BasicMaterial().setColor(0.2, 0.8, 0.3, 1),
    new BasicMaterial().setColor(0.2, 0.45, 0.9, 1),
    new BasicMaterial().setColor(0.95, 0.75, 0.15, 1),
  ];
  let uniqueIndex = 0;
  let movingMesh: Mesh | null = null;
  for (const material of uniqueMaterials) {
    for (const geometry of geometries) {
      const x = (uniqueIndex % 6 - 2.5) * 0.95;
      const y = 2.3 + Math.floor(uniqueIndex / 6) * 0.7;
      const mesh = new Mesh(geometry, material).setPosition(x, y, 0);
      scene.add(mesh);
      if (!movingMesh) movingMesh = mesh;
      uniqueIndex++;
    }
  }
  for (let i = 0; i < 6; i++) {
    const material = new BasicMaterial({
      transparent: true,
      color: [0.2 + i * 0.1, 0.5, 0.9 - i * 0.08, 0.45],
    });
    scene.add(new Mesh(sphere, material).setPosition(-2.5 + i, -0.4, -1 + i * 0.4));
  }

  const renderFrame = async () => {
    renderer.render(scene, camera);
    const timing = await renderer.readGpuTiming();
    await device.queue.onSubmittedWorkDone();
    return { timing, stats: { ...renderer.stats } };
  };

  // 预热（含管线编译 / 首帧阴影图生成）；预热后再开启 profiler。
  for (let i = 0; i < 4; i++) await renderFrame();
  check("ForwardRenderer.enableGpuTiming() succeeds with timestamp-query device", renderer.enableGpuTiming(true));

  device.pushErrorScope("validation");
  const staticSamples: GpuFrameTimings[] = [];
  const staticCpu: number[] = [];
  for (let i = 0; i < 8; i++) {
    const { timing, stats } = await renderFrame();
    if (timing) staticSamples.push(timing);
    staticCpu.push(stats.cpuRenderMs);
  }
  const staticWithShadow = staticSamples.filter((s) => "shadow" in s).length;
  check(
    "static frames time main/bloom/tonemap and skip shadow timestamps",
    staticSamples.length === 8 &&
      staticWithShadow === 0 &&
      staticSamples.every((s) => ["main", "bloom", "tonemap"].every((k) => typeof s[k] === "number" && Number.isFinite(s[k]))),
    { samples: staticSamples },
  );

  const movingBase = movingMesh!.position.slice();
  const shadowSamples: GpuFrameTimings[] = [];
  for (let i = 0; i < 8; i++) {
    movingMesh!.setPosition(movingBase[0]! + i * 0.002, movingBase[1]!, movingBase[2]!);
    const { timing } = await renderFrame();
    if (timing) shadowSamples.push(timing);
  }
  check(
    "moving-caster frames time shadow/main/bloom/tonemap on the GPU",
    shadowSamples.length === 8 &&
      shadowSamples.every((s) => ["shadow", "main", "bloom", "tonemap"].every((k) => typeof s[k] === "number" && Number.isFinite(s[k]))),
    { samples: shadowSamples },
  );

  const gpuStatic = summarize(staticSamples);
  const gpuShadow = summarize(shadowSamples);
  const gpuTiming = { static: gpuStatic, shadowInvalidating: gpuShadow, cpuMedianRenderMs: median(staticCpu) };
  data.gpuTiming = gpuTiming;
  check(
    "GPU timestamp medians are finite non-negative and frame total > 0",
    [gpuStatic, gpuShadow].every(
      (s) =>
        Number.isFinite(s.medianFrameGpuMs) &&
        s.medianFrameGpuMs > 0 &&
        Object.entries(s).every(([key, value]) => key === "frames" || (typeof value === "number" && Number.isFinite(value) && value >= 0)),
    ),
    gpuTiming,
  );

  const err = await device.popErrorScope();
  check("GPU timing passes have no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);
  renderer.destroy();
  gpu.destroy();
  await Promise.resolve();
  await Promise.resolve();
  check("GPU timing destroy completes without extra error", uncaptured.length === 0, uncaptured);
});
