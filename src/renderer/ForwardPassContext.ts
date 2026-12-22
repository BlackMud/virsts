import type { GPUContext } from "../core/GPUContext";
import type { PipelineCache } from "../core/PipelineCache";
import type { Skybox } from "../scene/Skybox";
import type { RenderPassContext } from "./RenderPass";
import type { SceneBatcher, RenderBatch } from "./SceneBatcher";
import type { ShadowMapManager } from "./ShadowMapManager";
import type { SpotShadowMapManager } from "./SpotShadowMapManager";

/** ForwardRenderer-specific per-frame state and services exposed to ordered render passes. */
export interface ForwardPassContext extends RenderPassContext {
  readonly gpu: GPUContext;
  readonly pipelineCache: PipelineCache;
  readonly batcher: SceneBatcher;
  readonly shadowManager: ShadowMapManager;
  readonly spotShadowManager: SpotShadowMapManager;
  readonly opaqueBatches: RenderBatch[];
  readonly transparentBatches: RenderBatch[];
  readonly shadowBatches: RenderBatch[];
  readonly needsDirectionalShadow: boolean;
  readonly needsSpotShadow: boolean;
  readonly spotShadowActive: boolean;
  readonly bloomActive: boolean;
  readonly bloomThreshold: number;
  readonly bloomRadius: number;
  readonly bloomStrength: number;
  readonly exposure: number;
  readonly bloomView: GPUTextureView | null;
  readonly clearColor: GPUColorDict;
  readonly frameBindGroup: GPUBindGroup | null;
  readonly skybox: Skybox | null;
  drawBatchList(pass: GPURenderPassEncoder, batches: RenderBatch[]): void;
}
