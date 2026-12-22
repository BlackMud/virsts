import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import {
  AssetLoaderRegistry,
  type AssetLoader,
} from "../src/loader/AssetLoader.ts";
import { GLTFAssetLoader } from "../src/loader/GLTFAssetLoader.ts";
import { MaterialFactoryRegistry } from "../src/scene/MaterialFactory.ts";
import type { Material } from "../src/scene/Material.ts";

test("AssetLoaderRegistry selects by explicit id or first canLoad match, then rejects duplicates/unknown/unregistered", async () => {
  const registry = new AssetLoaderRegistry();
  const calls: string[] = [];
  const alpha: AssetLoader<string, { tag?: string }> = {
    id: "alpha",
    canLoad(input) {
      return typeof input === "string" && input.endsWith(".alpha");
    },
    async load(request) {
      calls.push("alpha");
      return `${request.options?.tag ?? "none"}:${String(request.input)}`;
    },
  };
  const binary: AssetLoader<string> = {
    id: "binary",
    canLoad(input) {
      return input instanceof ArrayBuffer;
    },
    async load() {
      calls.push("binary");
      return "binary";
    },
  };
  registry.register(alpha).register(binary);
  assert.deepEqual([...registry.ids], ["alpha", "binary"]);
  assert.equal(registry.has("alpha"), true);
  assert.equal(registry.get("binary"), binary);
  assert.equal(
    await registry.load<string, { tag?: string }>({
      input: "model.alpha",
      options: { tag: "ok" },
    }),
    "ok:model.alpha",
  );
  assert.equal(await registry.load<string>({ input: new ArrayBuffer(2) }), "binary");
  assert.equal(
    await registry.load<string>({ input: "name-is-not-checked", loaderId: "binary" }),
    "binary",
  );
  assert.deepEqual(calls, ["alpha", "binary", "binary"]);
  assert.throws(() => registry.register(alpha), /重复/);
  await assert.rejects(registry.load({ input: "unknown.xyz" }), /没有 AssetLoader/);
  await assert.rejects(
    registry.load({ input: "x", loaderId: "missing" }),
    /未注册 AssetLoader/,
  );
  assert.equal(registry.unregister("alpha"), true);
  assert.equal(registry.unregister("alpha"), false);
  assert.equal(registry.has("alpha"), false);
  assert.deepEqual([...registry.ids], ["binary"]);
});

test("GLTFAssetLoader recognizes .glb URLs and GLB magic ArrayBuffers but not glTF JSON", () => {
  const loader = new GLTFAssetLoader(createFakeDevice().device);
  assert.equal(loader.id, "gltf");
  assert.equal(loader.canLoad("models/Fox.glb"), true);
  assert.equal(loader.canLoad("models/Fox.glb?download=1"), true);
  assert.equal(loader.canLoad(new URL("https://example.com/models/Fox.GLB")), true);
  assert.equal(loader.canLoad("models/Fox.gltf"), false);
  assert.equal(loader.canLoad("notes.txt"), false);
  const glbMagic = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0, 0, 0, 0]).buffer;
  assert.equal(loader.canLoad(glbMagic), true);
  assert.equal(loader.canLoad(new ArrayBuffer(3)), false);
  assert.equal(loader.canLoad(new Uint8Array([0, 1, 2, 3]).buffer), false);
});

test("MaterialFactoryRegistry creates materials by id and rejects duplicates or unknown ids", () => {
  type Context = { label: string };
  const registry = new MaterialFactoryRegistry<Context>();
  registry.register("pbr-probe", (context) => ({ label: context.label }) as unknown as Material);
  assert.deepEqual([...registry.ids], ["pbr-probe"]);
  assert.equal(registry.has("pbr-probe"), true);
  assert.ok(registry.get("pbr-probe"));
  const material = registry.create("pbr-probe", { label: "created" }) as unknown as {
    label: string;
  };
  assert.equal(material.label, "created");
  assert.throws(
    () => registry.register("pbr-probe", () => ({}) as unknown as Material),
    /重复/,
  );
  assert.throws(() => registry.create("missing", { label: "" }), /未注册/);
  assert.equal(registry.unregister("pbr-probe"), true);
  assert.equal(registry.unregister("pbr-probe"), false);
  assert.deepEqual([...registry.ids], []);
});
