import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import { ForwardRenderer } from "../src/renderer/ForwardRenderers.ts";
import { PerspectiveCamera } from "../src/scene/Camera.ts";
import { Node3D } from "../src/scene/Node3D.ts";
import { Mesh } from "../src/scene/Mesh.ts";
import { Geometry } from "../src/scene/Geometry.ts";
import { BasicMaterial } from "../src/scene/Material.ts";
import { createBloomPlugin } from "../src/plugins/bloom/BloomPlugin.ts";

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
  camera.setPosition(0, 0, 6).lookAt(0, 0, 0);
  camera.updateCameraMatrices();
  return camera;
}

function makeGeometry(device: any, attributes = ["position", "normal", "uv"]): Geometry {
  const geometry = new Geometry(device);
  geometry.setAttribute(
    "position",
    new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
    3,
  );
  if (attributes.includes("normal")) {
    geometry.setAttribute(
      "normal",
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      3,
    );
  }
  if (attributes.includes("uv")) {
    geometry.setAttribute("uv", new Float32Array([0, 0, 1, 0, 0.5, 1]), 2);
  }
  geometry.setIndex(new Uint16Array([0, 1, 2]));
  return geometry;
}

test("ForwardRenderer.stats counts main/shadow commands and skips unchanged shadow frames", () => {
  const dev = createFakeDevice();
  const renderer = new ForwardRenderer(makeGPU(dev) as any);
  const bloom = renderer.installPlugin(createBloomPlugin());
  const scene = new Node3D();
  scene.add(new Mesh(makeGeometry(dev.device), new BasicMaterial()));
  const camera = makeCamera();

  renderer.render(scene, camera);
  const first = { ...renderer.stats }; // stats object is reused per frame
  assert.equal(first.opaqueBatches, 1);
  assert.equal(first.transparentBatches, 0);
  assert.equal(first.shadowBatches, 1);
  assert.equal(first.mainDrawCalls, 1);
  assert.equal(first.mainVertexBindCalls, 3, "position + normal + uv");
  assert.equal(first.mainIndexBindCalls, 1);
  assert.equal(first.mainPipelineSwitches, 1);
  assert.equal(first.materialBindSwitches, 1);
  assert.equal(first.shadowDrawCalls, 1);
  assert.equal(first.shadowVertexBindCalls, 1, "L3 shadow pass binds position only");
  assert.equal(first.shadowIndexBindCalls, 1);
  assert.equal(first.shadowPipelineSwitches, 1);
  assert.equal(first.drawCalls, 2);
  assert.equal(first.vertexBindCalls, 4);
  assert.equal(first.indexBindCalls, 2);
  assert.equal(first.pipelineSwitches, 2);
  assert.equal(first.postProcessDrawCalls, 4, "Bloom extract + blur H + blur V + tonemap");
  assert.ok(Number.isFinite(first.cpuRenderMs) && first.cpuRenderMs >= 0);
  assert.ok(Number.isFinite(first.cpuEncodeMs) && first.cpuEncodeMs >= 0);
  assert.equal(dev.renderPasses.length, 6, "shadow + HDR main + 3 Bloom passes + tonemap on first frame");
  assert.equal(dev.renderPasses.at(-1).desc.label, "Tonemap Output Pass");
  assert.equal(dev.renderPasses.at(-1).drawCalls, 1, "tonemap full-screen triangle is one draw");
  const bloomPasses = dev.renderPasses.filter((p: any) => p.desc.label?.startsWith("Bloom "));
  assert.deepEqual(
    bloomPasses.map((p: any) => p.desc.label),
    ["Bloom Extract Pass", "Bloom Blur Horizontal Pass", "Bloom Blur Vertical Pass"],
  );
  assert.ok(bloomPasses.every((p: any) => p.drawCalls === 1));
  const tonemapPipeline = dev.createdRenderPipelines.find(
    (desc: any) => desc.label === "TonemapPipeline",
  );
  assert.ok(tonemapPipeline);
  assert.equal(tonemapPipeline.fragment.targets[0].format, "bgra8unorm");
  const hdrMainPipelines = dev.createdRenderPipelines.filter(
    (desc: any) => desc.fragment && desc.depthStencil !== undefined,
  );
  assert.ok(hdrMainPipelines.length > 0);
  for (const desc of hdrMainPipelines) {
    assert.equal(desc.fragment.targets[0].format, "rgba16float", "main pass pipelines target the HDR color attachment");
  }
  const frameBindGroups = dev.createdBindGroups.filter(
    (desc: any) => desc.label === "ForwardRenderer @group(0) bindGroup",
  );
  assert.ok(frameBindGroups.length > 0);
  for (const desc of frameBindGroups) {
    assert.equal(desc.entries.length, 9, "frame bind group must include envMap/envSampler + directional shadow + spot shadow bindings");
    const bindings = desc.entries.map((entry: any) => entry.binding).sort((a: number, b: number) => a - b);
    assert.deepEqual(bindings, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  }

  const statsRef = renderer.stats;
  renderer.render(scene, camera);
  const second = { ...renderer.stats };
  assert.equal(renderer.stats, statsRef, "stats object is reused");
  assert.equal(dev.renderPasses.length, 11, "static shadow cache skips shadow but HDR main + 3 Bloom + tonemap still run");
  assert.equal(second.shadowDrawCalls, 0);
  assert.equal(second.shadowVertexBindCalls, 0);
  assert.equal(second.shadowIndexBindCalls, 0);
  assert.equal(second.shadowPipelineSwitches, 0);
  assert.equal(second.mainDrawCalls, 1);
  assert.equal(second.mainVertexBindCalls, 3);
  assert.equal(second.mainIndexBindCalls, 1);
  assert.equal(second.drawCalls, 1);
  assert.equal(second.vertexBindCalls, 3);
  assert.equal(second.indexBindCalls, 1);
  assert.equal(second.pipelineSwitches, 1);
  assert.equal(second.postProcessDrawCalls, 4);

  bloom.enabled = false;
  renderer.render(scene, camera);
  const noBloom = { ...renderer.stats };
  assert.equal(noBloom.postProcessDrawCalls, 1, "bloomEnabled=false skips all Bloom passes");
  assert.equal(dev.renderPasses.length, 13, "disabled Bloom adds only HDR main + tonemap passes");
  assert.equal(noBloom.shadowDrawCalls, 0);
  bloom.enabled = true;
});

test("L2 opaque sorting reduces pipeline switches by grouping actual pipeline variants", () => {
  const makeScene = (device: any) => {
    const scene = new Node3D();
    const m1 = new BasicMaterial();
    const m2 = new BasicMaterial();
    const m3 = new BasicMaterial();
    const gA = makeGeometry(device, ["position", "normal"]); // layout P1
    const gC = makeGeometry(device, ["position", "uv"]); // layout P2
    const gB = makeGeometry(device, ["position", "normal"]); // layout P1
    scene.add(new Mesh(gA, m1));
    scene.add(new Mesh(gC, m2));
    scene.add(new Mesh(gB, m3));
    return scene;
  };

  const sortedDev = createFakeDevice();
  const sortedRenderer = new ForwardRenderer(makeGPU(sortedDev) as any);
  sortedRenderer.enableShadows = false;
  sortedRenderer.render(makeScene(sortedDev.device), makeCamera());
  assert.equal(sortedRenderer.stats.opaqueBatches, 3);
  assert.equal(sortedRenderer.stats.mainPipelineSwitches, 2, "P1, P1, P2");
  assert.equal(sortedRenderer.stats.drawCalls, 3);

  const unsortedDev = createFakeDevice();
  const unsortedRenderer = new ForwardRenderer(makeGPU(unsortedDev) as any);
  unsortedRenderer.enableShadows = false;
  unsortedRenderer.sortOpaqueBatches = false;
  unsortedRenderer.render(makeScene(unsortedDev.device), makeCamera());
  assert.equal(unsortedRenderer.stats.opaqueBatches, 3);
  assert.equal(unsortedRenderer.stats.mainPipelineSwitches, 3, "unsorted: P1, P2, P1");
});

test("per-pass bind cache skips repeated vertex/index binds for grouped same Geometry", () => {
  const makeScene = (device: any) => {
    const scene = new Node3D();
    const m1 = new BasicMaterial();
    const m2 = new BasicMaterial();
    const gA = makeGeometry(device, ["position"]);
    const gB = makeGeometry(device, ["position"]);
    scene.add(new Mesh(gA, m1));
    scene.add(new Mesh(gB, m1));
    scene.add(new Mesh(gA, m2));
    return scene;
  };

  const sortedDev = createFakeDevice();
  const sortedRenderer = new ForwardRenderer(makeGPU(sortedDev) as any);
  sortedRenderer.enableShadows = false;
  sortedRenderer.render(makeScene(sortedDev.device), makeCamera());
  assert.equal(sortedRenderer.stats.opaqueBatches, 3);
  assert.equal(sortedRenderer.stats.mainDrawCalls, 3);
  assert.equal(sortedRenderer.stats.mainPipelineSwitches, 1);
  assert.equal(sortedRenderer.stats.mainVertexBindCalls, 2, "gA+gB once each; second gA hits cache");
  assert.equal(sortedRenderer.stats.mainIndexBindCalls, 2);
  assert.equal(sortedRenderer.stats.materialBindSwitches, 3, "m1 -> m2 -> m1");

  const unsortedDev = createFakeDevice();
  const unsortedRenderer = new ForwardRenderer(makeGPU(unsortedDev) as any);
  unsortedRenderer.enableShadows = false;
  unsortedRenderer.sortOpaqueBatches = false;
  unsortedRenderer.render(makeScene(unsortedDev.device), makeCamera());
  assert.equal(unsortedRenderer.stats.mainVertexBindCalls, 3, "gA, gB, gA are not consecutive before sorting");
  assert.equal(unsortedRenderer.stats.mainIndexBindCalls, 3);
  assert.equal(unsortedRenderer.stats.materialBindSwitches, 2);
});
