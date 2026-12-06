import { mat4, vec3, type Mat4, type Vec3 } from "wgpu-matrix";
import { Node3D } from "./Node3D";

export class PerspectiveCamera extends Node3D {
  public fov: number;
  public aspect: number;
  public near: number;
  public far: number;

  // 相机矩阵
  public readonly projectionMatrix: Mat4 = mat4.identity();
  public readonly viewMatrix: Mat4 = mat4.identity();
  public readonly viewProjectionMatrix: Mat4 = mat4.identity();

  // 相机的朝向控制
  private readonly target: Vec3 = vec3.fromValues(0, 0, 0);
  private readonly up: Vec3 = vec3.fromValues(0, 1, 0);
  private useLookAt = false;

  /**
   * 相机的透视投影参数
   * @param fov - 相机垂直视角
   * @param aspect - 画布的宽高比
   * @param near - 近裁剪面
   * @param far - 远裁剪面
   */
  constructor(fov = 60, aspect = 1, near = 0.1, far = 1000) {
    super();
    this.fov = fov;
    this.aspect = aspect;
    this.near = near;
    this.far = far;
    this.updateProjectionMatrix();
  }

  /**
   * 更新透视投影矩阵（画布 Resize 或修改 fov 后调用）
   */
  updateProjectionMatrix(): void {
    const fovRad = (this.fov * Math.PI) / 180;
    mat4.perspective(
      fovRad,
      this.aspect,
      this.near,
      this.far,
      this.projectionMatrix,
    );
  }

  /**
   * 让相机盯住空间中的某个目标点
   * @param x - 相机距离x轴的距离
   * @param y - 相机距离y轴的距离
   * @param z - 相机距离z轴的距离
   * @returns this 返回相机的实例
   */
  lookAt(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.target);
    this.useLookAt = true;
    return this;
  }

  /**
   * 取消相机的 lookAt 追踪，改为纯逆矩阵模式
   */
  cancelLookAt(): this {
    this.useLookAt = false;
    return this;
  }

  /**
   * 更新相机的视图矩阵与最终的 View-Projection 组合矩阵
   */
  updateCameraMatrices(): void {
    this.updateWorldMatrix(true, false);

    if (this.useLookAt) {
      // 从相机世界坐标提取当前位置
      const eyeX = this.worldMatrix.at(12) ?? 0;
      const eyeY = this.worldMatrix.at(13) ?? 0;
      const eyeZ = this.worldMatrix.at(14) ?? 0;
      const eye = vec3.fromValues(eyeX, eyeY, eyeZ);
      mat4.lookAt(eye, this.target, this.up, this.viewMatrix);
    } else {
      // 视图矩阵 = 相机世界矩阵的逆矩阵
      mat4.invert(this.worldMatrix, this.viewMatrix);
    }

    mat4.multiply(
      this.projectionMatrix,
      this.viewMatrix,
      this.viewProjectionMatrix,
    );
  }
}
