import { UniformBuffer } from "../core/buffer";
import { PipelineCache } from "../core/PipelineCache";
import tonemapShaderCode from "../shaders/tonemap.wgsl?raw";

/**
 * HDR → canvas 的最终输出 Pass：全屏三角形采样 rgba16float 颜色，
 * 做 ACES Filmic + sRGB OETF 写入 canvas view。只创建颜色附件，不使用深度。
 */
export class TonemapPass {
  private readonly device: GPUDevice;
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly pipelineLayout: GPUPipelineLayout;
  private readonly sampler: GPUSampler;
  private readonly pipeline: GPURenderPipeline;
  private readonly fallbackBloomTexture: GPUTexture;
  private readonly fallbackBloomView: GPUTextureView;
  private readonly bloomSettings: UniformBuffer;
  private bindGroup: GPUBindGroup | null = null;
  private boundSourceView: GPUTextureView | null = null;
  private boundBloomView: GPUTextureView | null = null;
  private destroyed = false;

  constructor(
    device: GPUDevice,
    pipelineCache: PipelineCache,
    outputFormat: GPUTextureFormat,
  ) {
    this.device = device;

    this.bindGroupLayout = device.createBindGroupLayout({
      label: "Tonemap @group(0) layout",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "float" },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: "filtering" },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "float" },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform" },
        },
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({
      label: "Tonemap PipelineLayout",
      bindGroupLayouts: [this.bindGroupLayout],
    });
    this.sampler = device.createSampler({
      label: "Tonemap Sampler",
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });
    this.fallbackBloomTexture = device.createTexture({
      label: "Tonemap Fallback Bloom Texture",
      size: [1, 1],
      format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.fallbackBloomTexture },
      new Uint8Array(8),
      { bytesPerRow: 8, rowsPerImage: 1 },
      [1, 1],
    );
    this.fallbackBloomView = this.fallbackBloomTexture.createView();
    this.bloomSettings = new UniformBuffer(
      device,
      4,
      "Tonemap Bloom Strength Settings",
    );
    this.pipeline = pipelineCache.getRenderPipeline({
      label: "TonemapPipeline",
      layout: this.pipelineLayout,
      shaderCode: tonemapShaderCode,
      vertexEntry: "vs_main",
      fragmentEntry: "fs_main",
      colorFormat: outputFormat,
      cullMode: "none",
    });
  }

  /**
   * 在当前命令编码器末尾录制全屏 Tonemap Pass。
   * @param sourceView HDR 颜色纹理的 view（主 Pass 的 color attachment 同源）
   * @param targetView 当前 canvas color view
   * @param bloomStrength Bloom 叠加强度
   * @param exposure ACES 之前的线性曝光倍率（默认 1.0）
   */
  render(
    encoder: GPUCommandEncoder,
    sourceView: GPUTextureView,
    targetView: GPUTextureView,
    bloomView?: GPUTextureView,
    bloomStrength = 0,
    exposure = 1,
  ): void {
    if (this.destroyed) {
      throw new Error("TonemapPass 已销毁，无法 render");
    }
    const resolvedBloomView = bloomView ?? this.fallbackBloomView;
    if (
      !this.bindGroup ||
      this.boundSourceView !== sourceView ||
      this.boundBloomView !== resolvedBloomView
    ) {
      this.bindGroup = this.device.createBindGroup({
        label: "Tonemap @group(0) bindGroup",
        layout: this.bindGroupLayout,
        entries: [
          { binding: 0, resource: sourceView },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: resolvedBloomView },
          { binding: 3, resource: { buffer: this.bloomSettings.buffer } },
        ],
      });
      this.boundSourceView = sourceView;
      this.boundBloomView = resolvedBloomView;
    }

    const strength = Number.isFinite(bloomStrength)
      ? Math.max(0, bloomStrength)
      : 0;
    const safeExposure = Number.isFinite(exposure)
      ? Math.max(0, exposure)
      : 1;
    this.bloomSettings.set([strength, safeExposure, 0, 0], 0);
    this.bloomSettings.upload();

    const pass = encoder.beginRenderPass({
      label: "Tonemap Output Pass",
      colorAttachments: [
        {
          view: targetView,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.bindGroup = null;
    this.boundSourceView = null;
    this.boundBloomView = null;
    this.bloomSettings.destroy();
    this.fallbackBloomTexture.destroy();
  }
}
