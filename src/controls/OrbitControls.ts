import { vec3, type Vec3 } from "wgpu-matrix";
import { PerspectiveCamera } from "../scene/Camera";

export class OrbitControls {
  private readonly camera: PerspectiveCamera;

  // 当前实际的观察中心点
  public readonly target: Vec3 = vec3.fromValues(0, 0, 0);
  // 目标观察中心点（用于实现平移的阻尼缓动惯性）
  private readonly targetPan: Vec3 = vec3.fromValues(0, 0, 0);

  // 当前实际的球坐标状态
  public radius = 8;
  public yaw = 0;
  public pitch = 0.3;

  // 目标球坐标状态
  private targetRadius = 8;
  private targetYaw = 0;
  private targetPitch = 0.3;

  // 控制参数配置
  public rotateSpeed = 0.006;
  public zoomSpeed = 0.0015;
  public panSpeed = 0.0012;
  public minRadius = 1.5;
  public maxRadius = 100;
  public minPitch = -Math.PI * 0.48;
  public maxPitch = Math.PI * 0.48;
  public enableDamping = true;
  public dampingFactor = 0.12;

  constructor(camera: PerspectiveCamera) {
    this.camera = camera;
    this.syncFromCamera();
  }

  /**
   * 根据相机当前位置与 target，反向同步初始球坐标（避免首帧跳变）
   */
  syncFromCamera(): void {
    vec3.copy(this.target, this.targetPan);

    const cx = this.camera.position.at(0) ?? 0;
    const cy = this.camera.position.at(1) ?? 0;
    const cz = this.camera.position.at(2) ?? 8;

    const tx = this.target.at(0) ?? 0;
    const ty = this.target.at(1) ?? 0;
    const tz = this.target.at(2) ?? 0;

    const dx = cx - tx;
    const dy = cy - ty;
    const dz = cz - tz;

    this.radius = Math.max(this.minRadius, Math.hypot(dx, dy, dz));
    this.pitch = Math.max(
      this.minPitch,
      Math.min(
        this.maxPitch,
        Math.asin(Math.max(-1, Math.min(1, dy / this.radius))),
      ),
    );
    this.yaw = Math.atan2(dx, dz);

    this.targetRadius = this.radius;
    this.targetPitch = this.pitch;
    this.targetYaw = this.yaw;
  }

  /**
   * 外部直接修改观察目标点时调用（同步内部阻尼目标）
   */
  setTarget(x: number, y: number, z: number): this {
    vec3.set(x, y, z, this.target);
    vec3.set(x, y, z, this.targetPan);
    return this;
  }

  /**
   * 响应鼠标左键拖拽旋转
   */
  onRotate(dx: number, dy: number): void {
    this.targetYaw -= dx * this.rotateSpeed;
    this.targetPitch = Math.max(
      this.minPitch,
      Math.min(this.maxPitch, this.targetPitch + dy * this.rotateSpeed),
    );
  }

  /**
   * 响应鼠标滚轮缩放
   */
  onZoom(deltaY: number): void {
    const scale = 1 + deltaY * this.zoomSpeed;
    this.targetRadius = Math.max(
      this.minRadius,
      Math.min(this.maxRadius, this.targetRadius * Math.max(0.1, scale)),
    );
  }

  /**
   * 响应鼠标右键拖拽平移（沿着相机当前的局部右方向与上方向平移观察中心）
   */
  onPan(dx: number, dy: number): void {
    // 1. 直接从相机世界矩阵的第 0 列提取相机右方向 (Right)，第 1 列提取相机上方向 (Up)
    // 注：由于 camera 使用了 lookAt，需根据当前 viewMatrix 的第 0 行和第 1 行提取屏幕水平/垂直基向量最精准
    const m = this.camera.viewMatrix;
    const rightX = m.at(0) ?? 1;
    const rightY = m.at(4) ?? 0;
    const rightZ = m.at(8) ?? 0;

    const upX = m.at(1) ?? 0;
    const upY = m.at(5) ?? 1;
    const upZ = m.at(9) ?? 0;

    // 2. 平移距离与当前观察距离 radius 成正比，保证远近手感一致
    const factor = this.targetRadius * this.panSpeed;
    const moveX = (-dx * rightX + dy * upX) * factor;
    const moveY = (-dx * rightY + dy * upY) * factor;
    const moveZ = (-dx * rightZ + dy * upZ) * factor;

    const curTx = this.targetPan.at(0) ?? 0;
    const curTy = this.targetPan.at(1) ?? 0;
    const curTz = this.targetPan.at(2) ?? 0;

    vec3.set(curTx + moveX, curTy + moveY, curTz + moveZ, this.targetPan);
  }

  /**
   * 每帧渲染前调用：应用阻尼插值并更新相机位置与朝向
   */
  update(): void {
    if (this.enableDamping) {
      this.yaw += (this.targetYaw - this.yaw) * this.dampingFactor;
      this.pitch += (this.targetPitch - this.pitch) * this.dampingFactor;
      this.radius += (this.targetRadius - this.radius) * this.dampingFactor;

      const tx = this.target.at(0) ?? 0;
      const ty = this.target.at(1) ?? 0;
      const tz = this.target.at(2) ?? 0;

      const ptx = this.targetPan.at(0) ?? 0;
      const pty = this.targetPan.at(1) ?? 0;
      const ptz = this.targetPan.at(2) ?? 0;

      vec3.set(
        tx + (ptx - tx) * this.dampingFactor,
        ty + (pty - ty) * this.dampingFactor,
        tz + (ptz - tz) * this.dampingFactor,
        this.target,
      );
    } else {
      this.yaw = this.targetYaw;
      this.pitch = this.targetPitch;
      this.radius = this.targetRadius;
      vec3.copy(this.targetPan, this.target);
    }

    const cosPitch = Math.cos(this.pitch);
    const offsetX = Math.sin(this.yaw) * cosPitch * this.radius;
    const offsetY = Math.sin(this.pitch) * this.radius;
    const offsetZ = Math.cos(this.yaw) * cosPitch * this.radius;

    const finalTx = this.target.at(0) ?? 0;
    const finalTy = this.target.at(1) ?? 0;
    const finalTz = this.target.at(2) ?? 0;

    this.camera
      .setPosition(finalTx + offsetX, finalTy + offsetY, finalTz + offsetZ)
      .lookAt(finalTx, finalTy, finalTz);
  }
}
