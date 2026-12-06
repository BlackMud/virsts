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
  new URL("./demo/sceneTest.worker.ts", import.meta.url),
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

// 左键拖拽旋转 + 滚轮缩放
// 鼠标按下
let isDragging = false;
canvas.addEventListener("pointerdown", (e) => {
  if (e.button === 0) {
    isDragging = true;
    canvas.setPointerCapture(e.pointerId);
  }
});

// 鼠标抬起
canvas.addEventListener("pointerup", (e) => {
  if (e.button === 0) {
    isDragging = false;
    canvas.releasePointerCapture(e.pointerId);
  }
});

// 鼠标移动(按下移动后，才会触发移动事件)
canvas.addEventListener("pointermove", (e) => {
  if (!isDragging) return;
  worker.postMessage({ type: "orbit", dx: e.movementX, dy: e.movementY });
});

// 滚轮缩放
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    worker.postMessage({ type: "zoom", deltaY: e.deltaY });
  },
  { passive: false },
);

// 鼠标拖拽旋转观察 NDC 盒子
// let isDragging = false;
// canvas.addEventListener("pointerdown", () => {
//   isDragging = true;
// });
// window.addEventListener("pointerup", () => {
//   isDragging = false;
// });
// window.addEventListener("pointermove", (e) => {
//   if (!isDragging) return;
//   worker.postMessage({ type: "orbit", dx: e.movementX, dy: e.movementY });
// });
