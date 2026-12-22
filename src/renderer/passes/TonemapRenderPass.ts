import type { ForwardPassContext } from "../ForwardPassContext";
import type { RenderPass } from "../RenderPass";
import type { TonemapPass } from "../TonemapPass";

/** Final HDR (+ optional bloom) -> ACES Filmic -> sRGB output pass. */
export class TonemapRenderPass implements RenderPass<ForwardPassContext> {
  public readonly id = "tonemap";
  public readonly label = "HDR tonemap output";
  public readonly after = ["bloom"];
  public readonly gpuTimingLabel = "tonemap";

  private readonly tonemapPass: TonemapPass;

  constructor(tonemapPass: TonemapPass) {
    this.tonemapPass = tonemapPass;
  }

  public execute(context: ForwardPassContext): void {
    this.tonemapPass.render(
      context.encoder,
      context.hdrView,
      context.outputView,
      context.bloomView ?? undefined,
      context.bloomActive ? context.bloomStrength : 0,
      context.exposure,
    );
    context.stats.postProcessDrawCalls += 1;
  }
}
