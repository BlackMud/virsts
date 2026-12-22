/// <reference lib="webworker" />
import { mat4 } from "wgpu-matrix";
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import {
  VertexBuffer,
  IndexBuffer,
  DynamicUniformBuffer,
} from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";
import { Node3D } from "../../scene/Node3D"; // <-- 全场唯一引入的 scene 模块！

const shaderCode = /* wgsl */ `
struct Frame { proj: mat4x4<f32> };
struct Obj   { world: mat4x4<f32>, color: vec4<f32> };

@group(0) @binding(0) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> obj: Obj;

@vertex
fn vs_main(@location(0) pos: vec3<f32>) -> @builtin(position) vec4<f32> {
  return frame.proj * obj.world * vec4<f32>(pos, 1.0);
}

@fragment
fn fs_main() -> @location(0) vec4<f32> {
  return obj.color;
}
`;

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("onlyNode3D.worker");

let gpu: GPUContext | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height } = e.data;
  if (type === "init") {
    await testOnlyNode3D(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu) {
    gpu.resize(width, height);
  }
};

async function testOnlyNode3D(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);
  const { device } = gpu;

  // @group(0): 投影矩阵
  const projUBO = new DynamicUniformBuffer(device, 64, 1);
  // @group(1): 每个节点的 worldMatrix (16 floats) + 颜色 (4 floats) = 80 字节
  const objUBO = new DynamicUniformBuffer(device, 80, 4);
  console.log(objUBO.elementFloatCount, objUBO.elementByteSize);

  // 1. 准备 core 渲染管线（只传顶点位置）
  const pipelineCache = new PipelineCache(device);
  const pipeline = pipelineCache.getRenderPipeline({
    label: "only node3d pipeline",
    layout: device.createPipelineLayout({
      bindGroupLayouts: [projUBO.bindGroupLayout, objUBO.bindGroupLayout],
    }),
    shaderCode,
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    cullMode: "back",
    vertexBuffers: [
      {
        arrayStride: 12,
        attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }],
      },
    ],
  });

  // 简易立方体顶点
  // prettier-ignore
  const vertices = new Float32Array([
    -0.5, -0.5,  0.5,   0.5, -0.5,  0.5,   0.5,  0.5,  0.5,  -0.5,  0.5,  0.5,
     0.5, -0.5, -0.5,  -0.5, -0.5, -0.5,  -0.5,  0.5, -0.5,   0.5,  0.5, -0.5,
    -0.5,  0.5,  0.5,   0.5,  0.5,  0.5,   0.5,  0.5, -0.5,  -0.5,  0.5, -0.5,
    -0.5, -0.5, -0.5,   0.5, -0.5, -0.5,   0.5, -0.5,  0.5,  -0.5, -0.5,  0.5,
     0.5, -0.5,  0.5,   0.5, -0.5, -0.5,   0.5,  0.5, -0.5,   0.5,  0.5,  0.5,
    -0.5, -0.5, -0.5,  -0.5, -0.5,  0.5,  -0.5,  0.5,  0.5,  -0.5,  0.5, -0.5,
  ]);
  // prettier-ignore
  const indices = new Uint16Array([ 
     0,  1,  2,   0,  2,  3,   4,  5,  6,   4,  6,  7,
     8,  9, 10,   8, 10, 11,  12, 13, 14,  12, 14, 15,
    16, 17, 18,  16, 18, 19,  20, 21, 22,  20, 22, 23,
  ]);
  const vbo = new VertexBuffer(device, vertices, 12);
  const ibo = new IndexBuffer(device, indices);

  // ==========================================================================
  // 2. 核心测试对象：创建父子节点（Node3D）
  // ==========================================================================
  const parentNode = new Node3D();
  parentNode.setPosition(0, 0, -4.5); // 放在屏幕正中心前方

  const childNode = new Node3D();
  childNode.setPosition(1.8, 0, 0); // 局部坐标：在父节点右侧 1.8 米处
  childNode.setScale(0.4, 0.4, 0.4); // 局部缩放：缩小为 0.4 倍

  // 建立父子关系！
  parentNode.add(childNode);

  const projMatrix = mat4.create();
  const objData = new Float32Array(20); // 16 float 矩阵 + 4 float 颜色
  const offsetBuf = new Uint32Array(1);

  function frame(timeMs: number): void {
    if (!gpu) return;
    const t = timeMs * 0.001;

    // 1. 更新节点局部旋转，并调用一次 updateWorldMatrix() 级联计算！
    parentNode.setRotation(0, t * 0.8, 0); // 父节点绕 Y 轴旋转
    childNode.setRotation(t * 2.5, 0, 0); // 子节点绕自身 X 轴翻滚
    parentNode.updateWorldMatrix(); // 自动算出 parentNode.worldMatrix 和 childNode.worldMatrix

    // 2. 写入投影矩阵
    projUBO.resetFrame();
    mat4.perspective((50 * Math.PI) / 180, gpu.aspect, 0.1, 20, projMatrix);
    const projOffset = projUBO.allocateAndWrite(projMatrix);
    projUBO.upload();

    // 3. 把两个节点的 worldMatrix 分别写入 objUBO
    objUBO.resetFrame();
    // 写入父节点（珊瑚红）
    objData.set(parentNode.worldMatrix, 0);
    objData.set([1.0, 0.35, 0.35, 1.0], 16);
    const parentOffset = objUBO.allocateAndWrite(objData);
    //console.log(`obj parentOffset:${parentOffset}`);

    // 写入子节点（天蓝色）
    objData.set(childNode.worldMatrix, 0);
    objData.set([0.25, 0.75, 1.0, 1.0], 16);
    const childOffset = objUBO.allocateAndWrite(objData);
    //console.log(`obj childOffset:${childOffset}`);

    objUBO.upload();

    // 4. 绘制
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
    offsetBuf.set([projOffset], 0);
    pass.setBindGroup(0, projUBO.group, offsetBuf);
    pass.setVertexBuffer(0, vbo.rawBuffer);
    pass.setIndexBuffer(ibo.rawBuffer, ibo.indexFormat);

    // 画父节点
    offsetBuf.set([parentOffset], 0);
    pass.setBindGroup(1, objUBO.group, offsetBuf);
    pass.drawIndexed(ibo.indexCount);

    // 画子节点
    offsetBuf.set([childOffset], 0);
    pass.setBindGroup(1, objUBO.group, offsetBuf);
    pass.drawIndexed(ibo.indexCount);

    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
