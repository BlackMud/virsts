import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import {
  BasicMaterial,
  PhongMaterial,
  PBRMaterial,
} from "../src/scene/Material.ts";

const fakeTex = (name: string): any => ({
  name,
  view: { name: name + ".view" },
  sampler: { name: name + ".sampler" },
});

test("Material color change marks only UBO dirty; map change marks bindGroup dirty", () => {
  const dev = createFakeDevice();
  const m: any = new BasicMaterial({ map: fakeTex("base") });
  m.getBindGroup(dev.device);
  assert.equal(m.uniformDirty, false);
  assert.equal(m.bindGroupDirty, false);

  m.setColor(0.2, 0.3, 0.4, 1);
  assert.equal(m.uniformDirty, true);
  assert.equal(m.bindGroupDirty, false, "color change must not rebuild bindGroup");
  m.getBindGroup(dev.device);
  assert.equal(m.uniformDirty, false);

  m.setMap(fakeTex("base2"));
  assert.equal(m.bindGroupDirty, true);
  assert.equal(m.uniformDirty, false, "map change must not reupload UBO");
  m.getBindGroup(dev.device);
  assert.equal(m.bindGroupDirty, false);

  m.destroy();
});

test("alphaCutoff is written to the tail of each material UBO and rejected/marked correctly", () => {
  const dev = createFakeDevice();
  const basic: any = new BasicMaterial({ alphaCutoff: 0.35 });
  const phong: any = new PhongMaterial({ alphaCutoff: 0.5 });
  const pbr: any = new PBRMaterial({
    alphaCutoff: 0.75,
    map: fakeTex("base"),
    metallicRoughnessMap: fakeTex("mr"),
    normalMap: fakeTex("normal"),
    emissiveMap: fakeTex("emissive"),
    occlusionMap: fakeTex("occlusion"),
  });
  for (const m of [basic, phong, pbr]) m.getBindGroup(dev.device);
  assert.equal(basic.uniformBuffer.data.length, 8);
  assert.equal(phong.uniformBuffer.data.length, 12);
  assert.equal(pbr.uniformBuffer.data.length, 16);
  assert.ok(Math.abs(basic.uniformBuffer.data[4] - 0.35) < 1e-7);
  assert.ok(Math.abs(phong.uniformBuffer.data[8] - 0.5) < 1e-7);
  assert.ok(Math.abs(pbr.uniformBuffer.data[12] - 0.75) < 1e-7);

  basic.alphaCutoff = 2;
  phong.alphaCutoff = -1;
  assert.equal(basic.alphaCutoff, 1);
  assert.equal(phong.alphaCutoff, 0);
  assert.equal(basic.uniformDirty, true, "alphaCutoff setter marks UBO dirty");
  for (const m of [basic, phong, pbr]) m.destroy();
});

test("material fallback textures are shared by device and destroyed by the last owner", () => {
  const dev = createFakeDevice();
  const allMaps = {
    map: fakeTex("b"),
    metallicRoughnessMap: fakeTex("mr"),
    normalMap: fakeTex("n"),
    emissiveMap: fakeTex("e"),
    occlusionMap: fakeTex("o"),
  };
  const pbrAll: any = new PBRMaterial(allMaps);
  pbrAll.getBindGroup(dev.device);
  assert.equal(dev.createdTextures.length, 0, "all PBR maps present -> no fallback texture");

  const a: any = new BasicMaterial();
  const b: any = new PBRMaterial();
  a.getBindGroup(dev.device);
  b.getBindGroup(dev.device);
  assert.equal(dev.createdTextures.length, 2, "two 1x1 shared fallback textures total");
  a.destroy();
  assert.equal(dev.createdTextures[0].destroyCount, 0);
  b.destroy();
  assert.equal(dev.createdTextures[0].destroyCount, 1);
  assert.equal(dev.createdTextures[1].destroyCount, 1);
  pbrAll.destroy();
});
