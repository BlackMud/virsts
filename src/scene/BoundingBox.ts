import { mat4, vec3, type Vec3 } from "wgpu-matrix";
import { Node3D } from "./Node3D";
import { Mesh } from "./Mesh";

export class Box3 {
  public readonly min: Vec3 = vec3.fromValues(Infinity, Infinity, Infinity);
  public readonly max: Vec3 = vec3.fromValues(-Infinity, -Infinity, -Infinity);

  makeEmpty(): this {
    vec3.set(Infinity, Infinity, Infinity, this.min);
    vec3.set(-Infinity, -Infinity, -Infinity, this.max);
    return this;
  }

  isEmpty(): boolean {
    return (
      (this.max.at(0) ?? -1) < (this.min.at(0) ?? 0) ||
      (this.max.at(1) ?? -1) < (this.min.at(1) ?? 0) ||
      (this.max.at(2) ?? -1) < (this.min.at(2) ?? 0)
    );
  }

  expandByPoint(x: number, y: number, z: number): this {
    const minX = Math.min(this.min.at(0) ?? Infinity, x);
    const minY = Math.min(this.min.at(1) ?? Infinity, y);
    const minZ = Math.min(this.min.at(2) ?? Infinity, z);

    const maxX = Math.max(this.max.at(0) ?? -Infinity, x);
    const maxY = Math.max(this.max.at(1) ?? -Infinity, y);
    const maxZ = Math.max(this.max.at(2) ?? -Infinity, z);

    vec3.set(minX, minY, minZ, this.min);
    vec3.set(maxX, maxY, maxZ, this.max);
    return this;
  }

  getCenter(out: Vec3 = vec3.create()): Vec3 {
    if (this.isEmpty()) return vec3.set(0, 0, 0, out);
    const cx = ((this.min.at(0) ?? 0) + (this.max.at(0) ?? 0)) * 0.5;
    const cy = ((this.min.at(1) ?? 0) + (this.max.at(1) ?? 0)) * 0.5;
    const cz = ((this.min.at(2) ?? 0) + (this.max.at(2) ?? 0)) * 0.5;
    return vec3.set(cx, cy, cz, out);
  }

  getSize(out: Vec3 = vec3.create()): Vec3 {
    if (this.isEmpty()) return vec3.set(0, 0, 0, out);
    const sx = (this.max.at(0) ?? 0) - (this.min.at(0) ?? 0);
    const sy = (this.max.at(1) ?? 0) - (this.min.at(1) ?? 0);
    const sz = (this.max.at(2) ?? 0) - (this.min.at(2) ?? 0);
    return vec3.set(sx, sy, sz, out);
  }

  /**
   * 精确计算整棵 Node3D 子树在其自身局部空间下的 AABB 包围盒
   */
  setFromObject(root: Node3D): this {
    this.makeEmpty();
    // 确保整棵子树的 worldMatrix 最新
    root.updateWorldMatrix(true, true);

    const invRootWorld = mat4.invert(root.worldMatrix);
    const relMatrix = mat4.create();
    const tempVec = vec3.create();

    root.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      const positions = node.geometry.getPositions();
      if (!positions) return;

      // 计算子 Mesh 相对于 root 节点的局部变换矩阵
      mat4.multiply(invRootWorld, node.worldMatrix, relMatrix);

      for (let i = 0; i < positions.length; i += 3) {
        const vx = positions.at(i) ?? 0;
        const vy = positions.at(i + 1) ?? 0;
        const vz = positions.at(i + 2) ?? 0;

        vec3.set(vx, vy, vz, tempVec);
        vec3.transformMat4(tempVec, relMatrix, tempVec);
        this.expandByPoint(
          tempVec.at(0) ?? 0,
          tempVec.at(1) ?? 0,
          tempVec.at(2) ?? 0,
        );
      }
    });

    return this;
  }
}

/**
 * 一键自动居中并缩放任意 3D 模型到指定尺寸（例如 targetSize = 2.0 米）
 * 返回外层包装容器 Node3D，旋转或移动该容器即可围绕模型真实几何中心平滑变换
 */
export function fitModelToSize(model: Node3D, targetSize = 2.0): Node3D {
  const box = new Box3().setFromObject(model);
  const wrapper = new Node3D();
  wrapper.name = `${model.name || "Model"}_AutoFitWrapper`;
  wrapper.add(model);

  if (box.isEmpty()) return wrapper;

  const center = box.getCenter();
  const size = box.getSize();
  const maxExtent = Math.max(size.at(0) ?? 0, size.at(1) ?? 0, size.at(2) ?? 0);

  if (maxExtent > 0.00001) {
    const scale = targetSize / maxExtent;
    model.setScale(scale, scale, scale);
    model.setPosition(
      -(center.at(0) ?? 0) * scale,
      -(center.at(1) ?? 0) * scale,
      -(center.at(2) ?? 0) * scale,
    );
  }

  return wrapper;
}
