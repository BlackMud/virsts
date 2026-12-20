// 真实浏览器 DOM 回归（FakeWorker + 动态导入 main.ts）：L5 输入中断复位 / 错误 toast
import { runScenario } from "../harness.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

runScenario(async ({ check, data }) => {
  class FakeWorker {
    static instances: any[] = [];
    messages: any[] = [];
    listeners = new Map<string, Function[]>();
    url: any;
    options: any;
    constructor(url: any, options: any) {
      this.url = url;
      this.options = options;
      FakeWorker.instances.push(this);
    }
    postMessage(message: any, transfer?: Transferable[]) {
      this.messages.push({ message, transferCount: transfer?.length ?? 0 });
    }
    addEventListener(type: string, listener: Function) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type)!.push(listener);
    }
    emit(type: string, event: any) {
      for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
    }
    send(data: any) {
      this.emit("message", { data });
    }
  }
  (window as any).Worker = FakeWorker;

  const canvas = document.createElement("canvas");
  canvas.className = "webgpu";
  canvas.width = 320;
  canvas.height = 240;
  document.body.appendChild(canvas);
  await import("../../../src/main.ts");

  const fake: any = FakeWorker.instances[0];
  check("main.ts creates Worker and transfers OffscreenCanvas on init", !!fake && fake.messages.some((m: any) => m.message?.type === "init") && fake.messages[0]?.transferCount === 1, fake?.messages?.[0]);

  const dispatchMove = (pointerId: number, dx: number, dy: number) => {
    const event = new PointerEvent("pointermove", { bubbles: true, pointerId });
    Object.defineProperty(event, "movementX", { value: dx });
    Object.defineProperty(event, "movementY", { value: dy });
    canvas.dispatchEvent(event);
  };

  canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 7, button: 0 }));
  dispatchMove(7, 4, 5);
  check("left drag sends orbit messages", fake.messages.some((m: any) => m.message?.type === "orbit" && m.message.dx === 4 && m.message.dy === 5), fake.messages.at(-1));

  const beforeCancel = fake.messages.length;
  canvas.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 7 }));
  dispatchMove(7, 1, 1);
  check("pointercancel resets dragButton and stops orbit messages", fake.messages.length === beforeCancel, fake.messages.length - beforeCancel);

  canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 8, button: 2 }));
  dispatchMove(8, 2, 3);
  check("right drag sends pan messages", fake.messages.at(-1)?.message?.type === "pan", fake.messages.at(-1));

  const beforeLost = fake.messages.length;
  canvas.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 8 }));
  dispatchMove(8, 2, 3);
  check("lostpointercapture resets dragButton and stops pan messages", fake.messages.length === beforeLost, fake.messages.length - beforeLost);

  fake.emit("error", { message: "worker boom", filename: "demo.worker.js", lineno: 12, colno: 4 });
  let toastText = document.getElementById("app-toast-container")?.textContent ?? "";
  check("worker error event shows toast with message", toastText.includes("worker boom"), toastText);

  fake.emit("messageerror", {});
  toastText = document.getElementById("app-toast-container")?.textContent ?? "";
  check("worker messageerror shows toast", toastText.includes("消息反序列化失败"), toastText);

  fake.send({ type: "app-error", source: "glb-load", message: "bad glb payload" });
  toastText = document.getElementById("app-toast-container")?.textContent ?? "";
  check("app-error (glb-load) shows model load failure toast", toastText.includes("模型加载失败：bad glb payload"), toastText);

  const goodData = new DataTransfer();
  goodData.items.add(new File([new Uint8Array([1, 2, 3])], "valid.glb", { type: "model/gltf-binary" }));
  window.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: goodData }));
  await sleep(80);
  check("dropping a .glb forwards load-glb-buffer to worker", fake.messages.at(-1)?.message?.type === "load-glb-buffer", fake.messages.at(-1));

  const originalArrayBuffer = File.prototype.arrayBuffer;
  File.prototype.arrayBuffer = async () => {
    throw new Error("read boom");
  };
  try {
    const badData = new DataTransfer();
    badData.items.add(new File([new Uint8Array([1])], "broken.glb", { type: "model/gltf-binary" }));
    window.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: badData }));
    await sleep(80);
  } finally {
    File.prototype.arrayBuffer = originalArrayBuffer;
  }
  toastText = document.getElementById("app-toast-container")?.textContent ?? "";
  check("file.arrayBuffer rejection is caught and shown as toast", toastText.includes("读取或发送本地模型文件失败：read boom"), toastText);

  fake.send({ type: "gpu-error", kind: "device-lost", label: "test", reason: "unknown", message: "GPU adapter removed" });
  const overlay = document.getElementById("gpu-device-lost-overlay")?.textContent ?? "";
  check("GPU device-lost overlay still works after toast addition", overlay.includes("GPU adapter removed"), overlay);

  data.workerMessages = fake.messages.length;
});
