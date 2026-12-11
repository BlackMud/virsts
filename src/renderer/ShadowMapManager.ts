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

  public readonly camera: OrthographicCamera;
  public readonly depthTexture: GPUTexture;
  public readonly depthView: GPUTextureView;
  public readonly sampler: GPUSampler;

  private readonly lightUBO: UniformBuffer;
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

  renderPass(
    encoder: GPUCommandEncoder,
    modelStorage: DynamicStorageBuffer,
    opaqueBatches: RenderBatch[],
  ): void {
    if (!this.enabled) return;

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

    for (const batch of opaqueBatches) {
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
