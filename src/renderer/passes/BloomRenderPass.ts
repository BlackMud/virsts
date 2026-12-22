import type { BloomPass } from "../BloomPass";
import type { ForwardPassContext } from "../ForwardPassContext";
import type { RenderPass } from "../RenderPass";

/** Optional Bloom extract + separable blur chain. Owns no resources; BloomPass remains renderer-owned. */
export class BloomRenderPass implements RenderPass<ForwardPassContext> {
  public readonly id = "bloom";
  public readonly label = "HDR bloom";
  public readonly after = ["main"];
  public readonly before = ["tonemap"];
  public readonly gpuTimingLabel = "bloom";

  private readonly bloomPass: BloomPass;

  constructor(bloomPass: BloomPass) {
    this.bloomPass = bloomPass;
  }

  public isActive(context: ForwardPassContext): boolean {
    return context.bloomActive;
  }

  public execute(context: ForwardPassContext): void {
    context.stats.postProcessDrawCalls += this.bloomPass.render(
      context.encoder,
      context.hdrView,
      { threshold: context.bloomThreshold, radius: context.bloomRadius },
    );
  }
}
