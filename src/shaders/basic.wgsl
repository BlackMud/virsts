struct FrameUniforms {
    viewProj: mat4x4<f32>,
}

struct MaterialUniforms {
    baseColor: vec4<f32>,
    alphaParams: vec4<f32>, // x = alphaCutoff（>0 启用 alpha test）
}

struct ObjectMatrices {
    model: mat4x4<f32>,
    normalMatrix: mat4x4<f32>,
    instanceColor: vec4<f32>,
    skinParams: vec4<f32>, // x = skinMatrix offset, y = joint count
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
@group(3) @binding(0)
var<storage, read> skinMatrices: array<mat4x4<f32>>;

// 编译期特化：无 baseMap 时跳过纹理采样（等价于 1×1 白色兜底采样）
override hasBaseMap: u32 = 1u;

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

@vertex
fn vs_skinned(
    in: VertexInput,
    @location(4) joints: vec4<f32>,
    @location(5) weights: vec4<f32>,
    @builtin(instance_index) instanceIdx: u32,
) -> VertexOutput {
    var out: VertexOutput;
    let obj = objects[instanceIdx];
    let offset = u32(obj.skinParams.x);
    let base = vec4<f32>(in.position, 1.0);
    let skinned = skinMatrices[offset + u32(joints.x)] * base * weights.x
        + skinMatrices[offset + u32(joints.y)] * base * weights.y
        + skinMatrices[offset + u32(joints.z)] * base * weights.z
        + skinMatrices[offset + u32(joints.w)] * base * weights.w;
    out.clipPos = frame.viewProj * skinned;
    out.uv = in.uv;
    out.instanceColor = obj.instanceColor;
    return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    var albedo = mat.baseColor * in.instanceColor;
    if (hasBaseMap != 0u) {
        albedo = textureSample(baseMap, baseSampler, in.uv) * mat.baseColor * in.instanceColor;
    }
    if (mat.alphaParams.x > 0.0 && albedo.a < mat.alphaParams.x) {
        discard;
    }
    // baseColor 贴图以 sRGB 格式采样（已解码为线性）；输出线性 HDR 交给 TonemapPass
    return vec4<f32>(albedo.rgb, albedo.a);
}
