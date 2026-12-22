import type { ForwardPassContext } from "../ForwardPassContext";
import type { RenderPass } from "../RenderPass";

/** HDR main pass: opaque batches -> skybox -> transparent batches. */
export class MainPass implements RenderPass<ForwardPassContext> {
  public readonly id = "main";
  public readonly label = "HDR main pass";
  public readonly after = ["shadow.directional", "shadow.spot"];
  public readonly before = ["bloom", "tonemap"];
  public readonly gpuTimingLabel = "main";

  public execute(context: ForwardPassContext): void {
    const pass = context.encoder.beginRenderPass({
      colorAttachments: [
        {
          view: context.hdrView,
          clearValue: context.clearColor,
          loadOp: "clear",
          storeOp: "store",
        },
      ],
      depthStencilAttachment: {
        view: context.depthView,
        depthClearValue: 1.0,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    });

    if (context.frameBindGroup) pass.setBindGroup(0, context.frameBindGroup);
    pass.setBindGroup(2, context.batcher.modelStorage.group);
    pass.setBindGroup(3, context.batcher.skinMatrixStorage.group);

    context.drawBatchList(pass, context.opaqueBatches);

    if (context.environment?.renderSkybox) {
      context.environment.renderSkybox(
        pass,
        context.pipelineCache,
        context.camera,
        context.hdrFormat,
        context.gpu.depthFormat,
      );
      // Skybox uses its own @group(0); restore frame + skin groups for transparent batches.
      if (context.frameBindGroup) pass.setBindGroup(0, context.frameBindGroup);
      pass.setBindGroup(3, context.batcher.skinMatrixStorage.group);
    }

    context.drawBatchList(pass, context.transparentBatches);
    pass.end();
  }
}
