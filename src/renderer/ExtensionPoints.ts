/**
 * Public extension contract for ForwardRenderer plugins.
 * Plugins own their passes/resources and interact with the core only through these hooks.
 */
export { RENDERER_PLUGIN_API_VERSION } from "./RendererPlugin";
export type {
  FrameTimingProfiler,
  RenderEnvironment,
  RendererPlugin,
  RendererPluginFrameContext,
  SecondaryShadowFrame,
} from "./RendererPlugin";
export type { RenderPass, RenderPassContext, RenderPassTiming } from "./RenderPass";
export { RenderPassGraph } from "./RenderPassGraph";
export type {
  ForwardPassContext,
  PreTonemapAdditiveState,
} from "./ForwardPassContext";
