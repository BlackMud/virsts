import type { ForwardRenderer } from "../../renderer/ForwardRenderers";
import {
  RENDERER_PLUGIN_API_VERSION,
  type RendererPlugin,
} from "../../renderer/RendererPlugin";
import { Skybox } from "./Skybox";

export interface SkyboxPluginApi {
  /** 当前 Skybox 实例；插件卸载后访问会抛错。 */
  readonly skybox: Skybox;
  /** 替换为新的 procedural sky（旧 Skybox 会被销毁）。 */
  setProceduralSky(size?: number): void;
  /** 安装一个外部构造的 Skybox（例如异步 fromUrls 加载完成后的结果）。 */
  setSkybox(skybox: Skybox): void;
}

export interface SkyboxPluginOptions {
  size?: number;
}

/** First-party Skybox plugin: owns the procedural sky and its environment resources. */
export function createSkyboxPlugin(
  options: SkyboxPluginOptions = {},
): RendererPlugin<SkyboxPluginApi> {
  let current: Skybox | null = null;
  let installedRenderer: ForwardRenderer | null = null;
  let size = options.size ?? 256;

  const replace = (next: Skybox): void => {
    if (!installedRenderer) throw new Error("Skybox 插件未安装或已卸载");
    installedRenderer.environment = next;
    current?.destroy();
    current = next;
  };

  const api: SkyboxPluginApi = {
    get skybox() {
      if (!current) throw new Error("Skybox 插件未安装或已卸载");
      return current;
    },
    setProceduralSky(nextSize) {
      if (!installedRenderer) throw new Error("Skybox 插件未安装或已卸载");
      size = nextSize ?? size;
      replace(Skybox.createProceduralSky(installedRenderer.gpuDevice, size));
    },
    setSkybox(skybox) {
      replace(skybox);
    },
  };

  return {
    id: "skybox",
    apiVersion: RENDERER_PLUGIN_API_VERSION,
    label: "Procedural Skybox / Environment",
    install(renderer) {
      installedRenderer = renderer;
      current = Skybox.createProceduralSky(renderer.gpuDevice, size);
      renderer.environment = current;
      return api;
    },
    uninstall(_api, renderer) {
      if (renderer.environment === current) renderer.environment = null;
      current?.destroy();
      current = null;
      installedRenderer = null;
    },
  };
}
