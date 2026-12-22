import { quat, mat4 } from "wgpu-matrix";
import { Texture2D } from "../core/Texture";
import { Node3D } from "../scene/Node3D";
import { Geometry } from "../scene/Geometry";
import { BasicMaterial, Material, PBRMaterial } from "../scene/Material";
import type { MaterialFactory } from "../scene/MaterialFactory";
import { Mesh } from "../scene/Mesh";
import { Skeleton } from "../scene/Skeleton";
import {
  quaternionToEulerYXZ,
  type AnimationChannel,
  type AnimationClip,
  type AnimationInterpolation,
  type AnimationPath,
} from "../animation/Animation";

/** 标准的glb文件 物理二进制结构严格由以下 3 个部分 首尾相连组成（全部采用小端序 Little-Endian）：
┌────────────────────────────────────────────────────────────────┐
│ 1. 文件头 Header（固定 12 字节）                                 │
│    • magic (4B): 0x46546C67（ASCII 字符 "glTF"）                │
│    • version (4B): 2（代表 glTF 2.0 版本）                      │
│    • length (4B): 整个 .glb 文件的总字节大小                     │
├────────────────────────────────────────────────────────────────┤
│ 2. 数据块 0：JSON 描述块（目录说明书）                           │
│    • chunkLength (4B) + chunkType(4B): 0x4E4F534A ("JSON")    │
│    • chunkData: UTF-8 JSON 字符串（不足 4 字节对齐用空格补齐）   │
├────────────────────────────────────────────────────────────────┤
│ 3. 数据块 1：BIN 二进制数据块（原始字节仓库）                     │
│    • chunkLength (4B) + chunkType(4B): 0x004E4942 ("BIN")      │
│    • chunkData: 顶点坐标、法线、UV、索引、PNG/JPG 贴图原始字节流  │
└────────────────────────────────────────────────────────────────┘
 
glTF 2.0 规范直接沿用的 OpenGL / WebGL 数据类型枚举常量
用来告诉解析器：“二进制 buffer 里的单个数字占几个字节（Byte）、是什么数据类型”。
________________________________________________________________________________________________________________________________
|常量代号   |	十六进制  |    对应的 OpenGL / WebGL 名称   |占几个字节|	对应的JS TypedArray类型	|     常见用途                      |
|__________|__________|_________________________________|_________|_________________________|__________________________________|
|5120	     |0x1400	  |BYTE（有符号8位整数）	           |  1 字节  |   Int8Array   	        |  压缩法线或权重                   | 
|__________|__________|________________________________|__________|_________________________|__________________________________|
|5121	     |0x1401	  |UNSIGNED_BYTE（无符号8 位整数）	 |  1 字节	|   Uint8Array	          |  顶点颜色、骨骼编号、超小索引      |
|__________|__________|_________________________________|_________|_________________________|__________________________________|
|5122	     |0x1402	  |SHORT（有符号 16 位整数）	       |  2 字节	|   Int16Array	          |  量化压缩坐标                     |
|__________|__________|_________________________________|_________|_________________________|__________________________________|
|5123	     |0x1403	  |UNSIGNED_SHORT（无符号 16 位整数）|  2 字节	|   Uint16Array	          |  最常用的三角形索引 (indices)     |
|__________|__________|_________________________________|_________|_________________________|__________________________________|
|5125	     |0x1405	  |UNSIGNED_INT（无符号 32 位整数）	 |  4 字节	|   Uint32Array	          | 超大模型（顶点数 > 65535）的索引   |
|__________|__________|_________________________________|_________|_________________________|__________________________________|
|5126	     |0x1406	  |FLOAT（32位单精度浮点数           |  4 字节  |   Float32Array	        |  顶点位置、法线、UV、变换矩阵      |
|__________|__________|_________________________________|_________|_________________________|__________________________________|
*/

export interface GLTFMaterialContext {
  name: string;
  color: [number, number, number, number];
  map: Texture2D | null;
  metallic: number;
  roughness: number;
  metallicRoughnessMap: Texture2D | null;
  normalMap: Texture2D | null;
  normalScale: number;
  emissiveMap: Texture2D | null;
  emissiveColor: [number, number, number];
  occlusionMap: Texture2D | null;
  occlusionStrength: number;
  unlit: boolean;
  doubleSided: boolean;
  transparent: boolean;
  /** glTF alphaMode=MASK 的 alphaCutoff（0 表示未启用 alpha test） */
  alphaCutoff: number;
}

// 允许外部传入自定义材质创建函数；如果不传则使用内置智能匹配
export type GLTFMaterialFactory = MaterialFactory<GLTFMaterialContext>;

interface GLTFJson {
  scene?: number;
  // 场景
  scenes?: Array<{ nodes?: number[] }>;

  // Node3D空间节点
  nodes?: Array<{
    name?: string;
    children?: number[];
    mesh?: number;
    translation?: [number, number, number];
    rotation?: [number, number, number, number];
    scale?: [number, number, number];
    matrix?: number[];
    /** glTF skin 索引（只有带 mesh 的节点有意义） */
    skin?: number;
  }>;

  // 蒙皮
  skins?: Array<{
    name?: string;
    joints: number[];
    inverseBindMatrices?: number;
    skeleton?: number;
  }>;

  // 关键帧动画
  animations?: Array<{
    name?: string;
    channels: Array<{
      sampler: number;
      target: { node?: number; path: string };
    }>;
    samplers: Array<{
      input: number;
      output: number;
      interpolation?: string;
    }>;
  }>;

  // 网格模型
  meshes?: Array<{
    name?: string;
    primitives: Array<{
      attributes: Record<string, number>;
      indices?: number;
      material?: number;
    }>;
  }>;

  // 材质
  // materials?: Array<{
  //   name?: string;
  //   doubleSided?: boolean;
  //   alphaMode?: "OPAQUE" | "MASK" | "BLEND";
  //   extensions?: Record<string, unknown>;
  //   pbrMetallicRoughness?: {
  //     baseColorFactor?: [number, number, number, number];
  //     baseColorTexture?: { index: number };
  //     metallicFactor?: number;
  //     roughnessFactor?: number;
  //   };
  // }>;
  materials?: Array<{
    name?: string;
    doubleSided?: boolean;
    alphaMode?: "OPAQUE" | "MASK" | "BLEND";
    alphaCutoff?: number;
    extensions?: Record<string, unknown>;
    emissiveFactor?: [number, number, number];
    emissiveTexture?: { index: number };
    normalTexture?: { index: number; scale?: number };
    occlusionTexture?: { index: number; strength?: number };
    pbrMetallicRoughness?: {
      baseColorFactor?: [number, number, number, number];
      baseColorTexture?: { index: number };
      metallicFactor?: number;
      roughnessFactor?: number;
      metallicRoughnessTexture?: { index: number };
    };
  }>;

  // 纹理缓冲区
  textures?: Array<{ source?: number; sampler?: number }>;
  samplers?: Array<{
    name?: string;
    magFilter?: number;
    minFilter?: number;
    wrapS?: number;
    wrapT?: number;
  }>;

  // 贴图
  images?: Array<{
    bufferView?: number;
    mimeType?: string;
    uri?: string;
  }>;

  // 访问器
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    normalized?: boolean;
    count: number;
    type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT2" | "MAT3" | "MAT4";
    sparse?: {
      count: number;
      indices: {
        bufferView: number;
        byteOffset?: number;
        componentType: number;
      };
      values: {
        bufferView: number;
        byteOffset?: number;
      };
    };
  }>;

  // 缓冲区视图
  bufferViews?: Array<{
    buffer: number;
    byteOffset?: number;
    byteLength: number;
    byteStride?: number;
  }>;
}

const COMPONENT_SIZE: Record<number, number> = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};

const TYPE_COUNT: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

/**
 * 按 glTF 2.0 规则读取一个 accessor 组件：
 * - 整数类型按 little-endian 读取；
 * - normalized=true 时按规范归一化（BYTE / SHORT 的负值钳制到 -1.0）；
 * - 未归一化的整数直接返回数值本身。
 */
function readAccessorComponent(
  dataView: DataView,
  byteOffset: number,
  componentType: number,
  normalized: boolean,
): number {
  switch (componentType) {
    case 5120: {
      // BYTE
      const value = dataView.getInt8(byteOffset);
      return normalized ? Math.max(value / 127.0, -1.0) : value;
    }
    case 5121: {
      // UNSIGNED_BYTE
      const value = dataView.getUint8(byteOffset);
      return normalized ? value / 255.0 : value;
    }
    case 5122: {
      // SHORT
      const value = dataView.getInt16(byteOffset, true);
      return normalized ? Math.max(value / 32767.0, -1.0) : value;
    }
    case 5123: {
      // UNSIGNED_SHORT
      const value = dataView.getUint16(byteOffset, true);
      return normalized ? value / 65535.0 : value;
    }
    case 5125:
      // UNSIGNED_INT
      return dataView.getUint32(byteOffset, true);
    case 5126:
      // FLOAT
      return dataView.getFloat32(byteOffset, true);
    default:
      throw new Error(`不支持的 accessor componentType: ${componentType}`);
  }
}

export class GLTFLoader {
  private readonly device: GPUDevice;
  private readonly animationsByRoot = new WeakMap<Node3D, AnimationClip[]>();

  constructor(device: GPUDevice) {
    this.device = device;
  }

  /**
   * 1. 加载 GLB 文件并解析为 Node3D 场景
   *
   * @param url GLB 文件 URL  
   * @returns Promise<Node3D> 解析后的场景根节点
   */
  public async load(
    url: string,
    materialFactory?: GLTFMaterialFactory,
  ): Promise<Node3D> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`加载 GLB 失败 (${response.status}): ${url}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return this.parseGLB(arrayBuffer, materialFactory, url);
  }

  /** 读取上一次 load/parseGLB 返回的根节点所携带的关键帧动画（无动画时返回空数组）。 */
  public getAnimations(root: Node3D): AnimationClip[] {
    return this.animationsByRoot.get(root) ?? [];
  }

  /**
   * 解析 GLB 文件的 ArrayBuffer 并构建 Node3D 场景
   * @param buffer - GLB 文件的 ArrayBuffer
   * @param materialFactory - 可选自定义材质工厂
   * @param baseUrl - 可选 GLB 所在 URL，用于解析 image.uri 的相对路径
   * @throws 如果 GLB 文件无效或缺少必要的数据块
   */
  public async parseGLB(
    buffer: ArrayBuffer,
    materialFactory?: GLTFMaterialFactory,
    baseUrl?: string,
  ): Promise<Node3D> {
    // 创建模型数据的视图
    const view = new DataView(buffer);
    if (buffer.byteLength < 12) {
      throw new Error(`无效的 GLB 文件：长度不足 12 字节 (${buffer.byteLength})`);
    }

    // 获取头部的magic 字节索引编号0， 1个unit32 占4字节
    const magic = view.getUint32(0, true);
    if (magic !== 0x46546c67) {
      throw new Error("无效的 GLB 文件：Magic 标识不匹配");
    }

    // 获取版本glb的版本号，字节索引编号4，1个unit32 占4字节
    const version = view.getUint32(4, true);
    if (version !== 2) {
      throw new Error(`不支持的 glTF 版本: ${version}`);
    }

    // 模型数据块偏移起始地址编号
    let offset = 12;
    let jsonChunk: GLTFJson | null = null; //数据块0
    let binChunk: Uint8Array | null = null; //数据块1
    while (offset < buffer.byteLength) {
      if (offset + 8 > buffer.byteLength) {
        throw new Error(
          `GLB 数据块头越界：offset=${offset}, bufferLength=${buffer.byteLength}`,
        );
      }
      const chunkLength = view.getUint32(offset, true); // 从字节索引编号12开始，第一个unit32 4字节 记录的是数据块的总字节长度
      const chunkType = view.getUint32(offset + 4, true); // 第二个unit32 记录了数据块的类型
      const dataStart = offset + 8;
      if (chunkLength > buffer.byteLength - dataStart) {
        throw new Error(
          `GLB 数据块长度越界：chunkLength=${chunkLength}, 剩余=${buffer.byteLength - dataStart}`,
        );
      }
      const chunkData = new Uint8Array(buffer, dataStart, chunkLength); //创建一个unit8 buffer用来存储块数据

      // 解析数据块，判断是json格式参数还是bin格式
      if (chunkType === 0x4e4f534a) {
        const text = new TextDecoder("utf-8").decode(chunkData);
        jsonChunk = JSON.parse(text) as GLTFJson;
      } else if (chunkType === 0x004e4942) {
        binChunk = chunkData;
      }

      offset = dataStart + chunkLength;
    }

    if (!jsonChunk || !binChunk) {
      throw new Error("GLB 文件缺少必要的 JSON 或 BIN 数据块");
    }

    return this.buildScene(jsonChunk, binChunk, materialFactory, baseUrl);
  }

  /**
   * 构建场景
   * @param gltf
   * @param bin
   * @returns
   */
  private async buildScene(
    gltf: GLTFJson,
    bin: Uint8Array,
    materialFactory?: GLTFMaterialFactory,
    baseUrl?: string,
  ): Promise<Node3D> {
    const ownedTextures = new Set<Texture2D>();
    const ownedGeometries = new Set<Geometry>();
    const ownedMaterials = new Set<Material>();
    const ownedBitmaps: ImageBitmap[] = [];
    try {
      return await this.buildSceneInternal(
        gltf,
        bin,
        materialFactory,
        baseUrl,
        ownedTextures,
        ownedGeometries,
        ownedMaterials,
        ownedBitmaps,
      );
    } catch (error) {
      // 加载失败：释放本次已经创建的纹理 / 几何体 / 内置材质，避免半成品 GPU 资源泄漏
      for (const material of ownedMaterials) material.destroy();
      for (const texture of ownedTextures) texture.destroy();
      for (const geometry of ownedGeometries) geometry.destroy();
      throw error;
    } finally {
      for (const bitmap of ownedBitmaps) bitmap.close();
    }
  }

  private async buildSceneInternal(
    gltf: GLTFJson,
    bin: Uint8Array,
    materialFactory?: GLTFMaterialFactory,
    baseUrl?: string,
    ownedTextures: Set<Texture2D> = new Set(),
    ownedGeometries: Set<Geometry> = new Set(),
    ownedMaterials: Set<Material> = new Set(),
    ownedBitmaps: ImageBitmap[] = [],
  ): Promise<Node3D> {
    // 仅处理当前 scene 可达节点引用的 mesh / material，避免为不可达资源解码贴图或创建几何体
    const sceneIdx = gltf.scene ?? 0;
    const sceneDef = gltf.scenes?.at(sceneIdx);
    const usedMeshIndices = new Set<number>();
    const visitedNodeIndices = new Set<number>();
    const nodeStack: number[] = [...(sceneDef?.nodes ?? [])];
    while (nodeStack.length > 0) {
      const nodeIdx = nodeStack.pop();
      if (nodeIdx === undefined || visitedNodeIndices.has(nodeIdx)) continue;
      visitedNodeIndices.add(nodeIdx);
      const nodeDef = gltf.nodes?.at(nodeIdx);
      if (!nodeDef) continue;
      if (nodeDef.mesh !== undefined) usedMeshIndices.add(nodeDef.mesh);
      if (nodeDef.children) {
        for (const childIdx of nodeDef.children) nodeStack.push(childIdx);
      }
    }
    const usedMaterialIndices = new Set<number>();
    for (const meshIdx of usedMeshIndices) {
      const meshDef = gltf.meshes?.at(meshIdx);
      if (!meshDef) continue;
      for (const prim of meshDef.primitives) {
        if (prim.material !== undefined) {
          usedMaterialIndices.add(prim.material);
        }
      }
    }

    // 1. 收集当前 scene 可达材质会用到的贴图源，同一 source 只解码一次，并并发执行解码。
    const usedTextureRefs: Array<{
      index: number;
      colorSpace: "srgb" | "linear";
    }> = [];
    for (const matIdx of usedMaterialIndices) {
      const matDef = gltf.materials?.at(matIdx);
      if (!matDef) continue;
      const pbr = matDef.pbrMetallicRoughness;
      const isUnlit = Boolean(matDef.extensions?.["KHR_materials_unlit"]);
      const pushRef = (
        index: number | undefined,
        colorSpace: "srgb" | "linear",
      ) => {
        if (index !== undefined) usedTextureRefs.push({ index, colorSpace });
      };
      pushRef(pbr?.baseColorTexture?.index, "srgb");
      if (!isUnlit) {
        pushRef(pbr?.metallicRoughnessTexture?.index, "linear");
        pushRef(matDef.normalTexture?.index, "linear");
        pushRef(matDef.emissiveTexture?.index, "srgb");
        pushRef(matDef.occlusionTexture?.index, "linear");
      }
    }
    const usedSourceIndices = new Set<number>();
    for (const ref of usedTextureRefs) {
      const sourceIndex = gltf.textures?.at(ref.index)?.source;
      if (sourceIndex !== undefined) usedSourceIndices.add(sourceIndex);
    }

    const bitmapCache = new Map<number, ImageBitmap | null>();
    const decodeSourceImage = async (sourceIndex: number): Promise<void> => {
      const imgDef = gltf.images?.at(sourceIndex);
      if (!imgDef) {
        bitmapCache.set(sourceIndex, null);
        return;
      }
      let blob: Blob;
      if (imgDef.bufferView !== undefined) {
        const bv = gltf.bufferViews?.at(imgDef.bufferView);
        if (!bv) {
          bitmapCache.set(sourceIndex, null);
          return;
        }
        const byteOffset = bv.byteOffset ?? 0;
        const slice = bin.slice(byteOffset, byteOffset + bv.byteLength);
        blob = new Blob([slice], { type: imgDef.mimeType ?? "image/png" });
      } else if (imgDef.uri) {
        // 支持 data URI 与相对 / 绝对外部图片 URI；load(url) 时以 GLB 地址作为相对路径基准
        let url = imgDef.uri;
        if (baseUrl && !url.startsWith("data:")) {
          let resolvedBase = baseUrl;
          if (typeof globalThis.location !== "undefined") {
            try {
              // load('models/scene.glb') 这类相对 GLB 地址先基于页面 / Worker URL 解析成绝对地址
              resolvedBase = new URL(baseUrl, globalThis.location.href).href;
            } catch {
              // 保留原 baseUrl
            }
          }
          try {
            url = new URL(url, resolvedBase).href;
          } catch {
            // 非法 baseUrl（如非绝对 URL）时保留原始 uri，交给 fetch 处理
          }
        }
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(
            `GLTF image ${sourceIndex} 加载失败 (${response.status}): ${imgDef.uri}`,
          );
        }
        blob = await response.blob();
      } else {
        bitmapCache.set(sourceIndex, null);
        return;
      }
      const bitmap = await createImageBitmap(blob);
      bitmapCache.set(sourceIndex, bitmap);
      ownedBitmaps.push(bitmap);
    };
    const decodeResults = await Promise.allSettled(
      Array.from(usedSourceIndices, (sourceIndex) =>
        decodeSourceImage(sourceIndex),
      ),
    );
    const failedDecode = decodeResults.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failedDecode) throw failedDecode.reason;

    // 2. 纹理按 (source + format + glTF sampler 配置) 缓存。
    //    颜色贴图用 sRGB 格式（采样自动解码为线性），数据贴图用线性 rgba8unorm；
    //    同一图片若使用不同 sampler，会创建各自带正确采样器描述符的 Texture2D。
    const textureCache = new Map<string, Texture2D | null>();

    const resolveSampler = (samplerIndex: number | undefined) => {
      const def =
        samplerIndex !== undefined ? gltf.samplers?.at(samplerIndex) : undefined;
      const magValue = def?.magFilter ?? 9729; // glTF 默认 LINEAR
      const minValue = def?.minFilter ?? 9987; // glTF 默认 LINEAR_MIPMAP_LINEAR
      const wrapS = def?.wrapS ?? 10497; // glTF 默认 REPEAT
      const wrapT = def?.wrapT ?? 10497;
      const toAddressMode = (value: number): GPUAddressMode =>
        value === 33071
          ? "clamp-to-edge"
          : value === 33648
            ? "mirror-repeat"
            : "repeat";
      const magFilter: GPUFilterMode = magValue === 9728 ? "nearest" : "linear";
      let minFilter: GPUFilterMode = "linear";
      let mipmapFilter: GPUFilterMode = "linear";
      let generateMipmaps = true;
      switch (minValue) {
        case 9728: // NEAREST
          minFilter = "nearest";
          mipmapFilter = "nearest";
          generateMipmaps = false;
          break;
        case 9729: // LINEAR
          minFilter = "linear";
          mipmapFilter = "nearest";
          generateMipmaps = false;
          break;
        case 9984: // NEAREST_MIPMAP_NEAREST
          minFilter = "nearest";
          mipmapFilter = "nearest";
          break;
        case 9985: // LINEAR_MIPMAP_NEAREST
          minFilter = "linear";
          mipmapFilter = "nearest";
          break;
        case 9986: // NEAREST_MIPMAP_LINEAR
          minFilter = "nearest";
          mipmapFilter = "linear";
          break;
        default: // 9987 LINEAR_MIPMAP_LINEAR（或未知值按默认处理）
          minFilter = "linear";
          mipmapFilter = "linear";
          generateMipmaps = true;
          break;
      }
      const addressModeU = toAddressMode(wrapS);
      const addressModeV = toAddressMode(wrapT);
      const sampler: GPUSamplerDescriptor = {
        magFilter,
        minFilter,
        mipmapFilter,
        addressModeU,
        addressModeV,
      };
      return {
        sampler,
        generateMipmaps,
        key: `${magFilter}|${minFilter}|${mipmapFilter}|${addressModeU}|${addressModeV}`,
      };
    };

    const getTexture = (
      textureIndex: number | undefined,
      colorSpace: "srgb" | "linear" = "linear",
    ): Texture2D | null => {
      if (textureIndex === undefined) return null;
      const texDef = gltf.textures?.at(textureIndex);
      if (!texDef) return null;
      const sourceIndex = texDef.source;
      if (sourceIndex === undefined) return null;

      const format: GPUTextureFormat =
        colorSpace === "srgb" ? "rgba8unorm-srgb" : "rgba8unorm";
      const samplerInfo = resolveSampler(texDef.sampler);
      const cacheKey = `${sourceIndex}:${format}:${samplerInfo.key}`;
      if (textureCache.has(cacheKey)) {
        return textureCache.get(cacheKey) ?? null;
      }
      const bitmap = bitmapCache.get(sourceIndex);
      if (!bitmap) {
        textureCache.set(cacheKey, null);
        return null;
      }
      const tex = Texture2D.fromImageBitmap(this.device, bitmap, {
        generateMipmaps: samplerInfo.generateMipmaps,
        format,
        sampler: samplerInfo.sampler,
        label: `GLTF image ${sourceIndex} (${format})`,
      });
      textureCache.set(cacheKey, tex);
      ownedTextures.add(tex);
      return tex;
    };

    // 3. 构建材质列表：完整读取 glTF 的 PBR 因子与贴图
    const loadedMaterials: Array<Material | undefined> = [];
    if (gltf.materials) {
      for (let matIdx = 0; matIdx < gltf.materials.length; matIdx++) {
        // 当前 scene 未引用到的材质：不加载贴图、不创建材质
        if (!usedMaterialIndices.has(matIdx)) continue;
        const matDef = gltf.materials[matIdx];
        if (!matDef) continue;
        const pbr = matDef.pbrMetallicRoughness;
        const defaultColor: [number, number, number, number] = [1, 1, 1, 1]; // 默认baseColor
        const colorFactor = pbr?.baseColorFactor ?? defaultColor;
        const metallic = pbr?.metallicFactor ?? 1.0;
        const roughness = pbr?.roughnessFactor ?? 1.0;
        const isUnlit = Boolean(matDef.extensions?.["KHR_materials_unlit"]);
        const alphaMode = matDef.alphaMode ?? "OPAQUE";
        const alphaCutoff =
          alphaMode === "MASK"
            ? Math.min(1, Math.max(0, matDef.alphaCutoff ?? 0.5))
            : 0;

        const baseMap = getTexture(pbr?.baseColorTexture?.index, "srgb");

        // Unlit 材质只使用基础色贴图，其余 PBR 贴图不加载，避免无谓的显存占用
        const metallicRoughnessMap = isUnlit
          ? null
          : getTexture(pbr?.metallicRoughnessTexture?.index, "linear");
        const normalMap = isUnlit
          ? null
          : getTexture(matDef.normalTexture?.index, "linear");
        const emissiveMap = isUnlit
          ? null
          : getTexture(matDef.emissiveTexture?.index, "srgb");
        const occlusionMap = isUnlit
          ? null
          : getTexture(matDef.occlusionTexture?.index, "linear");

        const emissiveFactor = matDef.emissiveFactor;
        const emissiveStrengthValue = (
          matDef.extensions?.["KHR_materials_emissive_strength"] as
            | { emissiveStrength?: number }
            | undefined
        )?.emissiveStrength;
        const emissiveStrength =
          typeof emissiveStrengthValue === "number" &&
          Number.isFinite(emissiveStrengthValue)
            ? Math.max(0, emissiveStrengthValue)
            : 1;
        const emissiveColor: [number, number, number] = emissiveFactor
          ? [
              emissiveFactor[0] * emissiveStrength,
              emissiveFactor[1] * emissiveStrength,
              emissiveFactor[2] * emissiveStrength,
            ]
          : [0, 0, 0];

        const ctx: GLTFMaterialContext = {
          name: matDef.name ?? "GLTFMaterial",
          color: colorFactor,
          map: baseMap,
          metallic,
          roughness,
          metallicRoughnessMap,
          normalMap,
          normalScale: matDef.normalTexture?.scale ?? 1.0,
          emissiveMap,
          emissiveColor,
          occlusionMap,
          occlusionStrength: matDef.occlusionTexture?.strength ?? 1.0,
          unlit: isUnlit,
          doubleSided: Boolean(matDef.doubleSided),
          transparent: alphaMode === "BLEND",
          alphaCutoff,
        };

        // 如果外部传了自定义工厂，优先用外部的；否则使用内置 PBR 默认工厂
        const mat = materialFactory
          ? materialFactory(ctx)
          : this.createDefaultMaterial(ctx);

        if (!materialFactory) ownedMaterials.add(mat);
        mat.name = ctx.name;
        // GLTFLoader 创建的贴图交给该材质接管：场景 dispose -> material.destroy 时
        // 通过共享引用计数释放，多材质引用同一 Texture2D 时只在最后一个释放时销毁。
        mat.adoptTextures([
          baseMap,
          metallicRoughnessMap,
          normalMap,
          emissiveMap,
          occlusionMap,
        ]);
        loadedMaterials[matIdx] = mat;
      }
    }

    const fallbackMatColor: [number, number, number, number] = [
      0.85, 0.85, 0.85, 1,
    ];
    // glTF 未指定材质的 primitive 使用中性、非金属的默认 PBR 外观
    const defaultMaterial = new PBRMaterial({
      color: fallbackMatColor,
      metallic: 0.0,
      roughness: 1.0,
    });
    ownedMaterials.add(defaultMaterial);

    // 4. 构建网格列表
    const loadedMeshes: Array<
      Array<{ geometry: Geometry; material: Material }> | undefined
    > = [];
    if (gltf.meshes) {
      for (let meshIdx = 0; meshIdx < gltf.meshes.length; meshIdx++) {
        // 当前 scene 未引用到的 mesh：不构建几何体
        if (!usedMeshIndices.has(meshIdx)) continue;
        const meshDef = gltf.meshes[meshIdx];
        if (!meshDef) continue;
        const primitives: Array<{ geometry: Geometry; material: Material }> =
          [];

        for (const prim of meshDef.primitives) {
          const geo = new Geometry(this.device);
          ownedGeometries.add(geo);

          const posAccIdx = prim.attributes["POSITION"];
          if (posAccIdx !== undefined) {
            const posData = this.readAccessorAsFloat32(gltf, bin, posAccIdx);
            geo.setAttribute("position", posData, 3);
          }

          const normAccIdx = prim.attributes["NORMAL"];
          if (normAccIdx !== undefined) {
            const normData = this.readAccessorAsFloat32(gltf, bin, normAccIdx);
            geo.setAttribute("normal", normData, 3);
          } else if (posAccIdx !== undefined) {
            const vertCount = gltf.accessors?.at(posAccIdx)?.count ?? 0;
            const fallbackNorms = new Float32Array(vertCount * 3);
            for (let i = 0; i < vertCount; i++) fallbackNorms[i * 3 + 1] = 1;
            geo.setAttribute("normal", fallbackNorms, 3);
          }

          const uvAccIdx = prim.attributes["TEXCOORD_0"];
          if (uvAccIdx !== undefined) {
            const uvData = this.readAccessorAsFloat32(gltf, bin, uvAccIdx);
            geo.setAttribute("uv", uvData, 2);
          } else if (posAccIdx !== undefined) {
            const vertCount = gltf.accessors?.at(posAccIdx)?.count ?? 0;
            geo.setAttribute("uv", new Float32Array(vertCount * 2), 2);
          }

          const jointsAccIdx = prim.attributes["JOINTS_0"];
          const weightsAccIdx = prim.attributes["WEIGHTS_0"];
          if (jointsAccIdx !== undefined && weightsAccIdx !== undefined) {
            const jointsData = this.readAccessorAsFloat32(gltf, bin, jointsAccIdx);
            const weightsData = this.readAccessorAsFloat32(gltf, bin, weightsAccIdx);
            normalizeSkinWeights(weightsData);
            geo.setAttribute("joints", jointsData, 4);
            geo.setAttribute("weights", weightsData, 4);
          }

          if (prim.indices !== undefined) {
            const idxData = this.readIndices(gltf, bin, prim.indices);
            geo.setIndex(idxData);
          }

          const mat =
            prim.material !== undefined
              ? (loadedMaterials.at(prim.material) ?? defaultMaterial)
              : defaultMaterial;

          primitives.push({ geometry: geo, material: mat });
        }

        loadedMeshes[meshIdx] = primitives;
      }
    }

    // 4. 构建场景节点树
    const rootNode = new Node3D();
    rootNode.name = "GLB_Root";
    const builtNodes = new Map<number, Node3D>();
    const meshesWithSkin: Array<{ mesh: Mesh; skinIndex: number }> = [];

    const buildNode = (nodeIndex: number): Node3D => {
      const nodeDef = gltf.nodes?.at(nodeIndex);
      const node = new Node3D();
      if (!nodeDef) return node;
      builtNodes.set(nodeIndex, node);

      node.name = nodeDef.name ?? `Node_${nodeIndex}`;

      if (nodeDef.matrix) {
        applyNodeMatrix(node, nodeDef.matrix);
      } else {
        if (nodeDef.translation) {
          node.setPosition(
            nodeDef.translation[0],
            nodeDef.translation[1],
            nodeDef.translation[2],
          );
        }
        if (nodeDef.scale) {
          node.setScale(nodeDef.scale[0], nodeDef.scale[1], nodeDef.scale[2]);
        }
        if (nodeDef.rotation) {
          const euler = quaternionToEulerYXZ(nodeDef.rotation);
          node.setRotation(euler[0], euler[1], euler[2]);
        }
      }

      if (nodeDef.mesh !== undefined) {
        const prims = loadedMeshes.at(nodeDef.mesh);
        if (prims) {
          for (const p of prims) {
            const meshNode = new Mesh(p.geometry, p.material);
            node.add(meshNode);
            if (nodeDef.skin !== undefined) {
              meshesWithSkin.push({ mesh: meshNode, skinIndex: nodeDef.skin });
            }
          }
        }
      }

      if (nodeDef.children) {
        for (const childIdx of nodeDef.children) {
          node.add(buildNode(childIdx));
        }
      }

      return node;
    };

    if (sceneDef?.nodes) {
      for (const rootIdx of sceneDef.nodes) {
        rootNode.add(buildNode(rootIdx));
      }
    }

    // 5. 将 node.skin 的 joints / inverseBindMatrices 实例化为 Skeleton 并绑定到对应 Mesh
    const skeletons = new Map<number, Skeleton>();
    for (const { mesh, skinIndex } of meshesWithSkin) {
      let skeleton = skeletons.get(skinIndex);
      if (!skeleton) {
        const skinDef = gltf.skins?.at(skinIndex);
        if (!skinDef) throw new Error(`无效的 skin 索引: ${skinIndex}`);
        const joints = skinDef.joints.map((jointIndex) => {
          const joint = builtNodes.get(jointIndex);
          if (!joint) {
            throw new Error(
              `skin ${skinIndex} 引用了不在当前场景中的关节节点 ${jointIndex}`,
            );
          }
          return joint;
        });
        const inverseBindMatrices =
          skinDef.inverseBindMatrices !== undefined
            ? this.readAccessorAsFloat32(gltf, bin, skinDef.inverseBindMatrices)
            : createIdentityMatrices(joints.length);
        skeleton = new Skeleton(joints, inverseBindMatrices);
        skeletons.set(skinIndex, skeleton);
      }
      mesh.skin = skeleton;
    }

    // 6. 解析关键帧动画并绑定到本次返回的根节点
    this.animationsByRoot.set(
      rootNode,
      this.buildAnimations(gltf, bin, builtNodes),
    );

    return rootNode;
  }

  /**
   * 解析 glTF animations。第一阶段支持 translation / rotation / scale 的 LINEAR / STEP；
   * CUBICSPLINE、weights（morph target）以及缺失目标节点的通道会被跳过。
   */
  private buildAnimations(
    gltf: GLTFJson,
    bin: Uint8Array,
    builtNodes: Map<number, Node3D>,
  ): AnimationClip[] {
    const clips: AnimationClip[] = [];
    for (let animIdx = 0; animIdx < (gltf.animations?.length ?? 0); animIdx++) {
      const animDef = gltf.animations?.at(animIdx);
      if (!animDef) continue;
      const channels: AnimationChannel[] = [];
      let duration = 0;
      for (const channelDef of animDef.channels ?? []) {
        const path = channelDef.target?.path;
        if (path !== "translation" && path !== "rotation" && path !== "scale") {
          continue;
        }
        const target =
          channelDef.target.node !== undefined
            ? builtNodes.get(channelDef.target.node)
            : undefined;
        if (!target) continue;
        const sampler = animDef.samplers?.at(channelDef.sampler);
        if (!sampler) continue;
        const interpolation = (sampler.interpolation ?? "LINEAR") as AnimationInterpolation;
        if (interpolation !== "LINEAR" && interpolation !== "STEP") continue;
        const times = this.readAccessorAsFloat32(gltf, bin, sampler.input);
        const values = this.readAccessorAsFloat32(gltf, bin, sampler.output);
        const components = path === "rotation" ? 4 : 3;
        if (times.length === 0 || values.length !== times.length * components) {
          continue;
        }
        channels.push({
          target,
          path: path as AnimationPath,
          times,
          values,
          interpolation,
        });
        duration = Math.max(duration, times[times.length - 1] ?? 0);
      }
      if (channels.length > 0) {
        clips.push({
          name: animDef.name ?? `Animation_${animIdx}`,
          duration,
          channels,
        });
      }
    }
    return clips;
  }

  /**
   * 通过访问器读取
   * @param gltf
   * @param bin
   * @param accessorIdx
   * @returns
   */
  private readAccessorAsFloat32(
    gltf: GLTFJson,
    bin: Uint8Array,
    accessorIdx: number,
  ): Float32Array {
    const acc = gltf.accessors?.at(accessorIdx);
    if (!acc) {
      throw new Error(`无效的 Accessor: ${accessorIdx}`);
    }

    const numComps = TYPE_COUNT[acc.type];
    if (numComps === undefined) {
      throw new Error(`Accessor ${accessorIdx} 的 type 不受支持: ${acc.type}`);
    }
    const compSize = COMPONENT_SIZE[acc.componentType];
    if (compSize === undefined) {
      throw new Error(
        `Accessor ${accessorIdx} 的 componentType 不受支持: ${acc.componentType}`,
      );
    }
    if (!Number.isInteger(acc.count) || acc.count < 0) {
      throw new Error(`Accessor ${accessorIdx} 的 count 非法: ${acc.count}`);
    }

    const elementBytes = numComps * compSize;
    const normalized = acc.normalized === true;
    const out = new Float32Array(acc.count * numComps);
    const dataView = new DataView(bin.buffer);
    const binStart = bin.byteOffset;
    const binEnd = bin.byteOffset + bin.byteLength;

    const readElement = (
      elementOffset: number,
      dstElementIndex: number,
    ): void => {
      const dst = dstElementIndex * numComps;
      for (let c = 0; c < numComps; c++) {
        out[dst + c] = readAccessorComponent(
          dataView,
          elementOffset + c * compSize,
          acc.componentType,
          normalized,
        );
      }
    };

    // 1. 基础数据：可按 byteStride 交错存储；accessor 没有 bufferView 时按规范初始化为全 0
    if (acc.bufferView !== undefined) {
      const bv = gltf.bufferViews?.at(acc.bufferView);
      if (!bv) {
        throw new Error(`无效的 BufferView: ${acc.bufferView}`);
      }

      const stride = bv.byteStride ?? elementBytes;
      if (
        !Number.isInteger(stride) ||
        stride < elementBytes ||
        stride % compSize !== 0
      ) {
        throw new Error(
          `Accessor ${accessorIdx} 的 byteStride 非法: ${stride}（元素大小 ${elementBytes}，组件大小 ${compSize}）`,
        );
      }

      const startByte = binStart + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
      if (acc.count > 0) {
        const lastEnd = startByte + (acc.count - 1) * stride + elementBytes;
        if (startByte < binStart || lastEnd > binEnd) {
          throw new Error(
            `Accessor ${accessorIdx} 读取范围越界: [${startByte}, ${lastEnd}) 超出 BIN 块 [${binStart}, ${binEnd})`,
          );
        }
      }

      for (let i = 0; i < acc.count; i++) {
        readElement(startByte + i * stride, i);
      }
    }

    // 2. Sparse 覆盖：按 sparse.indices 指定的元素下标，用 sparse.values 的连续数据覆盖
    const sparse = acc.sparse;
    if (
      sparse &&
      (!Number.isInteger(sparse.count) ||
        sparse.count < 0 ||
        sparse.count > acc.count)
    ) {
      throw new Error(
        `Accessor ${accessorIdx} 的 sparse.count 非法: ${sparse.count}`,
      );
    }
    if (sparse && sparse.count > 0) {

      const idxBv = gltf.bufferViews?.at(sparse.indices.bufferView);
      const valBv = gltf.bufferViews?.at(sparse.values.bufferView);
      if (!idxBv || !valBv) {
        throw new Error(`Accessor ${accessorIdx} 的 sparse bufferView 无效`);
      }

      const indexComponentType = sparse.indices.componentType;
      if (
        indexComponentType !== 5121 &&
        indexComponentType !== 5123 &&
        indexComponentType !== 5125
      ) {
        throw new Error(
          `Accessor ${accessorIdx} 的 sparse.indices.componentType 非法: ${indexComponentType}`,
        );
      }
      const indexCompSize = COMPONENT_SIZE[indexComponentType] ?? 0;
      const indexStart =
        binStart + (idxBv.byteOffset ?? 0) + (sparse.indices.byteOffset ?? 0);
      const valueStart =
        binStart + (valBv.byteOffset ?? 0) + (sparse.values.byteOffset ?? 0);
      const indexEnd = indexStart + sparse.count * indexCompSize;
      const valueEnd = valueStart + sparse.count * elementBytes;

      if (indexStart < binStart || indexEnd > binEnd) {
        throw new Error(`Accessor ${accessorIdx} 的 sparse indices 越界`);
      }
      if (valueStart < binStart || valueEnd > binEnd) {
        throw new Error(`Accessor ${accessorIdx} 的 sparse values 越界`);
      }

      for (let i = 0; i < sparse.count; i++) {
        const dstIndex = readAccessorComponent(
          dataView,
          indexStart + i * indexCompSize,
          indexComponentType,
          false,
        );
        if (dstIndex >= acc.count) {
          throw new Error(
            `Accessor ${accessorIdx} 的 sparse 元素下标 ${dstIndex} 越界 (count=${acc.count})`,
          );
        }
        readElement(valueStart + i * elementBytes, dstIndex);
      }
    }

    return out;
  }

  private createDefaultMaterial(ctx: GLTFMaterialContext): Material {
    const commonOpts = {
      color: ctx.color,
      map: ctx.map,
      cullMode: (ctx.doubleSided ? "none" : "back") as GPUCullMode,
      transparent: ctx.transparent,
      alphaCutoff: ctx.alphaCutoff,
    };

    // KHR_materials_unlit：无光照基础材质
    if (ctx.unlit) {
      return new BasicMaterial(commonOpts);
    }

    // 其余材质统一走 PBR：金属度 / 粗糙度因子 + 完整贴图集
    return new PBRMaterial({
      ...commonOpts,
      metallic: ctx.metallic,
      roughness: ctx.roughness,
      normalScale: ctx.normalScale,
      emissiveColor: ctx.emissiveColor,
      metallicRoughnessMap: ctx.metallicRoughnessMap,
      normalMap: ctx.normalMap,
      emissiveMap: ctx.emissiveMap,
      occlusionMap: ctx.occlusionMap,
      occlusionStrength: ctx.occlusionStrength,
    });
  }

  private readIndices(
    gltf: GLTFJson,
    bin: Uint8Array,
    accessorIdx: number,
  ): Uint16Array | Uint32Array {
    const acc = gltf.accessors?.at(accessorIdx);
    if (!acc || acc.bufferView === undefined) {
      throw new Error(`无效的索引 Accessor: ${accessorIdx}`);
    }
    const bv = gltf.bufferViews?.at(acc.bufferView);
    if (!bv) {
      throw new Error(`无效的索引 BufferView: ${acc.bufferView}`);
    }
    const startByte =
      bin.byteOffset + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const dataView = new DataView(bin.buffer);
    if (acc.componentType === 5125) {
      const out = new Uint32Array(acc.count);
      for (let i = 0; i < acc.count; i++) {
        out[i] = dataView.getUint32(startByte + i * 4, true);
      }
      return out;
    } else if (acc.componentType === 5123) {
      const out = new Uint16Array(acc.count);
      for (let i = 0; i < acc.count; i++) {
        out[i] = dataView.getUint16(startByte + i * 2, true);
      }
      return out;
    } else {
      const out = new Uint16Array(acc.count);
      for (let i = 0; i < acc.count; i++) {
        out[i] = dataView.getUint8(startByte + i);
      }
      return out;
    }
  }
}

/**
 * 把 glTF 的 node.matrix（列主序 16 元素，可分解为 TRS 的仿射矩阵）还原到 Node3D：
 * T 直接写入 position；三列长度作为 scale；去除缩放后的正交旋转矩阵转四元数，
 * 再转成 Node3D 使用的 YXZ 欧拉角写入 rotation。
 */
function applyNodeMatrix(node: Node3D, matrix: ArrayLike<number>): void {
  if (matrix.length !== 16) {
    throw new Error(
      `glTF node.matrix 必须包含 16 个元素，当前为 ${matrix.length}`,
    );
  }
  const m = new Float32Array(matrix);

  // 平移：矩阵第 4 列
  node.setPosition(m[12] ?? 0, m[13] ?? 0, m[14] ?? 0);

  // 三列向量的长度 = 缩放绝对值
  const sxAbs = Math.hypot(m[0] ?? 0, m[1] ?? 0, m[2] ?? 0);
  const syAbs = Math.hypot(m[4] ?? 0, m[5] ?? 0, m[6] ?? 0);
  const szAbs = Math.hypot(m[8] ?? 0, m[9] ?? 0, m[10] ?? 0);

  // 负行列式（镜像）时把符号吸收到 X 轴缩放，保证归一化后的旋转矩阵行列式为 +1
  const det =
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5]);
  const sx = det < 0 ? -sxAbs : sxAbs;
  node.setScale(sx, syAbs, szAbs);

  // 退化矩阵（某轴缩放为 0）：旋转不可唯一恢复，保留平移/缩放，不产生 NaN
  if (sxAbs === 0 || syAbs === 0 || szAbs === 0) {
    node.setRotation(0, 0, 0);
    return;
  }

  // 去除缩放得到旋转矩阵：R 的列 = M 的列 / 对应缩放
  const r = mat4.identity();
  r[0] = m[0] / sx;
  r[1] = m[1] / sx;
  r[2] = m[2] / sx;
  r[4] = m[4] / syAbs;
  r[5] = m[5] / syAbs;
  r[6] = m[6] / syAbs;
  r[8] = m[8] / szAbs;
  r[9] = m[9] / szAbs;
  r[10] = m[10] / szAbs;

  // 旋转矩阵 → 四元数 → Node3D 的 YXZ 欧拉角（与 updateLocalMatrix 的 Ry * Rx * Rz 对应）
  const q = quat.fromMat(r);
  const euler = quaternionToEulerYXZ([q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1]);
  node.setRotation(euler[0], euler[1], euler[2]);
}

/** 将每顶点 4 个蒙皮权重归一化为和为 1（glTF 允许量化后的轻微误差）。 */
export function normalizeSkinWeights(weights: Float32Array): void {
  for (let i = 0; i + 3 < weights.length; i += 4) {
    const sum =
      (weights[i] ?? 0) +
      (weights[i + 1] ?? 0) +
      (weights[i + 2] ?? 0) +
      (weights[i + 3] ?? 0);
    if (sum > 1e-8 && Math.abs(sum - 1) > 1e-6) {
      weights[i] = (weights[i] ?? 0) / sum;
      weights[i + 1] = (weights[i + 1] ?? 0) / sum;
      weights[i + 2] = (weights[i + 2] ?? 0) / sum;
      weights[i + 3] = (weights[i + 3] ?? 0) / sum;
    }
  }
}

function createIdentityMatrices(count: number): Float32Array {
  const out = new Float32Array(count * 16);
  for (let i = 0; i < count; i++) {
    out[i * 16] = 1;
    out[i * 16 + 5] = 1;
    out[i * 16 + 10] = 1;
    out[i * 16 + 15] = 1;
  }
  return out;
}
