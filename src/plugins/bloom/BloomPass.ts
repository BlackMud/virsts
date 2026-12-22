import { UniformBuffer } from "../../core/buffer";
import { PipelineCache } from "../../core/PipelineCache";
import { RenderTarget } from "../../core/RenderTarget";
import bloomExtractShaderCode from "./shaders/bloomExtract.wgsl?raw";
import bloomBlurShaderCode from "./shaders/bloomBlur.wgsl?raw";

export interface BloomRenderSettings {
  threshold: number;
  radius: number;
}

function sanitize(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : fallback;
}

/**
 * HDR Bloom：半分辨率亮部提取 + 水平/垂直可分离 Gaussian 模糊。
 * 输出半分辨率 rgba16float 纹理，由 TonemapPass 在 ACES Filmic 之前叠加。
 */
export class BloomPass {
  private readonly device: GPUDevice;
  private readonly bloomTarget: RenderTarget;
  private readonly tempTarget: RenderTarget;
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly pipelineLayout: GPUPipelineLayout;
  private readonly sampler: GPUSampler;
  private readonly extractPipeline: GPURenderPipeline;
  private readonly blurPipeline: GPURenderPipeline;
  private readonly extractSettings: UniformBuffer;
  private readonly blurHorizontalSettings: UniformBuffer;
  private readonly blurVerticalSettings: UniformBuffer;
  private extractBindGroup: GPUBindGroup | null = null;
  private blurHorizontalBindGroup: GPUBindGroup | null = null;
  private blurVerticalBindGroup: GPUBindGroup | null = null;
  private extractSourceView: GPUTextureView | null = null;
  private destroyed = false;

  constructor(
    device: GPUDevice,
    pipelineCache: PipelineCache,
    width: number,
    height: number,
  ) {
    this.device = device;
    const halfWidth = Math.max(1, Math.floor(width / 2));
    const halfHeight = Math.max(1, Math.floor(height / 2));
    const usage =
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_SRC;

    this.bloomTarget = new RenderTarget(device, halfWidth, halfHeight, {
      label: "Bloom Target",
      format: "rgba16float",
      usage,
    });
    this.tempTarget = new RenderTarget(device, halfWidth, halfHeight, {
      label: "Bloom Temp Target",
      format: "rgba16float",
      usage,
    });

    this.bindGroupLayout = device.createBindGroupLayout({
      label: "Bloom @group(0) layout",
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
          buffer: { type: "uniform" },
        },
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({
      label: "Bloom PipelineLayout",
      bindGroupLayouts: [this.bindGroupLayout],
    });
    this.sampler = device.createSampler({
      label: "Bloom Sampler",
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });

    this.extractPipeline = pipelineCache.getRenderPipeline({
      label: "BloomExtractPipeline",
      layout: this.pipelineLayout,
      shaderCode: bloomExtractShaderCode,
      vertexEntry: "vs_main",
      fragmentEntry: "fs_main",
      colorFormat: "rgba16float",
      cullMode: "none",
    });
    this.blurPipeline = pipelineCache.getRenderPipeline({
      label: "BloomBlurPipeline",
      layout: this.pipelineLayout,
      shaderCode: bloomBlurShaderCode,
      vertexEntry: "vs_main",
      fragmentEntry: "fs_main",
      colorFormat: "rgba16float",
      cullMode: "none",
    });

    this.extractSettings = new UniformBuffer(device, 4, "Bloom Extract Settings");
    this.blurHorizontalSettings = new UniformBuffer(
      device,
      4,
      "Bloom Horizontal Settings",
    );
    this.blurVerticalSettings = new UniformBuffer(
      device,
      4,
      "Bloom Vertical Settings",
    );
  }

  get bloomView(): GPUTextureView {
    return this.bloomTarget.view;
  }

  get bloomTexture(): GPUTexture {
    return this.bloomTarget.texture;
  }

  get width(): number {
    return this.bloomTarget.width;
  }

  get height(): number {
    return this.bloomTarget.height;
  }

  /** 匹配新的画布尺寸；只在半分辨率尺寸变化时重建内部目标 / bind group。 */
  resize(width: number, height: number): boolean {
    if (this.destroyed) return false;
    const halfWidth = Math.max(1, Math.floor(width / 2));
    const halfHeight = Math.max(1, Math.floor(height / 2));
    const bloomChanged = this.bloomTarget.resize(halfWidth, halfHeight);
    const tempChanged = this.tempTarget.resize(halfWidth, halfHeight);
    if (bloomChanged || tempChanged) {
      this.extractBindGroup = null;
      this.blurHorizontalBindGroup = null;
      this.blurVerticalBindGroup = null;
      this.extractSourceView = null;
    }
    return bloomChanged || tempChanged;
  }

  private ensureBindGroups(sourceView: GPUTextureView): void {
    if (!this.extractBindGroup || this.extractSourceView !== sourceView) {
      this.extractBindGroup = this.device.createBindGroup({
        label: "Bloom Extract bindGroup",
        layout: this.bindGroupLayout,
        entries: [
          { binding: 0, resource: sourceView },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: { buffer: this.extractSettings.buffer } },
        ],
      });
      this.extractSourceView = sourceView;
    }
    if (!this.blurHorizontalBindGroup) {
      this.blurHorizontalBindGroup = this.device.createBindGroup({
        label: "Bloom Horizontal bindGroup",
        layout: this.bindGroupLayout,
        entries: [
          { binding: 0, resource: this.bloomTarget.view },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: { buffer: this.blurHorizontalSettings.buffer } },
        ],
      });
    }
    if (!this.blurVerticalBindGroup) {
      this.blurVerticalBindGroup = this.device.createBindGroup({
        label: "Bloom Vertical bindGroup",
        layout: this.bindGroupLayout,
        entries: [
          { binding: 0, resource: this.tempTarget.view },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: { buffer: this.blurVerticalSettings.buffer } },
        ],
      });
    }
  }

  /**
   * 录制 Bloom Extract + Horizontal Blur + Vertical Blur 三个 Pass。
   * @returns 本帧实际发出的 draw 次数（3）
   */
  render(
    encoder: GPUCommandEncoder,
    sourceView: GPUTextureView,
    settings: BloomRenderSettings,
  ): number {
    if (this.destroyed) {
      throw new Error("BloomPass 已销毁，无法 render");
    }
    this.ensureBindGroups(sourceView);

    const threshold = sanitize(settings.threshold, 1.0);
    const radius = sanitize(settings.radius, 1.0);
    this.extractSettings.set([threshold, 0, 0, 0], 0);
    this.extractSettings.upload();
    this.blurHorizontalSettings.set([radius / this.bloomTarget.width, 0, 0, 0], 0);
    this.blurHorizontalSettings.upload();
    this.blurVerticalSettings.set([0, radius / this.bloomTarget.height, 0, 0], 0);
    this.blurVerticalSettings.upload();

    const extractPass = encoder.beginRenderPass({
      label: "Bloom Extract Pass",
      colorAttachments: [
        {
          view: this.bloomTarget.view,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    extractPass.setPipeline(this.extractPipeline);
    extractPass.setBindGroup(0, this.extractBindGroup);
    extractPass.draw(3);
    extractPass.end();

    const horizontalPass = encoder.beginRenderPass({
      label: "Bloom Blur Horizontal Pass",
      colorAttachments: [
        {
          view: this.tempTarget.view,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    horizontalPass.setPipeline(this.blurPipeline);
    horizontalPass.setBindGroup(0, this.blurHorizontalBindGroup);
    horizontalPass.draw(3);
    horizontalPass.end();

    const verticalPass = encoder.beginRenderPass({
      label: "Bloom Blur Vertical Pass",
      colorAttachments: [
        {
          view: this.bloomTarget.view,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    verticalPass.setPipeline(this.blurPipeline);
    verticalPass.setBindGroup(0, this.blurVerticalBindGroup);
    verticalPass.draw(3);
    verticalPass.end();

    return 3;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.extractBindGroup = null;
    this.blurHorizontalBindGroup = null;
    this.blurVerticalBindGroup = null;
    this.extractSourceView = null;
    this.extractSettings.destroy();
    this.blurHorizontalSettings.destroy();
    this.blurVerticalSettings.destroy();
    this.bloomTarget.destroy();
    this.tempTarget.destroy();
  }
}
