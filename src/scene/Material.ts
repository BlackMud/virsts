import { UniformBuffer } from "../core/buffer";
import { Texture2D } from "../core/Texture";
import basicShaderCode from "../shaders/basic.wgsl?raw";
import lamberShaderCode from "../shaders/lamber.wgsl?raw";
import phongShaderCode from "../shaders/phong.wgsl?raw";

export interface BaseMaterialOptions {
  color?: [number, number, number, number];
  map?: Texture2D | null;
  cullMode?: GPUCullMode;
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

  // 所有标准材质共用完全一致的 @group(1) 布局：binding 0 (UBO), binding 1 (Sampler), binding 2 (Texture)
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
      this.depthWriteEnabled = !options.transparent;
    }
  }

  setColor(r: number, g: number, b: number, a = 1): this {
    this.color = [r, g, b, a];
    this.isDirty = true;
    return this;
  }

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
   * 子类可选重写：在上传 UBO 前写入子类特有的额外参数（默认已由基类写入 [0..3] 的 baseColor）
   */
  protected writeExtraUniforms(_ubo: UniformBuffer): void {}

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
  shininess?: number; //光泽度
  specularStrength?: number; //镜面反射的高光强度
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

import pbrShaderCode from "../shaders/pbr.wgsl?raw";

export interface PBRMaterialOptions extends BaseMaterialOptions {
  metallic?: number;
  roughness?: number;
  normalScale?: number;
  emissiveColor?: [number, number, number];
  metallicRoughnessMap?: Texture2D | null;
  normalMap?: Texture2D | null;
  emissiveMap?: Texture2D | null;
}

export class PBRMaterial extends Material {
  public metallic: number;
  public roughness: number;
  public normalScale: number;
  public emissiveColor: [number, number, number];

  private metallicRoughnessMap: Texture2D | null;
  private normalMap: Texture2D | null;
  private emissiveMap: Texture2D | null;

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
    this.emissiveColor = options.emissiveColor
      ? ([...options.emissiveColor] as [number, number, number])
      : (new Array(0, 0, 0) as [number, number, number]);

    this.metallicRoughnessMap = options.metallicRoughnessMap ?? null;
    this.normalMap = options.normalMap ?? null;
    this.emissiveMap = options.emissiveMap ?? null;
  }

  getShaderCode(): string {
    return pbrShaderCode;
  }

  protected override getUniformFloatCount(): number {
    return 12; // baseColor(4) + pbrFactors(4) + emissiveFactor(4)
  }

  protected override writeExtraUniforms(ubo: UniformBuffer): void {
    ubo.set([this.metallic, this.roughness, this.normalScale, 1.0], 4);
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
