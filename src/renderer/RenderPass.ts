import type { PerspectiveCamera } from "../scene/Camera";
import type { Node3D } from "../scene/Node3D";
import type { ForwardRenderStats } from "./ForwardRenderers";

/** Optional per-pass GPU timestamp hooks (labels are profiler bucket names). */
export interface RenderPassTiming {
  start(label: string): void;
  end(label: string): void;
}

/**
 * Shared context for a render-pass graph execution.
 * ForwardRenderer extends this with forward-renderer-specific services (batches, managers...).
 */
export interface RenderPassContext {
  readonly encoder: GPUCommandEncoder;
  readonly device: GPUDevice;
  readonly width: number;
  readonly height: number;
  /** Linear HDR color view produced by the main pass. */
  readonly hdrView: GPUTextureView;
  readonly hdrFormat: GPUTextureFormat;
  readonly depthView: GPUTextureView;
  /** Final swapchain / canvas color view. */
  readonly outputView: GPUTextureView;
  readonly scene: Node3D;
  readonly camera: PerspectiveCamera;
  readonly stats: ForwardRenderStats;
  readonly timing?: RenderPassTiming;
}

/**
 * A render pass that can be ordered by ids.
 * `after` / `before` are soft constraints: unknown ids are ignored so optional passes can be removed.
 */
export interface RenderPass<C extends RenderPassContext = RenderPassContext> {
  readonly id: string;
  readonly label?: string;
  readonly after?: readonly string[];
  readonly before?: readonly string[];
  /** GPU timing bucket label, e.g. "main" / "shadow"; repeats of the same label are summed. */
  readonly gpuTimingLabel?: string;
  /** Return false to skip both execution and GPU timing for this frame. */
  isActive?(context: C): boolean;
  execute(context: C): void;
  /** Called by RenderPassGraph.dispose(); plugins own and release their own GPU resources here. */
  dispose?(): void;
}
