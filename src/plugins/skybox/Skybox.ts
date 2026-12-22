import { mat4 } from "wgpu-matrix";
import { UniformBuffer } from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";
import { PerspectiveCamera } from "../../scene/Camera";
import skyboxShaderCode from "./skybox.wgsl?raw";

export class Skybox {
  public readonly cubeTexture: GPUTexture;
  public readonly cubeView: GPUTextureView;
  public readonly sampler: GPUSampler;

  private readonly ubo: UniformBuffer;
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly bindGroup: GPUBindGroup;
  private readonly pipelineLayout: GPUPipelineLayout;

  // Skybox 管线只随 PipelineCache / 颜色格式 / 深度格式变化，缓存后无需每帧重新查管线缓存
  private cachedPipeline: GPURenderPipeline | null = null;
  private cachedPipelineCache: PipelineCache | null = null;
  private cachedColorFormat: GPUTextureFormat | null = null;
  private cachedDepthFormat: GPUTextureFormat | null = null;

  private readonly viewNoTrans = mat4.create();
  private readonly vpNoTrans = mat4.create();
  private readonly invVpNoTrans = mat4.create();

  constructor(device: GPUDevice, cubeTexture: GPUTexture) {
    this.cubeTexture = cubeTexture;
    this.cubeView = cubeTexture.createView({
      dimension: "cube",
    });

    this.sampler = device.createSampler({
      label: "Skybox Cube Sampler",
      magFilter: "linear",
      minFilter: "linear",
      mipmapFilter: "linear",
    });

    this.ubo = new UniformBuffer(device, 16, "Skybox InvVP UBO");

    this.bindGroupLayout = device.createBindGroupLayout({
      label: "Skybox BindGroupLayout",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "uniform" },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { viewDimension: "cube" },
        },
      ],
    });

    this.bindGroup = device.createBindGroup({
      label: "Skybox BindGroup",
      layout: this.bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.ubo.buffer } },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: this.cubeView },
      ],
    });

    this.pipelineLayout = device.createPipelineLayout({
      label: "Skybox PipelineLayout",
      bindGroupLayouts: [this.bindGroupLayout],
    });
  }

  /**
   * 工厂方法 1：从 6 张图片 URL 创建 CubeMap 天空盒
   * 顺序固定为：[+X(右), -X(左), +Y(上), -Y(下), +Z(前), -Z(后)]
   */
  static async fromUrls(
    device: GPUDevice,
    urls: [string, string, string, string, string, string],
  ): Promise<Skybox> {
    const bitmaps: ImageBitmap[] = [];
    try {
      // 逐张加载以便任意一张失败时能关闭此前已创建的 bitmap；任何一张 4xx/5xx 都立即报错
      for (const url of urls) {
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error(`天空盒图片加载失败 (${res.status}): ${url}`);
        }
        const blob = await res.blob();
        bitmaps.push(await createImageBitmap(blob));
      }

      const size = bitmaps[0].width;
      const texture = device.createTexture({
        label: "Skybox CubeMap Texture",
        size: [size, size, 6],
        format: "rgba8unorm-srgb",
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });

      try {
        for (let layer = 0; layer < 6; layer++) {
          device.queue.copyExternalImageToTexture(
            { source: bitmaps[layer] },
            { texture, origin: [0, 0, layer] },
            [size, size],
          );
        }
        return new Skybox(device, texture);
      } catch (error) {
        texture.destroy();
        throw error;
      }
    } finally {
      for (const bmp of bitmaps) bmp.close();
    }
  }

  /**
   * 工厂方法 2：零外部图片，生成程序化高清晴空渐变 + 地平线大气天空盒
   */
  static createProceduralSky(device: GPUDevice, size = 256): Skybox {
    const mipLevelCount = Math.floor(Math.log2(size)) + 1;
    const texture = device.createTexture({
      label: "Procedural Skybox CubeMap",
      size: [size, size, 6],
      mipLevelCount,
      format: "rgba8unorm-srgb",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    const faces: Array<{
      right: [number, number, number];
      up: [number, number, number];
      forward: [number, number, number];
    }> = [
      { right: [0, 0, -1], up: [0, -1, 0], forward: [1, 0, 0] }, // +X
      { right: [0, 0, 1], up: [0, -1, 0], forward: [-1, 0, 0] }, // -X
      { right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0] }, // +Y
      { right: [1, 0, 0], up: [0, 0, -1], forward: [0, -1, 0] }, // -Y
      { right: [1, 0, 0], up: [0, -1, 0], forward: [0, 0, 1] }, // +Z
      { right: [-1, 0, 0], up: [0, -1, 0], forward: [0, 0, -1] }, // -Z
    ];

    // 逐级生成 0 .. mipLevelCount-1 的 CubeMap 数据（层级越高越柔和模糊，供粗糙度采样）
    for (let mip = 0; mip < mipLevelCount; mip++) {
      const mipSize = Math.max(1, size >> mip);
      const blurBlend = mip / Math.max(1, mipLevelCount - 1); // 0(清晰) -> 1(完全模糊混合为平均天光)
      const data = new Uint8Array(mipSize * mipSize * 4);

      for (let layer = 0; layer < 6; layer++) {
        const face = faces.at(layer);
        if (!face) continue;

        let ptr = 0;
        for (let y = 0; y < mipSize; y++) {
          const v = ((y + 0.5) / mipSize) * 2 - 1;
          for (let x = 0; x < mipSize; x++) {
            const u = ((x + 0.5) / mipSize) * 2 - 1;

            const dx = face.forward[0] + u * face.right[0] + v * face.up[0];
            const dy = face.forward[1] + u * face.right[1] + v * face.up[1];
            const dz = face.forward[2] + u * face.right[2] + v * face.up[2];
            const len = Math.hypot(dx, dy, dz) || 1;
            const ny = dy / len;

            let r = 0;
            let g = 0;
            let b = 0;

            if (ny >= 0) {
              const t = Math.pow(ny, 0.55);
              r = (1 - t) * 185 + t * 32;
              g = (1 - t) * 215 + t * 95;
              b = (1 - t) * 245 + t * 195;
            } else {
              const t = Math.min(1, Math.abs(ny) * 3.0);
              r = (1 - t) * 165 + t * 42;
              g = (1 - t) * 185 + t * 48;
              b = (1 - t) * 205 + t * 58;
            }

            // 随着 Mipmap 层级升高，向平均环境半球色平滑过渡，模拟粗糙表面漫散射
            r = r * (1 - blurBlend) + 115 * blurBlend;
            g = g * (1 - blurBlend) + 145 * blurBlend;
            b = b * (1 - blurBlend) + 185 * blurBlend;

            data[ptr++] = Math.round(r);
            data[ptr++] = Math.round(g);
            data[ptr++] = Math.round(b);
            data[ptr++] = 255;
          }
        }

        device.queue.writeTexture(
          { texture, mipLevel: mip, origin: [0, 0, layer] },
          data,
          { bytesPerRow: mipSize * 4, rowsPerImage: mipSize },
          [mipSize, mipSize, 1],
        );
      }
    }

    return new Skybox(device, texture);
  }

  renderSkybox(
    pass: GPURenderPassEncoder,
    pipelineCache: PipelineCache,
    camera: PerspectiveCamera,
    colorFormat: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
  ): void {
    mat4.copy(camera.viewMatrix, this.viewNoTrans);
    this.viewNoTrans[12] = 0;
    this.viewNoTrans[13] = 0;
    this.viewNoTrans[14] = 0;

    mat4.multiply(camera.projectionMatrix, this.viewNoTrans, this.vpNoTrans);
    mat4.invert(this.vpNoTrans, this.invVpNoTrans);
    this.ubo.set(this.invVpNoTrans, 0);
    this.ubo.upload();

    let pipeline = this.cachedPipeline;
    if (
      !pipeline ||
      this.cachedPipelineCache !== pipelineCache ||
      this.cachedColorFormat !== colorFormat ||
      this.cachedDepthFormat !== depthFormat
    ) {
      pipeline = pipelineCache.getRenderPipeline({
        label: "SkyboxPipeline",
        layout: this.pipelineLayout,
        shaderCode: skyboxShaderCode,
        colorFormat,
        depthFormat,
        cullMode: "none",
        depthWriteEnabled: false,
        depthCompare: "less-equal",
      });
      this.cachedPipeline = pipeline;
      this.cachedPipelineCache = pipelineCache;
      this.cachedColorFormat = colorFormat;
      this.cachedDepthFormat = depthFormat;
    }

    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
  }

  destroy(): void {
    this.ubo.destroy();
    this.cubeTexture.destroy();
  }
}
