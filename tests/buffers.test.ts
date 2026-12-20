import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import { GPUBufferWrapper } from "../src/core/buffer/StaticBuffers.ts";
import {
  DynamicStorageBuffer,
  DynamicUniformBuffer,
  DynamicVertexBuffer,
} from "../src/core/buffer/DynamicBuffers.ts";

test("GPUBufferWrapper pads unaligned Uint16 index writes to 4-byte boundary", () => {
  const dev = createFakeDevice();
  const buffer = new GPUBufferWrapper(
    dev.device,
    8,
    GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    "test-index",
  );
  buffer.write(new Uint16Array([0, 1, 2])); // 6 bytes -> padded to 8
  assert.equal(dev.writes.length, 1);
  const write = dev.writes[0];
  assert.equal(write.offset, 0);
  assert.equal(write.size, 8);
  assert.deepEqual(
    Array.from(new Uint8Array(write.data, write.dataOffset, write.size)),
    [0, 0, 1, 0, 2, 0, 0, 0],
  );
  assert.throws(() => buffer.write(new Uint16Array([0, 1, 2]), 2), RangeError);
  assert.throws(() => buffer.write(new Uint16Array(6)), RangeError);
});

test("DynamicStorageBuffer uploads only changed element ranges and full reuploads after grow", () => {
  const dev = createFakeDevice();
  const sbo = new DynamicStorageBuffer(dev.device, 16, 2, false, "test-sbo");
  const A = [1, 2, 3, 4];
  const B = [5, 6, 7, 8];

  sbo.push(A); sbo.push(B); sbo.upload();
  assert.equal(dev.writes.length, 1);
  assert.equal(dev.writes[0].offset, 0);
  assert.equal(dev.writes[0].size, 32);

  sbo.upload();
  sbo.resetFrame(); sbo.push(A); sbo.push(B); sbo.upload();
  assert.equal(dev.writes.length, 1, "identical frame causes no GPU write");

  sbo.resetFrame(); sbo.push(A); sbo.push([5, 6, 70, 8]); sbo.upload();
  assert.equal(dev.writes.length, 2);
  assert.equal(dev.writes[1].offset, 16);
  assert.equal(dev.writes[1].size, 16);

  // reset -> push 3 elements: capacity 2 -> 4 realloc; all 3 used elements must reupload to new buffer
  sbo.resetFrame();
  sbo.push(A); sbo.push([5, 6, 70, 8]); sbo.push([9, 10, 11, 12]);
  sbo.upload();
  assert.equal(dev.createdBuffers.length, 2, "capacity grew and created a new GPU buffer");
  const last = dev.writes[dev.writes.length - 1];
  assert.equal(last.buffer, dev.createdBuffers[1]);
  assert.equal(last.offset, 0);
  assert.equal(last.size, 48);
});

test("dynamic buffers reject oversized writes before advancing cursors", () => {
  const dev = createFakeDevice();
  const sbo = new DynamicStorageBuffer(dev.device, 16, 4, false, "val-sbo");
  assert.throws(() => sbo.push(new Float32Array(5)), RangeError);
  assert.equal(sbo.count, 0);
  sbo.push(new Float32Array([1, 2, 3, 4]));
  assert.equal(sbo.count, 1);
  sbo.push(new Float32Array([1, 2])); // 256B alignment / short write is allowed
  assert.equal(sbo.count, 2);

  const ubo = new DynamicUniformBuffer(dev.device, 16, 2, "val-ubo");
  assert.equal(ubo.elementByteSize, 256);
  assert.throws(() => ubo.allocateAndWrite(new Float32Array(65)), RangeError);
  assert.equal((ubo as any).currentCursor, 0);
  assert.equal(ubo.allocateAndWrite(new Float32Array(16)), 0);
  assert.equal((ubo as any).currentCursor, 1);

  const vbo = new DynamicVertexBuffer(dev.device, 24, 2, "val-vbo");
  assert.throws(() => vbo.pushVertices(new Float32Array(5)), RangeError);
  assert.equal(vbo.vertexCount, 0);
  vbo.pushVertices(new Float32Array(12));
  assert.equal(vbo.vertexCount, 2);
  assert.throws(() => vbo.pushVertices(new Float32Array(3)), RangeError);
  assert.equal(vbo.vertexCount, 2);
});
