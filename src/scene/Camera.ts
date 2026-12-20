import { mat4, vec3, type Mat4, type Vec3 } from "wgpu-matrix";
import { Node3D } from "./Node3D";

/**
 * 定义一个透视投影相机类
 */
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

  // 复用的 eye 向量与 view/VP 缓存版本，避免稳态每帧 mat4.lookAt + 分配
  private readonly eye: Vec3 = vec3.fromValues(0, 0, 0);
  private projectionVersion = 0;
  private lastViewWorldVersion = -1;
  private lastViewUseLookAt = false;
  private lastViewProjectionVersion = -1;

  /**
   * 透视投影相机的参数
   * @param fov - 相机垂直视角
   * @param aspect - 画布的宽高比
   * @param near - 近裁剪面到相机眼睛的距离
   * @param far - 远裁剪面到相机眼睛的距离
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
    this.projectionVersion++;
  }

  /**
   * 让透视投影相机盯住空间中的某个目标点
   * @param x - 相机距离目标x轴的距离
   * @param y - 相机距离目标y轴的距离
   * @param z - 相机距离目标z轴的距离
   * @returns this 返回相机的实例
   */
  lookAt(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.target);
    this.markDirty();
    this.useLookAt = true;
    return this;
  }

  /**
   * 取消透视投影相机的 lookAt 追踪，改为纯逆矩阵模式
   */
  cancelLookAt(): this {
    this.useLookAt = false;
    return this;
  }

  /** 当前是否处于 lookAt 跟踪模式 */
  public get isLookAtActive(): boolean {
    return this.useLookAt;
  }

  /** 把当前 lookAt 目标复制到 out（默认新建，避免暴露内部可变向量） */
  public getLookAtTarget(out: Vec3 = vec3.create()): Vec3 {
    return vec3.copy(this.target, out);
  }

  /**
   * 更新相机的视图矩阵与最终的 View-Projection 组合矩阵
   */
  updateCameraMatrices(): void {
    this.updateWorldMatrix(true, false);
    if (
      this.lastViewWorldVersion === this.worldMatrixVersion &&
      this.lastViewUseLookAt === this.useLookAt &&
      this.lastViewProjectionVersion === this.projectionVersion
    ) {
      return;
    }

    if (this.useLookAt) {
      // 从相机世界坐标提取当前位置
      const eyeX = this.worldMatrix.at(12) ?? 0;
      const eyeY = this.worldMatrix.at(13) ?? 0;
      const eyeZ = this.worldMatrix.at(14) ?? 0;
      vec3.set(eyeX, eyeY, eyeZ, this.eye);
      mat4.lookAt(this.eye, this.target, this.up, this.viewMatrix);
    } else {
      // 视图矩阵 = 相机世界矩阵的逆矩阵
      mat4.invert(this.worldMatrix, this.viewMatrix);
    }

    mat4.multiply(
      this.projectionMatrix,
      this.viewMatrix,
      this.viewProjectionMatrix,
    );
    this.lastViewWorldVersion = this.worldMatrixVersion;
    this.lastViewUseLookAt = this.useLookAt;
    this.lastViewProjectionVersion = this.projectionVersion;
  }
}

/**
 * 
阴影贴图（Shadow Mapping）的两步深度对比原理
Shadow Mapping 的本质非常简单：“谁离太阳更近，谁就挡住了后面的人”。整个过程严格分为两趟渲染（Two-Pass）：
text
================================================================================
【第一趟 Pass 1：从“太阳正交相机”视角拍照（只记录最近深度，不画颜色）】
================================================================================
                        ☀ 太阳 (正交相机)
                       /        |        \
                      ▼         ▼         ▼
                    [0.3]     [0.3]      ...    <-- 射线撞到头盔顶部，距离太阳 0.3
                   ┌─────────────────┐
                   │   战损头盔模型    │          <-- 头盔挡住了正下方的地面！
                   └─────────────────┘
                      ┆         ┆         ▼
                      ┆(被挡住) ┆       [0.8]   <-- 射线没撞到头盔，直接打到地面，距离 0.8
  ────────────────────┴─────────┴─────────┴──────────────────── 地面 (Ground)

  最终生成【阴影深度贴图 ShadowMap】（一张只有 0.0~1.0 数字的黑白深度照片）：
  ┌───────────────────────────────────────────────────────────┐
  │ 0.8 │ 0.8 │ 0.3 │ 0.3 │ 0.3 │ 0.8 │ 0.8 │  (头盔区域记录 0.3，地面空旷区记录 0.8)
  └───────────────────────────────────────────────────────────┘


================================================================================
【第二趟 Pass 2：从“人眼相机”正常画画面，拿着每个像素去查太阳的深度照片】
================================================================================
  人眼相机正在渲染地面上的两个像素点：点 A（在头盔正下方）和 点 B（在空旷地面上）

  ▶ 检查地面【点 A】（头盔正下方）：
    1. 把点 A 的世界坐标乘以 lightViewProj，算出它离太阳的实际距离 = 0.8
    2. 去查 ShadowMap 对应位置的记录值 = 0.3 （头盔顶部的距离）
    3. 对比结果：实际距离 (0.8) > 贴图记录值 (0.3) ！
       ➔ 结论：前面有东西（在 0.3 处）把阳光截胡了！点 A 处于【阴影】中！

  ▶ 检查地面【点 B】（空旷地面）：
    1. 算出点 B 离太阳的实际距离 = 0.8
    2. 去查 ShadowMap 对应位置的记录值 = 0.8
    3. 对比结果：实际距离 (0.8) == 贴图记录值 (0.8) ！
       ➔ 结论：阳光一路畅通无阻打到了点 B！点 B 处于【明亮受光区】！
 */

/**
 * 定义一个正交投影相机类
 *
 * 正交相机视图变换公式:M_orth = S * T
 *
 * S = [  
 *   2/(r-l), 0,      0,     0,  
 *   0,     2/(t-b),  0,     0,  
 *   0,       0,    2/(n-f), 0,  
 *   0,       0,      0,     1,  
 * ]
 *
 * T = [  
 *   1,  0,  0,  -(r+l)/2,  
 *   0,  1,  0,  -(t+b)/2,  
 *   0,  0,  1,  -(n+f)/2,  
 *   0,  0,  0,     1,  
 * ]  
 *
 */
export class OrthographicCamera extends Node3D {
  public left: number;
  public right: number;
  public bottom: number;
  public top: number;
  public near: number;
  public far: number;

  public readonly viewMatrix: Mat4 = mat4.create(); //视图矩阵
  public readonly projectionMatrix: Mat4 = mat4.create(); //投影矩阵
  public readonly viewProjectionMatrix: Mat4 = mat4.create(); //视图投影矩阵

  public useLookAt = false;
  private readonly targetPoint: Vec3 = vec3.fromValues(0, 0, 0); // 观察的目标点
  private readonly upVector: Vec3 = vec3.fromValues(0, 1, 0); // 相机镜头方向的位置
  private readonly eye: Vec3 = vec3.fromValues(0, 0, 0);

  /**
   * 设置正交投影相机拍摄的区域，阴影覆盖的区域是一个正方形
   * @param left - 左边区域的长度
   * @param right - 右边区域的长度
   * @param bottom - 下边区域的长度
   * @param top - 上边区域的长度
   * @param near - 近剪切面
   * @param far - 远剪切面
   */
  constructor(
    left = -10,
    right = 10,
    bottom = -10,
    top = 10,
    near = 0.1,
    far = 50,
  ) {
    super();
    this.left = left;
    this.right = right;
    this.bottom = bottom;
    this.top = top;
    this.near = near;
    this.far = far;
    this.updateProjectionMatrix();
  }

  /**
   * 更新正交投影相机的投影矩阵
   * @returns 返回正交投影相机的实例
   */
  updateProjectionMatrix(): this {
    // wgpu-matrix 的 mat4.ortho 原生使用 WebGPU 的 [0, 1] 深度范围！
    mat4.ortho(
      this.left,
      this.right,
      this.bottom,
      this.top,
      this.near,
      this.far,
      this.projectionMatrix,
    );
    return this;
  }

  /**
   * 设置相机的观察点
   * @param x - 观察点坐标x的值
   * @param y - 观察点坐标y的值
   * @param z - 观察点坐标z的值
   * @returns  返回相机实例
   */
  lookAt(x: number, y: number, z: number): this {
    this.useLookAt = true;
    vec3.set(x, y, z, this.targetPoint);
    return this;
  }

  /**
   * 更新相机的矩阵
   * @returns 返回相机实例
   */
  updateCameraMatrices(): this {
    if (this.useLookAt) {
      this.updateWorldMatrix(true, false);
      const eyeX = this.worldMatrix.at(12) ?? 0;
      const eyeY = this.worldMatrix.at(13) ?? 0;
      const eyeZ = this.worldMatrix.at(14) ?? 0;
      vec3.set(eyeX, eyeY, eyeZ, this.eye);
      mat4.lookAt(
        this.eye,
        this.targetPoint,
        this.upVector,
        this.viewMatrix,
      );
    } else {
      this.updateWorldMatrix(true, false);
      mat4.invert(this.worldMatrix, this.viewMatrix);
    }

    mat4.multiply(
      this.projectionMatrix,
      this.viewMatrix,
      this.viewProjectionMatrix,
    );
    return this;
  }
}
