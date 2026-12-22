/// <reference lib="webworker" />
import { mat4, vec3 } from "wgpu-matrix";
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { UniformBuffer, DynamicVertexBuffer } from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";

const shaderCode = /* wgsl */ `
struct Uniforms {
  mvp: mat4x4<f32>,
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
  out.pos = ubo.mvp * vec4<f32>(position, 1.0);
  out.color = color;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 1.0);
}
`;

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("ndcVisualizer.worker");

let gpu: GPUContext | null = null;
// 相机轨道旋转角度（接收主线程鼠标拖拽）
let yaw = -0.55;
let pitch = 0.35;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height, dx, dy } = e.data;
  if (type === "init") {
    await startVisualizer(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu) {
    gpu.resize(width, height);
  } else if (type === "orbit") {
    yaw += dx * 0.008;
    pitch = Math.max(-1.4, Math.min(1.4, pitch + dy * 0.008));
  }
};

async function startVisualizer(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);
  const { device } = gpu;

  const pipelineCache = new PipelineCache(device);
  const vertexLayout: GPUVertexBufferLayout[] = [
    {
      arrayStride: 24, // x, y, z, r, g, b = 6 * 4 bytes
      attributes: [
        { shaderLocation: 0, offset: 0, format: "float32x3" },
        { shaderLocation: 1, offset: 12, format: "float32x3" },
      ],
    },
  ];

  // 1. 创建一个两条管线共用的显式 BindGroupLayout 和 PipelineLayout
  const sharedLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: "uniform" },
      },
    ],
  });

  // 管线布局
  const pipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [sharedLayout],
  });

  // 管线 1：绘制线框（NDC 盒子边界 + XYZ 坐标轴）
  const linePipeline = pipelineCache.getRenderPipeline({
    label: "ndc box lines",
    shaderCode,
    layout: pipelineLayout,
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    topology: "line-list",
    vertexBuffers: vertexLayout,
  });

  // 管线 2：绘制三角形面（盒子内部的交叉测试三角形）
  const triPipeline = pipelineCache.getRenderPipeline({
    label: "ndc test triangles",
    shaderCode,
    layout: pipelineLayout,
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    topology: "triangle-list",
    cullMode: "none",
    vertexBuffers: vertexLayout,
  });

  // 使用你写的 DynamicVertexBuffer 收集所有线段（NDC 盒子边框 + XYZ 三轴）
  const lineVBO = new DynamicVertexBuffer(device, 24, 128, "ndc lines");
  buildNDCBoxAndAxes(lineVBO);
  lineVBO.upload();

  // 使用 DynamicVertexBuffer 收集内部交叉三角形
  const triVBO = new DynamicVertexBuffer(device, 24, 32, "ndc triangles");
  // prettier-ignore
  triVBO.pushVertices([
    // 红色三角形：平躺在 Z = 0.3 处
    -0.5, -0.5, 0.3,   1.0, 0.25, 0.25,
     0.5, -0.5, 0.3,   1.0, 0.25, 0.25,
     0.0,  0.6, 0.3,   1.0, 0.25, 0.25,
    // 蓝色三角形：从 Z = 0.8 斜穿至 Z = 0.05
    -0.6,  0.3, 0.8,   0.2, 0.65, 1.0,
    -0.6, -0.3, 0.8,   0.2, 0.65, 1.0,
     0.7,  0.0, 0.02,  0.2, 0.95, 1.0,
  ]);
  triVBO.upload();

  const ubo = new UniformBuffer(device, 16, "mvp ubo");
  const bindGroup = device.createBindGroup({
    layout: sharedLayout,
    entries: [{ binding: 0, resource: { buffer: ubo.buffer } }],
  });

  const proj = mat4.create();
  const view = mat4.create();
  const model = mat4.create();
  const mvp = mat4.create();
  const boxCenter = vec3.fromValues(0, 0, -0.5); // 把 Z∈[0,1] 盒子中心移到原点方便观察
  const target = vec3.fromValues(0, 0, 0);
  const up = vec3.fromValues(0, 1, 0);

  function frame(): void {
    if (!gpu) return;

    // 外部观察相机（轨道环绕查看整个 NDC 盒子）
    const radius = 3.2;
    const eyeX = Math.sin(yaw) * Math.cos(pitch) * radius;
    const eyeY = Math.sin(pitch) * radius;
    const eyeZ = Math.cos(yaw) * Math.cos(pitch) * radius;

    mat4.perspective((70 * Math.PI) / 180, gpu.aspect, 0.1, 50, proj);
    mat4.lookAt(vec3.fromValues(eyeX, eyeY, eyeZ), target, up, view);

    // 将 NDC 盒子中心 (0, 0, 0.5) 平移到世界原点，方便360度围绕它旋转观察
    mat4.identity(model);
    mat4.translate(model, boxCenter, model);

    mat4.multiply(proj, view, mvp);
    mat4.multiply(mvp, model, mvp);

    ubo.set(mvp, 0);
    ubo.upload();

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.getCurrentColorView(),
          clearValue: { r: 0.08, g: 0.09, b: 0.12, a: 1.0 },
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

    pass.setBindGroup(0, bindGroup);

    // 1. 绘制 NDC 盒子边框与 XYZ 彩色坐标轴
    pass.setPipeline(linePipeline);
    pass.setVertexBuffer(0, lineVBO.rawBuffer);
    pass.draw(lineVBO.vertexCount);

    // 2. 绘制盒子内部的交叉三角形
    pass.setPipeline(triPipeline);
    pass.setVertexBuffer(0, triVBO.rawBuffer);
    pass.draw(triVBO.vertexCount);

    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

// 构建 WebGPU NDC 空间线框 (X:[-1,1], Y:[-1,1], Z:[0,1]) 与三色坐标轴
function buildNDCBoxAndAxes(vbo: DynamicVertexBuffer): void {
  const pushLine = (
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    r: number,
    g: number,
    b: number,
  ) => {
    // prettier-ignore
    vbo.pushVertices([
      x1, y1, z1, r, g, b,
      x2, y2, z2, r, g, b,
    ]);
  };

  // 1. 近裁剪面 (Z = 0) 矩形框 —— 亮青白色（代表屏幕近端）
  pushLine(-1, -1, 0, 1, -1, 0, 0.4, 0.85, 0.95);
  pushLine(1, -1, 0, 1, 1, 0, 0.4, 0.85, 0.95);
  pushLine(1, 1, 0, -1, 1, 0, 0.4, 0.85, 0.95);
  pushLine(-1, 1, 0, -1, -1, 0, 0.4, 0.85, 0.95);

  // 2. 远裁剪面 (Z = 1) 矩形框 —— 暗灰色（代表屏幕深处）
  pushLine(-1, -1, 1, 1, -1, 1, 0.35, 0.38, 0.45);
  pushLine(1, -1, 1, 1, 1, 1, 0.35, 0.38, 0.45);
  pushLine(1, 1, 1, -1, 1, 1, 0.35, 0.38, 0.45);
  pushLine(-1, 1, 1, -1, -1, 1, 0.35, 0.38, 0.45);

  // 3. 连接近裁剪面与远裁剪面的 4 条纵深棱边 (Z: 0 -> 1)
  pushLine(-1, -1, 0, -1, -1, 1, 0.35, 0.38, 0.45);
  pushLine(1, -1, 0, 1, -1, 1, 0.35, 0.38, 0.45);
  pushLine(1, 1, 0, 1, 1, 1, 0.35, 0.38, 0.45);
  pushLine(-1, 1, 0, -1, 1, 1, 0.35, 0.38, 0.45);

  // 4. 从原点 (0, 0, 0) 射出的三根彩色坐标轴（带小箭头）
  // +X 轴（红色：从 0 到 +1）
  pushLine(0, 0, 0, 1.2, 0, 0, 1.0, 0.2, 0.2);
  pushLine(1.2, 0, 0, 1.1, 0.06, 0, 1.0, 0.2, 0.2);
  pushLine(1.2, 0, 0, 1.1, -0.06, 0, 1.0, 0.2, 0.2);

  // +Y 轴（绿色：从 0 到 +1）
  pushLine(0, 0, 0, 0, 1.2, 0, 0.2, 1.0, 0.3);
  pushLine(0, 1.2, 0, 0.06, 1.1, 0, 0.2, 1.0, 0.3);
  pushLine(0, 1.2, 0, -0.06, 1.1, 0, 0.2, 1.0, 0.3);

  // +Z 轴（蓝色：从 Z=0 近裁剪面中心射向 Z=1 远裁剪面深处）
  pushLine(0, 0, 0, 0, 0, 1.2, 0.25, 0.55, 1.0);
  pushLine(0, 0, 1.2, 0, 0.06, 1.1, 0.25, 0.55, 1.0);
  pushLine(0, 0, 1.2, 0, -0.06, 1.1, 0.25, 0.55, 1.0);
}
