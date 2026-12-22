import type { ForwardPassContext } from "../ForwardPassContext";
import type { RenderPass } from "../RenderPass";

export class DirectionalShadowPass implements RenderPass<ForwardPassContext> {
  public readonly id = "shadow.directional";
  public readonly label = "Directional shadow map";
  public readonly before = ["main"];
  public readonly gpuTimingLabel = "shadow";

  public isActive(context: ForwardPassContext): boolean {
    return context.needsDirectionalShadow;
  }

  public execute(context: ForwardPassContext): void {
    const stats = context.stats;
    const passStats = context.shadowManager.renderPass(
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
