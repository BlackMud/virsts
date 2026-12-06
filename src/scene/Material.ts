import { UniformBuffer } from "../core/buffer";
import { Texture2D } from "../core/Texture";
import shaderCode from "../shaders/material.wgsl?raw";

// ============================================================================
// 材质基类（定义管线状态与 @group(1) 材质资源契约）
// ============================================================================
export abstract class Material {
  public name = ""; // 材质名称（可选，用于调试或查找）
  public cullMode: GPUCullMode = "back"; // 剔除模式（back、front、none）
  public depthWriteEnabled = true; // 是否启用深度写入（如果启用，transparent 会自动关闭）
  public depthCompare: GPUCompareFunction = "less"; // 深度测试函数（less、less-equal、equal、greater 等）
  public transparent = false; // 是否启用透明混合（如果启用，depthWriteEnabled 会自动关闭）

  // 返回材质对应的 WGSL 着色器源码
  abstract getShaderCode(): string;

  // 获取或懒加载 @group(1) 的 BindGroupLayout（供 PipelineLayout 拼接使用）
  abstract getBindGroupLayout(device: GPUDevice): GPUBindGroupLayout;

  // 获取或更新 @group(1) 的实际 BindGroup（RenderPass 绘制前调用）
  abstract getBindGroup(device: GPUDevice): GPUBindGroup;

  destroy(): void {}
}

// ============================================================================
// 基础无光照材质（支持纯色 + 纹理贴图，开箱即用）
// ============================================================================
export interface BasicMaterialOptions {
  color?: [number, number, number, number];
  map?: Texture2D | null;
  cullMode?: GPUCullMode;
  transparent?: boolean;
}

export class BasicMaterial extends Material {
  // 材质参数：RGBA 颜色
  public color: [number, number, number, number];
  private map: Texture2D | null;
  private ownedFallbackTex: Texture2D | null = null; // 如果用户没有设置贴图，内部按需创建 1x1 白色纹理

  private uniformBuffer: UniformBuffer | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private isDirty = true;

  // 按 Device 缓存共享的 @group(1) 布局，避免重复创建
  private static layoutCache = new WeakMap<GPUDevice, GPUBindGroupLayout>();

  // 严格遵循引擎统一的 @group(0)/(1)/(2) 绑定规范与 @location(0)/(1)/(2) 顶点规范
  // private static readonly shaderCode = /* wgsl */ `
  //   struct FrameUniforms {
  //     viewProj: mat4x4<f32>,
  //   };

  //   struct MaterialUniforms {
  //     baseColor: vec4<f32>,
  //   };

  //   @group(0) @binding(0) var<uniform> frame: FrameUniforms;

  //   @group(1) @binding(0) var<uniform> mat: MaterialUniforms;
  //   @group(1) @binding(1) var baseSampler: sampler;
  //   @group(1) @binding(2) var baseMap: texture_2d<f32>;

  //   @group(2) @binding(0) var<storage, read> models: array<mat4x4<f32>>;

  //   struct VertexInput {
  //     @location(0) position: vec3<f32>,
  //     @location(1) normal: vec3<f32>,
  //     @location(2) uv: vec2<f32>,
  //   };

  //   struct VertexOutput {
  //     @builtin(position) clipPos: vec4<f32>,
  //     @location(0) uv: vec2<f32>,
  //   };

  //   @vertex
  //   fn vs_main(in: VertexInput,@builtin(instance_index) instanceIdx: u32) -> VertexOutput {
  //     var out: VertexOutput;
  //     out.clipPos = frame.viewProj * models[instanceIdx] * vec4<f32>(in.position, 1.0);
  //     out.uv = in.uv;
  //     return out;
  //   }

  //   @fragment
  //   fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  //     let texColor = textureSample(baseMap, baseSampler, in.uv);
  //     return texColor * mat.baseColor;
  //   }
  // `;
  private static readonly shaderCode = shaderCode;
  constructor(options: BasicMaterialOptions = {}) {
    super();
    this.color = options.color
      ? [options.color[0], options.color[1], options.color[2], options.color[3]]
      : (new Array(1, 1, 1, 1) as [number, number, number, number]);
    this.map = options.map ?? null;
    if (options.cullMode !== undefined) this.cullMode = options.cullMode;
    if (options.transparent !== undefined) {
      this.transparent = options.transparent;
      this.depthWriteEnabled = !options.transparent;
    }
  }

  /**
   * 动态修改材质颜色
   */
  setColor(r: number, g: number, b: number, a = 1): this {
    this.color = new Array(r, g, b, a) as [number, number, number, number];
    this.isDirty = true;
    return this;
  }

  /**
   * 动态替换纹理贴图（如异步贴图加载完成后调用）
   */
  setMap(texture: Texture2D | null): this {
    this.map = texture;
    this.isDirty = true;
    return this;
  }

  /**
   * 获取片元着色器代码（WGSL），供 PipelineCache 创建管线时使用
   *
   * @returns WGSL 代码字符串
   */
  getShaderCode(): string {
    return BasicMaterial.shaderCode;
  }

  /**
   * 获取或懒加载 @group(1) 的 BindGroupLayout（供 PipelineLayout 拼接使用）
   *
   * @param device - GPUDevice 对象
   * @returns 返回 GPUBindGroupLayout 对象
   */
  getBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
    let layout = BasicMaterial.layoutCache.get(device);
    if (!layout) {
      layout = device.createBindGroupLayout({
        label: "BasicMaterial @group(1) layout",
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.FRAGMENT,
            buffer: { type: "uniform" },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.FRAGMENT,
            sampler: {},
          },
          {
            binding: 2,
            visibility: GPUShaderStage.FRAGMENT,
            texture: {},
          },
        ],
      });
      BasicMaterial.layoutCache.set(device, layout);
    }
    return layout;
  }

  /**
   * 获取或更新 @group(1) 的实际 BindGroup（RenderPass 绘制前调用）
   *
   * @param device - GPUDevice 对象
   * @returns 返回 GPUBindGroup 对象
   */
  getBindGroup(device: GPUDevice): GPUBindGroup {
    if (!this.uniformBuffer) {
      this.uniformBuffer = new UniformBuffer(device, 4, "BasicMaterial UBO");
    }

    if (this.isDirty || !this.bindGroup) {
      // 更新颜色数据到 GPU
      this.uniformBuffer.set(this.color, 0);
      this.uniformBuffer.upload();

      // 如果没有设置贴图，按需创建 1x1 白色默认贴图
      let activeTex = this.map;
      if (!activeTex) {
        if (!this.ownedFallbackTex) {
          this.ownedFallbackTex = Texture2D.createSolidColor(device);
        }
        activeTex = this.ownedFallbackTex;
      }

      this.bindGroup = device.createBindGroup({
        label: "BasicMaterial bindGroup",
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

  override destroy(): void {
    this.uniformBuffer?.destroy();
    this.ownedFallbackTex?.destroy();
    this.uniformBuffer = null;
    this.ownedFallbackTex = null;
    this.bindGroup = null;
  }
}

// ============================================================================
// 点光源朗伯漫反射光照材质（根据点光源位置实时计算受光面明暗与距离衰减）
// ============================================================================
export class LambertMaterial extends Material {
  public color: [number, number, number, number];
  private map: Texture2D | null;
  private ownedFallbackTex: Texture2D | null = null;

  private uniformBuffer: UniformBuffer | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private isDirty = true;

  private static layoutCache = new WeakMap<GPUDevice, GPUBindGroupLayout>();

  private static readonly shaderCode = /* wgsl */ `
    struct FrameUniforms {
      viewProj: mat4x4<f32>,
      lightPosAndIntensity: vec4<f32>, // xyz = 点光源世界坐标, w = 亮度强度
      lightColorAndAmbient: vec4<f32>, // rgb = 点光源颜色, w = 环境光强度
    };

    struct MaterialUniforms {
      baseColor: vec4<f32>,
    };

    @group(0) @binding(0) var<uniform> frame: FrameUniforms;

    @group(1) @binding(0) var<uniform> mat: MaterialUniforms;
    @group(1) @binding(1) var baseSampler: sampler;
    @group(1) @binding(2) var baseMap: texture_2d<f32>;

    @group(2) @binding(0) var<storage, read> models: array<mat4x4<f32>>;

    struct VertexInput {
      @location(0) position: vec3<f32>,
      @location(1) normal: vec3<f32>,
      @location(2) uv: vec2<f32>,
    };

    struct VertexOutput {
      @builtin(position) clipPos: vec4<f32>,
      @location(0) worldPos: vec3<f32>,
      @location(1) worldNormal: vec3<f32>,
      @location(2) uv: vec2<f32>,
    };

    @vertex
    fn vs_main(
      in: VertexInput,
      @builtin(instance_index) instanceIdx: u32
    ) -> VertexOutput {
      var out: VertexOutput;
      let modelMatrix = models[instanceIdx];
      let worldPosition = modelMatrix * vec4<f32>(in.position, 1.0);
      out.clipPos = frame.viewProj * worldPosition;
      out.worldPos = worldPosition.xyz;
      out.worldNormal = (modelMatrix * vec4<f32>(in.normal, 0.0)).xyz;
      out.uv = in.uv;
      return out;
    }

    @fragment
    fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
      let texColor = textureSample(baseMap, baseSampler, in.uv);
      let albedo = texColor * mat.baseColor;

      // 计算从当前像素指向点光源的向量与距离
      let lightVec = frame.lightPosAndIntensity.xyz - in.worldPos;
      let dist = length(lightVec);
      let L = lightVec / max(dist, 0.0001);
      let N = normalize(in.worldNormal);

      // 朗伯漫反射余弦因子
      let diff = max(dot(N, L), 0.0);

      // 点光源距离衰减
      let intensity = frame.lightPosAndIntensity.w;
      let attenuation = intensity / (1.0 + 0.08 * dist + 0.02 * dist * dist);

      // 环境光 + 点光源照度合成
      let ambient = frame.lightColorAndAmbient.w;
      let lightColor = frame.lightColorAndAmbient.rgb;
      let finalRgb = albedo.rgb * (ambient + lightColor * diff * attenuation);

      return vec4<f32>(finalRgb, albedo.a);
    }
  `;

  constructor(options: BasicMaterialOptions = {}) {
    super();
    this.name = "LambertPipeline";
    this.color = options.color
      ? ([...options.color] as [number, number, number, number])
      : (new Array(1, 1, 1, 1) as [number, number, number, number]);
    this.map = options.map ?? null;
    if (options.cullMode !== undefined) this.cullMode = options.cullMode;
    if (options.transparent !== undefined) {
      this.transparent = options.transparent;
      this.depthWriteEnabled = !options.transparent;
    }
  }

  setColor(r: number, g: number, b: number, a = 1): this {
    this.color = new Array(r, g, b, a) as [number, number, number, number];
    this.isDirty = true;
    return this;
  }

  setMap(texture: Texture2D | null): this {
    this.map = texture;
    this.isDirty = true;
    return this;
  }

  getShaderCode(): string {
    return LambertMaterial.shaderCode;
  }

  getBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
    let layout = LambertMaterial.layoutCache.get(device);
    if (!layout) {
      layout = device.createBindGroupLayout({
        label: "LambertMaterial @group(1) layout",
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
      LambertMaterial.layoutCache.set(device, layout);
    }
    return layout;
  }

  getBindGroup(device: GPUDevice): GPUBindGroup {
    if (!this.uniformBuffer) {
      this.uniformBuffer = new UniformBuffer(device, 4, "LambertMaterial UBO");
    }
    if (this.isDirty || !this.bindGroup) {
      this.uniformBuffer.set(this.color, 0);
      this.uniformBuffer.upload();
      let activeTex = this.map;
      if (!activeTex) {
        if (!this.ownedFallbackTex) {
          this.ownedFallbackTex = Texture2D.createSolidColor(device);
        }
        activeTex = this.ownedFallbackTex;
      }
      this.bindGroup = device.createBindGroup({
        label: "LambertMaterial bindGroup",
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
  override destroy(): void {
    this.uniformBuffer?.destroy();
    this.ownedFallbackTex?.destroy();
    this.uniformBuffer = null;
    this.ownedFallbackTex = null;
    this.bindGroup = null;
  }
}

// ============================================================================
// Blinn-Phong 镜面高光材质（漫反射 + 半程向量镜面高光亮斑）
// ============================================================================
export interface PhongMaterialOptions extends BasicMaterialOptions {
  shininess?: number; // 高光锐利度指数（越大光斑越小越亮，如 16, 32, 64, 128）
  specularStrength?: number; // 高光整体反射强度（0.0 ~ 2.0，默认 0.8）
}

export class PhongMaterial extends Material {
  public color: [number, number, number, number];
  public shininess: number;
  public specularStrength: number;

  private map: Texture2D | null;
  private ownedFallbackTex: Texture2D | null = null;

  private uniformBuffer: UniformBuffer | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private isDirty = true;

  private static layoutCache = new WeakMap<GPUDevice, GPUBindGroupLayout>();

  private static readonly shaderCode = /* wgsl */ `
    struct FrameUniforms {
      viewProj: mat4x4<f32>,
      lightPosAndIntensity: vec4<f32>, // xyz = 点光源坐标, w = 亮度强度
      lightColorAndAmbient: vec4<f32>, // rgb = 光源颜色, w = 环境光强度
      cameraPos: vec4<f32>,            // xyz = 相机世界坐标
    };

    struct MaterialUniforms {
      baseColor: vec4<f32>,
      specularParams: vec4<f32>, // x = shininess, y = specularStrength
    };

    @group(0) @binding(0) var<uniform> frame: FrameUniforms;

    @group(1) @binding(0) var<uniform> mat: MaterialUniforms;
    @group(1) @binding(1) var baseSampler: sampler;
    @group(1) @binding(2) var baseMap: texture_2d<f32>;

    @group(2) @binding(0) var<storage, read> models: array<mat4x4<f32>>;

    struct VertexInput {
      @location(0) position: vec3<f32>,
      @location(1) normal: vec3<f32>,
      @location(2) uv: vec2<f32>,
    };

    struct VertexOutput {
      @builtin(position) clipPos: vec4<f32>,
      @location(0) worldPos: vec3<f32>,
      @location(1) worldNormal: vec3<f32>,
      @location(2) uv: vec2<f32>,
    };

    @vertex
    fn vs_main(
      in: VertexInput,
      @builtin(instance_index) instanceIdx: u32
    ) -> VertexOutput {
      var out: VertexOutput;
      let modelMatrix = models[instanceIdx];
      let worldPosition = modelMatrix * vec4<f32>(in.position, 1.0);
      out.clipPos = frame.viewProj * worldPosition;
      out.worldPos = worldPosition.xyz;
      out.worldNormal = (modelMatrix * vec4<f32>(in.normal, 0.0)).xyz;
      out.uv = in.uv;
      return out;
    }

    @fragment
    fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
      let texColor = textureSample(baseMap, baseSampler, in.uv);
      let albedo = texColor * mat.baseColor;

      // 1. 准备法线 N、光线方向 L、视线方向 V
      let N = normalize(in.worldNormal);
      let lightVec = frame.lightPosAndIntensity.xyz - in.worldPos;
      let dist = length(lightVec);
      let L = lightVec / max(dist, 0.0001);
      let V = normalize(frame.cameraPos.xyz - in.worldPos);

      // 2. 距离衰减
      let intensity = frame.lightPosAndIntensity.w;
      let attenuation = intensity / (1.0 + 0.08 * dist + 0.02 * dist * dist);

      // 3. 朗伯漫反射项 (Diffuse)
      let diff = max(dot(N, L), 0.0);

      // 4. Blinn-Phong 半程向量镜面高光项 (Specular)
      let H = normalize(L + V);
      let shininess = max(mat.specularParams.x, 1.0);
      let specStrength = mat.specularParams.y;
      // 只有当表面朝向光源 (diff > 0) 时才产生高光，防止背光面漏光
      var spec = 0.0;
      if (diff > 0.0) {
        spec = pow(max(dot(N, H), 0.0), shininess) * specStrength;
      }

      // 5. 最终颜色合成：环境光 + 漫反射 + 白色高光亮斑
      let ambient = frame.lightColorAndAmbient.w;
      let lightColor = frame.lightColorAndAmbient.rgb;

      let ambientPart = albedo.rgb * ambient;
      let diffusePart = albedo.rgb * lightColor * diff * attenuation;
      let specularPart = lightColor * spec * attenuation;

      return vec4<f32>(ambientPart + diffusePart + specularPart, albedo.a);
    }
  `;

  constructor(options: PhongMaterialOptions = {}) {
    super();
    this.name = "PhongPipeline";
    this.color = options.color
      ? ([...options.color] as [number, number, number, number])
      : (new Array(1, 1, 1, 1) as [number, number, number, number]);
    this.shininess = options.shininess ?? 32;
    this.specularStrength = options.specularStrength ?? 0.8;
    this.map = options.map ?? null;
    if (options.cullMode !== undefined) this.cullMode = options.cullMode;
    if (options.transparent !== undefined) {
      this.transparent = options.transparent;
      this.depthWriteEnabled = !options.transparent;
    }
  }

  setColor(r: number, g: number, b: number, a = 1): this {
    this.color = new Array(r, g, b, a) as [number, number, number, number];
    this.isDirty = true;
    return this;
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

  setMap(texture: Texture2D | null): this {
    this.map = texture;
    this.isDirty = true;
    return this;
  }

  getShaderCode(): string {
    return PhongMaterial.shaderCode;
  }

  getBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
    let layout = PhongMaterial.layoutCache.get(device);
    if (!layout) {
      layout = device.createBindGroupLayout({
        label: "PhongMaterial @group(1) layout",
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
      PhongMaterial.layoutCache.set(device, layout);
    }
    return layout;
  }

  getBindGroup(device: GPUDevice): GPUBindGroup {
    // 8 个 float（32 字节）：baseColor (4 floats) + specularParams (4 floats)
    if (!this.uniformBuffer) {
      this.uniformBuffer = new UniformBuffer(device, 8, "PhongMaterial UBO");
    }

    if (this.isDirty || !this.bindGroup) {
      this.uniformBuffer.set(this.color, 0);
      this.uniformBuffer.set([this.shininess, this.specularStrength, 0, 0], 4);
      this.uniformBuffer.upload();

      let activeTex = this.map;
      if (!activeTex) {
        if (!this.ownedFallbackTex) {
          this.ownedFallbackTex = Texture2D.createSolidColor(device);
        }
        activeTex = this.ownedFallbackTex;
      }

      this.bindGroup = device.createBindGroup({
        label: "PhongMaterial bindGroup",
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

  override destroy(): void {
    this.uniformBuffer?.destroy();
    this.ownedFallbackTex?.destroy();
    this.uniformBuffer = null;
    this.ownedFallbackTex = null;
    this.bindGroup = null;
  }
}
