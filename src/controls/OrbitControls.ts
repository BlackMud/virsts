import { vec3, type Vec3 } from "wgpu-matrix";
import { PerspectiveCamera } from "../scene/Camera";

export class OrbitControls {
  private readonly camera: PerspectiveCamera;

  /**
   * 相机盯住的中心目标点（支持平移改变观察中心）
   */
  public readonly target: Vec3 = vec3.fromValues(0, 0, 0);

  /**
   * 球坐标参数：
   * radius: 当前相机到目标点的距离
   * yaw: 当前水平偏航角（绕 Y 轴旋转）
   * pitch: 当前垂直俯仰角（绕 X 轴旋转）
   */
  public radius = 8;
  public yaw = 0; // 水平偏航角（弧度）
  public pitch = 0.3;

  /**
   * 目标球坐标（用于实现丝滑的阻尼缓动惯性）
   * targetRadius: 目标半径
   * targetYaw: 目标偏航角
   * targetPitch: 目标俯仰角  
   */
  private targetRadius = 8;
  private targetYaw = 0;
  private targetPitch = 0.3;

  /**
   * 相机控制参数配置
   * rotateSpeed: 鼠标拖拽旋转的灵敏度
   * zoomSpeed: 鼠标滚轮缩放的灵敏度
   * minRadius: 相机距离目标点的最小距离
   * maxRadius: 相机距离目标点的最大距离
   * minPitch: 相机俯仰角的最小值（防止翻过头顶）
   * maxPitch: 相机俯仰角的最大值（防止翻过头顶）
   * enableDamping: 是否启用阻尼缓动效果
   * dampingFactor: 阻尼缓动的插值系数（0~1，越大越快）
   */
  public rotateSpeed = 0.006;
  public zoomSpeed = 0.0015;
  public minRadius = 1.5;
  public maxRadius = 20;
  public minPitch = -Math.PI * 0.48;
  public maxPitch = Math.PI * 0.48;
  public enableDamping = true;
  public dampingFactor = 0.12;

  constructor(camera: PerspectiveCamera) {
    this.camera = camera;
    this.syncFromCamera();
  }

  /**
   * 根据相机当前的位置，反向计算出初始的 radius、yaw、pitch（避免第一帧镜头跳变）
   */
  syncFromCamera(): void {
    // 获取相机在世界空间的坐标
    const cx = this.camera.position.at(0) ?? 0;
    const cy = this.camera.position.at(1) ?? 0;
    const cz = this.camera.position.at(2) ?? 8;

    // 获取相机盯住的目标点在世界空间的坐标
    const tx = this.target.at(0) ?? 0;
    const ty = this.target.at(1) ?? 0;
    const tz = this.target.at(2) ?? 0;

    // 1：计算相机相对于目标点的偏移量 (dx, dy, dz)
    const dx = cx - tx;
    const dy = cy - ty;
    const dz = cz - tz;

    // 2：根据偏移量计算球坐标（radius、yaw、pitch）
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
   * 响应鼠标拖拽旋转（传入主线程的 movementX, movementY）
   */
  onRotate(dx: number, dy: number): void {
    this.targetYaw -= dx * this.rotateSpeed;
    this.targetPitch = Math.max(
      this.minPitch,
      Math.min(this.maxPitch, this.targetPitch + dy * this.rotateSpeed),
    );
  }

  /**
   * 响应鼠标滚轮缩放（传入主线程的 wheel event.deltaY）
   */
  onZoom(deltaY: number): void {
    // 按当前距离的百分比缩放，离得远时缩放快，贴近物体时缩放细腻
    const scale = 1 + deltaY * this.zoomSpeed;
    this.targetRadius = Math.max(
      this.minRadius,
      Math.min(this.maxRadius, this.targetRadius * Math.max(0.1, scale)),
    );
  }

  /**
   * 每帧渲染前调用：应用阻尼插值，并将球坐标写回 Camera
   */
  update(): void {
    if (this.enableDamping) {
      this.yaw += (this.targetYaw - this.yaw) * this.dampingFactor;
      this.pitch += (this.targetPitch - this.pitch) * this.dampingFactor;
      this.radius += (this.targetRadius - this.radius) * this.dampingFactor;
    } else {
      this.yaw = this.targetYaw;
      this.pitch = this.targetPitch;
      this.radius = this.targetRadius;
    }

    // 核心球坐标转笛卡尔直角坐标公式
    //2 球坐标转相对偏移量（算出相机相对于目标点的 (offsetX, offsetY, offsetZ)）
    const cosPitch = Math.cos(this.pitch);
    const offsetX = Math.sin(this.yaw) * cosPitch * this.radius; //左右偏移
    const offsetY = Math.sin(this.pitch) * this.radius; //上下偏移
    const offsetZ = Math.cos(this.yaw) * cosPitch * this.radius; //前后偏移

    //3：加上观察中心点 target（得到相机最终的世界坐标）
    const tx = this.target.at(0) ?? 0;
    const ty = this.target.at(1) ?? 0;
    const tz = this.target.at(2) ?? 0;
    this.camera
      .setPosition(tx + offsetX, ty + offsetY, tz + offsetZ)
      .lookAt(tx, ty, tz);
  }
}
