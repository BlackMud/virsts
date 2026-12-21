import { mat4, vec3, type Vec3 } from "wgpu-matrix";
import { Node3D } from "./Node3D";
import { Mesh } from "./Mesh";

/**
 * 包装盒的数学计算总共分三步：
 * 1.遍历模型的所有顶点并转换到模型根节点的局部空间（Geometry.ts中的positionData):
 *     外部模型往往由几十个子网格（头部、身体、武器）通过多层 Node3D 拼装而成。我们先更新模型内部的层级矩阵，
 *     把每个子网格的顶点变换到 modelRoot 的统一局部空间，记录所有顶点的最小坐标 min(x, y, z) 和最大坐标 max(x, y, z)。
 *     实际上就是计算最左(minX)，最下(minY)，最后(minZ)和最右maxX,最上maxY,最前MaxZ六个分量
 * 2.计算几何中心与最大边长
 *     几何中心: center = (min+max)/2
 *     最大边长: size = max - min  取size中最长的一条边 maxExtend = max(size.x,size.y,size.z)
 *
 */

export class Box3 {
  public readonly min: Vec3 = vec3.fromValues(Infinity, Infinity, Infinity);
  public readonly max: Vec3 = vec3.fromValues(-Infinity, -Infinity, -Infinity);

  /**
   * 初始化最小和最大坐标为空
   */
  makeEmpty(): this {
    vec3.set(Infinity, Infinity, Infinity, this.min);
    vec3.set(-Infinity, -Infinity, -Infinity, this.max);
    return this;
  }

  /**
   * 判断是否已经设置了最大和最小坐标值
   * @returns
   */
  isEmpty(): boolean {
    return (
      (this.max.at(0) ?? -1) < (this.min.at(0) ?? 0) ||
      (this.max.at(1) ?? -1) < (this.min.at(1) ?? 0) ||
      (this.max.at(2) ?? -1) < (this.min.at(2) ?? 0)
    );
  }

  /**
   * 计算并设置模型坐标的最小值和最大值
   *
   * @param x - 传入顶点位置x的值
   * @param y - 传入顶点位置y的值
   * @param z - 传入顶点位置z的值
   * @returns 返回模型的实例
   */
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

  /**
   * 获取模型局部中心的坐标值
   * @param out - moodRoot的局部坐标中心
   * @returns
   */
  getCenter(out: Vec3 = vec3.create()): Vec3 {
    if (this.isEmpty()) return vec3.set(0, 0, 0, out);
    const cx = ((this.min.at(0) ?? 0) + (this.max.at(0) ?? 0)) * 0.5;
    const cy = ((this.min.at(1) ?? 0) + (this.max.at(1) ?? 0)) * 0.5;
    const cz = ((this.min.at(2) ?? 0) + (this.max.at(2) ?? 0)) * 0.5;
    return vec3.set(cx, cy, cz, out);
  }

  /**
   * 获取模型的尺寸
   * @param out - 输出模型的尺寸，相当于模型的总宽度，总高度，和总深度
   * @returns
   */
  getSize(out: Vec3 = vec3.create()): Vec3 {
    if (this.isEmpty()) return vec3.set(0, 0, 0, out);
    const sx = (this.max.at(0) ?? 0) - (this.min.at(0) ?? 0);
    const sy = (this.max.at(1) ?? 0) - (this.min.at(1) ?? 0);
    const sz = (this.max.at(2) ?? 0) - (this.min.at(2) ?? 0);
    return vec3.set(sx, sy, sz, out);
  }

  /**
   * 计算整棵 Node3D 子树在其自身局部空间下的 AABB 包围盒。
   * 默认使用每个 Mesh 已缓存的局部 AABB 变换 8 个角点，速度远快于逐顶点扫描，
   * 结果是保守包围盒（旋转后的网格会比真实紧致 AABB 略大，作为剔除/适配完全够用）。
   * 只有确实需要紧致 AABB 时才传 precise=true 回退到逐顶点变换。
   */
  setFromObject(root: Node3D, precise = false): this {
    this.makeEmpty();
    // 确保整棵子树的 worldMatrix 最新
    root.updateWorldMatrix(true, true);

    const invRootWorld = mat4.invert(root.worldMatrix);
    const relMatrix = mat4.create();
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    root.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      const positions = node.geometry.getPositions();
      if (!positions || positions.length === 0) return;

      // 计算子 Mesh 相对于 root 节点的局部变换矩阵
      mat4.multiply(invRootWorld, node.worldMatrix, relMatrix);
      const m0 = relMatrix[0],
        m1 = relMatrix[1],
        m2 = relMatrix[2];
      const m4 = relMatrix[4],
        m5 = relMatrix[5],
        m6 = relMatrix[6];
      const m8 = relMatrix[8],
        m9 = relMatrix[9],
        m10 = relMatrix[10];
      const m12 = relMatrix[12],
        m13 = relMatrix[13],
        m14 = relMatrix[14];

      if (precise) {
        // 紧致路径：逐顶点做相对变换，直接标量 min/max，避免 Vec3 中间对象与函数调用
        for (let i = 0; i < positions.length; i += 3) {
          const x = positions[i] ?? 0;
          const y = positions[i + 1] ?? 0;
          const z = positions[i + 2] ?? 0;
          const tx = m0 * x + m4 * y + m8 * z + m12;
          const ty = m1 * x + m5 * y + m9 * z + m13;
          const tz = m2 * x + m6 * y + m10 * z + m14;
          if (tx < minX) minX = tx;
          if (ty < minY) minY = ty;
          if (tz < minZ) minZ = tz;
          if (tx > maxX) maxX = tx;
          if (ty > maxY) maxY = ty;
          if (tz > maxZ) maxZ = tz;
        }
        return;
      }

      // 快速路径：局部 AABB 的 8 个角点经相对矩阵变换后合并（保守但 O(8)）
      const box = node.geometry.boundingBox;
      if (box.isEmpty()) return;
      const bx0 = box.min.at(0) ?? 0;
      const by0 = box.min.at(1) ?? 0;
      const bz0 = box.min.at(2) ?? 0;
      const bx1 = box.max.at(0) ?? 0;
      const by1 = box.max.at(1) ?? 0;
      const bz1 = box.max.at(2) ?? 0;
      for (let corner = 0; corner < 8; corner++) {
        const x = corner & 1 ? bx1 : bx0;
        const y = corner & 2 ? by1 : by0;
        const z = corner & 4 ? bz1 : bz0;
        const tx = m0 * x + m4 * y + m8 * z + m12;
        const ty = m1 * x + m5 * y + m9 * z + m13;
        const tz = m2 * x + m6 * y + m10 * z + m14;
        if (tx < minX) minX = tx;
        if (ty < minY) minY = ty;
        if (tz < minZ) minZ = tz;
        if (tx > maxX) maxX = tx;
        if (ty > maxY) maxY = ty;
        if (tz > maxZ) maxZ = tz;
      }
    });

    if (minX <= maxX && minY <= maxY && minZ <= maxZ) {
      vec3.set(minX, minY, minZ, this.min);
      vec3.set(maxX, maxY, maxZ, this.max);
    }
    return this;
  }
}

/**
 * 一键自动居中并缩放任意 3D 模型到指定尺寸（例如 targetSize = 2.0 米）
 * 返回外层包装容器 Node3D，旋转或移动该容器即可围绕模型真实几何中心平滑变换
 * 注意：会覆盖 model 根节点原有的 position / scale（其子节点变换保留）；precise=true 才回退逐顶点紧致 AABB。
 */
export function fitModelToSize(
  model: Node3D,
  targetSize = 2.0,
  precise = false,
): Node3D {
  const box = new Box3().setFromObject(model, precise);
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
