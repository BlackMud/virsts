// 统一共享频段 gorup(0) binding(0) uniformBuffer
// 总共68个float32 大小272字节（含主聚光灯阴影矩阵与参数）
struct FrameUniforms {
    viewProj: mat4x4<f32>, //视图投影矩阵  16 
    lightViewProj: mat4x4<f32>, //正交相机投影矩阵 16
    cameraPosAndLightCount: vec4<f32>, //相机位置和点光源数量 4
    dirLightDirAndIntensity: vec4<f32>, //平行光向量和强度 4
    dirLightColorAndAmbient: vec4<f32>, //平行光颜色和环境光亮度 4
    spotLightCountAndFlags: vec4<f32>, // x = 聚光灯数量, y = 阴影开关 (1 开启 / 0 关闭), z = 1 / mapSize, w = 阴影深度 bias
    spotLightViewProj: mat4x4<f32>, // 主聚光灯透视阴影矩阵
    spotShadowParams: vec4<f32>, // x = 聚光灯阴影开关, y = 1 / mapSize, z = 深度 bias, w 保留
}

// 点光源
struct PointLight {
    posAndIntensity: vec4<f32>, //点光源的位置和强度
    colorAndPad: vec4<f32>, //点光源的颜色
}

// 聚光灯
struct SpotLight {
    posAndIntensity: vec4<f32>, // xyz = 位置, w = 强度
    dirAndInnerCos: vec4<f32>, // xyz = 照射方向, w = cos(innerAngle)
    colorAndOuterCos: vec4<f32>, // rgb = 颜色, w = cos(outerAngle)
}

// 模型对象矩阵和实例颜色
struct ObjectMatrices {
    model: mat4x4<f32>, // 模型矩阵 
    normalMatrix: mat4x4<f32>, //法线矩阵
    instanceColor: vec4<f32>, // 材质的baseColor
    skinParams: vec4<f32>, // x = skinMatrix offset, y = joint count
}

struct MaterialUniforms {
    baseColor: vec4<f32>,
    alphaParams: vec4<f32>, // x = alphaCutoff（>0 启用 alpha test）
}

@group(0) @binding(0)
var<uniform> frame: FrameUniforms;
@group(0) @binding(1)
var<storage, read> pointLights: array<PointLight>;
@group(0) @binding(2)
var shadowMap: texture_depth_2d;
@group(0) @binding(3)
var shadowSampler: sampler_comparison;
@group(0) @binding(4)
var<storage, read> spotLights: array<SpotLight>;
@group(0) @binding(7)
var spotShadowMap: texture_depth_2d;
@group(0) @binding(8)
var spotShadowSampler: sampler_comparison;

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
    @location(0) worldPos: vec3<f32>,
    @location(1) worldNormal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    @interpolate(flat)
    @location(3) instanceColor: vec4<f32>,
}

@vertex
fn vs_main(in: VertexInput, @builtin(instance_index) instanceIdx: u32) -> VertexOutput {
    var out: VertexOutput;
    let obj = objects[instanceIdx];
    let worldPosition = obj.model * vec4<f32>(in.position, 1.0);
    out.clipPos = frame.viewProj * worldPosition;
    out.worldPos = worldPosition.xyz; // 世界顶点坐标

    // 修正法线向量，将切线空间映射到世界空间。
    // 法线向量只包含缩放和旋转信息，不包含平移，只需要3*3矩阵表示即可
    // 因为在cpu端已经做过逆转置处理了，这里只需要将ubo中normalMatrix截取左上的3*3区域重新构建一下就行
    let TBN = mat3x3<f32>(
            obj.normalMatrix[0].xyz,
            obj.normalMatrix[1].xyz,
            obj.normalMatrix[2].xyz,
        );
    out.worldNormal = TBN * in.normal; //修正还原后的法线向量，用于后续片元着色器中的光照计算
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
    let m0 = skinMatrices[offset + u32(joints.x)];
    let m1 = skinMatrices[offset + u32(joints.y)];
    let m2 = skinMatrices[offset + u32(joints.z)];
    let m3 = skinMatrices[offset + u32(joints.w)];
    let skinned = m0 * base * weights.x + m1 * base * weights.y
        + m2 * base * weights.z + m3 * base * weights.w;
    out.clipPos = frame.viewProj * skinned;
    out.worldPos = skinned.xyz;
    let skinnedNormal = (mat3x3<f32>(m0[0].xyz, m0[1].xyz, m0[2].xyz) * in.normal) * weights.x
        + (mat3x3<f32>(m1[0].xyz, m1[1].xyz, m1[2].xyz) * in.normal) * weights.y
        + (mat3x3<f32>(m2[0].xyz, m2[1].xyz, m2[2].xyz) * in.normal) * weights.z
        + (mat3x3<f32>(m3[0].xyz, m3[1].xyz, m3[2].xyz) * in.normal) * weights.w;
    out.worldNormal = skinnedNormal;
    out.uv = in.uv;
    out.instanceColor = obj.instanceColor;
    return out;
}

// 计算阴影影响因子
fn calcShadow(worldPos: vec3<f32>, N: vec3<f32>, L: vec3<f32>) -> f32 {
    // 阴影开关关闭时直接返回 1.0（无阴影），不再采样上一帧遗留的阴影贴图
    if (frame.spotLightCountAndFlags.y < 0.5) {
        return 1.0;
    }
    // 通过光源视图投影矩阵将坐标位置映射到的光源的裁剪空间
    let lightClip = frame.lightViewProj * vec4<f32>(worldPos, 1.0);

    //透视除法映射到ndc，因为正交投影 w = 1，实际上lightClip就是ndc。
    let ndc = lightClip.xyz / lightClip.w;

    let shadowUV = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5); // 计算阴影深度贴图的uv

    // z = 1 / mapSize（随阴影贴图尺寸变化），w = 按光源深度范围归一化的 bias（随自动拟合 near/far 变化）
    let texelSize = frame.spotLightCountAndFlags.z;
    let biasScale = frame.spotLightCountAndFlags.w;
    let bias = max(biasScale * (1.0 - dot(N, L)), biasScale * 0.2);
    let currentDepth = ndc.z - bias;

    var visibility = 0.0;
    for(var y = -1; y <= 1; y = y + 1) {
        for(var x = -1; x <= 1; x = x + 1) {
            let offset = vec2<f32>(f32(x), f32(y)) * texelSize;
            visibility += textureSampleCompare(
                    shadowMap,
                    shadowSampler,
                    shadowUV + offset,
                    currentDepth,
                );
        }
    }
    let shadow = visibility / 9.0;
    let outOfBounds = shadowUV.x < 0.0 || shadowUV.x > 1.0 || shadowUV.y < 0.0 || shadowUV.y > 1.0
        || ndc.z < 0.0 || ndc.z > 1.0;
    return select(shadow, 1.0, outOfBounds);
}

// 主聚光灯的透视深度阴影（3x3 PCF），只对 spotLights[0] 生效。
fn calcSpotShadow(worldPos: vec3<f32>, N: vec3<f32>, L: vec3<f32>) -> f32 {
    if (frame.spotShadowParams.x < 0.5) {
        return 1.0;
    }
    let lightClip = frame.spotLightViewProj * vec4<f32>(worldPos, 1.0);
    let ndc = lightClip.xyz / lightClip.w;
    let shadowUV = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    let texelSize = frame.spotShadowParams.y;
    let biasScale = frame.spotShadowParams.z;
    let bias = max(biasScale * (1.0 - dot(N, L)), biasScale * 0.2);
    let currentDepth = ndc.z - bias;

    var visibility = 0.0;
    for (var y = -1; y <= 1; y = y + 1) {
        for (var x = -1; x <= 1; x = x + 1) {
            let offset = vec2<f32>(f32(x), f32(y)) * texelSize;
            visibility += textureSampleCompare(
                spotShadowMap,
                spotShadowSampler,
                shadowUV + offset,
                currentDepth,
            );
        }
    }
    let shadow = visibility / 9.0;
    let outOfBounds = lightClip.w <= 0.0
        || shadowUV.x < 0.0 || shadowUV.x > 1.0
        || shadowUV.y < 0.0 || shadowUV.y > 1.0
        || ndc.z < 0.0 || ndc.z > 1.0;
    return select(shadow, 1.0, outOfBounds);
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    var albedo = mat.baseColor * in.instanceColor; //计算材质的基础底色
    if (hasBaseMap != 0u) {
        albedo = textureSample(baseMap, baseSampler, in.uv) * mat.baseColor * in.instanceColor; //获取贴图颜色
    }
    if (mat.alphaParams.x > 0.0 && albedo.a < mat.alphaParams.x) {
        discard;
    }

    //归一化法线向量
    let N = normalize(in.worldNormal);

    // 1. 环境光
    let ambient = frame.dirLightColorAndAmbient.w;
    var totalLight = albedo.rgb * ambient;

    // 2. 平行光漫反射（带 3x3 PCF 实时阴影）
    let dirL = normalize(frame.dirLightDirAndIntensity.xyz);
    let shadowFactor = calcShadow(in.worldPos, N, dirL);
    let dirDiff = max(dot(N, dirL), 0.0);
    totalLight += albedo.rgb * frame.dirLightColorAndAmbient.rgb * frame.dirLightDirAndIntensity.w
        * dirDiff * shadowFactor;

    // 3. 多点光源漫反射累加
    let lightCount = u32(frame.cameraPosAndLightCount.w);
    for(var i = 0u; i < lightCount; i = i + 1u) {
        let light = pointLights[i];
        let lightVec = light.posAndIntensity.xyz - in.worldPos;
        let dist = length(lightVec);
        let L = lightVec / max(dist, 0.0001);
        let diff = max(dot(N, L), 0.0);
        let attenuation = light.posAndIntensity.w / (1.0 + 0.08 * dist + 0.02 * dist * dist);
        totalLight += albedo.rgb * light.colorAndPad.rgb * diff * attenuation;
    }

    // 4. 动态多聚光灯漫反射累加
    let spotCount = u32(frame.spotLightCountAndFlags.x);
    for(var i = 0u; i < spotCount; i = i + 1u) {
        let spot = spotLights[i];
        let lightVec = spot.posAndIntensity.xyz - in.worldPos;
        let dist = length(lightVec);
        let L = lightVec / max(dist, 0.0001);

        let spotDir = normalize(spot.dirAndInnerCos.xyz);
        let theta = dot(-L, spotDir);
        let coneFactor = smoothstep(spot.colorAndOuterCos.w, spot.dirAndInnerCos.w, theta);
        let spotShadow = calcSpotShadow(in.worldPos, N, L);

        if coneFactor > 0.0 {
            let diff = max(dot(N, L), 0.0);
            let attenuation = spot.posAndIntensity.w / (1.0 + 0.05 * dist + 0.01 * dist * dist);
            let radiance = spot.colorAndOuterCos.rgb * attenuation * coneFactor;
            let shadowMask = select(1.0, spotShadow, i == 0u);
            totalLight += albedo.rgb * radiance * diff * shadowMask;
        }
    }

    // 线性 HDR 光照直接交给 TonemapPass（统一 ACES Filmic → sRGB OETF）
    return vec4<f32>(totalLight, albedo.a);
}
