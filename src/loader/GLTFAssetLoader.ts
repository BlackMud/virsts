import type { AnimationClip } from "../animation/Animation";
import type { Node3D } from "../scene/Node3D";
import type { AssetInput, AssetLoadRequest, AssetLoader } from "./AssetLoader";
import { GLTFLoader, type GLTFMaterialFactory } from "./GLTFLoader";

const GLB_MAGIC = 0x46546c67;

export interface GLTFAssetLoadOptions {
  /** Optional custom material creation function forwarded to GLTFLoader. */
  materialFactory?: GLTFMaterialFactory;
  /** Base URL for resolving relative image.uri when loading from an ArrayBuffer. */
  baseUrl?: string;
}

/** Output bundle: animations are snapshots captured from the loader that owns the root mapping. */
export interface GLTFAsset {
  readonly root: Node3D;
  readonly animations: AnimationClip[];
}

/**
 * First-party GLTFLoader adapter for the generic AssetLoader contract.
 * Supports URL strings / URL objects ending in .glb and ArrayBuffers with a GLB magic header.
 */
export class GLTFAssetLoader
  implements AssetLoader<GLTFAsset, GLTFAssetLoadOptions>
{
  public readonly id = "gltf";
  private readonly loader: GLTFLoader;

  constructor(device: GPUDevice) {
    this.loader = new GLTFLoader(device);
  }

  public canLoad(input: AssetInput, _options?: GLTFAssetLoadOptions): boolean {
    if (input instanceof ArrayBuffer) {
      if (input.byteLength < 4) return false;
      return new DataView(input).getUint32(0, true) === GLB_MAGIC;
    }
    let pathname: string;
    if (input instanceof URL) {
      pathname = input.pathname;
    } else {
      try {
        pathname = new URL(input, "https://virsts.local/").pathname;
      } catch {
        return false;
      }
    }
    return pathname.toLowerCase().endsWith(".glb");
  }

  public async load(
    request: AssetLoadRequest<GLTFAssetLoadOptions>,
  ): Promise<GLTFAsset> {
    const { input, options } = request;
    let root: Node3D;
    if (input instanceof ArrayBuffer) {
      root = await this.loader.parseGLB(
        input,
        options?.materialFactory,
        options?.baseUrl,
      );
    } else {
      const url = input instanceof URL ? input.toString() : input;
      root = await this.loader.load(url, options?.materialFactory);
    }
    return { root, animations: this.loader.getAnimations(root) };
  }
}
