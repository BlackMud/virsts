import test from "node:test";
import assert from "node:assert/strict";
import {
  applyRenderSettings,
  captureRenderSettings,
  DEFAULT_RENDER_SETTINGS,
  normalizeRenderSettings,
} from "../src/app/renderSettings.ts";
import type { ForwardRenderer } from "../src/renderer/ForwardRenderers.ts";

function stubRenderer(): ForwardRenderer {
  const bloom = {
    enabled: true,
    threshold: 1.0,
    strength: 0.35,
    radius: 1.0,
  };
  const spotShadow = { enabled: true, shadowBias: 0.15 };
  return {
    exposure: 1.0,
    directionalLight: { intensity: 1.6 },
    ambientIntensity: 0.1,
    enableShadows: true,
    shadowManager: { shadowBias: 0.15 },
    sortOpaqueBatches: true,
    getPlugin(id: string) {
      if (id === "bloom") return bloom;
      if (id === "shadow-spot") return spotShadow;
      return undefined;
    },
  } as unknown as ForwardRenderer;
}

test("normalizeRenderSettings falls back for invalid fields and clamps numeric ranges", () => {
  const normalized = normalizeRenderSettings({
    bloomEnabled: "no",
    bloomThreshold: -10,
    bloomStrength: 99,
    bloomRadius: Number.NaN,
    exposure: "2",
    directionalLightIntensity: -1,
    ambientIntensity: 20,
    shadowsEnabled: "yes",
    spotShadowEnabled: 0,
    shadowBias: -1,
    sortOpaqueBatches: null,
  });
  assert.equal(normalized.bloomEnabled, DEFAULT_RENDER_SETTINGS.bloomEnabled);
  assert.equal(normalized.bloomThreshold, 0);
  assert.equal(normalized.bloomStrength, 5);
  assert.equal(normalized.bloomRadius, DEFAULT_RENDER_SETTINGS.bloomRadius);
  assert.equal(normalized.exposure, DEFAULT_RENDER_SETTINGS.exposure);
  assert.equal(normalized.directionalLightIntensity, 0);
  assert.equal(normalized.ambientIntensity, 5);
  assert.equal(normalized.shadowsEnabled, DEFAULT_RENDER_SETTINGS.shadowsEnabled);
  assert.equal(normalized.spotShadowEnabled, DEFAULT_RENDER_SETTINGS.spotShadowEnabled);
  assert.equal(normalized.shadowBias, 0);
  assert.equal(normalized.sortOpaqueBatches, DEFAULT_RENDER_SETTINGS.sortOpaqueBatches);
});

test("applyRenderSettings writes every renderer field and captureRenderSettings round-trips", () => {
  const renderer = stubRenderer();
  assert.deepEqual(captureRenderSettings(renderer), DEFAULT_RENDER_SETTINGS);

  const next = {
    ...DEFAULT_RENDER_SETTINGS,
    bloomEnabled: false,
    bloomThreshold: 2.2,
    bloomStrength: 0.8,
    bloomRadius: 1.7,
    exposure: 1.5,
    directionalLightIntensity: 2.75,
    ambientIntensity: 0.3,
    shadowsEnabled: false,
    spotShadowEnabled: false,
    shadowBias: 0.45,
    sortOpaqueBatches: false,
  };
  const applied = applyRenderSettings(renderer, next);
  assert.deepEqual(applied, next);
  assert.deepEqual(captureRenderSettings(renderer), next);
  assert.equal(renderer.directionalLight.intensity, 2.75);
  assert.equal(renderer.shadowManager.shadowBias, 0.45);
  assert.equal(
    renderer.getPlugin<{ shadowBias: number }>("shadow-spot")!.shadowBias,
    0.45,
  );
});
