import type { GPUContext } from "../core/GPUContext";
import type { PipelineCache } from "../core/PipelineCache";
import type { RenderPassContext } from "./RenderPass";
import type { RenderEnvironment } from "./RendererPlugin";
import type { SceneBatcher, RenderBatch } from "./SceneBatcher";
import type { ShadowMapManager } from "./ShadowMapManager";

/** Mutable per-frame slot filled by a post-process plugin before Tonemap runs. */
export interface PreTonemapAdditiveState {
  view: GPUTextureView | null;
  strength: number;
}

/** ForwardRenderer-specific per-frame state and services exposed to ordered render passes. */
export interface ForwardPassContext extends RenderPassContext {
  readonly gpu: GPUContext;
  readonly pipelineCache: PipelineCache;
  readonly batcher: SceneBatcher;
  readonly shadowManager: ShadowMapManager;
  readonly opaqueBatches: RenderBatch[];
  readonly transparentBatches: RenderBatch[];
  readonly shadowBatches: RenderBatch[];
  readonly needsDirectionalShadow: boolean;
  readonly exposure: number;
  /** Additive HDR texture sampled by the core tonemap before ACES; Bloom plugin fills this. */
  readonly preTonemapAdditive: PreTonemapAdditiveState;
  readonly clearColor: GPUColorDict;
  readonly frameBindGroup: GPUBindGroup | null;
  readonly environment: RenderEnvironment | null;
  drawBatchList(pass: GPURenderPassEncoder, batches: RenderBatch[]): void;
}
