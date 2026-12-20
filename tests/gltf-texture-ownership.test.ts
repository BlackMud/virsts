import test from "node:test";
import assert from "node:assert/strict";
import {
  createFakeDevice,
  installFakeImageBitmap,
} from "./helpers/fake-gpu.ts";
import { BasicMaterial } from "../src/scene/Material.ts";
import { GLTFLoader } from "../src/loader/GLTFLoader.ts";

test("Material.adoptTextures releases shared Texture2D only on the last destroy", () => {
  const texture: any = { destroyCount: 0, destroy() { this.destroyCount++; } };
  const a = new BasicMaterial();
  const b = new BasicMaterial();
  a.adoptTextures([texture, null, undefined, texture]);
  b.adoptTextures([texture]);

  a.destroy();
  assert.equal(texture.destroyCount, 0, "still referenced by b");
  b.destroy();
  assert.equal(texture.destroyCount, 1, "last owner destroys once");
  a.destroy();
  b.destroy();
  assert.equal(texture.destroyCount, 1, "repeated destroy is harmless");
});

function makeSharedTextureGltf(invalidSecondAccessor = false): any {
  return {
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        primitives: [
          { attributes: { POSITION: 0 }, material: 0 },
          {
            attributes: { POSITION: invalidSecondAccessor ? 999 : 0 },
            material: 1,
          },
        ],
      },
    ],
    materials: [
      { name: "matA", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
      { name: "matB", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
    ],
    textures: [{ source: 0 }],
    images: [{ bufferView: 1, mimeType: "image/png" }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 1 },
    ],
  };
}

function makeBin(): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const bin = new Uint8Array(37);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin[36] = 1;
  return bin;
}

test("GLTFLoader gives shared texture ownership to materials; scene.dispose frees it once", async () => {
  const dev = createFakeDevice();
  const bitmaps = installFakeImageBitmap();
  try {
    const loader = new GLTFLoader(dev.device);
    const root = await (loader as any).buildScene(
      makeSharedTextureGltf(),
      makeBin(),
    );
    assert.equal(dev.createdTextures.length, 1, "shared source+format -> 1 Texture2D");
    assert.equal(bitmaps.stats.created, 1);
    assert.equal(bitmaps.stats.closed, 1);

    root.dispose();
    assert.equal(
      dev.createdTextures[0].destroyCount,
      1,
      "both materials adopted the same texture; last material release destroys once",
    );
  } finally {
    bitmaps.restore();
  }
});

test("GLTFLoader failure cleanup still destroys adopted textures exactly once", async () => {
  const dev = createFakeDevice();
  const bitmaps = installFakeImageBitmap();
  try {
    const loader = new GLTFLoader(dev.device);
    await assert.rejects(
      () =>
        (loader as any).buildScene(
          makeSharedTextureGltf(true),
          makeBin(),
        ),
      /无效的 Accessor: 999/,
    );
    assert.equal(dev.createdTextures.length, 1);
    assert.equal(dev.createdTextures[0].destroyCount, 1);
  } finally {
    bitmaps.restore();
  }
});
