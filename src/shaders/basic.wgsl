struct FrameUniforms {
    viewProj: mat4x4<f32>,
}

struct MaterialUniforms {
    baseColor: vec4<f32>,
}

struct ObjectMatrices {
    model: mat4x4<f32>,
    normalMatrix: mat4x4<f32>,
    instanceColor: vec4<f32>,
}

@group(0) @binding(0)
var<uniform> frame: FrameUniforms;

@group(1) @binding(0)
var<uniform> mat: MaterialUniforms;
@group(1) @binding(1)
var baseSampler: sampler;
@group(1) @binding(2)
var baseMap: texture_2d<f32>;

@group(2) @binding(0)
var<storage, read> objects: array<ObjectMatrices>;

struct VertexInput {
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
}

struct VertexOutput {
    @builtin(position) clipPos: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @interpolate(flat)
    @location(3) instanceColor: vec4<f32>,
}

@vertex
fn vs_main(in: VertexInput, @builtin(instance_index) instanceIdx: u32) -> VertexOutput {
    var out: VertexOutput;
    let obj = objects[instanceIdx];
    out.clipPos = frame.viewProj * obj.model * vec4<f32>(in.position, 1.0);
    out.uv = in.uv;
    out.instanceColor = obj.instanceColor;
    return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    let texColor = textureSample(baseMap, baseSampler, in.uv);
    return texColor * mat.baseColor * in.instanceColor;
}
