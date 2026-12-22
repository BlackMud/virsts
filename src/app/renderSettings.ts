import type { ForwardRenderer } from "../renderer/ForwardRenderers";
import type { BloomPluginApi } from "../plugins/bloom/BloomPlugin";
import type { SpotShadowPluginApi } from "../plugins/shadow-spot/SpotShadowPlugin";

/** UI 渲染参数面板与主线程 / Worker 之间同步的完整设置快照。 */
export interface RenderSettings {
  bloomEnabled: boolean;
  bloomThreshold: number;
  bloomStrength: number;
  bloomRadius: number;
  exposure: number;
  directionalLightIntensity: number;
  ambientIntensity: number;
  shadowsEnabled: boolean;
  spotShadowEnabled: boolean;
  shadowBias: number;
  sortOpaqueBatches: boolean;
}

export const DEFAULT_RENDER_SETTINGS: Readonly<RenderSettings> = Object.freeze({
  bloomEnabled: true,
  bloomThreshold: 1.0,
  bloomStrength: 0.35,
  bloomRadius: 1.0,
  exposure: 1.0,
  directionalLightIntensity: 1.6,
  ambientIntensity: 0.1,
  shadowsEnabled: true,
  spotShadowEnabled: true,
  shadowBias: 0.15,
  sortOpaqueBatches: true,
});

function readNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** 将 Worker 消息 / 反序列化数据归一化成安全的完整设置（非法值回退默认值并 clamp）。 */
export function normalizeRenderSettings(input: unknown): RenderSettings {
  const raw =
    input && typeof input === "object"
      ? (input as Partial<Record<keyof RenderSettings, unknown>>)
      : {};
  const d = DEFAULT_RENDER_SETTINGS;
  return {
    bloomEnabled: readBoolean(raw.bloomEnabled, d.bloomEnabled),
    bloomThreshold: readNumber(raw.bloomThreshold, d.bloomThreshold, 0, 10),
    bloomStrength: readNumber(raw.bloomStrength, d.bloomStrength, 0, 5),
    bloomRadius: readNumber(raw.bloomRadius, d.bloomRadius, 0, 8),
    exposure: readNumber(raw.exposure, d.exposure, 0, 8),
    directionalLightIntensity: readNumber(
      raw.directionalLightIntensity,
      d.directionalLightIntensity,
      0,
      10,
    ),
    ambientIntensity: readNumber(raw.ambientIntensity, d.ambientIntensity, 0, 5),
    shadowsEnabled: readBoolean(raw.shadowsEnabled, d.shadowsEnabled),
    spotShadowEnabled: readBoolean(raw.spotShadowEnabled, d.spotShadowEnabled),
    shadowBias: readNumber(raw.shadowBias, d.shadowBias, 0, 2),
    sortOpaqueBatches: readBoolean(raw.sortOpaqueBatches, d.sortOpaqueBatches),
  };
}

export function captureRenderSettings(renderer: ForwardRenderer): RenderSettings {
  const bloom = renderer.getPlugin<BloomPluginApi>("bloom");
  const spotShadow = renderer.getPlugin<SpotShadowPluginApi>("shadow-spot");
  return {
    bloomEnabled: bloom?.enabled ?? DEFAULT_RENDER_SETTINGS.bloomEnabled,
    bloomThreshold: bloom?.threshold ?? DEFAULT_RENDER_SETTINGS.bloomThreshold,
    bloomStrength: bloom?.strength ?? DEFAULT_RENDER_SETTINGS.bloomStrength,
    bloomRadius: bloom?.radius ?? DEFAULT_RENDER_SETTINGS.bloomRadius,
    exposure: renderer.exposure,
    directionalLightIntensity: renderer.directionalLight.intensity,
    ambientIntensity: renderer.ambientIntensity,
    shadowsEnabled: renderer.enableShadows,
    spotShadowEnabled:
      spotShadow?.enabled ?? DEFAULT_RENDER_SETTINGS.spotShadowEnabled,
    shadowBias: renderer.shadowManager.shadowBias,
    sortOpaqueBatches: renderer.sortOpaqueBatches,
  };
}

export function applyRenderSettings(
  renderer: ForwardRenderer,
  input: unknown,
): RenderSettings {
  const settings = normalizeRenderSettings(input);
  const bloom = renderer.getPlugin<BloomPluginApi>("bloom");
  if (bloom) {
    bloom.enabled = settings.bloomEnabled;
    bloom.threshold = settings.bloomThreshold;
    bloom.strength = settings.bloomStrength;
    bloom.radius = settings.bloomRadius;
  }
  renderer.exposure = settings.exposure;
  renderer.directionalLight.intensity = settings.directionalLightIntensity;
  renderer.ambientIntensity = settings.ambientIntensity;
  renderer.enableShadows = settings.shadowsEnabled;
  renderer.shadowManager.shadowBias = settings.shadowBias;
  const spotShadow = renderer.getPlugin<SpotShadowPluginApi>("shadow-spot");
  if (spotShadow) {
    spotShadow.enabled = settings.spotShadowEnabled;
    spotShadow.shadowBias = settings.shadowBias;
  }
  renderer.sortOpaqueBatches = settings.sortOpaqueBatches;
  return settings;
}
