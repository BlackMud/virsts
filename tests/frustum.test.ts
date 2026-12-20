import test from "node:test";
import assert from "node:assert/strict";
import { Frustum } from "../src/scene/Frustum.ts";
import { Box3 } from "../src/scene/BoundingBox.ts";
import { PerspectiveCamera } from "../src/scene/Camera.ts";

test("Frustum intersects a near box and rejects a box behind the camera", () => {
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.setPosition(0, 0, 5).lookAt(0, 0, 0);
  camera.updateCameraMatrices();
  const frustum = new Frustum().setFromProjectionMatrix(
    camera.viewProjectionMatrix,
  );

  const inside = new Box3()
    .expandByPoint(-0.5, -0.5, -0.5)
    .expandByPoint(0.5, 0.5, 0.5);
  assert.equal(frustum.intersectsBox(inside), true);

  const behind = new Box3()
    .expandByPoint(-0.5, -0.5, 9.5)
    .expandByPoint(0.5, 0.5, 10.5);
  assert.equal(frustum.intersectsBox(behind), false);
});
