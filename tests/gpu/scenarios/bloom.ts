// 真实 WebGPU Bloom 像素回归：亮部提取 / 双向模糊 / 阈值 / Tonemap 合成
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { PipelineCache } from "../../../src/core/PipelineCache.ts";
import { BloomPass } from "../../../src/plugins/bloom/BloomPass.ts";
import { TonemapPass } from "../../../src/renderer/TonemapPass.ts";
import { floatToHalf } from "../half.ts";

function writeRgba16Pixel(data: Uint16Array, index: number, rgba: [number, number, number, number]): void {
  for (let i = 0; i < 4; i++) data[index + i] = floatToHalf(rgba[i]);
}

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 16;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-bloom");
  gpu.resize(16, 16);
  const device = gpu.device;
  const uncaptured: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  const SIZE = 8;
  const source = device.createTexture({
    label: "bloom-source",
    size: [SIZE, SIZE],
    format: "rgba16float",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const pixels = new Uint16Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) writeRgba16Pixel(pixels, i * 4, [0.02, 0.02, 0.02, 1]);
  // 4x4 亮块（4.0 HDR）周围是暗背景，用于观察 Bloom 光晕。
  for (let y = 2; y <= 5; y++) {
    for (let x = 2; x <= 5; x++) writeRgba16Pixel(pixels, (y * SIZE + x) * 4, [4, 4, 4, 1]);
  }
  device.queue.writeTexture(
    { texture: source },
    pixels,
    { bytesPerRow: SIZE * 8, rowsPerImage: SIZE },
    [SIZE, SIZE],
  );
  const sourceView = source.createView();

  const cache = new PipelineCache(device);
  const bloomPass = new BloomPass(device, cache, SIZE, SIZE);
  const tonemapPass = new TonemapPass(device, cache, "rgba8unorm");
  const target = device.createTexture({
    label: "bloom-tonemap-target",
    size: [SIZE, SIZE],
    format: "rgba8unorm",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const targetView = target.createView();
  const readBuffer = device.createBuffer({
    label: "bloom-readback",
    size: 256 * SIZE,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });

  device.pushErrorScope("validation");
  const readFrame = async (options: { bloom: boolean; threshold?: number; strength?: number; radius?: number }) => {
    const encoder = device.createCommandEncoder();
    let bloomDraws = 0;
    if (options.bloom) {
      bloomDraws = bloomPass.render(encoder, sourceView, {
        threshold: options.threshold ?? 1.0,
        radius: options.radius ?? 1.0,
      });
    }
    tonemapPass.render(
      encoder,
      sourceView,
      targetView,
      options.bloom ? bloomPass.bloomView : undefined,
      options.bloom ? (options.strength ?? 1.0) : 0,
    );
    encoder.copyTextureToBuffer(
      { texture: target },
      { buffer: readBuffer, bytesPerRow: 256, rowsPerImage: SIZE },
      { width: SIZE, height: SIZE, depthOrArrayLayers: 1 },
    );
    device.queue.submit([encoder.finish()]);
    await readBuffer.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8Array(readBuffer.getMappedRange()).slice();
    readBuffer.unmap();
    const pixel = (x: number, y: number) => {
      const offset = y * 256 + x * 4;
      return [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]];
    };
    return {
      bloomDraws,
      center: pixel(4, 4),
      neighbor: pixel(6, 4),
      corner: pixel(0, 0),
    };
  };

  const noBloom = await readFrame({ bloom: false });
  const withBloom = await readFrame({ bloom: true, threshold: 1.0, strength: 1.0, radius: 1.0 });
  const highThreshold = await readFrame({ bloom: true, threshold: 10.0, strength: 1.0, radius: 1.0 });

  check("BloomPass reports half-resolution targets and emits 3 passes", bloomPass.width === 4 && bloomPass.height === 4 && withBloom.bloomDraws === 3, { width: bloomPass.width, height: bloomPass.height, draws: withBloom.bloomDraws });
  check(
    "Bloom brightens a dark neighbor pixel via extract + separable blur",
    withBloom.neighbor[0] > noBloom.neighbor[0] + 5,
    { noBloomNeighbor: noBloom.neighbor, bloomNeighbor: withBloom.neighbor },
  );
  check(
    "Bloom keeps the bright center bright and alpha opaque",
    withBloom.center[0] >= noBloom.center[0] - 2 && withBloom.center[3] === 255,
    { noBloomCenter: noBloom.center, bloomCenter: withBloom.center },
  );
  check(
    "Bloom threshold above the HDR peak suppresses the halo",
    Math.abs(highThreshold.neighbor[0] - noBloom.neighbor[0]) <= 1,
    { noBloomNeighbor: noBloom.neighbor, highThresholdNeighbor: highThreshold.neighbor },
  );
  const disabledAgain = await readFrame({ bloom: false });
  check(
    "Bloom disabled path matches the no-bloom reference",
    noBloom.neighbor[0] === disabledAgain.neighbor[0] &&
      noBloom.corner[0] === disabledAgain.corner[0],
    { noBloom: noBloom.neighbor, disabledAgain: disabledAgain.neighbor },
  );

  const err = await device.popErrorScope();
  await device.queue.onSubmittedWorkDone();
  check("Bloom pipeline/readback has no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);
  data.samples = { noBloom, withBloom, highThreshold };

  bloomPass.destroy();
  tonemapPass.destroy();
  source.destroy();
  target.destroy();
  readBuffer.destroy();
  gpu.destroy();
});
