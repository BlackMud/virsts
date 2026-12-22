import type { ForwardRenderer } from "../../renderer/ForwardRenderers";
import {
  RENDERER_PLUGIN_API_VERSION,
  type RendererPlugin,
} from "../../renderer/RendererPlugin";
import { GpuTimestampProfiler, type GpuFrameTimings } from "./GpuTimestampProfiler";

export type { GpuFrameTimings } from "./GpuTimestampProfiler";

export interface DevtoolsPluginApi {
  /** 当前 GPUDevice 是否启用了 timestamp-query feature。 */
  readonly supported: boolean;
  /**
   * 启用 / 禁用可选的 GPU Pass 计时（shadow / main / bloom / tonemap，单位 ms）。
   * 需要 GPUContext.create(canvas, label, { enableTimestampQuery: true }) 请求 feature。
   */
  enableGpuTiming(enabled?: boolean): boolean;
  /** 读取上一帧的各 Pass GPU 时长（ms）；未启用或无帧时为 null。 */
  readGpuTiming(): Promise<GpuFrameTimings | null>;
}

/** First-party devtools plugin: owns the optional timestamp-query profiler. */
export function createDevtoolsPlugin(): RendererPlugin<DevtoolsPluginApi> {
  let installedRenderer: ForwardRenderer | null = null;
  let profiler: GpuTimestampProfiler | null = null;

  const api: DevtoolsPluginApi = {
    get supported() {
      return installedRenderer
        ? installedRenderer.gpuDevice.features.has("timestamp-query")
        : false;
    },
    enableGpuTiming(enabled = true) {
      if (!installedRenderer) return false;
      if (!enabled) {
        installedRenderer.setFrameTimingProfiler(null);
        profiler?.destroy();
        profiler = null;
        return false;
      }
      if (!api.supported) return false;
      if (!profiler) {
        profiler = new GpuTimestampProfiler(installedRenderer.gpuDevice);
        installedRenderer.setFrameTimingProfiler(profiler);
      }
      return true;
    },
    async readGpuTiming() {
      return installedRenderer
        ? await installedRenderer.readFrameTiming()
        : null;
    },
  };

  return {
    id: "devtools",
    apiVersion: RENDERER_PLUGIN_API_VERSION,
    label: "GPU Timestamp Profiler",
    install(renderer) {
      installedRenderer = renderer;
      return api;
    },
    uninstall(_api, renderer) {
      renderer.setFrameTimingProfiler(null);
      profiler?.destroy();
      profiler = null;
      installedRenderer = null;
    },
  };
}
