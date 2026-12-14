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
