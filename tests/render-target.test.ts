import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import { RenderTarget } from "../src/core/RenderTarget.ts";
import { ForwardRenderer } from "../src/renderer/ForwardRenderers.ts";
import { Node3D } from "../src/scene/Node3D.ts";
import { PerspectiveCamera } from "../src/scene/Camera.ts";

test("RenderTarget creates an rgba16float HDR texture by default and destroy is idempotent", () => {
  const dev = createFakeDevice();
  const target = new RenderTarget(dev.device, 320, 180, { label: "test HDR target" });
  assert.equal(target.width, 320);
  assert.equal(target.height, 180);
  assert.equal(target.format, "rgba16float");
  assert.equal(dev.createdTextures.length, 1);
  const desc = dev.createdTextures[0].desc;
  assert.deepEqual(desc.size, [320, 180, 1]);
  assert.equal(desc.format, "rgba16float");
  assert.equal(desc.label, "test HDR target");
  assert.ok((desc.usage & GPUTextureUsage.RENDER_ATTACHMENT) !== 0);
  assert.ok((desc.usage & GPUTextureUsage.TEXTURE_BINDING) !== 0);
  assert.ok((desc.usage & GPUTextureUsage.COPY_SRC) !== 0);
  assert.ok(target.view);
  assert.notEqual(target.view, null);

  target.destroy();
  assert.equal(target.isDestroyed, true);
  assert.equal(dev.createdTextures[0].destroyCount, 1);
  target.destroy();
  assert.equal(dev.createdTextures[0].destroyCount, 1);
  assert.throws(() => target.texture, /已销毁/);
  assert.throws(() => target.view, /已销毁/);
  assert.throws(() => target.resize(10, 10), /已销毁/);
});

test("RenderTarget resizes, clamps to device limits, and rolls back on allocation failure", () => {
  const dev = createFakeDevice();
  const target = new RenderTarget(dev.device, 16, 16);
  const oldTexture = target.texture;
  const oldView = target.view;
  assert.equal(target.resize(16, 16), false);
  assert.equal(dev.createdTextures.length, 1);

  assert.equal(target.resize(32, 20), true);
  assert.equal(target.width, 32);
  assert.equal(target.height, 20);
  assert.equal(dev.createdTextures.length, 2);
  assert.equal((oldTexture as any).destroyCount, 1);
  assert.notEqual(target.view, oldView);
  assert.deepEqual(dev.createdTextures[1].desc.size, [32, 20, 1]);

  // 尺寸 clamp 到 [1, maxTextureDimension2D]
  target.resize(0, 100000);
  assert.equal(target.width, 1);
  assert.equal(target.height, dev.device.limits.maxTextureDimension2D);

  // 新纹理创建失败时保持原目标可用、不销毁旧纹理
  const beforeWidth = target.width;
  const beforeHeight = target.height;
  const beforeTexture = target.texture;
  const beforeView = target.view;
  const originalCreateTexture = dev.device.createTexture;
  dev.device.createTexture = () => {
    throw new Error("alloc boom");
  };
  try {
    assert.throws(() => target.resize(64, 64), /alloc boom/);
  } finally {
    dev.device.createTexture = originalCreateTexture;
  }
  assert.equal(target.width, beforeWidth);
  assert.equal(target.height, beforeHeight);
  assert.equal(target.texture, beforeTexture);
  assert.equal(target.view, beforeView);

  target.destroy();
  assert.equal((beforeTexture as any).destroyCount, 1);
});

test("ForwardRenderer owns an HDR target, lazily syncs canvas size on render, and destroys it", () => {
  const dev = createFakeDevice();
  const gpu: any = {
    device: dev.device,
    canvas: { width: 320, height: 180 },
    format: "bgra8unorm",
    depthFormat: "depth24plus",
    getCurrentColorView: () => ({}),
  };
  const renderer: any = new ForwardRenderer(gpu);
  const target: RenderTarget = renderer.hdrTarget;
  assert.equal(target.format, "rgba16float");
  assert.equal(target.width, 320);
  assert.equal(target.height, 180);
  const firstTexture = target.texture;

  const scene = new Node3D();
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.setPosition(0, 0, 5).lookAt(0, 0, 0);
  camera.updateCameraMatrices();
  renderer.enableShadows = false;

  gpu.canvas.width = 640;
  gpu.canvas.height = 360;
  renderer.render(scene, camera);
  assert.equal(target.width, 640);
  assert.equal(target.height, 360);
  assert.equal((firstTexture as any).destroyCount, 1, "resize destroys previous target texture");

  const resizedTexture = target.texture;
  renderer.render(scene, camera);
  assert.equal(target.width, 640, "same canvas size does not recreate target");
  assert.equal(target.texture, resizedTexture);

  renderer.destroy();
  assert.equal(target.isDestroyed, true);
  assert.equal((resizedTexture as any).destroyCount, 1);
});
