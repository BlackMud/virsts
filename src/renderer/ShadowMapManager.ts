import { vec3 } from "wgpu-matrix";
import { UniformBuffer, DynamicStorageBuffer } from "../core/buffer";
import { PipelineCache } from "../core/PipelineCache";
import { OrthographicCamera } from "../scene/Camera";
import { DirectionalLight } from "../scene/Light";
import type { RenderBatch } from "./SceneBatcher";
import shadowDepthShaderCode from "../shaders/shadowDepth.wgsl?raw";

export class ShadowMapManager {
  private readonly pipelineCache: PipelineCache;

  public enabled = true;
  public readonly mapSize: number;
  public readonly target = vec3.fromValues(0, 0, 0);

  public readonly camera: OrthographicCamera; //正交投影相机
  public readonly depthTexture: GPUTexture; // 阴影贴图的纹理空间
  public readonly depthView: GPUTextureView; // 阴影贴图的纹理视图
  public readonly sampler: GPUSampler; // 阴影贴图的采样器

  private readonly lightUBO: UniformBuffer; // 光源空间的视图投影矩阵缓冲
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly bindGroup: GPUBindGroup;
  private readonly pipelineLayout: GPUPipelineLayout;

  constructor(
    device: GPUDevice,
    pipelineCache: PipelineCache,
    modelBindGroupLayout: GPUBindGroupLayout,
    mapSize = 2048,
  ) {
    this.pipelineCache = pipelineCache;
    this.mapSize = mapSize;

    this.camera = new OrthographicCamera(-8, 8, -8, 8, 0.5, 40);

    this.depthTexture = device.createTexture({
      label: "ShadowMap Depth Texture",
      size: [mapSize, mapSize, 1],
      format: "depth32float",
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.depthView = this.depthTexture.createView();

    this.sampler = device.createSampler({
      label: "ShadowMap Comparison Sampler",
      compare: "less",
      magFilter: "linear",
      minFilter: "linear",
    });

    this.lightUBO = new UniformBuffer(device, 16, "ShadowPass LightVP UBO");
    this.bindGroupLayout = device.createBindGroupLayout({
      label: "ShadowPass @group(0) layout",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "uniform" },
        },
      ],
    });
    this.bindGroup = device.createBindGroup({
      label: "ShadowPass @group(0) bindGroup",
      layout: this.bindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.lightUBO.buffer } }],
    });

    this.pipelineLayout = device.createPipelineLayout({
      label: "ShadowPass PipelineLayout",
      bindGroupLayouts: [this.bindGroupLayout, modelBindGroupLayout],
    });
  }

  /**
   * 更新光源信息
   * @param directionalLight - 光源实例，因为光线是平行的通常用平行光类来描述太阳的光照
   */
  update(directionalLight: DirectionalLight): void {
    const tx = this.target.at(0) ?? 0;
    const ty = this.target.at(1) ?? 0;
    const tz = this.target.at(2) ?? 0;

    const lx = tx + (directionalLight.direction.at(0) ?? 0.5) * 18;
    const ly = ty + (directionalLight.direction.at(1) ?? 1.0) * 18;
    const lz = tz + (directionalLight.direction.at(2) ?? 0.6) * 18;

    this.camera.setPosition(lx, ly, lz).lookAt(tx, ty, tz);
    this.camera.updateCameraMatrices();
    this.lightUBO.set(this.camera.viewProjectionMatrix, 0);
    this.lightUBO.upload();
  }

  /**
   * 深度图渲染通道
   * @param encoder - 命令编码器
   * @param modelStorage - 模型矩阵，法线矩阵缓冲
   * @param shadowBatches - 需要投射阴影的不透明批次（包含被主相机视锥剔除、但仍会遮挡光线的物体）
   * @note 该列表不能直接用主相机视锥剔除后的 opaqueBatches，否则视锥外物体的影子会消失
   */
  renderPass(
    encoder: GPUCommandEncoder,
    modelStorage: DynamicStorageBuffer,
    shadowBatches: RenderBatch[],
  ): void {
    if (!this.enabled) return;

    // 只需要生成深度贴图，不需要写入颜色附件
    // 每帧开始之前都要清空重置深度值为1.0
    const pass = encoder.beginRenderPass({
      label: "ShadowMap Pass",
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 1.0,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    });

    pass.setBindGroup(0, this.bindGroup);
    pass.setBindGroup(1, modelStorage.group);

    for (const batch of shadowBatches) {
      const pipeline = this.pipelineCache.getRenderPipeline({
        label: "ShadowDepthPipeline",
        layout: this.pipelineLayout,
        shaderCode: shadowDepthShaderCode,
        vertexBuffers: batch.geometry.getVertexBufferLayouts(),
        depthFormat: "depth32float",
        cullMode: "front",
      });
      pass.setPipeline(pipeline);
      batch.geometry.bind(pass);
      batch.geometry.draw(pass, batch.instanceCount, batch.firstInstance);
    }

    pass.end();
  }

  destroy(): void {
    this.lightUBO.destroy();
    this.depthTexture.destroy();
  }
}
