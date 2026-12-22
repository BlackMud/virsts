import {
  RENDERER_PLUGIN_API_VERSION,
  type RendererPlugin,
} from "../../renderer/RendererPlugin";
import { BloomPass } from "./BloomPass";
import { BloomRenderPass, type BloomRenderPassState } from "./BloomRenderPass";

export interface BloomPluginApi {
  enabled: boolean;
  threshold: number;
  strength: number;
  radius: number;
  /** Bloom 结果纹理视图；插件卸载后访问会抛错。 */
  readonly view: GPUTextureView;
}

export interface BloomPluginOptions {
  enabled?: boolean;
  threshold?: number;
  strength?: number;
  radius?: number;
}

/** First-party Bloom plugin: owns BloomPass, its pass registration, resize and GPU resources. */
export function createBloomPlugin(
  options: BloomPluginOptions = {},
): RendererPlugin<BloomPluginApi> {
  const state: BloomRenderPassState = {
    enabled: options.enabled ?? true,
    threshold: options.threshold ?? 1.0,
    strength: options.strength ?? 0.35,
    radius: options.radius ?? 1.0,
  };
  let bloomPass: BloomPass | null = null;
  let renderPass: BloomRenderPass | null = null;

  const api: BloomPluginApi = {
    get enabled() {
      return state.enabled;
    },
    set enabled(value: boolean) {
      state.enabled = value;
    },
    get threshold() {
      return state.threshold;
    },
    set threshold(value: number) {
      state.threshold = value;
    },
    get strength() {
      return state.strength;
    },
    set strength(value: number) {
      state.strength = value;
    },
    get radius() {
      return state.radius;
    },
    set radius(value: number) {
      state.radius = value;
    },
    get view() {
      if (!bloomPass) throw new Error("Bloom 插件未安装或已卸载");
      return bloomPass.bloomView;
    },
  };

  return {
    id: "bloom",
    apiVersion: RENDERER_PLUGIN_API_VERSION,
    label: "HDR Bloom",
    install(renderer) {
      bloomPass = new BloomPass(
        renderer.gpuDevice,
        renderer.pipelineCache,
        renderer.hdrColorWidth,
        renderer.hdrColorHeight,
      );
      renderPass = new BloomRenderPass(bloomPass, state);
      renderer.registerRenderPass(renderPass);
      return api;
    },
    onResize(_api, width, height) {
      bloomPass?.resize(width, height);
    },
    uninstall(_api, renderer) {
      if (renderPass) renderer.unregisterRenderPass(renderPass.id);
      renderPass = null;
      bloomPass?.destroy();
      bloomPass = null;
    },
  };
}
