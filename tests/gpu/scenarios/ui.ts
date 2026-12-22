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
  await import("../../../src/app/main.ts");

  const fake: any = FakeWorker.instances[0];
  check("main.ts creates Worker and transfers OffscreenCanvas on init", !!fake && fake.messages.some((m: any) => m.message?.type === "init") && fake.messages[0]?.transferCount === 1, fake?.messages?.[0]);

  const panel = document.getElementById("render-settings-panel") as HTMLElement | null;
  const categories = panel
    ? [...panel.querySelectorAll("details")].map((d) => (d as HTMLElement).dataset.category)
    : [];
  const panelRanges = panel ? [...panel.querySelectorAll('input[type="range"]')] : [];
  const panelChecks = panel ? [...panel.querySelectorAll('input[type="checkbox"]')] : [];
  check(
    "render settings panel shows categorized sliders and toggles",
    !!panel &&
      categories.includes("Bloom 后处理") &&
      categories.includes("色调映射") &&
      categories.includes("光照") &&
      categories.includes("阴影") &&
      categories.includes("渲染选项") &&
      panelRanges.length === 7 &&
      panelChecks.length === 4,
    { categories, ranges: panelRanges.length, toggles: panelChecks.length },
  );

  const collapseButton = panel?.querySelector<HTMLButtonElement>('button[data-action="toggle-panel"]') ?? null;
  collapseButton?.click();
  check(
    "render settings panel can collapse and expand",
    !!panel &&
      panel.classList.contains("is-collapsed") &&
      document.getElementById("render-settings-body")?.hidden === true &&
      collapseButton?.getAttribute("aria-expanded") === "false",
    { collapsed: panel?.classList.contains("is-collapsed"), label: collapseButton?.textContent },
  );
  collapseButton?.click();

  const strengthInput = panel?.querySelector<HTMLInputElement>('input[data-setting="bloomStrength"]') ?? null;
  if (strengthInput) {
    strengthInput.value = "0.8";
    strengthInput.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const sliderMessage = fake.messages.at(-1)?.message;
  check(
    "Bloom strength slider sends a live render-settings message",
    sliderMessage?.type === "render-settings" &&
      Math.abs(sliderMessage.settings.bloomStrength - 0.8) < 1e-6 &&
      sliderMessage.settings.bloomThreshold === 1,
    sliderMessage,
  );

  const bloomToggle = panel?.querySelector<HTMLInputElement>('input[data-setting="bloomEnabled"]') ?? null;
  if (bloomToggle) {
    bloomToggle.checked = false;
    bloomToggle.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const toggleMessage = fake.messages.at(-1)?.message;
  check(
    "Bloom toggle disables its sliders and sends settings",
    toggleMessage?.type === "render-settings" &&
      toggleMessage.settings.bloomEnabled === false &&
      strengthInput?.disabled === true,
    toggleMessage,
  );

  const resetButton = panel?.querySelector<HTMLButtonElement>('button[data-action="reset"]') ?? null;
  resetButton?.click();
  const resetMessage = fake.messages.at(-1)?.message;
  check(
    "render settings reset restores defaults and sends them",
    resetMessage?.type === "render-settings" &&
      resetMessage.settings.bloomEnabled === true &&
      resetMessage.settings.bloomStrength === 0.35 &&
      strengthInput?.value === "0.35",
    resetMessage,
  );

  const snapshotEchoCount = fake.messages.length;
  fake.send({
    type: "render-settings-snapshot",
    settings: {
      bloomEnabled: false,
      bloomThreshold: 2.25,
      bloomStrength: 0.6,
      bloomRadius: 1.5,
      exposure: 1.4,
      directionalLightIntensity: 2.5,
      ambientIntensity: 0.2,
      shadowsEnabled: false,
      spotShadowEnabled: false,
      shadowBias: 0.3,
      sortOpaqueBatches: false,
    },
  });
  check(
    "worker settings snapshot updates the panel without echoing",
    strengthInput?.value === "0.6" &&
      bloomToggle?.checked === false &&
      panel?.querySelector<HTMLInputElement>('input[data-setting="spotShadowEnabled"]')?.checked === false &&
      panel?.querySelector<HTMLInputElement>('input[data-setting="exposure"]')?.value === "1.4" &&
      fake.messages.length === snapshotEchoCount,
    { bloomStrength: strengthInput?.value, messages: fake.messages.length },
  );
  resetButton?.click();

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
