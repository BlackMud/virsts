import test from "node:test";
import assert from "node:assert/strict";
import {
  createFakeDevice,
  installFakeImageBitmap,
} from "./helpers/fake-gpu.ts";
import { GLTFLoader } from "../src/loader/GLTFLoader.ts";
import { Mesh } from "../src/scene/Mesh.ts";
import { AnimationMixer } from "../src/animation/Animation.ts";

test("GLTFLoader.parseGLB reports malformed headers/chunks as readable Errors", async () => {
  const dev = createFakeDevice();
  const loader = new GLTFLoader(dev.device);
  await assert.rejects(
    () => loader.parseGLB(new ArrayBuffer(8)),
    /长度不足 12 字节/,
  );

  const short = new ArrayBuffer(14);
  const dv = new DataView(short);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, 14, true);
  await assert.rejects(() => loader.parseGLB(short), /数据块头越界/);

  const huge = new ArrayBuffer(32);
  const dv2 = new DataView(huge);
  dv2.setUint32(0, 0x46546c67, true);
  dv2.setUint32(4, 2, true);
  dv2.setUint32(8, 32, true);
  dv2.setUint32(12, 100, true);
  dv2.setUint32(16, 0x4e4f534a, true);
  await assert.rejects(() => loader.parseGLB(huge), /数据块长度越界/);
});

test("GLTFLoader maps glTF samplers, resolves image.uri/baseUrl, and applies alphaMode MASK/BLEND", async () => {
  const dev = createFakeDevice();
  const bitmaps = installFakeImageBitmap(2, 2);
  const originalFetch = (globalThis as any).fetch;
  const fetchCalls: string[] = [];
  (globalThis as any).fetch = async (input: any) => {
    fetchCalls.push(String(input));
    return {
      ok: true,
      status: 200,
      blob: async () => new Blob([new Uint8Array([1])]),
    };
  };

  try {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const bin = new Uint8Array(37);
    bin.set(new Uint8Array(positions.buffer), 0);
    bin[36] = 1;
    const gltf: any = {
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{
        primitives: [
          { attributes: { POSITION: 0 }, material: 0 },
          { attributes: { POSITION: 0 }, material: 1 },
        ],
      }],
      materials: [
        {
          name: "maskMat",
          alphaMode: "MASK",
          alphaCutoff: 0.35,
          pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
          normalTexture: { index: 1 },
        },
        {
          name: "blendMat",
          alphaMode: "BLEND",
          pbrMetallicRoughness: { baseColorTexture: { index: 2 } },
        },
      ],
      textures: [
        { source: 0, sampler: 0 },
        { source: 1, sampler: 1 },
        { source: 0, sampler: 1 },
      ],
      images: [
        { bufferView: 1, mimeType: "image/png" },
        { uri: "textures/normal.png" },
      ],
      samplers: [
        { magFilter: 9728, minFilter: 9729, wrapS: 33071, wrapT: 33648 },
        { magFilter: 9729, minFilter: 9984, wrapS: 10497, wrapT: 10497 },
      ],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 1 },
      ],
    };

    const loader = new GLTFLoader(dev.device);
    const root = await (loader as any).buildScene(
      gltf,
      bin,
      undefined,
      "https://example.test/models/scene.glb",
    );
    assert.deepEqual(fetchCalls, [
      "https://example.test/models/textures/normal.png",
    ]);
    assert.equal(bitmaps.stats.created, 2);
    assert.equal(bitmaps.stats.closed, 2);
    assert.equal(dev.createdTextures.length, 3, "same source + different samplers -> separate textures");

    assert.deepEqual(
      dev.createdTextures.map((t) => t.desc.format),
      ["rgba8unorm-srgb", "rgba8unorm", "rgba8unorm-srgb"],
    );
    assert.deepEqual(
      dev.createdTextures.map((t) => t.desc.mipLevelCount),
      [1, 2, 2],
    );
    const samplerDescs = dev.createdSamplers.map((s) => s.desc).filter((d: any) => d.magFilter !== undefined);
    assert.equal(samplerDescs.length, 2);
    assert.ok(samplerDescs.some((d: any) => d.magFilter === "nearest" && d.minFilter === "linear" && d.addressModeU === "clamp-to-edge" && d.addressModeV === "mirror-repeat"));
    assert.ok(samplerDescs.some((d: any) => d.magFilter === "linear" && d.minFilter === "nearest" && d.mipmapFilter === "nearest" && d.addressModeU === "repeat"));

    const meshes: any[] = [];
    root.traverse((node: any) => {
      if (node.geometry) meshes.push(node);
    });
    assert.equal(meshes.length, 2);
    assert.equal(meshes[0].material.transparent, false);
    assert.equal(meshes[0].material.alphaCutoff, 0.35);
    assert.equal(meshes[1].material.transparent, true);
    assert.equal(meshes[1].material.alphaCutoff, 0);
  } finally {
    (globalThis as any).fetch = originalFetch;
    bitmaps.restore();
  }
});

test("GLTFLoader applies node.matrix rotation through quaternion -> YXZ Euler", async () => {
  const dev = createFakeDevice();
  const loader = new GLTFLoader(dev.device);
  // 绕 Z 轴旋转 90°（列主序）
  const gltf: any = {
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ matrix: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
  };
  const root = await (loader as any).buildScene(gltf, new Uint8Array(0));
  const node: any = root.children[0];
  assert.ok(node);
  assert.ok(Math.abs(node.rotation[2] - Math.PI / 2) < 1e-5);
});

test("GLTFLoader builds Skeleton from skins and exposes AnimationClip channels via getAnimations(root)", async () => {
  const dev = createFakeDevice();
  const loader = new GLTFLoader(dev.device);
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  const joints = new Float32Array([
    0, 1, 0, 0,
    0, 1, 0, 0,
    0, 1, 0, 0,
  ]);
  const weights = new Float32Array([
    1, 1, 0, 0,
    1, 1, 0, 0,
    1, 1, 0, 0,
  ]);
  const indices = new Uint16Array([0, 1, 2]);
  const inverseBind = new Float32Array(32);
  for (let i = 0; i < 2; i++) {
    inverseBind[i * 16] = 1;
    inverseBind[i * 16 + 5] = 1;
    inverseBind[i * 16 + 10] = 1;
    inverseBind[i * 16 + 15] = 1;
  }
  const times = new Float32Array([0, 1]);
  const translations = new Float32Array([0, 0, 0, 0, 2, 0]);

  const bufferViews: any[] = [];
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const add = (data: Float32Array | Uint16Array): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const pad = (4 - (offset % 4)) % 4;
    chunks.push(new Uint8Array(pad));
    offset += pad;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength });
    chunks.push(bytes.slice());
    offset += bytes.byteLength;
    return bufferViews.length - 1;
  };
  const bv = [
    add(positions),
    add(normals),
    add(uvs),
    add(joints),
    add(weights),
    add(indices),
    add(inverseBind),
    add(times),
    add(translations),
  ];
  const bin = new Uint8Array(offset);
  let cursor = 0;
  for (const chunk of chunks) {
    bin.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  const gltf: any = {
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name: "SkinnedMesh", mesh: 0, skin: 0 },
      { name: "JointRoot", children: [2], translation: [0, 1, 0] },
      { name: "JointChild" },
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              TEXCOORD_0: 2,
              JOINTS_0: 3,
              WEIGHTS_0: 4,
            },
            indices: 5,
          },
        ],
      },
    ],
    skins: [{ joints: [1, 2], inverseBindMatrices: 6 }],
    animations: [
      {
        name: "Move",
        channels: [{ sampler: 0, target: { node: 2, path: "translation" } }],
        samplers: [{ input: 7, output: 8, interpolation: "LINEAR" }],
      },
    ],
    accessors: [
      { bufferView: bv[0], componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: bv[1], componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: bv[2], componentType: 5126, count: 3, type: "VEC2" },
      { bufferView: bv[3], componentType: 5126, count: 3, type: "VEC4" },
      { bufferView: bv[4], componentType: 5126, count: 3, type: "VEC4" },
      { bufferView: bv[5], componentType: 5123, count: 3, type: "SCALAR" },
      { bufferView: bv[6], componentType: 5126, count: 2, type: "MAT4" },
      { bufferView: bv[7], componentType: 5126, count: 2, type: "SCALAR" },
      { bufferView: bv[8], componentType: 5126, count: 2, type: "VEC3" },
    ],
    bufferViews,
  };

  const root = await (loader as any).buildScene(gltf, bin);
  const skinned: Mesh[] = [];
  root.traverse((node: any) => {
    if (node instanceof Mesh) skinned.push(node);
  });
  assert.equal(skinned.length, 1);
  const mesh = skinned[0]!;
  assert.ok(mesh.skin);
  assert.equal(mesh.geometry.hasSkinAttributes, true);
  assert.equal(mesh.skin.jointCount, 2);
  assert.equal(mesh.skin.joints[1]?.name, "JointChild");
  assert.deepEqual(Array.from(mesh.skin.inverseBindMatrices.slice(0, 2)), [1, 0]);

  const clips = loader.getAnimations(root);
  assert.equal(clips.length, 1);
  assert.equal(clips[0]?.name, "Move");
  assert.equal(clips[0]?.duration, 1);
  assert.equal(clips[0]?.channels.length, 1);
  const mixer = new AnimationMixer(clips);
  mixer.play(0, 0);
  mixer.setTime(0.5);
  assert.ok(Math.abs((mesh.skin.joints[1]?.position[1] ?? 0) - 1) < 1e-5);
  root.dispose();
});
