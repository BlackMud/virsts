/**
 * Curated public API for the virsts engine (source-level barrel).
 * App composition lives in src/app; first-party optional features are exported from ./plugins as well.
 */

// Core / RHI
export { GPUContext } from "./core/GPUContext";
export type {
  GPUContextCreateOptions,
  GPUContextErrorInfo,
  RenderCanvas,
} from "./core/GPUContext";
export { PipelineCache } from "./core/PipelineCache";
export { RenderTarget } from "./core/RenderTarget";

// Scene graph, geometry, materials, cameras, lights, skinning
export { Node3D } from "./scene/Node3D";
export { Mesh } from "./scene/Mesh";
export { Geometry } from "./scene/Geometry";
export {
  Material,
  BasicMaterial,
  LambertMaterial,
  PhongMaterial,
  PBRMaterial,
} from "./scene/Material";
export type {
  BaseMaterialOptions,
  BasicMaterialOptions,
  PhongMaterialOptions,
  PBRMaterialOptions,
} from "./scene/Material";
export { PerspectiveCamera, OrthographicCamera } from "./scene/Camera";
export { DirectionalLight, PointLight, SpotLight } from "./scene/Light";
export { Skeleton } from "./scene/Skeleton";
export { AssetLoaderRegistry } from "./loader/AssetLoader";
export type {
  AssetInput,
  AssetLoader,
  AssetLoadRequest,
} from "./loader/AssetLoader";
export { MaterialFactoryRegistry } from "./scene/MaterialFactory";
export type { MaterialFactory } from "./scene/MaterialFactory";

// Animation
export { AnimationMixer, quaternionToEulerYXZ } from "./animation/Animation";
export type {
  AnimationChannel,
  AnimationClip,
  AnimationInterpolation,
  AnimationPath,
} from "./animation/Animation";

// glTF loading / generic asset adapter
export { GLTFLoader } from "./loader/GLTFLoader";
export type {
  GLTFMaterialContext,
  GLTFMaterialFactory,
} from "./loader/GLTFLoader";
export { GLTFAssetLoader } from "./loader/GLTFAssetLoader";
export type {
  GLTFAsset,
  GLTFAssetLoadOptions,
} from "./loader/GLTFAssetLoader";

// Renderer + plugin / render-pass contracts
export { ForwardRenderer } from "./renderer/ForwardRenderers";
export type { ForwardRenderStats } from "./renderer/ForwardRenderers";
export * from "./renderer/ExtensionPoints";

// First-party optional features (reference app installs these via installDefaultPlugins)
export {
  installDefaultPlugins,
  createBloomPlugin,
  createSpotShadowPlugin,
  createSkyboxPlugin,
  createDevtoolsPlugin,
} from "./plugins/index";
export type {
  BloomPluginApi,
  BloomPluginOptions,
  DevtoolsPluginApi,
  DefaultPluginApis,
  DefaultPluginsOptions,
  GpuFrameTimings,
  SkyboxPluginApi,
  SkyboxPluginOptions,
  SpotShadowPluginApi,
  SpotShadowPluginOptions,
} from "./plugins/index";
