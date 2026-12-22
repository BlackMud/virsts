export type AssetInput = string | URL | ArrayBuffer;

export interface AssetLoadRequest<TOptions = unknown> {
  input: AssetInput;
  /** Skip auto-detection and use this loader id explicitly. */
  loaderId?: string;
  options?: TOptions;
}

/** Format-agnostic asset loader contract. Output is owned by the caller (dispose via scene/source APIs). */
export interface AssetLoader<TAsset = unknown, TOptions = unknown> {
  readonly id: string;
  canLoad(input: AssetInput, options?: TOptions): boolean;
  load(request: AssetLoadRequest<TOptions>): Promise<TAsset>;
}

/**
 * Format registry: explicit loaderId wins; otherwise the first registered loader whose canLoad() accepts the input runs.
 * Registration order is significant and preserved (Map insertion order).
 */
export class AssetLoaderRegistry {
  private readonly loaders = new Map<string, AssetLoader<any, any>>();

  public register<TAsset, TOptions>(
    loader: AssetLoader<TAsset, TOptions>,
  ): this {
    if (!loader.id) throw new Error("AssetLoader id 不能为空");
    if (this.loaders.has(loader.id)) {
      throw new Error(`AssetLoader id 重复: ${loader.id}`);
    }
    this.loaders.set(loader.id, loader);
    return this;
  }

  public unregister(id: string): boolean {
    return this.loaders.delete(id);
  }

  public has(id: string): boolean {
    return this.loaders.has(id);
  }

  public get(id: string): AssetLoader | undefined {
    return this.loaders.get(id);
  }

  public get ids(): readonly string[] {
    return [...this.loaders.keys()];
  }

  public async load<TAsset = unknown, TOptions = unknown>(
    request: AssetLoadRequest<TOptions>,
  ): Promise<TAsset> {
    let loader: AssetLoader<any, any> | undefined;
    if (request.loaderId !== undefined) {
      loader = this.loaders.get(request.loaderId);
      if (!loader) throw new Error(`未注册 AssetLoader: ${request.loaderId}`);
    } else {
      loader = [...this.loaders.values()].find((candidate) =>
        candidate.canLoad(request.input, request.options),
      );
      if (!loader) {
        throw new Error(`没有 AssetLoader 能加载输入: ${formatInputLabel(request.input)}`);
      }
    }
    return (await loader.load(request)) as TAsset;
  }
}

function formatInputLabel(input: AssetInput): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return `ArrayBuffer(${input.byteLength} bytes)`;
}
