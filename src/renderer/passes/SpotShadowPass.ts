import type { ForwardPassContext } from "../ForwardPassContext";
import type { RenderPass } from "../RenderPass";

export class SpotShadowPass implements RenderPass<ForwardPassContext> {
  public readonly id = "shadow.spot";
  public readonly label = "Main spotlight shadow map";
  public readonly after = ["shadow.directional"];
  public readonly before = ["main"];
  public readonly gpuTimingLabel = "shadow";

  public isActive(context: ForwardPassContext): boolean {
    return context.needsSpotShadow;
  }

  public execute(context: ForwardPassContext): void {
    const stats = context.stats;
    const passStats = context.spotShadowManager.renderPass(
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
