import { Node3D } from "./Node3D";
import { Geometry } from "./Geometry";
import { Material } from "./Material";
import { vec3 } from "wgpu-matrix";
import type { Skeleton } from "./Skeleton";

export class Mesh extends Node3D {
  public geometry: Geometry;
  public material: Material;
  /** glTF skin 运行期骨骼（null 表示普通非蒙皮 Mesh；顶点蒙皮由 Skeleton 全局矩阵驱动） */
  public skin: Skeleton | null = null;

  // 每个网格实例独立的染色乘子（默认纯白 [1, 1, 1, 1]，不影响合批！）
  public readonly instanceColor: [number, number, number, number] = [
    1, 1, 1, 1,
  ];

  constructor(geometry: Geometry, material: Material, name?: string) {
    super();
    this.geometry = geometry;
    this.material = material;
    this.name = name ?? "";
  }

  /**
   * 设置实例颜色
   */
  setInstanceColor(r: number, g: number, b: number, a = 1): this {
    this.instanceColor[0] = r;
    this.instanceColor[1] = g;
    this.instanceColor[2] = b;
    this.instanceColor[3] = a;
    return this;
  }

  /**
   * 重写 clone()（核心：共享同一份 geometry 和 material 引用！）
   */
  override clone(): Mesh {
    const copy = new Mesh(this.geometry, this.material);
    copy.name = this.name;
    copy.visible = this.visible;
    vec3.copy(this.position, copy.position);
    vec3.copy(this.rotation, copy.rotation);
    vec3.copy(this.scale, copy.scale);
    copy.instanceColor[0] = this.instanceColor[0];
    copy.instanceColor[1] = this.instanceColor[1];
    copy.instanceColor[2] = this.instanceColor[2];
    copy.instanceColor[3] = this.instanceColor[3];
    copy.skin = this.skin;
    copy.markDirty();

    for (const child of this.children) {
      copy.add(child.clone());
    }
    return copy;
  }

  /** 设置mesh的颜色 */
  protected override applyTintColor(
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    this.setInstanceColor(r, g, b, a);
  }

  /**
   * 销毁资源
   * @param _destroyedResources - 登记要销毁的资源
   */
  public override destroySelf(_destroyedResources: Set<unknown>): void {
    // 1. 去重销毁几何体
    if (!_destroyedResources.has(this.geometry)) {
      _destroyedResources.add(this.geometry);
      this.geometry.destroy();
    }

    // 2。 去重销毁材质
    if (!_destroyedResources.has(this.material)) {
      _destroyedResources.add(this.material);
      this.material.destroy();
    }
  }
}
