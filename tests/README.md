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

## 当前覆盖（63 tests）

- `geometry.test.ts`：setAttribute / setIndex / VertexBuffer 校验、Geometry.boundingBox、Box3 fast/precise
- `buffers.test.ts`：Uint16 索引 4 字节对齐、动态缓冲脏区间 / 扩容重传 / 写入长度校验
- `scene-graph.test.ts`：Node3D 防成环、脏父链、dispose 清理、traverseVisible
- `camera-controls.test.ts`：初始 lookAt target、帧率无关阻尼、收敛跳过写入、Camera view/VP 缓存、onPan 使用当前朝向而非上一帧 viewMatrix
- `gpu-context.test.ts`：带标签 uncaptured error、onError、device.lost、worker 通知、主动 destroy 抑制与 repeat destroy 只销毁一次
- `material.test.ts`：UBO / bindGroup 脏标记、alphaCutoff、共享 fallback 纹理引用计数
- `gltf-texture-ownership.test.ts`：Material.adoptTextures 引用计数、GLTF 共享贴图随场景 dispose 释放、失败清理
- `gltf-loader.test.ts`：GLB 边界错误、sampler / image.uri / alphaMode、node.matrix 旋转分解
- `gltf-loader.test.ts`（新增）：合成 2 关节 skin + JOINTS_0/WEIGHTS_0 + translation 动画，验证 Skeleton 绑定、`getAnimations(root)` 与 AnimationMixer 更新关节位置
- `frustum.test.ts`：视锥体 AABB 相交
- `renderer-stats.test.ts`：ForwardRenderer 每帧统计基线 / 静态阴影跳过、L2 不透明批次排序减少 pipeline switch、每 Pass 绑定缓存减少 vertex/index bind、L3 阴影 position-only（假 GPU RenderPass 命令录制）
- `worker-error-reporting.test.ts`：worker `unhandledrejection` → `{type:"app-error", source, message}`、`reportWorkerError` 与 Error/string/plain-object 格式化
- `material-specialization.test.ts`：Basic/Lambert/Phong 与 PBR 的贴图 featureKey / override constants、PipelineCache `fragmentConstants` 纳入 key 与规范化、ForwardRenderer 按 map 组合缓存与切回复用管线变体
- `render-target.test.ts`：`RenderTarget` 默认 rgba16float / usage、resize 不重建不变尺寸、重建销毁旧纹理与 clamp、分配失败回滚、destroy 幂等；ForwardRenderer HDR 目标懒 resize 与 destroy
- `render-settings.test.ts`：渲染参数默认值 / 非法字段回退 / 数值 clamp；`applyRenderSettings` → `captureRenderSettings` 通过 `getPlugin("bloom")` / `getPlugin("shadow-spot")` 对 Bloom / exposure / 光照 / 阴影 bias / 排序全字段往返
- `spot-shadow.test.ts`：从 `src/plugins/shadow-spot/` 导入 SpotShadowMapManager / createSpotShadowPlugin，fake-GPU 验证插件主聚光灯阴影 Pass 首帧 / 静态缓存 / 移动光源与开关失效；manager near/far/bias 范围与透视参数
- `skinning.test.ts`：Skeleton `jointWorld × inverseBind`、AnimationMixer LINEAR translation/scale、四元数 slerp rotation、STEP、pause/循环、Geometry joints/weights location 4/5 与 vec4 校验、权重归一化
- `renderer-plugin.test.ts`：`installDefaultPlugins` 注册第一方插件 API / Pass；重复 id、卸载移除 Pass 并销毁资源；`requiresShadowCasters` / `prepareFrame` / `onResize` 钩子与 uninstall 调用；`ForwardRenderer` destroy 幂等、销毁后 render / installPlugin / registerRenderPass 拒绝、`apiVersion` 不兼容拒绝
- `asset-loader.test.ts`：AssetLoaderRegistry 的显式 loaderId / 首个 canLoad 命中 / 重复 id / 未知 loader / 注销；GLTFAssetLoader 只识别 `.glb` URL 与 GLB magic ArrayBuffer；MaterialFactoryRegistry 注册 / 创建 / 重复 / 未知 id
- `public-api.test.ts`：`src/index.ts` 公共导出（engine / asset / plugin API 与 `RENDERER_PLUGIN_API_VERSION=1`）以及 package.json `exports` 的 `.` / `./plugins` 目标存在
- `architecture.test.ts`：扫描 core / scene / renderer / loader / animation / shaders / math 的 import，禁止引用 app / demos / plugins / ui / controls / main；验证 Demo Registry 的 id 列表与默认回退
- `render-pass-graph.test.ts`：RenderPassGraph 的 after/before 拓扑排序、isActive 跳过、GPU timing 标签、重复 id / 循环依赖 / dispose；ForwardRenderer 公开 passGraph / HDR 资源 getter、注册在 main→bloom 之间的自定义 Pass 及注销；Bloom 插件通过 `preTonemapAdditive` 槽接入 Tonemap

## 真实 GPU 回归（可选）

```bash
npm run test:gpu
# GPU_TEST_BROWSER="C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" npm run test:gpu
```

- 场景与基准说明见 [gpu/README.md](./gpu/README.md)；
- 十一个场景：`renderer`（统计/阴影缓存/L2/L3/L4/HDR 输出/Bloom 开关/resize）、`gltf`（真实头盔 + dispose 贴图释放）、`hdr`（ACES+sRGB 像素回读 / alpha 透传 / 高亮 clamp / exposure×2）、`bloom`（Bloom 像素回读：光晕提亮邻像素、高阈值抑制、关闭路径一致）、`visual`（真实 ForwardRenderer HDR 目标像素回读：不透明线性色 / 透明 0.5 alpha 线性混合 / Tonemap 端到端 / 阴影暗像素差异）、`spot-shadow`（主聚光灯透视阴影：Pass 调度 / 缓存 / 关闭重开 / 移动光源 / 方向光+聚光灯双阴影 / 像素变暗）、`skinning`（真实 Fox 蒙皮：24 关节 / 3 动画 / HDR 像素随姿势变化 / 蒙皮阴影逐帧重绘）、`screenshots`（160×120 golden PNG 容差对比：HDR + Bloom + 透明混合 / `--update-golden` 可重建）、`gpu-timing`（timestamp-query 实测 shadow/main/bloom/tonemap GPU 毫秒）、`ui`（pointer/worker/toast DOM 回归 + 渲染参数面板折叠 / 滑块 / 开关 / 重置 / 快照同步）、`benchmark`（多实例/多批次/透明场景 + 排序 A/B）；
- 需要带可用 WebGPU 的 Chromium 浏览器；本机 Windows Edge 已验证，Linux CI runner 可能需要额外 Vulkan/软件 WebGPU 配置；
- 失败检查或 validation/uncaptured error 会让命令以非 0 退出；已包含 GPU timestamp-query 基准与 golden PNG 截图对比。

## 尚未自动化

- CI 接入（尤其需要真实 WebGPU 的可选 GPU job）。
