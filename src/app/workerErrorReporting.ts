/**
 * Demo Worker 到主线程的轻量错误桥。
 * 只负责把 worker 内未处理的 Promise rejection 与非致命业务失败（例如 GLB 加载失败）
 * 序列化为 { type: "app-error", source, message } 发给主线程；不依赖 DOM。
 */

export interface WorkerAppError {
  type: "app-error";
  source: string;
  message: string;
}

export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name || "未知错误";
  if (typeof error === "string") return error || "未知错误";
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/** 向主线程 post 一条可显示的 worker 错误（也会打印完整错误到 worker console） */
export function reportWorkerError(error: unknown, source = "worker"): void {
  const message = formatErrorMessage(error);
  console.error(`[worker-error:${source}]`, error);
  const scope = globalThis as unknown as {
    postMessage?: (message: WorkerAppError) => void;
  };
  if (typeof scope.postMessage !== "function") return;
  try {
    scope.postMessage({ type: "app-error", source, message });
  } catch (postError) {
    console.error("[worker-error] 无法把错误通知主线程:", postError);
  }
}

/**
 * 在 worker 入口调用：捕获未处理的 Promise rejection（例如 async onmessage / init 抛错），
 * 交给主线程显示 toast。同步未捕获错误仍由主线程的 worker "error" 监听器处理。
 */
export function installWorkerErrorReporting(source = "worker"): void {
  const scope = globalThis as unknown as {
    addEventListener?: (
      type: string,
      listener: (event: { reason?: unknown }) => void,
    ) => void;
  };
  scope.addEventListener?.("unhandledrejection", (event) => {
    reportWorkerError(event.reason, source);
  });
}
