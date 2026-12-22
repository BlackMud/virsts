// 定义统一的画布类型：兼容主线程 Canvas 和 Worker 中的 OffscreenCanvas
export type RenderCanvas = HTMLCanvasElement | OffscreenCanvas;

export interface GPUContextCreateOptions {
/** 在适配器支持时请求 timestamp-query feature，供 Devtools 插件的 GpuTimestampProfiler 使用 */
  enableTimestampQuery?: boolean;
}

export type GPUContextErrorInfo =
  | {
      kind: "device-lost";
      label: string;
      reason: string;
      message: string;
    }
  | {
      kind: "uncaptured-error";
      label: string;
      message: string;
    };

export class GPUContext {
  public readonly device: GPUDevice;
  public readonly canvas: RenderCanvas;
  public readonly context: GPUCanvasContext; // canvas的上下文，需要激活才能创建颜色纹理空间
  public readonly format: GPUTextureFormat; //颜色纹理格式
  public readonly label: string;
  public readonly deviceLost: Promise<GPUDeviceLostInfo>;
  public readonly timestampQueryEnabled: boolean;

  private depthTexture!: GPUTexture; // 深度纹理缓冲
  public depthTextureView!: GPUTextureView; // 深度纹理缓冲视图
  public readonly depthFormat: GPUTextureFormat = "depth24plus"; //深度纹理格式
  private deviceLostInfo: GPUDeviceLostInfo | null = null;
  private destroying = false;
  private lastErrorInfo: GPUContextErrorInfo | null = null;
  private readonly errorListeners = new Set<
    (error: GPUContextErrorInfo) => void
  >();

  /**
   *
   * @param device - 设备
   * @param canvas - canvas
   * @param context - canvas的上下文
   * @param format - 颜色纹理格式
   * @param label - 错误日志 / 通知中的上下文标签
   */
  private constructor(
    device: GPUDevice,
    canvas: RenderCanvas,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
    label = "GPUContext",
  ) {
    this.device = device;
    this.canvas = canvas;
    this.context = context;
    this.format = format;
    this.label = label;
    this.deviceLost = device.lost;
    this.timestampQueryEnabled = device.features.has("timestamp-query");

    device.addEventListener("uncapturederror", this.handleUncapturedError);
    void device.lost.then((info) => this.handleDeviceLost(info));
    this.recreateDepthTexture();
  }

  private handleUncapturedError = (event: Event): void => {
    const gpuError = (event as GPUUncapturedErrorEvent).error;
    const message = gpuError?.message ?? "未知 WebGPU 未捕获错误";
    const error: GPUContextErrorInfo = {
      kind: "uncaptured-error",
      label: this.label,
      message,
    };
    this.lastErrorInfo = error;
    console.error(
      `[WebGPU uncaptured error] ${this.label}: ${message}`,
      gpuError,
    );
    this.emitError(error);
  };

  private handleDeviceLost(info: GPUDeviceLostInfo): void {
    this.deviceLostInfo = info;
    // 主动 destroy / 外部 device.destroy() 导致的正常 "destroyed" 不当作错误通知
    if (this.destroying || info.reason === "destroyed") return;

    const error: GPUContextErrorInfo = {
      kind: "device-lost",
      label: this.label,
      reason: String(info.reason),
      message: info.message,
    };
    this.lastErrorInfo = error;
    console.error(
      `[WebGPU device lost] ${this.label} (${info.reason}): ${info.message}`,
    );
    this.emitError(error);
    this.notifyHost(error);
  }

  private emitError(error: GPUContextErrorInfo): void {
    for (const listener of Array.from(this.errorListeners)) {
      try {
        listener(error);
      } catch (listenerError) {
        console.error(
          `[WebGPU] GPUContext error listener threw (${this.label})`,
          listenerError,
        );
      }
    }
  }

  /** 在 DedicatedWorker 中把设备丢失事件发给主线程；主线程 / Node 不发送 */
  private notifyHost(error: GPUContextErrorInfo): void {
    const workerGlobal = globalThis as typeof globalThis & {
      DedicatedWorkerGlobalScope?: unknown;
      postMessage?: (message: unknown) => void;
    };
    if (
      typeof workerGlobal.DedicatedWorkerGlobalScope !== "undefined" &&
      typeof workerGlobal.postMessage === "function"
    ) {
      try {
        workerGlobal.postMessage({ type: "gpu-error", ...error });
      } catch (postError) {
        console.error(
          `[WebGPU] 无法将 device.lost 通知主线程 (${this.label})`,
          postError,
        );
      }
    }
  }

  /** 订阅设备丢失 / 未捕获验证错误；返回取消订阅函数 */
  onError(listener: (error: GPUContextErrorInfo) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  get isDeviceLost(): boolean {
    return this.deviceLostInfo !== null && this.deviceLostInfo.reason !== "destroyed";
  }

  get lastError(): GPUContextErrorInfo | null {
    return this.lastErrorInfo;
  }

  get lostInfo(): GPUDeviceLostInfo | null {
    return this.deviceLostInfo;
  }

  /**
   * 工厂方法：直接传入 HTMLCanvasElement 或 OffscreenCanvas
   */
  static async create(
    canvas: RenderCanvas,
    label = "GPUContext",
    options: GPUContextCreateOptions = {},
  ): Promise<GPUContext> {
    const adapter = await navigator.gpu?.requestAdapter({
      powerPreference: "high-performance",
    });
    if (!adapter) throw new Error("当前环境不支持 WebGPU");

    const requiredFeatures: GPUFeatureName[] = [];
    if (
      options.enableTimestampQuery &&
      adapter.features.has("timestamp-query")
    ) {
      requiredFeatures.push("timestamp-query");
    }
    const device = await adapter.requestDevice(
      requiredFeatures.length > 0 ? { requiredFeatures } : undefined,
    );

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

    return new GPUContext(device, canvas, context, format, label);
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
    if (this.destroying) return;
    this.destroying = true;
    this.depthTexture?.destroy();
    this.device.destroy();
  }
}
