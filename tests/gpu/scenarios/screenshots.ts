// Golden PNG 截图回归：确定性 HDR/Bloom/透明场景与 tests/gpu/golden/hdr-bloom.png 容差对比
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { renderHdrScreenshot, type ScreenshotResult } from "../screenshotScene.ts";

const WIDTH = 160;
const HEIGHT = 120;

function shotPng(shot: ScreenshotResult): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = shot.width;
  canvas.height = shot.height;
  const ctx = canvas.getContext("2d")!;
  ctx.putImageData(
    new ImageData(new Uint8ClampedArray(shot.pixels), shot.width, shot.height),
    0,
    0,
  );
  return canvas;
}

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-screenshots");
  const uncaptured: string[] = [];
  gpu.device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  gpu.device.pushErrorScope("validation");
  const shot = await renderHdrScreenshot(gpu, WIDTH, HEIGHT);
  const updateGolden = (window as any).__UPDATE_GOLDEN__ === true;

  if (updateGolden) {
    const pngCanvas = shotPng(shot);
    const blob = await new Promise<Blob | null>((resolve) =>
      pngCanvas.toBlob(resolve, "image/png"),
    );
    if (!blob) throw new Error("无法编码 golden PNG");
    const response = await fetch("/golden-update/hdr-bloom.png", {
      method: "POST",
      body: blob,
    });
    check("golden screenshot updated", response.ok, { bytes: blob.size });
    data.updated = true;
  } else {
    const response = await fetch("/golden/hdr-bloom.png");
    check("golden screenshot exists and is readable", response.ok, response.status);
    if (response.ok) {
      const bitmap = await createImageBitmap(await response.blob());
      check(
        "golden PNG dimensions match the test scene",
        bitmap.width === WIDTH && bitmap.height === HEIGHT,
        { width: bitmap.width, height: bitmap.height },
      );
      const decoded = document.createElement("canvas");
      decoded.width = WIDTH;
      decoded.height = HEIGHT;
      const ctx = decoded.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const golden = ctx.getImageData(0, 0, WIDTH, HEIGHT).data;
      let sumAbs = 0;
      let maxDiff = 0;
      let channelOver16 = 0;
      let pixelOver16 = 0;
      const pixelCount = WIDTH * HEIGHT;
      for (let p = 0; p < pixelCount; p++) {
        let worst = 0;
        for (let c = 0; c < 4; c++) {
          const index = p * 4 + c;
          const diff = Math.abs(shot.pixels[index] - golden[index]);
          sumAbs += diff;
          if (diff > maxDiff) maxDiff = diff;
          if (diff > 16) channelOver16++;
          if (diff > worst) worst = diff;
        }
        if (worst > 16) pixelOver16++;
      }
      const meanAbsDiff = sumAbs / (pixelCount * 4);
      const pixelOver16Ratio = pixelOver16 / pixelCount;
      check(
        "golden PNG matches rendered HDR+Bloom+alpha screenshot within tolerance",
        meanAbsDiff <= 2.0 && pixelOver16Ratio <= 0.005 && maxDiff <= 64,
        { meanAbsDiff, maxDiff, channelOver16, pixelOver16, pixelOver16Ratio },
      );
      data.screenshot = { width: WIDTH, height: HEIGHT, meanAbsDiff, maxDiff, pixelOver16, pixelOver16Ratio };
      bitmap.close();
    }
  }

  const err = await gpu.device.popErrorScope();
  check("golden screenshot render/readback has no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);
  gpu.destroy();
});
