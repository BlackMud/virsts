import test from "node:test";
import assert from "node:assert/strict";
import { Node3D } from "../src/scene/Node3D.ts";

test("Node3D.add ignores self/ancestor cycles without mutating the tree", () => {
  const a = new Node3D();
  const b = new Node3D();
  const c = new Node3D();
  a.add(b); b.add(c);
  c.add(a);
  b.add(a);
  a.add(a);
  assert.equal(a.parent, null);
  assert.equal(b.parent, a);
  assert.equal(c.parent, b);
  assert.equal(a.children.length, 1);
  assert.equal(b.children.length, 1);
  assert.equal(c.children.length, 0);
  let visited = 0;
  a.traverse(() => visited++);
  assert.equal(visited, 3);
});

test("direct updateWorldMatrix settles dirty ancestors before using their matrices", () => {
  const p = new Node3D();
  const c = new Node3D();
  const g = new Node3D();
  p.add(c); c.add(g);
  p.setPosition(1, 0, 0); c.setPosition(2, 0, 0); g.setPosition(0, 3, 0);
  p.updateWorldMatrix(false, true);
  assert.equal(c.worldMatrix[12], 3);

  p.setPosition(10, 0, 0);
  c.updateWorldMatrix(); // updateParents defaults false
  assert.equal(c.worldMatrix[12], 12, "child must not keep a stale parent matrix");
  assert.equal(g.worldMatrix[12], 12);
  const pv = p.worldMatrixVersion, cv = c.worldMatrixVersion, gv = g.worldMatrixVersion;
  p.updateWorldMatrix(false, true);
  assert.equal(p.worldMatrixVersion, pv);
  assert.equal(c.worldMatrixVersion, cv);
  assert.equal(g.worldMatrixVersion, gv);
});

test("Node3D.dispose detaches children/parents and destroys every node once", () => {
  const log: string[] = [];
  class TrackedNode extends Node3D {
    constructor(name: string) {
      super();
      this.name = name;
    }
    destroySelf(_resources: Set<unknown>): void {
      log.push(this.name);
    }
  }
  const root = new TrackedNode("root");
  const a = new TrackedNode("a");
  const a1 = new TrackedNode("a1");
  const a2 = new TrackedNode("a2");
  const b = new TrackedNode("b");
  root.add(a); a.add(a1); a.add(a2); root.add(b);
  root.dispose();
  assert.deepEqual([...log].sort(), ["a", "a1", "a2", "b", "root"]);
  assert.equal(log.length, 5);
  for (const node of [a, a1, a2, b]) {
    assert.equal(node.parent, null);
    assert.equal(node.children.length, 0);
  }
  assert.equal(root.children.length, 0);
});

test("traverseVisible prunes invisible subtrees while traverse still visits them", () => {
  const root = new Node3D();
  const visibleChild = new Node3D();
  const hiddenParent = new Node3D();
  const hiddenGrandchild = new Node3D();
  hiddenParent.visible = false;
  root.add(visibleChild); root.add(hiddenParent); hiddenParent.add(hiddenGrandchild);

  let visibleCount = 0;
  root.traverseVisible(() => visibleCount++);
  assert.equal(visibleCount, 2, "root + visible child");
  let allCount = 0;
  root.traverse(() => allCount++);
  assert.equal(allCount, 4);
});
