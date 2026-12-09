import { UniformBuffer } from "../core/buffer";
import { Texture2D } from "../core/Texture";
import shaderCode from "../shaders/material.wgsl?raw";
//import phongShaderCode from "../shaders/phongMatSd.wgsl?raw";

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
    this.color = [r, g, b, a];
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

  // private static readonly shaderCode = phongShaderCode;
  private static readonly shaderCode = /* wgsl */ `
    // 相机矩阵，摄像机的位置和光源数，光的方向向量和强度
    struct FrameUniforms {
      viewProj: mat4x4<f32>,
      cameraPosAndLightCount: vec4<f32>,
      dirLightDirAndIntensity: vec4<f32>,
      dirLightColorAndAmbient: vec4<f32>,
    };

    struct ObjectMatrices {
      model: mat4x4<f32>,
      normalMatrix: mat4x4<f32>,
    };

    struct PointLight {
      posAndIntensity: vec4<f32>,
      colorAndPad: vec4<f32>,
    };

    struct MaterialUniforms {
      baseColor: vec4<f32>,
    };

    @group(0) @binding(0) var<uniform> frame: FrameUniforms;
    @group(0) @binding(1) var<storage, read> pointLights: array<PointLight>;

    @group(1) @binding(0) var<uniform> mat: MaterialUniforms;
    @group(1) @binding(1) var baseSampler: sampler;
    @group(1) @binding(2) var baseMap: texture_2d<f32>;

    @group(2) @binding(0) var<storage, read> models: array<ObjectMatrices>;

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
      let obj = models[instanceIdx];
      let worldPosition = obj.model * vec4<f32>(in.position, 1.0);
      out.clipPos = frame.viewProj * worldPosition;
      out.worldPos = worldPosition.xyz;

      // 提取 normalMatrix 左上角 3x3 变换法线，彻底消除非均匀缩放导致的法线倾斜！
      let nMat3 = mat3x3<f32>(
        obj.normalMatrix[0].xyz,
        obj.normalMatrix[1].xyz,
        obj.normalMatrix[2].xyz
      );
      out.worldNormal = nMat3 * in.normal;
      out.uv = in.uv;
      return out;
    }

    @fragment
    fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {

      // 1:获取贴图颜色
      let texColor = textureSample(baseMap, baseSampler, in.uv);

      // 2：计算基础底色
      let albedo = texColor * mat.baseColor;
      let N = normalize(in.worldNormal);  //获取法向量

      // 3. 获取环境光亮度并与基础底色albedo相乘得到环境光
      let ambient = frame.dirLightColorAndAmbient.w;
      var totalLight = albedo.rgb * ambient;

      // 4. 平行光漫反射
      let dirL = normalize(frame.dirLightDirAndIntensity.xyz); //对光线向量归一化
      let dirDiff = max(dot(N, dirL), 0.0); // 受光比例
      totalLight += albedo.rgb * frame.dirLightColorAndAmbient.rgb * frame.dirLightDirAndIntensity.w * dirDiff;

      // 5. 循环累加所有点光源漫反射
      let lightCount = u32(frame.cameraPosAndLightCount.w);
      for (var i = 0u; i < lightCount; i = i + 1u) {
        let light = pointLights[i];
        let lightVec = light.posAndIntensity.xyz - in.worldPos;
        let dist = length(lightVec);
        let L = lightVec / max(dist, 0.0001);
        let diff = max(dot(N, L), 0.0);
        let attenuation = light.posAndIntensity.w / (1.0 + 0.08 * dist + 0.02 * dist * dist);
        totalLight += albedo.rgb * light.colorAndPad.rgb * diff * attenuation;
      }

      return vec4<f32>(totalLight, albedo.a);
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
    this.color = [r, g, b, a];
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
      lightViewProj: mat4x4<f32>,
      cameraPosAndLightCount: vec4<f32>,
      dirLightDirAndIntensity: vec4<f32>,
      dirLightColorAndAmbient: vec4<f32>,
    };

    struct PointLight {
      posAndIntensity: vec4<f32>,
      colorAndPad: vec4<f32>,
    };

    struct MaterialUniforms {
      baseColor: vec4<f32>,
      specularParams: vec4<f32>,
    };

    struct ObjectMatrices {
      model: mat4x4<f32>,
      normalMatrix: mat4x4<f32>,
    };

    @group(0) @binding(0) var<uniform> frame: FrameUniforms;
    @group(0) @binding(1) var<storage, read> pointLights: array<PointLight>;
    @group(0) @binding(2) var shadowMap: texture_depth_2d;
    @group(0) @binding(3) var shadowSampler: sampler_comparison;

    @group(1) @binding(0) var<uniform> mat: MaterialUniforms;
    @group(1) @binding(1) var baseSampler: sampler;
    @group(1) @binding(2) var baseMap: texture_2d<f32>;

    @group(2) @binding(0) var<storage, read> objects: array<ObjectMatrices>;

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
      let obj = objects[instanceIdx];
      let worldPosition = obj.model * vec4<f32>(in.position, 1.0);
      out.clipPos = frame.viewProj * worldPosition;
      out.worldPos = worldPosition.xyz;

      let nMat3 = mat3x3<f32>(
        obj.normalMatrix[0].xyz,
        obj.normalMatrix[1].xyz,
        obj.normalMatrix[2].xyz
      );
      out.worldNormal = nMat3 * in.normal;
      out.uv = in.uv;
      return out;
    }

     fn calcShadow(worldPos: vec3<f32>, N: vec3<f32>, L: vec3<f32>) -> f32 {
      let lightClip = frame.lightViewProj * vec4<f32>(worldPos, 1.0);
      let ndc = lightClip.xyz / lightClip.w;
      let shadowUV = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);

      let bias = max(0.004 * (1.0 - dot(N, L)), 0.0008);
      let currentDepth = ndc.z - bias;
      let texelSize = 1.0 / 2048.0;

      // 1. 先在无分支的统一控制流中完成 3x3 采样
      var visibility = 0.0;
      for (var y = -1; y <= 1; y = y + 1) {
        for (var x = -1; x <= 1; x = x + 1) {
          let offset = vec2<f32>(f32(x), f32(y)) * texelSize;
          visibility += textureSampleCompare(shadowMap, shadowSampler, shadowUV + offset, currentDepth);
        }
      }
      let shadow = visibility / 9.0;

      // 2. 采样完成后，再判断是否超出阴影贴图边界
      let outOfBounds = shadowUV.x < 0.0 || shadowUV.x > 1.0 || shadowUV.y < 0.0 || shadowUV.y > 1.0 || ndc.z > 1.0;
      return select(shadow, 1.0, outOfBounds);
    }

    fn calcBlinnPhong(
      N: vec3<f32>,
      V: vec3<f32>,
      L: vec3<f32>,
      radiance: vec3<f32>,
      albedo: vec3<f32>,
      shininess: f32,
      specStrength: f32
    ) -> vec3<f32> {
      let diff = max(dot(N, L), 0.0);
      if (diff <= 0.0) {
        return vec3<f32>(0.0);
      }
      let H = normalize(L + V);
      let spec = pow(max(dot(N, H), 0.0), shininess) * specStrength;
      return (albedo * diff + vec3<f32>(spec)) * radiance;
    }

    @fragment
    fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
      let texColor = textureSample(baseMap, baseSampler, in.uv);
      let albedo = texColor * mat.baseColor;

      let N = normalize(in.worldNormal);
      let V = normalize(frame.cameraPosAndLightCount.xyz - in.worldPos);
      let shininess = max(mat.specularParams.x, 1.0);
      let specStrength = mat.specularParams.y;

      let ambient = frame.dirLightColorAndAmbient.w;
      var totalLight = albedo.rgb * ambient;

      let dirL = normalize(frame.dirLightDirAndIntensity.xyz);
      let shadowFactor = calcShadow(in.worldPos, N, dirL);
      let dirRadiance = frame.dirLightColorAndAmbient.rgb * frame.dirLightDirAndIntensity.w;
      totalLight += calcBlinnPhong(N, V, dirL, dirRadiance, albedo.rgb, shininess, specStrength) * shadowFactor;

      let lightCount = u32(frame.cameraPosAndLightCount.w);
      for (var i = 0u; i < lightCount; i = i + 1u) {
        let light = pointLights[i];
        let lightVec = light.posAndIntensity.xyz - in.worldPos;
        let dist = length(lightVec);
        let L = lightVec / max(dist, 0.0001);
        let attenuation = light.posAndIntensity.w / (1.0 + 0.08 * dist + 0.02 * dist * dist);
        let radiance = light.colorAndPad.rgb * attenuation;
        totalLight += calcBlinnPhong(N, V, L, radiance, albedo.rgb, shininess, specStrength);
      }

      return vec4<f32>(totalLight, albedo.a);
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
