# WebGPU 3D 渲染引擎 (WebGPU 3D Engine)

一个基于现代 WebGPU 与 TypeScript 从零构建的轻量化、高性能 3D 渲染引擎。项目采用**“底层硬件抽象 -> 中层场景图 -> 上层渲染调度”**的三层解耦架构，全核心代码实现 **100% 零 DOM 依赖**，原生支持基于 `OffscreenCanvas` 的 Web Worker 离屏多线程渲染。

> 架构分层边界、依赖方向与插件扩展约定见 [ARCHITECTURE.md](./ARCHITECTURE.md)。

## 🚀 快速开始（浏览器）

项目已移除 Electron 桌面端，使用 Vite 直接在浏览器中运行：

```bash
npm install
npm run dev
# 打开终端提示的地址，默认 http://localhost:5173
```

- `npm run build`：执行 `tsc && vite build`，静态产物输出到 `dist/`
- `npm run preview`：本地预览构建产物
- `npm test`：先对 `tests/` 做类型检查，再运行 Node 自动化回归（`node:test` + esbuild 处理 `.wgsl?raw`，当前 63 项，无需浏览器 / GPU）
- `npm run test:gpu`：可选的真实浏览器 GPU 回归（renderer / gltf / hdr / bloom / visual / spot-shadow / skinning / screenshots / ui / benchmark / gpu-timing 十一场景；需要支持 WebGPU 的 Edge/Chrome，可用 `GPU_TEST_BROWSER` 指定浏览器路径；详见 [tests/gpu/README.md](./tests/gpu/README.md)）
- 交互：左键拖拽旋转、右键拖拽平移、滚轮缩放；右上角按钮或直接拖入 `.glb` 可热替换模型
- 架构边界：`tests/architecture.test.ts` 禁止 core / scene / renderer / loader / animation / shaders / math 导入 app / demos / plugins / ui / controls / main
- Demo 选择：通过 `?demo=skins-animal|pbr|gltf|shadow` 切换（默认 `skins-animal`）；注册表在 `src/app/demoRegistry.ts`，应用入口 `src/app/`，Worker 演示 `src/demos/`；新增 Demo 不再修改 main.ts 的注释开关
- 第一方插件：Bloom / SpotLight shadow / Skybox / Devtools 位于 `src/plugins/`；参考 App 在 Worker 初始化时调用 `installDefaultPlugins(renderer, { skyboxSize: 256 })` 默认安装（`skyboxSize: null` 可关闭天空盒）；宿主 API 为 `installPlugin` / `uninstallPlugin` / `getPlugin`
- 公共 API：`src/index.ts`（curated engine / contracts / plugins barrel）与 `src/plugins/index.ts`；`package.json` 的 `exports` 暴露 `.` 与 `./plugins`（当前是 private 源码包，尚未发布 npm 包）
- 资产 / Material 合约：`AssetLoaderRegistry` + `GLTFAssetLoader`（`.glb` URL 或 GLB `ArrayBuffer` → `{ root, animations }`）；`MaterialFactoryRegistry` + `MaterialFactory`（`GLTFMaterialFactory` 是其 GLTF 特化）；`RENDERER_PLUGIN_API_VERSION = 1` 与 `RendererPlugin.apiVersion` 兼容校验
- 生命周期：`ForwardRenderer.destroy()` / `GPUContext.destroy()` 幂等；销毁后 `render` / `installPlugin` / `registerRenderPass` 抛错；插件按安装逆序卸载
- 渲染参数面板：画布右侧可折叠面板，按 **Bloom 后处理 / 色调映射 / 光照 / 阴影 / 渲染选项** 分类；阴影内含平行光/聚光灯阴影开关与 Bias 滑块，实时同步 PBR / GLTF / SkinsAnimalTest Worker 并更新画面，`恢复默认` 一键重置（`src/app/ui/RenderSettingsPanel.ts` + `src/app/renderSettings.ts`）

---

## 🏗️ 整体架构概览

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ 浏览器交互接入层 (src/app/ & src/demos/)                                    │
│  - 浏览器入口：文件选择 / 全窗口拖拽 .glb，Transferable 零拷贝热替换         │
│  - RenderSettingsPanel：右侧可折叠参数面板，滑块/开关实时同步 Worker         │
│  - OrbitControls：零 DOM 球坐标轨道控制、阻尼惯性、缩放与屏幕空间平移       │
├────────────────────────────────────────────────────────────────────────────┤
│ 第 3 层：模块化前向渲染调度层 (src/renderer/)                               │
│  - ForwardRenderer：帧准备、插件宿主、全局多光源与 IBL 环境同步             │
│  - RenderPassGraph：FrameGraph 式 Pass 排序、isActive 与 GPU timing 标记    │
│  - DirectionalShadowPass / MainPass / TonemapPass：核心内置 Pass            │
│  - SceneBatcher / ShadowMapManager：合批、视锥剔除与方向光 Shadow Pass      │
├────────────────────────────────────────────────────────────────────────────┤
│ 第一方插件 (src/plugins/)                                                   │
│  - Bloom / SpotShadow / Skybox / Devtools：通过 RendererPlugin 安装与卸载   │
│  - 通过 ForwardPassContext / environment / additive / timing hooks 扩展     │
├────────────────────────────────────────────────────────────────────────────┤
│ 第 2 层：场景图、PBR 材质与资产层 (src/scene/, src/animation/, src/shaders/, src/loader/)│
│  - Node3D & Mesh：双层脏矩阵缓存 (local/worldDirty) 与去重资源释放 dispose()│
│  - Camera & Frustum：透视/正交相机与 WebGPU [0, 1] 六平面视锥体剔除器       │
│  - Geometry & BoundingBox：SoA 顶点管理、AABB 缓存与一键自动居中归一化       │
│  - Skeleton & AnimationMixer：joints×inverseBind、LINEAR/STEP 关键帧与 slerp │
│  - Material & Shaders：独立 .wgsl 着色器、PBR + IBL 环境反射/Phong/Lambert  │
│  - Light：平行光 (Directional)、动态点光源 (Point) 与聚光灯 (Spot)           │
│  - GLTFLoader：二进制 .glb 解析、完整 PBR 贴图提取与双缓冲热替换            │
├────────────────────────────────────────────────────────────────────────────┤
│ 第 1 层：底层硬件抽象层 RHI (src/core/)                                     │
│  - GPUContext：设备初始化、Canvas 自适应与深度缓冲管理                      │
│  - buffer/：统一接口的静态缓冲与 2 倍自动扩容、队列围栏延迟回收动态缓冲     │
│  - Texture：纹理视图切片、全局采样器缓存池与 GPU 全屏 Mipmap 生成器         │
│  - PipelineCache：着色器模块与纯深度/颜色渲染管线配置键缓存池                 │
└────────────────────────────────────────────────────────────────────────────┘
```

> GPU 资源分类、绑定组布局、Pass 资源映射与显存生命周期已移至 [ARCHITECTURE.md](./ARCHITECTURE.md) 的「GPU 资源分配与显存架构」一节。

## ✅ 已完成的核心功能与进展

> 按能力分组，只保留结论与关键约束；GPU 资源布局、绑定槽位与显存生命周期详见 [ARCHITECTURE.md](./ARCHITECTURE.md) 第 8 节。

### 1. 第 1 层：底层硬件抽象层 (`src/core/`)

| 功能 | 描述 |
| :--- | :--- |
| **GPU 上下文与设备生命周期** (`GPUContext.ts`) | 创建适配器 / 设备、配置 `OffscreenCanvas`、维护可自动 resize 的 `depth24plus` 深度缓冲；支持 `timestamp-query` 可选 feature、带标签的 `uncapturederror` 与 `device.lost` 监听、`onError` 订阅。Worker 中把 GPU 错误上报主线程；设备丢失不自动重建，提示刷新。`destroy()` 幂等。 |
| **HDR 离屏颜色目标** (`RenderTarget.ts`) | 默认 `rgba16float`，支持懒 resize（按设备上限 clamp、失败回滚）与幂等销毁；主通道及 Bloom 插件的半分辨率目标均基于它管理。 |
| **统一缓冲抽象** (`buffer/`) | 静态 `VertexBuffer` / `IndexBuffer` / `UniformBuffer` 与动态 `DynamicUniformBuffer` / `DynamicStorageBuffer` / `DynamicVertexBuffer`；动态缓冲支持 2× 扩容、差异脏区间上传、基于 `onSubmittedWorkDone()` 的队列围栏延迟回收旧显存。 |
| **纹理与 Mipmap** (`Texture.ts`) | `Texture2D`、全局 `GPUSampler` 缓存池、全屏三角形降采样的 `MipmapGenerator`、1×1 兜底纹理；可在 Worker 中生成多级渐远纹理。 |
| **管线缓存** (`PipelineCache.ts`) | 按 shader / layout 数值 ID 与管线状态缓存 `GPUShaderModule` / `GPURenderPipeline`（含 depth-only）；`fragmentConstants`（WGSL override）纳入 key；材质 × 几何体 × 贴图特性的管线变体由渲染侧缓存复用。 |

### 2. 第 2 层：场景、材质、动画与资产 (`src/scene/`, `src/animation/`, `src/shaders/`, `src/loader/`)

| 功能 | 描述 |
| :--- | :--- |
| **场景节点与层级** (`Node3D.ts`) | 位移、旋转（YXZ 欧拉角）、缩放与多层父子嵌套；`localDirty` / `worldDirty` 剪枝传播与 `worldMatrixVersion`；防成环、脏父链向上结算、`visible` 层级继承，以及按引用去重的 `dispose()` 清理。 |
| **相机、视锥与包围盒** (`Camera.ts`, `Frustum.ts`, `BoundingBox.ts`) | `PerspectiveCamera` / `OrthographicCamera`、lookAt 跟踪与 view/VP 缓存；Gribb-Hartmann 六平面视锥（适配 WebGPU `[0, 1]` 深度）与 AABB 相交检测；`Box3` 支持 fast / precise 计算与 `fitModelToSize`。 |
| **几何体** (`Geometry.ts`) | SoA 分缓冲存储与标准属性 location 映射（position / normal / uv / joints / weights）；uint16 / uint32 索引、AABB 缓存、`updateAttribute()` 动态更新；校验 itemSize、数据长度、顶点数与索引范围。 |
| **骨骼与动画** (`Skeleton.ts`, `animation/Animation.ts`) | `Skeleton` 计算 `jointWorld × inverseBind`；`AnimationMixer` 支持 translation / scale LINEAR、rotation 四元数 slerp、STEP、play / pause / resume / stop / speed；CUBICSPLINE 暂不支持。四份材质 WGSL 的 `vs_skinned` 做 4 权重蒙皮，位置与法线同时用于主通道和阴影。 |
| **材质体系** (`Material.ts` + 独立 `.wgsl`) | `Basic` 无光照、`Lambert` 漫反射、`Phong` Blinn-Phong、`PBR` Cook-Torrance（GGX / Smith / Schlick、法线 / 金属粗糙度 / 自发光 / 遮蔽贴图、近似 IBL）；统一 `uniformDirty` / `bindGroupDirty`、运行期参数 setter、每贴图独立 sampler、alpha cutoff / transparent。 |
| **线性 HDR 与材质特化** | 材质与主通道输出线性 HDR，Tonemap 统一做 ACES Filmic + sRGB OETF；材质 shader 用独立文件内的 `override` 常量按贴图组合做编译期特化。每个材质保持独立 `.wgsl`，不抽公共 chunk、不用 TS 拼接 WGSL。 |
| **方向光与聚光灯阴影** | 方向光使用 2048² depth32float、自动拟合 / texel snapping、caster 签名与静态缓存；主聚光灯由第一方 `shadow-spot` 插件提供 1024² 透视阴影。Lambert / Phong / PBR 各自内联 3×3 PCF 采样。 |
| **Skybox 插件** (`src/plugins/skybox/`) | 支持 6 图加载与带多级 Mipmap 的程序化大气；无顶点缓冲的全屏大三角形渲染并输出深度 1.0；通过 `renderer.environment` 挂接，PBR 使用其立方体贴图做近似 IBL。 |
| **glTF 与资产合约** (`GLTFLoader.ts`, `AssetLoader.ts`, `MaterialFactory.ts`) | 零依赖解析 `.glb`：node.matrix → TRS、accessor（normalized / interleaved / sparse）、五类 PBR 贴图、sampler、alphaMode、`KHR_materials_emissive_strength`、skins / animations；失败时清理已创建资源。`AssetLoaderRegistry` + `GLTFAssetLoader` 支持 `.glb` URL / magic `ArrayBuffer` 并返回 `{ root, animations }`；`MaterialFactoryRegistry` 提供按名注册的材质工厂。暂不支持 Draco / Meshopt / KTX2 / KHR_texture_transform / CUBICSPLINE。 |

### 3. 第 3 层：渲染、插件与交互 (`src/renderer/`, `src/plugins/`, `src/app/`)

| 功能 | 描述 |
| :--- | :--- |
| **场景合批** (`SceneBatcher.ts`) | 视锥剔除、按 `(Material, Geometry)` 自动实例化合批、Arvo 18 次乘法 AABB 变换、法线逆转置缓存与透明物体深度排序；160B / 实例的模型数据（model / normalMatrix / instanceColor / skinParams）+ 64B / 骨骼的 `skinMatrixStorage`。 |
| **方向光阴影** (`ShadowMapManager.ts`) | 2048² `depth32float`、自动拟合与 texel snapping、手动 bounds、caster 签名静态缓存；阴影 Pass 只绑定 position 与 index（`cullMode: front`），并复用每 Pass 绑定缓存。 |
| **RenderPass / RenderPassGraph** | FrameGraph 式轻量调度：`after` / `before` 软依赖拓扑排序、`isActive` 跳过、Pass 级 GPU timing（同名标签累加）、`dispose()`；核心内置 `shadow.directional → main → tonemap`，参考 App 的插件再注册 `shadow.spot` 与 `bloom`。公开 `registerRenderPass / unregisterRenderPass / passGraph`。尚未实现 transient RenderTarget 自动分配 / 别名与跨 Pass 自动颜色路由。 |
| **ForwardRenderer 与插件宿主** | 负责帧准备、Frame UBO、方向光缓存、管线缓存、合批绘制与统计；`installPlugin / uninstallPlugin / getPlugin / installedPluginIds` 与 `onResize / requiresShadowCasters / prepareFrame` 钩子。`destroy()` 幂等并按逆序卸载插件，销毁后拒绝 render / 安装插件 / 注册 Pass。 |
| **第一方插件** (`src/plugins/`) | `bloom`：半分辨率提取 + 双向 Gaussian 模糊 + `preTonemapAdditive` 输入；`shadow-spot`：主聚光灯阴影管理、缓存与 Pass；`skybox`：程序化 / 6 图环境；`devtools`：按需 GPU timestamp profiler。`installDefaultPlugins(renderer, { skyboxSize })` 默认安装（`skyboxSize: null` 可关闭 Skybox），插件 `apiVersion = 1`。 |
| **轨道控制与输入** (`OrbitControls.ts`, `app/main.ts`) | 零 DOM 球坐标控制器（旋转 / 平移 / 缩放），用 `1 - exp(-lambda * dt)` 做帧率无关阻尼，收敛后不再写相机；浏览器支持文件选择 / 拖拽 `.glb`、Transferable 零拷贝热替换、指针事件统一复位；worker 错误 / 模型加载失败通过 toast 提示。 |
| **渲染参数面板** (`app/ui/RenderSettingsPanel.ts`, `app/renderSettings.ts`) | 右侧可折叠面板，按 Bloom / 色调映射 / 光照 / 阴影 / 渲染选项分类；通过 `render-settings` 消息与 Worker 双向同步快照，经 `getPlugin("bloom")` / `getPlugin("shadow-spot")` 读写插件 API，支持恢复默认。 |
| **公共 API 与生命周期** (`src/index.ts`, `ExtensionPoints.ts`) | 公共入口导出引擎、资产 / 材质合约与第一方插件 API；`RendererPlugin.apiVersion` 校验；`ForwardRenderer.destroy()` / `GPUContext.destroy()` 幂等；`AssetLoaderRegistry` 与 `MaterialFactoryRegistry` 可替换格式 / 材质策略。 |

### 4. 示例 Demo

| 功能 | 描述 |
| :--- | :--- |
| **SkinsAnimalTest（默认）** (`?demo=skins-animal`) | Fox（24 关节，Survey / Walk / Run）与 CesiumMan（19 关节）4 权重蒙皮 + 方向光 / 主聚光灯蒙皮阴影，动画循环；支持 OrbitControls、resize、错误上报与渲染参数面板。模型来自 Khronos glTF-Sample-Assets，位于 `public/models/`（Fox CC0 / CC-BY 4.0；CesiumMan CC-BY 4.0）。 |
| **PBR 材质** (`?demo=pbr`) | 加载 `DamagedHelmet.glb`（五类 PBR 贴图全部生效），并展示不同金属度 / 粗糙度的对照球。 |
| **GLTF 舞台聚光灯阴影** (`?demo=gltf`) | 5 个旋转头盔沿 X 轴排列，暖白主聚光灯投射实时透视阴影；可用面板切换阴影并调整 Bias。 |
| **独立 SpotLight 阴影** (`?demo=shadow`) | Lambert 地板 + PBR / Phong / Lambert 物体，主聚光灯缓慢扫动并实时投射 3×3 PCF 透视阴影；支持 OrbitControls、resize、错误上报与参数面板。 |

---

## 🚀 下阶段开发计划 (Roadmap)

### 阶段1：GPU 通用计算与特效
- [ ] **GPU 计算着色器 (`Compute Shader`) 粒子系统**：利用可读写 `DynamicStorageBuffer` 编写 `@compute` 计算管线，实现零 CPU 干预的万级物理粒子特效。
