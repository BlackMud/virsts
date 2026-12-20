import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import {
  BasicMaterial,
  LambertMaterial,
  PhongMaterial,
  PBRMaterial,
} from "../src/scene/Material.ts";
import { PipelineCache } from "../src/core/PipelineCache.ts";
import { ForwardRenderer } from "../src/renderer/ForwardRenderers.ts";
import { Geometry } from "../src/scene/Geometry.ts";

const fakeTex: any = { view: { fake: true }, sampler: { fake: true } };

test("Material feature keys/constants reflect baseMap for Basic/Lambert/Phong", () => {
  for (const MaterialClass of [BasicMaterial, LambertMaterial, PhongMaterial]) {
    const material: any = new MaterialClass();
    assert.equal(material.getPipelineFeatureKey(), 0);
    assert.deepEqual(material.getPipelineConstants(), { hasBaseMap: 0 });
    material.setMap(fakeTex);
    assert.equal(material.getPipelineFeatureKey(), 1);
    assert.deepEqual(material.getPipelineConstants(), { hasBaseMap: 1 });
  }
});

test("PBR feature bitmask tracks all five maps independently", () => {
  const pbr: any = new PBRMaterial();
  assert.equal(pbr.getPipelineFeatureKey(), 0);
  assert.deepEqual(pbr.getPipelineConstants(), {
    hasBaseMap: 0,
    hasMetallicRoughnessMap: 0,
    hasNormalMap: 0,
    hasEmissiveMap: 0,
    hasOcclusionMap: 0,
  });

  pbr.setMap(fakeTex);
  assert.equal(pbr.getPipelineFeatureKey(), 1);
  pbr.setMetallicRoughnessMap(fakeTex);
  assert.equal(pbr.getPipelineFeatureKey(), 3);
  pbr.normalMap = fakeTex;
  assert.equal(pbr.getPipelineFeatureKey(), 7);
  pbr.setEmissiveMap(fakeTex);
  assert.equal(pbr.getPipelineFeatureKey(), 15);
  pbr.occlusionMap = fakeTex;
  assert.equal(pbr.getPipelineFeatureKey(), 31);
  assert.deepEqual(pbr.getPipelineConstants(), {
    hasBaseMap: 1,
    hasMetallicRoughnessMap: 1,
    hasNormalMap: 1,
    hasEmissiveMap: 1,
    hasOcclusionMap: 1,
  });

  pbr.setMap(null);
  assert.equal(pbr.getPipelineFeatureKey(), 30);
  assert.deepEqual(pbr.getPipelineConstants(), {
    hasBaseMap: 0,
    hasMetallicRoughnessMap: 1,
    hasNormalMap: 1,
    hasEmissiveMap: 1,
    hasOcclusionMap: 1,
  });
});

test("PipelineCache includes fragmentConstants in the cache key and passes them to the fragment stage", () => {
  const dev = createFakeDevice();
  const cache = new PipelineCache(dev.device);
  const baseConfig = {
    label: "specialized-test",
    shaderCode: "// fake shader",
    fragmentEntry: "fs_main",
    colorFormat: "bgra8unorm" as GPUTextureFormat,
  };
  const noMap = cache.getRenderPipeline({
    ...baseConfig,
    fragmentConstants: { hasBaseMap: 0, hasNormalMap: 0 },
  });
  const withMap = cache.getRenderPipeline({
    ...baseConfig,
    fragmentConstants: { hasBaseMap: 1, hasNormalMap: 0 },
  });
  const noMapReordered = cache.getRenderPipeline({
    ...baseConfig,
    fragmentConstants: { hasNormalMap: 0, hasBaseMap: 0 },
  });
  assert.notEqual(noMap, withMap, "different constants must not share a pipeline");
  assert.equal(noMap, noMapReordered, "constants key order is canonicalized");
  assert.equal(dev.createdRenderPipelines.length, 2);
  assert.deepEqual(dev.createdRenderPipelines[0].fragment.constants, {
    hasBaseMap: 0,
    hasNormalMap: 0,
  });
  assert.deepEqual(dev.createdRenderPipelines[1].fragment.constants, {
    hasBaseMap: 1,
    hasNormalMap: 0,
  });
});

test("ForwardRenderer caches per-feature pipeline variants and reuses them when maps toggle back", () => {
  const dev = createFakeDevice();
  const gpu: any = {
    device: dev.device,
    canvas: { width: 320, height: 240 },
    format: "bgra8unorm",
    depthFormat: "depth24plus",
    getCurrentColorView: () => ({}),
  };
  const renderer: any = new ForwardRenderer(gpu);
  const materialPipeline = (index: number) =>
    dev.createdRenderPipelines.filter(
      (desc: any) => desc.label === "BasicPipeline" || desc.label === "PBRPipeline",
    )[index];
  const geometry = new Geometry(dev.device).setAttribute(
    "position",
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    3,
  );

  const basic: any = new BasicMaterial();
  const basicNoMap = renderer.getOrCreatePipeline(basic, geometry);
  basic.setMap(fakeTex);
  const basicWithMap = renderer.getOrCreatePipeline(basic, geometry);
  assert.notEqual(basicWithMap, basicNoMap);
  basic.setMap(null);
  assert.equal(renderer.getOrCreatePipeline(basic, geometry), basicNoMap, "toggling baseMap back reuses cached variant");
  assert.deepEqual(materialPipeline(0).fragment.constants, { hasBaseMap: 0 });
  assert.deepEqual(materialPipeline(1).fragment.constants, { hasBaseMap: 1 });

  const pbr: any = new PBRMaterial();
  const pbrNoMap = renderer.getOrCreatePipeline(pbr, geometry);
  pbr.setNormalMap(fakeTex);
  const pbrNormal = renderer.getOrCreatePipeline(pbr, geometry);
  assert.notEqual(pbrNormal, pbrNoMap);
  pbr.setNormalMap(null);
  assert.equal(renderer.getOrCreatePipeline(pbr, geometry), pbrNoMap, "toggling normalMap back reuses cached variant");
  assert.deepEqual(materialPipeline(2).fragment.constants, {
    hasBaseMap: 0,
    hasMetallicRoughnessMap: 0,
    hasNormalMap: 0,
    hasEmissiveMap: 0,
    hasOcclusionMap: 0,
  });
  assert.deepEqual(materialPipeline(3).fragment.constants, {
    hasBaseMap: 0,
    hasMetallicRoughnessMap: 0,
    hasNormalMap: 1,
    hasEmissiveMap: 0,
    hasOcclusionMap: 0,
  });
});
