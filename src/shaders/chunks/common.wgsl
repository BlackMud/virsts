struct FrameUniforms {
    viewProj: mat4x4<f32>,
    lightViewProj: mat4x4<f32>,
    cameraPosAndLightCount: vec4<f32>,
    dirLightDirAndIntensity: vec4<f32>,
    dirLightColorAndAmbient: vec4<f32>,
}

struct PointLight {
    posAndIntensity: vec4<f32>,
    colorAndPad: vec4<f32>,
}

struct ObjectMatrices {
    model: mat4x4<f32>,
    normalMatrix: mat4x4<f32>,
}

@group(0) @binding(0)
var<uniform> frame: FrameUniforms;
@group(0) @binding(1)
var<storage, read> pointLights: array<PointLight>;
@group(0) @binding(2)
var shadowMap: texture_depth_2d;
@group(0) @binding(3)
var shadowSampler: sampler_comparison;

@group(2) @binding(0)
var<storage, read> objects: array<ObjectMatrices>;
