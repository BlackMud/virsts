/**
 * 纹理选项接口
 * @param label - 可选：纹理标签
 * @param format - 可选：纹理格式，默认 "rgba8unorm"（线性数据）。颜色贴图（baseColor / emissive）请传 "rgba8unorm-srgb"，由 GPU 采样时自动解码为线性
 * @param generateMipmaps - 可选：是否生成 Mipmap，默认 true
 * @param flipY - 可选：是否翻转 Y 轴，默认 false
 * @param sampler - 可选：自定义采样器描述符  
 */
export interface TextureOptions {
  label?: string;
  format?: GPUTextureFormat;
  generateMipmaps?: boolean;
  flipY?: boolean;
  sampler?: GPUSamplerDescriptor;
}

/**
 * 2D 纹理类，封装了 GPUTexture、GPUTextureView 和 GPUSampler
 * 提供从 URL、ImageBitmap 或 OffscreenCanvas 创建纹理的静态方法
 * 支持自动生成 Mipmap 和缓存采样器，适用于 WebGPU 渲染管线
 */
export class Texture2D {
  public readonly texture: GPUTexture;
  public readonly view: GPUTextureView;
  public readonly sampler: GPUSampler;
  public readonly width: number;
  public readonly height: number;
  public readonly mipLevelCount: number;
  private destroyed = false;

  private constructor(
    texture: GPUTexture,
    view: GPUTextureView,
    sampler: GPUSampler,
    width: number,
    height: number,
    mipLevelCount: number,
  ) {
    this.texture = texture;
    this.view = view;
    this.sampler = sampler;
    this.width = width;
    this.height = height;
    this.mipLevelCount = mipLevelCount;
  }

  /**
   * 1. 从 URL 异步加载图片创建纹理（主线程与 Web Worker 均原生支持）
   */
  static async fromURL(
    device: GPUDevice,
    url: string,
    options: TextureOptions = {},
  ): Promise<Texture2D> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`纹理加载失败 (${response.status}): ${url}`);
    }
    const blob = await response.blob();

    // 使用 createImageBitmap 在后台线程解码图片，并按需翻转 Y 轴
    const bitmap = await createImageBitmap(blob, {
      imageOrientation: options.flipY ? "flipY" : "from-image",
      premultiplyAlpha: "none",
      colorSpaceConversion: "default",
    });

    const tex = Texture2D.fromImageBitmap(device, bitmap, {
      ...options,
      label: options.label ?? url,
    });

    // 拷贝进 GPU 后立刻释放 CPU 端的位图内存
    bitmap.close();
    return tex;
  }

  /**
   * 2. 从 ImageBitmap 或 OffscreenCanvas 创建纹理
   */
  static fromImageBitmap(
    device: GPUDevice,
    source: ImageBitmap | OffscreenCanvas,
    options: TextureOptions = {},
  ): Texture2D {
    const width = source.width;
    const height = source.height;
    // 颜色贴图应使用 "rgba8unorm-srgb"（采样自动 sRGB→线性）；法线 / MR / occlusion 等数据贴图保持 rgba8unorm
    const format = options.format ?? "rgba8unorm";
    const generateMipmaps = options.generateMipmaps ?? true;
    const mipLevelCount = generateMipmaps
      ? Math.floor(Math.log2(Math.max(width, height))) + 1
      : 1;

    const texture = device.createTexture({
      label: options.label ?? "texture 2d",
      size: [width, height],
      mipLevelCount,
      format,
      // 注意：如果启用 copyExternalImageToTexture，WebGPU 强制要求加上 RENDER_ATTACHMENT 标志
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });

    // 将图像像素拷贝至第 0 级 Mipmap
    device.queue.copyExternalImageToTexture(
      { source },
      { texture, mipLevel: 0 },
      [width, height],
    );

    // 如果需要多级渐远纹理，自动生成其余层级
    if (mipLevelCount > 1) {
      MipmapGenerator.generate(device, texture, mipLevelCount);
    }

    // 创建纹理视图和采样器
    const view = texture.createView();
    const sampler = SamplerCache.get(device, {
      magFilter: "linear",
      minFilter: "linear",
      mipmapFilter: mipLevelCount > 1 ? "linear" : "nearest",
      addressModeU: "repeat",
      addressModeV: "repeat",
      ...options.sampler,
    });

    return new Texture2D(texture, view, sampler, width, height, mipLevelCount);
  }

  /**
   * 创建 1x1 纯色占位纹理
   * @param device - GPUDevice 对象
   * @param rgba - RGBA 颜色值，范围 [0, 255]
   * @param label - 可选：纹理标签  
   * @returns 返回 Texture2D 对象
   */
  static createSolidColor(
    device: GPUDevice,
    rgba: [number, number, number, number] = new Array(255, 255, 255, 255) as [
      number,
      number,
      number,
      number,
    ],
    label = "solid color texture",
  ): Texture2D {
    const texture = device.createTexture({
      label,
      size: { width: 1, height: 1 },
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    device.queue.writeTexture(
      { texture },
      new Uint8Array(rgba),
      { bytesPerRow: 4 },
      { width: 1, height: 1 },
    );

    const view = texture.createView();
    const sampler = SamplerCache.get(device, {
      magFilter: "nearest",
      minFilter: "nearest",
    });

    return new Texture2D(texture, view, sampler, 1, 1, 1);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.texture.destroy();
  }
}

// ============================================================================
// 辅助类 1：采样器缓存池（避免为每张贴图重复创建相同的 GPUSampler）
// ============================================================================
class SamplerCache {
  private static cache = new WeakMap<GPUDevice, Map<string, GPUSampler>>();

  static get(device: GPUDevice, desc: GPUSamplerDescriptor): GPUSampler {
    let deviceMap = this.cache.get(device);
    if (!deviceMap) {
      deviceMap = new Map();
      this.cache.set(device, deviceMap);
    }

    const key = JSON.stringify(desc);
    let sampler = deviceMap.get(key);
    if (!sampler) {
      sampler = device.createSampler(desc);
      deviceMap.set(key, sampler);
    }
    return sampler;
  }
}

// ============================================================================
// 辅助类 2：GPU 硬件加速的 Mipmap 生成器（按 Device 缓存管线）
// ============================================================================
class MipmapGenerator {
  private static pipelines = new WeakMap<
    GPUDevice,
    Map<GPUTextureFormat, GPURenderPipeline>
  >();
  private static samplers = new WeakMap<GPUDevice, GPUSampler>();

  private static readonly shaderCode = /* wgsl */ `
    struct VSOut {
      @builtin(position) pos: vec4<f32>,
      @location(0) uv: vec2<f32>,
    };

    @vertex
    fn vs_main(@builtin(vertex_index) idx: u32) -> VSOut {
      // 用 1 个覆盖全屏的超大三角形（3个顶点）代替矩形，避免对角线接缝且性能更高
      var pos = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>( 3.0, -1.0),
        vec2<f32>(-1.0,  3.0)
      );
      var out: VSOut;
      out.pos = vec4<f32>(pos[idx], 0.0, 1.0);
      // 将 NDC 坐标 [-1, 1] 映射到纹理 UV [0, 1]（注意 Y 轴翻转）
      out.uv = vec2<f32>((pos[idx].x + 1.0) * 0.5, (1.0 - pos[idx].y) * 0.5);
      return out;
    }

    @group(0) @binding(0) var srcSampler: sampler;
    @group(0) @binding(1) var srcTex: texture_2d<f32>;

    @fragment
    fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
      return textureSample(srcTex, srcSampler, in.uv);
    }
  `;

  static generate(
    device: GPUDevice,
    texture: GPUTexture,
    // width: number,
    // height: number,
    mipLevelCount: number,
  ): void {
    let formatMap = this.pipelines.get(device);
    if (!formatMap) {
      formatMap = new Map();
      this.pipelines.set(device, formatMap);
    }

    let pipeline = formatMap.get(texture.format);
    if (!pipeline) {
      const module = device.createShaderModule({
        label: "mipmap generator shader",
        code: this.shaderCode,
      });
      pipeline = device.createRenderPipeline({
        label: `mipmap pipeline (${texture.format})`,
        layout: "auto",
        vertex: { module, entryPoint: "vs_main" },
        fragment: {
          module,
          entryPoint: "fs_main",
          targets: [{ format: texture.format }],
        },
      });
      formatMap.set(texture.format, pipeline);
    }

    let sampler = this.samplers.get(device);
    if (!sampler) {
      sampler = device.createSampler({ minFilter: "linear" });
      this.samplers.set(device, sampler);
    }

    const encoder = device.createCommandEncoder({ label: "generate mipmaps" });

    // 从第 0 级开始，逐级将第 i 级渲染缩小到第 i+1 级
    for (let level = 1; level < mipLevelCount; ++level) {
      const srcView = texture.createView({
        baseMipLevel: level - 1,
        mipLevelCount: 1,
      });
      const dstView = texture.createView({
        baseMipLevel: level,
        mipLevelCount: 1,
      });

      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: srcView },
        ],
      });

      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: dstView,
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
    }

    device.queue.submit([encoder.finish()]);
  }
}
