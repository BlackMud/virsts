import test from "node:test";
import assert from "node:assert/strict";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import { GPUContext } from "../src/core/GPUContext.ts";

const canvas = { width: 16, height: 16 } as any;

test("GPUContext labels uncaptured errors and notifies subscribers", async () => {
  const dev = createFakeDevice();
  const errors: string[] = [];
  const originalConsoleError = console.error;
  console.error = (...args: any[]) => {
    errors.push(args.map((arg) => (typeof arg === "string" ? arg : arg?.message ?? String(arg))).join(" "));
  };
  try {
    const ctx: any = new (GPUContext as any)(dev.device, canvas, {}, "bgra8unorm", "test-label");
    const events: any[] = [];
    const unsubscribe = ctx.onError((event: any) => events.push(event));
    dev.device.fire("uncapturederror", {
      error: { message: "bad pipeline PBRPipeline" },
    });
    assert.equal(ctx.lastError.kind, "uncaptured-error");
    assert.equal(ctx.lastError.label, "test-label");
    assert.match(ctx.lastError.message, /bad pipeline PBRPipeline/);
    assert.equal(events.length, 1);
    assert.equal(events[0].label, "test-label");
    assert.ok(errors.some((line) => line.includes("[WebGPU uncaptured error] test-label")));
    unsubscribe();
    dev.device.fire("uncapturederror", { error: { message: "ignored after unsubscribe" } });
    assert.equal(events.length, 1);
  } finally {
    console.error = originalConsoleError;
  }
});

test("GPUContext device.lost updates state, notifies worker host, and ignores intentional destroy", async () => {
  const dev = createFakeDevice();
  const dev2 = createFakeDevice();
  const g: any = globalThis;
  const originalDedicated = g.DedicatedWorkerGlobalScope;
  const originalPostMessage = g.postMessage;
  const originalConsoleError = console.error;
  const posted: any[] = [];
  g.DedicatedWorkerGlobalScope = class FakeWorkerScope {};
  g.postMessage = (message: any) => posted.push(message);
  console.error = () => {};
  try {
    const ctx: any = new (GPUContext as any)(dev.device, canvas, {}, "bgra8unorm", "lost-label");
    const events: any[] = [];
    ctx.onError((event: any) => events.push(event));
    dev.device.resolveLost({ reason: "unknown", message: "GPU adapter removed" });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(ctx.isDeviceLost, true);
    assert.equal(ctx.lastError.kind, "device-lost");
    assert.equal(ctx.lastError.label, "lost-label");
    assert.equal(ctx.lastError.reason, "unknown");
    assert.equal(ctx.lastError.message, "GPU adapter removed");
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "device-lost");
    assert.equal(posted.length, 1);
    assert.deepEqual(
      { type: posted[0].type, kind: posted[0].kind, label: posted[0].label, reason: posted[0].reason, message: posted[0].message },
      { type: "gpu-error", kind: "device-lost", label: "lost-label", reason: "unknown", message: "GPU adapter removed" },
    );

    const ctx2: any = new (GPUContext as any)(dev2.device, canvas, {}, "bgra8unorm", "destroyed-ctx");
    const events2: any[] = [];
    ctx2.onError((event: any) => events2.push(event));
    const postedBefore = posted.length;
    let destroyCalls = 0;
    const originalDestroy = dev2.device.destroy;
    dev2.device.destroy = () => {
      destroyCalls++;
      originalDestroy();
    };
    ctx2.destroy();
    ctx2.destroy();
    dev2.device.resolveLost({ reason: "destroyed", message: "destroyed intentionally" });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(dev2.device.destroyed, true);
    assert.equal(destroyCalls, 1);
    assert.equal(events2.length, 0);
    assert.equal(posted.length, postedBefore);
    assert.equal(ctx2.isDeviceLost, false);
  } finally {
    g.DedicatedWorkerGlobalScope = originalDedicated;
    g.postMessage = originalPostMessage;
    console.error = originalConsoleError;
  }
});
