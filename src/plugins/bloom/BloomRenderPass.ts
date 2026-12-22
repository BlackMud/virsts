import type { ForwardPassContext } from "../../renderer/ForwardPassContext";
import type { RenderPass } from "../../renderer/RenderPass";
import type { BloomPass } from "./BloomPass";

export interface BloomRenderPassState {
  enabled: boolean;
  threshold: number;
  strength: number;
  radius: number;
}

/** Optional Bloom extract + separable blur chain; data comes from the Bloom plugin's state. */
export class BloomRenderPass implements RenderPass<ForwardPassContext> {
  public readonly id = "bloom";
  public readonly label = "HDR bloom";
  public readonly after = ["main"];
  public readonly before = ["tonemap"];
  public readonly gpuTimingLabel = "bloom";

  private readonly bloomPass: BloomPass;
  private readonly state: BloomRenderPassState;

  constructor(bloomPass: BloomPass, state: BloomRenderPassState) {
    this.bloomPass = bloomPass;
    this.state = state;
  }

  public isActive(_context: ForwardPassContext): boolean {
    return this.state.enabled && this.state.strength > 0;
  }

  public execute(context: ForwardPassContext): void {
    context.stats.postProcessDrawCalls += this.bloomPass.render(
      context.encoder,
      context.hdrView,
      { threshold: this.state.threshold, radius: this.state.radius },
    );
    context.preTonemapAdditive.view = this.bloomPass.bloomView;
    context.preTonemapAdditive.strength = this.state.strength;
  }
}
