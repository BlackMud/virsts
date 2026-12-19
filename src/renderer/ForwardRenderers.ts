import { type Vec3 } from "wgpu-matrix";
import { GPUContext } from "../core/GPUContext";
import { PipelineCache } from "../core/PipelineCache";
import { UniformBuffer, DynamicStorageBuffer } from "../core/buffer";
import { Node3D } from "../scene/Node3D";
import { PerspectiveCamera } from "../scene/Camera";
import { DirectionalLight, PointLight, SpotLight } from "../scene/Light";
import { Skybox } from "../scene/Skybox";
import { SceneBatcher, type RenderBatch } from "./SceneBatcher";
import { ShadowMapManager } from "./ShadowMapManager";

export class ForwardRenderer {
  private readonly gpu: GPUContext;
  private readonly device: GPUDevice;
  private readonly pipelineCache: PipelineCache;

  public readonly batcher: SceneBatcher;
  public readonly shadowManager: ShadowMapManager;

  // 初始化一个平行光源
  public readonly directionalLight = new DirectionalLight(
    [0.5, 1.0, 0.6],
    [1.0, 0.98, 0.92],
    0.6,
  );
  public readonly pointLights: PointLight[] = [];
  public readonly spotLights: SpotLight[] = [];
  public ambientIntensity = 0.12;
  public skybox: Skybox | null = null;
  public clearColor: GPUColorDict = { r: 0.08, g: 0.1, b: 0.14, a: 1.0 }; //屏幕清屏色

  private readonly frameUBO: UniformBuffer;
  private readonly pointLightStorage: DynamicStorageBuffer;
  private readonly pointLightPack = new Float32Array(8);
  private readonly spotLightStorage: DynamicStorageBuffer;
  private readonly spotLightPack = new Float32Array(12);

  private readonly frameBindGroupLayout: GPUBindGroupLayout;
  private frameBindGroup: GPUBindGroup | null = null;
  private lastPointBufferRef: GPUBuffer | null = null;
  private lastSpotBufferRef: GPUBuffer | null = null;

  private readonly fallbackEnvTexture: GPUTexture;
  private readonly fallbackEnvView: GPUTextureView;
  private readonly fallbackEnvSampler: GPUSampler;
  private lastEnvViewRef: GPUTextureView | null = null;

  private readonly pipelineLayoutCache = new WeakMap<
    GPUBindGroupLayout,
    GPUPipelineLayout
  >();

  constructor(gpu: GPUContext) {
    this.gpu = gpu;
    this.device = gpu.device;
    this.pipelineCache = new PipelineCache(this.device);

    this.batcher = new SceneBatcher(this.device, 1024);
    this.shadowManager = new ShadowMapManager(
      this.device,
      this.pipelineCache,
      this.batcher.modelStorage.bindGroupLayout,
      2048,
    );

    this.fallbackEnvTexture = this.device.createTexture({
      label: "Fallback Env CubeMap",
      size: { width: 1, height: 1, depthOrArrayLayers: 6 },
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    const neutralPixel = new Uint8Array([140, 155, 175, 255]);
    for (let layer = 0; layer < 6; layer++) {
      this.device.queue.writeTexture(
        { texture: this.fallbackEnvTexture, origin: [0, 0, layer] },
        neutralPixel,
        { bytesPerRow: 4, rowsPerImage: 1 },
        [1, 1, 1],
      );
    }
    this.fallbackEnvView = this.fallbackEnvTexture.createView({
      dimension: "cube",
    });
    this.fallbackEnvSampler = this.device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      mipmapFilter: "linear",
    });

    this.frameBindGroupLayout = this.device.createBindGroupLayout({
      label: "ForwardRenderer @group(0) layout",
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
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "depth" },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: "comparison" },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 5,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { viewDimension: "cube" },
        },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });

    this.frameUBO = new UniformBuffer(
      this.device,
      48,
      "ForwardRenderer Frame UBO",
    );

    this.pointLightStorage = new DynamicStorageBuffer(
      this.device,
      32,
      32,
      false,
      "ForwardRenderer PointLights Storage",
    );

    this.spotLightStorage = new DynamicStorageBuffer(
      this.device,
      48,
      16,
      false,
      "ForwardRenderer SpotLights Storage",
    );
  }

  /**
   * 查看阴影是否开启阴影功能
   */
  get enableShadows(): boolean {
    return this.shadowManager.enabled;
  }
  /**
   * 是否启用阴影功能(默认:true)
   */
  set enableShadows(val: boolean) {
    this.shadowManager.enabled = val;
  }

  /**
   * 获取正交相机目标点
   */
  get shadowCameraTarget(): Vec3 {
    return this.shadowManager.target;
  }

  /**
   * 添加点光源
   */
  addPointLight(light: PointLight): this {
    this.pointLights.push(light);
    return this;
  }

  /**
   * 添加聚光灯
   */
  addSpotLight(light: SpotLight): this {
    this.spotLights.push(light);
    return this;
  }

  render(scene: Node3D, camera: PerspectiveCamera): void {
    scene.updateWorldMatrix(false, true);
    camera.updateCameraMatrices();
    // 阴影已关闭时不再更新阴影相机与上传 lightViewProj
    if (this.shadowManager.enabled) {
      this.shadowManager.update(this.directionalLight);
    }

    // 1. 上传动态点光源与聚光灯数组
    this.uploadLights();

    // 2. 更新主通道全局 Frame UBO (48 floats)
    this.frameUBO.set(camera.viewProjectionMatrix, 0);
    this.frameUBO.set(this.shadowManager.camera.viewProjectionMatrix, 16);
    this.frameUBO.set(
      [
        camera.worldMatrix.at(12) ?? 0,
        camera.worldMatrix.at(13) ?? 0,
        camera.worldMatrix.at(14) ?? 0,
        this.pointLights.length,
      ],
      32,
    );
    this.frameUBO.set(
      [
        this.directionalLight.direction.at(0) ?? 0.5,
        this.directionalLight.direction.at(1) ?? 1.0,
        this.directionalLight.direction.at(2) ?? 0.6,
        this.directionalLight.intensity,
      ],
      36,
    );
    this.frameUBO.set(
      [
        this.directionalLight.color[0],
        this.directionalLight.color[1],
        this.directionalLight.color[2],
        this.ambientIntensity,
      ],
      40,
    );
    // x = 聚光灯数量，y = 阴影开关（1 开启 / 0 关闭）。
    // 着色器据此在关闭阴影时直接返回无阴影，避免主通道仍采样上一帧遗留的阴影贴图。
    this.frameUBO.set(
      [this.spotLights.length, this.shadowManager.enabled ? 1 : 0, 0, 0],
      44,
    );
    this.frameUBO.upload();

    // 3. 收集并上传合批物体变换矩阵
    const { opaqueBatches, transparentBatches, shadowBatches } =
      this.batcher.prepareBatches(
        scene,
        camera.viewProjectionMatrix,
        this.shadowManager.enabled,
      );

    const encoder = this.device.createCommandEncoder();

    // Pass 1: 阴影深度通道
    this.shadowManager.renderPass(
      encoder,
      this.batcher.modelStorage,
      shadowBatches,
    );

    // Pass 2: 主渲染通道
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

    if (this.frameBindGroup) {
      pass.setBindGroup(0, this.frameBindGroup);
    }
    pass.setBindGroup(2, this.batcher.modelStorage.group);

    this.drawBatchList(pass, opaqueBatches);

    // 渲染天空盒子
    if (this.skybox) {
      this.skybox.render(
        pass,
        this.pipelineCache,
        camera,
        this.gpu.format,
        this.gpu.depthFormat,
      );
    }

    this.drawBatchList(pass, transparentBatches);

    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  /**
   * 更新提交所有的光源到缓冲区
   */
  private uploadLights(): void {
    this.pointLightStorage.resetFrame();
    for (const light of this.pointLights) {
      this.pointLightPack[0] = light.position.at(0) ?? 0;
      this.pointLightPack[1] = light.position.at(1) ?? 0;
      this.pointLightPack[2] = light.position.at(2) ?? 0;
      this.pointLightPack[3] = light.intensity;
      this.pointLightPack[4] = light.color[0];
      this.pointLightPack[5] = light.color[1];
      this.pointLightPack[6] = light.color[2];
      this.pointLightPack[7] = 0;
      this.pointLightStorage.push(this.pointLightPack);
    }
    this.pointLightStorage.upload();

    this.spotLightStorage.resetFrame();
    for (const spot of this.spotLights) {
      this.spotLightPack[0] = spot.position.at(0) ?? 0;
      this.spotLightPack[1] = spot.position.at(1) ?? 0;
      this.spotLightPack[2] = spot.position.at(2) ?? 0;
      this.spotLightPack[3] = spot.intensity;
      this.spotLightPack[4] = spot.direction.at(0) ?? 0;
      this.spotLightPack[5] = spot.direction.at(1) ?? -1;
      this.spotLightPack[6] = spot.direction.at(2) ?? 0;
      this.spotLightPack[7] = Math.cos(spot.innerAngle);
      this.spotLightPack[8] = spot.color[0];
      this.spotLightPack[9] = spot.color[1];
      this.spotLightPack[10] = spot.color[2];
      this.spotLightPack[11] = Math.cos(
        Math.max(spot.outerAngle, spot.innerAngle + 0.001),
      );
      this.spotLightStorage.push(this.spotLightPack);
    }
    this.spotLightStorage.upload();

    const activeEnvView = this.skybox
      ? this.skybox.cubeView
      : this.fallbackEnvView;
    const activeEnvSampler = this.skybox
      ? this.skybox.sampler
      : this.fallbackEnvSampler;

    if (
      !this.frameBindGroup ||
      this.lastPointBufferRef !== this.pointLightStorage.rawBuffer ||
      this.lastSpotBufferRef !== this.spotLightStorage.rawBuffer ||
      this.lastEnvViewRef !== activeEnvView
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
          { binding: 2, resource: this.shadowManager.depthView },
          { binding: 3, resource: this.shadowManager.sampler },
          { binding: 4, resource: { buffer: this.spotLightStorage.rawBuffer } },
          { binding: 5, resource: activeEnvView },
          { binding: 6, resource: activeEnvSampler },
        ],
      });
      this.lastPointBufferRef = this.pointLightStorage.rawBuffer;
      this.lastSpotBufferRef = this.spotLightStorage.rawBuffer;
      this.lastEnvViewRef = activeEnvView;
    }

    if (
      !this.frameBindGroup ||
      this.lastPointBufferRef !== this.pointLightStorage.rawBuffer ||
      this.lastSpotBufferRef !== this.spotLightStorage.rawBuffer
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
          { binding: 2, resource: this.shadowManager.depthView },
          { binding: 3, resource: this.shadowManager.sampler },
          { binding: 4, resource: { buffer: this.spotLightStorage.rawBuffer } },
        ],
      });
      this.lastPointBufferRef = this.pointLightStorage.rawBuffer;
      this.lastSpotBufferRef = this.spotLightStorage.rawBuffer;
    }
  }

  /**
   *
   * 获取正交相机的管线布局，如果没有则创建
   */
  private getOrCreatePipelineLayout(
    matLayout: GPUBindGroupLayout,
  ): GPUPipelineLayout {
    let layout = this.pipelineLayoutCache.get(matLayout);
    if (!layout) {
      layout = this.device.createPipelineLayout({
        bindGroupLayouts: [
          this.frameBindGroupLayout,
          matLayout,
          this.batcher.modelStorage.bindGroupLayout,
        ],
      });
      this.pipelineLayoutCache.set(matLayout, layout);
    }
    return layout;
  }

  private drawBatchList(
    pass: GPURenderPassEncoder,
    batches: RenderBatch[],
  ): void {
    let lastPipeline: GPURenderPipeline | null = null;
    let lastMaterialBindGroup: GPUBindGroup | null = null;

    for (const batch of batches) {
      const { geometry, material, firstInstance, instanceCount } = batch;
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
      geometry.draw(pass, instanceCount, firstInstance);
    }
  }

  destroy(): void {
    this.frameUBO.destroy();
    this.pointLightStorage.destroy();
    this.spotLightStorage.destroy();
    this.batcher.destroy();
    this.shadowManager.destroy();
    this.skybox?.destroy();
  }
}
