import { UniformBuffer } from "../core/buffer";
import { Texture2D } from "../core/Texture";
import basicShaderCode from "../shaders/basic.wgsl?raw";
import lamberShaderCode from "../shaders/lamber.wgsl?raw";
import phongShaderCode from "../shaders/phong.wgsl?raw";
import pbrShaderCode from "../shaders/pbr.wgsl?raw";

interface SharedMaterialFallbackPack {
  device: GPUDevice;
  white: Texture2D;
  flatNormal: Texture2D;
  refCount: number;
}

// 兜底纹理按 device 共享：只创建一份 1x1 白 + 平坦法线，材质仅持有引用并计数；
// 最后一个引用释放时才销毁，避免每个材质各建 GPU 纹理，也避免单个材质误销毁共享纹理。
const sharedFallbackPacks = new WeakMap<
  GPUDevice,
  SharedMaterialFallbackPack
>();

function acquireSharedFallbackPack(
  device: GPUDevice,
): SharedMaterialFallbackPack {
  let pack = sharedFallbackPacks.get(device);
  if (!pack) {
    pack = {
      device,
      white: Texture2D.createSolidColor(
        device,
        [255, 255, 255, 255],
        "Shared material white fallback",
      ),
      flatNormal: Texture2D.createSolidColor(
        device,
        [128, 128, 255, 255],
        "Shared material flat normal fallback",
      ),
      refCount: 0,
    };
    sharedFallbackPacks.set(device, pack);
  }
  pack.refCount++;
  return pack;
}

function releaseSharedFallbackPack(pack: SharedMaterialFallbackPack): void {
  if (pack.refCount <= 0) return;
  pack.refCount--;
  if (pack.refCount === 0) {
    pack.white.destroy();
    pack.flatNormal.destroy();
    sharedFallbackPacks.delete(pack.device);
  }
}

// 材质接管的贴图引用计数：GLTFLoader 创建的 Texture2D 可被多个材质共享，
// 只有最后一个接管它的材质 destroy 时才真正释放 GPU 纹理。
const adoptedTextureRefCounts = new WeakMap<Texture2D, number>();

//  @group(1) ：【材质资源频段】— 仅在切换不同材质实例时重新绑定（支持状态去重）
// │  ▶ 标准材质布局 (Basic / Lambert / Phong):
// │    • @binding(0) UniformBuffer (32B 或 48B): baseColor + specularParams + alphaParams
// │    • @binding(1) GPUSampler: 双线性/Mipmap 纹理采样器 (全局缓存池复用)
// │    • @binding(2) GPUTextureView: baseMap 基础色贴图 (无贴图时用 1×1 纯白兜底)
// │  ▶ 物理渲染材质布局 (PBRMaterial):
// │    • @binding(0) UniformBuffer (64B): baseColor + pbrFactors + emissiveFactor + alphaParams
// │    • @binding(1) GPUSampler: baseMap 自身采样器
// │    • @binding(2) GPUTextureView: baseMap (基础反照率贴图)
// │    • @binding(3) GPUTextureView: metallicRoughnessMap (G:粗糙度, B:金属度)
// │    • @binding(4) GPUTextureView: normalMap (默认 1×1 平坦法线 128,128,255)
// │    • @binding(5) GPUTextureView: emissiveMap (自发光贴图)
// │    • @binding(6) GPUTextureView: occlusionMap (R: 环境遮蔽)
// │    • @binding(7) GPUSampler: metallicRoughnessMap 自身采样器
// │    • @binding(8) GPUSampler: normalMap 自身采样器
// │    • @binding(9) GPUSampler: emissiveMap 自身采样器
// │    • @binding(10) GPUSampler: occlusionMap 自身采样器

export interface BaseMaterialOptions {
  /** 材质的基础色 */
  color?: [number, number, number, number];
  /** 材质的贴图 */
  map?: Texture2D | null;
  /** Alpha 测试阈值：> 0 时片元 alpha < 阈值则 discard（glTF alphaMode=MASK）；0 表示关闭 */
  alphaCutoff?: number;
  /** 裁剪模式 */
  cullMode?: GPUCullMode;
  /** 开启混合透明 */
  transparent?: boolean;
}

// 兼容旧类型别名
export type BasicMaterialOptions = BaseMaterialOptions;

// ============================================================================
// 材质抽象基类：统一封装颜色、基础贴图、UBO/BindGroup 缓存与资源销毁
// ============================================================================
export abstract class Material {
  public name = "";
  public cullMode: GPUCullMode = "back";
  public depthWriteEnabled = true;
  public depthCompare: GPUCompareFunction = "less";
  public transparent = false;

  public color: [number, number, number, number];
  private _alphaCutoff = 0;
  protected map: Texture2D | null;
  private fallbackPack: SharedMaterialFallbackPack | null = null;
  private ownedTextures: Set<Texture2D> | null = null;

  protected uniformBuffer: UniformBuffer | null = null;
  private bindGroup: GPUBindGroup | null = null;

  /** UBO 脏：只重写并上传 uniform 数据，不重建绑定组 */
  protected uniformDirty = true;
  /** 绑定组脏：贴图 / 采样器变化时需要重建 GPUBindGroup */
  protected bindGroupDirty = true;

  // 所有标准材质共用完全一致的 @group(1)
  // 布局：binding 0 (UBO), binding 1 (Sampler), binding 2 (Texture)
  private static sharedLayoutCache = new WeakMap<
    GPUDevice,
    GPUBindGroupLayout
  >();

  constructor(options: BaseMaterialOptions = {}) {
    this.color = options.color ? [...options.color] : [1, 1, 1, 1];
    this.map = options.map ?? null;
    this._alphaCutoff = Math.min(
      1,
      Math.max(0, Number.isFinite(options.alphaCutoff ?? 0) ? (options.alphaCutoff ?? 0) : 0),
    );

    if (options.cullMode !== undefined) {
      this.cullMode = options.cullMode;
    }
    if (options.transparent !== undefined) {
      this.transparent = options.transparent;
      this.depthWriteEnabled = !options.transparent; // 开启透明混合后需要关闭深度写入
    }
  }

  /**
   * 设置颜色
   * @param r - 红色通道
   * @param g - 绿色通道
   * @param b - 蓝色通道
   * @param a - alpha值，透明度
   * @return 返回材质实例
   */
  setColor(r: number, g: number, b: number, a = 1): this {
    this.color = [r, g, b, a];
    this.markUniformDirty();
    return this;
  }

  /** Alpha 测试阈值；直接赋值会自动标脏 UBO */
  public get alphaCutoff(): number {
    return this._alphaCutoff;
  }
  public set alphaCutoff(value: number) {
    const v = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
    if (v === this._alphaCutoff) return;
    this._alphaCutoff = v;
    this.markUniformDirty();
  }

  /**
   * 设置纹理贴图
   * @param texture - 传入的贴图
   * @returns 返回材质实例
   */
  setMap(texture: Texture2D | null): this {
    this.map = texture;
    this.markBindGroupDirty();
    return this;
  }

  /** 管线特化位掩码：仅包含编译期可确定的材质特性（标准材质：bit0 = hasBaseMap）。 */
  public getPipelineFeatureKey(): number {
    return this.map ? 1 : 0;
  }

  /**
   * 传给 PipelineCache 的 WGSL override 常量（fragment 阶段）。
   * 标准材质使用 hasBaseMap；PBRMaterial 覆盖为五张贴图存在性。
   */
  public getPipelineConstants(): Record<string, number> {
    return { hasBaseMap: this.map ? 1 : 0 };
  }

  /** 只标记 uniform 参数脏，可在下次 getBindGroup 时只重写 UBO */
  protected markUniformDirty(): void {
    this.uniformDirty = true;
  }

  /** 标记贴图绑定脏，下次 getBindGroup 需要重建 GPUBindGroup */
  protected markBindGroupDirty(): void {
    this.bindGroupDirty = true;
  }

  /**
   * 获取当前 device 的共享兜底纹理包；每个材质只登记一次引用，destroy() 时释放。
   */
  protected acquireFallbackPack(device: GPUDevice): SharedMaterialFallbackPack {
    if (!this.fallbackPack) {
      this.fallbackPack = acquireSharedFallbackPack(device);
    }
    return this.fallbackPack;
  }

  /**
   * 接管一组贴图的所有权（共享引用计数）。材质 destroy() 时释放这些引用，
   * 最后一个释放的材质会销毁对应 Texture2D。用于 GLTFLoader 创建的贴图等
   * 由材质生命周期管理的资源；外部共享纹理不要随意交给材质接管。
   */
  public adoptTextures(
    textures: Iterable<Texture2D | null | undefined>,
  ): this {
    if (!this.ownedTextures) this.ownedTextures = new Set();
    for (const texture of textures) {
      if (!texture || this.ownedTextures.has(texture)) continue;
      this.ownedTextures.add(texture);
      adoptedTextureRefCounts.set(
        texture,
        (adoptedTextureRefCounts.get(texture) ?? 0) + 1,
      );
    }
    return this;
  }

  private releaseOwnedTextures(): void {
    if (!this.ownedTextures) return;
    for (const texture of this.ownedTextures) {
      const next = (adoptedTextureRefCounts.get(texture) ?? 1) - 1;
      if (next <= 0) {
        adoptedTextureRefCounts.delete(texture);
        texture.destroy();
      } else {
        adoptedTextureRefCounts.set(texture, next);
      }
    }
    this.ownedTextures.clear();
  }

  /**
   * 子类只需实现：返回自己的 WGSL 着色器源码
   */
  abstract getShaderCode(): string;

  /**
   * 子类可选重写：返回该材质 UniformBuffer 需要的 float 数量（默认 8 个 float = 32 字节：baseColor + alphaParams）
   */
  protected getUniformFloatCount(): number {
    return 8;
  }

  /**
   * 子类可选重写：在上传 UBO 前写入子类特有的额外参数
   * 注: 默认已由基类写入 [0..3] 的 baseColor
   */
  protected writeExtraUniforms(_ubo: UniformBuffer): void {}

  /**
   * 获取绑定组布局
   */
  getBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
    let layout = Material.sharedLayoutCache.get(device);
    if (!layout) {
      layout = device.createBindGroupLayout({
        label: "StandardMaterial @group(1) layout",
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.FRAGMENT,
            buffer: { type: "uniform" },
          },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        ],
      });
      Material.sharedLayoutCache.set(device, layout);
    }
    return layout;
  }

  getBindGroup(device: GPUDevice): GPUBindGroup {
    if (!this.uniformBuffer) {
      this.uniformBuffer = new UniformBuffer(
        device,
        this.getUniformFloatCount(),
        `${this.name || "Material"} UBO`,
      );
      // 新建 UBO 后必须重新上传数据并重建绑定组
      this.uniformDirty = true;
      this.bindGroupDirty = true;
    }

    if (this.uniformDirty) {
      this.uniformBuffer.set(this.color, 0);
      this.writeExtraUniforms(this.uniformBuffer);
      this.uniformBuffer.set(
        [this.alphaCutoff, 0, 0, 0],
        this.getUniformFloatCount() - 4,
      );
      this.uniformBuffer.upload();
      this.uniformDirty = false;
    }

    if (this.bindGroupDirty || !this.bindGroup) {
      let activeTex = this.map;
      if (!activeTex) {
        activeTex = this.acquireFallbackPack(device).white;
      }

      this.bindGroup = device.createBindGroup({
        label: `${this.name || "Material"} bindGroup`,
        layout: this.getBindGroupLayout(device),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer.buffer } },
          { binding: 1, resource: activeTex.sampler },
          { binding: 2, resource: activeTex.view },
        ],
      });

      this.bindGroupDirty = false;
    }

    return this.bindGroup;
  }

  destroy(): void {
    this.uniformBuffer?.destroy();
    this.uniformBuffer = null;
    this.bindGroup = null;
    this.releaseOwnedTextures();
    if (this.fallbackPack) {
      releaseSharedFallbackPack(this.fallbackPack);
      this.fallbackPack = null;
    }
    // 销毁后重新 getBindGroup 时，需要重新上传 UBO 并创建绑定组
    this.uniformDirty = true;
    this.bindGroupDirty = true;
  }
}

// ============================================================================
// 1. 基础无光照材质（极简子类，仅保留独有 Shader）
// ============================================================================
export class BasicMaterial extends Material {
  private static readonly shaderCode = basicShaderCode;

  constructor(options: BaseMaterialOptions = {}) {
    super(options);
    this.name = "BasicPipeline";
  }

  getShaderCode(): string {
    return BasicMaterial.shaderCode;
  }
}

// ============================================================================
// 2. 朗伯漫反射材质（支持平行光阴影 + 多点光源，无高光）
// ============================================================================
export class LambertMaterial extends Material {
  private static readonly shaderCode = lamberShaderCode;
  constructor(options: BaseMaterialOptions = {}) {
    super(options);
    this.name = "LambertPipeline";
  }
  getShaderCode(): string {
    return LambertMaterial.shaderCode;
  }
}
// ============================================================================
// 3. Blinn-Phong 镜面高光材质（仅扩展 shininess 与 specularStrength 两个特有属性）
// ============================================================================
export interface PhongMaterialOptions extends BaseMaterialOptions {
  shininess?: number; //光泽度/反光度
  specularStrength?: number; // 镜面/高光强度
}
export class PhongMaterial extends Material {
  public shininess: number;
  public specularStrength: number;
  private static readonly shaderCode = phongShaderCode;
  constructor(options: PhongMaterialOptions = {}) {
    super(options);
    this.name = "PhongPipeline";
    this.shininess = options.shininess ?? 32;
    this.specularStrength = options.specularStrength ?? 0.8;
  }
  setShininess(value: number): this {
    this.shininess = value;
    this.markUniformDirty();
    return this;
  }
  setSpecularStrength(value: number): this {
    this.specularStrength = value;
    this.markUniformDirty();
    return this;
  }
  getShaderCode(): string {
    return PhongMaterial.shaderCode;
  }
  protected override getUniformFloatCount(): number {
    return 12; // 4 baseColor + 4 specularParams + 4 alphaParams
  }
  protected override writeExtraUniforms(ubo: UniformBuffer): void {
    ubo.set([this.shininess, this.specularStrength, 0, 0], 4);
  }
}

// ============================================================================
// 3. PBR材质
// ============================================================================

export interface PBRMaterialOptions extends BaseMaterialOptions {
  /**
   * 金属度  
   * 取值: 0.0 ~ 1.0  
   * 控制表面有多像“纯金属”。  
   * - 0.0：非金属（塑料、木头、布料、陶瓷），漫反射为主，高光呈白色。  
   * - 1.0：纯金属（黄金、钢铁、铜），没有漫反射，高光反射会带上金属自身颜色（如黄金反射金色高光）。
   */
  metallic?: number;

  /**
   * 粗糙度  
   * 取值范围:0.0 ~ 1.0  
   * 控制微表面的光滑程度（决定高光亮斑的大小与锐利度）。  
   * - 0.0：极度光滑（镜面/抛光金属），高光点极小、极锐利刺眼。  
   * - 1.0：极度粗糙（磨砂玻璃、水泥、粉笔），光线向四面八方散
   */
  roughness?: number;

  /**
   * 法线凹凸强度  
   * 取值范围：通常0.0 ~ 2.0  
   * 控制法线贴图产生的表面凹凸深浅倍数。  
   * - 1.0：标准原图凹凸深度。  
   * - 0.0：完全抹平凹凸细节（退化为光滑平面）  
   *
   * 数值越大，划痕和铆钉的立体阴影越深。
   */
  normalScale?: number;

  /**
   * 自发光颜色  
   * 取值：[R, G, B]（可大于 1.0）  
   * 物体无需任何外部灯光自己发出的光亮颜色（如屏幕、指示灯、岩浆）。  
   * 默认 [0, 0, 0] 表示不发光。
   */
  emissiveColor?: [number, number, number];

  /**
   * 金属度-粗糙度组合贴图
   * 为了节省显存，glTF 标准把两个参数打包进同一张图片的不同颜色通道里：  
   * - 绿色通道 (G)：存储每个像素的局部粗糙度（比如划痕处粗糙度高、漆面处粗糙度低）。  
   * - 蓝色通道 (B)：存储每个像素的局部金属度（比如盔甲壳体 B=1 是纯金属，面罩橡胶圈 B=0 是非金属）。  
   */
  metallicRoughnessMap?: Texture2D | null;

  /**
   * 切线空间法线贴图  
   * 一张看起来偏紫蓝色的图片，用 RGB 三个颜色通道编码了微表面细小凹凸的朝向偏移（X, Y, Z）。  
   * 作用：在不增加任何三角形面数的前提下，骗过光照计算，让平坦的三角形表面呈现出细腻的划痕、凹坑、织物纹理和铆钉立体感。  
   */
  normalMap?: Texture2D | null;

  /**
   * 自发光贴图  
   * 一张局部带颜色的贴图（不发光的部位是纯黑色 [0, 0, 0]）。  
   * - 比如战损头盔的眼部和两侧能量条在贴图上是亮橙色，渲染时只有这些灯条区域会自己亮起来，即使关掉场景里所有灯光也能在黑暗中清晰发光。
   */
  emissiveMap?: Texture2D | null;

  /**
   * 环境遮蔽贴图（glTF occlusionTexture）
   * 使用 R 通道：1 表示无遮蔽，0 表示完全遮蔽，只影响环境光 / IBL，不影响直接光。
   */
  occlusionMap?: Texture2D | null;

  /**
   * 遮蔽强度：finalAO = mix(1.0, occlusionSample.r, occlusionStrength)
   */
  occlusionStrength?: number;
}

export class PBRMaterial extends Material {
  private _metallic: number;
  private _roughness: number;
  private _normalScale: number;
  private _occlusionStrength: number;
  private _emissiveColor: [number, number, number];

  private _metallicRoughnessMap: Texture2D | null;
  private _normalMap: Texture2D | null;
  private _emissiveMap: Texture2D | null;
  private _occlusionMap: Texture2D | null;

  private pbrBindGroup: GPUBindGroup | null = null;

  private static pbrLayoutCache = new WeakMap<GPUDevice, GPUBindGroupLayout>();

  constructor(options: PBRMaterialOptions = {}) {
    super(options);
    this.name = "PBRPipeline";
    this._metallic = options.metallic ?? 1.0;
    this._roughness = options.roughness ?? 1.0;
    this._normalScale = options.normalScale ?? 1.0;
    this._occlusionStrength = options.occlusionStrength ?? 1.0;
    this._emissiveColor = options.emissiveColor
      ? [...options.emissiveColor]
      : [0, 0, 0];

    this._metallicRoughnessMap = options.metallicRoughnessMap ?? null;
    this._normalMap = options.normalMap ?? null;
    this._emissiveMap = options.emissiveMap ?? null;
    this._occlusionMap = options.occlusionMap ?? null;
  }

  // ==========================================================================
  // 运行期修改参数：标量 / 颜色只标脏 UBO，贴图变化才标脏绑定组
  // 直接赋值 material.roughness = 0.2 也会走 setter 自动生效
  // ==========================================================================
  public get metallic(): number {
    return this._metallic;
  }
  public set metallic(value: number) {
    if (this._metallic === value) return;
    this._metallic = value;
    this.markUniformDirty();
  }

  public get roughness(): number {
    return this._roughness;
  }
  public set roughness(value: number) {
    if (this._roughness === value) return;
    this._roughness = value;
    this.markUniformDirty();
  }

  public get normalScale(): number {
    return this._normalScale;
  }
  public set normalScale(value: number) {
    if (this._normalScale === value) return;
    this._normalScale = value;
    this.markUniformDirty();
  }

  public get occlusionStrength(): number {
    return this._occlusionStrength;
  }
  public set occlusionStrength(value: number) {
    if (this._occlusionStrength === value) return;
    this._occlusionStrength = value;
    this.markUniformDirty();
  }

  public get emissiveColor(): [number, number, number] {
    return this._emissiveColor;
  }
  public set emissiveColor(value: [number, number, number]) {
    const c = this._emissiveColor;
    if (c && c[0] === value[0] && c[1] === value[1] && c[2] === value[2]) {
      return;
    }
    this._emissiveColor = [value[0], value[1], value[2]];
    this.markUniformDirty();
  }

  public get metallicRoughnessMap(): Texture2D | null {
    return this._metallicRoughnessMap;
  }
  public set metallicRoughnessMap(texture: Texture2D | null) {
    if (this._metallicRoughnessMap === texture) return;
    this._metallicRoughnessMap = texture;
    this.markBindGroupDirty();
  }

  public get normalMap(): Texture2D | null {
    return this._normalMap;
  }
  public set normalMap(texture: Texture2D | null) {
    if (this._normalMap === texture) return;
    this._normalMap = texture;
    this.markBindGroupDirty();
  }

  public get emissiveMap(): Texture2D | null {
    return this._emissiveMap;
  }
  public set emissiveMap(texture: Texture2D | null) {
    if (this._emissiveMap === texture) return;
    this._emissiveMap = texture;
    this.markBindGroupDirty();
  }

  public get occlusionMap(): Texture2D | null {
    return this._occlusionMap;
  }
  public set occlusionMap(texture: Texture2D | null) {
    if (this._occlusionMap === texture) return;
    this._occlusionMap = texture;
    this.markBindGroupDirty();
  }

  /** 链式设置金属度（纯标量，只重传 UBO） */
  setMetallic(value: number): this {
    this.metallic = value;
    return this;
  }
  /** 链式设置粗糙度（纯标量，只重传 UBO） */
  setRoughness(value: number): this {
    this.roughness = value;
    return this;
  }
  setNormalScale(value: number): this {
    this.normalScale = value;
    return this;
  }
  setOcclusionStrength(value: number): this {
    this.occlusionStrength = value;
    return this;
  }
  /** 逐通道修改自发光颜色；直接给 emissiveColor 赋新数组同样会标脏 */
  setEmissiveColor(r: number, g: number, b: number): this {
    const c = this._emissiveColor;
    if (c[0] === r && c[1] === g && c[2] === b) return this;
    c[0] = r;
    c[1] = g;
    c[2] = b;
    this.markUniformDirty();
    return this;
  }
  setMetallicRoughnessMap(texture: Texture2D | null): this {
    this.metallicRoughnessMap = texture;
    return this;
  }
  setNormalMap(texture: Texture2D | null): this {
    this.normalMap = texture;
    return this;
  }
  setEmissiveMap(texture: Texture2D | null): this {
    this.emissiveMap = texture;
    return this;
  }
  setOcclusionMap(texture: Texture2D | null): this {
    this.occlusionMap = texture;
    return this;
  }

  public override getPipelineFeatureKey(): number {
    return (
      (this.map ? 1 : 0) |
      (this._metallicRoughnessMap ? 2 : 0) |
      (this._normalMap ? 4 : 0) |
      (this._emissiveMap ? 8 : 0) |
      (this._occlusionMap ? 16 : 0)
    );
  }

  public override getPipelineConstants(): Record<string, number> {
    const key = this.getPipelineFeatureKey();
    return {
      hasBaseMap: key & 1 ? 1 : 0,
      hasMetallicRoughnessMap: key & 2 ? 1 : 0,
      hasNormalMap: key & 4 ? 1 : 0,
      hasEmissiveMap: key & 8 ? 1 : 0,
      hasOcclusionMap: key & 16 ? 1 : 0,
    };
  }

  getShaderCode(): string {
    return pbrShaderCode;
  }

  protected override getUniformFloatCount(): number {
    return 16; // baseColor(4) + pbrFactors(4) + emissiveFactor(4) + alphaParams(4)
  }

  protected override writeExtraUniforms(ubo: UniformBuffer): void {
    ubo.set(
      [this.metallic, this.roughness, this.normalScale, this.occlusionStrength],
      4,
    );
    ubo.set(
      [this.emissiveColor[0], this.emissiveColor[1], this.emissiveColor[2], 0],
      8,
    );
  }

  override getBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
    let layout = PBRMaterial.pbrLayoutCache.get(device);
    if (!layout) {
      layout = device.createBindGroupLayout({
        label: "PBRMaterial @group(1) layout",
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.FRAGMENT,
            buffer: { type: "uniform" },
          },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} }, // baseMap
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} }, // metallicRoughnessMap
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: {} }, // normalMap
          { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: {} }, // emissiveMap
          { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: {} }, // occlusionMap
          { binding: 7, visibility: GPUShaderStage.FRAGMENT, sampler: {} }, // metallicRoughnessMap sampler
          { binding: 8, visibility: GPUShaderStage.FRAGMENT, sampler: {} }, // normalMap sampler
          { binding: 9, visibility: GPUShaderStage.FRAGMENT, sampler: {} }, // emissiveMap sampler
          { binding: 10, visibility: GPUShaderStage.FRAGMENT, sampler: {} }, // occlusionMap sampler
        ],
      });
      PBRMaterial.pbrLayoutCache.set(device, layout);
    }
    return layout;
  }

  override getBindGroup(device: GPUDevice): GPUBindGroup {
    if (!this.uniformBuffer) {
      this.uniformBuffer = new UniformBuffer(
        device,
        this.getUniformFloatCount(),
        "PBRMaterial UBO",
      );
      // 新建 UBO 后必须重新上传数据并重建绑定组
      this.uniformDirty = true;
      this.bindGroupDirty = true;
    }

    if (this.uniformDirty) {
      this.uniformBuffer.set(this.color, 0);
      this.writeExtraUniforms(this.uniformBuffer);
      this.uniformBuffer.set(
        [this.alphaCutoff, 0, 0, 0],
        this.getUniformFloatCount() - 4,
      );
      this.uniformBuffer.upload();
      this.uniformDirty = false;
    }

    if (this.bindGroupDirty || !this.pbrBindGroup) {
      const needsFallback =
        !this.map ||
        !this.metallicRoughnessMap ||
        !this.normalMap ||
        !this.emissiveMap ||
        !this.occlusionMap;
      const fallback = needsFallback
        ? this.acquireFallbackPack(device)
        : null;

      const activeBase = this.map ?? fallback!.white;
      const activeMR = this.metallicRoughnessMap ?? fallback!.white;
      const activeNormal = this.normalMap ?? fallback!.flatNormal;
      const activeEmissive = this.emissiveMap ?? fallback!.white;
      const activeOcclusion = this.occlusionMap ?? fallback!.white;

      this.pbrBindGroup = device.createBindGroup({
        label: "PBRMaterial bindGroup",
        layout: this.getBindGroupLayout(device),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer.buffer } },
          { binding: 1, resource: activeBase.sampler },
          { binding: 2, resource: activeBase.view },
          { binding: 3, resource: activeMR.view },
          { binding: 4, resource: activeNormal.view },
          { binding: 5, resource: activeEmissive.view },
          { binding: 6, resource: activeOcclusion.view },
          { binding: 7, resource: activeMR.sampler },
          { binding: 8, resource: activeNormal.sampler },
          { binding: 9, resource: activeEmissive.sampler },
          { binding: 10, resource: activeOcclusion.sampler },
        ],
      });

      this.bindGroupDirty = false;
    }

    return this.pbrBindGroup;
  }

  override destroy(): void {
    super.destroy();
    this.pbrBindGroup = null;
  }
}
