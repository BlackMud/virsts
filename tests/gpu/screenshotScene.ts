// 确定性 HDR/Bloom/透明 golden 截图场景。不依赖阴影、IBL 或纹理采样，
// 输出经与 ForwardRenderer 相同的 TonemapPass + Bloom 配置，跨硬件比较时使用容差。
import type { GPUContext } from "../../src/core/GPUContext.ts";
import { ForwardRenderer } from "../../src/renderer/ForwardRenderers.ts";
import { TonemapPass } from "../../src/renderer/TonemapPass.ts";
import { PipelineCache } from "../../src/core/PipelineCache.ts";
import { Node3D } from "../../src/scene/Node3D.ts";
import { Mesh } from "../../src/scene/Mesh.ts";
import { Geometry } from "../../src/scene/Geometry.ts";
import { PerspectiveCamera } from "../../src/scene/Camera.ts";
import { BasicMaterial } from "../../src/scene/Material.ts";
import { installDefaultPlugins } from "../../src/plugins/index.ts";

function unitQuad(device: GPUDevice): Geometry {
  return new Geometry(device)
    .setAttribute(
      "position",
      new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
      3,
    )
    .setAttribute("normal", new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3)
    .setAttribute("uv", new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2)
    .setIndex(new Uint16Array([0, 1, 2, 0, 2, 3]));
}

export interface ScreenshotResult {
  width: number;
  height: number;
  /** tightly packed RGBA8 pixels（top-left origin） */
  pixels: Uint8Array;
}

export async function renderHdrScreenshot(
  gpu: GPUContext,
  width = 160,
  height = 120,
): Promise<ScreenshotResult> {
  gpu.resize(width, height);
  const device = gpu.device;
  const renderer = new ForwardRenderer(gpu);
  const { bloom } = installDefaultPlugins(renderer, { skyboxSize: null });
  renderer.enableShadows = false;
  bloom.enabled = true;
  bloom.threshold = 1.0;
  bloom.strength = 0.35;
  bloom.radius = 1.0;
  renderer.sortOpaqueBatches = false;
  renderer.clearColor = { r: 0.0156, g: 0.0194, b: 0.0277, a: 1.0 };

  const scene = new Node3D();
  const quad = unitQuad(device);
  const opaqueRed = new BasicMaterial().setColor(0.85, 0.22, 0.12, 1);
  const bright = new BasicMaterial().setColor(3.6, 2.5, 1.3, 1);
  const blue = new BasicMaterial().setColor(0.12, 0.55, 0.92, 1);
  const transparent = new BasicMaterial({
    transparent: true,
    color: [0.12, 0.62, 0.95, 0.5],
  });
  scene.add(
    new Mesh(quad, opaqueRed).setPosition(-0.95, 0.16, 0).setScale(1.55, 1.65, 1),
  );
  scene.add(
    new Mesh(quad, bright).setPosition(0.85, 0.5, 0).setScale(0.85, 0.85, 1),
  );
  scene.add(
    new Mesh(quad, blue).setPosition(0.78, -0.62, 0).setScale(0.55, 0.36, 1),
  );
  scene.add(
    new Mesh(quad, transparent).setPosition(0.1, -0.38, 0.5).setScale(2.8, 0.46, 1),
  );

  const camera = new PerspectiveCamera(60, width / height, 0.1, 100);
  camera.setPosition(0, 0, 4).lookAt(0, 0, 0);
  camera.updateCameraMatrices();
  renderer.render(scene, camera);
  await device.queue.onSubmittedWorkDone();

  // 用同一份 HDR 目标与 Bloom 视图、同一个 TonemapPass 类输出到可回读的 rgba8unorm。
  const cache = new PipelineCache(device);
  const tonemap = new TonemapPass(device, cache, "rgba8unorm");
  const target = device.createTexture({
    label: "golden-screenshot-target",
    size: [width, height],
    format: "rgba8unorm",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const targetView = target.createView();
  const encoder = device.createCommandEncoder();
  tonemap.render(
    encoder,
    renderer.hdrColorView,
    targetView,
    bloom.view,
    bloom.strength,
    renderer.exposure,
  );
  device.queue.submit([encoder.finish()]);
  await device.queue.onSubmittedWorkDone();

  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const readBuffer = device.createBuffer({
    label: "golden-screenshot-readback",
    size: bytesPerRow * height,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const copyEncoder = device.createCommandEncoder();
  copyEncoder.copyTextureToBuffer(
    { texture: target },
    { buffer: readBuffer, bytesPerRow, rowsPerImage: height },
    { width, height, depthOrArrayLayers: 1 },
  );
  device.queue.submit([copyEncoder.finish()]);
  await readBuffer.mapAsync(GPUMapMode.READ);
  const raw = new Uint8Array((readBuffer.getMappedRange() as ArrayBuffer).slice(0));
  readBuffer.unmap();

  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    pixels.set(raw.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
  }

  readBuffer.destroy();
  target.destroy();
  tonemap.destroy();
  renderer.destroy();
  scene.dispose();
  return { width, height, pixels };
}
