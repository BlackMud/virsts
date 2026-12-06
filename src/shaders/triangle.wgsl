// 通过uniforms向着色器传递颜色，缩放，移动位置
// struct InpuStruct {
//     color: vec4f,
//     scale: vec2f,
//     offset: vec2f,
// }

// 顶过顶点缓冲区传送位置
struct Vertex {
    @location(0) pos: vec2f, //位置
    @location(1) color: vec4f, //颜色
    // @location(2) scale: vec2f, //缩放
    // @location(3) offset: vec2f, //偏移
}

// @group(0) @binding(0)
// var<uniform> inputStruct: InpuStruct;
struct VsOut {
    @builtin(position) cli_pos: vec4f,
    @location(0) color: vec4f,
}

@vertex
fn vs_uniforms(vert: Vertex) -> VsOut {
    var out: VsOut;
    // out.cli_pos = vec4f(vert.pos * vert.scale + vert.offset, 0.0, 1.0);
    out.cli_pos = vec4f(vert.pos, 0.0, 1.0);
    out.color = vert.color;
    return out;
}
@fragment
fn fs_uniforms(@location(0) color: vec4f) -> @location(0) vec4f {
    return color;
}
