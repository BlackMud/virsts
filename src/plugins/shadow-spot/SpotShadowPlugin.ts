import {
  RENDERER_PLUGIN_API_VERSION,
  type RendererPlugin,
  type SecondaryShadowFrame,
} from "../../renderer/RendererPlugin";
import { SpotShadowMapManager } from "./SpotShadowMapManager";
import { SpotShadowPass, type SpotShadowPassState } from "./SpotShadowPass";

export interface SpotShadowPluginApi {
  /** 是否启用主聚光灯（spotLights[0]）透视阴影。 */
  enabled: boolean;
  near: number;
  far: number;
  shadowBias: number;
  /** 主聚光灯阴影管理器；插件卸载后访问会抛错。 */
  readonly manager: SpotShadowMapManager;
}

export interface SpotShadowPluginOptions {
  enabled?: boolean;
}

export function createSpotShadowPlugin(
  options: SpotShadowPluginOptions = {},
): RendererPlugin<SpotShadowPluginApi> {
  let manager: SpotShadowMapManager | null = null;
  let renderPass: SpotShadowPass | null = null;
  let enabled = options.enabled ?? true;

  const passState: SpotShadowPassState = { needsRender: false };
  const frame: SecondaryShadowFrame = {
    enabled: false,
    viewProjectionMatrix: new Float32Array(16),
    texelSize: 1 / 1024,
    depthBias: 0.15,
    depthView: null,
    sampler: null,
  };

  // Mirror of the former ForwardRenderer cache fields: only re-render the shadow map
  // when light parameters or caster geometry changed.
  let cacheValid = false;
  let lastSettingsRevision = -1;
  const lastPosition = new Float32Array(3);
  const lastDirection = new Float32Array(3);
  let lastOuterAngle = -1;

  const api: SpotShadowPluginApi = {
    get enabled() {
      return enabled;
    },
    set enabled(value: boolean) {
      enabled = value;
      if (manager) manager.enabled = value;
    },
    get near() {
      return requireManager().near;
    },
    set near(value: number) {
      requireManager().near = value;
    },
    get far() {
      return requireManager().far;
    },
    set far(value: number) {
      requireManager().far = value;
    },
    get shadowBias() {
      return requireManager().shadowBias;
    },
    set shadowBias(value: number) {
      requireManager().shadowBias = value;
    },
    get manager() {
      return requireManager();
    },
  };

  function requireManager(): SpotShadowMapManager {
    if (!manager) throw new Error("SpotShadow 插件未安装或已卸载");
    return manager;
  }

  return {
    id: "shadow-spot",
    apiVersion: RENDERER_PLUGIN_API_VERSION,
    label: "Main spotlight shadow",
    install(renderer) {
      manager = new SpotShadowMapManager(
        renderer.gpuDevice,
        renderer.pipelineCache,
        renderer.batcher.modelStorage.bindGroupLayout,
        renderer.batcher.skinMatrixStorage,
        1024,
      );
      manager.enabled = enabled;
      frame.depthView = manager.depthView;
      frame.sampler = manager.sampler;
      frame.texelSize = manager.texelSize;
      frame.depthBias = manager.depthBias;
      frame.enabled = false;
      renderer.setSecondaryShadowFrame(frame);
      renderPass = new SpotShadowPass(manager, passState);
      renderer.registerRenderPass(renderPass);
      return api;
    },
    requiresShadowCasters(_api, renderer) {
      return enabled && renderer.spotLights.length > 0;
    },
    prepareFrame(_api, { shadowCastersChanged }, renderer) {
      if (!manager) return;
      passState.needsRender = false;
      const spot = renderer.spotLights[0];
      const active = enabled && !!spot;
      if (active && spot) {
        const px = spot.position.at(0) ?? 0;
        const py = spot.position.at(1) ?? 0;
        const pz = spot.position.at(2) ?? 0;
        const dx = spot.direction.at(0) ?? 0;
        const dy = spot.direction.at(1) ?? -1;
        const dz = spot.direction.at(2) ?? 0;
        const invalid =
          !cacheValid ||
          lastSettingsRevision !== manager.settingsRevision ||
          lastPosition[0] !== px ||
          lastPosition[1] !== py ||
          lastPosition[2] !== pz ||
          lastDirection[0] !== dx ||
          lastDirection[1] !== dy ||
          lastDirection[2] !== dz ||
          lastOuterAngle !== spot.outerAngle ||
          shadowCastersChanged;
        if (invalid) {
          manager.update(spot);
          passState.needsRender = true;
          cacheValid = true;
          lastSettingsRevision = manager.settingsRevision;
          lastPosition[0] = px;
          lastPosition[1] = py;
          lastPosition[2] = pz;
          lastDirection[0] = dx;
          lastDirection[1] = dy;
          lastDirection[2] = dz;
          lastOuterAngle = spot.outerAngle;
        }
      } else {
        cacheValid = false;
      }
      frame.enabled = active;
      frame.viewProjectionMatrix = manager.camera.viewProjectionMatrix;
      frame.texelSize = manager.texelSize;
      frame.depthBias = manager.depthBias;
      frame.depthView = manager.depthView;
      frame.sampler = manager.sampler;
    },
    uninstall(_api, renderer) {
      if (renderPass) renderer.unregisterRenderPass(renderPass.id);
      renderPass = null;
      renderer.setSecondaryShadowFrame(null);
      manager?.destroy();
      manager = null;
      passState.needsRender = false;
      cacheValid = false;
    },
  };
}
