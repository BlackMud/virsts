import type { ForwardRenderer } from "../renderer/ForwardRenderers";
import { createBloomPlugin, type BloomPluginApi } from "./bloom/BloomPlugin";
import { createDevtoolsPlugin, type DevtoolsPluginApi } from "./devtools/DevtoolsPlugin";
import {
  createSpotShadowPlugin,
  type SpotShadowPluginApi,
} from "./shadow-spot/SpotShadowPlugin";
import { createSkyboxPlugin, type SkyboxPluginApi } from "./skybox/SkyboxPlugin";

export interface DefaultPluginsOptions {
  /** Procedural sky cube size; defaults to 256. Pass null to omit the Skybox plugin. */
  skyboxSize?: number | null;
}

export interface DefaultPluginApis {
  bloom: BloomPluginApi;
  shadowSpot: SpotShadowPluginApi;
  devtools: DevtoolsPluginApi;
  skybox: SkyboxPluginApi | null;
}

/** Reference-app default feature set: all four first-party plugins, skybox included. */
export function installDefaultPlugins(
  renderer: ForwardRenderer,
  options: DefaultPluginsOptions = {},
): DefaultPluginApis {
  const skyboxSize = options.skyboxSize === undefined ? 256 : options.skyboxSize;
  const bloom = renderer.installPlugin(createBloomPlugin());
  const shadowSpot = renderer.installPlugin(createSpotShadowPlugin());
  const devtools = renderer.installPlugin(createDevtoolsPlugin());
  const skybox =
    skyboxSize === null
      ? null
      : renderer.installPlugin(createSkyboxPlugin({ size: skyboxSize }));
  return { bloom, shadowSpot, devtools, skybox };
}
