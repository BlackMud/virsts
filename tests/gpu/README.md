# 真实 WebGPU 回归（可选）

```bash
npm run test:gpu
# 只跑部分场景
npm run test:gpu -- renderer gltf
# 指定浏览器（默认自动探测 Edge / Chrome）
GPU_TEST_BROWSER="C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" npm run test:gpu
```

运行器：[run-gpu-tests.mjs](./run-gpu-tests.mjs)。
它用 esbuild 打包 [scenarios/](./scenarios) 下的每个 `.ts`，通过本地 HTTP 服务 + 无头浏览器运行，场景把 checks 与 data POST 回 runner。任一检查失败或出现 `error` 状态时退出码非 0。

## 场景

| 场景 | 覆盖 |
| :--- | :--- |
| `renderer` | 7 个材质/贴图变体真实渲染、L4 `override` 特化与运行期贴图切换、L3 position-only 阴影与静态缓存、L2/绑定缓存（同 Geometry 7 个 draw 仅 3 次 vertex bind）、HDR target + `postProcessDrawCalls=1`、canvas resize 后 HDR target/tonemap bind group 重建、`renderer.stats` 汇总、无 validation/uncaptured error |
| `gltf` | 真实 `DamagedHelmet.glb` 加载、fitModelToSize、两帧渲染、静态阴影跳过、`scene.dispose()` 触发 Material.adoptTextures → Texture2D.destroy（本次 5 张贴图）、无 error |
| `hdr` | `TonemapPass` 真实 `rgba16float` → `rgba8unorm` 像素回读：0.18 经 ACES+sRGB 得到 141、alpha 0.5 透传为 128、HDR 4.0 输出 252 不溢出、exposure×2 时 0.18 经 ACES+sRGB 得 188；无 validation error |
| `bloom` | `BloomPass` 8×8 HDR 亮块 + Tonemap 像素回读：3 个 Bloom Pass、暗邻像素被提亮（26→201）、高阈值完全抑制光晕、关闭 Bloom 路径与无 Bloom 参考一致；无 validation error |
| `visual` | 真实 `ForwardRenderer` 32×32 HDR 目标像素回读：不透明 Basic 色 (0.5,0.25,0.1)、透明 0.5 alpha 线性混合 (0.35,0.325,0.45)、Tonemap 端到端匹配 sRGB 186/182/201、阴影开启使 21 个像素变暗且总亮度下降；无 validation error |
| `screenshots` | 160×120 golden PNG `hdr-bloom.png` 容差对比：HDR + Bloom + 透明混合 + clearColor，要求 meanAbsDiff≤2、maxDiff≤64、diff>16 的像素≤0.5%；`npm run test:gpu -- screenshots --update-golden` 可重新生成 golden |
| `spot-shadow` | 主聚光灯透视阴影真实 GPU 回归：64×64 HDR 回读显示 200 个像素被阴影变暗；方向光关闭时仅跑 SpotShadowMap Pass、静态帧缓存复用、关闭/重开/移动主光源失效、方向光+聚光灯双 Pass 共 6 draw；PBR/Lambert/Phong 均实际执行 |
| `skinning` | 真实 `Fox.glb` 骨骼蒙皮回归：24 关节 + Survey/Walk/Run 3 个 AnimationClip 解析、t=0→0.6 与切换 Walk 后 HDR 像素变化（280/317 像素）、方向光蒙皮阴影每帧重绘（shadowDrawCalls=1）、无 validation error |
| `ui` | 真实浏览器 DOM + FakeWorker 动态导入 `main.ts`：pointerdown/move/cancel 与 right pan/lostpointercapture 复位、worker error/messageerror/app-error toast、拖入 .glb、File.arrayBuffer 失败 toast、GPU device-lost 浮层；另覆盖 RenderSettingsPanel 分类/折叠/滑块消息/开关联动/重置/快照同步 |
| `benchmark` | 64 个共享 Geometry+Material 实例 + 12 个不同批组合的不透明物体 + 6 个透明物体；关视锥剔除；预热 4 帧后测 30 帧，并做 `sortOpaqueBatches` on/off A/B；输出 `renderer.stats` 中位数 |
| `gpu-timing` | `timestamp-query` 实测 GPU Pass 毫秒：静态帧 main/bloom/tonemap；每帧移动 caster 后包含 shadow；需要设备支持 timestamp-query，不支持时跳过 |

## 示例基准输出（仅参考，硬件/浏览器版本相关）

2026-12-20，Windows Edge headless（Intel GPU）本机一次运行：

```json
{
  "sorted": {
    "medianCpuRenderMs": 0.6,
    "medianCpuEncodeMs": 0.2,
    "opaqueBatches": 13,
    "transparentBatches": 6,
    "shadowBatches": 13,
    "mainDrawCalls": 19,
    "shadowDrawCalls": 0,
    "mainVertexBindCalls": 12,
    "mainIndexBindCalls": 4,
    "mainPipelineSwitches": 2,
    "materialBindSwitches": 19
  },
  "unsorted": {
    "medianCpuRenderMs": 0.5,
    "mainVertexBindCalls": 39,
    "mainIndexBindCalls": 13,
    "materialBindSwitches": 11
  }
}
```

解读：

- 稳态静态场景阴影缓存命中（`shadowDrawCalls=0`）；`shadowBatches=13` 为待绘制批次数。
- 该 benchmark 默认 Bloom 开启：每帧另有 3 个 Bloom Pass + 1 个 Tonemap（`renderer.stats.postProcessDrawCalls=4`，summary 未列出该字段）；关闭 Bloom 时为 1。
- L2 排序 + 绑定缓存把 main vertex/index bind 从 **39/13 降到 12/4**（含 skybox 后透明路径单独 reset 的 3/1），但按 Geometry 分组使 `materialBindSwitches` 从 11 增到 19——这是用更多材质绑定组切换换更少的顶点/索引绑定。
- `cpuRenderMs` / `cpuEncodeMs` 是 CPU 墙钟中位数，不是 GPU timestamp-query；该合成场景很小，headless 计时噪声较大，**不要把它当作速度阈值或单次排序收益的证明**，只作为后续优化的可重复基线。

### GPU timestamp-query 示例（`gpu-timing`，2026-12-20 本机 Edge / Intel GPU）

```json
{
  "static": { "frames": 8, "medianFrameGpuMs": 0.094062, "mainMs": 0.029271, "bloomMs": 0.04526, "tonemapMs": 0.019948 },
  "shadowInvalidating": { "frames": 8, "medianFrameGpuMs": 0.238957, "shadowMs": 0.113489, "mainMs": 0.059739, "bloomMs": 0.045677, "tonemapMs": 0.019792 },
  "cpuMedianRenderMs": 0.3999999761581421
}
```

该场景通过 `GPUContext.create(..., { enableTimestampQuery: true })` 请求 feature；设备不支持时输出 skipped 并正常结束。数值是硬件 / 浏览器相关的单个示例，不是绝对性能保证。

## Golden 截图

```bash
npm run test:gpu -- screenshots
# 有意调整画面后重建 golden（请确认新图符合预期再提交）
npm run test:gpu -- screenshots --update-golden
```

基准文件：`tests/gpu/golden/hdr-bloom.png`（160×120）。场景在 `tests/gpu/screenshotScene.ts`：暗色线性 clearColor + 橙色不透明块 + 高亮白块（触发 Bloom）+ 透明青色混合条。比较使用容差而不是逐字节相等：`meanAbsDiff ≤ 2`、`maxDiff ≤ 64`、diff > 16 的像素比例 ≤ 0.5%。

## 尚未覆盖

- CI 中运行 GPU 测试（需要带可用 WebGPU 的 runner；本地 Windows + Edge 已验证）；
- 更多 GPU / 驱动上的 golden 抽查与视觉调参（Bloom 强度、阴影 bias 等）。
