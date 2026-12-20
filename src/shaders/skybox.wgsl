struct SkyboxUniforms {
    invViewProjNoTranslation: mat4x4<f32>,
}

@group(0) @binding(0)
var<uniform> ubo: SkyboxUniforms;
@group(0) @binding(1)
var skySampler: sampler;
@group(0) @binding(2)
var skyCube: texture_cube<f32>;

struct VertexOutput {
    @builtin(position) clipPos: vec4<f32>,
    @location(0) worldDir: vec3<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VertexOutput {
    var pos = array<vec2<f32>, 3>(
            vec2<f32>(-1.0, -1.0),
            vec2<f32>(3.0, -1.0),
            vec2<f32>(-1.0, 3.0),
        );
    let p = pos[vid];
    var out: VertexOutput;
    out.clipPos = vec4<f32>(p.x, p.y, 1.0, 1.0);

    let unprojected = ubo.invViewProjNoTranslation * vec4<f32>(p.x, p.y, 1.0, 1.0);
    out.worldDir = unprojected.xyz / unprojected.w;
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
    // CubeMap 使用 rgba8unorm-srgb 纹理，采样结果已是线性；输出前统一做 sRGB OETF
    let color = textureSample(skyCube, skySampler, normalize(in.worldDir)).rgb;
    return vec4<f32>(wpLinearToSrgb(color), 1.0);
}
