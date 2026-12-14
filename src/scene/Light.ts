import { vec3, type Vec3 } from "wgpu-matrix";

/**
 * 平行光/太阳光
 */
export class DirectionalLight {
  public readonly direction: Vec3;
  public color: [number, number, number];
  public intensity: number;

  /**
   *
   * @param direction - 光的朝向  
   * @param color - 光的颜色  
   * @param intensity - 光的强度  
   */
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

  /**
   * 设置光的方向
   * @param x - 光在x轴的方向
   * @param y - 光在y轴的方向
   * @param z - 光在z轴的方向
   * @returns - 返回平行光实例
   */
  setDirection(x: number, y: number, z: number): this {
    vec3.normalize(vec3.fromValues(x, y, z), this.direction);
    return this;
  }
}

/**
 * 点光源类
 */
export class PointLight {
  public readonly position: Vec3;
  public color: [number, number, number];
  public intensity: number;

  /**
   *
   * @param position - 点光源在世界坐标空间中的位置
   * @param color -  点光源的光颜色
   * @param intensity - 点光源光的强度
   */
  constructor(
    position: [number, number, number] = [0.0, 0.0, 0.0],
    color: [number, number, number] = [1.0, 1.0, 1.0],
    intensity = 2.0,
  ) {
    this.position = vec3.fromValues(position[0], position[1], position[2]);
    this.color = [...color] as [number, number, number];
    this.intensity = intensity;
  }

  /**
   * 设置点光源在世界坐标空间中的位置
   * @param x - 光源在x轴的位置
   * @param y - 光源在y轴的位置
   * @param z - 光源在z轴的位置
   * @returns - 返回点光源实例
   */
  setPosition(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.position);
    return this;
  }
}

/**
 * 聚光灯类
 */
export class SpotLight {
  public readonly position: Vec3;
  public readonly direction: Vec3;
  public color: [number, number, number];
  public intensity: number;
  public innerAngle: number;
  public outerAngle: number;

  /**
   * 初始化一个聚光灯实例的构造函数
   * @param position - 聚光灯在世界坐标空间中的位置
   * @param direction - 聚光灯的朝向 比如(0,1,0) 光是朝着y轴上方发射的，
   * @param color - 聚光灯的灯光颜色
   * @param intensity  - 灯光强度
   * @param innerAngle - 内圆锥半角（弧度，核心全亮区）
   * @param outerAngle - 外圆锥半角（弧度，光锥边缘边界）
   */
  constructor(
    position: [number, number, number] = [0, 4, 0],
    direction: [number, number, number] = [0, -1, 0],
    color: [number, number, number] = [1, 1, 1],
    intensity = 5.0,
    innerAngle = Math.PI / 10, // 默认 18° 核心全亮区
    outerAngle = Math.PI / 6, // 默认 30° 柔和光锥边缘
  ) {
    this.position = vec3.fromValues(position[0], position[1], position[2]);
    this.direction = vec3.normalize(
      vec3.fromValues(direction[0], direction[1], direction[2]),
    );
    this.color = [...color] as [number, number, number];
    this.intensity = intensity;
    this.innerAngle = innerAngle;
    this.outerAngle = outerAngle;
  }

  /**
   * 设置聚光灯在世界空间坐标的位置
   * @param x
   * @param y
   * @param z
   * @returns - 返回聚光灯实例
   */
  setPosition(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.position);
    return this;
  }

  /**
   * 设置聚光灯的朝向
   */
  setDirection(x: number, y: number, z: number): this {
    vec3.normalize(vec3.fromValues(x, y, z), this.direction);
    return this;
  }

  /**
   * 快捷瞄准方法  
   * 自动计算从当前灯位指向目标点的归一化照射方向
   */
  lookAt(tx: number, ty: number, tz: number): this {
    const px = this.position.at(0) ?? 0;
    const py = this.position.at(1) ?? 0;
    const pz = this.position.at(2) ?? 0;
    return this.setDirection(tx - px, ty - py, tz - pz);
  }
}
