import { type Mat4 } from "wgpu-matrix";
import { Box3 } from "./BoundingBox";

export class Frustum {
  // 存储 6 个平面，每个平面占 4 个 float: [nx, ny, nz, d]
  private readonly planes = new Float32Array(24);

  /**
   * 从列主序视图投影矩阵 (viewProjectionMatrix) 提取视锥体 6 个裁剪平面
   * 已适配 WebGPU 的 NDC 深度范围 Z ∈ [0, 1]
   */
  setFromProjectionMatrix(m: Mat4): this {
    const m0 = m.at(0) ?? 0,
      m1 = m.at(1) ?? 0,
      m2 = m.at(2) ?? 0,
      m3 = m.at(3) ?? 0;
    const m4 = m.at(4) ?? 0,
      m5 = m.at(5) ?? 0,
      m6 = m.at(6) ?? 0,
      m7 = m.at(7) ?? 0;
    const m8 = m.at(8) ?? 0,
      m9 = m.at(9) ?? 0,
      m10 = m.at(10) ?? 0,
      m11 = m.at(11) ?? 0;
    const m12 = m.at(12) ?? 0,
      m13 = m.at(13) ?? 0,
      m14 = m.at(14) ?? 0,
      m15 = m.at(15) ?? 0;

    // 1. 右平面 (w - x >= 0)
    this.setPlane(0, m3 - m0, m7 - m4, m11 - m8, m15 - m12);
    // 2. 左平面 (w + x >= 0)
    this.setPlane(1, m3 + m0, m7 + m4, m11 + m8, m15 + m12);
    // 3. 下平面 (w + y >= 0)
    this.setPlane(2, m3 + m1, m7 + m5, m11 + m9, m15 + m13);
    // 4. 上平面 (w - y >= 0)
    this.setPlane(3, m3 - m1, m7 - m5, m11 - m9, m15 - m13);
    // 5. 远平面 (w - z >= 0)
    this.setPlane(4, m3 - m2, m7 - m6, m11 - m10, m15 - m14);
    // 6. 近平面 (WebGPU Z >= 0，直接取第 3 行！)
    this.setPlane(5, m2, m6, m10, m14);

    return this;
  }

  private setPlane(
    index: number,
    nx: number,
    ny: number,
    nz: number,
    d: number,
  ): void {
    const invLen = 1.0 / (Math.hypot(nx, ny, nz) || 1.0);
    const offset = index * 4;
    this.planes[offset] = nx * invLen;
    this.planes[offset + 1] = ny * invLen;
    this.planes[offset + 2] = nz * invLen;
    this.planes[offset + 3] = d * invLen;
  }

  /**
   * 检测世界空间 AABB 包围盒是否与视锥体相交（或在其内部）
   */
  intersectsBox(box: Box3): boolean {
    const minX = box.min.at(0) ?? 0;
    const minY = box.min.at(1) ?? 0;
    const minZ = box.min.at(2) ?? 0;
    const maxX = box.max.at(0) ?? 0;
    const maxY = box.max.at(1) ?? 0;
    const maxZ = box.max.at(2) ?? 0;

    // 计算包围盒中心与半尺寸
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const ex = (maxX - minX) * 0.5;
    const ey = (maxY - minY) * 0.5;
    const ez = (maxZ - minZ) * 0.5;

    for (let i = 0; i < 6; i++) {
      const offset = i * 4;
      const nx = this.planes[offset] ?? 0;
      const ny = this.planes[offset + 1] ?? 0;
      const nz = this.planes[offset + 2] ?? 0;
      const d = this.planes[offset + 3] ?? 0;

      // 包围盒半长在平面法线方向上的最大投影半径
      const r = ex * Math.abs(nx) + ey * Math.abs(ny) + ez * Math.abs(nz);
      // 包围盒中心到平面的有符号距离
      const s = nx * cx + ny * cy + nz * cz + d;

      // 若中心距离小于 -r，说明整个包围盒完全落在平面外侧，直接剔除！
      if (s < -r) {
        return false;
      }
    }

    return true;
  }
}
