/**
 * 离屏颜色渲染目标（默认 rgba16float HDR 目标）。
 * 只负责一块可 resize / destroy 的颜色纹理及其默认 view，不感知场景或渲染 Pass。
 */
export interface RenderTargetOptions {
  label?: string;
  format?: GPUTextureFormat;
  usage?: GPUTextureUsageFlags;
}

export class RenderTarget {
  public readonly device: GPUDevice;
  public readonly label: string;
  public readonly format: GPUTextureFormat;
  private readonly usage: GPUTextureUsageFlags;

  private _width: number;
  private _height: number;
  private _texture: GPUTexture | null = null;
  private _view: GPUTextureView | null = null;
  private destroyed = false;

  constructor(
    device: GPUDevice,
    width: number,
    height: number,
    options: RenderTargetOptions = {},
  ) {
    this.device = device;
    this.label = options.label ?? "RenderTarget";
    this.format = options.format ?? "rgba16float";
    this.usage =
      options.usage ??
      (GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC);
    this._width = this.clampSize(width);
    this._height = this.clampSize(height);
    const created = this.createTextureResources();
    this._texture = created.texture;
    this._view = created.view;
  }

  get width(): number {
    return this._width;
  }

  get height(): number {
    return this._height;
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  get texture(): GPUTexture {
    if (!this._texture) {
      throw new Error(`RenderTarget "${this.label}" 已销毁，无法访问 texture`);
    }
    return this._texture;
  }

  get view(): GPUTextureView {
    if (!this._view) {
      throw new Error(`RenderTarget "${this.label}" 已销毁，无法访问 view`);
    }
    return this._view;
  }

  private clampSize(value: number): number {
    if (!Number.isFinite(value)) return 1;
    const max = this.device.limits.maxTextureDimension2D;
    return Math.max(1, Math.min(Math.round(value), max));
  }

  private createTextureResources(): {
    texture: GPUTexture;
    view: GPUTextureView;
  } {
    const texture = this.device.createTexture({
      label: this.label,
      size: [this._width, this._height, 1],
      format: this.format,
      usage: this.usage,
    });
    try {
      return { texture, view: texture.createView() };
    } catch (error) {
      texture.destroy();
      throw error;
    }
  }

  /**
   * 匹配新的目标尺寸；尺寸不变时不会重建纹理。
   * @returns 是否触发了重建
   */
  resize(width: number, height: number): boolean {
    if (this.destroyed) {
      throw new Error(`RenderTarget "${this.label}" 已销毁，无法 resize`);
    }
    const nextWidth = this.clampSize(width);
    const nextHeight = this.clampSize(height);
    if (nextWidth === this._width && nextHeight === this._height) return false;

    const oldTexture = this._texture;
    const oldView = this._view;
    const oldWidth = this._width;
    const oldHeight = this._height;
    this._width = nextWidth;
    this._height = nextHeight;
    try {
      const created = this.createTextureResources();
      this._texture = created.texture;
      this._view = created.view;
    } catch (error) {
      // 新纹理分配 / createView 失败时恢复旧目标，旧纹理尚未销毁
      this._width = oldWidth;
      this._height = oldHeight;
      this._texture = oldTexture;
      this._view = oldView;
      throw error;
    }
    oldTexture?.destroy();
    return true;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._texture?.destroy();
    this._texture = null;
    this._view = null;
  }
}
