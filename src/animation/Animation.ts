import { mat4, quat } from "wgpu-matrix";
import type { Node3D } from "../scene/Node3D";

export type AnimationInterpolation = "LINEAR" | "STEP";
export type AnimationPath = "translation" | "rotation" | "scale";

export interface AnimationChannel {
  target: Node3D;
  path: AnimationPath;
  /** 关键帧时间（秒，升序） */
  times: Float32Array;
  /** 与 times 对齐的向量值：translation/scale 为 vec3，rotation 为 xyzw 四元数 */
  values: Float32Array;
  interpolation: AnimationInterpolation;
}

export interface AnimationClip {
  name: string;
  duration: number;
  channels: AnimationChannel[];
}

/**
 * glTF quaternion (xyzw) → Node3D 使用的 YXZ 欧拉角。
 * 与 Node3D.updateLocalMatrix 的 Ry * Rx * Rz 顺序对应。
 */
export function quaternionToEulerYXZ(
  q: ArrayLike<number>,
): [number, number, number] {
  const m = mat4.fromQuat(quat.fromValues(q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1));
  const m12 = m.at(9) ?? 0;
  const rx = Math.asin(-Math.max(-1, Math.min(1, m12)));
  let ry = 0;
  let rz = 0;
  if (Math.abs(m12) < 0.99999) {
    ry = Math.atan2(m.at(8) ?? 0, m.at(10) ?? 0);
    rz = Math.atan2(m.at(1) ?? 0, m.at(5) ?? 0);
  } else {
    ry = Math.atan2(-(m.at(2) ?? 0), m.at(0) ?? 0);
  }
  return [rx, ry, rz];
}

interface KeyframeLocation {
  i0: number;
  i1: number;
  alpha: number;
}

function locateKeyframes(times: Float32Array, t: number): KeyframeLocation {
  const n = times.length;
  if (n <= 1 || t <= (times[0] ?? 0)) return { i0: 0, i1: 0, alpha: 0 };
  const last = n - 1;
  if (t >= (times[last] ?? 0)) return { i0: last, i1: last, alpha: 0 };
  let lo = 0;
  let hi = last;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if ((times[mid] ?? Infinity) <= t) lo = mid;
    else hi = mid;
  }
  const t0 = times[lo] ?? 0;
  const t1 = times[hi] ?? t0;
  return { i0: lo, i1: hi, alpha: t1 > t0 ? (t - t0) / (t1 - t0) : 0 };
}

function applyChannel(channel: AnimationChannel, time: number): void {
  const { target, path, times, values, interpolation } = channel;
  if (times.length === 0) return;
  const { i0, i1, alpha } = locateKeyframes(times, time);
  const useSecond = interpolation === "LINEAR" && i1 !== i0 && alpha > 0;
  const a = i0; // 命中 i0 或退化时使用该关键帧
  if (path === "rotation") {
    let q: Float32Array;
    if (!useSecond) {
      q = quat.fromValues(
        values[a * 4] ?? 0,
        values[a * 4 + 1] ?? 0,
        values[a * 4 + 2] ?? 0,
        values[a * 4 + 3] ?? 1,
      );
    } else {
      const qa = quat.fromValues(
        values[i0 * 4] ?? 0,
        values[i0 * 4 + 1] ?? 0,
        values[i0 * 4 + 2] ?? 0,
        values[i0 * 4 + 3] ?? 1,
      );
      const qb = quat.fromValues(
        values[i1 * 4] ?? 0,
        values[i1 * 4 + 1] ?? 0,
        values[i1 * 4 + 2] ?? 0,
        values[i1 * 4 + 3] ?? 1,
      );
      q = quat.slerp(qa, qb, alpha, quat.create());
    }
    const euler = quaternionToEulerYXZ(q);
    target.setRotation(euler[0], euler[1], euler[2]);
    return;
  }

  // translation / scale: vec3 linear interpolation；STEP 或首尾时取 i0。
  let out0 = values[a * 3] ?? 0;
  let out1 = values[a * 3 + 1] ?? 0;
  let out2 = values[a * 3 + 2] ?? 0;
  if (useSecond) {
    const b = i1;
    out0 += ((values[b * 3] ?? out0) - out0) * alpha;
    out1 += ((values[b * 3 + 1] ?? out1) - out1) * alpha;
    out2 += ((values[b * 3 + 2] ?? out2) - out2) * alpha;
  }
  if (path === "translation") target.setPosition(out0, out1, out2);
  else target.setScale(out0, out1, out2);
}

function wrapTime(time: number, duration: number): number {
  if (!(duration > 0)) return 0;
  return ((time % duration) + duration) % duration;
}

/**
 * 轻量动画播放器：一次播放一个 clip，逐通道采样并写回 Node3D 的 TRS。
 * 只实现 glTF 的 LINEAR / STEP；CUBICSPLINE 由加载器跳过。
 */
export class AnimationMixer {
  private readonly clips: AnimationClip[];
  private activeClip: AnimationClip | null = null;
  private time = 0;
  private speed = 1;
  private playing = false;

  constructor(clips: readonly AnimationClip[] = []) {
    this.clips = [...clips];
  }

  public get clipCount(): number {
    return this.clips.length;
  }

  public get clip(): AnimationClip | null {
    return this.activeClip;
  }

  public get currentTime(): number {
    return this.time;
  }

  public get isPlaying(): boolean {
    return this.playing;
  }

  public getClip(index: number): AnimationClip | undefined {
    return this.clips[index];
  }

  public play(index = 0, startTime = 0): this {
    const clip = this.clips[index];
    if (!clip) return this;
    this.activeClip = clip;
    this.time = wrapTime(startTime, clip.duration);
    this.playing = true;
    this.applyCurrentTime();
    return this;
  }

  public pause(): this {
    this.playing = false;
    return this;
  }

  public resume(): this {
    if (this.activeClip) this.playing = true;
    return this;
  }

  public stop(): this {
    this.playing = false;
    this.time = 0;
    return this;
  }

  public setSpeed(speed: number): this {
    if (Number.isFinite(speed)) this.speed = speed;
    return this;
  }

  public setTime(seconds: number): this {
    if (!this.activeClip) return this;
    this.time = wrapTime(seconds, this.activeClip.duration);
    this.applyCurrentTime();
    return this;
  }

  public update(deltaSeconds: number): void {
    if (!this.playing || !this.activeClip) return;
    const dt = Number.isFinite(deltaSeconds) ? deltaSeconds : 0;
    this.time = wrapTime(
      this.time + dt * this.speed,
      this.activeClip.duration,
    );
    this.applyCurrentTime();
  }

  private applyCurrentTime(): void {
    if (!this.activeClip) return;
    for (const channel of this.activeClip.channels) {
      applyChannel(channel, this.time);
    }
  }
}
