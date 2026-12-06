import { vec3 } from "wgpu-matrix";
import { GPUContext } from "../core/GPUContext";
import { PipelineCache } from "../core/PipelineCache";
import { UniformBuffer, DynamicStorageBuffer } from "../core/buffer";
import { Node3D } from "../scene/Node3D";
import { PerspectiveCamera } from "../scene/Camera";
import { Mesh } from "../scene/Mesh";

interface RenderItem {
  mesh: Mesh;
  modelIndex: number;
}

export class ForwardRenderer {
  private readonly gpu: GPUContext;
  private readonly device: GPUDevice;
  private readonly pipelineCache: PipelineCache;

  // 全局点光源配置：世界坐标位置、光源颜色、光源亮度强度
  public readonly lightPosition = vec3.fromValues(0, 0, 0);
  public readonly lightColor: [number, number, number] = [1.0, 0.95, 0.85];
  public lightIntensity = 2.5;

  private readonly frameUBO: UniformBuffer;
  private readonly frameBindGroupLayout: GPUBindGroupLayout;
  private readonly frameBindGroup: GPUBindGroup;

  private readonly modelStorage: DynamicStorageBuffer;

  private readonly pipelineLayoutCache = new WeakMap<
    GPUBindGroupLayout,
    GPUPipelineLayout
  >();

  public clearColor: GPUColorDict = { r: 0.1, g: 0.12, b: 0.16, a: 1.0 };

  constructor(gpu: GPUContext) {
    this.gpu = gpu;
    this.device = gpu.device;
    this.pipelineCache = new PipelineCache(this.device);

    // 24 个 float（96 字节）：
    // [0..15]: viewProj (mat4x4)
    // [16..19]: lightPosition.xyz + lightIntensity
    // [20..23]: lightColor.rgb + ambientIntensity
    // [24..27]: cameraPos.xyz + padding (1 float)
    this.frameUBO = new UniformBuffer(
      this.device,
      28,
      "ForwardRenderer Frame UBO",
    );

    this.frameBindGroupLayout = this.device.createBindGroupLayout({
      label: "ForwardRenderer @group(0) layout",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform" },
        },
      ],
    });

    this.frameBindGroup = this.device.createBindGroup({
      label: "ForwardRenderer @group(0) bindGroup",
      layout: this.frameBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUBO.buffer } }],
    });

    this.modelStorage = new DynamicStorageBuffer(
      this.device,
      64,
      1024,
      false,
      "ForwardRenderer Model Matrices",
    );
  }

  render(scene: Node3D, camera: PerspectiveCamera): void {
    scene.updateWorldMatrix(false, true);
    camera.updateCameraMatrices();

    // 1. 写入相机矩阵、点光源数据与世界坐标
    this.frameUBO.set(camera.viewProjectionMatrix, 0);
    this.frameUBO.set(
      [
        this.lightPosition.at(0) ?? 0,
        this.lightPosition.at(1) ?? 0,
        this.lightPosition.at(2) ?? 0,
        this.lightIntensity,
      ],
      16,
    );
    this.frameUBO.set(
      [
        this.lightColor[0],
        this.lightColor[1],
        this.lightColor[2],
        0.15, // 环境光强度（背光面保留微弱基础亮度）
      ],
      20,
    );

    this.frameUBO.set(
      [
        camera.worldMatrix.at(12) ?? 0,
        camera.worldMatrix.at(13) ?? 0,
        camera.worldMatrix.at(14) ?? 0,
        0,
      ],
      24,
    );
    this.frameUBO.upload();

    // 2. 收集可见 Mesh 并写入模型矩阵数组
    const opaqueList: RenderItem[] = [];
    const transparentList: RenderItem[] = [];

    this.modelStorage.resetFrame();

    scene.traverse((node) => {
      if (!node.visible) return;
      if (node instanceof Mesh) {
        const modelIndex = this.modelStorage.push(node.worldMatrix);
        const item: RenderItem = { mesh: node, modelIndex };
        if (node.material.transparent) {
          transparentList.push(item);
        } else {
          opaqueList.push(item);
        }
      }
    });

    this.modelStorage.upload();

    // 3. 录制渲染指令
    const encoder = this.device.createCommandEncoder({
      label: "ForwardRenderer Encoder",
    });
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.gpu.getCurrentColorView(),
          clearValue: this.clearColor,
          loadOp: "clear",
          storeOp: "store",
        },
      ],
      depthStencilAttachment: {
        view: this.gpu.depthTextureView,
        depthClearValue: 1.0,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    });

    pass.setBindGroup(0, this.frameBindGroup);
    pass.setBindGroup(2, this.modelStorage.group);

    this.drawRenderList(pass, opaqueList);
    this.drawRenderList(pass, transparentList);

    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private getOrCreatePipelineLayout(
    matLayout: GPUBindGroupLayout,
  ): GPUPipelineLayout {
    let layout = this.pipelineLayoutCache.get(matLayout);
    if (!layout) {
      layout = this.device.createPipelineLayout({
        bindGroupLayouts: [
          this.frameBindGroupLayout,
          matLayout,
          this.modelStorage.bindGroupLayout,
        ],
      });
      this.pipelineLayoutCache.set(matLayout, layout);
    }
    return layout;
  }

  private drawRenderList(pass: GPURenderPassEncoder, list: RenderItem[]): void {
    let lastPipeline: GPURenderPipeline | null = null;
    let lastMaterialBindGroup: GPUBindGroup | null = null;

    for (const item of list) {
      const { mesh, modelIndex } = item;
      const { geometry, material } = mesh;

      const matLayout = material.getBindGroupLayout(this.device);
      const pipelineLayout = this.getOrCreatePipelineLayout(matLayout);

      const pipeline = this.pipelineCache.getRenderPipeline({
        label: material.name || "ForwardPipeline",
        layout: pipelineLayout,
        shaderCode: material.getShaderCode(),
        vertexBuffers: geometry.getVertexBufferLayouts(),
        colorFormat: this.gpu.format,
        depthFormat: this.gpu.depthFormat,
        cullMode: material.cullMode,
        depthWriteEnabled: material.depthWriteEnabled,
        depthCompare: material.depthCompare,
        blend: material.transparent
          ? {
              color: {
                srcFactor: "src-alpha",
                dstFactor: "one-minus-src-alpha",
                operation: "add",
              },
              alpha: {
                srcFactor: "one",
                dstFactor: "one-minus-src-alpha",
                operation: "add",
              },
            }
          : undefined,
      });

      if (pipeline !== lastPipeline) {
        pass.setPipeline(pipeline);
        lastPipeline = pipeline;
      }

      const matBindGroup = material.getBindGroup(this.device);
      if (matBindGroup !== lastMaterialBindGroup) {
        pass.setBindGroup(1, matBindGroup);
        lastMaterialBindGroup = matBindGroup;
      }

      geometry.bind(pass);
      geometry.draw(pass, 1, modelIndex);
    }
  }

  destroy(): void {
    this.frameUBO.destroy();
    this.modelStorage.destroy();
  }
}
