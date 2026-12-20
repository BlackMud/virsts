// Bloom 可分离 9-tap Gaussian 模糊（水平 / 垂直方向由 uniform 的 xy 步长控制）。
// 本文件独立自包含（不与其他 WGSL 文件共享 chunk）。

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

struct BlurSettings {
    params: vec4<f32>, // xy = 每 tap 的 UV 步长
}

@group(0) @binding(0)
var sourceColor: texture_2d<f32>;
@group(0) @binding(1)
var linearSampler: sampler;
@group(0) @binding(2)
var<uniform> settings: BlurSettings;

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
    let step = settings.params.xy;
    var weights = array<f32, 9>(
        0.0162162162,
        0.0540540541,
        0.1216216216,
        0.1945945946,
        0.2270270270,
        0.1945945946,
        0.1216216216,
        0.0540540541,
        0.0162162162,
    );
    var color = vec3<f32>(0.0);
    for (var i = 0; i < 9; i = i + 1) {
        let offset = f32(i - 4) * step;
        color += textureSample(sourceColor, linearSampler, in.uv + offset).rgb * weights[i];
    }
    return vec4<f32>(color, 1.0);
}
