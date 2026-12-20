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
  private bindGroup: GPUBindGroup | null = null;
  private boundSourceView: GPUTextureView | null = null;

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
   */
  render(
    encoder: GPUCommandEncoder,
    sourceView: GPUTextureView,
    targetView: GPUTextureView,
  ): void {
    if (!this.bindGroup || this.boundSourceView !== sourceView) {
      this.bindGroup = this.device.createBindGroup({
        label: "Tonemap @group(0) bindGroup",
        layout: this.bindGroupLayout,
        entries: [
          { binding: 0, resource: sourceView },
          { binding: 1, resource: this.sampler },
        ],
      });
      this.boundSourceView = sourceView;
    }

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
    this.bindGroup = null;
    this.boundSourceView = null;
  }
}
