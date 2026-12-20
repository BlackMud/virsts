// 浏览器 GPU 场景的轻量结果上报助手。每个 scenario 最终 POST /result，
// 由 tests/gpu/run-gpu-tests.mjs 汇总；失败或 validation error 由断言控制退出码。

export interface GpuCheck {
  name: string;
  pass: boolean;
  detail?: unknown;
}

export interface ScenarioReport {
  check(name: string, pass: boolean, detail?: unknown): void;
  /** 场景可附加的基线 / 指标数据（例如 benchmark） */
  data: Record<string, unknown>;
}

export async function runScenario(
  body: (report: ScenarioReport) => void | Promise<void>,
): Promise<void> {
  const checks: GpuCheck[] = [];
  const data: Record<string, unknown> = {};
  const report: ScenarioReport = {
    data,
    check(name, pass, detail) {
      checks.push({ name, pass, detail });
    },
  };
  const out: any = { status: "running", checks, data };
  try {
    await body(report);
    out.passed = checks.filter((c) => c.pass).length;
    out.failed = checks.filter((c) => !c.pass).length;
    out.status = out.failed === 0 ? "ok" : "failed";
  } catch (error: any) {
    out.passed = checks.filter((c) => c.pass).length;
    out.failed = checks.filter((c) => !c.pass).length;
    out.status = "error";
    out.error = String((error && error.stack) || error);
  }
  try {
    await fetch("/result", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(out),
    });
  } catch (error) {
    document.title = "POST_FAILED " + String(error);
  }
}
