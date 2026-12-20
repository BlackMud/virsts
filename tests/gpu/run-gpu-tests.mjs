// 真实浏览器 / WebGPU 回归 runner。
//
// 用法：
//   npm run test:gpu
//   npm run test:gpu -- renderer gltf
//   GPU_TEST_BROWSER="C:\\Program Files\\...\\chrome.exe" npm run test:gpu
//
// 自动发现 tests/gpu/scenarios/*.ts，esbuild 打包后通过本地 HTTP 服务与
// 无头浏览器运行；每个场景把结果 POST 回 /result。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const virstsDir = path.resolve(testsDir, "../..");
const scenarioDir = path.join(testsDir, "scenarios");
const require = createRequire(path.join(virstsDir, "package.json"));
const esbuild = require("esbuild");

function findBrowser() {
  const fromEnv = process.env.GPU_TEST_BROWSER || process.env.CHROME_PATH || process.env.EDGE_PATH;
  const candidates = [
    fromEnv,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore invalid env path and try next candidate
    }
  }
  throw new Error(
    "未找到可用于 WebGPU 测试的 Chrome/Edge。请设置 GPU_TEST_BROWSER 为浏览器可执行文件绝对路径。",
  );
}

const allScenarios = fs
  .readdirSync(scenarioDir)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => name.slice(0, -3))
  .sort();
const rawArgs = process.argv.slice(2);
if (rawArgs.includes("--list")) {
  console.log(allScenarios.join("\n"));
  process.exit(0);
}
const updateGolden = rawArgs.includes("--update-golden");
const requested = rawArgs.filter((arg) => !arg.startsWith("-"));
let names = requested.length ? requested : allScenarios;
if (updateGolden && requested.length === 0) names = ["screenshots"];
for (const name of names) {
  if (!allScenarios.includes(name)) {
    throw new Error(`未知 GPU scenario: ${name}（可用: ${allScenarios.join(", ")}）`);
  }
}
const browserPath = findBrowser();

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "virsts-gpu-tests-"));
const bundleDir = path.join(tempRoot, "bundles");
const goldenDir = path.join(testsDir, "golden");
fs.mkdirSync(goldenDir, { recursive: true });
fs.mkdirSync(bundleDir, { recursive: true });

await esbuild.build({
  absWorkingDir: virstsDir,
  entryPoints: names.map((name) => path.join(scenarioDir, `${name}.ts`)),
  outdir: bundleDir,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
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

function makeHtml() {
  return `<!doctype html><meta charset='utf-8'><title>virsts GPU tests</title><body><script>window.__UPDATE_GOLDEN__ = ${updateGolden ? "true" : "false"};</script><script type='module' src='/bundle.mjs'></script></body>`;
}

async function runScenario(name) {
  const bundlePath = path.join(bundleDir, `${name}.js`);
  if (!fs.existsSync(bundlePath)) throw new Error(`bundle missing: ${bundlePath}`);
  const html = makeHtml();
  let resolveResult;
  let rejectResult;
  let settled = false;
  const resultPromise = new Promise((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    if (req.method === "POST" && urlPath === "/result") {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        if (settled) return;
        settled = true;
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok");
        try {
          resolveResult(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          rejectResult(new Error(`invalid result JSON for ${name}: ${error}`));
        }
      });
      return;
    }
    if (req.method === "GET" && (urlPath === "/" || urlPath === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    if (req.method === "GET" && urlPath === "/bundle.mjs") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end(fs.readFileSync(bundlePath));
      return;
    }
    if (
      updateGolden &&
      req.method === "POST" &&
      urlPath.startsWith("/golden-update/")
    ) {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const fileName = path.basename(urlPath.slice("/golden-update/".length));
        fs.writeFileSync(path.join(goldenDir, fileName), Buffer.concat(chunks));
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok");
      });
      return;
    }
    if (req.method === "GET" && urlPath.startsWith("/golden/")) {
      const fileName = path.basename(urlPath.slice("/golden/".length));
      const file = path.join(goldenDir, fileName);
      if (fs.existsSync(file)) {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(fs.readFileSync(file));
        return;
      }
    }
    if (req.method === "GET" && urlPath.startsWith("/models/")) {
      const base = path.basename(urlPath);
      const file = path.join(virstsDir, "public", "models", base);
      if (fs.existsSync(file)) {
        res.writeHead(200, { "content-type": "model/gltf-binary" });
        res.end(fs.readFileSync(file));
        return;
      }
    }
    if (req.method === "GET" && urlPath === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  const profileDir = path.join(tempRoot, `profile-${name}`);
  const args = [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu-sandbox",
    "--enable-unsafe-webgpu",
    "--no-first-run",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    `--user-data-dir=${profileDir}`,
    `http://127.0.0.1:${port}/`,
  ];
  const browser = spawn(browserPath, args, { stdio: "ignore", windowsHide: true });
  let exitCode = null;
  browser.once("exit", (code) => {
    exitCode = code;
    if (!settled) {
      settled = true;
      rejectResult(new Error(`browser exited before result (${code}) for ${name}`));
    }
  });
  browser.once("error", (error) => {
    if (!settled) {
      settled = true;
      rejectResult(error);
    }
  });
  const timeout = setTimeout(() => {
    if (!settled) {
      settled = true;
      rejectResult(new Error(`scenario timeout (120s): ${name}`));
    }
  }, 120000);
  try {
    return await resultPromise;
  } finally {
    clearTimeout(timeout);
    try { browser.kill(); } catch {}
    await new Promise((resolve) => server.close(resolve));
  }
}

let failedScenarios = 0;
try {
  console.log(`Browser: ${browserPath}`);
  console.log(`Scenarios: ${names.join(", ")}`);
  for (const name of names) {
    console.log(`\n▶ ${name}`);
    let result;
    try {
      result = await runScenario(name);
    } catch (error) {
      failedScenarios++;
      console.error(`✘ ${name}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const check of result.checks ?? []) {
      if (check.pass) console.log(`  ✔ ${check.name}`);
      else {
        console.log(`  ✘ ${check.name}`);
        if (check.detail !== undefined) console.log(`     ${JSON.stringify(check.detail)}`);
      }
    }
    if (result.status !== "ok") {
      failedScenarios++;
      if (result.error) console.error(result.error);
      console.error(
        `✘ ${name}: status=${result.status} passed=${result.passed ?? "?"} failed=${result.failed ?? "?"}`,
      );
    } else {
      console.log(`  ok (${result.passed}/${(result.passed ?? 0) + (result.failed ?? 0)} checks)`);
    }
    if (result.data && Object.keys(result.data).length > 0) {
      console.log(`  DATA ${JSON.stringify(result.data)}`);
    }
  }
} finally {
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.warn("cleanup temp dir failed:", error);
  }
}

if (failedScenarios > 0) {
  console.error(`\nGPU tests failed: ${failedScenarios} scenario(s)`);
  process.exitCode = 1;
} else {
  console.log(`\nGPU tests passed: ${names.length} scenario(s)`);
}
