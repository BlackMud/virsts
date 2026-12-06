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
}
