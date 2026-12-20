# 自动化回归测试

```bash
npm test
```

运行器：[run-tests.mjs](./run-tests.mjs)

- 使用 Node 内置 `node:test` + `assert`，零新测试框架依赖；
- `npm test` 先运行 `tsc -p tests/tsconfig.json --noEmit`，保证测试代码类型正确（且不访问 private 字段）；
- 通过 esbuild 将 TypeScript 测试打包到系统临时目录后交给 `node --test`；
- 自定义 `wgsl-raw` 插件把 `.wgsl?raw` 按文本模块处理，与 Vite 语义一致；
- 测试使用 [fake-gpu.ts](./helpers/fake-gpu.ts) 的假 GPUDevice（Buffer / Texture / Sampler / BindGroup / 最小 RenderPass / `device.lost`），不需要浏览器或真实 GPU。

## 当前覆盖（29 tests）

- `geometry.test.ts`：setAttribute / setIndex / VertexBuffer 校验、Geometry.boundingBox、Box3 fast/precise
- `buffers.test.ts`：Uint16 索引 4 字节对齐、动态缓冲脏区间 / 扩容重传 / 写入长度校验
- `scene-graph.test.ts`：Node3D 防成环、脏父链、dispose 清理、traverseVisible
- `camera-controls.test.ts`：初始 lookAt target、帧率无关阻尼、收敛跳过写入、Camera view/VP 缓存、onPan 使用当前朝向而非上一帧 viewMatrix
- `gpu-context.test.ts`：带标签 uncaptured error、onError、device.lost、worker 通知、主动 destroy 抑制
- `material.test.ts`：UBO / bindGroup 脏标记、alphaCutoff、共享 fallback 纹理引用计数
- `gltf-texture-ownership.test.ts`：Material.adoptTextures 引用计数、GLTF 共享贴图随场景 dispose 释放、失败清理
- `gltf-loader.test.ts`：GLB 边界错误、sampler / image.uri / alphaMode、node.matrix 旋转分解
- `frustum.test.ts`：视锥体 AABB 相交

## 尚未自动化

- 浏览器真实 WebGPU 渲染冒烟 / 截图对比（透明排序、颜色管线、阴影）；
- GPU `timestamp-query` 性能基准；
- CI 接入。
