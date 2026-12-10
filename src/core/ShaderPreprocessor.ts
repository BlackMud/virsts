import commonChunk from "../shaders/chunks/common.wgsl?raw";
import shadowChunk from "../shaders/chunks/shadow.wgsl?raw";

// 注册所有可被引用的公共片段
const CHUNK_REGISTRY: Record<string, string> = {
  "chunks/common.wgsl": commonChunk,
  "chunks/shadow.wgsl": shadowChunk,
};

/**
 * 展开 WGSL 源码中的 #include "..." 指令
 */
export function preprocessShader(source: string): string {
  return source.replace(
    /^\s*#include\s+"([^"]+)"\s*$/gm,
    (_match, path: string) => {
      const chunk = CHUNK_REGISTRY[path];
      if (chunk === undefined) {
        throw new Error(`WGSL 预处理失败：找不到引用的片段 "${path}"`);
      }
      return chunk;
    },
  );
}
