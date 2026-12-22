/// <reference lib="webworker" />
import { GPUContext, type RenderCanvas } from "../../core/GPUContext";
import { UniformBuffer } from "../../core/buffer";
import { Texture2D } from "../../core/Texture";
import { PipelineCache } from "../../core/PipelineCache";
import { PerspectiveCamera } from "../../scene/Camera";
import { Geometry } from "../../scene/Geometry";
import { BasicMaterial } from "../../scene/Material";
import { Mesh } from "../../scene/Mesh";

import { installWorkerErrorReporting } from "../../app/workerErrorReporting";
installWorkerErrorReporting("onlyMesh.worker");

let gpu: GPUContext | null = null;
let camera: PerspectiveCamera | null = null;

self.onmessage = async (e: MessageEvent) => {
  const { type, canvas, width, height } = e.data;
  if (type === "init") {
    await testOnlyMesh(canvas as RenderCanvas, width, height);
  } else if (type === "resize" && gpu && camera) {
    gpu.resize(width, height);
    camera.aspect = gpu.aspect;
    camera.updateProjectionMatrix();
  }
};

async function testOnlyMesh(
  canvas: RenderCanvas,
  width: number,
  height: number,
): Promise<void> {
  gpu = await GPUContext.create(canvas);
  gpu.resize(width, height);
  const { device } = gpu;

  // 1. 准备 @group(0) 相机 UBO 与 @group(2) 模型矩阵 UBO（匹配 BasicMaterial 的着色器声明）
  const frameUBO = new UniformBuffer(device, 16, "frame vp");
  const frameLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: "uniform" },
      },
    ],
  });
  const frameBindGroup = device.createBindGroup({
    layout: frameLayout,
    entries: [{ binding: 0, resource: { buffer: frameUBO.buffer } }],
  });

  const objUBO = new UniformBuffer(device, 16, "obj model");
  const objLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: "uniform" },
      },
    ],
  });
  const objBindGroup = device.createBindGroup({
    layout: objLayout,
    entries: [{ binding: 0, resource: { buffer: objUBO.buffer } }],
  });

  // 2. 创建程序化黑白棋盘格纹理
  const checkerTex = await createCheckerTexture(device);

  // 3. 组装 Mesh = Geometry + BasicMaterial（叠加一层暖黄色调）
  const boxGeo = Geometry.createBox(device, 1.4, 1.4, 1.4);
  const boxMat = new BasicMaterial({
    color: [1.0, 0.9, 0.6, 1.0],
    map: checkerTex,
  });
  const cubeMesh = new Mesh(boxGeo, boxMat);

  // 4. 创建管线（拼接 @group(0)相机 + @group(1)材质 + @group(2)物体）
  const pipelineCache = new PipelineCache(device);
  const pipeline = pipelineCache.getRenderPipeline({
    label: "only mesh pipeline",
    layout: device.createPipelineLayout({
      bindGroupLayouts: [
        frameLayout,
        boxMat.getBindGroupLayout(device), // <-- 直接向材质索要 @group(1) 布局！
        objLayout,
      ],
    }),
    shaderCode: boxMat.getShaderCode(), // <-- 直接向材质索要 WGSL 代码！
    vertexBuffers: boxGeo.getVertexBufferLayouts(), // <-- 直接向几何体索要顶点布局！
    colorFormat: gpu.format,
    depthFormat: gpu.depthFormat,
    cullMode: boxMat.cullMode,
  });

  camera = new PerspectiveCamera(50, gpu.aspect, 0.1, 50);
  camera.setPosition(0, 1.8, 3.8).lookAt(0, 0, 0);

  function frame(timeMs: number): void {
    if (!gpu || !camera) return;
    const t = timeMs * 0.001;

    // 更新 Mesh 旋转并上传世界矩阵
    cubeMesh.setRotation(t * 0.6, t * 1.1, 0);
    cubeMesh.updateWorldMatrix();
    objUBO.set(cubeMesh.worldMatrix, 0);
    objUBO.upload();

    camera.updateCameraMatrices();
    frameUBO.set(camera.viewProjectionMatrix, 0);
    frameUBO.upload();

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.getCurrentColorView(),
          clearValue: { r: 0.1, g: 0.12, b: 0.16, a: 1 },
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
    pass.setBindGroup(0, frameBindGroup);
    pass.setBindGroup(1, cubeMesh.material.getBindGroup(device)); // 绑定材质颜色与贴图
    pass.setBindGroup(2, objBindGroup);

    cubeMesh.geometry.bind(pass);
    cubeMesh.geometry.draw(pass);

    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

async function createCheckerTexture(device: GPUDevice): Promise<Texture2D> {
  const off = new OffscreenCanvas(128, 128);
  const ctx = off.getContext("2d")!;
  const size = 32;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? "#ffffff" : "#37474f";
      ctx.fillRect(x * size, y * size, size, size);
    }
  }
  const bitmap = await createImageBitmap(off);
  const tex = Texture2D.fromImageBitmap(device, bitmap, {
    generateMipmaps: true,
  });
  bitmap.close();
  return tex;
}
