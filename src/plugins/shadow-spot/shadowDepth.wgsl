struct ShadowFrame {
    lightViewProj: mat4x4<f32>,
}

struct ObjectMatrices {
    model: mat4x4<f32>,
    normalMatrix: mat4x4<f32>,
    instanceColor: vec4<f32>,
    skinParams: vec4<f32>, // x = skinMatrix offset, y = joint count
}

@group(0) @binding(0)
var<uniform> shadowFrame: ShadowFrame;
@group(1) @binding(0)
var<storage, read> objects: array<ObjectMatrices>;
@group(2) @binding(0)
var<storage, read> skinMatrices: array<mat4x4<f32>>;

@vertex
fn vs_main(
    @location(0) position: vec3<f32>,
    @builtin(instance_index) instanceIdx: u32,
) -> @builtin(position) vec4<f32> {
    let model = objects[instanceIdx].model;
    return shadowFrame.lightViewProj * model * vec4<f32>(position, 1.0);
}

@vertex
fn vs_skinned(
    @location(0) position: vec3<f32>,
    @location(4) joints: vec4<f32>,
    @location(5) weights: vec4<f32>,
    @builtin(instance_index) instanceIdx: u32,
) -> @builtin(position) vec4<f32> {
    let obj = objects[instanceIdx];
    let offset = u32(obj.skinParams.x);
    let base = vec4<f32>(position, 1.0);
    let skinned = skinMatrices[offset + u32(joints.x)] * base * weights.x
        + skinMatrices[offset + u32(joints.y)] * base * weights.y
        + skinMatrices[offset + u32(joints.z)] * base * weights.z
        + skinMatrices[offset + u32(joints.w)] * base * weights.w;
    return shadowFrame.lightViewProj * skinned;
}
