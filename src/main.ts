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
  // new URL("./demo/sceneTest.worker.ts", import.meta.url),
  new URL("./demo/gltfTest.worker.ts", import.meta.url),
  {
    type: "module",
  },
);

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
