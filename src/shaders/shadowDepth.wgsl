struct ShadowFrame {
    lightViewProj: mat4x4<f32>,
}

struct ObjectMatrices {
    model: mat4x4<f32>,
    normalMatrix: mat4x4<f32>,
    instanceColor: vec4<f32>,
}

@group(0) @binding(0)
var<uniform> shadowFrame: ShadowFrame;
@group(1) @binding(0)
var<storage, read> objects: array<ObjectMatrices>;

@vertex
fn vs_main(
    @location(0) position: vec3<f32>,
    @builtin(instance_index) instanceIdx: u32,
) -> @builtin(position) vec4<f32> {
    let model = objects[instanceIdx].model;
    return shadowFrame.lightViewProj * model * vec4<f32>(position, 1.0);
}
