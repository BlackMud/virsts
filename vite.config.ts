import { defineConfig } from "vite";
// import react from "@vitejs/plugin-react"; // Remove if using vanilla TS without React
import electron from "vite-plugin-electron/simple";

export default defineConfig({
  // CRITICAL: Must use relative paths so Electron can load dist/index.html via file://
  base: "./",

  plugins: [
    // react(),
    electron({
      main: {
        entry: "electron/main.ts",
      },
      preload: {
        input: "electron/preload.ts",
      },
    }),
  ],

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
