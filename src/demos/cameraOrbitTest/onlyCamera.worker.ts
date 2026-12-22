/// <reference lib="webworker" />
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import {
  VertexBuffer,
  IndexBuffer,
  DynamicUniformBuffer,
} from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";
import { PerspectiveCamera } from "../../scene/Camera"; // <-- 全场唯一引入的测试主角！

// 极简着色器：接收相机的 viewProjectionMatrix，直接绘制静止在世界原点的正方体
const shaderCode = /* wgsl */ `
struct Frame {
  viewProj: mat4x4<f32>,
};

@group(0) @binding(0) var<uniform> frame: Frame;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec3<f32>,
};

@vertex
fn vs_main(
  @location(0) pos: vec3<f32>,
  @location(1) color: vec3<f32>
) -> VSOut {
  var out: VSOut;
  // 注意：这里没有乘任何 Model 矩阵！正方体永远静止在世界原点 (0, 0, 0)
  out.pos = frame.viewProj * vec4<f32>(pos, 1.0);
  out.color = color;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 1.0);
}
`;

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("onlyCamera.worker");

let gpu: GPUContext | null = null;
let camera: PerspectiveCamera | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height } = e.data;
  if (type === "init") {
    await testOnlyCamera(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu && camera) {
    gpu.resize(width, height);
    // 窗口缩放时，必须同步更新相机的宽高比并重算投影矩阵！
    camera.aspect = gpu.aspect;
    camera.updateProjectionMatrix();
  }
};

async function testOnlyCamera(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);
  const { device } = gpu;

  // 1. 准备相机视图投影矩阵 UBO (@group(0))
  const frameUBO = new DynamicUniformBuffer(device, 16 * 4, 2);
  //   const frameLayout = device.createBindGroupLayout({
  //     entries: [
  //       {
  //         binding: 0,
  //         visibility: GPUShaderStage.VERTEX,
  //         buffer: { type: "uniform" },
  //       },
  //     ],
  //   });
  //   const frameBindGroup = device.createBindGroup({
  //     layout: frameLayout,
  //     entries: [{ binding: 0, resource: { buffer: frameUBO.buffer } }],
  //   });

  // 2. 创建管线
  const pipelineCache = new PipelineCache(device);
  const pipeline = pipelineCache.getRenderPipeline({
    label: "only camera pipeline",
    layout: device.createPipelineLayout({
      bindGroupLayouts: [frameUBO.bindGroupLayout],
    }),
    shaderCode,
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    cullMode: "back",
    vertexBuffers: [
      {
        arrayStride: 24, // x, y, z, r, g, b
        attributes: [
          { shaderLocation: 0, offset: 0, format: "float32x3" },
          { shaderLocation: 1, offset: 12, format: "float32x3" },
        ],
      },
    ],
  });

  // 静止在世界原点 (0, 0, 0) 的六色立方体
  // prettier-ignore
  const vertices = new Float32Array([
    -0.5, -0.5,  0.5,  1.0, 0.35, 0.35,   0.5, -0.5,  0.5,  1.0, 0.35, 0.35,
     0.5,  0.5,  0.5,  1.0, 0.35, 0.35,  -0.5,  0.5,  0.5,  1.0, 0.35, 0.35,
     0.5, -0.5, -0.5,  0.3, 0.85, 0.45,  -0.5, -0.5, -0.5,  0.3, 0.85, 0.45,
    -0.5,  0.5, -0.5,  0.3, 0.85, 0.45,   0.5,  0.5, -0.5,  0.3, 0.85, 0.45,
    -0.5,  0.5,  0.5,  0.3, 0.65, 1.0,    0.5,  0.5,  0.5,  0.3, 0.65, 1.0,
     0.5,  0.5, -0.5,  0.3, 0.65, 1.0,   -0.5,  0.5, -0.5,  0.3, 0.65, 1.0,
    -0.5, -0.5, -0.5,  1.0, 0.85, 0.25,   0.5, -0.5, -0.5,  1.0, 0.85, 0.25,
     0.5, -0.5,  0.5,  1.0, 0.85, 0.25,  -0.5, -0.5,  0.5,  1.0, 0.85, 0.25,
     0.5, -0.5,  0.5,  0.75, 0.4, 1.0,    0.5, -0.5, -0.5,  0.75, 0.4, 1.0,
     0.5,  0.5, -0.5,  0.75, 0.4, 1.0,    0.5,  0.5,  0.5,  0.75, 0.4, 1.0,
    -0.5, -0.5, -0.5,  0.25, 0.9, 0.9,   -0.5, -0.5,  0.5,  0.25, 0.9, 0.9,
    -0.5,  0.5,  0.5,  0.25, 0.9, 0.9,   -0.5,  0.5, -0.5,  0.25, 0.9, 0.9,
  ]);
  // prettier-ignore
  const indices = new Uint16Array([
     0,  1,  2,   0,  2,  3,   4,  5,  6,   4,  6,  7,
     8,  9, 10,   8, 10, 11,  12, 13, 14,  12, 14, 15,
    16, 17, 18,  16, 18, 19,  20, 21, 22,  20, 22, 23,
  ]);
  const vbo = new VertexBuffer(device, vertices, 24);
  const ibo = new IndexBuffer(device, indices);

  // ==========================================================================
  // 3. 初始化透视相机（PerspectiveCamera）
  // ==========================================================================
  camera = new PerspectiveCamera(50, gpu.aspect, 0.1, 50);
  const offsetBuf = new Uint32Array(1);

  function frame(timeMs: number): void {
    if (!gpu || !camera) return;
    const t = timeMs * 0.001;

    // 每 4 秒自动切换一次模式，让你亲眼对比“纯逆矩阵”与“lookAt 追踪”的区别！
    const cycle = t % 8;

    frameUBO.resetFrame(); // 重置游标，准备写入新的 viewProjectionMatrix
    if (cycle < 4) {
      // 【模式 A：纯逆矩阵模式（相机平行移动，不转动镜头）】
      camera.cancelLookAt(); // 取消 lookAt 追踪，改为纯逆矩阵模式
      camera.setPosition(Math.sin(t * 2) * 1.5, 0, 4.0);
      camera.updateCameraMatrices(); // 内部执行: viewMatrix = invert(worldMatrix)
    } else {
      // 【模式 B：lookAt 追踪模式（相机绕圈飞，但镜头始终死死盯住原点 (0,0,0)）】
      const eyeX = Math.sin(t * 1.5) * 3.5;
      const eyeY = Math.cos(t * 1.2) * 2.2;
      const eyeZ = Math.cos(t * 1.5) * 3.5;
      camera.setPosition(eyeX, eyeY, eyeZ).lookAt(0, 0, 0);
      camera.updateCameraMatrices(); // 内部执行: mat4.lookAt(eye, target, up)
    }

    const offsets = frameUBO.allocateAndWrite(camera.viewProjectionMatrix);
    frameUBO.upload();

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.getCurrentColorView(),
          clearValue: { r: 0.1, g: 0.12, b: 0.15, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
      depthStencilAttachment: {
        view: gpu.depthTextureView,
        depthClearValue: 1.0,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    });

    pass.setPipeline(pipeline);
    offsetBuf.set([offsets], 0);
    pass.setBindGroup(0, frameUBO.group, offsetBuf);
    pass.setVertexBuffer(0, vbo.rawBuffer);
    pass.setIndexBuffer(ibo.rawBuffer, ibo.indexFormat);
    pass.drawIndexed(ibo.indexCount);

    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
