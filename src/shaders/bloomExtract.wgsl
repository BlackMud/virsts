// Bloom 亮部提取：HDR 场景 -> 半分辨率亮部纹理。
// 本文件独立自包含（不与其他 WGSL 文件共享 chunk）。

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

struct BloomSettings {
    params: vec4<f32>, // x = threshold
}

@group(0) @binding(0)
var sceneColor: texture_2d<f32>;
@group(0) @binding(1)
var linearSampler: sampler;
@group(0) @binding(2)
var<uniform> settings: BloomSettings;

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
    let color = textureSample(sceneColor, linearSampler, in.uv).rgb;
    let luma = dot(color, vec3<f32>(0.2126, 0.7152, 0.0722));
    let threshold = settings.params.x;
    let contribution = max(luma - threshold, 0.0) / max(luma, 0.0001);
    return vec4<f32>(color * contribution, 1.0);
}
