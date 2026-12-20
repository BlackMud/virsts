import type {
  IGPUBuffer,
  IIndexBuffer,
  IVertexBuffer,
  TypedArray,
} from "./BufferInterfaces";

/**
 * 定义一个管理GPUBuffer的包装类
 */
export class GPUBufferWrapper implements IGPUBuffer {
  public readonly buffer: GPUBuffer;
  public readonly byteLength: number;
  protected readonly device: GPUDevice;

  constructor(
    device: GPUDevice,
    byteLength: number,
    usage: GPUBufferUsageFlags,
    label = "gpu buffer",
  ) {
    this.device = device;
    this.byteLength = Math.ceil(byteLength / 4) * 4;
    this.buffer = device.createBuffer({
      label,
      size: this.byteLength,
      usage,
    });
  }

  write(data: TypedArray, byteOffset = 0): void {
    // WebGPU 要求 writeBuffer 的 bufferOffset 为 4 的倍数，且写入内容长度为 4 的倍数
    if (byteOffset < 0 || byteOffset % 4 !== 0) {
      throw new RangeError(
        `writeBuffer 的 bufferOffset 必须是非负的 4 的倍数，当前为: ${byteOffset}`,
      );
    }
    if (byteOffset + data.byteLength > this.byteLength) {
      throw new RangeError(
        `writeBuffer 越界: offset ${byteOffset} + size ${data.byteLength} > buffer ${this.byteLength}`,
      );
    }

    // 典型场景：Uint16Array 索引数量为奇数（如 3 个索引 = 6 字节）时不满足 4 字节对齐。
    // 此时复制到临时缓冲并补齐尾部 0；GPUBuffer 容量已在构造时向上对齐到 4 字节，可安全多写这些填充字节。
    if (data.byteOffset % 4 !== 0 || data.byteLength % 4 !== 0) {
      const padded = new Uint8Array(Math.ceil(data.byteLength / 4) * 4);
      padded.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      this.device.queue.writeBuffer(
        this.buffer,
        byteOffset,
        padded.buffer,
        0,
        padded.byteLength,
      );
      return;
    }

    this.device.queue.writeBuffer(
      this.buffer,
      byteOffset,
      data.buffer as ArrayBuffer,
      data.byteOffset,
      data.byteLength,
    );
  }

  get rawBuffer(): GPUBuffer {
    return this.buffer;
  }

  destroy(): void {
    this.buffer.destroy();
  }
}

/**
 * 静态顶点缓冲 (Vertex Buffer)
 *
 */
export class VertexBuffer extends GPUBufferWrapper implements IVertexBuffer {
  /** 顶点数量 */
  public readonly vertexCount: number;
  /** 顶点属性的步长（每个顶点占用的字节数） */
  public readonly arrayStride: number;

  constructor(
    device: GPUDevice,
    data: Float32Array,
    arrayStride: number,
    label = "vertex buffer",
  ) {
    if (
      !Number.isInteger(arrayStride) ||
      arrayStride <= 0 ||
      arrayStride % 4 !== 0
    ) {
      throw new RangeError(
        `VertexBuffer 的 arrayStride 必须是正的 4 的倍数，当前为 ${arrayStride}`,
      );
    }
    if (data.byteLength % arrayStride !== 0) {
      throw new RangeError(
        `VertexBuffer 数据字节数 ${data.byteLength} 必须是 arrayStride ${arrayStride} 的整数倍`,
      );
    }
    super(
      device,
      data.byteLength,
      GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      label,
    );
    this.arrayStride = arrayStride;
    this.vertexCount = data.byteLength / arrayStride;
    this.write(data);
  }
}

/**
 * 静态索引缓冲 (Index Buffer)
 */
export class IndexBuffer extends GPUBufferWrapper implements IIndexBuffer {
  /** 索引数量 */
  public readonly indexCount: number;
  /** 索引的格式类型 */
  public readonly indexFormat: GPUIndexFormat;

  constructor(
    device: GPUDevice,
    data: Uint16Array | Uint32Array,
    label = "index buffer",
  ) {
    super(
      device,
      data.byteLength,
      GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      label,
    );
    this.indexCount = data.length;
    this.indexFormat = data instanceof Uint32Array ? "uint32" : "uint16";
    this.write(data);
  }
}

/**
 * 静态统一缓冲（Uniform Buffer）
 *
 */
export class UniformBuffer extends GPUBufferWrapper {
  public readonly data: Float32Array;

  constructor(device: GPUDevice, floatCount: number, label = "uniform buffer") {
    super(
      device,
      floatCount * 4,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      label,
    );
    this.data = new Float32Array(this.byteLength / 4);
  }

  set(values: ArrayLike<number>, floatOffset = 0): void {
    this.data.set(values, floatOffset);
  }

  upload(): void {
    this.write(this.data);
  }
}
