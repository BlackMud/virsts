import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import { ForwardRenderer } from "../src/renderer/ForwardRenderers.ts";
import { Node3D } from "../src/scene/Node3D.ts";
import { Geometry } from "../src/scene/Geometry.ts";
import { Mesh } from "../src/scene/Mesh.ts";
import { BasicMaterial } from "../src/scene/Material.ts";
import { PerspectiveCamera } from "../src/scene/Camera.ts";
import { RenderPassGraph } from "../src/renderer/RenderPassGraph.ts";
import { installDefaultPlugins } from "../src/plugins/index.ts";

test("RenderPassGraph orders passes by after/before constraints and brackets GPU timing", () => {
  const graph = new RenderPassGraph<any>();
  const calls: string[] = [];
  const timing: string[] = [];
  const pass = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    execute: (context: any) => calls.push(`${id}:${context.value}`),
    ...extra,
  });
  // Register out of order on purpose.
  graph.register(pass("tonemap", { after: ["bloom"], gpuTimingLabel: "tonemap" }));
  graph.register(pass("bloom", { after: ["main"], before: ["tonemap"], gpuTimingLabel: "bloom" }));
  graph.register(pass("main", { after: ["shadow.directional", "shadow.spot"], gpuTimingLabel: "main" }));
  graph.register(pass("shadow.spot", { after: ["shadow.directional"], gpuTimingLabel: "shadow" }));
  graph.register(pass("shadow.directional", { before: ["main"], gpuTimingLabel: "shadow" }));

  const order = ["shadow.directional", "shadow.spot", "main", "bloom", "tonemap"];
  assert.deepEqual(
    graph.getOrderedPasses().map((item) => item.id),
    order,
  );
  const executed = graph.execute({
    value: 7,
    timing: {
      start: (label: string) => timing.push(`start:${label}`),
      end: (label: string) => timing.push(`end:${label}`),
    },
  });
  assert.deepEqual(executed, order);
  assert.deepEqual(
    calls,
    order.map((id) => `${id}:7`),
  );
  assert.deepEqual(timing, [
    "start:shadow",
    "end:shadow",
    "start:shadow",
    "end:shadow",
    "start:main",
    "end:main",
    "start:bloom",
    "end:bloom",
    "start:tonemap",
    "end:tonemap",
  ]);
});

test("RenderPassGraph skips inactive passes, rejects duplicate/cycle, and disposes passes", () => {
  const graph = new RenderPassGraph<any>();
  let inactiveRuns = 0;
  let activeRuns = 0;
  let timingCalls = 0;
  let disposed = 0;
  graph.register({
    id: "inactive",
    gpuTimingLabel: "inactive",
    isActive: () => false,
    execute: () => inactiveRuns++,
  });
  graph.register({
    id: "active",
    isActive: () => true,
    execute: () => activeRuns++,
    dispose: () => disposed++,
  });
  const executed = graph.execute({
    timing: {
      start: () => timingCalls++,
      end: () => timingCalls++,
    },
  });
  assert.deepEqual(executed, ["active"]);
  assert.equal(inactiveRuns, 0);
  assert.equal(activeRuns, 1);
  assert.equal(timingCalls, 0);

  assert.throws(
    () => graph.register({ id: "active", execute: () => {} }),
    /重复/,
  );
  graph.register({ id: "a", after: ["b"], execute: () => {} });
  graph.register({ id: "b", after: ["a"], execute: () => {} });
  assert.throws(() => graph.getOrderedPasses(), /循环依赖/);
  graph.unregister("a");
  graph.unregister("b");
  assert.deepEqual(
    graph.getOrderedPasses().map((item) => item.id),
    ["inactive", "active"],
  );

  graph.dispose();
  assert.equal(disposed, 1);
  assert.equal(graph.get("active"), undefined);
});

test("ForwardRenderer exposes ordered passGraph + public HDR views and runs a plugin-registered custom pass", () => {
  const dev = createFakeDevice();
  const gpu = {
    device: dev.device,
    canvas: { width: 320, height: 240 },
    format: "bgra8unorm",
    depthFormat: "depth24plus",
    getCurrentColorView: () => ({}),
  };
  const renderer = new ForwardRenderer(gpu as any);
  const { bloom } = installDefaultPlugins(renderer, { skyboxSize: null });
  const geometry = new Geometry(dev.device);
  geometry.setAttribute(
    "position",
    new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]),
    3,
  );
  geometry.setAttribute("normal", new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3);
  geometry.setAttribute("uv", new Float32Array([0, 0, 1, 0, 0.5, 1]), 2);
  geometry.setIndex(new Uint16Array([0, 1, 2]));
  const scene = new Node3D();
  scene.add(new Mesh(geometry, new BasicMaterial()));
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.setPosition(0, 0, 5).lookAt(0, 0, 0);
  camera.updateCameraMatrices();

  let runs = 0;
  let sawHdrFormat = "";
  let sawContext: any = null;
  renderer.registerRenderPass({
    id: "test.after-main",
    after: ["main"],
    before: ["bloom"],
    execute(context) {
      runs++;
      sawHdrFormat = context.hdrFormat;
      sawContext = context;
      assert.equal(context.hdrView, renderer.hdrColorView);
      assert.equal(context.preTonemapAdditive.view, null);
    },
  });
  assert.deepEqual(
    renderer.passGraph.getOrderedPasses().map((pass) => pass.id),
    ["shadow.directional", "shadow.spot", "main", "test.after-main", "bloom", "tonemap"],
  );
  renderer.render(scene, camera);
  assert.equal(runs, 1);
  assert.equal(sawHdrFormat, "rgba16float");
  assert.equal(renderer.hdrColorFormat, "rgba16float");
  assert.equal(renderer.hdrColorWidth, 320);
  assert.equal(renderer.hdrColorHeight, 240);
  assert.ok(renderer.hdrColorTexture);
  assert.equal(renderer.stats.postProcessDrawCalls, 4);
  assert.equal(sawContext.preTonemapAdditive.view, bloom.view);
  assert.equal(sawContext.preTonemapAdditive.strength, 0.35);

  assert.equal(renderer.unregisterRenderPass("test.after-main"), true);
  renderer.render(scene, camera);
  assert.equal(runs, 1, "unregistered pass must not execute again");
  renderer.destroy();
  assert.equal(renderer.passGraph.getOrderedPasses().length, 0);
});
