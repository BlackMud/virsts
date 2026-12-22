import {
  VertexBuffer,
  IndexBuffer,
  type IVertexBuffer,
  type IIndexBuffer,
} from "../core/buffer";
import { Box3 } from "./BoundingBox";

/**
 * 开发视锥体剔除（Frustum Culling），只需在 SceneBatcher 中添加六平面检测  
 * 就能在大规模场景下自动跳过屏幕外物体的矩阵上传与绘制，无需修改任何着色器。  
 *
 * 核心原理：Gribb-Hartmann 六平面提取 + AABB 包围盒检测  
 * - 1. 提取六平面：直接从相机的 viewProjectionMatrix（列主序 4×4 矩阵）中提取左、右、下、上、近、远 6 个裁剪平面  
 *      注意适配 WebGPU 的近平面深度 Z >= 0）。
 * - 2. 局部包围盒缓存 + 世界包围盒变换：在 Geometry 中缓存局部空间的 localBox（只算一次）；  
 *      每帧渲染时仅用当前 mesh.worldMatrix 的 3×3 绝对值矩阵快速推导出世界空间的 worldBox（免去遍历所有顶点的开销）。
 * - 3. 投影半径检测（P-Vertex 判定）：
 *      只需计算包围盒半长 extents 在平面法线上的投影半径 r，若球心到平面距离 d < -r  
 *      说明整个包围盒完全在视锥体之外，直接剔除！
 */

/**
 * 顶点名称
 */
export type vertexName =
  | "position"
  | "normal"
  | "uv"
  | "color"
  | "joints"
  | "weights";

/**
 * 引擎标准顶点属性端口规范（与 WGSL @location 一一对应）
 */
export const ATTRIBUTE_LOCATIONS: Record<vertexName, number> = {
  position: 0,
  normal: 1,
  uv: 2,
  color: 3,
  joints: 4,
  weights: 5,
};

/**
 * 顶点属性条目，封装顶点属性和索引缓冲的管理
 * 因为 Geometry 采用分缓冲存储（SoA）模式，每个顶点属性都对应一个独立的 GPUBuffer
 * 支持按属性名设置顶点数据，自动生成 GPUBuffer 并维护布局信息
 * 适用于渲染管线中需要绑定顶点缓冲和索引缓冲的场景
 *
 * @param name 顶点属性名（如 "position" | "normal" | "uv" | "color"）
 * @param slot 顶点属性槽位编号（对应 setVertexBuffer 的 slot）
 * @param shaderLocation 对应 WGSL @location 编号
 * @param itemSize 每个顶点的 float 分量数量（如 vec3 为 3，vec2 为 2）
 * @param buffer 顶点缓冲对象（实现 IVertexBuffer 接口）
 * @param layout 顶点缓冲布局信息（GPUVertexBufferLayout）  
 */
export interface VertexAttributeEntry {
  name: vertexName;
  slot: number;
  shaderLocation: number;
  itemSize: number;
  buffer: IVertexBuffer;
  layout: GPUVertexBufferLayout;
}

/**
 * 一个 RenderPass 内的顶点 / 索引绑定缓存。GPURenderPassEncoder 的绑定状态在
 * 新 RenderPass 开始时重置，因此调用方必须在每个 Pass 开始前 reset。
 */
export interface GeometryBindCache {
  readonly vertexBuffers: Array<GPUBuffer | null>;
  indexBuffer: GPUBuffer | null;
  indexFormat: GPUIndexFormat | null;
}

export interface GeometryBindStats {
  vertexBindCalls: number;
  indexBindCalls: number;
}

export function createGeometryBindCache(): GeometryBindCache {
  return {
    vertexBuffers: [],
    indexBuffer: null,
    indexFormat: null,
  };
}

export function resetGeometryBindCache(cache: GeometryBindCache): void {
  cache.vertexBuffers.length = 0;
  cache.indexBuffer = null;
  cache.indexFormat = null;
}

export class Geometry {
  private readonly device: GPUDevice;
  private readonly attributes = new Map<vertexName, VertexAttributeEntry>();
  private indexBuffer: IIndexBuffer | null = null;
  private cachedLayouts: GPUVertexBufferLayout[] = [];
  private isLayoutDirty = true;
  private positionLayoutAttr: VertexAttributeEntry | null = null;
  private positionLayoutCache: GPUVertexBufferLayout[] = [];

  // 保存cpu侧的顶点数据，通常用于存储外部加载的模型顶点位置信息
  private positionData: Float32Array | null = null;

  // 局部包围盒
  private _boundingBox: Box3 | null = null;

  /** 几何数据/布局版本：setAttribute / updateAttribute / setIndex 成功时递增，供阴影等下游缓存失效判断 */
  public version = 0;

  constructor(device: GPUDevice) {
    this.device = device;
  }

  /**
   * 设置或替换某个顶点属性（采用分缓冲存储 SoA 模式）
   *
   * @param name 属性名（如 "position" | "normal" | "uv"）
   * @param data 扁平化的 Float32Array
   * @param itemSize 每个顶点的分量数（vec3 填 3，vec2 填 2）
   * @param customLocation 可选：自定义 @location 编号（默认按标准表自动映射）
   * @throws {Error} 如果属性名未知且未提供 customLocation
   * @returns this
   * @example
   * ```
   * geometry.setAttribute("position", positions, 3);
   * geometry.setAttribute("normal", normals, 3);
   * ```
   */
  public setAttribute(
    name: vertexName,
    data: Float32Array,
    itemSize: number,
    customLocation?: number,
  ): this {
    if (!Number.isInteger(itemSize) || itemSize < 1 || itemSize > 4) {
      throw new RangeError(
        `setAttribute("${name}") 的 itemSize 必须是 1–4 的整数，当前为 ${itemSize}`,
      );
    }
    if (data.length % itemSize !== 0) {
      throw new RangeError(
        `setAttribute("${name}") 的 data.length ${data.length} 必须能被 itemSize ${itemSize} 整除`,
      );
    }
    if ((name === "joints" || name === "weights") && itemSize !== 4) {
      throw new RangeError(
        `setAttribute("${name}") 的 itemSize 必须为 4（vec4 蒙皮属性），当前为 ${itemSize}`,
      );
    }
    const vertexCount = data.length / itemSize;
    for (const [otherName, entry] of this.attributes) {
      if (otherName === name) continue;
      const otherCount = entry.buffer.vertexCount;
      if (!Number.isInteger(otherCount) || otherCount !== vertexCount) {
        throw new RangeError(
          `setAttribute("${name}") 顶点数 ${vertexCount} 与属性 "${otherName}" 的顶点数 ${otherCount} 不一致`,
        );
      }
    }
    const shaderLocation = customLocation ?? ATTRIBUTE_LOCATIONS[name];
    if (shaderLocation === undefined) {
      throw new Error(`未知的顶点属性 "${name}"，请传入 customLocation`);
    }

    if (name === "position") {
      this.positionData = data; // 记录cpu端顶点位置信息便于计算天包围盒
      this._boundingBox = null; // 顶点更新时使旧包围盒失效
    }

    const arrayStride = itemSize * 4; //计算步长
    const format: GPUVertexFormat =
      itemSize === 1 ? "float32" : (`float32x${itemSize}` as GPUVertexFormat); // 设置单次顶点索引长度

    // 如果已存在同名属性，复用其槽位编号
    const existing = this.attributes.get(name);
    const slot = existing ? existing.slot : this.attributes.size;

    // 销毁旧缓冲
    if (existing) {
      existing.buffer.destroy();
    }

    // 重建缓冲
    const buffer = new VertexBuffer(
      this.device,
      data,
      arrayStride,
      `geometry_${name}`,
    );

    // 设置顶点缓冲布局
    const layout: GPUVertexBufferLayout = {
      arrayStride,
      stepMode: "vertex",
      attributes: [
        {
          shaderLocation,
          offset: 0,
          format,
        },
      ],
    };

    // 设置几何体的属性
    this.attributes.set(name, {
      name,
      slot,
      shaderLocation,
      itemSize,
      buffer,
      layout,
    });

    // 将缓冲布局的标记设置为true
    this.isLayoutDirty = true;
    this.version++;
    return this;
  }

  /**
   * 原地更新已有属性的数据（适合动态形变网格，不重建 GPUBuffer）
   *
   * 要求新数据与现有缓冲字节数一致（顶点数量不能通过本方法改变，顶点数变化请用 setAttribute 重建）。
   * 仅更新 position 时才会同步 CPU 侧位置数据并失效 AABB 缓存；更新其它属性不影响包围盒。
   *
   * @param name - 属性名
   * @param data - 新的属性数据
   * @returns this 返回几何体实例，支持链式调用
   * @throws {Error} 如果属性不存在或不是 VertexBuffer
   * @throws {RangeError} 如果新数据与现有缓冲的字节数不一致
   */
  public updateAttribute(name: vertexName, data: Float32Array): this {
    const entry = this.attributes.get(name);
    if (!entry) {
      throw new Error(`无法更新不存在的属性: ${name}`);
    }
    if (!(entry.buffer instanceof VertexBuffer)) {
      throw new Error(`属性 "${name}" 不是静态 VertexBuffer，无法原地更新`);
    }
    if (data.byteLength !== entry.buffer.byteLength) {
      throw new RangeError(
        `无法原地更新属性 "${name}"：新数据 ${data.byteLength} 字节，` +
          `现有缓冲 ${entry.buffer.byteLength} 字节；顶点数量变化请使用 setAttribute 重建`,
      );
    }

    entry.buffer.write(data);
    if (name === "position") {
      // 包围盒与 Box3.setFromObject 都从 positionData 计算，必须同步成新的 CPU 数组
      this.positionData = data;
      this._boundingBox = null;
    }
    this.version++;
    return this;
  }

  /**
   * 设置索引缓冲（支持 Uint16Array 或 Uint32Array）
   * 有待优化
   *
   * @param indices - 索引数据
   * @returns this
   */
  public setIndex(indices: Uint16Array | Uint32Array): this {
    if (indices.length > 0) {
      const firstAttr = this.attributes.values().next().value as
        VertexAttributeEntry | undefined;
      if (firstAttr) {
        const vertexCount = firstAttr.buffer.vertexCount;
        let maxIndex = -1;
        for (let i = 0; i < indices.length; i++) {
          const index = indices[i] ?? 0;
          if (index > maxIndex) maxIndex = index;
        }
        if (maxIndex >= vertexCount) {
          throw new RangeError(
            `setIndex 索引越界：最大索引 ${maxIndex}，当前顶点数 ${vertexCount}`,
          );
        }
      }
    }
    if (this.indexBuffer) {
      this.indexBuffer.destroy();
    }
    this.indexBuffer = new IndexBuffer(this.device, indices, "geometry_index");
    this.version++;
    return this;
  }

  /**
   * 获取所有顶点的位置
   * @returns  返回顶点位置信息
   */
  public getPositions(): Float32Array | null {
    return this.positionData;
  }

  /** 是否同时具备 JOINTS_0 / WEIGHTS_0 蒙皮顶点属性（vec4 float32）。 */
  public get hasSkinAttributes(): boolean {
    return this.attributes.has("joints") && this.attributes.has("weights");
  }

  /**
   * 获取供 PipelineCache 使用的顶点缓冲布局数组（按 slot 顺序排列）
   * @returns 返回顶点缓冲布局数组
   */
  public getVertexBufferLayouts(): GPUVertexBufferLayout[] {
    if (this.isLayoutDirty) {
      //按slot排序
      const sorted = Array.from(this.attributes.values()).sort(
        (a, b) => a.slot - b.slot,
      );
      this.cachedLayouts = sorted.map((item) => item.layout);
      this.isLayoutDirty = false;
    }
    return this.cachedLayouts;
  }

  /**
   * 仅含 position 的顶点缓冲布局（供阴影深度 Pass 使用）。
   * 返回的数组固定把 position 作为 vertex buffer slot 0 的布局描述，
   * 与 bindPosition() 绑定到 slot 0 的行为对应。
   */
  public getPositionVertexBufferLayouts(): GPUVertexBufferLayout[] {
    const attr = this.attributes.get("position");
    if (!attr) {
      this.positionLayoutAttr = null;
      this.positionLayoutCache.length = 0;
      return this.positionLayoutCache;
    }
    if (this.positionLayoutAttr !== attr) {
      this.positionLayoutAttr = attr;
      this.positionLayoutCache = [attr.layout];
    }
    return this.positionLayoutCache;
  }

  /**
   * 在 RenderPass 中自动绑定所有属性槽位与索引缓冲
   * @param - 传入要绑定的渲染通道命令编码器
   * @param cache - 可选的当前 Pass 绑定缓存；命中时跳过重复 setVertexBuffer / setIndexBuffer
   * @param stats - 可选的调用计数对象（记录实际发出的绑定调用）
   */
  public bind(
    pass: GPURenderPassEncoder,
    cache?: GeometryBindCache,
    stats?: GeometryBindStats,
  ): void {
    for (const attr of this.attributes.values()) {
      const rawBuffer = attr.buffer.rawBuffer;
      if (cache && cache.vertexBuffers[attr.slot] === rawBuffer) continue;
      pass.setVertexBuffer(attr.slot, rawBuffer);
      if (cache) cache.vertexBuffers[attr.slot] = rawBuffer;
      if (stats) stats.vertexBindCalls++;
    }
    this.bindIndexBuffer(pass, cache, stats);
  }

  /**
   * 阴影深度 Pass 专用：只绑定 position（按 position-only layout 处理为 slot 0）与索引缓冲。
   */
  public bindPosition(
    pass: GPURenderPassEncoder,
    cache?: GeometryBindCache,
    stats?: GeometryBindStats,
  ): void {
    const attr = this.attributes.get("position");
    if (!attr) return;
    const rawBuffer = attr.buffer.rawBuffer;
    if (!cache || cache.vertexBuffers[0] !== rawBuffer) {
      pass.setVertexBuffer(0, rawBuffer);
      if (cache) cache.vertexBuffers[0] = rawBuffer;
      if (stats) stats.vertexBindCalls++;
    }
    this.bindIndexBuffer(pass, cache, stats);
  }

  private bindIndexBuffer(
    pass: GPURenderPassEncoder,
    cache?: GeometryBindCache,
    stats?: GeometryBindStats,
  ): void {
    if (this.indexBuffer) {
      const rawBuffer = this.indexBuffer.rawBuffer;
      const format = this.indexBuffer.indexFormat;
      if (
        cache &&
        cache.indexBuffer === rawBuffer &&
        cache.indexFormat === format
      ) {
        return;
      }
      pass.setIndexBuffer(rawBuffer, format);
      if (cache) {
        cache.indexBuffer = rawBuffer;
        cache.indexFormat = format;
      }
      if (stats) stats.indexBindCalls++;
    }
  }

  /**
   * 执行绘制调用（自动区分索引绘制与非索引绘制，支持传入 firstInstance 索引模型矩阵）
   * @param pass - 渲染通道命令编码器，用来执行绘制调用的
   * @param instanceCount - 要绘制的实例个数。
   * @param firstInstance - 第一个绘制的实例索引编号
   */
  public draw(
    pass: GPURenderPassEncoder,
    instanceCount = 1,
    firstInstance = 0,
  ): void {
    if (this.indexBuffer) {
      pass.drawIndexed(
        this.indexBuffer.indexCount,
        instanceCount,
        0,
        0,
        firstInstance,
      );
    } else {
      const posAttr = this.attributes.get("position");
      if (posAttr) {
        pass.draw(posAttr.buffer.vertexCount, instanceCount, 0, firstInstance);
      }
    }
  }

  /**
   * 获取几何体局部空间的 AABB 包围盒（惰性计算并缓存）  
   * 当调用setAttribute,updateAttribute方法时都会将缓存置空重新计算  
   * 时间复杂度:O(n)  
   */
  public get boundingBox(): Box3 {
    if (!this._boundingBox) {
      const box = new Box3();
      const data = this.positionData;
      if (data) {
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        for (let i = 0; i < data.length; i += 3) {
          const x = data[i] ?? 0;
          const y = data[i + 1] ?? 0;
          const z = data[i + 2] ?? 0;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (z < minZ) minZ = z;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          if (z > maxZ) maxZ = z;
        }
        if (minX <= maxX && minY <= maxY && minZ <= maxZ) {
          box.min[0] = minX;
          box.min[1] = minY;
          box.min[2] = minZ;
          box.max[0] = maxX;
          box.max[1] = maxY;
          box.max[2] = maxZ;
        }
      }
      if (box.isEmpty()) {
        box.expandByPoint(-0.5, -0.5, -0.5).expandByPoint(0.5, 0.5, 0.5);
      }
      this._boundingBox = box;
    }
    return this._boundingBox;
  }

  /**
   * 获取顶点属性的顶点数量
   */
  public getVertexCount(name: vertexName): number | undefined {
    return this.attributes.get(name)?.buffer.vertexCount;
  }

  /**
   * 获取顶点属性的步长
   */
  public getVertexArrayStride(name: vertexName): number | undefined {
    return this.attributes.get(name)?.buffer.arrayStride;
  }

  /**
   * 销毁几何体的资源
   */
  public destroy(): void {
    for (const attr of this.attributes.values()) {
      attr.buffer.destroy();
    }
    this.attributes.clear();
    this.indexBuffer?.destroy();
    this.indexBuffer = null;
  }

  // ==========================================================================
  // 内置基础几何体工厂方法
  // ==========================================================================

  /**
   * 创建标准立方体（含 position, normal, uv）
   */
  static createBox(
    device: GPUDevice,
    width = 1,
    height = 1,
    depth = 1,
  ): Geometry {
    const hw = width * 0.5;
    const hh = height * 0.5;
    const hd = depth * 0.5;

    // prettier-ignore
    const positions = new Float32Array([
      // 前 (+Z)
      -hw, -hh,  hd,   hw, -hh,  hd,   hw,  hh,  hd,  -hw,  hh,  hd,
      // 后 (-Z)
       hw, -hh, -hd,  -hw, -hh, -hd,  -hw,  hh, -hd,   hw,  hh, -hd,
      // 上 (+Y)
      -hw,  hh,  hd,   hw,  hh,  hd,   hw,  hh, -hd,  -hw,  hh, -hd,
      // 下 (-Y)
      -hw, -hh, -hd,   hw, -hh, -hd,   hw, -hh,  hd,  -hw, -hh,  hd,
      // 右 (+X)
       hw, -hh,  hd,   hw, -hh, -hd,   hw,  hh, -hd,   hw,  hh,  hd,
      // 左 (-X)
      -hw, -hh, -hd,  -hw, -hh,  hd,  -hw,  hh,  hd,  -hw,  hh, -hd,
    ]);

    // prettier-ignore
    const normals = new Float32Array([
       0,  0,  1,   0,  0,  1,   0,  0,  1,   0,  0,  1,
       0,  0, -1,   0,  0, -1,   0,  0, -1,   0,  0, -1,
       0,  1,  0,   0,  1,  0,   0,  1,  0,   0,  1,  0,
       0, -1,  0,   0, -1,  0,   0, -1,  0,   0, -1,  0,
       1,  0,  0,   1,  0,  0,   1,  0,  0,   1,  0,  0,
      -1,  0,  0,  -1,  0,  0,  -1,  0,  0,  -1,  0,  0,
    ]);

    // prettier-ignore
    const uvs = new Float32Array([
      0, 1,  1, 1,  1, 0,  0, 0,
      0, 1,  1, 1,  1, 0,  0, 0,
      0, 1,  1, 1,  1, 0,  0, 0,
      0, 1,  1, 1,  1, 0,  0, 0,
      0, 1,  1, 1,  1, 0,  0, 0,
      0, 1,  1, 1,  1, 0,  0, 0,
    ]);

    // prettier-ignore
    const indices = new Uint16Array([
       0,  1,  2,   0,  2,  3,
       4,  5,  6,   4,  6,  7,
       8,  9, 10,   8, 10, 11,
      12, 13, 14,  12, 14, 15,
      16, 17, 18,  16, 18, 19,
      20, 21, 22,  20, 22, 23,
    ]);

    return new Geometry(device)
      .setAttribute("position", positions, 3)
      .setAttribute("normal", normals, 3)
      .setAttribute("uv", uvs, 2)
      .setIndex(indices);
  }

  /**
   * 创建 XZ 平面（默认朝向 +Y 轴，适合做地面）
   * @param device - 宽度(水平x轴)
   * @param depth - 深度(前后z轴)
   * @return 返回几何体的实例
   */
  static createPlane(device: GPUDevice, width = 1, depth = 1): Geometry {
    const hw = width * 0.5;
    const hd = depth * 0.5;

    // prettier-ignore
    const positions = new Float32Array([
      -hw, 0,  hd,
       hw, 0,  hd,
       hw, 0, -hd,
      -hw, 0, -hd,
    ]);

    // prettier-ignore
    const normals = new Float32Array([
      0, 1, 0,
      0, 1, 0,
      0, 1, 0,
      0, 1, 0,
    ]);

    // prettier-ignore
    const uvs = new Float32Array([
      0, 1,
      1, 1,
      1, 0,
      0, 0,
    ]);

    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);

    return new Geometry(device)
      .setAttribute("position", positions, 3)
      .setAttribute("normal", normals, 3)
      .setAttribute("uv", uvs, 2)
      .setIndex(indices);
  }

  /**
   * 创建标准 UV 经纬度球体几何体（支持平滑法线与自定义分段精度）
   * @param device GPUDevice
   * @param radius 球体半径（默认 0.5，直径为 1）
   * @param widthSegments 水平经线分段数（默认 32，越大越圆滑）
   * @param heightSegments 垂直纬线分段数（默认 24）
   */
  static createSphere(
    device: GPUDevice,
    radius = 0.5,
    widthSegments = 32,
    heightSegments = 24,
  ): Geometry {
    const wSegs = Math.max(3, Math.floor(widthSegments));
    const hSegs = Math.max(2, Math.floor(heightSegments));

    const vertexCount = (wSegs + 1) * (hSegs + 1);
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);

    let ptr3 = 0;
    let ptr2 = 0;

    // 1. 生成经纬度网格顶点（从北极 y = +radius 到南极 y = -radius）
    for (let y = 0; y <= hSegs; y++) {
      const v = y / hSegs;
      const phi = v * Math.PI; // 极角：0 (北极) -> PI (南极)
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);

      for (let x = 0; x <= wSegs; x++) {
        const u = x / wSegs;
        const theta = u * Math.PI * 2; // 方位角：0 -> 2*PI

        // 单位球面法线向量（同时也是球心出发的方向）
        const nx = -Math.cos(theta) * sinPhi;
        const ny = cosPhi;
        const nz = Math.sin(theta) * sinPhi;

        positions[ptr3] = nx * radius;
        positions[ptr3 + 1] = ny * radius;
        positions[ptr3 + 2] = nz * radius;

        normals[ptr3] = nx;
        normals[ptr3 + 1] = ny;
        normals[ptr3 + 2] = nz;

        uvs[ptr2] = u;
        uvs[ptr2 + 1] = v;

        ptr3 += 3;
        ptr2 += 2;
      }
    }

    // 2. 生成逆时针绕序的三角形索引（确保正面朝外）
    const indexCount = wSegs * hSegs * 6;
    const indices =
      vertexCount > 65535
        ? new Uint32Array(indexCount)
        : new Uint16Array(indexCount);

    let idxPtr = 0;
    const stride = wSegs + 1;

    for (let y = 0; y < hSegs; y++) {
      for (let x = 0; x < wSegs; x++) {
        const a = y * stride + x;
        const b = a + 1;
        const c = (y + 1) * stride + x;
        const d = c + 1;

        // 逆时针三角形 1 (a -> c -> b)
        indices[idxPtr++] = a;
        indices[idxPtr++] = c;
        indices[idxPtr++] = b;

        // 逆时针三角形 2 (b -> c -> d)
        indices[idxPtr++] = b;
        indices[idxPtr++] = c;
        indices[idxPtr++] = d;
      }
    }

    const geo = new Geometry(device);
    geo.setAttribute("position", positions, 3);
    geo.setAttribute("normal", normals, 3);
    geo.setAttribute("uv", uvs, 2);
    geo.setIndex(indices);
    return geo;
  }
}
