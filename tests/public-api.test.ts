import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as api from "../src/index.ts";

test("public API barrel and package exports expose the stable engine/plugin surface", () => {
  assert.equal(typeof api.GPUContext, "function");
  assert.equal(typeof api.ForwardRenderer, "function");
  assert.equal(typeof api.RenderPassGraph, "function");
  assert.equal(typeof api.AssetLoaderRegistry, "function");
  assert.equal(typeof api.GLTFAssetLoader, "function");
  assert.equal(typeof api.MaterialFactoryRegistry, "function");
  assert.equal(typeof api.installDefaultPlugins, "function");
  assert.equal(typeof api.createBloomPlugin, "function");
  assert.equal(typeof api.createSpotShadowPlugin, "function");
  assert.equal(typeof api.createSkyboxPlugin, "function");
  assert.equal(typeof api.createDevtoolsPlugin, "function");
  assert.equal(api.RENDERER_PLUGIN_API_VERSION, 1);

  const packageJson = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8"),
  ) as {
    private?: boolean;
    exports?: Record<string, string>;
  };
  assert.equal(packageJson.private, true);
  assert.equal(packageJson.exports?.["."], "./src/index.ts");
  assert.equal(packageJson.exports?.["./plugins"], "./src/plugins/index.ts");
  for (const target of Object.values(packageJson.exports ?? {})) {
    assert.ok(fs.existsSync(path.join(process.cwd(), target)), target);
  }
});
