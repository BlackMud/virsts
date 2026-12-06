import { vec3, type Vec3 } from "wgpu-matrix";

export class DirectionalLight {
  public readonly direction: Vec3;
  public color: [number, number, number];
  public intensity: number;

  constructor(
    direction: [number, number, number] = [0.6, 1.0, 0.8],
    color: [number, number, number] = [1.0, 0.98, 0.92],
    intensity = 1.0,
  ) {
    this.direction = vec3.normalize(
      vec3.fromValues(direction[0], direction[1], direction[2]),
    );
    this.color = [...color] as [number, number, number];
    this.intensity = intensity;
  }

  setDirection(x: number, y: number, z: number): this {
    vec3.normalize(vec3.fromValues(x, y, z), this.direction);
    return this;
  }
}

export class PointLight {
  public readonly position: Vec3;
  public color: [number, number, number];
  public intensity: number;

  constructor(
    position: [number, number, number] = [0.0, 0.0, 0.0],
    color: [number, number, number] = [1.0, 1.0, 1.0],
    intensity = 2.0,
  ) {
    this.position = vec3.fromValues(position[0], position[1], position[2]);
    this.color = [...color] as [number, number, number];
    this.intensity = intensity;
  }

  setPosition(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.position);
    return this;
  }
}
