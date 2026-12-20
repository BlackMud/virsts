struct FrameUniforms {
    viewProj: mat4x4<f32>,
    lightViewProj: mat4x4<f32>,
    cameraPosAndLightCount: vec4<f32>,
    dirLightDirAndIntensity: vec4<f32>,
    dirLightColorAndAmbient: vec4<f32>,
    spotLightCountAndFlags: vec4<f32>, // x = 聚光灯数量, y = 阴影开关 (1 开启 / 0 关闭), z = 1 / mapSize, w = 阴影深度 bias
}

struct PointLight {
    posAndIntensity: vec4<f32>,
    colorAndPad: vec4<f32>,
}

// 聚光灯
struct SpotLight {
    posAndIntensity: vec4<f32>, // xyz = 位置, w = 强度
    dirAndInnerCos: vec4<f32>, // xyz = 照射方向, w = cos(innerAngle)
    colorAndOuterCos: vec4<f32>, // rgb = 颜色, w = cos(outerAngle)
}

struct MaterialUniforms {
    baseColor: vec4<f32>,
    specularParams: vec4<f32>,
    alphaParams: vec4<f32>, // x = alphaCutoff（>0 启用 alpha test）
}

struct ObjectMatrices {
    model: mat4x4<f32>,
    normalMatrix: mat4x4<f32>,
    instanceColor: vec4<f32>,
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
    out.worldPos = worldPosition.xyz;

    let nMat3 = mat3x3<f32>(
            obj.normalMatrix[0].xyz,
            obj.normalMatrix[1].xyz,
            obj.normalMatrix[2].xyz,
        );
    out.worldNormal = nMat3 * in.normal; //顶点几何法线
    out.uv = in.uv;
    out.instanceColor = obj.instanceColor;
    return out;
}

fn calcShadow(worldPos: vec3<f32>, N: vec3<f32>, L: vec3<f32>) -> f32 {
    // 阴影开关关闭时直接返回 1.0（无阴影），不再采样上一帧遗留的阴影贴图
    if (frame.spotLightCountAndFlags.y < 0.5) {
        return 1.0;
    }
    let lightClip = frame.lightViewProj * vec4<f32>(worldPos, 1.0);
    let ndc = lightClip.xyz / lightClip.w;
    let shadowUV = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);

    // z = 1 / mapSize（随阴影贴图尺寸变化），w = 按光源深度范围归一化的 bias（随自动拟合 near/far 变化）
    let texelSize = frame.spotLightCountAndFlags.z;
    let biasScale = frame.spotLightCountAndFlags.w;
    let bias = max(biasScale * (1.0 - dot(N, L)), biasScale * 0.2);
    let currentDepth = ndc.z - bias;

    // 1. 先在无分支的统一控制流中完成 3x3 采样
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

    // 2. 采样完成后，再判断是否超出阴影贴图边界
    let outOfBounds = shadowUV.x < 0.0 || shadowUV.x > 1.0 || shadowUV.y < 0.0 || shadowUV.y > 1.0
        || ndc.z < 0.0 || ndc.z > 1.0;
    return select(shadow, 1.0, outOfBounds);
}

fn calcBlinnPhong(
    N: vec3<f32>,
    V: vec3<f32>,
    L: vec3<f32>,
    radiance: vec3<f32>,
    albedo: vec3<f32>,
    shininess: f32,
    specStrength: f32,
) -> vec3<f32> {
    let diff = max(dot(N, L), 0.0);
    if diff <= 0.0 {
        return vec3<f32>(0.0);
    }
    let H = normalize(L + V);
    let spec = pow(max(dot(N, H), 0.0), shininess) * specStrength;
    return (albedo * diff + vec3<f32>(spec)) * radiance;
}

// 本文件自包含的 ACES Filmic 色调映射
fn wpAcesFilmic(color: vec3<f32>) -> vec3<f32> {
    let x = max(color, vec3<f32>(0.0));
    let mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
    return clamp(mapped, vec3<f32>(0.0), vec3<f32>(1.0));
}

// 本文件自包含的显示变换：线性 → sRGB OETF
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

    let N = normalize(in.worldNormal);
    let V = normalize(frame.cameraPosAndLightCount.xyz - in.worldPos);
    let shininess = max(mat.specularParams.x, 1.0);
    let specStrength = mat.specularParams.y;

    let ambient = frame.dirLightColorAndAmbient.w;
    var totalLight = albedo.rgb * ambient;

    let dirL = normalize(frame.dirLightDirAndIntensity.xyz);
    let shadowFactor = calcShadow(in.worldPos, N, dirL);
    let dirRadiance = frame.dirLightColorAndAmbient.rgb * frame.dirLightDirAndIntensity.w;
    totalLight += calcBlinnPhong(N, V, dirL, dirRadiance, albedo.rgb, shininess, specStrength)
        * shadowFactor;

    // 累加动态点光源
    let lightCount = u32(frame.cameraPosAndLightCount.w);
    for(var i = 0u; i < lightCount; i = i + 1u) {
        let light = pointLights[i];
        let lightVec = light.posAndIntensity.xyz - in.worldPos;
        let dist = length(lightVec);
        let L = lightVec / max(dist, 0.0001);
        let attenuation = light.posAndIntensity.w / (1.0 + 0.08 * dist + 0.02 * dist * dist);
        let radiance = light.colorAndPad.rgb * attenuation;
        totalLight += calcBlinnPhong(N, V, L, radiance, albedo.rgb, shininess, specStrength);
    }
    // 4. 动态多聚光灯（带漫反射 + 高光亮斑）累加
    let spotCount = u32(frame.spotLightCountAndFlags.x);
    for(var i = 0u; i < spotCount; i = i + 1u) {
        let spot = spotLights[i];
        let lightVec = spot.posAndIntensity.xyz - in.worldPos;
        let dist = length(lightVec);
        let L = lightVec / max(dist, 0.0001);

        let spotDir = normalize(spot.dirAndInnerCos.xyz);
        let theta = dot(-L, spotDir);
        let coneFactor = smoothstep(spot.colorAndOuterCos.w, spot.dirAndInnerCos.w, theta);

        if coneFactor > 0.0 {
            let attenuation = spot.posAndIntensity.w / (1.0 + 0.05 * dist + 0.01 * dist * dist);
            let radiance = spot.colorAndOuterCos.rgb * attenuation * coneFactor;
            totalLight += calcBlinnPhong(N, V, L, radiance, albedo.rgb, shininess, specStrength);
        }
    }

    // 线性 HDR 光照 → ACES Filmic → sRGB OETF
    return vec4<f32>(wpLinearToSrgb(wpAcesFilmic(totalLight)), albedo.a);
}
