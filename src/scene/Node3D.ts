import { mat4, vec3, type Mat4, type Vec3 } from "wgpu-matrix";

export class Node3D {
  public name = "";
  public visible = true; // 是否可见（用于剔除或调试）

  // 局部变换属性
  public readonly position: Vec3 = vec3.fromValues(0, 0, 0);
  public readonly rotation: Vec3 = vec3.fromValues(0, 0, 0); // 欧拉角 (弧度: rx, ry, rz)
  public readonly scale: Vec3 = vec3.fromValues(1, 1, 1);

  // 局部矩阵与最终世界矩阵
  public readonly localMatrix: Mat4 = mat4.identity();
  public readonly worldMatrix: Mat4 = mat4.identity();

  // 层级关系
  public parent: Node3D | null = null;
  public readonly children: Node3D[] = [];

  /**
   * 添加子节点
   */
  add(child: Node3D): this {
    if (child === this) return this;
    if (child.parent) {
      child.parent.remove(child);
    }
    child.parent = this;
    this.children.push(child);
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
    }
    return this;
  }

  /**
   * 便捷设置位置
   */
  setPosition(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.position);
    return this;
  }

  /**
   * 便捷设置旋转（弧度）
   */
  setRotation(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.rotation);
    return this;
  }

  /**
   * 便捷设置缩放
   */
  setScale(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.scale);
    return this;
  }

  /**
   * 根据 position / rotation / scale 计算当前节点的局部矩阵
   */
  updateLocalMatrix(): void {
    mat4.identity(this.localMatrix);
    mat4.translate(this.localMatrix, this.position, this.localMatrix);
    // 按 Y -> X -> Z 欧拉角顺序旋转（3D 引擎最常用的偏航-俯仰-翻滚顺序）
    mat4.rotateY(this.localMatrix, this.rotation.at(1) ?? 0, this.localMatrix);
    mat4.rotateX(this.localMatrix, this.rotation.at(0) ?? 0, this.localMatrix);
    mat4.rotateZ(this.localMatrix, this.rotation.at(2) ?? 0, this.localMatrix);
    mat4.scale(this.localMatrix, this.scale, this.localMatrix);
  }

  /**
   * 递归更新当前节点及所有子节点的世界矩阵
   */
  updateWorldMatrix(updateParents = false, updateChildren = true): void {
    if (updateParents && this.parent) {
      this.parent.updateWorldMatrix(true, false);
    }

    this.updateLocalMatrix();

    if (this.parent) {
      mat4.multiply(
        this.parent.worldMatrix,
        this.localMatrix,
        this.worldMatrix,
      );
    } else {
      mat4.copy(this.localMatrix, this.worldMatrix);
    }

    if (updateChildren) {
      for (const child of this.children) {
        child.updateWorldMatrix(false, true);
      }
    }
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
   * 供子类重写的单节点资源清理钩子
   */
  protected destroySelf(_destroyedResources: Set<unknown>): void {
    // 纯容器节点没有显存资源，默认空实现
  }

  /**
   * 递归销毁整棵子树的所有子孙节点资源（支持共享资源去重）
   */
  dispose(destroyedResources = new Set<unknown>()): void {
    for (const child of this.children) {
      child.dispose(destroyedResources);
    }
    this.destroySelf(destroyedResources);
    this.children.length = 0;
  }
}
