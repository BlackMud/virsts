import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_DEMO_ID,
  DEMO_DEFINITIONS,
  resolveDemo,
} from "../src/app/demoRegistry.ts";

const PROJECT_ROOT = process.cwd();
const SRC_ROOT = path.join(PROJECT_ROOT, "src");
const ENGINE_DIRS = [
  "core",
  "scene",
  "renderer",
  "loader",
  "animation",
  "shaders",
  "math",
];
const FORBIDDEN_PREFIXES = [
  path.join(SRC_ROOT, "app") + path.sep,
  path.join(SRC_ROOT, "demos") + path.sep,
  path.join(SRC_ROOT, "plugins") + path.sep,
  path.join(SRC_ROOT, "ui") + path.sep,
  path.join(SRC_ROOT, "controls") + path.sep,
  path.join(SRC_ROOT, "main.ts"),
];

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function collectRelativeImports(source: string): string[] {
  const specifiers: string[] = [];
  const fromOrDynamic = /(?:from\s*|import\s*\(\s*)["']([^"']+)["']/g;
  const sideEffect = /(?:^|[;\n])\s*import\s*["']([^"']+)["']/g;
  for (const pattern of [fromOrDynamic, sideEffect]) {
    for (const match of source.matchAll(pattern)) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers.filter((spec) => spec.startsWith("."));
}

test("engine directories do not import app, demos, plugins, ui, controls or main.ts", () => {
  const violations: string[] = [];
  for (const dir of ENGINE_DIRS) {
    for (const file of collectSourceFiles(path.join(SRC_ROOT, dir))) {
      const source = fs.readFileSync(file, "utf8");
      for (const specifier of collectRelativeImports(source)) {
        const resolved = path.resolve(path.dirname(file), specifier);
        if (
          FORBIDDEN_PREFIXES.some(
            (prefix) => resolved === prefix || resolved.startsWith(prefix),
          )
        ) {
          violations.push(
            `${path.relative(PROJECT_ROOT, file)} -> ${specifier}`,
          );
        }
      }
    }
  }
  assert.deepEqual(violations, [], "engine layer must stay independent from app/demos/plugins/UI");
});

test("demo registry exposes only registered demo ids and falls back to SkinsAnimalTest", () => {
  assert.deepEqual(
    DEMO_DEFINITIONS.map((demo) => demo.id),
    ["skins-animal", "pbr", "gltf", "shadow"],
  );
  assert.equal(DEFAULT_DEMO_ID, "skins-animal");
  assert.equal(resolveDemo(null).id, "skins-animal");
  assert.equal(resolveDemo("pbr").id, "pbr");
  assert.equal(resolveDemo("does-not-exist").id, "skins-animal");
  for (const demo of DEMO_DEFINITIONS) {
    assert.equal(typeof demo.createWorker, "function");
    assert.ok(demo.label.length > 0);
  }
});
