// 像素级视觉回归：真实 ForwardRenderer HDR 目标回读 + 透明线性混合 + Tonemap 输出 + 阴影像素差异
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { ForwardRenderer } from "../../../src/renderer/ForwardRenderers.ts";
import { installDefaultPlugins } from "../../../src/plugins/index.ts";
import { TonemapPass } from "../../../src/renderer/TonemapPass.ts";
import { PipelineCache } from "../../../src/core/PipelineCache.ts";
import { Node3D } from "../../../src/scene/Node3D.ts";
import { Mesh } from "../../../src/scene/Mesh.ts";
import { Geometry } from "../../../src/scene/Geometry.ts";
import { PerspectiveCamera } from "../../../src/scene/Camera.ts";
import { BasicMaterial, LambertMaterial } from "../../../src/scene/Material.ts";
import { halfToFloat } from "../half.ts";

const SIZE = 32;

async function readHdr(device: GPUDevice, texture: GPUTexture) {
  const bytesPerRow = SIZE * 8; // rgba16float: 8 bytes / pixel；32px -> 256
  const buffer = device.createBuffer({
    label: "visual-hdr-readback",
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
  const pixel = (x: number, y: number) => {
    const offset = y * (bytesPerRow / 2) + x * 4;
    return [
      halfToFloat(raw[offset]),
      halfToFloat(raw[offset + 1]),
      halfToFloat(raw[offset + 2]),
      halfToFloat(raw[offset + 3]),
    ];
  };
  return { raw, pixel };
}

async function readRgba8(device: GPUDevice, texture: GPUTexture) {
  const bytesPerRow = 256;
  const buffer = device.createBuffer({
    label: "visual-rgba8-readback",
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
  const bytes = new Uint8Array((buffer.getMappedRange() as ArrayBuffer).slice(0));
  buffer.unmap();
  buffer.destroy();
  const pixel = (x: number, y: number) => {
    const offset = y * bytesPerRow + x * 4;
    return [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]];
  };
  return { bytes, pixel };
}

function aces(x: number): number {
  const v = Math.max(x, 0);
  return Math.min(1, Math.max(0, (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14)));
}
function srgb(x: number): number {
  const c = Math.min(1, Math.max(0, x));
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}
function approx(actual: number, expected: number, eps: number): boolean {
  return Math.abs(actual - expected) <= eps;
}
function luma(p: number[]): number {
  return 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
}

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-visual");
  gpu.resize(SIZE, SIZE);
  const device = gpu.device;
  const uncaptured: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  device.pushErrorScope("validation");
  const renderer = new ForwardRenderer(gpu);
  const { bloom } = installDefaultPlugins(renderer, { skyboxSize: null });
  renderer.enableShadows = false;
  bloom.enabled = false;
  renderer.sortOpaqueBatches = false;
  renderer.clearColor = { r: 0.2, g: 0.4, b: 0.8, a: 1.0 };
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.setPosition(0, 0, 3).lookAt(0, 0, 0);
  camera.updateCameraMatrices();

  // 4×4 屏幕覆盖四边形：opaque 与 transparent 两个材质使用同一 Mesh。
  const quad = new Geometry(device)
    .setAttribute(
      "position",
      new Float32Array([-1.5, -1.5, 0, 1.5, -1.5, 0, 1.5, 1.5, 0, -1.5, 1.5, 0]),
      3,
    )
    .setAttribute("normal", new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3)
    .setAttribute("uv", new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2)
    .setIndex(new Uint16Array([0, 1, 2, 0, 2, 3]));
  const mesh = new Mesh(quad, new BasicMaterial().setColor(0.5, 0.25, 0.1, 1));
  const scene = new Node3D();
  scene.add(mesh);

  renderer.render(scene, camera);
  await device.queue.onSubmittedWorkDone();
  const opaqueHdr = await readHdr(device, renderer.hdrColorTexture);
  const opaque = opaqueHdr.pixel(16, 16);
  check(
    "opaque Basic quad writes linear HDR values to the offscreen target",
    approx(opaque[0], 0.5, 0.02) && approx(opaque[1], 0.25, 0.02) && approx(opaque[2], 0.1, 0.02) && approx(opaque[3], 1, 0.01),
    { actual: opaque, expected: [0.5, 0.25, 0.1, 1] },
  );

  mesh.material = new BasicMaterial({ transparent: true, color: [0.5, 0.25, 0.1, 0.5] });
  renderer.render(scene, camera);
  await device.queue.onSubmittedWorkDone();
  const blendedHdr = await readHdr(device, renderer.hdrColorTexture);
  const blended = blendedHdr.pixel(16, 16);
  const expectedBlend = [0.35, 0.325, 0.45, 1];
  check(
    "transparent 0.5 alpha blends in linear HDR space over the clear color",
    expectedBlend.every((v, i) => approx(blended[i], v, 0.03)),
    { actual: blended, expected: expectedBlend },
  );

  const finalTarget = device.createTexture({
    label: "visual-tonemap-target",
    size: [SIZE, SIZE],
    format: "rgba8unorm",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const tonemapPass = new TonemapPass(device, new PipelineCache(device), "rgba8unorm");
  const encode = device.createCommandEncoder();
  tonemapPass.render(encode, renderer.hdrColorView, finalTarget.createView());
  device.queue.submit([encode.finish()]);
  await device.queue.onSubmittedWorkDone();
  const final = (await readRgba8(device, finalTarget)).pixel(16, 16);
  const expectedFinal = [0, 1, 2].map((i) => Math.round(srgb(aces(blended[i])) * 255));
  check(
    "TonemapPass end-to-end output of the rendered HDR target matches ACES+sRGB reference",
    expectedFinal.every((v, i) => Math.abs(final[i] - v) <= 2) && final[3] === 255,
    { actual: final, expected: expectedFinal },
  );

  // 阴影像素回归：同一地板/盒子的 Shadow 开 / 关，比较 HDR 亮度。
  renderer.enableShadows = true;
  renderer.clearColor = { r: 0.0156, g: 0.0194, b: 0.0277, a: 1.0 };
  const floor = new Mesh(Geometry.createPlane(device, 6, 6), new LambertMaterial().setColor(0.75, 0.75, 0.75, 1));
  const box = new Mesh(Geometry.createBox(device, 1.2, 1.2, 1.2), new LambertMaterial().setColor(0.75, 0.2, 0.2, 1)).setPosition(0, 1.0, 0);
  const shadowScene = new Node3D();
  shadowScene.add(floor);
  shadowScene.add(box);
  const shadowCamera = new PerspectiveCamera(60, 1, 0.1, 100);
  shadowCamera.setPosition(0, 2.2, 4.5).lookAt(0, 0.5, 0);
  shadowCamera.updateCameraMatrices();
  renderer.render(shadowScene, shadowCamera);
  await device.queue.onSubmittedWorkDone();
  const shadowPixels = await readHdr(device, renderer.hdrColorTexture);
  renderer.enableShadows = false;
  renderer.render(shadowScene, shadowCamera);
  await device.queue.onSubmittedWorkDone();
  const litPixels = await readHdr(device, renderer.hdrColorTexture);
  let darkerPixels = 0;
  let shadowLumaSum = 0;
  let litLumaSum = 0;
  for (let i = 0; i < SIZE * SIZE; i++) {
    const a = shadowPixels.pixel(i % SIZE, Math.floor(i / SIZE));
    const b = litPixels.pixel(i % SIZE, Math.floor(i / SIZE));
    const la = luma(a);
    const lb = luma(b);
    shadowLumaSum += la;
    litLumaSum += lb;
    if (la < lb - 0.01) darkerPixels++;
  }
  check(
    "shadow enabled visibly darkens the cast-shadow region vs shadows off",
    darkerPixels >= 10 && shadowLumaSum < litLumaSum,
    { darkerPixels, shadowLumaSum, litLumaSum },
  );

  const err = await device.popErrorScope();
  await device.queue.onSubmittedWorkDone();
  check("visual regression frames have no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);
  data.samples = { opaque, blended, expectedBlend, final, expectedFinal, darkerPixels, shadowLumaSum, litLumaSum };

  tonemapPass.destroy();
  finalTarget.destroy();
  renderer.destroy();
  gpu.destroy();
});
