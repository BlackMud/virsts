import { UniformBuffer, type DynamicStorageBuffer } from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";
import { PerspectiveCamera } from "../../scene/Camera";
import type { SpotLight } from "../../scene/Light";
import {
  createGeometryBindCache,
  resetGeometryBindCache,
  type Geometry,
} from "../../scene/Geometry";
import type { RenderBatch } from "../../renderer/SceneBatcher";
import type { ShadowPassStats } from "../../renderer/ShadowMapManager";
import shadowDepthShaderCode from "./shadowDepth.wgsl?raw";

/**
 * 主聚光灯的实时透视阴影：独立 depth32float 深度图与光源 VP UBO。
 * 约定由 renderer.spotLights[0] 作为 caster，fov = 2 * outerAngle，
 * 采样端使用 3x3 PCF 与按深度范围归一化的 slope bias。
 */
export class SpotShadowMapManager {
  private readonly pipelineCache: PipelineCache;
  private readonly skinStorage: DynamicStorageBuffer;
  public enabled = true;
  public readonly mapSize: number;

  private _near = 0.1;
  private _far = 40;
  private _shadowBias = 0.15;
  private _settingsRevision = 0;
  private depthBiasNDC = 0.15 / (40 - 0.1);

  public readonly camera: PerspectiveCamera;
  public readonly depthTexture: GPUTexture;
  public readonly depthView: GPUTextureView;
  public readonly sampler: GPUSampler;

  private readonly lightUBO: UniformBuffer;
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly bindGroup: GPUBindGroup;
  private readonly pipelineLayout: GPUPipelineLayout;
  private readonly pipelineByGeometry = new WeakMap<
    Geometry,
    { vertexBuffers: GPUVertexBufferLayout[]; pipeline: GPURenderPipeline }
  >();
  private readonly bindCache = createGeometryBindCache();

  constructor(
    device: GPUDevice,
    pipelineCache: PipelineCache,
    modelBindGroupLayout: GPUBindGroupLayout,
    skinStorage: DynamicStorageBuffer,
    mapSize = 1024,
  ) {
    this.pipelineCache = pipelineCache;
    this.skinStorage = skinStorage;
    this.mapSize = mapSize;
    this.camera = new PerspectiveCamera(60, 1, this._near, this._far);

    this.depthTexture = device.createTexture({
      label: "SpotShadowMap Depth Texture",
      size: [mapSize, mapSize, 1],
      format: "depth32float",
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.depthView = this.depthTexture.createView();

    this.sampler = device.createSampler({
      label: "SpotShadowMap Comparison Sampler",
      compare: "less",
      magFilter: "linear",
      minFilter: "linear",
    });

    this.lightUBO = new UniformBuffer(device, 16, "SpotShadowPass LightVP UBO");
    this.bindGroupLayout = device.createBindGroupLayout({
      label: "SpotShadowPass @group(0) layout",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "uniform" },
        },
      ],
    });
    this.bindGroup = device.createBindGroup({
      label: "SpotShadowPass @group(0) bindGroup",
      layout: this.bindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.lightUBO.buffer } }],
    });
    this.pipelineLayout = device.createPipelineLayout({
      label: "SpotShadowPass PipelineLayout",
      bindGroupLayouts: [
        this.bindGroupLayout,
        modelBindGroupLayout,
        skinStorage.bindGroupLayout,
      ],
    });
  }

  /** 光源到近裁剪面的距离（> 0） */
  public get near(): number {
    return this._near;
  }
  public set near(value: number) {
    if (!Number.isFinite(value)) return;
    const next = Math.max(1e-4, Math.min(value, this._far - 1e-3));
    if (next !== this._near) {
      this._near = next;
      this._settingsRevision++;
    }
  }

  /** 光源到远裁剪面的距离（必须大于 near） */
  public get far(): number {
    return this._far;
  }
  public set far(value: number) {
    if (!Number.isFinite(value)) return;
    const next = Math.max(this._near + 1e-3, value);
    if (next !== this._far) {
      this._far = next;
      this._settingsRevision++;
    }
  }

  /** 世界单位的光源空间斜率 bias 基准（写入 UBO 时按 far-near 归一化） */
  public get shadowBias(): number {
    return this._shadowBias;
  }
  public set shadowBias(value: number) {
    if (!Number.isFinite(value)) return;
    const next = Math.max(0, value);
    if (next !== this._shadowBias) {
      this._shadowBias = next;
      this._settingsRevision++;
    }
  }

  public get settingsRevision(): number {
    return this._settingsRevision;
  }
  public get texelSize(): number {
    return 1 / this.mapSize;
  }
  public get depthBias(): number {
    return this.depthBiasNDC;
  }

  /** 更新透视光源相机与 lightVP（由主渲染器在需要重绘阴影时调用）。 */
  update(light: SpotLight): void {
    const px = light.position.at(0) ?? 0;
    const py = light.position.at(1) ?? 4;
    const pz = light.position.at(2) ?? 0;
    let dx = light.direction.at(0) ?? 0;
    let dy = light.direction.at(1) ?? -1;
    let dz = light.direction.at(2) ?? 0;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;

    const fovDeg = Math.min(
      170,
      Math.max(1, (light.outerAngle * 2 * 180) / Math.PI),
    );
    this.camera.fov = fovDeg;
    this.camera.aspect = 1;
    this.camera.near = this._near;
    this.camera.far = this._far;
    this.camera.updateProjectionMatrix();
    this.camera.setPosition(px, py, pz);
    this.camera.lookAt(px + dx, py + dy, pz + dz);
    this.camera.updateCameraMatrices();
    this.depthBiasNDC = this._shadowBias / Math.max(1e-6, this._far - this._near);
    this.lightUBO.set(this.camera.viewProjectionMatrix, 0);
    this.lightUBO.upload();
  }

  /** 录制主聚光灯的深度图 Pass（与方向光 ShadowMapManager 同样的 position-only 管线）。 */
  renderPass(
    encoder: GPUCommandEncoder,
    modelStorage: DynamicStorageBuffer,
    opaqueBatches: RenderBatch[],
  ): ShadowPassStats {
    const stats: ShadowPassStats = {
      drawCalls: 0,
      vertexBindCalls: 0,
      indexBindCalls: 0,
      pipelineSwitches: 0,
    };
    if (!this.enabled) return stats;
    resetGeometryBindCache(this.bindCache);

    const pass = encoder.beginRenderPass({
      label: "SpotShadowMap Pass",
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
    pass.setBindGroup(2, this.skinStorage.group);

    let lastPipeline: GPURenderPipeline | null = null;
    for (const batch of opaqueBatches) {
      const skinned = batch.geometry.hasSkinAttributes;
      const vertexBuffers = skinned
        ? batch.geometry.getVertexBufferLayouts()
        : batch.geometry.getPositionVertexBufferLayouts();
      let cached = this.pipelineByGeometry.get(batch.geometry);
      if (!cached || cached.vertexBuffers !== vertexBuffers) {
        const pipeline = this.pipelineCache.getRenderPipeline({
          label: skinned
            ? "SpotShadowDepthSkinnedPipeline"
            : "SpotShadowDepthPipeline",
          layout: this.pipelineLayout,
          shaderCode: shadowDepthShaderCode,
          vertexEntry: skinned ? "vs_skinned" : "vs_main",
          vertexBuffers,
          depthFormat: "depth32float",
          cullMode: "front",
        });
        cached = { vertexBuffers, pipeline };
        this.pipelineByGeometry.set(batch.geometry, cached);
      }
      if (cached.pipeline !== lastPipeline) {
        pass.setPipeline(cached.pipeline);
        lastPipeline = cached.pipeline;
        stats.pipelineSwitches++;
      }
      if (skinned) {
        batch.geometry.bind(pass, this.bindCache, stats);
      } else {
        batch.geometry.bindPosition(pass, this.bindCache, stats);
      }
      batch.geometry.draw(pass, batch.instanceCount, batch.firstInstance);
      stats.drawCalls++;
    }
    pass.end();
    return stats;
  }

  destroy(): void {
    this.lightUBO.destroy();
    this.depthTexture.destroy();
  }
}
