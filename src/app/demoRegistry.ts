/**
 * 浏览器 Demo 入口注册表：通过 ?demo=<id> 选择 worker 入口，默认使用 SkinsAnimalTest。
 * 新增 Demo 时只需在这里登记静态 worker URL，不再修改 main.ts 的注释开关。
 */
export interface DemoDefinition {
  id: "skins-animal" | "pbr" | "gltf" | "shadow";
  label: string;
  /** 直接内联 new Worker(new URL(...))，让 Vite 静态识别并编译 worker */
  createWorker: () => Worker;
}

export const DEFAULT_DEMO_ID: DemoDefinition["id"] = "skins-animal";

export const DEMO_DEFINITIONS: readonly DemoDefinition[] = [
  {
    id: "skins-animal",
    label: "SkinsAnimalTest · 骨骼蒙皮",
    createWorker: () =>
      new Worker(
        new URL(
          "../demos/SkinsAnimalTest/SkinsAnimalTest.worker.ts",
          import.meta.url,
        ),
        { type: "module" },
      ),
  },
  {
    id: "pbr",
    label: "PBR 材质",
    createWorker: () =>
      new Worker(
        new URL("../demos/pbrTest/pbrTest.worker.ts", import.meta.url),
        { type: "module" },
      ),
  },
  {
    id: "gltf",
    label: "GLTF 舞台聚光灯阴影",
    createWorker: () =>
      new Worker(
        new URL("../demos/gltTest/gltfTest.worker.ts", import.meta.url),
        { type: "module" },
      ),
  },
  {
    id: "shadow",
    label: "独立 SpotLight 阴影",
    createWorker: () =>
      new Worker(
        new URL(
          "../demos/shadowTest/SpotLitghtShadow.woker.ts",
          import.meta.url,
        ),
        { type: "module" },
      ),
  },
];

export function resolveDemo(
  requested: string | null | undefined,
): DemoDefinition {
  return (
    DEMO_DEFINITIONS.find((demo) => demo.id === requested) ??
    DEMO_DEFINITIONS.find((demo) => demo.id === DEFAULT_DEMO_ID) ??
    DEMO_DEFINITIONS[0]!
  );
}

export function createDemoWorker(demo: DemoDefinition): Worker {
  return demo.createWorker();
}
