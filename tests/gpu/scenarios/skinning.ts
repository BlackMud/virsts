// 真实 GPU 骨骼蒙皮回归：解析 Fox 的 skin/animations → 播放不同关键帧 → HDR 回读像素变化 → 蒙皮阴影
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { ForwardRenderer } from "../../../src/renderer/ForwardRenderers.ts";
import { installDefaultPlugins } from "../../../src/plugins/index.ts";
import { GLTFLoader } from "../../../src/loader/GLTFLoader.ts";
import { AnimationMixer } from "../../../src/animation/Animation.ts";
import { Node3D } from "../../../src/scene/Node3D.ts";
import { Mesh } from "../../../src/scene/Mesh.ts";
import { PerspectiveCamera } from "../../../src/scene/Camera.ts";
import { fitModelToSize } from "../../../src/scene/BoundingBox.ts";
import { halfToFloat } from "../half.ts";

const WIDTH = 160;
const HEIGHT = 120;

async function readHdr(device: GPUDevice, texture: GPUTexture): Promise<Float32Array> {
  const bytesPerRow = WIDTH * 8; // 160 * 8 = 1280，256 对齐
  const buffer = device.createBuffer({
    label: "skinning-readback",
    size: bytesPerRow * HEIGHT,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer(
    { texture },
    { buffer, bytesPerRow, rowsPerImage: HEIGHT },
    { width: WIDTH, height: HEIGHT, depthOrArrayLayers: 1 },
  );
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const raw = new Uint16Array((buffer.getMappedRange() as ArrayBuffer).slice(0));
  buffer.unmap();
  buffer.destroy();
  const pixels = new Float32Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const src = y * (bytesPerRow / 2) + x * 4;
      const dst = (y * WIDTH + x) * 4;
      pixels[dst] = halfToFloat(raw[src]);
      pixels[dst + 1] = halfToFloat(raw[src + 1]);
      pixels[dst + 2] = halfToFloat(raw[src + 2]);
      pixels[dst + 3] = halfToFloat(raw[src + 3]);
    }
  }
  return pixels;
}

function imageDiff(
  a: Float32Array,
  b: Float32Array,
): { meanAbs: number; changedPixels: number; maxDiff: number } {
  let sum = 0;
  let changedPixels = 0;
  let maxDiff = 0;
  for (let p = 0; p < WIDTH * HEIGHT; p++) {
    let worst = 0;
    for (let c = 0; c < 3; c++) {
      const diff = Math.abs((a[p * 4 + c] ?? 0) - (b[p * 4 + c] ?? 0));
      sum += diff;
      if (diff > maxDiff) maxDiff = diff;
      if (diff > worst) worst = diff;
    }
    if (worst > 0.02) changedPixels++;
  }
  return { meanAbs: sum / (WIDTH * HEIGHT * 3), changedPixels, maxDiff };
}

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-skinning");
  gpu.resize(WIDTH, HEIGHT);
  const device = gpu.device;
  const uncaptured: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  const loader = new GLTFLoader(device);
  const response = await fetch("/models/Fox.glb");
  const rawRoot = await loader.parseGLB(await response.arrayBuffer());
  const clips = loader.getAnimations(rawRoot);
  let skinnedMeshes = 0;
  let jointCount = 0;
  let hasSkinAttributes = false;
  rawRoot.traverse((node) => {
    if (node instanceof Mesh && node.skin) {
      skinnedMeshes++;
      jointCount = node.skin.jointCount;
      hasSkinAttributes = node.geometry.hasSkinAttributes;
    }
  });
  check(
    "GLTFLoader parses Fox skin + JOINTS_0/WEIGHTS_0 + 3 animation clips",
    skinnedMeshes > 0 &&
      hasSkinAttributes &&
      jointCount === 24 &&
      clips.length === 3 &&
      clips.map((clip) => clip.name).join(",") === "Survey,Walk,Run",
    { skinnedMeshes, jointCount, hasSkinAttributes, clips: clips.map((c) => ({ name: c.name, duration: c.duration, channels: c.channels.length })) },
  );

  const scene = new Node3D();
  const actor = fitModelToSize(rawRoot, 2.4);
  scene.add(actor);
  const camera = new PerspectiveCamera(45, WIDTH / HEIGHT, 0.1, 100);
  camera.setPosition(0, 1.65, 5.2).lookAt(0, 0.65, 0);
  camera.updateCameraMatrices();

  const renderer = new ForwardRenderer(gpu);
  const { bloom } = installDefaultPlugins(renderer, { skyboxSize: null });
  bloom.enabled = false;
  renderer.enableShadows = true;
  renderer.directionalLight.setDirection(0.6, 1.0, 0.8);
  renderer.directionalLight.intensity = 2.5;
  renderer.ambientIntensity = 0.35;
  renderer.clearColor = { r: 0.02, g: 0.025, b: 0.035, a: 1.0 };

  const mixer = new AnimationMixer(clips);
  mixer.play(0, 0);
  device.pushErrorScope("validation");

  const renderFrame = async (): Promise<{ pixels: Float32Array; shadowDrawCalls: number; shadowBatches: number }> => {
    renderer.render(scene, camera);
    await device.queue.onSubmittedWorkDone();
    const pixels = await readHdr(device, renderer.hdrColorTexture);
    return {
      pixels,
      shadowDrawCalls: renderer.stats.shadowDrawCalls,
      shadowBatches: renderer.stats.shadowBatches,
    };
  };

  const a = await renderFrame();
  mixer.setTime(0.6);
  const b = await renderFrame();
  mixer.play(1, 0.35);
  const c = await renderFrame();
  const d = await renderFrame();

  const diffAB = imageDiff(a.pixels, b.pixels);
  const diffAC = imageDiff(a.pixels, c.pixels);
  check(
    "playing Survey at t=0 → t=0.6 changes the rendered skinned image",
    diffAB.meanAbs > 0.002 && diffAB.changedPixels > 10,
    diffAB,
  );
  check(
    "switching to Walk at t=0.35 changes the rendered pose again",
    diffAC.meanAbs > 0.002 && diffAC.changedPixels > 10,
    diffAC,
  );
  check(
    "animated skinned meshes invalidate and redraw directional shadows each frame",
    a.shadowBatches >= 1 && a.shadowDrawCalls >= 1 && b.shadowDrawCalls >= 1 && c.shadowDrawCalls >= 1 && d.shadowDrawCalls >= 1,
    { a: a.shadowDrawCalls, b: b.shadowDrawCalls, c: c.shadowDrawCalls, d: d.shadowDrawCalls, shadowBatches: a.shadowBatches },
  );

  const err = await device.popErrorScope();
  await device.queue.onSubmittedWorkDone();
  check("skinned main + skinned shadow pipelines have no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);
  data.samples = { clips: clips.map((c) => ({ name: c.name, duration: c.duration })), diffAB, diffAC, shadowDraws: [a.shadowDrawCalls, b.shadowDrawCalls, c.shadowDrawCalls, d.shadowDrawCalls] };

  renderer.destroy();
  scene.dispose();
  gpu.destroy();
});
