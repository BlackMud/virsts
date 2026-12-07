import { quat, mat4 } from "wgpu-matrix";
import { Texture2D } from "../core/Texture";
import { Node3D } from "../scene/Node3D";
import { Geometry } from "../scene/Geometry";
import { LambertMaterial, Material, PhongMaterial } from "../scene/Material";
import { Mesh } from "../scene/Mesh";

interface GLTFJson {
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: Array<{
    name?: string;
    children?: number[];
    mesh?: number;
    translation?: [number, number, number];
    rotation?: [number, number, number, number];
    scale?: [number, number, number];
    matrix?: number[];
  }>;
  meshes?: Array<{
    name?: string;
    primitives: Array<{
      attributes: Record<string, number>;
      indices?: number;
      material?: number;
    }>;
  }>;
  materials?: Array<{
    name?: string;
    doubleSided?: boolean;
    alphaMode?: "OPAQUE" | "MASK" | "BLEND";
    pbrMetallicRoughness?: {
      baseColorFactor?: [number, number, number, number];
      baseColorTexture?: { index: number };
    };
  }>;
  textures?: Array<{ source?: number }>;
  images?: Array<{
    bufferView?: number;
    mimeType?: string;
    uri?: string;
  }>;
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    count: number;
    type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT4";
  }>;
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
  public async load(url: string): Promise<Node3D> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`加载 GLB 失败 (${response.status}): ${url}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return this.parseGLB(arrayBuffer);
  }

  /**
   * 解析 GLB 文件的 ArrayBuffer 并构建 Node3D 场景
   * @param buffer - GLB 文件的 ArrayBuffer
   * @throws 如果 GLB 文件无效或缺少必要的数据块
   */
  public async parseGLB(buffer: ArrayBuffer): Promise<Node3D> {
    const view = new DataView(buffer);

    const magic = view.getUint32(0, true);
    if (magic !== 0x46546c67) {
      throw new Error("无效的 GLB 文件：Magic 标识不匹配");
    }
    const version = view.getUint32(4, true);
    if (version !== 2) {
      throw new Error(`不支持的 glTF 版本: ${version}`);
    }

    let offset = 12;
    let jsonChunk: GLTFJson | null = null;
    let binChunk: Uint8Array | null = null;

    while (offset < buffer.byteLength) {
      const chunkLength = view.getUint32(offset, true);
      const chunkType = view.getUint32(offset + 4, true);
      const chunkData = new Uint8Array(buffer, offset + 8, chunkLength);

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

    return this.buildScene(jsonChunk, binChunk);
  }

  private async buildScene(gltf: GLTFJson, bin: Uint8Array): Promise<Node3D> {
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
        const defaultColor = new Array(1, 1, 1, 1) as [
          number,
          number,
          number,
          number,
        ];
        const colorFactor = pbr?.baseColorFactor ?? defaultColor;
        let mapTex: Texture2D | null = null;

        if (pbr?.baseColorTexture && gltf.textures) {
          const texDef = gltf.textures.at(pbr.baseColorTexture.index);
          if (texDef?.source !== undefined) {
            mapTex = loadedTextures.at(texDef.source) ?? null;
          }
        }

        // const mat = new LambertMaterial({
        //   color: colorFactor,
        //   map: mapTex,
        //   cullMode: matDef.doubleSided ? "none" : "back",
        //   transparent: matDef.alphaMode === "BLEND",
        // });

        // 高光反射材质
        const mat = new PhongMaterial({
          color: colorFactor,
          map: mapTex,
          shininess: 48,
          specularStrength: 0.9,
          cullMode: matDef.doubleSided ? "none" : "back",
          transparent: matDef.alphaMode === "BLEND",
        });

        mat.name = matDef.name ?? "GLTFMaterial";
        loadedMaterials.push(mat);
      }
    }

    const fallbackMatColor = [0.85, 0.85, 0.85, 1];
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
