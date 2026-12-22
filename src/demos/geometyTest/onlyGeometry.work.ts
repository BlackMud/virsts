/// <reference lib="webworker" />
import { mat4, vec3 } from "wgpu-matrix";
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { UniformBuffer } from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";
import { Geometry } from "../../scene/Geometry"; // <-- 全场唯一引入的 scene 模块！

// 直接使用 Geometry 自动绑定的 @location(0) position, @location(1) normal, @location(2) uv
const shaderCode = /* wgsl */ `
struct Uniforms { mvp: mat4x4<f32> };
@group(0) @binding(0) var<uniform> ubo: Uniforms;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) uv: vec2<f32>,
};

@vertex
fn vs_main(
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>
) -> VSOut {
  var out: VSOut;
  out.pos = ubo.mvp * vec4<f32>(position, 1.0);
  out.normal = normal;
  out.uv = uv;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  // 把法线方向直接映射成颜色，一眼验证 6 个面的法线和 UV 是否正确！
  //let normColor = in.normal * 0.5 + 0.5;
   let normColor = in.normal;
  return vec4<f32>(normColor, 1.0);
}
`;

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("onlyGeometry.work");

let gpu: GPUContext | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height } = e.data;
  if (type === "init") {
    await testOnlyGeometry(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu) {
    gpu.resize(width, height);
  }
};

async function testOnlyGeometry(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);
  const { device } = gpu;

  // 1. 一行代码创建标准立方体几何体！
  const boxGeo = Geometry.createBox(device, 1.2, 1.2, 1.2);

  // 2. 创建管线时，直接调用 boxGeo.getVertexBufferLayouts() 获取顶点布局
  const pipelineCache = new PipelineCache(device);
  const pipeline = pipelineCache.getRenderPipeline({
    label: "only geometry pipeline",
    shaderCode,
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    cullMode: "back",
    vertexBuffers: boxGeo.getVertexBufferLayouts(),
  });

  const ubo = new UniformBuffer(device, 16, "mvp ubo");
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: ubo.buffer } }],
  });

  const proj = mat4.create();
  const model = mat4.create();
  const mvp = mat4.create();
  const offset = vec3.fromValues(0, 0, -5.5);

  function frame(timeMs: number): void {
    if (!gpu) return;
    const t = timeMs * 0.001;

    mat4.perspective((50 * Math.PI) / 180, gpu.aspect, 0.1, 20, proj);
    mat4.identity(model);
    mat4.translate(model, offset, model);
    mat4.rotateY(model, t * 0.8, model);
    mat4.rotateX(model, t * 0.5, model);
    mat4.multiply(proj, model, mvp);

    ubo.set(mvp, 0);
    ubo.upload();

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
    pass.setBindGroup(0, bindGroup);

    // 3. 一键绑定所有槽位并绘制！
    boxGeo.bind(pass);
    boxGeo.draw(pass);

    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
