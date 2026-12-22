import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import { ForwardRenderer } from "../src/renderer/ForwardRenderers.ts";
import {
  RENDERER_PLUGIN_API_VERSION,
  type RendererPlugin,
} from "../src/renderer/RendererPlugin.ts";
import { installDefaultPlugins } from "../src/plugins/index.ts";
import { createBloomPlugin } from "../src/plugins/bloom/BloomPlugin.ts";
import { Node3D } from "../src/scene/Node3D.ts";
import { Mesh } from "../src/scene/Mesh.ts";
import { Geometry } from "../src/scene/Geometry.ts";
import { BasicMaterial } from "../src/scene/Material.ts";
import { PerspectiveCamera } from "../src/scene/Camera.ts";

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

function makeTriangle(device: any): Geometry {
  const geometry = new Geometry(device);
  geometry.setAttribute("position", new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]), 3);
  geometry.setAttribute("normal", new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3);
  geometry.setAttribute("uv", new Float32Array([0, 0, 1, 0, 0.5, 1]), 2);
  geometry.setIndex(new Uint16Array([0, 1, 2]));
  return geometry;
}

test("installDefaultPlugins registers first-party plugins and uninstall removes their passes/resources", () => {
  const dev = createFakeDevice();
  const renderer = new ForwardRenderer(makeGPU(dev));
  const installed = installDefaultPlugins(renderer, { skyboxSize: null });
  assert.deepEqual(
    [...renderer.installedPluginIds],
    ["bloom", "shadow-spot", "devtools"],
  );
  assert.equal(renderer.getPlugin("bloom"), installed.bloom);
  assert.equal(renderer.getPlugin("shadow-spot"), installed.shadowSpot);
  assert.equal(renderer.getPlugin("devtools"), installed.devtools);
  assert.equal(installed.skybox, null);
  assert.equal(renderer.environment, null);
  assert.equal(installed.bloom.enabled, true);
  assert.equal(installed.shadowSpot.enabled, true);
  assert.equal(installed.devtools.supported, false);
  assert.deepEqual(
    renderer.passGraph.getOrderedPasses().map((pass) => pass.id),
    ["shadow.directional", "shadow.spot", "main", "bloom", "tonemap"],
  );

  assert.throws(() => renderer.installPlugin(createBloomPlugin()), /id 重复/);
  assert.equal(renderer.uninstallPlugin("bloom"), true);
  assert.equal(renderer.getPlugin("bloom"), undefined);
  assert.throws(() => installed.bloom.view, /未安装或已卸载/);
  assert.deepEqual(
    renderer.passGraph.getOrderedPasses().map((pass) => pass.id),
    ["shadow.directional", "shadow.spot", "main", "tonemap"],
  );
  assert.equal(renderer.uninstallPlugin("bloom"), false);

  renderer.destroy();
  assert.deepEqual([...renderer.installedPluginIds], []);
  assert.equal(renderer.getPlugin("shadow-spot"), undefined);
});

test("plugin hooks receive requiresShadowCasters / prepareFrame / onResize and uninstall is called", () => {
  const dev = createFakeDevice();
  const renderer = new ForwardRenderer(makeGPU(dev));
  const events: string[] = [];
  const scene = new Node3D();
  scene.add(new Mesh(makeTriangle(dev.device), new BasicMaterial()));
  const camera = makeCamera();
  const probe: RendererPlugin<{ id: string }> = {
    id: "probe",
    install() {
      events.push("install");
      return { id: "probe-api" };
    },
    requiresShadowCasters(_api, target) {
      events.push(`requires:${target.spotLights.length}`);
      return false;
    },
    prepareFrame(_api, context, target) {
      events.push(`prepare:${context.shadowCastersChanged}:${target.spotLights.length}`);
    },
    onResize(_api, width, height) {
      events.push(`resize:${width}x${height}`);
    },
    uninstall() {
      events.push("uninstall");
    },
  };
  const api = renderer.installPlugin(probe);
  assert.deepEqual(api, { id: "probe-api" });
  renderer.render(scene, camera);
  assert.ok(events.includes("install"));
  assert.ok(events.includes("requires:0"));
  assert.ok(events.some((event) => event.startsWith("prepare:")));
  assert.ok(!events.some((event) => event.startsWith("resize:")));

  renderer.gpuContext.canvas.width = 640;
  renderer.gpuContext.canvas.height = 480;
  renderer.render(scene, camera);
  assert.ok(events.includes("resize:640x480"));
  const preparesBeforeUninstall = events.filter((event) => event.startsWith("prepare:")).length;
  renderer.uninstallPlugin("probe");
  assert.ok(events.includes("uninstall"));
  renderer.render(scene, camera);
  assert.equal(
    events.filter((event) => event.startsWith("prepare:")).length,
    preparesBeforeUninstall,
  );
  renderer.destroy();
});

test("ForwardRenderer destroy is idempotent and rejects use after destroy", () => {
  const dev = createFakeDevice();
  const renderer = new ForwardRenderer(makeGPU(dev));
  let uninstallCount = 0;
  renderer.installPlugin({
    id: "lifecycle-probe",
    apiVersion: RENDERER_PLUGIN_API_VERSION,
    install() {
      return { ok: true };
    },
    uninstall() {
      uninstallCount++;
    },
  });
  renderer.destroy();
  renderer.destroy();
  assert.equal(uninstallCount, 1);
  assert.equal(renderer.isDestroyed, true);
  assert.deepEqual([...renderer.installedPluginIds], []);

  const scene = new Node3D();
  scene.add(new Mesh(makeTriangle(dev.device), new BasicMaterial()));
  assert.throws(() => renderer.render(scene, makeCamera()), /已销毁/);
  assert.throws(() => renderer.installPlugin(createBloomPlugin()), /已销毁/);
  assert.throws(
    () => renderer.registerRenderPass({ id: "late", execute() {} }),
    /已销毁/,
  );
});

test("installPlugin rejects an incompatible apiVersion without installing it", () => {
  const dev = createFakeDevice();
  const renderer = new ForwardRenderer(makeGPU(dev));
  assert.throws(
    () =>
      renderer.installPlugin({
        id: "future-plugin",
        apiVersion: RENDERER_PLUGIN_API_VERSION + 1,
        install() {
          return {};
        },
      }),
    /apiVersion/,
  );
  assert.deepEqual([...renderer.installedPluginIds], []);
  renderer.destroy();
});
