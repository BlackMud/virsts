import { RenderSettingsPanel } from "./ui/RenderSettingsPanel";

const canvas = document.querySelector<HTMLCanvasElement>("canvas.webgpu");
if (!canvas) throw new Error("未找到 canvas.webgpu");
const offscreen = canvas.transferControlToOffscreen();

//创建一个worker，并指定worker执行代码的入口
const worker = new Worker(
  //new URL("./demo/pureCoreCube.worker.ts", import.meta.url),
  //ndcVisualizer.worker.ts
  // new URL("./demo/ndcTest.worker.ts", import.meta.url),
  // new URL(
  //   "./demo/cameraOrbitTest/onlyOrbitControls.worker.ts",
  // new URL("./demo/geometyTest/onlyGeometry.work.ts", import.meta.url),
  // new URL("./demo/Node3dTest/onlyNode3D.worker.ts", import.meta.url),
  // new URL("./demo/sceneTest.worker.ts", import.meta.url),
  // new URL("./demo/gltTest/gltfTest.worker.ts", import.meta.url),
  // new URL("./demo/shadowTest/SpotLitghtShadow.woker.ts", import.meta.url),
  new URL("./demo/SkinsAnimalTest/SkinsAnimalTest.worker.ts", import.meta.url),
  // new URL("./demo/pbrTest/pbrTest.worker.ts", import.meta.url),
  {
    type: "module",
  },
);

const renderSettingsPanel = new RenderSettingsPanel();
renderSettingsPanel.onChange((settings) => {
  worker.postMessage({ type: "render-settings", settings });
});
document.body.appendChild(renderSettingsPanel.element);

function showGPUDeviceLostOverlay(data: {
  label?: string;
  reason?: string;
  message?: string;
}): void {
  let overlay = document.getElementById("gpu-device-lost-overlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "gpu-device-lost-overlay";
    Object.assign(overlay.style, {
      position: "fixed",
      inset: "0",
      zIndex: "1000",
      display: "grid",
      placeItems: "center",
      padding: "24px",
      background: "rgba(10, 14, 20, 0.88)",
      color: "#fff",
      font: "16px/1.6 system-ui, sans-serif",
      textAlign: "center",
      whiteSpace: "pre-wrap",
    });
    document.body.appendChild(overlay);
  }
  const where = data.label ? `[${data.label}] ` : "";
  overlay.textContent = `⚠ WebGPU 设备丢失\n${where}${data.reason ?? "unknown"}: ${data.message ?? "未知错误"}\n\n请刷新页面重试。`;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name || "未知错误";
  if (typeof error === "string") return error || "未知错误";
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

let toastContainer: HTMLElement | null = null;
let lastToastMessage = "";
let lastToastAt = 0;

/** 轻量非阻塞提示：用于 worker 运行错误 / 模型文件读取失败等 */
function showToast(message: string, kind: "error" | "info" = "error"): void {
  const now = performance.now();
  if (message === lastToastMessage && now - lastToastAt < 1000) return;
  lastToastMessage = message;
  lastToastAt = now;

  if (!toastContainer) {
    toastContainer = document.createElement("div");
    toastContainer.id = "app-toast-container";
    Object.assign(toastContainer.style, {
      position: "fixed",
      left: "50%",
      bottom: "24px",
      transform: "translateX(-50%)",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: "8px",
      zIndex: "1100",
      maxWidth: "min(92vw, 720px)",
      pointerEvents: "none",
    });
    document.body.appendChild(toastContainer);
  }
  while (toastContainer.children.length >= 3) {
    toastContainer.firstElementChild?.remove();
  }

  const toast = document.createElement("div");
  toast.className = `app-toast app-toast-${kind}`;
  toast.setAttribute("role", kind === "error" ? "alert" : "status");
  Object.assign(toast.style, {
    padding: "10px 14px",
    borderRadius: "8px",
    border:
      kind === "error"
        ? "1px solid rgba(255, 120, 120, 0.5)"
        : "1px solid rgba(255, 255, 255, 0.2)",
    background:
      kind === "error" ? "rgba(100, 24, 24, 0.94)" : "rgba(20, 26, 36, 0.94)",
    color: "#fff",
    font: "14px/1.55 system-ui, sans-serif",
    boxShadow: "0 6px 20px rgba(0, 0, 0, 0.3)",
    textAlign: "left",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  });
  toast.textContent = message;
  toastContainer.appendChild(toast);
  window.setTimeout(() => toast.remove(), kind === "error" ? 8000 : 4000);
}

worker.addEventListener("message", (event: MessageEvent) => {
  const data = event.data;
  if (data?.type === "gpu-error" && data.kind === "device-lost") {
    showGPUDeviceLostOverlay(data);
  } else if (data?.type === "app-error") {
    const source = typeof data.source === "string" ? data.source : "worker";
    const message =
      typeof data.message === "string" ? data.message : "未知错误";
    const prefix = source.includes("glb") ? "模型加载失败" : "渲染线程错误";
    showToast(`${prefix}：${message}`);
  } else if (data?.type === "render-settings-snapshot" && data.settings) {
    renderSettingsPanel.setSettings(data.settings);
  }
});

worker.addEventListener("error", (event: ErrorEvent) => {
  const detail = event.message || "未知错误";
  const location = event.filename
    ? ` (${event.filename}:${event.lineno}:${event.colno})`
    : "";
  showToast(`渲染线程运行失败：${detail}${location}`);
});

worker.addEventListener("messageerror", () => {
  showToast("渲染线程消息反序列化失败，请刷新页面重试。");
});

const dpr = window.devicePixelRatio || 1;

//初始化一个worker，并通过postmessage传递信息
worker.postMessage(
  {
    type: "init",
    canvas: offscreen,
    width: canvas.clientWidth * dpr,
    height: canvas.clientHeight * dpr,
  },
  [offscreen],
);

const observer = new ResizeObserver((entries) => {
  const box = entries.at(0)?.contentBoxSize.at(0);
  if (!box) return;
  const currentDpr = window.devicePixelRatio || 1;

  // 当画布的宽高发生变化的时候，通知worker
  worker.postMessage({
    type: "resize",
    width: box.inlineSize * currentDpr,
    height: box.blockSize * currentDpr,
  });
});
observer.observe(canvas);

// 屏蔽 Canvas 上的浏览器默认右键菜单
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

// -1: 未按下, 0: 左键旋转, 2: 右键平移
let dragButton = -1;
let dragPointerId: number | null = null;

function releaseDrag(pointerId?: number): void {
  if (
    pointerId !== undefined &&
    dragPointerId !== null &&
    pointerId !== dragPointerId
  ) {
    return;
  }
  dragButton = -1;
  const capturedPointerId = dragPointerId;
  dragPointerId = null;
  if (capturedPointerId !== null) {
    try {
      if (canvas?.hasPointerCapture(capturedPointerId)) {
        canvas.releasePointerCapture(capturedPointerId);
      }
    } catch (error) {
      console.warn("释放指针捕获失败:", error);
    }
  }
}

canvas.addEventListener("pointerdown", (e) => {
  if (e.button === 0 || e.button === 2) {
    dragButton = e.button;
    dragPointerId = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (error) {
      console.warn("设置指针捕获失败:", error);
    }
  }
});

canvas.addEventListener("pointerup", (e) => {
  releaseDrag(e.pointerId);
});

canvas.addEventListener("pointercancel", (e) => {
  releaseDrag(e.pointerId);
});

canvas.addEventListener("lostpointercapture", (e) => {
  releaseDrag(e.pointerId);
});

// 监听鼠标按下时的移动事件
canvas.addEventListener("pointermove", (e) => {
  if (dragButton === 0) {
    worker.postMessage({ type: "orbit", dx: e.movementX, dy: e.movementY });
  } else if (dragButton === 2) {
    worker.postMessage({ type: "pan", dx: e.movementX, dy: e.movementY });
  }
});

// 监听鼠标滚轮缩放视角
canvas.addEventListener(
  "wheel",
  (e: WheelEvent) => {
    e.preventDefault();
    worker.postMessage({ type: "zoom", deltaY: e.deltaY });
  },
  { passive: false },
);

// 监听窗口事件
window.addEventListener("blur", () => {
  releaseDrag();
});

// 将读取到的 ArrayBuffer 零拷贝发送给渲染 Worker
function sendGLBToWorker(buffer: ArrayBuffer): void {
  // 第二个参数 [buffer] 表示内存所有权零拷贝直接移交给 Worker，哪怕 200MB 模型也是 0ms 瞬传！
  worker.postMessage({ type: "load-glb-buffer", buffer }, [buffer]);
}

// 1. 右上角悬浮按钮：打开浏览器的 .glb 文件选择器
const openBtn = document.createElement("button");
openBtn.textContent = "📂 切换glb 模型";
Object.assign(openBtn.style, {
  position: "fixed",
  top: "16px",
  right: "16px",
  zIndex: "100",
  padding: "8px 16px",
  borderRadius: "8px",
  border: "1px solid rgba(255,255,255,0.2)",
  background: "rgba(20, 26, 36, 0.85)",
  color: "#fff",
  cursor: "pointer",
  backdropFilter: "blur(8px)",
});
document.body.appendChild(openBtn);

openBtn.addEventListener("click", () => {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".glb";
  input.onchange = async () => {
    const file = input.files?.item(0);
    if (!file) return;
    try {
      sendGLBToWorker(await file.arrayBuffer());
    } catch (error) {
      console.error("读取或发送本地 .glb 文件失败:", error);
      showToast(`读取或发送本地模型文件失败：${formatErrorMessage(error)}`);
    }
  };
  input.click();
});

// 2. 全窗口拖拽秒开（直接把桌面或文件夹里的 .glb 拖进窗口即可替换展示！）
window.addEventListener("dragover", (e) => {
  e.preventDefault();
});

window.addEventListener("drop", async (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files.item(0);
  if (!file || !file.name.toLowerCase().endsWith(".glb")) return;
  try {
    sendGLBToWorker(await file.arrayBuffer());
  } catch (error) {
    console.error("读取或发送拖入的 .glb 文件失败:", error);
    showToast(`读取或发送本地模型文件失败：${formatErrorMessage(error)}`);
  }
});
