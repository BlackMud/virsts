import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { spawnSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "virsts-tests-"));
const outfile = path.join(outDir, "all.test.mjs");

try {
  // 测试源码是 TS；WGSL 的 ?raw 导入由与 Vite 相同的 text loader 语义处理。
  await build({
    absWorkingDir: root,
    entryPoints: [path.join(root, "tests/all.test.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outfile,
    sourcemap: "inline",
    logLevel: "warning",
    plugins: [
      {
        name: "wgsl-raw",
        setup(build) {
          build.onResolve({ filter: /\?raw$/ }, (args) => ({
            path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, "")),
            namespace: "wgsl-raw",
          }));
          build.onLoad({ filter: /.*/, namespace: "wgsl-raw" }, (args) => ({
            contents: fs.readFileSync(args.path, "utf8"),
            loader: "text",
          }));
        },
      },
    ],
  });

  const result = spawnSync(process.execPath, ["--test", outfile], {
    cwd: root,
    stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
