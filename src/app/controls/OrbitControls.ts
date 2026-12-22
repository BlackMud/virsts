import { vec3, type Vec3 } from "wgpu-matrix";
import { PerspectiveCamera } from "../../scene/Camera";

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
  /** 阻尼强度（按 60Hz 参考帧下的每帧插值比例；实际用 1 - exp(-lambda * dt) 保证帧率无关） */
  public dampingFactor = 0.12;

  // 上一次实际写入相机的状态；用于稳态跳过重复的 setPosition/lookAt
  private hasAppliedCamera = false;
  private appliedTargetX = 0;
  private appliedTargetY = 0;
  private appliedTargetZ = 0;

  constructor(camera: PerspectiveCamera) {
    this.camera = camera;
    // 相机在构造控制器前已经 lookAt(某目标) 时，以该目标为初始球心，避免首帧被拉回原点
    if (camera.isLookAtActive) {
      camera.getLookAtTarget(this.target);
    }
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
    this.hasAppliedCamera = false;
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
    // 1. 从当前球坐标实际状态推导相机 right/up（与 lookAt 的 viewMatrix 基一致）。
    //    不再读取上一帧 camera.viewMatrix，避免 controls.update 后同帧旋转再 pan 使用旧方向。
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const rightX = cy;
    const rightY = 0;
    const rightZ = -sy;
    const upX = -sy * sp;
    const upY = cp;
    const upZ = -cy * sp;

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
   * @param dt - 距上一帧的时间（秒，默认 1/60）；调用方应传实际帧间隔以实现帧率无关阻尼
   */
  update(dt = 1 / 60): void {
    const safeDt = Number.isFinite(dt)
      ? Math.min(0.1, Math.max(0, dt))
      : 1 / 60;
    const prevYaw = this.yaw;
    const prevPitch = this.pitch;
    const prevRadius = this.radius;
    const prevTx = this.target.at(0) ?? 0;
    const prevTy = this.target.at(1) ?? 0;
    const prevTz = this.target.at(2) ?? 0;

    if (this.enableDamping) {
      const referenceFrameRate = 60;
      const factor = Math.min(0.999999, Math.max(0, this.dampingFactor));
      const lambda = -Math.log(1 - factor) * referenceFrameRate;
      const alpha = 1 - Math.exp(-lambda * safeDt);
      const settleEpsilon = 1e-6;
      const damp = (current: number, goal: number): number =>
        Math.abs(goal - current) <= settleEpsilon
          ? goal
          : current + (goal - current) * alpha;

      this.yaw = damp(this.yaw, this.targetYaw);
      this.pitch = damp(this.pitch, this.targetPitch);
      this.radius = damp(this.radius, this.targetRadius);
      this.target[0] = damp(this.target.at(0) ?? 0, this.targetPan.at(0) ?? 0);
      this.target[1] = damp(this.target.at(1) ?? 0, this.targetPan.at(1) ?? 0);
      this.target[2] = damp(this.target.at(2) ?? 0, this.targetPan.at(2) ?? 0);
    } else {
      this.yaw = this.targetYaw;
      this.pitch = this.targetPitch;
      this.radius = this.targetRadius;
      vec3.copy(this.targetPan, this.target);
    }

    const finalTx = this.target.at(0) ?? 0;
    const finalTy = this.target.at(1) ?? 0;
    const finalTz = this.target.at(2) ?? 0;
    const stateChanged =
      this.yaw !== prevYaw ||
      this.pitch !== prevPitch ||
      this.radius !== prevRadius ||
      finalTx !== prevTx ||
      finalTy !== prevTy ||
      finalTz !== prevTz;
    const targetChanged =
      finalTx !== this.appliedTargetX ||
      finalTy !== this.appliedTargetY ||
      finalTz !== this.appliedTargetZ;

    // 输入已收敛且相机已写入相同状态时，不再无条件 setPosition/lookAt 标脏相机
    if (!this.hasAppliedCamera || stateChanged || targetChanged) {
      const cosPitch = Math.cos(this.pitch);
      const offsetX = Math.sin(this.yaw) * cosPitch * this.radius;
      const offsetY = Math.sin(this.pitch) * this.radius;
      const offsetZ = Math.cos(this.yaw) * cosPitch * this.radius;

      this.camera
        .setPosition(finalTx + offsetX, finalTy + offsetY, finalTz + offsetZ)
        .lookAt(finalTx, finalTy, finalTz);
      this.hasAppliedCamera = true;
      this.appliedTargetX = finalTx;
      this.appliedTargetY = finalTy;
      this.appliedTargetZ = finalTz;
    }
  }
}
