// 真实 WebGPU HDR 输出回归：TonemapPass 的 ACES+sRGB 数值、alpha 透传与错误检查
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { PipelineCache } from "../../../src/core/PipelineCache.ts";
import { TonemapPass } from "../../../src/renderer/TonemapPass.ts";

function acesFilmic(x: number): number {
  const v = Math.max(x, 0);
  return Math.min(1, Math.max(0, (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14)));
}

function linearToSrgb(x: number): number {
  const c = Math.min(1, Math.max(0, x));
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function floatToHalf(value: number): number {
  const f32 = new Float32Array([value]);
  const bits = new Uint32Array(f32.buffer)[0] ?? 0;
  const sign = (bits >>> 16) & 0x8000;
  const exponent = (bits >>> 23) & 0xff;
  const mantissa = bits & 0x7fffff;
  if (exponent === 0xff) return sign | (mantissa ? 0x7e00 : 0x7c00);
  const halfExponent = exponent - 127 + 15;
  if (halfExponent >= 31) return sign | 0x7c00;
  if (halfExponent <= 0) {
    if (halfExponent < -10) return sign;
    const m = (mantissa | 0x800000) >> (1 - halfExponent + 13);
    return sign | m;
  }
  return sign | (halfExponent << 10) | (mantissa >>> 13);
}

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 16;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-hdr");
  gpu.resize(16, 16);
  const device = gpu.device;
  const uncaptured: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  const source = device.createTexture({
    label: "hdr-tonemap-source",
    size: [1, 1],
    format: "rgba16float",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const sourceView = source.createView();
  const target = device.createTexture({
    label: "hdr-tonemap-target",
    size: [1, 1],
    format: "rgba8unorm",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const targetView = target.createView();
  const readBuffer = device.createBuffer({
    label: "hdr-tonemap-readback",
    size: 256,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });

  device.pushErrorScope("validation");
  const pipelineCache = new PipelineCache(device);
  const pass = new TonemapPass(device, pipelineCache, "rgba8unorm");

  const renderPixel = async (rgba: [number, number, number, number]) => {
    const halfData = new Uint16Array(rgba.map((channel) => floatToHalf(channel)));
    device.queue.writeTexture(
      { texture: source },
      halfData,
      { bytesPerRow: 8, rowsPerImage: 1 },
      [1, 1],
    );
    const encoder = device.createCommandEncoder();
    pass.render(encoder, sourceView, targetView);
    encoder.copyTextureToBuffer(
      { texture: target },
      { buffer: readBuffer, bytesPerRow: 256, rowsPerImage: 1 },
      { width: 1, height: 1, depthOrArrayLayers: 1 },
    );
    device.queue.submit([encoder.finish()]);
    await readBuffer.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8Array(readBuffer.getMappedRange()).slice(0, 4);
    readBuffer.unmap();
    return Array.from(bytes);
  };

  const mid = await renderPixel([0.18, 0.18, 0.18, 0.5]);
  const expectedMid = Math.round(linearToSrgb(acesFilmic(0.18)) * 255);
  check(
    "TonemapPass applies ACES+sRGB to rgba16float input (0.18 -> expected sRGB)",
    Math.abs(mid[0] - expectedMid) <= 2 && Math.abs(mid[1] - expectedMid) <= 2 && Math.abs(mid[2] - expectedMid) <= 2,
    { actual: mid, expectedGrey: expectedMid },
  );
  check("TonemapPass passes alpha through", Math.abs(mid[3] - 128) <= 1, { actualAlpha: mid[3] });

  const bright = await renderPixel([4.0, 4.0, 4.0, 1.0]);
  check(
    "TonemapPass clamps / encodes HDR values > 1 without overflow",
    bright[0] >= 248 && bright[0] <= 255 && bright[3] === 255,
    { actual: bright },
  );

  pass.destroy();
  source.destroy();
  target.destroy();
  readBuffer.destroy();
  const err = await device.popErrorScope();
  await device.queue.onSubmittedWorkDone();
  check("HDR tonemap readback has no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);
  data.samples = { mid, expectedMid, bright };
  gpu.destroy();
});
