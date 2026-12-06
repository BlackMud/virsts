export const cubeShaderCode = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,
};

struct ObjectUniforms {
  model: mat4x4<f32>,
};

// @group(0): 全局相机矩阵
@group(0) @binding(0) var<uniform> frame: FrameUniforms;

// @group(1): 材质贴图与采样器
@group(1) @binding(0) var texSampler: sampler;
@group(1) @binding(1) var baseColorTex: texture_2d<f32>;

// @group(2): 动态偏移的物体模型矩阵
@group(2) @binding(0) var<uniform> obj: ObjectUniforms;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) uv: vec2<f32>,
};

struct VertexOutput {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  // 裁剪空间坐标 = ViewProj * Model * vec4(pos, 1.0)
  out.clipPos = frame.viewProj * obj.model * vec4<f32>(in.position, 1.0);
  out.uv = in.uv;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  return textureSample(baseColorTex, texSampler, in.uv);
}
`;
