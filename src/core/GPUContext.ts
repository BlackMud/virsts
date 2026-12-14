// 定义统一的画布类型：兼容主线程 Canvas 和 Worker 中的 OffscreenCanvas
export type RenderCanvas = HTMLCanvasElement | OffscreenCanvas;

export class GPUContext {
  public readonly device: GPUDevice;
  public readonly canvas: RenderCanvas;
  public readonly context: GPUCanvasContext; // canvas的上下文，需要激活才能创建颜色纹理空间
  public readonly format: GPUTextureFormat; //颜色纹理格式

  private depthTexture!: GPUTexture; // 深度纹理缓冲
  public depthTextureView!: GPUTextureView; // 深度纹理缓冲视图
  public readonly depthFormat: GPUTextureFormat = "depth24plus"; //深度纹理格式

  /**
   *
   * @param device - 设备
   * @param canvas - canvas
   * @param context - canvas的上下文
   * @param format - 颜色纹理格式
   */
  private constructor(
    device: GPUDevice,
    canvas: RenderCanvas,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
  ) {
    this.device = device;
    this.canvas = canvas;
    this.context = context;
    this.format = format;
    this.recreateDepthTexture();
  }

  /**
   * 工厂方法：直接传入 HTMLCanvasElement 或 OffscreenCanvas
   */
  static async create(canvas: RenderCanvas): Promise<GPUContext> {
    const adapter = await navigator.gpu?.requestAdapter({
      powerPreference: "high-performance",
    });
    if (!adapter) throw new Error("当前环境不支持 WebGPU");

    const device = await adapter.requestDevice();

    // 添加事件监听器，输出所webgpu的错误信息
    device.addEventListener("uncapturederror", (event) => {
      console.error(
        "[WebGPU 验证错误]:",
        (event as GPUUncapturedErrorEvent).error.message,
      );
    });

    // HTMLCanvasElement 和 OffscreenCanvas 都支持 getContext("webgpu")
    const context = canvas.getContext("webgpu") as GPUCanvasContext | null;
    if (!context) throw new Error("无法获取 webgpu 上下文");

    // 激活颜色纹理空间
    // 浏览器会自动管理一个交换链（Swap Chain）
    // 它会提供可供渲染的颜色纹理，并在提交帧后自动处理呈现在屏幕上的逻辑。
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({
      device,
      format,
      alphaMode: "premultiplied",
    });

    return new GPUContext(device, canvas, context, format);
  }

  /**
   * 主动调整画布像素尺寸与深度缓冲（Worker 与主线程通用）
   * 注：深度缓冲的尺寸必须和画布像素尺寸完全一致
   * @param width 物理像素宽度（建议已乘以 devicePixelRatio）
   * @param height 物理像素高度（建议已乘以 devicePixelRatio）
   */
  resize(width: number, height: number): void {
    const maxDim = this.device.limits.maxTextureDimension2D;
    const clampedWidth = Math.max(1, Math.min(Math.round(width), maxDim));
    const clampedHeight = Math.max(1, Math.min(Math.round(height), maxDim));

    // 尺寸未变化时跳过，避免重复销毁重建纹理
    if (
      this.canvas.width === clampedWidth &&
      this.canvas.height === clampedHeight
    ) {
      return;
    }

    this.canvas.width = clampedWidth;
    this.canvas.height = clampedHeight;
    this.recreateDepthTexture();
  }

  /**
   * 重建深度纹理
   */
  private recreateDepthTexture(): void {
    if (this.depthTexture) {
      this.depthTexture.destroy();
    }
    const width = Math.max(1, this.canvas.width);
    const height = Math.max(1, this.canvas.height);

    this.depthTexture = this.device.createTexture({
      label: "main depth texture",
      size: [width, height],
      format: this.depthFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthTextureView = this.depthTexture.createView();
  }

  /**
   * 获取画布(wgpu context)的宽高比
   */
  get aspect(): number {
    return this.canvas.width / Math.max(1, this.canvas.height);
  }

  /**
   * 获取当前画布纹理视图
   */
  getCurrentColorView(): GPUTextureView {
    return this.context.getCurrentTexture().createView();
  }

  destroy(): void {
    this.depthTexture?.destroy();
    this.device.destroy();
  }
}
