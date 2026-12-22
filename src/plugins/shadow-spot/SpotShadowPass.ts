import type { ForwardPassContext } from "../../renderer/ForwardPassContext";
import type { RenderPass } from "../../renderer/RenderPass";
import type { SpotShadowMapManager } from "./SpotShadowMapManager";

export interface SpotShadowPassState {
  needsRender: boolean;
}

/** Main spotlight shadow map pass; active only when the plugin's per-frame cache says so. */
export class SpotShadowPass implements RenderPass<ForwardPassContext> {
  public readonly id = "shadow.spot";
  public readonly label = "Main spotlight shadow map";
  public readonly after = ["shadow.directional"];
  public readonly before = ["main"];
  public readonly gpuTimingLabel = "shadow";

  private readonly manager: SpotShadowMapManager;
  private readonly state: SpotShadowPassState;

  constructor(manager: SpotShadowMapManager, state: SpotShadowPassState) {
    this.manager = manager;
    this.state = state;
  }

  public isActive(_context: ForwardPassContext): boolean {
    return this.state.needsRender;
  }

  public execute(context: ForwardPassContext): void {
    const stats = context.stats;
    const passStats = this.manager.renderPass(
      context.encoder,
      context.batcher.modelStorage,
      context.shadowBatches,
    );
    stats.shadowDrawCalls += passStats.drawCalls;
    stats.shadowVertexBindCalls += passStats.vertexBindCalls;
    stats.shadowIndexBindCalls += passStats.indexBindCalls;
    stats.shadowPipelineSwitches += passStats.pipelineSwitches;
  }
}
