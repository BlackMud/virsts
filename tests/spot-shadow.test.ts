import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import { ForwardRenderer } from "../src/renderer/ForwardRenderers.ts";
import { PerspectiveCamera } from "../src/scene/Camera.ts";
import { Node3D } from "../src/scene/Node3D.ts";
import { Mesh } from "../src/scene/Mesh.ts";
import { Geometry } from "../src/scene/Geometry.ts";
import { BasicMaterial } from "../src/scene/Material.ts";
import { SpotLight } from "../src/scene/Light.ts";
import { SpotShadowMapManager } from "../src/plugins/shadow-spot/SpotShadowMapManager.ts";
import { createSpotShadowPlugin } from "../src/plugins/shadow-spot/SpotShadowPlugin.ts";

function makeGPU(dev: any): any {
  return {
    device: dev.device,
    canvas: { width: 320, height: 240 },
    format: "bgra8unorm",
    depthFormat: "depth24plus",
    getCurrentColorView: () => ({}),
  };
}

function makeCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.setPosition(0, 3, 6).lookAt(0, 0, 0);
  camera.updateCameraMatrices();
  return camera;
}

function makeTriangle(device: any): Geometry {
  const geometry = new Geometry(device);
  geometry.setAttribute("position", new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]), 3);
  geometry.setAttribute("normal", new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3);
  geometry.setAttribute("uv", new Float32Array([0, 0, 1, 0, 0.5, 1]), 2);
  geometry.setIndex(new Uint16Array([0, 1, 2]));
  return geometry;
}

test("ForwardRenderer records a main-spot shadow pass, reuses its cache and invalidates on light/setting/caster changes", () => {
  const dev = createFakeDevice();
  const renderer = new ForwardRenderer(makeGPU(dev));
  const shadowSpot = renderer.installPlugin(createSpotShadowPlugin());
  // 方向光阴影关闭，只验证主聚光灯的透视阴影。
  renderer.enableShadows = false;
  shadowSpot.enabled = true;
  const scene = new Node3D();
  scene.add(new Mesh(makeTriangle(dev.device), new BasicMaterial()));
  const camera = makeCamera();
  const outerAngle = 0.6; // rad -> fov 34.377°
  const spot = new SpotLight([0, 5, 2], [0, -1, -0.5], [1, 1, 1], 5, 0.3, outerAngle);
  renderer.addSpotLight(spot);

  renderer.render(scene, camera);
  let stats = { ...renderer.stats };
  assert.equal(stats.shadowBatches, 1);
  assert.equal(stats.shadowDrawCalls, 1);
  assert.equal(stats.mainDrawCalls, 1);
  assert.equal(stats.drawCalls, 2);
  assert.equal(dev.renderPasses.filter((p: any) => p.desc.label === "SpotShadowMap Pass").length, 1);
  assert.equal(dev.renderPasses.filter((p: any) => p.desc.label === "ShadowMap Pass").length, 0);
  assert.ok(
    Math.abs(shadowSpot.manager.camera.fov - (outerAngle * 2 * 180) / Math.PI) < 1e-6,
    "spot shadow camera fov tracks 2 * outerAngle",
  );

  renderer.render(scene, camera);
  stats = { ...renderer.stats };
  assert.equal(stats.shadowDrawCalls, 0, "unchanged spot light/casters reuse cached depth map");
  assert.equal(dev.renderPasses.filter((p: any) => p.desc.label === "SpotShadowMap Pass").length, 1);

  spot.setPosition(1, 5, 2);
  renderer.render(scene, camera);
  stats = { ...renderer.stats };
  assert.equal(stats.shadowDrawCalls, 1, "moving the main spot light invalidates its shadow pass");
  assert.equal(dev.renderPasses.filter((p: any) => p.desc.label === "SpotShadowMap Pass").length, 2);

  shadowSpot.enabled = false;
  renderer.render(scene, camera);
  stats = { ...renderer.stats };
  assert.equal(stats.shadowDrawCalls, 0);
  assert.equal(stats.shadowBatches, 1, "opaque caster collection stays available while spot shadow is off");
  assert.equal(dev.renderPasses.filter((p: any) => p.desc.label === "SpotShadowMap Pass").length, 2);

  shadowSpot.enabled = true;
  renderer.render(scene, camera);
  stats = { ...renderer.stats };
  assert.equal(stats.shadowDrawCalls, 1, "re-enabling forces one fresh spot shadow pass");
  assert.equal(dev.renderPasses.filter((p: any) => p.desc.label === "SpotShadowMap Pass").length, 3);

  renderer.destroy();
});

test("SpotShadowMapManager validates near/far/bias ranges and exposes perspective depth settings", () => {
  const dev = createFakeDevice();
  const manager = new SpotShadowMapManager(
    dev.device,
    { getRenderPipeline: () => ({}) } as any,
    { kind: "model-layout" } as any,
    { bindGroupLayout: { kind: "skin-layout" } } as any,
    512,
  );
  assert.equal(manager.mapSize, 512);
  assert.equal(manager.enabled, true);
  assert.equal(manager.texelSize, 1 / 512);
  manager.near = -1;
  assert.ok(manager.near > 0);
  manager.far = 0;
  assert.ok(manager.far > manager.near);
  manager.shadowBias = -5;
  assert.equal(manager.shadowBias, 0);
  const before = manager.settingsRevision;
  manager.shadowBias = 0.25;
  assert.equal(manager.shadowBias, 0.25);
  assert.ok(manager.settingsRevision > before);
  manager.destroy();
});
