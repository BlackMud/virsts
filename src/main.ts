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
  new URL("./demo/pbrTest/pbrTest.worker.ts", import.meta.url),
  {
    type: "module",
  },
);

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
  overlay.textContent =
    `⚠ WebGPU 设备丢失\n${where}${data.reason ?? "unknown"}: ${data.message ?? "未知错误"}\n\n请刷新页面重试。`;
}

worker.addEventListener("message", (event: MessageEvent) => {
  const data = event.data;
  if (data?.type === "gpu-error" && data.kind === "device-lost") {
    showGPUDeviceLostOverlay(data);
  }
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
canvas.addEventListener("pointerdown", (e) => {
  if (e.button === 0 || e.button === 2) {
    dragButton = e.button;
    canvas.setPointerCapture(e.pointerId);
  }
});

canvas.addEventListener("pointerup", (e) => {
  if (e.button === dragButton) {
    dragButton = -1;
    canvas.releasePointerCapture(e.pointerId);
  }
});

canvas.addEventListener("pointermove", (e) => {
  if (dragButton === 0) {
    worker.postMessage({ type: "orbit", dx: e.movementX, dy: e.movementY });
  } else if (dragButton === 2) {
    worker.postMessage({ type: "pan", dx: e.movementX, dy: e.movementY });
  }
});

// 鼠标滚轮缩放视角
canvas.addEventListener(
  "wheel",
  (e: WheelEvent) => {
    e.preventDefault();
    worker.postMessage({ type: "zoom", deltaY: e.deltaY });
  },
  { passive: false },
);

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
    if (file) sendGLBToWorker(await file.arrayBuffer());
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
  if (file && file.name.toLowerCase().endsWith(".glb")) {
    const buffer = await file.arrayBuffer();
    sendGLBToWorker(buffer);
  }
});
