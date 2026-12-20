import type { IGPUBuffer, IVertexBuffer } from "./BufferInterfaces";
import { GPUBufferWrapper } from "./StaticBuffers";

/**
 * 定义一个动态缓冲抽象基类  
 * 该类封装了通用的方法和属性  
 * 通用的方法包括：缓冲的初始化，分配，容量检查和自动扩容，更新，销毁，重置游标  
 * 抽象方法onBufferReallocated(): 当触发容量扩充时，要重新设置绑定组
 */
export abstract class DynamicBufferBase implements IGPUBuffer {
  protected readonly device: GPUDevice;
  protected readonly usage: GPUBufferUsageFlags;
  protected readonly label: string;

  protected capacity: number; // 当前缓冲的容量（元素数量）
  protected currentCursor = 0; // 当前帧已使用的元素数量
  protected bufferWrapper!: GPUBufferWrapper; // GPUBufferWrapper 实例，用于管理 GPUBuffer
  protected data!: Float32Array; // 用于 CPU 端写入数据的临时数组
  /** GPU 缓冲中已与 CPU 侧 data 一致的前缀元素数量（上传状态，不随 resetFrame 清零） */
  protected uploadedCount = 0;
  /** 待上传的元素区间 [dirtyStart, dirtyEnd)，左闭右开；仅 upload 后清空 */
  private dirtyStart = 0;
  private dirtyEnd = 0;

  /** 每个元素的字节数（如 vec3 为 12，vec4 为 16）*/
  public readonly elementByteSize: number;
  /** 每个元素的 float 数量（如 vec3 为 3，vec4 为 4）*/
  public readonly elementFloatCount: number;

  /**
   * 动态缓冲构造函数
   *
   * @param device - GPUDevice 实例
   * @param elementByteSize - 每个元素的字节大小（如 vec3 为 12，vec4 为 16）
   * @param initialCapacity - 初始容量（元素数量），缓冲会根据需要动态增长
   * @param usage - GPUBufferUsageFlags，指定缓冲的用途，如 GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
   * @param label - 缓冲标签，用于调试
   */
  constructor(
    device: GPUDevice,
    elementByteSize: number,
    initialCapacity: number,
    usage: GPUBufferUsageFlags,
    label: string,
  ) {
    this.device = device;
    this.usage = usage;
    this.label = label;
    this.elementByteSize = elementByteSize;
    this.elementFloatCount = elementByteSize / 4;
    this.capacity = Math.max(1, initialCapacity);
  }

  /**
   * 初始化存储空间，创建 GPUBufferWrapper 并分配初始容量
   * 子类可以在此方法中进行额外的初始化操作，如创建绑定组等
   */
  protected initStorage(): void {
    this.allocateStorage(this.capacity);
  }

  /**
   * 分配新的存储空间，并将旧数据复制到新缓冲中
   * 子类可以重写 onBufferReallocated 方法，在缓冲重新分配后更新绑定组或其他相关资源  
   * @param newCapacity - 新的容量（元素数量），必须大于当前容量
   *
   */
  private allocateStorage(newCapacity: number): void {
    const oldData = this.data;
    const oldWrapper = this.bufferWrapper;

    this.capacity = newCapacity;
    const totalBytes = this.capacity * this.elementByteSize;

    this.bufferWrapper = new GPUBufferWrapper(
      this.device,
      totalBytes,
      this.usage,
      this.label,
    );

    this.data = new Float32Array(totalBytes / 4);
    if (oldData) {
      this.data.set(
        oldData.subarray(0, Math.min(oldData.length, this.data.length)),
      );
    }
    this.onBufferReallocated();

    // 新的 GPUBuffer 没有旧缓冲的数据：已上传前缀失效，当前已用元素全部标记为待上传。
    // 注意必须在拷贝完 oldData 之后；后续 push 新槽位时仍会因 index >= uploadedCount 被标脏。
    this.uploadedCount = 0;
    this.dirtyStart = 0;
    this.dirtyEnd = this.currentCursor;

    // 延迟释放显存，等上一帧渲染完成后
    if (oldWrapper) {
      this.device.queue.onSubmittedWorkDone().then(() => {
        oldWrapper.destroy();
      });
    }
  }

  /**
   * 当缓冲重新分配时调用，子类可以在此方法中更新绑定组或其他相关资源
   */
  protected abstract onBufferReallocated(): void;

  /**
   * 确保缓冲区有足够的容量，如果当前容量不足，则重新分配缓冲区以满足需求
   *
   * @param requiredCount - 所需的元素数量
   */
  protected ensureCapacity(requiredCount: number): void {
    if (requiredCount <= this.capacity) return;
    let newCap = this.capacity * 2;
    while (newCap < requiredCount) {
      newCap *= 2;
    }
    this.allocateStorage(newCap);
  }

  /**
   * 重置当前帧的游标，通常在每帧开始时调用
   * 以便在新的一帧中重新使用缓冲区
   */
  resetFrame(): void {
    this.currentCursor = 0;
  }

  /**
   * 标记元素区间 [start, end) 为待上传，并合并到已有的脏区间。
   */
  protected markDirty(start: number, end: number): void {
    if (end <= start) return;
    if (this.dirtyEnd <= this.dirtyStart) {
      this.dirtyStart = start;
      this.dirtyEnd = end;
    } else {
      this.dirtyStart = Math.min(this.dirtyStart, start);
      this.dirtyEnd = Math.max(this.dirtyEnd, end);
    }
  }

  /**
   * 写入一个元素的数据；只有内容变化或该槽位尚未上传过时才标记为脏。
   */
  protected writeElement(index: number, values: ArrayLike<number>): void {
    const offset = index * this.elementFloatCount;
    let changed = index + 1 > this.uploadedCount;
    if (!changed) {
      // 只比较 values 实际覆盖的 float；DynamicUniformBuffer 的槽位有 256B 对齐填充，
      // 调用方通常只写入前几个 float（如 mat4 = 16 floats），不能把填充区当作数据比较。
      for (let i = 0; i < values.length; i++) {
        if (this.data[offset + i] !== values[i]) {
          changed = true;
          break;
        }
      }
    }
    this.data.set(values, offset);
    if (changed) this.markDirty(index, index + 1);
  }

  /**
   * 单次写入的 float 数量不能超过一个元素的对齐容量；
   * 短于容量仍允许（例如 DynamicUniformBuffer 只写 mat4 的 16 floats，槽位按 256B 对齐）。
   */
  protected assertElementValues(values: ArrayLike<number>): void {
    if (values.length > this.elementFloatCount) {
      throw new RangeError(
        `${this.label}: 写入数据长度 ${values.length} floats 超过每元素容量 ${this.elementFloatCount} floats`,
      );
    }
  }

  /**
   * 写入从 startIndex 开始的一段连续元素（用于顶点批量 push），同样与旧数据比较后只标脏变化区间。
   */
  protected writeElementRange(
    startIndex: number,
    values: ArrayLike<number>,
  ): void {
    const addedCount = values.length / this.elementFloatCount;
    let firstChanged = -1;
    let lastChangedEnd = -1;
    for (let e = 0; e < addedCount; e++) {
      const index = startIndex + e;
      let changed = index >= this.uploadedCount;
      if (!changed) {
        const offset = index * this.elementFloatCount;
        const valueOffset = e * this.elementFloatCount;
        for (let c = 0; c < this.elementFloatCount; c++) {
          if (this.data[offset + c] !== values[valueOffset + c]) {
            changed = true;
            break;
          }
        }
      }
      if (changed) {
        if (firstChanged === -1) firstChanged = index;
        lastChangedEnd = index + 1;
      }
    }
    this.data.set(values, startIndex * this.elementFloatCount);
    if (firstChanged !== -1) this.markDirty(firstChanged, lastChangedEnd);
  }

  /**
   * 将本帧脏区间上传到 GPU
   * 只有 push / allocate 写入的新值或变化元素对应的区间才会调用 writeBuffer；
   * 内容未变化的帧（例如静态场景）不会产生 GPU 上传。
   */
  upload(): void {
    if (this.dirtyEnd <= this.dirtyStart) return;
    const start = this.dirtyStart;
    const end = this.dirtyEnd;
    const startFloat = start * this.elementFloatCount;
    const endFloat = end * this.elementFloatCount;
    const slice = this.data.subarray(startFloat, endFloat);
    this.bufferWrapper.write(slice, start * this.elementByteSize);
    this.uploadedCount = Math.max(this.uploadedCount, end);
    this.dirtyStart = 0;
    this.dirtyEnd = 0;
  }

  /**获取缓冲buffer */
  get rawBuffer(): GPUBuffer {
    return this.bufferWrapper.buffer;
  }

  destroy(): void {
    this.bufferWrapper?.destroy();
  }
}

/**
 * 动态 uniform buffer，支持按元素动态增长容量和按帧重置游标
 * 适用于需要在 GPU 上进行读写操作的场景，如计算着色器中的数据交换
 * @example
 * const dynamicUBO = new DynamicUniformBuffer(device, 16 * 4, 2, "frame vp");  
 */
export class DynamicUniformBuffer extends DynamicBufferBase {
  public readonly bindGroupLayout: GPUBindGroupLayout;
  private bindGroup!: GPUBindGroup;

  constructor(
    device: GPUDevice,
    itemByteSize: number,
    initialCapacity = 256,
    label = "dynamic uniform buffer",
  ) {
    /**
     * 动态 uniform buffer 需要满足 GPU 的对齐要求，通常是 256 字节对齐
     * 因此我们需要将 itemByteSize 向上对齐到 device.limits.minUniformBufferOffsetAlignment
     * 以确保每个元素的起始地址都是对齐的，从而避免 GPU 报错或性能下降
     */
    const alignment = device.limits.minUniformBufferOffsetAlignment;
    const alignedByteSize = Math.ceil(itemByteSize / alignment) * alignment;

    super(
      device,
      alignedByteSize,
      initialCapacity,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      label,
    );

    this.bindGroupLayout = device.createBindGroupLayout({
      label: `${label} layout`,
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: {
            type: "uniform",
            hasDynamicOffset: true,
            minBindingSize: itemByteSize,
          },
        },
      ],
    });

    this.initStorage();
  }

  /**
   * 当缓冲重新分配时调用，更新绑定组或其他相关资源
   */
  protected override onBufferReallocated(): void {
    this.bindGroup = this.device.createBindGroup({
      label: `${this.label} bindGroup`,
      layout: this.bindGroupLayout,
      entries: [
        {
          binding: 0,
          resource: {
            buffer: this.bufferWrapper.buffer,
            offset: 0,
            size: this.elementByteSize,
          },
        },
      ],
    });
  }

  /**
   * 动态分配一个新的元素，如果当前容量不足，则自动扩容，并将数据写入缓冲区
   * @param values
   * @returns
   */
  allocateAndWrite(values: ArrayLike<number>): number {
    this.assertElementValues(values);
    this.ensureCapacity(this.currentCursor + 1);
    const slotIndex = this.currentCursor++;
    this.writeElement(slotIndex, values);
    return slotIndex * this.elementByteSize;
  }

  /**
   * 获取绑定组
   */
  get group(): GPUBindGroup {
    return this.bindGroup;
  }
}

/**
 * 动态存储缓冲区（Dynamic Storage Buffer），支持按元素动态增长容量和按帧重置游标
 * 适用于需要在 GPU 上进行读写操作的场景，如计算着色器中的数据交换
 * @example
 * const dynamicSBO = new DynamicStorageBuffer(device, 64, 4, false, "obj models");
 * 第一个参数是 GPUDevice  
 * 第二个参数是每个元素的字节大小（如 4x4 矩阵为 64 字节)  
 * 第三个参数是初始容量（元素数量）  
 * 第四个参数表示是否允许 GPU 端读写（true 为可读写，false 为只写）  
 * 第五个参数是缓冲标签，用于调试
 */
export class DynamicStorageBuffer extends DynamicBufferBase {
  /** 用于绑定到管线的 BindGroupLayout */
  public readonly bindGroupLayout: GPUBindGroupLayout;
  private bindGroup!: GPUBindGroup; // 用于绑定到管线的 BindGroup

  /**
   * 创建一个动态存储缓冲区实例
   *
   * @param device - GPUDevice 实例
   * @param itemByteSize - 每个元素的字节大小
   * @param initialCapacity - 初始容量（元素数量）
   * @param readWrite - 是否允许 GPU 端读写（true 为可读写，false 为只写）
   * @param label - 缓冲标签，用于调试
   */
  constructor(
    device: GPUDevice,
    itemByteSize: number,
    initialCapacity = 1024,
    readWrite = false,
    label = "dynamic storage buffer",
  ) {
    const alignedByteSize = Math.ceil(itemByteSize / 4) * 4;
    const usage = readWrite
      ? GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC
      : GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;

    super(device, alignedByteSize, initialCapacity, usage, label);

    // 绑定组布局，storage buffer 需要指定是 read-only-storage 还是 storage
    this.bindGroupLayout = device.createBindGroupLayout({
      label: `${label} layout`,
      entries: [
        {
          binding: 0,
          visibility:
            GPUShaderStage.VERTEX |
            GPUShaderStage.FRAGMENT |
            GPUShaderStage.COMPUTE,
          buffer: {
            type: readWrite ? "storage" : "read-only-storage",
          },
        },
      ],
    });

    this.initStorage();
  }

  /**
   * 当缓冲重新分配时调用，更新绑定组或其他相关资源
   * 这里我们在缓冲重新分配后创建一个新的 BindGroup，以确保绑定组引用的是最新的 GPUBuffer
   * 这样在渲染或计算时，管线使用的就是最新的缓冲数据
   */
  protected override onBufferReallocated(): void {
    this.bindGroup = this.device.createBindGroup({
      label: `${this.label} bindGroup`,
      layout: this.bindGroupLayout,
      entries: [
        {
          binding: 0,
          resource: { buffer: this.bufferWrapper.buffer },
        },
      ],
    });
  }

  /**
   * 将数据推入动态存储缓冲区
   *
   * @param values - 要写入缓冲的数据，按元素顺序排列
   * @returns - 返回当前元素的索引（用于计算偏移量）
   * @example
   * const index = dynamicSBO.push([1.0, 2.0, 3.0, 4.0]);
   * 该方法会返回当前元素的索引，用户可以根据索引计算出在 GPU 上的字节偏移量：
   * 计算字节偏移量：const offset = index * dynamicSBO.elementByteSize;
   * 在渲染或计算时使用 offset 作为动态偏移量
   */
  push(values: ArrayLike<number>): number {
    this.assertElementValues(values);
    this.ensureCapacity(this.currentCursor + 1);
    const index = this.currentCursor++;
    this.writeElement(index, values);
    return index;
  }

  /** 获取当前缓冲区中的元素数量 */
  get count(): number {
    return this.currentCursor;
  }

  /** 获取绑定组 */
  get group(): GPUBindGroup {
    return this.bindGroup;
  }
}

/**
 * 动态顶点缓冲区（Dynamic Vertex Buffer），支持按元素动态增长容量和按帧重置游标
 * 适用于需要在 GPU 上进行顶点数据更新的场景，如动态网格或粒子系统
 * @example
 * ```
 * const dynamicVBO = new DynamicVertexBuffer(device, 24, 4096, "dynamic vertex buffer");
 * // 第一个参数是 GPUDevice，第二个参数是每个顶点的字节大小（如 vec3 + vec3 为 24 字节），
 * // 第三个参数是初始容量（顶点数量），第四个参数是缓冲标签，用于调试
 * const vertexOffset = dynamicVBO.pushVertices([x1, y1, z1, nx1, ny1, nz1, x2, y2, z2, nx2, ny2, nz2]);  
 * ```
 */
export class DynamicVertexBuffer
  extends DynamicBufferBase
  implements IVertexBuffer
{
  constructor(
    device: GPUDevice,
    arrayStride: number,
    initialVertexCapacity = 4096,
    label = "dynamic vertex buffer",
  ) {
    super(
      device,
      arrayStride,
      initialVertexCapacity,
      GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      label,
    );
    this.initStorage();
  }

  pushVertices(vertices: ArrayLike<number>): number {
    const addedCount = vertices.length / this.elementFloatCount;
    if (!Number.isInteger(addedCount)) {
      throw new RangeError(
        `pushVertices 的数据长度必须是 ${this.elementFloatCount} 的整数倍，当前为 ${vertices.length}`,
      );
    }
    this.ensureCapacity(this.currentCursor + addedCount);

    const startVertex = this.currentCursor;
    this.writeElementRange(startVertex, vertices);
    this.currentCursor += addedCount;

    return startVertex;
  }

  /** 获取步长*/
  get arrayStride(): number {
    return this.elementByteSize;
  }

  /** 获取当前顶点数量 */
  get vertexCount(): number {
    return this.currentCursor;
  }
  protected override onBufferReallocated(): void {
    // 动态顶点缓冲不需要额外的绑定组，因此这里不做任何操作
  }
}
