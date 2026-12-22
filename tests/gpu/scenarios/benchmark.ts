// 简单合成场景基准：多实例 / 多批次 / 透明物体 / 阴影 caster。
// 输出 renderer.stats 的稳态中位数，并对 sortOpaqueBatches on/off 做 A/B。
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { ForwardRenderer } from "../../../src/renderer/ForwardRenderers.ts";
import { Node3D } from "../../../src/scene/Node3D.ts";
import { Mesh } from "../../../src/scene/Mesh.ts";
import { Geometry } from "../../../src/scene/Geometry.ts";
import { PerspectiveCamera } from "../../../src/scene/Camera.ts";
import { BasicMaterial } from "../../../src/scene/Material.ts";
import { installDefaultPlugins } from "../../../src/plugins/index.ts";

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function summarize(snapshots: any[]) {
  const last = snapshots.at(-1);
  return {
    frames: snapshots.length,
    medianCpuRenderMs: median(snapshots.map((s) => s.cpuRenderMs)),
    medianCpuEncodeMs: median(snapshots.map((s) => s.cpuEncodeMs)),
    opaqueBatches: last.opaqueBatches,
    transparentBatches: last.transparentBatches,
    shadowBatches: last.shadowBatches,
    mainDrawCalls: last.mainDrawCalls,
    shadowDrawCalls: last.shadowDrawCalls,
    drawCalls: last.drawCalls,
    mainVertexBindCalls: last.mainVertexBindCalls,
    mainIndexBindCalls: last.mainIndexBindCalls,
    mainPipelineSwitches: last.mainPipelineSwitches,
    materialBindSwitches: last.materialBindSwitches,
  };
}

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 240;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-benchmark");
  gpu.resize(320, 240);
  const device = gpu.device;
  const uncaptured: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  const renderer = new ForwardRenderer(gpu);
  installDefaultPlugins(renderer, { skyboxSize: 64 });
  renderer.batcher.frustumCulling = false; // 稳定基准：让所有合成物体进入主通道
  const scene = new Node3D();
  const camera = new PerspectiveCamera(60, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 2.5, 10).lookAt(0, 0, 0);
  camera.updateCameraMatrices();

  const cube = Geometry.createBox(device, 0.5, 0.5, 0.5);
  const sphere = Geometry.createSphere(device, 0.3, 8, 6);
  const plane = Geometry.createPlane(device, 0.6, 0.6);
  const geometries = [cube, sphere, plane];

  // 64 个共享 Geometry + Material 的实例：应合批为 1 个 draw（instanceCount=64）。
  const instancedMaterial = new BasicMaterial().setColor(0.5, 0.65, 0.8, 1);
  for (let i = 0; i < 64; i++) {
    const x = (i % 8 - 3.5) * 0.8;
    const y = (Math.floor(i / 8) - 3.5) * 0.55;
    scene.add(new Mesh(cube, instancedMaterial).setPosition(x, y, 0));
  }

  // 4 个 Basic 材质 × 3 个 Geometry：12 个不透明批次（同 pipeline，不同材质/几何组合）。
  const uniqueMaterials = [
    new BasicMaterial().setColor(0.9, 0.25, 0.2, 1),
    new BasicMaterial().setColor(0.2, 0.8, 0.3, 1),
    new BasicMaterial().setColor(0.2, 0.45, 0.9, 1),
    new BasicMaterial().setColor(0.95, 0.75, 0.15, 1),
  ];
  let uniqueIndex = 0;
  for (const material of uniqueMaterials) {
    for (const geometry of geometries) {
      const x = (uniqueIndex % 6 - 2.5) * 0.95;
      const y = 2.3 + Math.floor(uniqueIndex / 6) * 0.7;
      scene.add(new Mesh(geometry, material).setPosition(x, y, 0));
      uniqueIndex++;
    }
  }

  // 6 个不同透明材质：按深度排序后通常为 6 个批次，给透明路径一定负载。
  for (let i = 0; i < 6; i++) {
    const material = new BasicMaterial({
      transparent: true,
      color: [0.2 + i * 0.1, 0.5, 0.9 - i * 0.08, 0.45],
    });
    scene.add(new Mesh(sphere, material).setPosition(-2.5 + i, -0.4, -1 + i * 0.4));
  }

  const renderFrame = async () => {
    renderer.render(scene, camera);
    const snapshot = { ...renderer.stats };
    await device.queue.onSubmittedWorkDone();
    return snapshot;
  };

  // 渲染 4 帧预热（首帧含管线编译 / 阴影图生成 / 绑定组创建）。
  for (let i = 0; i < 4; i++) await renderFrame();

  device.pushErrorScope("validation");
  const sortedSnapshots: any[] = [];
  for (let i = 0; i < 30; i++) sortedSnapshots.push(await renderFrame());
  const sorted = summarize(sortedSnapshots);

  renderer.sortOpaqueBatches = false;
  for (let i = 0; i < 2; i++) await renderFrame();
  const unsortedSnapshots: any[] = [];
  for (let i = 0; i < 15; i++) unsortedSnapshots.push(await renderFrame());
  const unsorted = summarize(unsortedSnapshots);
  renderer.sortOpaqueBatches = true;

  const err = await device.popErrorScope();
  check("benchmark renders with no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);
  check(
    "benchmark steady state: 13 opaque + 6 transparent batches, 19 main draws, shadow cached (0 draws)",
    sorted.opaqueBatches === 13 &&
      sorted.transparentBatches === 6 &&
      sorted.shadowBatches === 13 &&
      sorted.mainDrawCalls === 19 &&
      sorted.shadowDrawCalls === 0,
    sorted,
  );
  check(
    "L2 sorting reduces vertex/index binds in benchmark A/B (opaque 9/3 vs 36/12 + transparent 3/1)",
    sorted.mainVertexBindCalls === 12 &&
      sorted.mainIndexBindCalls === 4 &&
      unsorted.mainVertexBindCalls === 39 &&
      unsorted.mainIndexBindCalls === 13,
    {
      sorted: { vertex: sorted.mainVertexBindCalls, index: sorted.mainIndexBindCalls, material: sorted.materialBindSwitches },
      unsorted: { vertex: unsorted.mainVertexBindCalls, index: unsorted.mainIndexBindCalls, material: unsorted.materialBindSwitches },
    },
  );
  check(
    "benchmark timings are finite non-negative numbers",
    Number.isFinite(sorted.medianCpuRenderMs) && sorted.medianCpuRenderMs >= 0 &&
      Number.isFinite(sorted.medianCpuEncodeMs) && sorted.medianCpuEncodeMs >= 0 &&
      Number.isFinite(unsorted.medianCpuRenderMs) && unsorted.medianCpuRenderMs >= 0,
    { sorted, unsorted },
  );

  data.benchmark = {
    note: "median CPU wall time over steady frames (after warmup); first-frame shader/pipeline work excluded by warmup; not a GPU timestamp measurement",
    warmupFrames: 4,
    sortedFrames: 30,
    unsortedFrames: 15,
    sorted,
    unsorted,
  };

  renderer.destroy();
  gpu.destroy();
});
