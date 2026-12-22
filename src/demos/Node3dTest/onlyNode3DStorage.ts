/// <reference lib="webworker" />
import { mat4 } from "wgpu-matrix";
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import {
  VertexBuffer,
  IndexBuffer,
  UniformBuffer,
  DynamicStorageBuffer,
} from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";
import { Node3D } from "../../scene/Node3D";

// 1. 着色器改造：@group(1) 改为只读 StorageBuffer 数组，通过 instance_index 自动索引每个物体！
const shaderCode = /* wgsl */ `
struct Frame {
  proj: mat4x4<f32>,
};

struct ObjectData {
  world: mat4x4<f32>,
  color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: Frame;
@group(1) @binding(0) var<storage, read> objects: array<ObjectData>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec4<f32>,
};

@vertex
fn vs_main(
  @location(0) pos: vec3<f32>,
  @builtin(instance_index) instanceIdx: u32
) -> VSOut {
  let obj = objects[instanceIdx];
  var out: VSOut;
  out.pos = frame.proj * obj.world * vec4<f32>(pos, 1.0);
  out.color = obj.color;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  return in.color;
}
`;

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("onlyNode3DStorage");

let gpu: GPUContext | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height } = e.data;
  if (type === "init") {
    await testNode3DWithStorage(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu) {
    gpu.resize(width, height);
  }
};

async function testNode3DWithStorage(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);
  const { device } = gpu;

  // 2. 准备缓冲：
  // @group(0): 相机投影矩阵（固定 16 floats，用普通 UniformBuffer 即可）
  const projUBO = new UniformBuffer(device, 16, "proj ubo");

  const projLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: "uniform" },
      },
    ],
  });

  const projBindGroup = device.createBindGroup({
    layout: projLayout,
    entries: [{ binding: 0, resource: { buffer: projUBO.buffer } }],
  });

  // @group(1): 动态扩展的 StorageBuffer（每个物体占 80 字节：64字节矩阵 + 16字节颜色）
  const objStorage = new DynamicStorageBuffer(
    device,
    80,
    16,
    false,
    "nodes storage",
  );

  // 3. 创建管线（显式传入 projLayout 和 objStorage.bindGroupLayout）
  const pipelineCache = new PipelineCache(device);
  const pipeline = pipelineCache.getRenderPipeline({
    label: "node3d storage pipeline",
    layout: device.createPipelineLayout({
      bindGroupLayouts: [projLayout, objStorage.bindGroupLayout],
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

  // 立方体顶点与索引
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
  // 4. 创建三代父子层级（爷爷 -> 爸爸 -> 孙子），演示动态扩容与级联！
  // ==========================================================================
  const grandParent = new Node3D().setPosition(0, 0, -5.5);
  const parent = new Node3D().setPosition(2.0, 0, 0).setScale(0.45, 0.45, 0.45);
  const child = new Node3D().setPosition(1.8, 0, 0).setScale(0.45, 0.45, 0.45);

  grandParent.add(parent);
  parent.add(child);

  const projMatrix = mat4.create();
  const packBuffer = new Float32Array(20); // 16 floats 矩阵 + 4 floats 颜色

  // 辅助函数：把一个 Node3D 的世界矩阵和颜色推入 DynamicStorageBuffer
  const pushNode = (node: Node3D, r: number, g: number, b: number) => {
    packBuffer.set(node.worldMatrix, 0);
    packBuffer.set([r, g, b, 1.0], 16);
    objStorage.push(packBuffer);
  };

  function frame(timeMs: number): void {
    if (!gpu) return;
    const t = timeMs * 0.001;

    // 1. 更新各级节点旋转并级联计算整棵树的世界矩阵
    grandParent.setRotation(0, t * 0.7, 0);
    parent.setRotation(0, t * 1.8, 0);
    child.setRotation(t * 3.0, 0, 0);
    grandParent.updateWorldMatrix();

    // 2. 上传投影矩阵
    mat4.perspective((50 * Math.PI) / 180, gpu.aspect, 0.1, 30, projMatrix);
    projUBO.set(projMatrix, 0);
    projUBO.upload();

    // 3. 将所有节点的数据一口气推入 DynamicStorageBuffer 并上传
    objStorage.resetFrame();
    pushNode(grandParent, 1.0, 0.35, 0.35); // 实例 0：红色大方块（爷爷）
    pushNode(parent, 0.25, 0.85, 0.45); // 实例 1：绿色中方块（爸爸）
    pushNode(child, 0.25, 0.75, 1.0); // 实例 2：蓝色小方块（孙子）
    objStorage.upload();

    // 4. 一次实例化绘制调用（drawIndexed）画完所有 3 个节点！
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
    pass.setBindGroup(0, projBindGroup);
    pass.setBindGroup(1, objStorage.group);
    pass.setVertexBuffer(0, vbo.rawBuffer);
    pass.setIndexBuffer(ibo.rawBuffer, ibo.indexFormat);

    // 关键：传入 objStorage.count（3个实例），一次 DrawCall 全部画完！
    pass.drawIndexed(ibo.indexCount, objStorage.count);

    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
