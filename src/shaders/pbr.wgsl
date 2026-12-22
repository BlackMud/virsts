struct FrameUniforms {
    viewProj: mat4x4<f32>,
    lightViewProj: mat4x4<f32>,
    cameraPosAndLightCount: vec4<f32>,
    dirLightDirAndIntensity: vec4<f32>, //平行光强度
    dirLightColorAndAmbient: vec4<f32>, //环境光
    spotLightCountAndFlags: vec4<f32>, // x = 聚光灯数量, y = 阴影开关 (1 开启 / 0 关闭), z = 1 / mapSize, w = 阴影深度 bias
    spotLightViewProj: mat4x4<f32>, // 主聚光灯透视阴影矩阵
    spotShadowParams: vec4<f32>, // x = 聚光灯阴影开关, y = 1 / mapSize, z = 深度 bias, w 保留
}

// 点光源
struct PointLight {
    posAndIntensity: vec4<f32>,
    colorAndPad: vec4<f32>,
}

// 物体模型和法线矩阵
struct ObjectMatrices {
    model: mat4x4<f32>,
    normalMatrix: mat4x4<f32>,
    instanceColor: vec4<f32>,
    skinParams: vec4<f32>, // x = skinMatrix offset, y = joint count
}

// 聚光灯
struct SpotLight {
    posAndIntensity: vec4<f32>, // xyz = 位置, w = 强度
    dirAndInnerCos: vec4<f32>, // xyz = 照射方向, w = cos(innerAngle)
    colorAndOuterCos: vec4<f32>, // rgb = 颜色, w = cos(outerAngle)
}

struct PBRUniforms {
    baseColor: vec4<f32>,
    pbrFactors: vec4<
        f32,
    >, // x = metallicFactor, y = roughnessFactor, z = normalScale, w = occlusionStrength
    emissiveFactor: vec4<f32>, // xyz = emissiveFactor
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

@group(0) @binding(5)
var envMap: texture_cube<f32>;
@group(0) @binding(6)
var envSampler: sampler;
@group(0) @binding(7)
var spotShadowMap: texture_depth_2d;
@group(0) @binding(8)
var spotShadowSampler: sampler_comparison;

@group(1) @binding(0)
var<uniform> mat: PBRUniforms;
@group(1) @binding(1)
var baseSampler: sampler;
@group(1) @binding(2)
var baseMap: texture_2d<f32>;
@group(1) @binding(3)
var metallicRoughnessMap: texture_2d<f32>;
@group(1) @binding(4)
var normalMap: texture_2d<f32>; // 法线贴图
@group(1) @binding(5)
var emissiveMap: texture_2d<f32>;
@group(1) @binding(6)
var occlusionMap: texture_2d<f32>;
@group(1) @binding(7)
var metallicRoughnessSampler: sampler;
@group(1) @binding(8)
var normalSampler: sampler;
@group(1) @binding(9)
var emissiveSampler: sampler;
@group(1) @binding(10)
var occlusionSampler: sampler;

@group(2) @binding(0)
var<storage, read> objects: array<ObjectMatrices>;
@group(3) @binding(0)
var<storage, read> skinMatrices: array<mat4x4<f32>>;

// 编译期特化：由 Material.getPipelineConstants() -> PipelineCache.fragmentConstants 传入
override hasBaseMap: u32 = 1u;
override hasMetallicRoughnessMap: u32 = 1u;
override hasNormalMap: u32 = 1u;
override hasEmissiveMap: u32 = 1u;
override hasOcclusionMap: u32 = 1u;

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

const PI: f32 = 3.14159265359;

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
    out.worldNormal = nMat3 * in.normal;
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

// 免切线顶点属性的 Cotangent Frame TBN 法线扰动（支持所有模型）
fn perturbNormal(N: vec3<f32>, worldPos: vec3<f32>, uv: vec2<f32>, normalScale: f32) -> vec3<f32> {
    // 从法线贴图中采样并解码得到法线向量
    let mapN = textureSample(normalMap, normalSampler, uv).xyz * 2.0 - 1.0;
    let scaledN = normalize(vec3<f32>(mapN.xy * normalScale, mapN.z));

    let dp1 = dpdx(worldPos);
    let dp2 = dpdy(worldPos);
    let duv1 = dpdx(uv);
    let duv2 = dpdy(uv);

    let dp2perp = cross(dp2, N);
    let dp1perp = cross(N, dp1);
    let T = dp2perp * duv1.x + dp1perp * duv2.x;
    let B = dp2perp * duv1.y + dp1perp * duv2.y;

    let maxLen = max(dot(T, T), dot(B, B));
    if maxLen <= 1e-8 {
        return N;
    }
    let invMax = inverseSqrt(maxLen);
    let TBN = mat3x3<f32>(
            T * invMax,
            B * invMax,
            N,
        );
    return normalize(TBN * scaledN);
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

// Cook-Torrance PBR 核心三项：GGX 法线分布、Smith 几何遮蔽、Schlick 菲涅尔
fn distributionGGX(N: vec3<f32>, H: vec3<f32>, roughness: f32) -> f32 {
    let a = roughness * roughness;
    let a2 = a * a;
    let NdotH = max(dot(N, H), 0.0);
    let NdotH2 = NdotH * NdotH;
    let denom = (NdotH2 * (a2 - 1.0) + 1.0);
    return a2 / max(PI * denom * denom, 0.00001);
}

fn geometrySchlickGGX(NdotV: f32, roughness: f32) -> f32 {
    let r = roughness + 1.0;
    let k = (r * r) / 8.0;
    return NdotV / (NdotV * (1.0 - k) + k);
}

fn geometrySmith(N: vec3<f32>, V: vec3<f32>, L: vec3<f32>, roughness: f32) -> f32 {
    let NdotV = max(dot(N, V), 0.0);
    let NdotL = max(dot(N, L), 0.0);
    return geometrySchlickGGX(NdotV, roughness) * geometrySchlickGGX(NdotL, roughness);
}

fn fresnelSchlick(cosTheta: f32, F0: vec3<f32>) -> vec3<f32> {
    return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

fn evaluatePBR(
    N: vec3<f32>,
    V: vec3<f32>,
    L: vec3<f32>,
    radiance: vec3<f32>,
    albedo: vec3<f32>,
    metallic: f32,
    roughness: f32,
    F0: vec3<f32>,
) -> vec3<f32> {
    let NdotL = max(dot(N, L), 0.0);
    if NdotL <= 0.0 {
        return vec3<f32>(0.0);
    }

    let H = normalize(V + L);
    let NDF = distributionGGX(N, H, roughness);
    let G = geometrySmith(N, V, L, roughness);
    let F = fresnelSchlick(max(dot(H, V), 0.0), F0);

    let numerator = NDF * G * F;
    let denominator = 4.0 * max(dot(N, V), 0.0) * NdotL + 0.0001;
    let specular = numerator / denominator;

    // 能量守恒：镜面反射比例 F 越高，漫反射比例 kD 越低；纯金属无漫反射
    let kS = F;
    let kD = (vec3<f32>(1.0) - kS) * (1.0 - metallic);

    return (kD * albedo / PI + specular) * radiance * NdotL;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    var baseSample = mat.baseColor * in.instanceColor;
    if (hasBaseMap != 0u) {
        baseSample = textureSample(baseMap, baseSampler, in.uv) * mat.baseColor * in.instanceColor;
    }
    let albedo = baseSample.rgb; //基础底色
    if (mat.alphaParams.x > 0.0 && baseSample.a < mat.alphaParams.x) {
        discard;
    }

    // glTF 规范：G 通道为粗糙度，B 通道为金属度
    var roughness = clamp(mat.pbrFactors.y, 0.04, 1.0);
    var metallic = clamp(mat.pbrFactors.x, 0.0, 1.0);
    if (hasMetallicRoughnessMap != 0u) {
        let mrSample = textureSample(metallicRoughnessMap, metallicRoughnessSampler, in.uv);
        roughness = clamp(mrSample.g * mat.pbrFactors.y, 0.04, 1.0);
        metallic = clamp(mrSample.b * mat.pbrFactors.x, 0.0, 1.0);
    }

    // 应用法线凹凸贴图
    let geomN = normalize(in.worldNormal);
    var N = geomN;
    if (hasNormalMap != 0u) {
        N = perturbNormal(geomN, in.worldPos, in.uv, mat.pbrFactors.z);
    }
    let V = normalize(frame.cameraPosAndLightCount.xyz - in.worldPos);

    // 基础反射率 F0（非金属默认 0.04，金属直接使用自身反照率颜色）
    let F0 = mix(vec3<f32>(0.04), albedo, metallic);

    // 1. 环境光与环境高光模拟（模拟天光半球反射，避免金属在暗处死黑）
    // let ambientIntensity = frame.dirLightColorAndAmbient.w;
    // let F_ambient = fresnelSchlick(max(dot(N, V), 0.0), F0);
    // let ambientDiffuse = (1.0 - metallic) * albedo * ambientIntensity;
    // let ambientSpecular = F_ambient * (1.0 - roughness * 0.7) * ambientIntensity * 1.5;
    // var Lo = ambientDiffuse + ambientSpecular;

    // 环境遮蔽：R 通道为遮蔽值，1 表示无遮蔽；只作用于环境光 / IBL，不影响直接光
    var occlusion = 1.0;
    if (hasOcclusionMap != 0u) {
        occlusion = mix(
            1.0,
            textureSample(occlusionMap, occlusionSampler, in.uv).r,
            mat.pbrFactors.w,
        );
    }

    // 1. 基于立方体天空盒的 IBL 环境光照（漫反射采最高模糊层，镜面反射按 roughness 采样对应 Mipmap！）
    let NdotV = max(dot(N, V), 0.0);
    let F_ibl = F0
        + (max(vec3<f32>(1.0 - roughness), F0) - F0) * pow(clamp(1.0 - NdotV, 0.0, 1.0), 5.0);
    let kS_ibl = F_ibl;
    let kD_ibl = (1.0 - kS_ibl) * (1.0 - metallic);

    let maxMip = f32(textureNumLevels(envMap) - 1u);
    // 漫反射环境光：沿法线 N 采样最模糊的最高级 Mipmap
    let irradiance = textureSampleLevel(envMap, envSampler, N, maxMip).rgb;
    let diffuseIBL = kD_ibl * irradiance * albedo;

    // 镜面环境反射：沿反射向量 R = reflect(-V, N) 采样，越粗糙采样越模糊的 Mipmap
    let R = reflect(-V, N);
    let prefilteredColor = textureSampleLevel(envMap, envSampler, R, roughness * maxMip).rgb;
    // 近似环境 BRDF 增益因子（随掠射角增强边缘菲涅尔反光）
    let envBRDF = clamp(1.0 - roughness * 0.65, 0.15, 1.0);
    let specularIBL = prefilteredColor * (F_ibl * envBRDF);

    // 乘以环境光总调节系数（默认建议设为 0.8 ~ 1.0 以展现完整天空反射）
    let envStrength = max(frame.dirLightColorAndAmbient.w * 4.0, 0.35);
    var Lo = (diffuseIBL + specularIBL) * envStrength * occlusion;

    // 2. 平行光贡献（带 3x3 PCF 实时阴影）
    let dirL = normalize(frame.dirLightDirAndIntensity.xyz);
    let shadowFactor = calcShadow(in.worldPos, geomN, dirL);
    let dirRadiance = frame.dirLightColorAndAmbient.rgb * frame.dirLightDirAndIntensity.w;
    Lo += evaluatePBR(N, V, dirL, dirRadiance, albedo, metallic, roughness, F0) * shadowFactor;

    // 3. 动态多点光源循环贡献
    let lightCount = u32(frame.cameraPosAndLightCount.w);
    for(var i = 0u; i < lightCount; i = i + 1u) {
        let light = pointLights[i];
        let lightVec = light.posAndIntensity.xyz - in.worldPos;
        let dist = length(lightVec);
        let L = lightVec / max(dist, 0.0001);
        let attenuation = light.posAndIntensity.w / (1.0 + 0.08 * dist + 0.02 * dist * dist);
        let radiance = light.colorAndPad.rgb * attenuation;
        Lo += evaluatePBR(N, V, L, radiance, albedo, metallic, roughness, F0);
    }

    // 3.5 动态多聚光灯（手电筒/探照灯光锥）循环贡献
    let spotCount = u32(frame.spotLightCountAndFlags.x);
    for(var i = 0u; i < spotCount; i = i + 1u) {
        let spot = spotLights[i];
        let lightVec = spot.posAndIntensity.xyz - in.worldPos;
        let dist = length(lightVec);
        let L = lightVec / max(dist, 0.0001);

        // 计算当前像素方向 (-L) 与聚光灯中心朝向的夹角余弦，并做内外角平滑过渡
        let spotDir = normalize(spot.dirAndInnerCos.xyz);
        let theta = dot(-L, spotDir);
        let coneFactor = smoothstep(spot.colorAndOuterCos.w, spot.dirAndInnerCos.w, theta);
        let spotShadow = calcSpotShadow(in.worldPos, N, L);

        if coneFactor > 0.0 {
            let attenuation = spot.posAndIntensity.w / (1.0 + 0.05 * dist + 0.01 * dist * dist);
            let radiance = spot.colorAndOuterCos.rgb * attenuation * coneFactor;
            let shadowMask = select(1.0, spotShadow, i == 0u);
            Lo += evaluatePBR(N, V, L, radiance, albedo, metallic, roughness, F0) * shadowMask;
        }
    }

    // 4. 自发光贴图累加
    var emissive = mat.emissiveFactor.xyz;
    if (hasEmissiveMap != 0u) {
        emissive = textureSample(emissiveMap, emissiveSampler, in.uv).rgb * mat.emissiveFactor.xyz;
    }
    var finalColor = Lo + emissive;

    // 线性 HDR 光照直接交给 TonemapPass（统一 ACES Filmic → sRGB OETF）
    return vec4<f32>(finalColor, baseSample.a);
}
