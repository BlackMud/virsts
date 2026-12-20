import { mat4, vec3, type Mat4, type Vec3 } from "wgpu-matrix";

/**
 * 定义模型空间节点类  
 *
 * 缩放矩阵S
 * S = [
 *    s_x,   0,    0,   0,
 *     0,   s_y,   0,   0,
 *     0,    0,   s_z,  0,
 *     0,    0,    0,   1,
 * ]
 *
 * 平移矩阵T
 * T = [
 *     0,  0,  0,  t_x,
 *     0,  0,  0,  t_y,
 *     0,  0,  0,  t_z,
 *     0,  0,  0,   1,
 * ]
 * 缩放矩阵R
 * R_x(α) = [
 *     1,   0,     0,    0,
 *     0,  cosα, -sinα,  0,
 *     0,  sinα,  cosα,  0,
 *     0,   0,     0,    1,
 * ]
 *
 * R_y(α) = [
 *     cosα,  0,  sinα,   0,
 *       0,   1,    0,    0,
 *    -sinα,  0,  cosα,   0,
 *       0,   0,    0,    1,
 * ]
 *
 * R_z(α) = [
 *    cosα, -sinα,  0,  0,
 *    sinα, cosα,   0,  0,
 *     0,     0,    1,  0,
 *     0,     0,    0,  1,
 * ]
 *
 * 旋转矩阵的特点:
 * R(θ)
 * R(-θ) = R(θ)的逆矩阵 = R(θ)的转置矩阵
 */
export class Node3D {
  public name: string = "";
  public visible: boolean = true; // 是否可见（用于剔除或调试）

  // 局部变换属性T平移，R旋转，S缩放
  public readonly position: Vec3 = vec3.fromValues(0, 0, 0);
  public readonly rotation: Vec3 = vec3.fromValues(0, 0, 0); // 欧拉角 (弧度: rx, ry, rz)
  public readonly scale: Vec3 = vec3.fromValues(1, 1, 1);

  // 局部矩阵与最终世界矩阵
  public readonly localMatrix: Mat4 = mat4.identity();
  public readonly worldMatrix: Mat4 = mat4.identity();

  // 双层脏标记与世界矩阵版本号
  private localDirty: boolean = true;
  private worldDirty: boolean = true;
  public worldMatrixVersion: number = 0;

  // 层级关系。图不变量：child.parent === this ⇔ this.children 包含 child；children 无重复、整棵树无环。
  public parent: Node3D | null = null;
  public readonly children: Node3D[] = [];

  /**
   * 标记当前节点局部矩阵已失效，并向下级联通知所有子孙节点世界矩阵失效
   */
  markDirty(): this {
    this.localDirty = true;
    this.markWorldDirty();
    return this;
  }

  /**
   * 仅标记世界矩阵失效（向下递归传播，遇到已经脏了的子树直接剪枝停止！）
   */
  private markWorldDirty(): void {
    if (this.worldDirty) return; // 剪枝优化：如果已经是脏状态，说明子孙也全脏了，无需重复遍历
    this.worldDirty = true;
    for (let i = 0; i < this.children.length; i++) {
      this.children.at(i)?.markWorldDirty();
    }
  }

  /**
   * 添加子节点
   */
  add(child: Node3D): this {
    // 沿 this 的祖先链检查：child 若是 this 自身或祖先，add 会形成环，直接忽略且不修改现有关系
    for (let ancestor: Node3D | null = this; ancestor; ancestor = ancestor.parent) {
      if (ancestor === child) return this;
    }
    if (child.parent) {
      child.parent.remove(child);
    }
    child.parent = this;
    this.children.push(child);
    child.markWorldDirty(); // 挂载到新父节点，世界坐标必然变化
    return this;
  }

  /**
   * 移除子节点
   */
  remove(child: Node3D): this {
    const index = this.children.indexOf(child);
    if (index !== -1) {
      child.parent = null;
      this.children.splice(index, 1);
      child.markWorldDirty();
    }
    return this;
  }

  /**
   * 设置位置
   */
  setPosition(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.position);
    return this.markDirty();
  }

  /**
   * 设置旋转（弧度）
   */
  setRotation(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.rotation);
    return this.markDirty();
  }

  /**
   * 便捷设置缩放
   */
  setScale(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.scale);
    return this.markDirty();
  }

  /**
   * 根据 position / rotation / scale 计算当前节点的局部矩阵
   * 仅在 localDirty 为 true 时重算局部矩阵 (T * Ry * Rx * Rz * S)
   */
  updateLocalMatrix(): void {
    if (!this.localDirty) return;
    mat4.identity(this.localMatrix);
    mat4.translate(this.localMatrix, this.position, this.localMatrix);
    // 按 Y -> X -> Z 欧拉角顺序旋转（3D 引擎最常用的偏航-俯仰-翻滚顺序）
    mat4.rotateY(this.localMatrix, this.rotation.at(1) ?? 0, this.localMatrix);
    mat4.rotateX(this.localMatrix, this.rotation.at(0) ?? 0, this.localMatrix);
    mat4.rotateZ(this.localMatrix, this.rotation.at(2) ?? 0, this.localMatrix);
    mat4.scale(this.localMatrix, this.scale, this.localMatrix);
    this.localDirty = false;
  }

  /**
   * 递归更新当前节点及所有子节点的世界矩阵
   * 静止节点不进行矩阵运算
   */
  updateWorldMatrix(updateParents = false, updateChildren = true): void {
    // 若直接父节点是脏的（其祖先也必定脏，脏标记向下传播），即使 updateParents=false 也必须先更新父链；
    // 否则会拿旧父世界矩阵计算本节点，然后把本节点清成干净，之后父节点再更新时也不会再修它。
    if (this.parent && (updateParents || this.parent.worldDirty)) {
      this.parent.updateWorldMatrix(true, false);
    }

    if (this.localDirty) {
      this.updateLocalMatrix();
      this.worldDirty = true;
    }

    if (this.worldDirty) {
      if (this.parent) {
        mat4.multiply(
          this.parent.worldMatrix,
          this.localMatrix,
          this.worldMatrix,
        );
      } else {
        mat4.copy(this.localMatrix, this.worldMatrix);
      }
      this.worldDirty = false;
      this.worldMatrixVersion++; // 版本号递增，通知下游缓存（如法线矩阵）
    }

    if (updateChildren) {
      for (const child of this.children) {
        child.updateWorldMatrix(false, true);
      }
    }
  }

  /**
   * 克隆出的新模型树共享原本的 Geometry 和 Material 引用
   *
   */
  clone(): Node3D {
    const copy = new Node3D();
    copy.name = this.name;
    copy.visible = this.visible;
    vec3.copy(this.position, copy.position);
    vec3.copy(this.rotation, copy.rotation);
    vec3.copy(this.scale, copy.scale);
    copy.markDirty();

    for (const child of this.children) {
      copy.add(child.clone());
    }
    return copy;
  }

  /**
   * 对每个节点进行调色，需要派生类中自己重写这个方法
   */
  protected applyTintColor(
    _r: number,
    _g: number,
    _b: number,
    _a: number,
  ): void {}

  /** 设置节点的颜色值 */
  setTintColor(r: number, g: number, b: number, a = 1): this {
    this.traverse((node) => {
      node.applyTintColor(r, g, b, a);
    });
    return this;
  }
  /**
   * 深度优先遍历整棵子树
   */
  traverse(callback: (node: Node3D) => void): void {
    callback(this);
    for (const child of this.children) {
      child.traverse(callback);
    }
  }

  /**
   * 深度优先遍历“有效可见”的子树：节点 visible=false 时跳过该节点及其全部后代。
   * 用于渲染收集（主通道合批 / 阴影），实现父节点隐藏时整棵子树一起隐藏。
   */
  traverseVisible(callback: (node: Node3D) => void): void {
    if (!this.visible) return;
    callback(this);
    for (const child of this.children) {
      child.traverseVisible(callback);
    }
  }

  /**
   * 供子类重写的单节点资源清理钩子
   */
  protected destroySelf(_destroyedResources: Set<unknown>): void {
    // 纯容器节点没有显存资源，默认空实现
  }

  /**
   * 递归销毁整棵子树的所有子孙节点资源（支持共享资源去重）
   */
  dispose(destroyedResources = new Set<unknown>()): void {
    // 先脱离父节点，避免外部仍能从 parent.children 找到已销毁的节点
    if (this.parent) {
      this.parent.remove(this);
    }
    // 子节点 dispose 时会从 this.children 中移除自己，必须用快照迭代，防止漏掉后续兄弟节点
    const children = this.children.slice();
    for (const child of children) {
      child.dispose(destroyedResources);
    }
    this.children.length = 0;
    this.destroySelf(destroyedResources);
  }
}
