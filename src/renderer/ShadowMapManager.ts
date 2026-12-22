import { vec3 } from "wgpu-matrix";
import { UniformBuffer, DynamicStorageBuffer } from "../core/buffer";
import { PipelineCache } from "../core/PipelineCache";
import { OrthographicCamera } from "../scene/Camera";
import { DirectionalLight } from "../scene/Light";
import {
  createGeometryBindCache,
  resetGeometryBindCache,
  type Geometry,
} from "../scene/Geometry";
import type { Box3 } from "../scene/BoundingBox";
import type { RenderBatch } from "./SceneBatcher";
import shadowDepthShaderCode from "../shaders/shadowDepth.wgsl?raw";

export interface ShadowBounds {
  left: number;
  right: number;
  bottom: number;
  top: number;
  near: number;
  far: number;
  /** 手动模式下光源相机到 target 的距离 */
  lightDistance: number;
}

export interface ShadowPassStats {
  drawCalls: number;
  vertexBindCalls: number;
  indexBindCalls: number;
  pipelineSwitches: number;
}

const DEFAULT_SHADOW_BOUNDS: ShadowBounds = {
  left: -8,
  right: 8,
  bottom: -8,
  top: 8,
  near: 0.5,
  far: 40,
  lightDistance: 18,
};

const AUTO_FIT_NEAR = 0.05;

export class ShadowMapManager {
  private readonly pipelineCache: PipelineCache;
  private readonly skinStorage: DynamicStorageBuffer;

  public enabled = true;
  public readonly mapSize: number;
  public readonly target = vec3.fromValues(0, 0, 0);

  // 自动拟合配置。自动模式默认开启：覆盖所有 caster 的包围球 + padding；
  // 手动模式由 setShadowBounds() 进入，沿用用户给定的投影范围与 target。
  private _autoFit = true;
  private _fitPadding = 0.5;
  private _shadowBias = 0.15; // 光源空间世界单位的斜率 bias 基准
  private _settingsRevision = 0;
  private manualBounds: ShadowBounds = { ...DEFAULT_SHADOW_BOUNDS };
  private depthBiasNDC = 0.15 / (40 - 0.5);

  public readonly camera: OrthographicCamera; //正交投影相机
  public readonly depthTexture: GPUTexture; // 阴影贴图的纹理空间
  public readonly depthView: GPUTextureView; // 阴影贴图的纹理视图
  public readonly sampler: GPUSampler; // 阴影贴图的采样器

  private readonly lightUBO: UniformBuffer; // 光源空间的视图投影矩阵缓冲
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly bindGroup: GPUBindGroup;
  private readonly pipelineLayout: GPUPipelineLayout;
  // 阴影管线只随顶点布局变化；按 Geometry 缓存，避免每帧逐 batch 重复查管线缓存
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
    mapSize = 2048,
  ) {
    this.pipelineCache = pipelineCache;
    this.skinStorage = skinStorage;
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
      bindGroupLayouts: [
        this.bindGroupLayout,
        modelBindGroupLayout,
        skinStorage.bindGroupLayout,
      ],
    });
  }

  /** 自动拟合开关 */
  public get autoFit(): boolean {
    return this._autoFit;
  }
  public set autoFit(value: boolean) {
    if (value !== this._autoFit) {
      this._autoFit = value;
      this._settingsRevision++;
    }
  }

  /** 自动拟合时 caster 包围球之外的额外 padding（世界单位） */
  public get fitPadding(): number {
    return this._fitPadding;
  }
  public set fitPadding(value: number) {
    if (value !== this._fitPadding) {
      this._fitPadding = Math.max(0, value);
      this._settingsRevision++;
    }
  }

  /** 世界单位的光源深度斜率 bias 基准；实际写入 UBO 的值会按当前光源 far-near 归一化 */
  public get shadowBias(): number {
    return this._shadowBias;
  }
  public set shadowBias(value: number) {
    if (value !== this._shadowBias) {
      this._shadowBias = Math.max(0, value);
      this._settingsRevision++;
    }
  }

  /** 影响阴影相机/UBO 的配置版本号，供 ForwardRenderer 的阴影缓存失效判断 */
  public get settingsRevision(): number {
    return this._settingsRevision;
  }

  /** 当前 texelSize（1 / mapSize），写入 Frame UBO 供三份材质 shader 的 PCF 使用 */
  public get texelSize(): number {
    return 1 / this.mapSize;
  }

  /** 当前光源深度 bias（已按 far-near 归一化），写入 Frame UBO */
  public get depthBias(): number {
    return this.depthBiasNDC;
  }

  /**
   * 切换为手动阴影边界，关闭自动拟合。
   */
  setShadowBounds(bounds: ShadowBounds): this {
    if (
      !(bounds.left < bounds.right) ||
      !(bounds.bottom < bounds.top) ||
      !(bounds.near > 0) ||
      !(bounds.far > bounds.near) ||
      !(bounds.lightDistance > 0)
    ) {
      throw new RangeError("ShadowBounds 非法：需要 left<right、bottom<top、0<near<far 且 lightDistance>0");
    }
    this.manualBounds = { ...bounds };
    this._autoFit = false;
    this._settingsRevision++;
    return this;
  }

  /** 恢复自动拟合（按 caster 世界包围球 + fitPadding） */
  useAutoShadowBounds(): this {
    if (!this._autoFit) {
      this._autoFit = true;
      this._settingsRevision++;
    }
    return this;
  }

  /**
   * 更新光源信息
   * @param directionalLight - 光源实例，因为光线是平行的通常用平行光类来描述太阳的光照
   * @param casterBounds - 所有不透明 caster 的世界 AABB 并集（自动拟合用；可为 null 回退手动/默认 bounds）
   */
  update(directionalLight: DirectionalLight, casterBounds?: Box3 | null): void {
    const rawDx = directionalLight.direction.at(0) ?? 0.5;
    const rawDy = directionalLight.direction.at(1) ?? 1.0;
    const rawDz = directionalLight.direction.at(2) ?? 0.6;
    const dirLen = Math.hypot(rawDx, rawDy, rawDz) || 1;
    const dx = rawDx / dirLen;
    const dy = rawDy / dirLen;
    const dz = rawDz / dirLen;

    let tx = this.target.at(0) ?? 0;
    let ty = this.target.at(1) ?? 0;
    let tz = this.target.at(2) ?? 0;
    let left = this.manualBounds.left;
    let right = this.manualBounds.right;
    let bottom = this.manualBounds.bottom;
    let top = this.manualBounds.top;
    let near = this.manualBounds.near;
    let far = this.manualBounds.far;
    let lightDistance = this.manualBounds.lightDistance;

    if (this._autoFit && casterBounds && !casterBounds.isEmpty()) {
      const minX = casterBounds.min.at(0) ?? 0;
      const minY = casterBounds.min.at(1) ?? 0;
      const minZ = casterBounds.min.at(2) ?? 0;
      const maxX = casterBounds.max.at(0) ?? 0;
      const maxY = casterBounds.max.at(1) ?? 0;
      const maxZ = casterBounds.max.at(2) ?? 0;
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const radius =
        Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5;
      // 略微放大半范围，保证 texel snap 最多半 texel 的平移后仍覆盖原包围球。
      const halfExtent =
        Math.max(radius + this._fitPadding, 1e-3) *
        (this.mapSize / Math.max(1, this.mapSize - 1));
      left = -halfExtent;
      right = halfExtent;
      bottom = -halfExtent;
      top = halfExtent;
      near = AUTO_FIT_NEAR;
      const step = (2 * halfExtent) / this.mapSize;
      lightDistance = halfExtent + near + step;
      far = near + 2 * halfExtent + 2 * step;

      // 先用未 snap 中心的相机基向量，再把中心在 right/up 方向对齐到 texel 网格
      this.camera.setPosition(
        cx + dx * lightDistance,
        cy + dy * lightDistance,
        cz + dz * lightDistance,
      ).lookAt(cx, cy, cz);
      this.camera.updateCameraMatrices();
      const view = this.camera.viewMatrix;
      const rx = view.at(0) ?? 1;
      const ry = view.at(4) ?? 0;
      const rz = view.at(8) ?? 0;
      const ux = view.at(1) ?? 0;
      const uy = view.at(5) ?? 1;
      const uz = view.at(9) ?? 0;
      const centerOnRight = cx * rx + cy * ry + cz * rz;
      const centerOnUp = cx * ux + cy * uy + cz * uz;
      const snapRight =
        Math.round(centerOnRight / step) * step - centerOnRight;
      const snapUp = Math.round(centerOnUp / step) * step - centerOnUp;
      tx = cx + rx * snapRight + ux * snapUp;
      ty = cy + ry * snapRight + uy * snapUp;
      tz = cz + rz * snapRight + uz * snapUp;
      vec3.set(tx, ty, tz, this.target);
    }

    this.camera.left = left;
    this.camera.right = right;
    this.camera.bottom = bottom;
    this.camera.top = top;
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    this.camera
      .setPosition(
        tx + dx * lightDistance,
        ty + dy * lightDistance,
        tz + dz * lightDistance,
      )
      .lookAt(tx, ty, tz);
    this.camera.updateCameraMatrices();
    this.depthBiasNDC = this._shadowBias / Math.max(1e-6, far - near);
    this.lightUBO.set(this.camera.viewProjectionMatrix, 0);
    this.lightUBO.upload();
  }

  /**
   * 深度图渲染通道
   * @param encoder - 命令编码器
   * @param modelStorage - 模型矩阵，法线矩阵缓冲
   * @param opaqueBatches - 非透明材质的mesh对象列表
   */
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
    pass.setBindGroup(2, this.skinStorage.group);

    let lastPipeline: GPURenderPipeline | null = null;
    for (const batch of opaqueBatches) {
      // L3：阴影深度 shader 只读取 position，使用 position-only 顶点布局并只绑定该缓冲。
      const skinned = batch.geometry.hasSkinAttributes;
      const vertexBuffers = skinned
        ? batch.geometry.getVertexBufferLayouts()
        : batch.geometry.getPositionVertexBufferLayouts();
      let cached = this.pipelineByGeometry.get(batch.geometry);
      if (!cached || cached.vertexBuffers !== vertexBuffers) {
        const pipeline = this.pipelineCache.getRenderPipeline({
          label: skinned ? "ShadowDepthSkinnedPipeline" : "ShadowDepthPipeline",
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
