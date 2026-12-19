import { UniformBuffer } from "../core/buffer";
import { Texture2D } from "../core/Texture";
import basicShaderCode from "../shaders/basic.wgsl?raw";
import lamberShaderCode from "../shaders/lamber.wgsl?raw";
import phongShaderCode from "../shaders/phong.wgsl?raw";
import pbrShaderCode from "../shaders/pbr.wgsl?raw";

//  @group(1) ：【材质资源频段】— 仅在切换不同材质实例时重新绑定（支持状态去重）
// │  ▶ 标准材质布局 (Basic / Lambert / Phong):
// │    • @binding(0) UniformBuffer (16B 或 32B): baseColor + specularParams
// │    • @binding(1) GPUSampler: 双线性/Mipmap 纹理采样器 (全局缓存池复用)
// │    • @binding(2) GPUTextureView: baseMap 基础色贴图 (无贴图时用 1×1 纯白兜底)
// │  ▶ 物理渲染材质布局 (PBRMaterial):
// │    • @binding(0) UniformBuffer (48B): baseColor + pbrFactors + emissiveFactor
// │    • @binding(1) GPUSampler: 纹理采样器
// │    • @binding(2) GPUTextureView: baseMap (基础反照率贴图)
// │    • @binding(3) GPUTextureView: metallicRoughnessMap (G:粗糙度, B:金属度)
// │    • @binding(4) GPUTextureView: normalMap (默认 1×1 平坦法线 128,128,255)
// │    • @binding(5) GPUTextureView: emissiveMap (自发光贴图)

export interface BaseMaterialOptions {
  /** 材质的基础色 */
  color?: [number, number, number, number];
  /** 材质的贴图 */
  map?: Texture2D | null;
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
  protected map: Texture2D | null;
  private ownedFallbackTex: Texture2D | null = null;

  protected uniformBuffer: UniformBuffer | null = null;
  private bindGroup: GPUBindGroup | null = null;
  protected isDirty = true;

  // 所有标准材质共用完全一致的 @group(1)
  // 布局：binding 0 (UBO), binding 1 (Sampler), binding 2 (Texture)
  private static sharedLayoutCache = new WeakMap<
    GPUDevice,
    GPUBindGroupLayout
  >();

  constructor(options: BaseMaterialOptions = {}) {
    this.color = options.color ? [...options.color] : [1, 1, 1, 1];
    this.map = options.map ?? null;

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
    this.isDirty = true;
    return this;
  }

  /**
   * 设置纹理贴图
   * @param texture - 传入的贴图
   * @returns 返回材质实例
   */
  setMap(texture: Texture2D | null): this {
    this.map = texture;
    this.isDirty = true;
    return this;
  }

  /**
   * 子类只需实现：返回自己的 WGSL 着色器源码
   */
  abstract getShaderCode(): string;

  /**
   * 子类可选重写：返回该材质 UniformBuffer 需要的 float 数量（默认 4 个 float = 16 字节，仅存 baseColor）
   */
  protected getUniformFloatCount(): number {
    return 4;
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
    }

    if (this.isDirty || !this.bindGroup) {
      this.uniformBuffer.set(this.color, 0);
      this.writeExtraUniforms(this.uniformBuffer);
      this.uniformBuffer.upload();

      let activeTex = this.map;
      if (!activeTex) {
        if (!this.ownedFallbackTex) {
          this.ownedFallbackTex = Texture2D.createSolidColor(device);
        }
        activeTex = this.ownedFallbackTex;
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

      this.isDirty = false;
    }

    return this.bindGroup;
  }

  destroy(): void {
    this.uniformBuffer?.destroy();
    this.ownedFallbackTex?.destroy();
    this.uniformBuffer = null;
    this.ownedFallbackTex = null;
    this.bindGroup = null;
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
    this.isDirty = true;
    return this;
  }
  setSpecularStrength(value: number): this {
    this.specularStrength = value;
    this.isDirty = true;
    return this;
  }
  getShaderCode(): string {
    return PhongMaterial.shaderCode;
  }
  protected override getUniformFloatCount(): number {
    return 8; // 4 floats baseColor + 4 floats specularParams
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
  public metallic: number;
  public roughness: number;
  public normalScale: number;
  public occlusionStrength: number;
  public emissiveColor: [number, number, number];

  private metallicRoughnessMap: Texture2D | null;
  private normalMap: Texture2D | null;
  private emissiveMap: Texture2D | null;
  private occlusionMap: Texture2D | null;

  private fallbackWhiteTex: Texture2D | null = null;
  private fallbackFlatNormalTex: Texture2D | null = null;
  private pbrBindGroup: GPUBindGroup | null = null;

  private static pbrLayoutCache = new WeakMap<GPUDevice, GPUBindGroupLayout>();

  constructor(options: PBRMaterialOptions = {}) {
    super(options);
    this.name = "PBRPipeline";
    this.metallic = options.metallic ?? 1.0;
    this.roughness = options.roughness ?? 1.0;
    this.normalScale = options.normalScale ?? 1.0;
    this.occlusionStrength = options.occlusionStrength ?? 1.0;
    this.emissiveColor = options.emissiveColor
      ? [...options.emissiveColor]
      : [0, 0, 0];

    this.metallicRoughnessMap = options.metallicRoughnessMap ?? null;
    this.normalMap = options.normalMap ?? null;
    this.emissiveMap = options.emissiveMap ?? null;
    this.occlusionMap = options.occlusionMap ?? null;
  }

  getShaderCode(): string {
    return pbrShaderCode;
  }

  protected override getUniformFloatCount(): number {
    return 12; // baseColor(4) + pbrFactors(4) + emissiveFactor(4)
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
    }

    if (this.isDirty || !this.pbrBindGroup) {
      this.uniformBuffer.set(this.color, 0);
      this.writeExtraUniforms(this.uniformBuffer);
      this.uniformBuffer.upload();

      if (!this.fallbackWhiteTex) {
        this.fallbackWhiteTex = Texture2D.createSolidColor(
          device,
          [255, 255, 255, 255],
        );
      }
      if (!this.fallbackFlatNormalTex) {
        // 切线空间平坦法线 (0, 0, 1) -> RGBA (128, 128, 255, 255)
        this.fallbackFlatNormalTex = Texture2D.createSolidColor(
          device,
          [128, 128, 255, 255],
        );
      }

      const activeBase = this.map ?? this.fallbackWhiteTex;
      const activeMR = this.metallicRoughnessMap ?? this.fallbackWhiteTex;
      const activeNormal = this.normalMap ?? this.fallbackFlatNormalTex;
      const activeEmissive = this.emissiveMap ?? this.fallbackWhiteTex;
      const activeOcclusion = this.occlusionMap ?? this.fallbackWhiteTex;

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
        ],
      });

      this.isDirty = false;
    }

    return this.pbrBindGroup;
  }

  override destroy(): void {
    super.destroy();
    this.fallbackWhiteTex?.destroy();
    this.fallbackFlatNormalTex?.destroy();
    this.fallbackWhiteTex = null;
    this.fallbackFlatNormalTex = null;
    this.pbrBindGroup = null;
  }
}
