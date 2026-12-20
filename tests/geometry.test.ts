import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import { Geometry } from "../src/scene/Geometry.ts";
import { VertexBuffer } from "../src/core/buffer/StaticBuffers.ts";
import { Box3 } from "../src/scene/BoundingBox.ts";
import { Node3D } from "../src/scene/Node3D.ts";
import { Mesh } from "../src/scene/Mesh.ts";

function assertRangeError(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (error: any) => {
    assert.ok(error instanceof RangeError, `expected RangeError, got ${error}`);
    assert.match(error.message, pattern);
    return true;
  });
}

const dummyMaterial: any = { transparent: false };
function makeGeometry(device: any, positions?: Float32Array): Geometry {
  const geo = new Geometry(device);
  if (positions) geo.setAttribute("position", positions, 3);
  return geo;
}

test("Geometry.setAttribute validates inputs before mutating state", () => {
  const dev = createFakeDevice();
  const geo = new Geometry(dev.device);
  for (const bad of [0, 5, -1, 2.5, NaN]) {
    assertRangeError(
      () => geo.setAttribute("position", new Float32Array(12), bad),
      /itemSize/,
    );
  }
  assertRangeError(
    () => geo.setAttribute("position", new Float32Array(4), 3),
    /整除/,
  );
  assert.equal(geo.version, 0);
  assert.equal(geo.getVertexCount("position"), undefined);

  const position = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  geo.setAttribute("position", position, 3);
  geo.setAttribute("normal", new Float32Array(9), 3);
  assert.equal(geo.version, 2);

  assertRangeError(
    () => geo.setAttribute("normal", new Float32Array(6), 3),
    /顶点数/,
  );
  assert.equal(geo.getVertexCount("normal"), 3, "rejected replacement keeps old attribute");
  assert.equal(geo.getVertexCount("position"), 3);

  assertRangeError(
    () => geo.setAttribute("color", new Float32Array(8), 4),
    /顶点数/,
  );
  assert.equal(geo.getVertexCount("color"), undefined);

  geo.setAttribute("color", new Float32Array(12), 4);
  assert.equal(geo.getVertexCount("color"), 3);
});

test("Geometry.setIndex rejects out-of-range indices and preserves old buffer", () => {
  const dev = createFakeDevice();
  const geo: any = new Geometry(dev.device);
  geo.setAttribute("position", new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3);
  geo.setIndex(new Uint16Array([0, 1, 2]));
  const oldIndex = geo.indexBuffer;
  assertRangeError(() => geo.setIndex(new Uint16Array([0, 1, 3])), /索引越界/);
  assert.equal(geo.indexBuffer, oldIndex);
  assert.equal(geo.indexBuffer.indexCount, 3);
  geo.setIndex(new Uint32Array([2, 1, 0]));
  assert.equal(geo.indexBuffer.indexCount, 3);
  assert.equal(geo.indexBuffer.indexFormat, "uint32");
});

test("VertexBuffer validates stride and data length before GPU allocation", () => {
  const dev = createFakeDevice();
  assertRangeError(
    () => new VertexBuffer(dev.device, new Float32Array(2), 0),
    /arrayStride/,
  );
  assertRangeError(
    () => new VertexBuffer(dev.device, new Float32Array(2), 5),
    /arrayStride/,
  );
  assertRangeError(
    () => new VertexBuffer(dev.device, new Float32Array(3), 8),
    /整数倍/,
  );
  assert.equal(dev.createdBuffers.length, 0, "invalid allocations must not touch GPU");

  const valid = new VertexBuffer(
    dev.device,
    new Float32Array([0, 0, 0, 1, 1, 1]),
    12,
  );
  assert.equal(valid.vertexCount, 2);
  assert.ok(Number.isInteger(valid.vertexCount));
});

test("Geometry.boundingBox scans positionData and invalidates on position update", () => {
  const dev = createFakeDevice();
  const geo = makeGeometry(
    dev.device,
    new Float32Array([1, 2, 3, -4, 5, -6, 0, -1, 7, 8, 0, 2]),
  );
  const box = geo.boundingBox;
  assert.deepEqual(Array.from(box.min), [-4, -1, -6]);
  assert.deepEqual(Array.from(box.max), [8, 5, 7]);
  assert.equal(geo.boundingBox, box, "boundingBox is cached");

  geo.updateAttribute(
    "position",
    new Float32Array([10, 0, 0, -2, 4, 8, 3, -3, 1, 0, 0, 0]),
  );
  const updated = geo.boundingBox;
  assert.notEqual(updated, box);
  assert.deepEqual(Array.from(updated.min), [-2, -3, 0]);
  assert.deepEqual(Array.from(updated.max), [10, 4, 8]);

  const empty = makeGeometry(dev.device);
  assert.deepEqual(Array.from(empty.boundingBox.min), [-0.5, -0.5, -0.5]);
  assert.deepEqual(Array.from(empty.boundingBox.max), [0.5, 0.5, 0.5]);
});

test("Box3.setFromObject fast path is conservative; precise matches vertices; root space preserved", () => {
  const dev = createFakeDevice();
  const geo = makeGeometry(dev.device, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  const root = new Node3D();
  root.setPosition(10, 20, 30);
  const mesh = new Mesh(geo, dummyMaterial).setRotation(0, 0, Math.PI / 4);
  root.add(mesh);
  root.updateWorldMatrix(false, true);

  const fast = new Box3().setFromObject(root);
  const tight = new Box3().setFromObject(root, true);
  const c = Math.SQRT1_2;
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(tight.min[i] - [-c, 0, 0][i]) < 1e-5);
    assert.ok(Math.abs(tight.max[i] - [c, c, 0][i]) < 1e-5);
  }
  for (let i = 0; i < 3; i++) {
    assert.ok(fast.min[i] <= tight.min[i] + 1e-6);
    assert.ok(fast.max[i] >= tight.max[i] - 1e-6);
  }
  assert.ok(Math.abs(fast.max[1] - Math.SQRT2) < 1e-5, "fast AABB is conservative (maxY sqrt2)");
  assert.ok(fast.max[1] > tight.max[1] + 0.5);
  assert.ok(Math.abs(tight.min[0] + c) < 1e-5, "world root translation not included (root-local AABB)");
});
