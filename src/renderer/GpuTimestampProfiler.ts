/**
 * 可选的 GPU Pass 计时器：基于 WebGPU timestamp-query。
 * 每帧在 CommandEncoder 上围绕 Pass 写入成对 timestamp，提交后 resolve 到
 * MAP_READ buffer 并换算成毫秒。只应在启用 "timestamp-query" 的 device 上创建。
 */
export type GpuFrameTimings = Partial<Record<string, number>>;

export class GpuTimestampProfiler {
  private readonly device: GPUDevice;
  private readonly querySet: GPUQuerySet;
  private readonly resolveBuffer: GPUBuffer;
  private readonly readBuffer: GPUBuffer;
  private readonly maxQueries: number;
  private frameLabels: string[] = [];
  private destroyed = false;

  constructor(device: GPUDevice, maxQueries = 16) {
    this.device = device;
    this.maxQueries = maxQueries;
    this.querySet = device.createQuerySet({
      label: "ForwardRenderer GPU Timing QuerySet",
      type: "timestamp",
      count: maxQueries,
    });
    this.resolveBuffer = device.createBuffer({
      label: "ForwardRenderer GPU Timing Resolve Buffer",
      size: maxQueries * 8,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    this.readBuffer = device.createBuffer({
      label: "ForwardRenderer GPU Timing Read Buffer",
      size: maxQueries * 8,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }

  beginFrame(): void {
    this.frameLabels = [];
  }

  /** 在 encoder 的命令流当前位置写入一个 timestamp（不要在 RenderPass 内调用）。 */
  mark(encoder: GPUCommandEncoder, label: string): void {
    if (this.destroyed) {
      throw new Error("GpuTimestampProfiler 已销毁，无法 mark");
    }
    if (this.frameLabels.length >= this.maxQueries) {
      throw new Error(
        `GpuTimestampProfiler 单帧 query 数超过上限 ${this.maxQueries}`,
      );
    }
    const writer = encoder as unknown as {
      writeTimestamp?: (querySet: GPUQuerySet, queryIndex: number) => void;
    };
    if (typeof writer.writeTimestamp !== "function") {
      throw new Error(
        "当前 WebGPU 实现不支持 GPUCommandEncoder.writeTimestamp",
      );
    }
    writer.writeTimestamp.call(encoder, this.querySet, this.frameLabels.length);
    this.frameLabels.push(label);
  }

  /**
   * 解析本帧已写入的 timestamp 并返回各 Pass 时长（ms）。
   * 必须在本帧命令 submit 之后调用；返回的 Promise 解析后 readBuffer 已 unmap。
   */
  async endFrame(): Promise<GpuFrameTimings> {
    if (this.destroyed) return {};
    const labels = this.frameLabels;
    this.frameLabels = [];
    if (labels.length === 0) return {};
    if (labels.length % 2 !== 0) {
      throw new Error("GpuTimestampProfiler 的 timestamp 必须成对写入");
    }
    const count = labels.length;

    const encoder = this.device.createCommandEncoder({
      label: "ForwardRenderer GPU Timing Resolve Encoder",
    });
    encoder.resolveQuerySet(this.querySet, 0, count, this.resolveBuffer, 0);
    encoder.copyBufferToBuffer(
      this.resolveBuffer,
      0,
      this.readBuffer,
      0,
      count * 8,
    );
    this.device.queue.submit([encoder.finish()]);

    await this.readBuffer.mapAsync(GPUMapMode.READ);
    const data = new BigUint64Array(this.readBuffer.getMappedRange());
    const result: GpuFrameTimings = {};
    try {
      for (let i = 0; i < count; i += 2) {
        const startLabel = labels[i];
        const endLabel = labels[i + 1];
        if (!startLabel || !startLabel.endsWith(":start")) {
          throw new Error(`timestamp label 必须以 :start 开头配对: ${startLabel}`);
        }
        const name = startLabel.slice(0, -":start".length);
        if (endLabel !== `${name}:end`) {
          throw new Error(`timestamp 配对错误: ${startLabel} / ${endLabel}`);
        }
        const deltaNs = data[i + 1]! - data[i]!;
        // 同一标签可对应多个 Pass（例如方向光阴影 + 聚光灯阴影共用 "shadow" 桶），
        // 因此累加而不是覆盖。
        result[name] = (result[name] ?? 0) + Number(deltaNs) / 1_000_000;
      }
    } finally {
      this.readBuffer.unmap();
    }
    return result;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.frameLabels = [];
    this.querySet.destroy();
    this.resolveBuffer.destroy();
    this.readBuffer.destroy();
  }
}
