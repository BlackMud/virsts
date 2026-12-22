/// <reference lib="webworker" />
import { mat4, vec3 } from "wgpu-matrix";
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { VertexBuffer, IndexBuffer, UniformBuffer } from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";

// 纯着色器：只接收一个组合好的 transform 矩阵（Projection * Model）
const shaderCode = /* wgsl */ `
struct Uniforms {
  matrix: mat4x4<f32>,
};

@group(0) @binding(0) var<uniform> ubo: Uniforms;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec3<f32>,
};

@vertex
fn vs_main(
  @location(0) position: vec3<f32>,
  @location(1) color: vec3<f32>
) -> VSOut {
  var out: VSOut;
  out.pos = ubo.matrix * vec4<f32>(position, 1.0);
  out.color = color;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 1.0);
}
`;

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("pureCoreCube.worker");

let gpu: GPUContext | null = null;

// 用来接收主线程发送的时间信息
self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height } = e.data;
  if (type === "init") {
    await startPureCoreDemo(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu) {
    gpu.resize(width, height);
  }
};

async function startPureCoreDemo(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  // 1. 初始化 core: GPUContext
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);
  const { device } = gpu;

  // 2. 初始化 core: PipelineCache
  const pipelineCache = new PipelineCache(device);
  const pipeline = pipelineCache.getRenderPipeline({
    label: "pure core cube pipeline",
    shaderCode,
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    cullMode: "back",
    vertexBuffers: [
      {
        arrayStride: 6 * 4, // x, y, z, r, g, b 共 6 个 float = 24 字节
        attributes: [
          { shaderLocation: 0, offset: 0, format: "float32x3" }, // position
          { shaderLocation: 1, offset: 3 * 4, format: "float32x3" }, // color
        ],
      },
    ],
  });

  // 3. 初始化 core: VertexBuffer & IndexBuffer（6 个面不同颜色的正方体）
  // prettier-ignore
  const vertices = new Float32Array([
    // 前面 (+Z) - 珊瑚红
    -0.5, -0.5,  0.5,  1.0, 0.35, 0.35,
     0.5, -0.5,  0.5,  1.0, 0.35, 0.35,
     0.5,  0.5,  0.5,  1.0, 0.35, 0.35,
    -0.5,  0.5,  0.5,  1.0, 0.35, 0.35,
    // 后面 (-Z) - 翠绿
     0.5, -0.5, -0.5,  0.3, 0.85, 0.45,
    -0.5, -0.5, -0.5,  0.3, 0.85, 0.45,
    -0.5,  0.5, -0.5,  0.3, 0.85, 0.45,
     0.5,  0.5, -0.5,  0.3, 0.85, 0.45,
    // 顶面 (+Y) - 天蓝
    -0.5,  0.5,  0.5,  0.3, 0.65, 1.0,
     0.5,  0.5,  0.5,  0.3, 0.65, 1.0,
     0.5,  0.5, -0.5,  0.3, 0.65, 1.0,
    -0.5,  0.5, -0.5,  0.3, 0.65, 1.0,
    // 底面 (-Y) - 明黄
    -0.5, -0.5, -0.5,  1.0, 0.85, 0.25,
     0.5, -0.5, -0.5,  1.0, 0.85, 0.25,
     0.5, -0.5,  0.5,  1.0, 0.85, 0.25,
    -0.5, -0.5,  0.5,  1.0, 0.85, 0.25,
    // 右面 (+X) - 紫罗兰
     0.5, -0.5,  0.5,  0.75, 0.4, 1.0,
     0.5, -0.5, -0.5,  0.75, 0.4, 1.0,
     0.5,  0.5, -0.5,  0.75, 0.4, 1.0,
     0.5,  0.5,  0.5,  0.75, 0.4, 1.0,
    // 左面 (-X) - 青色
    -0.5, -0.5, -0.5,  0.25, 0.9, 0.9,
    -0.5, -0.5,  0.5,  0.25, 0.9, 0.9,
    -0.5,  0.5,  0.5,  0.25, 0.9, 0.9,
    -0.5,  0.5, -0.5,  0.25, 0.9, 0.9,
  ]);

  // prettier-ignore
  const indices = new Uint16Array([
     0,  1,  2,   0,  2,  3,
     4,  5,  6,   4,  6,  7,
     8,  9, 10,   8, 10, 11,
    12, 13, 14,  12, 14, 15,
    16, 17, 18,  16, 18, 19,
    20, 21, 22,  20, 22, 23,
  ]);

  const vbo = new VertexBuffer(device, vertices, 24, "cube vbo");
  const ibo = new IndexBuffer(device, indices, "cube ibo");

  // 4. 初始化 core: UniformBuffer（存放 4x4 矩阵 = 16 个 float）
  const ubo = new UniformBuffer(device, 16, "transform ubo");
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: ubo.buffer } }],
  });

  // 生成随机的 X / Y / Z 轴旋转角速度
  const speedX = 0.5 + Math.random() * 1.5;
  const speedY = 0.5 + Math.random() * 1.5;
  const speedZ = 0.5 + Math.random() * 1.5;

  const projMatrix = mat4.create();
  const modelMatrix = mat4.create();
  const finalMatrix = mat4.create();
  const centerOffset = vec3.fromValues(0, 0, -2.8); // 位于屏幕正中心，沿 -Z 推入视野内

  // 5. 渲染循环
  function frame(timeMs: number): void {
    if (!gpu) return;
    const t = timeMs * 0.001;

    // 透视投影矩阵（适应屏幕宽高比）
    mat4.perspective((60 * Math.PI) / 180, gpu.aspect, 0.1, 20, projMatrix);

    // 模型矩阵：平移到屏幕中心 + 随机绕 X/Y/Z 轴旋转
    mat4.identity(modelMatrix);
    mat4.translate(modelMatrix, centerOffset, modelMatrix);
    mat4.rotateX(modelMatrix, t * speedX, modelMatrix);
    mat4.rotateY(modelMatrix, t * speedY, modelMatrix);
    mat4.rotateZ(modelMatrix, t * speedZ, modelMatrix);

    // 合并矩阵并上传到 GPU
    mat4.multiply(projMatrix, modelMatrix, finalMatrix);
    ubo.set(finalMatrix, 0);
    ubo.upload();

    // 录制并提交渲染指令
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.getCurrentColorView(),
          clearValue: { r: 0.09, g: 0.1, b: 0.13, a: 1.0 },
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
    pass.setBindGroup(0, bindGroup);
    pass.setVertexBuffer(0, vbo.rawBuffer);
    pass.setIndexBuffer(ibo.rawBuffer, ibo.indexFormat);
    pass.drawIndexed(ibo.indexCount);

    pass.end();
    device.queue.submit([encoder.finish()]);

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
