import { GPUContext } from "../core/GPUContext";
import { PipelineCache } from "../core/PipelineCache";
import { UniformBuffer, DynamicStorageBuffer } from "../core/buffer";
import { Node3D } from "../scene/Node3D";
import { PerspectiveCamera } from "../scene/Camera";
import { Mesh } from "../scene/Mesh";
import { DirectionalLight, PointLight } from "../scene/Light";
import { mat4 } from "wgpu-matrix";

interface RenderItem {
  mesh: Mesh;
  modelIndex: number;
}

export class ForwardRenderer {
  private readonly gpu: GPUContext;
  private readonly device: GPUDevice;
  private readonly pipelineCache: PipelineCache;

  // 多光源系统：1盏全局平行光 + 任意数量动态点光源数组
  public readonly directionalLight = new DirectionalLight(
    [0.5, 1.0, 0.6],
    [1.0, 0.98, 0.92],
    0.6,
  );
  public readonly pointLights: PointLight[] = [];
  public ambientIntensity = 0.12;

  // @group(0) 绑定 0: 全局帧 UniformBuffer (32 floats = 128 bytes)
  private readonly frameUBO: UniformBuffer;
  // @group(0) 绑定 1: 多点光源动态 StorageBuffer (每个点光源 8 floats = 32 bytes)
  private readonly pointLightStorage: DynamicStorageBuffer;
  private readonly pointLightPack = new Float32Array(8);

  private readonly frameBindGroupLayout: GPUBindGroupLayout;
  private frameBindGroup: GPUBindGroup | null = null;
  private lastLightBufferRef: GPUBuffer | null = null;

  // @group(2): 每个物体占 128 字节（64 字节 modelMatrix + 64 字节 normalMatrix）
  private readonly modelStorage: DynamicStorageBuffer;
  private readonly objectDataPack = new Float32Array(32);
  private readonly tempNormalMat = mat4.create();

  private readonly pipelineLayoutCache = new WeakMap<
    GPUBindGroupLayout,
    GPUPipelineLayout
  >();

  public clearColor: GPUColorDict = { r: 0.08, g: 0.1, b: 0.14, a: 1.0 };

  constructor(gpu: GPUContext) {
    this.gpu = gpu;
    this.device = gpu.device;
    this.pipelineCache = new PipelineCache(this.device);

    // 1. 初始化 @group(0) 全局 UBO (32 floats = 128 bytes):
    // [0..15]:  viewProj (mat4x4)
    // [16..19]: cameraPos.xyz + pointLightCount (u32 bitcast)
    // [20..23]: dirLightDirection.xyz + dirLightIntensity
    // [24..27]: dirLightColor.rgb + ambientIntensity
    this.frameUBO = new UniformBuffer(
      this.device,
      32,
      "ForwardRenderer Frame UBO",
    );

    // 2. 初始化多点光源 StorageBuffer（每个点光源 32 字节）
    this.pointLightStorage = new DynamicStorageBuffer(
      this.device,
      32,
      32,
      false,
      "ForwardRenderer PointLights Storage",
    );

    // 3. 创建包含 binding 0 (UBO) 和 binding 1 (Storage) 的 @group(0) 布局
    this.frameBindGroupLayout = this.device.createBindGroupLayout({
      label: "ForwardRenderer @group(0) multi-light layout",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform" },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: "read-only-storage" },
        },
      ],
    });

    // 所有物体的模型矩阵和法线矩阵(64 + 64)
    this.modelStorage = new DynamicStorageBuffer(
      this.device,
      128,
      1024,
      false,
      "ForwardRenderer Model Matrices",
    );
  }

  addPointLight(light: PointLight): this {
    this.pointLights.push(light);
    return this;
  }

  render(scene: Node3D, camera: PerspectiveCamera): void {
    scene.updateWorldMatrix(false, true);
    camera.updateCameraMatrices();

    // 1. 写入多点光源数据到 DynamicStorageBuffer
    this.pointLightStorage.resetFrame();
    for (const light of this.pointLights) {
      this.pointLightPack[0] = light.position.at(0) ?? 0;
      this.pointLightPack[1] = light.position.at(1) ?? 0;
      this.pointLightPack[2] = light.position.at(2) ?? 0;
      this.pointLightPack[3] = light.intensity;
      this.pointLightPack[4] = light.color[0];
      this.pointLightPack[5] = light.color[1];
      this.pointLightPack[6] = light.color[2];
      this.pointLightPack[7] = 0; // padding
      this.pointLightStorage.push(this.pointLightPack);
    }
    this.pointLightStorage.upload();

    // 若 StorageBuffer 发生扩容重建了底层 GPUBuffer，自动重建 @group(0) BindGroup
    if (
      !this.frameBindGroup ||
      this.lastLightBufferRef !== this.pointLightStorage.rawBuffer
    ) {
      this.frameBindGroup = this.device.createBindGroup({
        label: "ForwardRenderer @group(0) bindGroup",
        layout: this.frameBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: this.frameUBO.buffer } },
          {
            binding: 1,
            resource: { buffer: this.pointLightStorage.rawBuffer },
          },
        ],
      });
      this.lastLightBufferRef = this.pointLightStorage.rawBuffer;
    }

    // 2. 写入相机、平行光与点光源总数到 Frame UBO
    this.frameUBO.set(camera.viewProjectionMatrix, 0);
    this.frameUBO.set(
      [
        camera.worldMatrix.at(12) ?? 0,
        camera.worldMatrix.at(13) ?? 0,
        camera.worldMatrix.at(14) ?? 0,
        this.pointLights.length, // 存入点光源数量
      ],
      16,
    );
    this.frameUBO.set(
      [
        this.directionalLight.direction.at(0) ?? 0.5,
        this.directionalLight.direction.at(1) ?? 1.0,
        this.directionalLight.direction.at(2) ?? 0.6,
        this.directionalLight.intensity,
      ],
      20,
    );
    this.frameUBO.set(
      [
        this.directionalLight.color[0],
        this.directionalLight.color[1],
        this.directionalLight.color[2],
        this.ambientIntensity,
      ],
      24,
    );
    this.frameUBO.upload();

    // 3. 收集并上传所有物体模型矩阵
    const opaqueList: RenderItem[] = [];
    const transparentList: RenderItem[] = [];
    this.modelStorage.resetFrame();

    scene.traverse((node) => {
      if (!node.visible) return;
      if (node instanceof Mesh) {
        // 1. 计算法线矩阵: normalMatrix = transpose(invert(modelMatrix))
        mat4.invert(node.worldMatrix, this.tempNormalMat);
        mat4.transpose(this.tempNormalMat, this.tempNormalMat);

        // 2. 打包写入前 16 个 float (modelMatrix) 和后 16 个 float (normalMatrix)
        this.objectDataPack.set(node.worldMatrix, 0);
        this.objectDataPack.set(this.tempNormalMat, 16);

        const modelIndex = this.modelStorage.push(this.objectDataPack);
        const item: RenderItem = { mesh: node, modelIndex };
        if (node.material.transparent) {
          transparentList.push(item);
        } else {
          opaqueList.push(item);
        }
      }
    });
    this.modelStorage.upload();

    // 4. 录制绘制指令
    const encoder = this.device.createCommandEncoder();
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
    this.pointLightStorage.destroy();
    this.modelStorage.destroy();
  }
}
