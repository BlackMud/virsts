// HDR 线性颜色 -> ACES Filmic -> sRGB OETF -> canvas。
// 本文件独立自包含（不与其他 WGSL 文件共享 chunk）。

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

struct TonemapUniforms {
    settings: vec4<f32>, // x = bloomStrength, y = exposure
}

@group(0) @binding(0)
var hdrColor: texture_2d<f32>;
@group(0) @binding(1)
var hdrSampler: sampler;
@group(0) @binding(2)
var bloomColor: texture_2d<f32>;
@group(0) @binding(3)
var<uniform> tonemapSettings: TonemapUniforms;

// ACES Filmic 色调映射
fn wpAcesFilmic(color: vec3<f32>) -> vec3<f32> {
    let x = max(color, vec3<f32>(0.0));
    let mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
    return clamp(mapped, vec3<f32>(0.0), vec3<f32>(1.0));
}

// 线性 -> sRGB OETF
fn wpLinearToSrgb(color: vec3<f32>) -> vec3<f32> {
    let c = clamp(color, vec3<f32>(0.0), vec3<f32>(1.0));
    let low = c * 12.92;
    let high = 1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055);
    let useLow = c <= vec3<f32>(0.0031308);
    return select(high, low, useLow);
}

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>(3.0, -1.0),
        vec2<f32>(-1.0, 3.0),
    );
    var uvs = array<vec2<f32>, 3>(
        vec2<f32>(0.0, 1.0),
        vec2<f32>(2.0, 1.0),
        vec2<f32>(0.0, -1.0),
    );
    var out: VertexOutput;
    out.position = vec4<f32>(positions[vertexIndex], 0.0, 1.0);
    out.uv = uvs[vertexIndex];
    return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    let hdr = textureSample(hdrColor, hdrSampler, in.uv);
    let bloom = textureSample(bloomColor, hdrSampler, in.uv).rgb * tonemapSettings.settings.x;
    let exposed = (hdr.rgb + bloom) * tonemapSettings.settings.y;
    let mapped = wpLinearToSrgb(wpAcesFilmic(exposed));
    // 默认 clearColor.a = 1，HDR 目标内的透明混合在 alpha 上正常累积；此处保持 alpha 语义
    // 而不是强制为 1（canvas 配置为 premultiplied，主通道默认不透明清屏时最终 alpha 为 1）。
    return vec4<f32>(mapped, clamp(hdr.a, 0.0, 1.0));
}
