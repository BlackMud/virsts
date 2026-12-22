import { mat4 } from "wgpu-matrix";
import type { Node3D } from "./Node3D";

/**
 * glTF skin 的 CPU 骨骼表示。
 * jointMatrices[i] = joint.worldMatrix * inverseBindMatrices[i]，直接得到蒙皮顶点的世界空间矩阵。
 * 调用 updateJointMatrices() 前需确保所有关节的 worldMatrix 已更新。
 */
export class Skeleton {
  public readonly joints: Node3D[];
  public readonly inverseBindMatrices: Float32Array;
  public readonly jointMatrices: Float32Array;

  constructor(joints: Node3D[], inverseBindMatrices: Float32Array) {
    if (inverseBindMatrices.length !== joints.length * 16) {
      throw new RangeError(
        `Skeleton inverseBindMatrices 长度 ${inverseBindMatrices.length} 与 ${joints.length} 个关节不匹配（应为 ${joints.length * 16}）`,
      );
    }
    this.joints = joints;
    this.inverseBindMatrices = inverseBindMatrices;
    this.jointMatrices = new Float32Array(joints.length * 16);
  }

  public get jointCount(): number {
    return this.joints.length;
  }

  /** 根据关节当前的 worldMatrix 重新计算所有 skin matrices（列主序 mat4）。 */
  public updateJointMatrices(): void {
    for (let i = 0; i < this.joints.length; i++) {
      const joint = this.joints[i];
      if (!joint) continue;
      const offset = i * 16;
      const inverseBind = this.inverseBindMatrices.subarray(offset, offset + 16);
      const out = this.jointMatrices.subarray(offset, offset + 16);
      mat4.multiply(joint.worldMatrix, inverseBind, out);
    }
  }
}
