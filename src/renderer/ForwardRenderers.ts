import { mat4, type Vec3 } from "wgpu-matrix";
import { GPUContext } from "../core/GPUContext";
import { PipelineCache } from "../core/PipelineCache";
import { RenderTarget } from "../core/RenderTarget";
import { UniformBuffer, DynamicStorageBuffer } from "../core/buffer";
import { Node3D } from "../scene/Node3D";
import { PerspectiveCamera } from "../scene/Camera";
import { DirectionalLight, PointLight, SpotLight } from "../scene/Light";
import {
  createGeometryBindCache,
  resetGeometryBindCache,
  type Geometry,
  type GeometryBindCache,
} from "../scene/Geometry";
import type { Material } from "../scene/Material";
import { SceneBatcher, type RenderBatch } from "./SceneBatcher";
import { ShadowMapManager } from "./ShadowMapManager";
import { TonemapPass } from "./TonemapPass";
import { RenderPassGraph } from "./RenderPassGraph";
import type { RenderPass } from "./RenderPass";
import type { ForwardPassContext } from "./ForwardPassContext";
import {
  RENDERER_PLUGIN_API_VERSION,
  type FrameTimingProfiler,
  type RenderEnvironment,
  type RendererPlugin,
  type SecondaryShadowFrame,
} from "./RendererPlugin";
import { DirectionalShadowPass } from "./passes/DirectionalShadowPass";
import { MainPass } from "./passes/MainPass";
import { TonemapRenderPass } from "./passes/TonemapRenderPass";

interface GeometryPipelineVariant {
  vertexBuffers: GPUVertexBufferLayout[];
  pipeline: GPURenderPipeline;
}

interface MaterialPipelineEntry {
  shaderCode: string;
  cullMode: GPUCullMode;
  depthWriteEnabled: boolean;
  depthCompare: GPUCompareFunction;
  transparent: boolean;
  pipelineLayout: GPUPipelineLayout;
  colorFormat: GPUTextureFormat;
  depthFormat: GPUTextureFormat;
  geometryPipelines: WeakMap<
    Geometry,
    Map<number, GeometryPipelineVariant>
  >;
}

const TRANSPARENT_BLEND_STATE: GPUBlendState = {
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
};

/**
 * ForwardRenderer 最近一帧的 CPU 侧渲染统计。
 * 该对象每帧复用同一引用，需要保存快照请展开复制；不包含 GPU timestamp-query 的实际执行耗时。
 */
export interface ForwardRenderStats {
  opaqueBatches: number;
  transparentBatches: number;
  shadowBatches: number;
  mainDrawCalls: number;
  shadowDrawCalls: number;
  /** 主 + 阴影场景 draw；不包含后处理 draw（见 postProcessDrawCalls） */
  drawCalls: number;
  mainVertexBindCalls: number;
  shadowVertexBindCalls: number;
  vertexBindCalls: number;
  mainIndexBindCalls: number;
  shadowIndexBindCalls: number;
  indexBindCalls: number;
  mainPipelineSwitches: number;
  shadowPipelineSwitches: number;
  pipelineSwitches: number;
  materialBindSwitches: number;
  /** 后处理实际 draw：Tonemap 1 次；默认 Bloom 开启时另加提取 + 水平模糊 + 垂直模糊 3 次 */
  postProcessDrawCalls: number;
  /** 整个 render() 的 CPU 墙钟耗时（ms）；首次渲染包含管线 / 绑定组创建 */
  cpuRenderMs: number;
  /** createCommandEncoder -> queue.submit 的 CPU 墙钟耗时（ms） */
  cpuEncodeMs: number;
}

const EMPTY_FORWARD_RENDER_STATS: ForwardRenderStats = {
  opaqueBatches: 0,
  transparentBatches: 0,
  shadowBatches: 0,
  mainDrawCalls: 0,
  shadowDrawCalls: 0,
  drawCalls: 0,
  mainVertexBindCalls: 0,
  shadowVertexBindCalls: 0,
  vertexBindCalls: 0,
  mainIndexBindCalls: 0,
  shadowIndexBindCalls: 0,
  indexBindCalls: 0,
  mainPipelineSwitches: 0,
  shadowPipelineSwitches: 0,
  pipelineSwitches: 0,
  materialBindSwitches: 0,
  postProcessDrawCalls: 0,
  cpuRenderMs: 0,
  cpuEncodeMs: 0,
};

const IDENTITY_MAT4 = mat4.identity();

export class ForwardRenderer {
  private readonly gpu: GPUContext;
  private readonly device: GPUDevice;
  public readonly pipelineCache: PipelineCache;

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
  /** Optional scene environment / sky renderer supplied by a plugin (e.g. Skybox). */
  public environment: RenderEnvironment | null = null;
  // 线性 HDR 清屏色；最终由 TonemapPass 做 ACES Filmic + sRGB OETF 输出到 canvas。
  // 默认值近似保持 HDR 改造前的暗蓝背景观感（原 sRGB 约 0.08 / 0.10 / 0.14）。
  public clearColor: GPUColorDict = { r: 0.0156, g: 0.0194, b: 0.0277, a: 1.0 };
  /** L2：是否对不透明批次按实际状态稳定排序；透明批次始终按相机深度排序。 */
  public sortOpaqueBatches = true;

  /** 色调映射前的线性 HDR 曝光倍率（默认 1.0） */
  public exposure = 1.0;

  private readonly renderStats: ForwardRenderStats = {
    ...EMPTY_FORWARD_RENDER_STATS,
  };
  private readonly mainBindCache: GeometryBindCache = createGeometryBindCache();
  private readonly hdrTarget: RenderTarget;
  private readonly tonemapPass: TonemapPass;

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
  private lastEnvSamplerRef: GPUSampler | null = null;
  private lastSecondaryShadowViewRef: GPUTextureView | null = null;
  private lastSecondaryShadowSamplerRef: GPUSampler | null = null;

  // M11 静态阴影缓存：记录上次实际生成阴影深度图时的输入
  private shadowCacheValid = false;
  private lastShadowSettingsRevision = -1;
  private readonly lastShadowDirection = new Float32Array(3);
  private readonly lastShadowTarget = new Float32Array(3);
  private secondaryShadowFrame: SecondaryShadowFrame | null = null;

  private readonly pipelineLayoutCache = new WeakMap<
    GPUBindGroupLayout,
    GPUPipelineLayout
  >();

  // 材质 + 几何体维度的稳定管线缓存：状态不变时直接复用 GPURenderPipeline，
  // 不再每帧每个 batch 重新构造包含整段 WGSL 的 PipelineConfig / 缓存键。
  private readonly materialPipelineCache = new WeakMap<
    Material,
    MaterialPipelineEntry
  >();
  /** Ordered FrameGraph-style pass list; external plugins may register/unregister optional passes. */
  public readonly passGraph: RenderPassGraph<ForwardPassContext>;
  private readonly plugins = new Map<
    string,
    { plugin: RendererPlugin<any>; api: any }
  >();
  private timingProfiler: FrameTimingProfiler | null = null;
  private pendingFrameTiming: Promise<Record<string, number>> | null = null;
  private destroyed = false;

  /** 最近一帧统计（reused per frame；需要保存请复制） */
  public get stats(): Readonly<ForwardRenderStats> {
    return this.renderStats;
  }

  public get isDestroyed(): boolean {
    return this.destroyed;
  }

  /** Public read-only HDR target views for passes / plugins / readback tests. Do not destroy. */
  public get hdrColorView(): GPUTextureView {
    return this.hdrTarget.view;
  }
  public get hdrColorTexture(): GPUTexture {
    return this.hdrTarget.texture;
  }
  public get hdrColorFormat(): GPUTextureFormat {
    return this.hdrTarget.format;
  }
  public get hdrColorWidth(): number {
    return this.hdrTarget.width;
  }
  public get hdrColorHeight(): number {
    return this.hdrTarget.height;
  }
  public get gpuDevice(): GPUDevice {
    return this.device;
  }
  public get gpuContext(): GPUContext {
    return this.gpu;
  }

  public registerRenderPass(pass: RenderPass<ForwardPassContext>): this {
    if (this.destroyed) {
      throw new Error("ForwardRenderer 已销毁，无法注册 RenderPass");
    }
    this.passGraph.register(pass);
    return this;
  }

  public unregisterRenderPass(id: string): boolean {
    return this.passGraph.unregister(id);
  }

  /** Install a renderer plugin and return its API (or throw on duplicate id). */
  public installPlugin<TApi>(plugin: RendererPlugin<TApi>): TApi {
    if (this.destroyed) {
      throw new Error("ForwardRenderer 已销毁，无法安装插件");
    }
    if (!plugin.id) throw new Error("RendererPlugin.id 不能为空");
    if (this.plugins.has(plugin.id)) {
      throw new Error(`RendererPlugin id 重复: ${plugin.id}`);
    }
    if (
      plugin.apiVersion !== undefined &&
      plugin.apiVersion !== RENDERER_PLUGIN_API_VERSION
    ) {
      throw new Error(
        `RendererPlugin ${plugin.id} apiVersion=${plugin.apiVersion} 不兼容，当前要求 ${RENDERER_PLUGIN_API_VERSION}`,
      );
    }
    const api = plugin.install(this);
    this.plugins.set(plugin.id, { plugin, api });
    return api;
  }

  public uninstallPlugin(id: string): boolean {
    const entry = this.plugins.get(id);
    if (!entry) return false;
    try {
      entry.plugin.uninstall?.(entry.api, this);
    } finally {
      this.plugins.delete(id);
    }
    return true;
  }

  public getPlugin<TApi = unknown>(id: string): TApi | undefined {
    return this.plugins.get(id)?.api as TApi | undefined;
  }

  public get installedPluginIds(): readonly string[] {
    return [...this.plugins.keys()];
  }

  /**
   * Set the generic secondary-shadow frame consumed by the Frame UBO and @group(0) bindings 7/8.
   * Used by the first-party SpotShadow plugin; pass null to disable / restore fallback resources.
   */
  public setSecondaryShadowFrame(frame: SecondaryShadowFrame | null): void {
    if (this.secondaryShadowFrame === frame) return;
    this.secondaryShadowFrame = frame;
    this.frameBindGroup = null;
  }

  /** Install / clear a generic per-pass timing backend (first-party Devtools owns GpuTimestampProfiler). */
  public setFrameTimingProfiler(profiler: FrameTimingProfiler | null): void {
    if (this.timingProfiler === profiler) return;
    this.timingProfiler = profiler;
    this.pendingFrameTiming = null;
  }

  /** Read timings produced by the currently installed timing backend. */
  public async readFrameTiming(): Promise<Record<string, number> | null> {
    const pending = this.pendingFrameTiming;
    this.pendingFrameTiming = null;
    return pending ? await pending : null;
  }

  constructor(gpu: GPUContext) {
    this.gpu = gpu;
    this.device = gpu.device;
    this.pipelineCache = new PipelineCache(this.device);
    this.hdrTarget = new RenderTarget(
      this.device,
      gpu.canvas.width,
      gpu.canvas.height,
      {
        label: "ForwardRenderer HDR Color Target",
        format: "rgba16float",
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      },
    );
    this.tonemapPass = new TonemapPass(
      this.device,
      this.pipelineCache,
      gpu.format,
    );

    this.batcher = new SceneBatcher(this.device, 1024);
    this.shadowManager = new ShadowMapManager(
      this.device,
      this.pipelineCache,
      this.batcher.modelStorage.bindGroupLayout,
      this.batcher.skinMatrixStorage,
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
        {
          binding: 7,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "depth" },
        },
        {
          binding: 8,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: "comparison" },
        },
      ],
    });

    this.frameUBO = new UniformBuffer(
      this.device,
      68,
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

    this.passGraph = new RenderPassGraph<ForwardPassContext>();
    this.passGraph.register(new DirectionalShadowPass());
    this.passGraph.register(new MainPass());
    this.passGraph.register(new TonemapRenderPass(this.tonemapPass));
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
    if (this.destroyed) {
      throw new Error("ForwardRenderer 已销毁，无法 render");
    }
    const renderStart = performance.now();
    const stats = this.renderStats;
    Object.assign(stats, EMPTY_FORWARD_RENDER_STATS);
    this.syncHDRTargetSize();

    scene.updateWorldMatrix(false, true);
    camera.updateCameraMatrices();

    let pluginNeedsShadowCasters = false;
    for (const { plugin, api } of this.plugins.values()) {
      if (plugin.requiresShadowCasters?.(api, this)) {
        pluginNeedsShadowCasters = true;
        break;
      }
    }
    // 1. 收集并上传合批物体变换矩阵（提前以同时得到阴影包围盒与 caster 签名）
    const {
      opaqueBatches,
      transparentBatches,
      shadowBatches,
      shadowBounds,
      shadowCastersChanged,
    } = this.batcher.prepareBatches(
      scene,
      camera.viewProjectionMatrix,
      this.shadowManager.enabled || pluginNeedsShadowCasters,
      camera.viewMatrix,
    );
    stats.opaqueBatches = opaqueBatches.length;
    stats.transparentBatches = transparentBatches.length;
    stats.shadowBatches = shadowBatches.length;

    if (this.sortOpaqueBatches) {
      this.orderOpaqueBatches(opaqueBatches);
    }

    // M10/M11: 仅当影响阴影图的内容变化时更新时间相机/UBO并录制阴影 Pass
    let needsShadowRender = false;
    if (this.shadowManager.enabled) {
      const direction = this.directionalLight.direction;
      const dirX = direction.at(0) ?? 0.5;
      const dirY = direction.at(1) ?? 1.0;
      const dirZ = direction.at(2) ?? 0.6;
      const target = this.shadowManager.target;
      const targetX = target.at(0) ?? 0;
      const targetY = target.at(1) ?? 0;
      const targetZ = target.at(2) ?? 0;
      const cacheInvalid =
        !this.shadowCacheValid ||
        this.lastShadowSettingsRevision !==
          this.shadowManager.settingsRevision ||
        this.lastShadowDirection[0] !== dirX ||
        this.lastShadowDirection[1] !== dirY ||
        this.lastShadowDirection[2] !== dirZ ||
        this.lastShadowTarget[0] !== targetX ||
        this.lastShadowTarget[1] !== targetY ||
        this.lastShadowTarget[2] !== targetZ ||
        shadowCastersChanged;
      if (cacheInvalid) {
        this.shadowManager.update(this.directionalLight, shadowBounds);
        needsShadowRender = true;
        this.shadowCacheValid = true;
        this.lastShadowSettingsRevision =
          this.shadowManager.settingsRevision;
        this.lastShadowDirection[0] = dirX;
        this.lastShadowDirection[1] = dirY;
        this.lastShadowDirection[2] = dirZ;
        // 自动拟合会把 target 更新为 texel snap 后的中心，记录更新后的值
        const updatedTarget = this.shadowManager.target;
        this.lastShadowTarget[0] = updatedTarget.at(0) ?? 0;
        this.lastShadowTarget[1] = updatedTarget.at(1) ?? 0;
        this.lastShadowTarget[2] = updatedTarget.at(2) ?? 0;
      }
    } else {
      // 关闭期间不维护阴影图有效性；重新开启后的第一帧必定重绘
      this.shadowCacheValid = false;
    }

    // 插件在此阶段准备各自逐帧状态（例如 SpotShadow 的缓存判断与 Frame 数据）。
    for (const { plugin, api } of this.plugins.values()) {
      plugin.prepareFrame?.(api, { shadowCastersChanged }, this);
    }

    // 2. 上传动态点光源与聚光灯数组
    this.uploadLights();

    // 3. 更新主通道全局 Frame UBO (68 floats；含主聚光灯 lightVP 与阴影参数)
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
    // z = 1 / mapSize（PCF texelSize），w = 已按光源 far-near 归一化的阴影深度 bias。
    // 着色器据此在关闭阴影时直接返回无阴影，避免主通道仍采样上一帧遗留的阴影贴图。
    this.frameUBO.set(
      [
        this.spotLights.length,
        this.shadowManager.enabled ? 1 : 0,
        this.shadowManager.texelSize,
        this.shadowManager.depthBias,
      ],
      44,
    );
    // 通用 secondary shadow 帧（当前由 SpotShadow 插件提供；未安装时关闭并写入单位矩阵）。
    const secondaryShadow = this.secondaryShadowFrame;
    this.frameUBO.set(
      secondaryShadow?.viewProjectionMatrix ?? IDENTITY_MAT4,
      48,
    );
    this.frameUBO.set(
      [
        secondaryShadow?.enabled ? 1 : 0,
        secondaryShadow?.texelSize ?? 0,
        secondaryShadow?.depthBias ?? 0,
        0,
      ],
      64,
    );
    this.frameUBO.upload();

    const encodeStart = performance.now();
    const encoder = this.device.createCommandEncoder();
    this.timingProfiler?.beginFrame();

    const passContext: ForwardPassContext = {
      encoder,
      device: this.device,
      width: this.gpu.canvas.width,
      height: this.gpu.canvas.height,
      hdrView: this.hdrTarget.view,
      hdrFormat: this.hdrTarget.format,
      depthView: this.gpu.depthTextureView,
      outputView: this.gpu.getCurrentColorView(),
      scene,
      camera,
      stats,
      timing: this.timingProfiler
        ? {
            start: (label) =>
              this.timingProfiler?.mark(encoder, `${label}:start`),
            end: (label) =>
              this.timingProfiler?.mark(encoder, `${label}:end`),
          }
        : undefined,
      gpu: this.gpu,
      pipelineCache: this.pipelineCache,
      batcher: this.batcher,
      shadowManager: this.shadowManager,
      opaqueBatches,
      transparentBatches,
      shadowBatches,
      needsDirectionalShadow: needsShadowRender,
      exposure: this.exposure,
      preTonemapAdditive: { view: null, strength: 0 },
      clearColor: this.clearColor,
      frameBindGroup: this.frameBindGroup,
      environment: this.environment,
      drawBatchList: (pass, batches) => this.drawBatchList(pass, batches),
    };
    this.passGraph.execute(passContext);

    this.device.queue.submit([encoder.finish()]);
    if (this.timingProfiler) {
      this.pendingFrameTiming = this.timingProfiler.endFrame();
    }

    const renderEnd = performance.now();
    stats.drawCalls = stats.mainDrawCalls + stats.shadowDrawCalls;
    stats.vertexBindCalls =
      stats.mainVertexBindCalls + stats.shadowVertexBindCalls;
    stats.indexBindCalls =
      stats.mainIndexBindCalls + stats.shadowIndexBindCalls;
    stats.pipelineSwitches =
      stats.mainPipelineSwitches + stats.shadowPipelineSwitches;
    stats.cpuEncodeMs = renderEnd - encodeStart;
    stats.cpuRenderMs = renderEnd - renderStart;
  }

  /** 画布尺寸变化（GPUContext.resize）后懒重建 HDR 颜色目标。 */
  private syncHDRTargetSize(): void {
    const resized = this.hdrTarget.resize(
      this.gpu.canvas.width,
      this.gpu.canvas.height,
    );
    if (resized) {
      for (const { plugin, api } of this.plugins.values()) {
        plugin.onResize?.(
          api,
          this.gpu.canvas.width,
          this.gpu.canvas.height,
          this,
        );
      }
    }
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

    const activeEnvView = this.environment
      ? this.environment.cubeView
      : this.fallbackEnvView;
    const activeEnvSampler = this.environment
      ? this.environment.sampler
      : this.fallbackEnvSampler;
    const secondaryShadowView =
      this.secondaryShadowFrame?.depthView ?? this.shadowManager.depthView;
    const secondaryShadowSampler =
      this.secondaryShadowFrame?.sampler ?? this.shadowManager.sampler;

    if (
      !this.frameBindGroup ||
      this.lastPointBufferRef !== this.pointLightStorage.rawBuffer ||
      this.lastSpotBufferRef !== this.spotLightStorage.rawBuffer ||
      this.lastEnvViewRef !== activeEnvView ||
      this.lastEnvSamplerRef !== activeEnvSampler ||
      this.lastSecondaryShadowViewRef !== secondaryShadowView ||
      this.lastSecondaryShadowSamplerRef !== secondaryShadowSampler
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
          { binding: 7, resource: secondaryShadowView },
          { binding: 8, resource: secondaryShadowSampler },
        ],
      });
      this.lastPointBufferRef = this.pointLightStorage.rawBuffer;
      this.lastSpotBufferRef = this.spotLightStorage.rawBuffer;
      this.lastEnvViewRef = activeEnvView;
      this.lastEnvSamplerRef = activeEnvSampler;
      this.lastSecondaryShadowViewRef = secondaryShadowView;
      this.lastSecondaryShadowSamplerRef = secondaryShadowSampler;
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
          this.batcher.skinMatrixStorage.bindGroupLayout,
        ],
      });
      this.pipelineLayoutCache.set(matLayout, layout);
    }
    return layout;
  }

  private getOrCreatePipeline(
    material: Material,
    geometry: Geometry,
  ): GPURenderPipeline {
    const matLayout = material.getBindGroupLayout(this.device);
    const pipelineLayout = this.getOrCreatePipelineLayout(matLayout);
    const shaderCode = material.getShaderCode();
    const vertexBuffers = geometry.getVertexBufferLayouts();

    let materialEntry = this.materialPipelineCache.get(material);
    if (
      !materialEntry ||
      materialEntry.shaderCode !== shaderCode ||
      materialEntry.cullMode !== material.cullMode ||
      materialEntry.depthWriteEnabled !== material.depthWriteEnabled ||
      materialEntry.depthCompare !== material.depthCompare ||
      materialEntry.transparent !== material.transparent ||
      materialEntry.pipelineLayout !== pipelineLayout ||
      materialEntry.colorFormat !== this.hdrTarget.format ||
      materialEntry.depthFormat !== this.gpu.depthFormat
    ) {
      materialEntry = {
        shaderCode,
        cullMode: material.cullMode,
        depthWriteEnabled: material.depthWriteEnabled,
        depthCompare: material.depthCompare,
        transparent: material.transparent,
        pipelineLayout,
        colorFormat: this.hdrTarget.format,
        depthFormat: this.gpu.depthFormat,
        geometryPipelines: new WeakMap<
          Geometry,
          Map<number, GeometryPipelineVariant>
        >(),
      };
      this.materialPipelineCache.set(material, materialEntry);
    }

    let geometryVariants = materialEntry.geometryPipelines.get(geometry);
    if (!geometryVariants) {
      geometryVariants = new Map<number, GeometryPipelineVariant>();
      materialEntry.geometryPipelines.set(geometry, geometryVariants);
    }
    const featureKey = material.getPipelineFeatureKey();
    const skinned = geometry.hasSkinAttributes;
    const variantKey = featureKey | (skinned ? 0x1000000 : 0);
    let geometryEntry = geometryVariants.get(variantKey);
    if (!geometryEntry || geometryEntry.vertexBuffers !== vertexBuffers) {
      const pipeline = this.pipelineCache.getRenderPipeline({
        label: material.name || "ForwardPipeline",
        layout: pipelineLayout,
        shaderCode,
        vertexEntry: skinned ? "vs_skinned" : "vs_main",
        vertexBuffers,
        colorFormat: this.hdrTarget.format,
        depthFormat: this.gpu.depthFormat,
        cullMode: material.cullMode,
        depthWriteEnabled: material.depthWriteEnabled,
        depthCompare: material.depthCompare,
        blend: material.transparent ? TRANSPARENT_BLEND_STATE : undefined,
        fragmentConstants: material.getPipelineConstants(),
      });
      geometryEntry = { vertexBuffers, pipeline };
      geometryVariants.set(variantKey, geometryEntry);
    }
    return geometryEntry.pipeline;
  }

  /**
   * L2：按实际解析出的管线、Geometry、材质绑定组做稳定排序。
   * 同一管线内先按 Geometry 分组（便于复用顶点 / 索引绑定），再按材质绑定组相邻；
   * 相同时保持首次出现的相对顺序。透明批次不做此排序，仍按深度顺序绘制。
   */
  private orderOpaqueBatches(batches: RenderBatch[]): void {
    if (batches.length < 2) return;
    const pipelineRanks = new Map<GPURenderPipeline, number>();
    const geometryRanks = new Map<Geometry, number>();
    const materialRanks = new Map<GPUBindGroup, number>();
    const entries = batches.map((batch) => {
      const pipeline = this.getOrCreatePipeline(batch.material, batch.geometry);
      const materialBindGroup = batch.material.getBindGroup(this.device);
      let pipelineRank = pipelineRanks.get(pipeline);
      if (pipelineRank === undefined) {
        pipelineRank = pipelineRanks.size;
        pipelineRanks.set(pipeline, pipelineRank);
      }
      let geometryRank = geometryRanks.get(batch.geometry);
      if (geometryRank === undefined) {
        geometryRank = geometryRanks.size;
        geometryRanks.set(batch.geometry, geometryRank);
      }
      let materialRank = materialRanks.get(materialBindGroup);
      if (materialRank === undefined) {
        materialRank = materialRanks.size;
        materialRanks.set(materialBindGroup, materialRank);
      }
      return { batch, pipelineRank, geometryRank, materialRank };
    });
    entries.sort(
      (a, b) =>
        a.pipelineRank - b.pipelineRank ||
        a.geometryRank - b.geometryRank ||
        a.materialRank - b.materialRank,
    );
    for (let i = 0; i < entries.length; i++) {
      const entry = entries.at(i);
      if (entry) batches[i] = entry.batch;
    }
  }

  private drawBatchList(
    pass: GPURenderPassEncoder,
    batches: RenderBatch[],
  ): void {
    let lastPipeline: GPURenderPipeline | null = null;
    let lastMaterialBindGroup: GPUBindGroup | null = null;
    const bindStats = { vertexBindCalls: 0, indexBindCalls: 0 };
    resetGeometryBindCache(this.mainBindCache);

    for (const batch of batches) {
      const { geometry, material, firstInstance, instanceCount } = batch;
      const pipeline = this.getOrCreatePipeline(material, geometry);
      if (pipeline !== lastPipeline) {
        pass.setPipeline(pipeline);
        lastPipeline = pipeline;
        this.renderStats.mainPipelineSwitches++;
      }
      const matBindGroup = material.getBindGroup(this.device);
      if (matBindGroup !== lastMaterialBindGroup) {
        pass.setBindGroup(1, matBindGroup);
        lastMaterialBindGroup = matBindGroup;
        this.renderStats.materialBindSwitches++;
      }
      geometry.bind(pass, this.mainBindCache, bindStats);
      geometry.draw(pass, instanceCount, firstInstance);
      this.renderStats.mainDrawCalls++;
    }

    this.renderStats.mainVertexBindCalls += bindStats.vertexBindCalls;
    this.renderStats.mainIndexBindCalls += bindStats.indexBindCalls;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    let firstUninstallError: unknown;
    for (const id of [...this.plugins.keys()].reverse()) {
      try {
        this.uninstallPlugin(id);
      } catch (error) {
        if (firstUninstallError === undefined) firstUninstallError = error;
      }
    }
    this.passGraph.dispose();
    this.timingProfiler?.destroy();
    this.timingProfiler = null;
    this.pendingFrameTiming = null;
    this.tonemapPass.destroy();
    this.hdrTarget.destroy();
    this.frameUBO.destroy();
    this.pointLightStorage.destroy();
    this.spotLightStorage.destroy();
    this.batcher.destroy();
    this.shadowManager.destroy();
    this.environment?.destroy?.();
    this.environment = null;
    this.fallbackEnvTexture.destroy();
    if (firstUninstallError !== undefined) throw firstUninstallError;
  }
}
