// 真实 WebGPU + 真实 DamagedHelmet.glb：GLTFLoader 贴图 / 渲染 / 场景 dispose 释放所有权
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { ForwardRenderer } from "../../../src/renderer/ForwardRenderers.ts";
import { GLTFLoader } from "../../../src/loader/GLTFLoader.ts";
import { Node3D } from "../../../src/scene/Node3D.ts";
import { PerspectiveCamera } from "../../../src/scene/Camera.ts";
import { fitModelToSize } from "../../../src/scene/BoundingBox.ts";
import { installDefaultPlugins } from "../../../src/plugins/index.ts";
import { Texture2D } from "../../../src/core/Texture.ts";

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 240;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-gltf");
  gpu.resize(320, 240);
  const device = gpu.device;
  const uncaptured: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  const loader = new GLTFLoader(device);
  const root = await loader.load("/models/DamagedHelmet.glb");
  let meshCount = 0;
  root.traverse((node: any) => {
    if (node.geometry) meshCount++;
  });
  check("GLTFLoader loads real DamagedHelmet with validation path", meshCount > 0, { meshCount });

  const wrapped = fitModelToSize(root, 2.0);
  wrapped.setRotation(0, 0.45, 0);
  const scene = new Node3D();
  scene.add(wrapped);
  const camera = new PerspectiveCamera(50, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 0.3, 4.0).lookAt(0, 0, 0);
  camera.updateCameraMatrices();
  const renderer = new ForwardRenderer(gpu);
  installDefaultPlugins(renderer, { skyboxSize: 32 });

  device.pushErrorScope("validation");
  renderer.render(scene, camera);
  await device.queue.onSubmittedWorkDone();
  const first = { ...renderer.stats };
  check("real GLTF scene renders main + shadow passes", first.mainDrawCalls > 0 && first.shadowDrawCalls > 0, first);

  renderer.render(scene, camera);
  await device.queue.onSubmittedWorkDone();
  const second = { ...renderer.stats };
  check("real GLTF static second frame skips shadow pass", second.shadowDrawCalls === 0 && second.mainDrawCalls === first.mainDrawCalls, { firstShadow: first.shadowDrawCalls, second });

  const textureProto: any = Texture2D.prototype;
  const originalDestroy = textureProto.destroy;
  let textureDestroyCalls = 0;
  textureProto.destroy = function () {
    textureDestroyCalls++;
    return originalDestroy.call(this);
  };
  try {
    scene.remove(wrapped);
    wrapped.dispose();
  } finally {
    textureProto.destroy = originalDestroy;
  }
  check("scene.dispose triggers Texture2D.destroy via Material.adoptTextures ownership", textureDestroyCalls >= 5, { textureDestroyCalls });
  await device.queue.onSubmittedWorkDone();

  const err = await device.popErrorScope();
  check("GLTF load/render/dispose: no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);

  data.firstFrame = first;
  data.staticFrame = second;
  data.textureDestroyCalls = textureDestroyCalls;

  renderer.destroy();
  gpu.destroy();
  await Promise.resolve();
  await Promise.resolve();
  check("destroy completes without extra error", uncaptured.length === 0, uncaptured);
});
