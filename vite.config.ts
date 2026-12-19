import { defineConfig } from "vite";

export default defineConfig({
  // 使用相对路径，构建产物可部署在任意子路径
  base: "./",

  worker: {
    // Bundles Web Workers as ES modules, natively supporting ?raw WGSL imports and code splitting
    format: "es",
  },

  build: {
    target: "esnext",
    outDir: "dist",
    assetsInlineLimit: 0, // Prevents inlining large binary assets awkwardly
  },
});
