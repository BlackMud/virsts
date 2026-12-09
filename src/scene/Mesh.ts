import { Node3D } from "./Node3D";
import { Geometry } from "./Geometry";
import { Material } from "./Material";

export class Mesh extends Node3D {
  public geometry: Geometry;
  public material: Material;

  constructor(geometry: Geometry, material: Material) {
    super();
    this.geometry = geometry;
    this.material = material;
  }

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
