import test from "node:test";
import assert from "node:assert/strict";
import {
  formatErrorMessage,
  installWorkerErrorReporting,
  reportWorkerError,
} from "../src/demo/workerErrorReporting.ts";

test("workerErrorReporting forwards unhandled rejections as app-error messages", () => {
  const scope = globalThis as any;
  const oldAdd = scope.addEventListener;
  const oldPost = scope.postMessage;
  const oldError = console.error;
  const listeners = new Map<string, Function[]>();
  const posted: any[] = [];
  scope.addEventListener = (type: string, listener: Function) => {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type)!.push(listener);
  };
  scope.postMessage = (message: any) => posted.push(message);
  console.error = () => {};
  try {
    installWorkerErrorReporting("pbrTest");
    assert.ok(listeners.has("unhandledrejection"));
    for (const listener of listeners.get("unhandledrejection") ?? []) {
      listener({ reason: new Error("模型解析失败") });
    }
    assert.equal(posted.length, 1);
    assert.deepEqual(posted[0], {
      type: "app-error",
      source: "pbrTest",
      message: "模型解析失败",
    });

    reportWorkerError("自定义错误", "glb-load");
    assert.equal(posted.length, 2);
    assert.equal(posted[1].type, "app-error");
    assert.equal(posted[1].source, "glb-load");
    assert.equal(posted[1].message, "自定义错误");

    reportWorkerError(new Error(""), "empty-error");
    assert.equal(posted[2].message, "Error");
  } finally {
    scope.addEventListener = oldAdd;
    scope.postMessage = oldPost;
    console.error = oldError;
  }
});

test("workerErrorReporting formats Error/string/plain-object/undefined safely", () => {
  assert.equal(formatErrorMessage(new Error("boom")), "boom");
  assert.equal(formatErrorMessage("text"), "text");
  assert.equal(formatErrorMessage(undefined), "undefined");
  assert.equal(formatErrorMessage({ code: 7 }), '{"code":7}');
});
