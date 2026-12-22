/// <reference lib="webworker" />
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { VertexBuffer } from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";

// 极简直通着色器：不做任何矩阵变换，直接把传入的 vec3(x, y, z) 当作 NDC 坐标输出！
const ndcShaderCode = /* wgsl */ `
struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec3<f32>,
};

@vertex
fn vs_main(
  @location(0) ndcPos: vec3<f32>,
  @location(1) color: vec3<f32>
) -> VSOut {
  var out: VSOut;
  // w = 1.0，透视除法 (xyz / 1.0) 后直接等于 ndcPos
  out.pos = vec4<f32>(ndcPos, 1.0);
  out.color = color;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 1.0);
}
`;

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("ndcTest.worker");

let gpu: GPUContext | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height } = e.data;
  if (type === "init") {
    await runNdcTest(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu) {
    gpu.resize(width, height);
  }
};

async function runNdcTest(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);
  const { device } = gpu;

  const pipelineCache = new PipelineCache(device);
  const pipeline = pipelineCache.getRenderPipeline({
    label: "pure ndc pipeline",
    shaderCode: ndcShaderCode,
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    cullMode: "none", // 关闭背面剔除，方便随意测试顶点绕序
    vertexBuffers: [
      {
        arrayStride: 6 * 4, // x, y, z, r, g, b = 24 字节
        attributes: [
          { shaderLocation: 0, offset: 0, format: "float32x3" }, // ndcPos
          { shaderLocation: 1, offset: 3 * 4, format: "float32x3" }, // color
        ],
      },
    ],
  });

  // 直接编写 NDC 坐标：X ∈ [-1, 1], Y ∈ [-1, 1], Z ∈ [0, 1]（0最近，1最远）
  // prettier-ignore
  const vertices = new Float32Array([
    // ======================================================================
    // 三角形 1（先画）：红色，整体平躺在 Z = 0.3 处
    // ======================================================================
    -0.5, -0.5, 0.3,   1.0, 0.25, 0.25, // 左下
     0.5, -0.5, 0.3,   1.0, 0.25, 0.25, // 右下
     0.0,  0.6, 0.3,   1.0, 0.25, 0.25, // 顶部 (+Y 朝上)

    // ======================================================================
    // 三角形 2（后画）：蓝色，从后往前斜穿红色三角形！
    // ======================================================================
    -0.6,  0.3, 0.8,   0.2, 0.6, 1.0,  // 左侧：Z = 0.8（更深，会被 Z=0.3 的红色挡住）
    -0.6, -0.3, 0.8,   0.2, 0.6, 1.0,  // 左下：Z = 0.8（更深，会被 Z=0.3 的红色挡住）
     0.7,  0.0, -2.0,  0.2, 0.9, 1.0,  // 右尖角：Z = 0.05（极靠近近裁剪面 0.0，会反超刺穿红色！）
  ]);

  const vbo = new VertexBuffer(device, vertices, 24, "ndc test vbo");

  function render(): void {
    if (!gpu) return;

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.getCurrentColorView(),
          clearValue: { r: 0.1, g: 0.12, b: 0.15, a: 1.0 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
      depthStencilAttachment: {
        view: gpu.depthTextureView,
        depthClearValue: 1.0, // 初始深度全为最远 1.0
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    });

    pass.setPipeline(pipeline);
    pass.setVertexBuffer(0, vbo.rawBuffer);
    pass.draw(6); // 直接绘制 6 个顶点（2 个三角形）

    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  render();
}
