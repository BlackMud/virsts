import type { PipelineCache } from "../core/PipelineCache";
import type { PerspectiveCamera } from "../scene/Camera";
import type { ForwardRenderer } from "./ForwardRenderers";

/** Version of the forward renderer plugin contract exported by this package. */
export const RENDERER_PLUGIN_API_VERSION = 1;

/** A plugin-provided secondary (non-directional) shadow frame used by core Frame UBO / bindings 7-8. */
export interface SecondaryShadowFrame {
  enabled: boolean;
  /** Column-major light view-projection matrix. */
  viewProjectionMatrix: ArrayLike<number>;
  texelSize: number;
  depthBias: number;
  depthView: GPUTextureView | null;
  sampler: GPUSampler | null;
}

/** A plugin-provided optional timing backend (e.g. timestamp-query). */
export interface FrameTimingProfiler {
  beginFrame(): void;
  mark(encoder: GPUCommandEncoder, label: string): void;
  endFrame(): Promise<Record<string, number>>;
  destroy(): void;
}

/** Optional scene environment / sky renderer (provided by the first-party Skybox plugin). */
export interface RenderEnvironment {
  readonly cubeView: GPUTextureView;
  readonly sampler: GPUSampler;
  renderSkybox?(
    pass: GPURenderPassEncoder,
    pipelineCache: PipelineCache,
    camera: PerspectiveCamera,
    colorFormat: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
  ): void;
  destroy?(): void;
}

export interface RendererPluginFrameContext {
  /** True when any opaque caster was added/removed/moved since the previous frame. */
  shadowCastersChanged: boolean;
}

/**
 * First-party / third-party renderer plugin contract.
 * Hooks are intentionally coarse (per-plugin lifecycle, resize, per-frame prepare) rather than per-draw.
 */
export interface RendererPlugin<TApi = unknown> {
  readonly id: string;
  readonly label?: string;
  /** Optional contract version; when provided it must equal RENDERER_PLUGIN_API_VERSION. */
  readonly apiVersion?: number;
  /** Install into a renderer and return the plugin API stored for later lookup. */
  install(renderer: ForwardRenderer): TApi;
  /** Remove passes / providers / GPU resources created during install. */
  uninstall?(api: TApi, renderer: ForwardRenderer): void;
  onResize?(api: TApi, width: number, height: number, renderer: ForwardRenderer): void;
  /** Return true when the core SceneBatcher should collect shadow casters this frame. */
  requiresShadowCasters?(api: TApi, renderer: ForwardRenderer): boolean;
  /** Called after batching and directional-shadow preparation, before Frame UBO upload. */
  prepareFrame?(
    api: TApi,
    context: RendererPluginFrameContext,
    renderer: ForwardRenderer,
  ): void;
}
