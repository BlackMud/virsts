import { quat, mat4 } from "wgpu-matrix";
import { Texture2D } from "../core/Texture";
import { Node3D } from "../scene/Node3D";
import { Geometry } from "../scene/Geometry";
import {
  BasicMaterial,
  LambertMaterial,
  Material,
  PhongMaterial,
} from "../scene/Material";
import { Mesh } from "../scene/Mesh";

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
  unlit: boolean;
  doubleSided: boolean;
  transparent: boolean;
}

// 允许外部传入自定义材质创建函数；如果不传则使用内置智能匹配
export type GLTFMaterialFactory = (ctx: GLTFMaterialContext) => Material;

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
    extensions?: Record<string, unknown>;
    emissiveFactor?: [number, number, number];
    emissiveTexture?: { index: number };
    normalTexture?: { index: number; scale?: number };
    pbrMetallicRoughness?: {
      baseColorFactor?: [number, number, number, number];
      baseColorTexture?: { index: number };
      metallicFactor?: number;
      roughnessFactor?: number;
      metallicRoughnessTexture?: { index: number };
    };
  }>;

  // 纹理缓冲区
  textures?: Array<{ source?: number }>;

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
    count: number;
    type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT4";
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
  MAT4: 16,
};

export class GLTFLoader {
  private readonly device: GPUDevice;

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
    return this.parseGLB(arrayBuffer, materialFactory);
  }

  /**
   * 解析 GLB 文件的 ArrayBuffer 并构建 Node3D 场景
   * @param buffer - GLB 文件的 ArrayBuffer
   * @throws 如果 GLB 文件无效或缺少必要的数据块
   */
  public async parseGLB(
    buffer: ArrayBuffer,
    materialFactory?: GLTFMaterialFactory,
  ): Promise<Node3D> {
    // 创建模型数据的视图
    const view = new DataView(buffer);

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
      const chunkLength = view.getUint32(offset, true); // 从字节索引编号12开始，第一个unit32 4字节 记录的是数据块的总字节长度
      const chunkType = view.getUint32(offset + 4, true); // 第二个unit32 记录了数据块的类型
      const chunkData = new Uint8Array(buffer, offset + 8, chunkLength); //创建一个unit8 buffer用来存储块数据

      // 解析数据块，判断是json格式参数还是bin格式
      if (chunkType === 0x4e4f534a) {
        const text = new TextDecoder("utf-8").decode(chunkData);
        jsonChunk = JSON.parse(text) as GLTFJson;
      } else if (chunkType === 0x004e4942) {
        binChunk = chunkData;
      }

      offset += 8 + chunkLength;
    }

    if (!jsonChunk || !binChunk) {
      throw new Error("GLB 文件缺少必要的 JSON 或 BIN 数据块");
    }

    return this.buildScene(jsonChunk, binChunk, materialFactory);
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
  ): Promise<Node3D> {
    // 1. 预解码所有内嵌纹理图片
    const loadedTextures: Array<Texture2D | null> = [];
    if (gltf.images) {
      for (const imgDef of gltf.images) {
        if (imgDef.bufferView !== undefined && gltf.bufferViews) {
          const bv = gltf.bufferViews.at(imgDef.bufferView);
          if (bv) {
            const byteOffset = bv.byteOffset ?? 0;
            const slice = bin.slice(byteOffset, byteOffset + bv.byteLength);
            const blob = new Blob([slice], {
              type: imgDef.mimeType ?? "image/png",
            });
            const bitmap = await createImageBitmap(blob);
            const tex = Texture2D.fromImageBitmap(this.device, bitmap, {
              generateMipmaps: true,
            });
            bitmap.close();
            loadedTextures.push(tex);
            continue;
          }
        }
        loadedTextures.push(null);
      }
    }

    // 2. 构建材质列表
    const loadedMaterials: Material[] = [];
    if (gltf.materials) {
      for (const matDef of gltf.materials) {
        const pbr = matDef.pbrMetallicRoughness;
        const defaultColor: [number, number, number, number] = [1, 1, 1, 1]; // 默认baseColor
        const colorFactor = pbr?.baseColorFactor ?? defaultColor;
        const metallic = pbr?.metallicFactor ?? 1.0;
        const roughness = pbr?.roughnessFactor ?? 1.0;
        const isUnlit = Boolean(matDef.extensions?.["KHR_materials_unlit"]);

        let mapTex: Texture2D | null = null;
        if (pbr?.baseColorTexture && gltf.textures) {
          const texDef = gltf.textures.at(pbr.baseColorTexture.index);
          if (texDef?.source !== undefined) {
            mapTex = loadedTextures.at(texDef.source) ?? null;
          }
        }

        const ctx: GLTFMaterialContext = {
          name: matDef.name ?? "GLTFMaterial",
          color: colorFactor,
          map: mapTex,
          metallic,
          roughness,
          unlit: isUnlit,
          doubleSided: Boolean(matDef.doubleSided),
          transparent: matDef.alphaMode === "BLEND",
        };

        // 如果外部传了自定义工厂，优先用外部的；否则按模型属性自动挑选最佳材质！
        const mat = materialFactory
          ? materialFactory(ctx)
          : this.createDefaultMaterial(ctx);

        // 高光反射材质
        // const mat = new PhongMaterial({
        //   color: colorFactor,
        //   map: mapTex,
        //   shininess: 48,
        //   specularStrength: 0.9,
        //   cullMode: matDef.doubleSided ? "none" : "back",
        //   transparent: matDef.alphaMode === "BLEND",
        // });

        mat.name = ctx.name;
        loadedMaterials.push(mat);
      }
    }

    const fallbackMatColor: [number, number, number, number] = [
      0.85, 0.85, 0.85, 1,
    ];
    const defaultMaterial = new LambertMaterial({ color: fallbackMatColor });

    // 3. 构建网格列表
    const loadedMeshes: Array<
      Array<{ geometry: Geometry; material: Material }>
    > = [];
    if (gltf.meshes) {
      for (const meshDef of gltf.meshes) {
        const primitives: Array<{ geometry: Geometry; material: Material }> =
          [];

        for (const prim of meshDef.primitives) {
          const geo = new Geometry(this.device);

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

        loadedMeshes.push(primitives);
      }
    }

    // 4. 构建场景节点树
    const rootNode = new Node3D();
    rootNode.name = "GLB_Root";

    const buildNode = (nodeIndex: number): Node3D => {
      const nodeDef = gltf.nodes?.at(nodeIndex);
      const node = new Node3D();
      if (!nodeDef) return node;

      node.name = nodeDef.name ?? `Node_${nodeIndex}`;

      if (nodeDef.matrix) {
        const m = new Float32Array(nodeDef.matrix);
        mat4.getTranslation(m, node.position);
        mat4.getScaling(m, node.scale);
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
          const euler = quatToEulerYXZ(nodeDef.rotation);
          node.setRotation(euler[0], euler[1], euler[2]);
        }
      }

      if (nodeDef.mesh !== undefined) {
        const prims = loadedMeshes.at(nodeDef.mesh);
        if (prims) {
          for (const p of prims) {
            const meshNode = new Mesh(p.geometry, p.material);
            node.add(meshNode);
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

    const sceneIdx = gltf.scene ?? 0;
    const sceneDef = gltf.scenes?.at(sceneIdx);
    if (sceneDef?.nodes) {
      for (const rootIdx of sceneDef.nodes) {
        rootNode.add(buildNode(rootIdx));
      }
    }

    return rootNode;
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
    if (!acc || acc.bufferView === undefined) {
      throw new Error(`无效的 Accessor: ${accessorIdx}`);
    }
    const bv = gltf.bufferViews?.at(acc.bufferView);
    if (!bv) {
      throw new Error(`无效的 BufferView: ${acc.bufferView}`);
    }

    const numComps = TYPE_COUNT[acc.type] ?? 3;
    const compSize = COMPONENT_SIZE[acc.componentType] ?? 4;
    const elementBytes = numComps * compSize;
    const stride = bv.byteStride ?? elementBytes;
    const startByte =
      bin.byteOffset + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);

    const out = new Float32Array(acc.count * numComps);
    const dataView = new DataView(bin.buffer);

    for (let i = 0; i < acc.count; i++) {
      const elemOffset = startByte + i * stride;
      for (let c = 0; c < numComps; c++) {
        out[i * numComps + c] = dataView.getFloat32(elemOffset + c * 4, true);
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
    };

    // 情况 1：模型声明了 Unlit 无光照 -> 自动用 BasicMaterial
    if (ctx.unlit) {
      return new BasicMaterial(commonOpts);
    }

    // 情况 2：非金属且极其粗糙（如泥土、石块、布料） -> 自动用省算力的 LambertMaterial
    if (ctx.metallic <= 0.05 && ctx.roughness >= 0.85) {
      return new LambertMaterial(commonOpts);
    }

    // 情况 3：带有金属感或光滑表面 -> 自动用 PhongMaterial，并根据粗糙度自动换算高光锐利度
    const smoothness = 1.0 - Math.max(0, Math.min(1, ctx.roughness));
    const shininess = Math.max(8, Math.pow(smoothness, 2) * 128);
    const specularStrength = 0.3 + ctx.metallic * 0.9;

    return new PhongMaterial({
      ...commonOpts,
      shininess,
      specularStrength,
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
function quatToEulerYXZ(
  q: [number, number, number, number],
): [number, number, number] {
  const m = mat4.fromQuat(quat.fromValues(q[0], q[1], q[2], q[3]));
  const m12 = m.at(9) ?? 0;
  const rx = Math.asin(-Math.max(-1, Math.min(1, m12)));
  let ry = 0;
  let rz = 0;
  if (Math.abs(m12) < 0.99999) {
    ry = Math.atan2(m.at(8) ?? 0, m.at(10) ?? 0);
    rz = Math.atan2(m.at(1) ?? 0, m.at(5) ?? 0);
  } else {
    ry = Math.atan2(-(m.at(2) ?? 0), m.at(0) ?? 0);
  }
  return [rx, ry, rz];
}
