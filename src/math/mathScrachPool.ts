import { type Mat4, type Vec3, type Quat } from "wgpu-matrix";

export class MathScratchPool {
  // 预分配 64KB 连续内存（足够单帧几千次临时矩阵/向量运算）
  private static buffer = new Float32Array(16384);
  private static offset = 0;

  /** 每帧渲染循环最开始调用一次，瞬间释放上一帧所有临时变量 */
  public static reset(): void {
    this.offset = 0;
  }

  public static allocMat4(): Mat4 {
    const view = this.buffer.subarray(this.offset, this.offset + 16);
    this.offset += 16;
    if (this.offset > this.buffer.length) {
      throw new Error("MathScratchPool 临时内存溢出，请调大预分配容量");
    }
    return view;
  }

  public static allocVec3(): Vec3 {
    const view = this.buffer.subarray(this.offset, this.offset + 3);
    this.offset += 3;
    return view;
  }

  public static allocQuat(): Quat {
    const view = this.buffer.subarray(this.offset, this.offset + 4);
    this.offset += 4;
    return view;
  }
}
