/// <reference lib="webworker" />
import { mat4, vec3 } from "wgpu-matrix";
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import {
  VertexBuffer,
  IndexBuffer,
  DynamicVertexBuffer,
  DynamicStorageBuffer,
  DynamicUniformBuffer,
} from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";
import { PerspectiveCamera } from "../../scene/Camera";
import { OrbitControls } from "../../app/controls/OrbitControls";

const shaderCode = /* wgsl */ `
struct Frame { viewProj: mat4x4<f32> };
struct Obj   { model: mat4x4<f32> };

@group(0) @binding(0) var<uniform> frame: Frame;
@group(1) @binding(0) var<storage,read> obj: array<mat4x4<f32>>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color: vec3<f32>,
};

@vertex
fn vs_main(
  @builtin(instance_index) idx: u32,
  @location(0) pos: vec3<f32>,
  @location(1) color: vec3<f32>
) -> VSOut {
  var out: VSOut;
  out.pos = frame.viewProj * obj[idx] * vec4<f32>(pos, 1.0);
  out.color = color;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 1.0);
}
`;

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("onlyOrbitControls.worker");

let gpu: GPUContext | null = null;
let camera: PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height, dx, dy, deltaY } = e.data;
  if (type === "init") {
    await testOnlyOrbitControls(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu && camera) {
    gpu.resize(width, height);
    camera.aspect = gpu.aspect;
    camera.updateProjectionMatrix();
  } else if (type === "orbit" && controls) {
    controls.onRotate(dx, dy);
  } else if (type === "zoom" && controls) {
    controls.onZoom(deltaY);
  }
};

async function testOnlyOrbitControls(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);
  const { device } = gpu;

  // @group(0): 相机 VP 矩阵
  const frameUBO = new DynamicUniformBuffer(device, 16 * 4, 2, "frame vp");
  // @group(1): 动态偏移模型矩阵缓冲（网格和立方体各占一个独立 256 字节槽位）
  const objDynamicSBO = new DynamicStorageBuffer(
    device,
    64,
    4,
    false,
    "obj models",
  );

  const sharedPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [frameUBO.bindGroupLayout, objDynamicSBO.bindGroupLayout],
  });

  const vertexLayout: GPUVertexBufferLayout[] = [
    {
      arrayStride: 24,
      attributes: [
        { shaderLocation: 0, offset: 0, format: "float32x3" },
        { shaderLocation: 1, offset: 12, format: "float32x3" },
      ],
    },
  ];

  // 创建两个管线一个用了来绘制立方体，一个用来绘制地面网格
  const pipelineCache = new PipelineCache(device);
  const cubePipeline = pipelineCache.getRenderPipeline({
    label: "orbit cube pipeline",
    layout: sharedPipelineLayout,
    shaderCode,
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    cullMode: "back",
    vertexBuffers: vertexLayout,
  });

  const gridPipeline = pipelineCache.getRenderPipeline({
    label: "orbit grid pipeline",
    layout: sharedPipelineLayout,
    shaderCode,
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    topology: "line-list",
    vertexBuffers: vertexLayout,
  });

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

  const gridVBO = new DynamicVertexBuffer(device, 24, 128);
  let gridSize: number = 100;
  for (let i = -gridSize; i <= gridSize; i++) {
    const c = i === 0 ? 0.55 : 0.25;
    gridVBO.pushVertices([i, 0, -gridSize, c, c, c, i, 0, gridSize, c, c, c]);
    gridVBO.pushVertices([-gridSize, 0, i, c, c, c, gridSize, 0, i, c, c, c]);
  }
  gridVBO.upload();

  // ==========================================================================
  // 设置非原点目标 (2, 1, -2)，验证 OrbitControls 围绕任意目标点轨道旋转！
  // ==========================================================================
  const targetPos = vec3.fromValues(2, 1, -2);

  camera = new PerspectiveCamera(50, gpu.aspect, 0.1, 100);
  camera.setPosition(2, 3.5, 4);

  controls = new OrbitControls(camera);
  vec3.copy(targetPos, controls.target);
  controls.syncFromCamera();

  const identityMatrix = mat4.identity();
  const cubeModelMatrix = mat4.translate(mat4.identity(), targetPos);

  let lastTimeMs: number | null = null;
  function frame(timeMs: number): void {
    if (!gpu || !camera || !controls) return;
    const dt =
      lastTimeMs === null ? 0 : (timeMs - lastTimeMs) * 0.001;
    lastTimeMs = timeMs;

    controls.update(dt);
    camera.updateCameraMatrices();
    const cameraOffset = frameUBO.allocateAndWrite(camera.viewProjectionMatrix);
    frameUBO.upload();

    mat4.rotateY(cubeModelMatrix, 0.01, cubeModelMatrix); // 让立方体自转
    // 分别写入两个物体的模型矩阵并一次性上传
    objDynamicSBO.resetFrame();
    const gridOffset = objDynamicSBO.push(identityMatrix);
    const cubeOffset = objDynamicSBO.push(cubeModelMatrix);
    objDynamicSBO.upload();

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.getCurrentColorView(),
          clearValue: { r: 0.08, g: 0.1, b: 0.13, a: 1 },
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

    pass.setBindGroup(0, frameUBO.group, [cameraOffset]);
    pass.setBindGroup(1, objDynamicSBO.group);

    // 1. 绘制地面网格
    pass.setPipeline(gridPipeline);
    pass.setVertexBuffer(0, gridVBO.rawBuffer);
    pass.draw(gridVBO.vertexCount, 1, 0, gridOffset);

    // 2. 绘制悬停在 (2, 1, -2) 的立方体
    pass.setPipeline(cubePipeline);
    pass.setVertexBuffer(0, vbo.rawBuffer);
    pass.setIndexBuffer(ibo.rawBuffer, ibo.indexFormat);
    pass.drawIndexed(ibo.indexCount, 1, 0, 0, cubeOffset);

    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
