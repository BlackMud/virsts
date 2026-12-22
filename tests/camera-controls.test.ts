import test from "node:test";
import assert from "node:assert/strict";
import { PerspectiveCamera } from "../src/scene/Camera.ts";
import { OrbitControls } from "../src/app/controls/OrbitControls.ts";

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

test("OrbitControls adopts camera lookAt target before the first update", () => {
  const cam = new PerspectiveCamera(60, 1, 0.1, 100);
  cam.setPosition(4, 5, 9).lookAt(1, 2, 3);
  cam.updateCameraMatrices();
  const controls = new OrbitControls(cam);
  assert.deepEqual(Array.from(controls.target), [1, 2, 3]);
  assert.ok(near(controls.radius, Math.sqrt(54)));
  assert.ok(near(controls.yaw, Math.atan2(3, 6)));
  assert.ok(near(controls.pitch, Math.asin(3 / Math.sqrt(54))));
});

function makeDampedControls(): OrbitControls {
  const cam = new PerspectiveCamera(60, 1, 0.1, 100);
  cam.setPosition(0, 0, 8).lookAt(0, 0, 0);
  cam.updateCameraMatrices();
  const controls = new OrbitControls(cam);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.onRotate(120, 60);
  return controls;
}

test("OrbitControls damping is frame-rate independent via 1-exp(-lambda*dt)", () => {
  const c60 = makeDampedControls();
  const c144 = makeDampedControls();
  const yaw0 = c60.yaw;
  // onRotate(120, …) 后目标 yaw 由公开的 rotateSpeed 可推导；不读取 private targetYaw
  const targetYaw = yaw0 - 120 * c60.rotateSpeed;
  for (let i = 0; i < 15; i++) c60.update(1 / 60); // 0.25s
  for (let i = 0; i < 36; i++) c144.update(1 / 144);
  const lambda = -Math.log(1 - 0.12) * 60;
  const expected = yaw0 + (targetYaw - yaw0) * (1 - Math.exp(-lambda * 0.25));
  assert.ok(near(c60.yaw, expected, 1e-9));
  assert.ok(near(c60.yaw, c144.yaw, 1e-6));
  assert.ok(near(c60.pitch, c144.pitch, 1e-6));

  const cDefault = makeDampedControls();
  const cExplicit = makeDampedControls();
  cDefault.update();
  cExplicit.update(1 / 60);
  assert.ok(near(cDefault.yaw, cExplicit.yaw, 1e-12));

  const cCap = makeDampedControls();
  const cSmall = makeDampedControls();
  cCap.update(10);
  cSmall.update(0.1);
  assert.ok(near(cCap.yaw, cSmall.yaw, 1e-12), "dt clamp 0.1s");
});

test("OrbitControls skips setPosition/lookAt when settled but reacts to input/setTarget", () => {
  const cam = new PerspectiveCamera(60, 1, 0.1, 100);
  cam.setPosition(0, 0, 8).lookAt(0, 0, 0);
  const controls = new OrbitControls(cam);
  let setCount = 0;
  let lookCount = 0;
  const origSet = cam.setPosition.bind(cam);
  const origLook = cam.lookAt.bind(cam);
  cam.setPosition = ((x: number, y: number, z: number) => {
    setCount++;
    return origSet(x, y, z);
  }) as any;
  cam.lookAt = ((x: number, y: number, z: number) => {
    lookCount++;
    return origLook(x, y, z);
  }) as any;

  controls.update(1 / 60);
  assert.equal(setCount, 1);
  assert.equal(lookCount, 1);
  controls.update(1 / 60); controls.update(1 / 60); controls.update(1 / 60);
  assert.equal(setCount, 1);
  assert.equal(lookCount, 1);

  const yawBeforeRotate = controls.yaw;
  controls.onRotate(80, 20);
  const expectedTargetYaw = yawBeforeRotate - 80 * controls.rotateSpeed;
  for (let i = 0; i < 20; i++) controls.update(0.1);
  assert.ok(setCount > 1);
  assert.ok(near(controls.yaw, expectedTargetYaw, 1e-9));
  const settledSets = setCount;
  const settledLooks = lookCount;
  for (let i = 0; i < 5; i++) controls.update(1 / 60);
  assert.equal(setCount, settledSets);
  assert.equal(lookCount, settledLooks);

  controls.setTarget(1, 2, 3);
  controls.update(1 / 60);
  assert.equal(setCount, settledSets + 1);
  assert.equal(lookCount, settledLooks + 1);
});

test("PerspectiveCamera caches view/VP but invalidates on transform, lookAt, projection and cancelLookAt", () => {
  const cam = new PerspectiveCamera(60, 1, 0.1, 100);
  cam.setPosition(0, 0, 8).lookAt(0, 0, 0);
  cam.updateCameraMatrices();
  cam.viewProjectionMatrix[0] = 12345;
  cam.updateCameraMatrices();
  assert.equal(cam.viewProjectionMatrix[0], 12345, "unchanged camera skips recompute");

  cam.setPosition(2, 0, 8);
  cam.updateCameraMatrices();
  assert.notEqual(cam.viewProjectionMatrix[0], 12345);
  assert.ok(Number.isFinite(cam.viewProjectionMatrix[0]));

  cam.viewProjectionMatrix[0] = 23456;
  cam.lookAt(1, 2, 3);
  cam.updateCameraMatrices();
  assert.notEqual(cam.viewProjectionMatrix[0], 23456);

  cam.viewProjectionMatrix[0] = 34567;
  cam.fov = 45;
  cam.updateProjectionMatrix();
  cam.updateCameraMatrices();
  assert.notEqual(cam.viewProjectionMatrix[0], 34567);

  cam.viewProjectionMatrix[0] = 45678;
  cam.cancelLookAt();
  cam.updateCameraMatrices();
  assert.notEqual(cam.viewProjectionMatrix[0], 45678);
});

test("OrbitControls.onPan uses current orbit orientation, not last frame camera.viewMatrix", () => {
  const cam = new PerspectiveCamera(60, 1, 0.1, 100);
  cam.setPosition(0, 0, 8).lookAt(0, 0, 0);
  cam.updateCameraMatrices();
  const controls = new OrbitControls(cam);
  controls.update(1 / 60);
  cam.updateCameraMatrices(); // baseline viewMatrix for yaw=0, pitch=0

  // Rotate and apply several controls.update frames without updating camera matrices:
  // camera.viewMatrix remains the old yaw=0 basis now.
  controls.onRotate(200, 40);
  for (let i = 0; i < 8; i++) controls.update(1 / 60);
  const staleView = Array.from(cam.viewMatrix);
  assert.notEqual(controls.yaw, 0);
  assert.ok(Math.abs(controls.yaw) > 0.05);

  const dx = 25;
  const dy = 13;
  const factor = controls.radius * controls.panSpeed; // 本测试没有缩放，radius === targetRadius
  const cy = Math.cos(controls.yaw);
  const sy = Math.sin(controls.yaw);
  const cp = Math.cos(controls.pitch);
  const sp = Math.sin(controls.pitch);
  const expected = [
    (-dx * cy + dy * (-sy * sp)) * factor,
    (dy * cp) * factor,
    (-dx * -sy + dy * (-cy * sp)) * factor,
  ];
  const before = Array.from(controls.target);
  controls.onPan(dx, dy);
  // targetPan 是 private；关闭阻尼并 update 一次，通过公开的 target 观察平移结果
  controls.enableDamping = false;
  controls.update(1 / 60);
  const actual = Array.from(controls.target).map((value, i) => value - before[i]);
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) < 1e-5,
      `pan delta[${i}] actual=${actual[i]} expected=${expected[i]}`,
    );
  }

  // Sanity: the stale viewMatrix basis would give a visibly different delta.
  const staleRight = [staleView[0], staleView[4], staleView[8]];
  const staleUp = [staleView[1], staleView[5], staleView[9]];
  const staleX = (-dx * staleRight[0] + dy * staleUp[0]) * factor;
  assert.ok(Math.abs(staleX - actual[0]) > 1e-4, "test must distinguish stale viewMatrix from current orientation");
});
