import type { ForwardPassContext } from "../ForwardPassContext";
import type { RenderPass } from "../RenderPass";
import type { TonemapPass } from "../TonemapPass";

/** Final HDR (+ optional bloom) -> ACES Filmic -> sRGB output pass. */
export class TonemapRenderPass implements RenderPass<ForwardPassContext> {
  public readonly id = "tonemap";
  public readonly label = "HDR tonemap output";
  public readonly after = ["main", "bloom"];
  public readonly gpuTimingLabel = "tonemap";

  private readonly tonemapPass: TonemapPass;

  constructor(tonemapPass: TonemapPass) {
    this.tonemapPass = tonemapPass;
  }

  public execute(context: ForwardPassContext): void {
    const additive = context.preTonemapAdditive;
    this.tonemapPass.render(
      context.encoder,
      context.hdrView,
      context.outputView,
      additive.view ?? undefined,
      additive.view ? additive.strength : 0,
      context.exposure,
    );
    context.stats.postProcessDrawCalls += 1;
  }
}
