import test from "node:test";
import assert from "node:assert/strict";
import { mat4 } from "wgpu-matrix";
import { createFakeDevice } from "./helpers/fake-gpu.ts";
import { Node3D } from "../src/scene/Node3D.ts";
import { Geometry } from "../src/scene/Geometry.ts";
import { Skeleton } from "../src/scene/Skeleton.ts";
import {
  AnimationMixer,
  quaternionToEulerYXZ,
  type AnimationClip,
} from "../src/animation/Animation.ts";
import { normalizeSkinWeights } from "../src/loader/GLTFLoader.ts";

function assertClose(actual: number | undefined, expected: number, eps = 1e-5): void {
  assert.ok(
    actual !== undefined && Math.abs(actual - expected) <= eps,
    `expected ${expected}, got ${actual}`,
  );
}

test("Skeleton.updateJointMatrices computes jointWorld * inverseBindMatrix", () => {
  const root = new Node3D();
  const joint = new Node3D();
  joint.setPosition(2, 3, 4);
  root.add(joint);
  const inverseBind = new Float32Array(mat4.translation([0, -1, 0]));
  const skeleton = new Skeleton([joint], inverseBind);
  assert.equal(skeleton.jointCount, 1);
  root.updateWorldMatrix(false, true);
  skeleton.updateJointMatrices();
  assertClose(skeleton.jointMatrices[12], 2);
  assertClose(skeleton.jointMatrices[13], 2);
  assertClose(skeleton.jointMatrices[14], 4);
  assert.throws(() => new Skeleton([joint], new Float32Array(15)), /长度/);
});

test("AnimationMixer samples LINEAR translation/scale, quaternion slerp rotation and STEP", () => {
  const target = new Node3D();
  const clip: AnimationClip = {
    name: "Move",
    duration: 1,
    channels: [
      {
        target,
        path: "translation",
        times: new Float32Array([0, 1]),
        values: new Float32Array([0, 0, 0, 2, 4, 6]),
        interpolation: "LINEAR",
      },
      {
        target,
        path: "scale",
        times: new Float32Array([0, 1]),
        values: new Float32Array([1, 1, 1, 3, 3, 3]),
        interpolation: "LINEAR",
      },
      {
        target,
        path: "rotation",
        times: new Float32Array([0, 1]),
        values: new Float32Array([0, 0, 0, 1, 0, Math.SQRT1_2, 0, Math.SQRT1_2]),
        interpolation: "LINEAR",
      },
    ],
  };
  const mixer = new AnimationMixer([clip]);
  assert.equal(mixer.clipCount, 1);
  mixer.play(0, 0);
  mixer.update(0.25);
  assertClose(target.position[0], 0.5);
  assertClose(target.position[1], 1);
  assertClose(target.scale[0], 1.5);
  assertClose(target.rotation[1], Math.PI / 8, 1e-4);
  assertClose(mixer.currentTime, 0.25);

  mixer.pause();
  mixer.update(0.5);
  assertClose(mixer.currentTime, 0.25);
  mixer.resume();
  mixer.setTime(0.75);
  assertClose(target.position[2], 4.5);

  const stepClip: AnimationClip = {
    name: "Step",
    duration: 1,
    channels: [
      {
        target,
        path: "translation",
        times: new Float32Array([0, 0.5, 1]),
        values: new Float32Array([0, 0, 0, 1, 0, 0, 9, 0, 0]),
        interpolation: "STEP",
      },
    ],
  };
  const stepMixer = new AnimationMixer([stepClip]);
  stepMixer.play(0, 0);
  stepMixer.setTime(0.75);
  assertClose(target.position[0], 1);
  stepMixer.setTime(0);
  target.setRotation(0, 0, 0);
  const euler = quaternionToEulerYXZ([0, Math.SQRT1_2, 0, Math.SQRT1_2]);
  assertClose(euler[1], Math.PI / 2, 1e-4);
});

test("Geometry exposes joints/weights at locations 4/5 and validates vec4 skin attributes", () => {
  const dev = createFakeDevice();
  const geometry = new Geometry(dev.device);
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  geometry.setAttribute("position", positions, 3);
  geometry.setAttribute("normal", new Float32Array(9), 3);
  geometry.setAttribute("uv", new Float32Array(6), 2);
  assert.equal(geometry.hasSkinAttributes, false);
  geometry.setAttribute("joints", new Float32Array(12), 4);
  geometry.setAttribute("weights", new Float32Array(12), 4);
  assert.equal(geometry.hasSkinAttributes, true);
  const locations = geometry
    .getVertexBufferLayouts()
    .flatMap((layout) => layout.attributes.map((attr) => attr.shaderLocation));
  assert.deepEqual(locations.sort((a, b) => a - b), [0, 1, 2, 4, 5]);
  assert.throws(
    () => geometry.setAttribute("weights", new Float32Array(9), 3),
    /itemSize 必须为 4/,
  );
  assert.throws(
    () => geometry.setAttribute("joints", new Float32Array(4), 4),
    /顶点数/,
  );
  geometry.destroy();
});

test("normalizeSkinWeights normalizes nonzero 4-weight groups and preserves zero weights", () => {
  const weights = new Float32Array([1, 1, 0, 0, 0.2, 0.8, 0, 0, 0, 0, 0, 0]);
  normalizeSkinWeights(weights);
  assert.deepEqual(Array.from(weights.slice(0, 4)), [0.5, 0.5, 0, 0]);
  assertClose(weights[4], 0.2);
  assertClose(weights[5], 0.8);
  assert.deepEqual(Array.from(weights.slice(8, 12)), [0, 0, 0, 0]);
});
