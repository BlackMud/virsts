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

// 本文件自包含的显示变换：线性 → sRGB OETF（不与其他 WGSL 文件共享）
fn wpLinearToSrgb(color: vec3<f32>) -> vec3<f32> {
    let c = clamp(color, vec3<f32>(0.0), vec3<f32>(1.0));
    let low = c * 12.92;
    let high = 1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055);
    let useLow = c <= vec3<f32>(0.0031308);
    return select(high, low, useLow);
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
    // baseColor 贴图以 sRGB 格式采样（已解码为线性）；unlit 只做输出 sRGB 编码
    return vec4<f32>(wpLinearToSrgb(albedo.rgb), albedo.a);
}
