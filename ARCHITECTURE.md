# virsts 架构边界与扩展约定（ARCHITECTURE）

> 本文档补充 [readme.md](./readme.md) 的「整体架构概览」，是修改、审查代码时的规范性约定。
> 关键词：**必须** = 合并前必须满足；**禁止** = 不得新增；**建议** = 推荐做法，可按实际情况说明偏离原因。
> 目标：保持三层职责独立、依赖单向、低耦合，让材质、资产格式、渲染特性等后续可以按插件方式扩展，而不是不断改动核心。

> GPU 资源分类、绑定组布局、Pass 资源映射与显存生命周期见第 8 节「GPU 资源分配与显存架构」。

---

## 1. 分层与目录

```text
┌────────────────────────────────────────────────────────────────────┐
│ 接入层 / 示例（不属于可复用引擎核心）                                  │
│   src/app/main.ts、src/app/controls/、src/app/ui/、src/demos/                      │
│   - 浏览器入口、输入交互、可运行 Demo；允许依赖下面的所有层              │
└────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌────────────────────────────────────────────────────────────────────┐
│ 第一方 / 可选插件（src/plugins/，依赖下面的引擎层）                     │
│   Bloom / SpotShadow / Skybox / Devtools；RendererPlugin 安装/卸载     │
│   - 仅核心公开钩子交互，不允许 core/renderer 反向 import 插件           │
└────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌────────────────────────────────────────────────────────────────────┐
│ 第 3 层：渲染调度层（src/renderer/）                                  │
│   ForwardRenderers.ts、RenderPassGraph.ts、SceneBatcher.ts、          │
│   ShadowMapManager.ts、passes/（DirectionalShadow / Main / Tonemap）   │
│   - 帧准备、插件宿主、视锥剔除、合批、方向光阴影与 Pass 图调度           │
└────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌────────────────────────────────────────────────────────────────────┐
│ 第 2 层：场景图、材质、资产（src/scene/、src/animation/、src/shaders/、src/loader/）│
│   Node3D / Mesh / Geometry / Material / Camera / Frustum / Light /   │
│   Skeleton、AnimationMixer、独立 WGSL 着色器、GLTFLoader             │
│   - 场景语义、变换继承、可见性、材质参数与绑定组、资产解析               │
└────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌────────────────────────────────────────────────────────────────────┐
│ 第 1 层：硬件抽象 RHI（src/core/）                                    │
│   GPUContext、buffer/、Texture、PipelineCache                        │
│   - GPUDevice / 缓冲 / 纹理 / Mipmap / 采样器 / 管线缓存               │
│   - 不认识场景、材质、相机、渲染调度                                    │
└────────────────────────────────────────────────────────────────────┘
```

`src/shaders/` 里的 `.wgsl` 是**共享着色器文本资源**，通过 Vite `?raw` 导入，不是 TS 模块；允许材质、renderer Pass 与插件读取，但不要在这些 WGSL 中依赖 JS 层类型。插件自有 shader 放在各自插件目录（例如 `src/plugins/bloom/shaders/`）。


> **WGSL 组织约定（用户要求）**：每种材质保持一个独立的 `.wgsl` 文件；即使变量、结构体或函数完全相同，也必须重复写入各自文件，不抽公共 WGSL chunk、不做 TS 字符串拼接（`ShaderPreprocessor` 仍不属于构建流程）。修改共享数学/结构时必须同步多个材质 shader。

---

## 2. 允许的依赖方向

| 来源层 \ 可依赖层 | `core` | `scene` | `shaders`（`?raw`） | `loader` | `renderer` | `plugins` | `app` / `demos` / `ui` / `controls` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `core` | — | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 |
| `scene` | ✅ 允许 | — | ✅ 允许 | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 |
| `loader` | ✅ 允许 | ✅ 允许 | ✅ 允许 | — | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 |
| `renderer` | ✅ 允许 | ✅ 允许 | ✅ 允许 | ❌ 禁止 | —（同层协作） | ❌ 禁止（核心不 import 插件） | ❌ 禁止 |
| `plugins` | ✅ 允许 | ✅ 允许 | ✅ 允许（含各自目录 shader） | ✅ 允许 | ✅ 允许 | —（同层协作） | ❌ 禁止 |
| `app` / `demos` / `ui` / `controls` | ✅ 允许 | ✅ 允许 | ✅ 允许 | ✅ 允许 | ✅ 允许 | ✅ 允许 | —（接入层内部） |

> 备注：`src/core/ShaderPreprocessor.ts` 是早期 WGSL 不支持 `#include` 时尝试的预处理器实验（后来改用 `?raw` 静态导入方案），实际从未使用、不参与构建；它不属于架构依赖规则的一部分，不在后续维护 / 重构范围内，依赖检查时忽略即可。

> 动画辅助模块：`src/animation/Animation.ts` 只依赖 `scene/Node3D` 类型（采样后调用公开 TRS setter），不依赖 core / renderer / loader；`GLTFLoader` 负责把 glTF animation 数据转换为 `AnimationClip`，Demo 创建 `AnimationMixer` 驱动 `Skeleton`。

补充规则：

- **禁止反向依赖**：`core` 不能 import `scene` / `renderer` / `loader` / `plugins`；`scene` / `loader` 不能 import `renderer` / `plugins`；`renderer` 不能 import `plugins`；任何引擎层不能 import `app`、`demos`、`ui`、`controls`、`main`。`plugins` 可以依赖引擎层，但不能 import `app` / `demos`。
- **插件与核心的边界**：可选能力（Bloom / SpotShadow / Skybox / Devtools）只存在于 `plugins/`；核心提供通用插件宿主与钩子（`RendererPlugin`、`RenderEnvironment`、`SecondaryShadowFrame`、`FrameTimingProfiler`、`preTonemapAdditive`），不得 import 任何插件实现。
- **禁止跨层捷径**：`renderer` 不直接读 loader 或具体文件格式；资产应先在场景层变成 `Node3D` / `Geometry` / `Material`，再由渲染器消费。
- `renderer` 需要知道场景语义（相机、灯光、`Mesh`、`Material` 的抽象方法）属于正常的向下依赖；但不能反过来让场景节点承担合批 / Pass 录制职责。
- 需要跨层传递数据时，优先使用**参数对象、描述符、回调、工厂或接口**，不要为了省事去 import 对方的具体类实现。
- 同层内部（如 `renderer` 的 `ForwardRenderer` 与 `SceneBatcher`）可以协作，但公共类型应定义在双方共同依赖的位置，避免让 `core` 持有 renderer 类型。

---

## 3. 各层职责与边界

### 3.1 第 1 层：`src/core/`（RHI）

**负责**

- `GPUContext`：设备 / Canvas 上下文 / 主深度纹理。
- `buffer/`：`GPUBufferWrapper`、静态 / 动态顶点、索引、Uniform、Storage 缓冲及扩容回收。
- `Texture.ts`：`Texture2D`、GPU Mipmap、采样器缓存、1×1 兜底纹理。
- `PipelineCache.ts`：按配置缓存 `GPUShaderModule` / `GPURenderPipeline`；纯深度管线也走通用配置。
- 纯通用的数学 / 类型辅助（如有）。

**禁止**

- 不 import `scene` / `loader` / `renderer` / `controls` / `demo`。
- 不出现 `Node3D`、`Mesh`、`Material`、`Camera`、`Light` 等场景类型。
- 不编排 Pass 顺序（`ShadowPass -> MainPass` 属于第 3 层）。
- 不为某个具体材质或某个 Demo 增加特例分支；需要差异化时用通用配置 / 描述符扩展。

**允许的输入形式**：原始 `Float32Array`、`GPUBufferUsage`、`GPUBindGroupLayout`、`GPUPipelineLayout`、`GPUTextureFormat`、`PipelineConfig` 等由上层组装好的描述。

### 3.2 第 2 层：`src/scene/`、`src/animation/`、`src/shaders/`、`src/loader/`

**负责**

- `Node3D` / `Mesh`：场景图、父子层级、局部 / 世界矩阵脏标记、可见性语义（`visible` + `traverseVisible`）、clone / dispose。
- `Skeleton` / `animation/Animation.ts`：joints + inverseBindMatrices → `jointMatrices = jointWorld × inverseBind`；`AnimationClip` + `AnimationMixer` 对 translation / rotation / scale 做 LINEAR / STEP 采样并回写 Node3D TRS；`Mesh.skin` 只持有场景层 Skeleton 引用。
- `Geometry` / `BoundingBox` / `Frustum`：SoA 顶点、局部 AABB 缓存、视锥数学。
- `Camera` / `Light`：透视 / 正交相机、平行光 / 点光 / 聚光灯数据。
- `Material` 及子类：参数、贴图、UBO 脏标记、BindGroup、资源销毁；通过抽象方法暴露着色器与绑定信息。
- `loader/GLTFLoader.ts`：`.glb` 二进制解析、贴图按需加载、还原 `Node3D` / `Geometry` / `Material` / `Skeleton` 层级与 `AnimationClip[]`（`getAnimations(root)`）；支持外部注入 `GLTFMaterialFactory`。
- `loader/AssetLoader.ts`：格式无关的 `AssetLoader<TAsset, TOptions>` 合约（`id / canLoad / load`）与 `AssetLoaderRegistry`（重复 id 拒绝、显式 `loaderId` 优先、否则按注册顺序选第一个 `canLoad` 命中的 loader）；`GLTFAssetLoader` 是 GLTFLoader 的适配器，支持 `.glb` URL 与 GLB magic `ArrayBuffer`，返回 `{ root, animations }`，材质工厂通过 options 传入。
- `scene/MaterialFactory.ts`：通用 `MaterialFactory<TContext>` 与 `MaterialFactoryRegistry<TContext>`；`GLTFMaterialFactory` 是 `MaterialFactory<GLTFMaterialContext>` 的类型别名，材质扩展仍由 loader 的工厂注入 / 场景装配完成。
- `shaders/*.wgsl`：与材质 / 效果对应的着色器文本。

**禁止**

- 不 import `renderer` / `controls` / `main` / `demo`。
- 不在场景节点（如 `Node3D`、`Mesh`）里写 Pass 录制、合批、阴影贴图尺寸等渲染调度逻辑。
- 不在 `Geometry` / `Camera` 中引用具体渲染器（`ForwardRenderer`）。
- 不把 `GLTFLoader` 变成渲染器的一部分：加载产物只是场景对象，由上层决定怎么渲染。

**边界例子**

- 材质的 `uniformDirty` / `bindGroupDirty`、setter、`getBindGroup()` 留在场景层（`Material`），因为材质拥有自己的 GPU 资源状态；renderer 只调用抽象方法，不关心 `PBRMaterial.roughness` 具体是什么。
- `traverseVisible()` 属于场景层的可见性语义；`SceneBatcher` 只是调用它，不能把“这个节点是否需要渲染”写回 `Node3D` 内部去依赖渲染器。

### 3.3 第 3 层：`src/renderer/`

**负责**

- `ForwardRenderer`：每帧渲染入口与插件宿主；同步相机 / 光源 / 通用 secondary shadow 到 Frame UBO，准备批次与方向光阴影缓存，再通过 `RenderPassGraph` 执行。提供 `installPlugin` / `uninstallPlugin` / `getPlugin` / `installedPluginIds`，以及 `registerRenderPass` / `unregisterRenderPass` / `passGraph`。`destroy()` 先卸载插件再释放核心资源。
- 通用扩展接口（`RendererPlugin.ts`、`ForwardPassContext.ts`）：`RendererPlugin`（install/uninstall、onResize、requiresShadowCasters、prepareFrame）；`ForwardPassContext`（encoder/HDR/depth/output、scene/camera/stats、batches、`environment`、`preTonemapAdditive`、`drawBatchList`、exposure）；`RenderEnvironment`、`SecondaryShadowFrame`、`FrameTimingProfiler`。核心不 import `plugins/` 的具体类。
- `RenderPass` / `RenderPassGraph` / `passes/`：轻量 FrameGraph 合约（after / before 软依赖、isActive、gpuTimingLabel、dispose、同名 timing 累加）。核心内置 `DirectionalShadowPass`、`MainPass`、`TonemapRenderPass` 三个 Pass；主通道使用 `environment.renderSkybox` 与 `drawBatchList`，Tonemap 读取通用 `preTonemapAdditive`。
- `SceneBatcher`、`ShadowMapManager`：视锥剔除 / 合批、方向光自动拟合阴影、缓存签名与 Shadow Pass 录制。
- 公开只读资源：`hdrColorView / hdrColorTexture / hdrColorFormat / hdrColorWidth / hdrColorHeight`；`pipelineCache / gpuDevice / gpuContext` 供插件使用；`renderer.stats`。
- 限制：尚无 transient RenderTarget 自动分配 / 别名、资源读写自动推导、跨 Pass 自动颜色路由；`ForwardRenderer` 仍保留帧准备、UBO、方向光缓存、管线缓存、合批绘制与统计等职责。
- 生命周期：`destroy()` 幂等；销毁后 `render` / `installPlugin` / `registerRenderPass` 抛错；`installPlugin` 校验 `RendererPlugin.apiVersion`（当前 `RENDERER_PLUGIN_API_VERSION = 1`）并拒绝不兼容插件；插件按安装逆序卸载，核心资源在插件卸载异常后仍继续释放再抛出首个异常。

**禁止**

- 不 import `loader` / `app` / `demos` / `plugins` / `controls` / `main`；核心不得依赖任何插件实现。
- 不在 renderer 中 `instanceof PBRMaterial` / 硬编码具体材质字段；应通过 `Material` 抽象接口（`getShaderCode` / `getBindGroupLayout` / `getBindGroup` 等）与通用参数工作。
- 不把新的 UI / 输入 / Demo 逻辑塞进 renderer；不把某个 Pass 的私有状态塞进 `core` 的通用缓冲类。
- 不要因为新增效果而在 `ForwardRenderer` 中重建具体 Bloom / SpotShadow / Skybox / Profiler 字段；应使用通用钩子或插件。

### 3.4 插件层：`src/plugins/`

- 第一方可选能力：`bloom/`、`shadow-spot/`、`skybox/`、`devtools/`；入口 `src/plugins/index.ts`，默认组合 `installDefaultPlugins(renderer, { skyboxSize })`。参考 App 的 Worker 默认安装它们；`skyboxSize: null` 可省略 Skybox。
- 每个插件通过 `RendererPlugin` 的 install/uninstall 生命周期拥有自己的资源、Pass 与 API：Bloom（`enabled / threshold / strength / radius / view` + onResize）、SpotShadow（`enabled / near / far / shadowBias / manager` + requiresShadowCasters / prepareFrame）、Skybox（`skybox / setProceduralSky / setSkybox` + `renderer.environment`）、Devtools（`supported / enableGpuTiming / readGpuTiming`）。四个插件都声明 `apiVersion: RENDERER_PLUGIN_API_VERSION`。
- `app/renderSettings.ts` 通过 `renderer.getPlugin("bloom")` / `getPlugin("shadow-spot")` 读写参数；不再直接访问已移除的 `ForwardRenderer` 旧字段。
- 插件可以依赖 `core` / `scene` / `shaders` / `loader` / `renderer`；**不能 import `app` / `demos`**，engine 也不能 import 插件。插件自有 shader 放各自目录（`bloom/shaders/`、`skybox/skybox.wgsl`、`shadow-spot/shadowDepth.wgsl` 等）。
- 当前第一方插件仍与核心有少量显式契约：SpotShadow 使用核心 Frame UBO 的 secondary-shadow 槽与材质 binding 7/8；Bloom 使用 Tonemap 的 `preTonemapAdditive` 槽；Skybox 使用 MainPass 的 `environment.renderSkybox`。这些是通用 hook，不是核心对具体插件类的 import。
- 公共扩展合约出口：`src/renderer/ExtensionPoints.ts` 统一导出 `RendererPlugin` / `RenderEnvironment` / `SecondaryShadowFrame` / `FrameTimingProfiler` / `RenderPass` / `RenderPassGraph` / `ForwardPassContext`。

### 3.5 接入层：`src/app/main.ts`、`src/app/controls/`、`src/app/ui/`、`src/demos/`

- 负责浏览器入口、输入事件、Demo 装配；可以依赖引擎所有层与 plugins。
- 不能成为 engine / plugins 反向 import 的对象。
- `src/app/ui/RenderSettingsPanel.ts` 只负责画布右侧可折叠参数面板的 DOM / 交互 / 展示；共享设置模型（默认值、归一化、`applyRenderSettings` / `captureRenderSettings`）在 `src/app/renderSettings.ts`，主线程与 PBR / GLTF Worker 通过 `render-settings` / `render-settings-snapshot` 消息同步，不把 DOM 带入 renderer。
- `src/app/demoRegistry.ts` 集中登记可用 Demo（`skins-animal` / `pbr` / `gltf` / `shadow`）；`src/app/main.ts` 只按 `?demo=` 选择 worker，默认 `skins-animal`，新增 Demo 不再修改注释列表。所有 Worker 演示入口独立放在 `src/demos/<DemoName>/`。
- `tests/architecture.test.ts` 自动扫描引擎目录（core / scene / renderer / loader / animation / shaders / math）的 import，禁止引用 app / demos / plugins / ui / controls / main；确保应用层与插件拆分不会回流。
- Demo worker 里的演示 / 调试代码（如只读的控制台日志）不要把业务逻辑写进引擎模块；Worker 初始化统一调用 `installDefaultPlugins`，并通过返回的插件 API 调整 Bloom / SpotShadow。

---

### 3.6 公共入口与资源生命周期

- 公共 API：`src/index.ts` 汇总 core / scene / animation / loader / renderer 合约与第一方插件 API；`src/plugins/index.ts` 可独立作为 `./plugins` 入口；`package.json` 的 `exports` 指向这两个源文件（当前是 private 源码包，不对应已发布 npm 包）。根入口不导出 app / demos / 内部 Pass 实现。
- 资源生命周期：`ForwardRenderer.destroy()` 与 `GPUContext.destroy()` 幂等；`ForwardRenderer` 销毁后 `render` / `installPlugin` / `registerRenderPass` 抛错，`installedPluginIds` 清空；destroy 逆序卸载插件并在插件卸载异常时继续释放核心资源后重新抛出首个异常。
- 插件版本：`RENDERER_PLUGIN_API_VERSION = 1`；插件可声明 `apiVersion`，不兼容时 `installPlugin` 拒绝且不注册；省略时按当前版本处理（兼容测试用最小插件）。
- 资产合约：`AssetLoaderRegistry.load({ input, loaderId?, options? })` 是统一入口；`GLTFAssetLoader` 仅声明支持 `.glb` 与 GLB magic buffer，不伪装支持 `.gltf` JSON；asset root 的生命周期仍由调用方通过场景 / 材质 / 资源 dispose 管理。

---

## 4. 现有扩展点（插件化基础）

| 扩展点 | 所在层 | 现状 | 使用方式 |
| :--- | :--- | :--- | :--- |
| `GLTFMaterialFactory` = `MaterialFactory<GLTFMaterialContext>` | loader + scene（第 2 层） | ✅ 已有（Phase 4 合约化） | `load(url, factory)` / `parseGLB(buffer, factory)` 或 `GLTFAssetLoader` 的 options 传入工厂，按 `GLTFMaterialContext` 返回任意 `Material` 子类；通用 `MaterialFactoryRegistry` 提供按名注册 / 创建（重复 id 拒绝、未知 id 抛错），不改渲染器即可换材质策略 |
| `Material` 抽象基类 | scene（第 2 层） | ✅ 已有 | 新材质继承 `Material`：实现 `getShaderCode()`，按需重写 `getUniformFloatCount()` / `writeExtraUniforms()` / `getBindGroupLayout()` / `getBindGroup()`；`ForwardRenderer` 无需改动即可通过 `PipelineCache` 编译并绘制 |
| `Material` 的脏标记机制 | scene（第 2 层） | ✅ 已有 | 子类内用 `markUniformDirty()`（只重传 UBO）或 `markBindGroupDirty()`（重建绑定组）；不要把材质状态改成让 renderer 每帧轮询具体字段 |
| `PipelineCache` / `PipelineConfig` | core（第 1 层） | ✅ 已有 | 通用 shader、顶点缓冲布局、颜色 / 深度格式、混合、深度状态等配置；新增管线类型优先扩展通用配置字段，不要加“只给某个材质用”的分支 |
| `IGPUBuffer` / `IVertexBuffer` / `IIndexBuffer` | core（第 1 层） | ✅ 已有 | 新缓冲 / 顶点来源实现接口即可被 `Geometry` 或 renderer 消费，具体实现可替换 |
| `Geometry` 工厂 / 属性接口 | scene（第 2 层） | ✅ 已有 | `setAttribute` / `setIndex` / 内置 `createBox` / `createPlane` / `createSphere`；外部可生成自定义几何体再包成 `Mesh`；新增几何类型不必修改 renderer |
| `Node3D` 子类 / 组合 | scene（第 2 层） | ✅ 已有 | `Mesh`、`Camera`、`Light`（Light 目前是数据对象）等；自定义场景节点可继承 / 组合 |
| `RenderPass` / `RenderPassGraph`（轻量 FrameGraph） | renderer（第 3 层） | ✅ 已有（Phase 2/3） | `renderer.registerRenderPass(pass)` 注册；`after` / `before` 软依赖稳定拓扑排序、`isActive` 跳过、`gpuTimingLabel` 计时（同名累加）、`dispose()` 回收；核心内置方向光阴影、Main、Tonemap，Bloom / SpotShadow 由插件注册。 |
| `RendererPlugin`（第一方插件宿主） | renderer（第 3 层） | ✅ 已有（Phase 3/4） | `renderer.installPlugin(plugin)` 返回 API；`uninstallPlugin(id)`、`getPlugin<TApi>(id)`、`installedPluginIds`；钩子 `install/uninstall/onResize/requiresShadowCasters/prepareFrame`；`apiVersion` 与 `RENDERER_PLUGIN_API_VERSION=1` 校验。公共合约由 `src/index.ts` / `src/renderer/ExtensionPoints.ts` 导出；第一方插件位于 `src/plugins/`，参考 App 通过 `installDefaultPlugins` 默认安装 Bloom / SpotShadow / Devtools / Skybox。 |
| `AssetLoader` / `AssetLoaderRegistry` | loader（第 2 层） | ✅ 已有（Phase 4） | `registry.register(loader)`（重复 id 拒绝）/ `unregister` / `load({ input, loaderId?, options? })`：显式 `loaderId` 优先，否则按注册顺序选择首个 `canLoad` 命中的 loader；无 loader / 未注册显式 id 抛错。`GLTFAssetLoader` 适配 `.glb` URL 与 GLB `ArrayBuffer`，输出 `{ root, animations }` |
| `MaterialFactoryRegistry` | scene（第 2 层） | ✅ 已有（Phase 4） | `register(id, factory)` / `unregister(id)` / `has/get/ids` / `create(id, context)`；与 `MaterialFactory<TContext>`、`GLTFMaterialFactory` 配套，保持 renderer 对具体材质无感知 |

**新功能落点示例**

- 新材质（如 Toon、ClearCoat）：第 2 层 `Material` 子类 + WGSL → 通过 `GLTFMaterialFactory` 或正常场景装配使用；不需要改 renderer / core。
- 新后处理（Bloom、SSAO）：放到 `src/plugins/<feature>/` 作为第一方插件，通过 `RendererPlugin`、`RenderPassGraph` 与通用上下文钩子接入；需要新的缓冲区 / 纹理时复用 core 的通用 `Texture2D` / `DynamicStorageBuffer`，而不是在 core 里 import 具体后处理类。
- 新模型格式（如 OBJ）：第 2 层新增 loader，产出标准 `Node3D` / `Geometry` / `Material`；renderer 无感。
- 新平台入口（浏览器 Worker / 未来其他运行时）：适配 `RenderCanvas` / `GPUContext` 或接入层，不反向依赖入口代码。

---

## 5. 修改代码时的检查清单

每次改 bug 或加功能，按以下顺序确认：

1. **归属哪一层？** 逻辑放在拥有该职责的层，不在调用方“顺手补一下”。
   - 例：矩阵 / 包围盒 / 可见性语义 → `scene`；缓冲区对齐、Mipmap、管线缓存 → `core`；剔除 / 合批 / Pass 顺序 → `renderer`；glTF 字段解析 → `loader`。
2. **import 方向是否符合第 2 节矩阵？** 是否新增了反向依赖、跨层直接 import 具体实现？
3. **renderer 是否新增了具体材质 / 具体资产格式判断？** 如果有，考虑用接口 / 工厂 / 注册表。
4. **是否把 Pass 逻辑 / GPU 调度写进 scene 节点？** 如果有，应该挪回 renderer。
5. **是否让 core 知道了场景概念？** 如果有，应改为通用描述符 / 参数。
6. **扩展点是否可被外部注入？** 新材质 / 新资产格式 / 新 Pass 尽量通过构造函数参数、工厂、接口或注册表扩展，避免直接改主流程。
7. **临时跨层方案是否有注释 / 文档记录？** 没有记录的跨层依赖视为 bug；不要把“临时例外”变成习惯。
8. **更新文档与审查**：新增边界或改变职责时同步更新本文档；完成改动后运行 `tsc --noEmit` 与相关验证。

**建议的自动检查（后续可加到脚本 / CI）**

```bash
# core 禁止依赖上层（输出应为空；ShaderPreprocessor.ts 是未使用历史实验，不在检查范围）
rg 'from "\.\./(scene|renderer|loader|controls|demo|shaders)' src/core -g '!ShaderPreprocessor.ts'

# scene / loader 禁止依赖 renderer / controls / demo
rg 'from "\.\./(renderer|controls|demo)|from "\.\./\.\./(renderer|controls|demo)' src/scene src/loader
```

在 CI 尚未接入前，改动包含 import 时请在代码审查里人工确认以上方向。

---

## 6. 已知历史债务（不要扩大）

以下是当前代码中已存在、与理想分层有偏差的点；**本文档不要求一次重构完，但禁止继续在它们上面增加耦合**，涉及时应优先安排在独立重构批次中收敛：

| 位置 | 问题 | 处理原则 |
| :--- | :--- | :--- |
| `src/loader/GLTFLoader.ts` 默认材质工厂 | 直接 import 并实例化 `BasicMaterial` / `PBRMaterial`，默认分支是硬编码的 | 同层直接依赖可接受；扩展材质请走 `GLTFMaterialFactory` 注入。若要做材质注册表，放在 loader / 场景层内，不要让 renderer 或 core 知道具体材质 |
| `Material` 子类持有 UBO / BindGroup | 这是第 2 层内部设计（材质拥有自身 GPU 资源状态，renderer 调用抽象 `getBindGroup()`） | 保留；但新增具体材质时请复用 `Material` 的脏标记 / 绑定组契约，不要要求 renderer 为它加特例 |

> 注：`src/core/ShaderPreprocessor.ts` 是当时的 `#include` 实验遗留，未参与构建，不属于历史债务，不在后续处理范围内。

---

## 7. 近期修复与边界核对（记录）

| 修复 | 所在层 | 边界核对 |
| :--- | :--- | :--- |
| H1 阴影开关 UBO 标志 | renderer + WGSL | 开关数据由 renderer 写入 Frame UBO；着色器只消费数据，core 无感知 |
| H2 主相机外投影者进入阴影批次 | renderer（`SceneBatcher` → `ForwardRenderer` → `ShadowMapManager`） | 三层内同层协作，无跨层 import |
| H3 GLTF PBR 贴图接入 + occlusion | loader / scene / WGSL（+ core 现有接口） | 加载器只产出场景对象；未修改 core 的通用缓冲 / 纹理抽象 |
| H4 `writeBuffer` 4 字节对齐 | core | 仅 `GPUBufferWrapper.write`，上层无感 |
| H5 PBR 参数运行期修改 | scene（`Material`） | 脏标记 / setter / 绑定组归材质所有；renderer 只调抽象方法 |
| H6 `updateAttribute` 同步 positionData / AABB | scene（`Geometry`） | 场景层内部数据一致性，不依赖 renderer |
| H7 `visible` 层级继承 | scene（`Node3D.traverseVisible`）+ renderer 消费 | 可见性语义在场景层；`SceneBatcher` 只决定如何收集批次，不向节点写入渲染状态 |
| M1 glTF `node.matrix` 旋转分解 | loader（`GLTFLoader.applyNodeMatrix`） | 仅资产解析层内部把矩阵转成 `Node3D` 的 TRS；未引入对 renderer / core 的反向依赖，未改变节点 / 材质抽象契约 |
| M2 glTF accessor `componentType` / `normalized` / `sparse` 读取 | loader（`GLTFLoader` 内部读取函数） | 资产解析层内部的数据解码；输出标准 `Float32Array` 给 `Geometry`，renderer / core 无感 |
| M3 管线缓存键轻量化 + 材质 × 几何体 / 阴影 / 天空盒管线变体缓存 | core（`PipelineCache`）+ renderer（`ForwardRenderers`、`ShadowMapManager`）+ scene（`Skybox` 自身缓存） | core 只接收通用 shader/layout 对象并分配数值 ID，不依赖场景类型；renderer 只通过 `import type` 引用 `Material` / `Geometry` 并调抽象接口；`Skybox` 缓存只是既有 `render()` 内部的重复查找消除，未新增跨层依赖 |
| M9 `layout` 纳入 PipelineCache key（随 M3） | core（`PipelineCache`） | 层内修复通用缓存正确性，无上层 API 改动 |
| M4 动态缓冲差异脏区间上传 | core（`DynamicBuffers` 基类与子类） | 纯 core 层内优化；接口（`resetFrame` / `push` / `allocateAndWrite` / `pushVertices` / `upload`）不变，上层 `SceneBatcher` / `ForwardRenderer` 无感，自动获得静态帧 0 上传 / 局部上传收益 |
| M5 透明实例按相机视空间深度排序 | renderer（`SceneBatcher` 排序与分组、`ForwardRenderer` 传入 `camera.viewMatrix`） | `SceneBatcher` 消费场景层 `Mesh` / `Geometry.boundingBox` 只读数据；新增的 `viewMatrix` 是上层渲染器传入的 `Mat4` 数据参数，未新增跨层 import 或让场景层感知渲染调度 |
| M6 PBR 每张贴图绑定自身 sampler | scene（`Material.ts`）+ WGSL（`pbr.wgsl`） | 纯第 2 层内部实现：材质从 `Texture2D.sampler` 取各自 sampler，WGSL 仅更新自身 binding；renderer / core 无改动、无跨层依赖 |
| M7 线性颜色管线（sRGB 输入解码 + tone mapping / sRGB 输出编码） | loader（贴图格式）+ scene（`Material.ts` / `Skybox.ts`）+ `src/shaders/`（各独立着色器，不抽共享 chunk） | 层内数据与着色器改动；`GLTFLoader` 只传给 `Texture2D` 的 `format` 选项，无新增跨层 import；core 的 `Texture.ts` 行为/API 未变（仅补注释） |
| M8 Node3D 层级不变量（防成环 / 脏父链结算 / dispose 清理） | scene（`Node3D.ts`） | 纯场景图层内部修复，无新 import；所有上层（loader 构建树、renderer `updateWorldMatrix` / `traverseVisible`、demo）自动满足同一图不变量 |
| M10 阴影自动拟合 / texel、bias 入 Frame UBO / `ndc.z<0` | scene（`Geometry.version`）+ renderer（`SceneBatcher` 统计 caster AABB、`ShadowMapManager` 拟合）+ 三份独立 WGSL | 场景提供 AABB 与版本数据，renderer 负责拟合/UBO；不新增跨层 import；`lamber.wgsl` / `phong.wgsl` / `pbr.wgsl` 各自内联同类修改，不抽公共 chunk |
| M11 静态阴影缓存 | renderer（`SceneBatcher` caster 签名、`ForwardRenderer` 缓存判定与 Pass 调度）+ scene（`Geometry.version`） | 缓存状态留在 renderer 调度层；ShadowMapManager 只负责给定光源/bounds 生成相机与 Pass；无跨层反向依赖 |
| M12 资源生命周期 | renderer（`ForwardRenderer.destroy`）+ scene（共享材质 fallback 引用计数、`Skybox.fromUrls` 失败清理）+ loader（按当前 scene 可达集合过滤） | 各层只释放自己创建/持有的资源：材质共享 fallback 用 scene 层 device WeakMap+refcount，loader 通过 glTF 图过滤避免创建不可达资源，renderer 只销毁自有纹理；无新增跨层 import |
| M13 GLTFLoader 健壮性与能力 | loader（并发解码、image.uri、sampler、alphaCutoff 传递、失败清理、GLB 边界、emissive strength）+ scene（`Material.alphaCutoff`）+ 四份独立 WGSL（各自 `alphaParams` / `discard`） | loader 只产出场景对象与贴图格式/sampler 描述；材质 UBO / shader 各自独立修改（不抽公共 chunk）；`Geometry.version` 等未引入新跨层 import |
| M14 OrbitControls 帧率无关阻尼 / Camera 缓存 / 初始目标 | controls（`OrbitControls.ts`）+ scene（`Camera.ts`）+ demo 接入层（rAF dt） | 控制器只调用相机公开 API（`isLookAtActive` / `getLookAtTarget`）；相机缓存属于 scene 层内部；renderer / loader / core 未变，无跨层反向依赖 |
| M15 Box3 / boundingBox 快速路径 | scene（`BoundingBox.ts` / `Geometry.ts`） | 纯 scene 层内部 CPU 优化；`setFromObject` 新增可选 precise 参数向后兼容，renderer 既有 AABB 调用无接口破坏 |
| M17 输入校验 / device.lost 处理 | core（`GPUContext.ts`、`StaticBuffers.ts`、`DynamicBuffers.ts`）+ scene（`Geometry.ts`）+ main 接入层（worker `gpu-error` 浮层） | core 只提供 `onError` / `deviceLost` / `GPUContextErrorInfo` 与 worker `postMessage` 通知，不依赖 UI / loader；main 只消费消息并显示浮层；无跨层反向依赖 |
| 后续 GLTF 贴图所有权 + 自动化测试（L7） | loader（`GLTFLoader` 调用 `Material.adoptTextures`）+ scene（`Material` 引用计数 / `Texture2D` 幂等 destroy）+ `tests/`（独立测试目录） | 所有权 API 留在 scene 层，loader 只交代其创建的资源；tests 不进入 `src` 构建，不引入运行时依赖或跨层 import |
| 渲染统计基线 + L2 排序 / 绑定缓存 / L3 阴影 position-only | renderer（`ForwardRenderers.ts`、`ShadowMapManager.ts`、`SceneBatcher.ts` 输出批数据）+ scene（`Geometry.ts` 的 `GeometryBindCache` / `bindPosition` / position-only layout）+ `tests/renderer-stats.test.ts` | 排序、管线切换缓存与每 Pass 绑定缓存由 renderer 调度层负责；Geometry 只暴露自身缓冲布局与可选缓存绑定，不依赖 renderer；`ForwardRenderer.stats` 为只读统计视图，透明批次仍按深度排序 |
| L5 主线程输入与错误提示 | main 接入层（`main.ts` 的 pointer 复位 / toast / worker error 监听）+ demo（`workerErrorReporting.ts` 与 12 个 worker 接入）+ tests | `workerErrorReporting` 只依赖 `globalThis.postMessage`，不依赖 DOM / renderer；main 只消费 `app-error` 消息并显示 toast，GPU device-lost 浮层仍由 main 消费 `gpu-error`；无 core 层改动 |
| L4 材质贴图特性管线特化 | core（`PipelineCache.fragmentConstants`）+ scene（`Material.getPipelineFeatureKey/getPipelineConstants` + 四个独立材质 WGSL 的 `override`）+ renderer（`ForwardRenderer` 每 Geometry 的 featureKey→variant Map） | 特化信息由 scene 材质提供，renderer 只消费并缓存；PipelineCache 保持通用配置字段；WGSL 仍每材质独立文件、override 在文件内声明，无公共 chunk / 无 TS 拼接 |
| HDR 线性渲染目标 + Tonemap 输出 Pass | core（`RenderTarget.ts`：rgba16float / resize / destroy）+ renderer（`ForwardRenderer` 主 Pass 颜色附件与颜色格式、`TonemapPass.ts`）+ shaders（材质 / Skybox 输出线性 HDR，独立 `tonemap.wgsl` 做 ACES+sRGB）+ tests/gpu（hdr 像素回读、renderer resize） | HDR 颜色资源只由 core 封装，场景材质不依赖 renderer；Tonemap 是 renderer 最后一道全屏 Pass，读取 HDR view、写 canvas；各材质 WGSL 独立，无公共 chunk / 无 TS 拼接；透明混合进入线性 HDR 空间 |
| Bloom 第一方插件（Phase 3） | `src/plugins/bloom/`（`BloomPass.ts`、`BloomRenderPass.ts`、`BloomPlugin.ts`、`shaders/bloomExtract.wgsl` / `bloomBlur.wgsl`）+ `tests/gpu/scenarios/bloom.ts` / `renderer-stats` / `renderer-plugin` | Bloom 资源、Pass、resize、开关与 API 归插件所有；Tonemap 只保留通用 `preTonemapAdditive` 槽；核心不 import Bloom 插件具体类。shader 仍独立，无公共 WGSL chunk。 |
| 视觉 / 像素级回归（L7 延伸） | `tests/gpu/scenarios/visual.ts` + `tests/gpu/half.ts`；仅消费生产 renderer 公开/运行时可见资源，不进入 `src` | 测试读取真实 HDR 目标与 Tonemap 输出做像素断言；不侵入运行时 API，不改变渲染逻辑 |
| Devtools GPU timestamp 插件（Phase 3） | `src/plugins/devtools/`（`GpuTimestampProfiler.ts`、`DevtoolsPlugin.ts`）+ `tests/gpu/scenarios/gpu-timing.ts` / `renderer-plugin` | 核心只定义 `FrameTimingProfiler` 接口与 per-pass timing 回调；插件按需创建/拥有 query set、read buffer 并暴露 `supported/enableGpuTiming/readGpuTiming`；仍在 device 不支持时安全返回 false。 |
| Golden PNG 截图回归 | `tests/gpu/screenshotScene.ts` + `tests/gpu/scenarios/screenshots.ts` + `tests/gpu/golden/hdr-bloom.png` + runner 的 `/golden/` 与 `--update-golden` 支持 | 测试独立目录，不进入 src 构建；场景消费生产模块 + 真实 HDR/Bloom 目标，仅做容差比较；golden 需显式重建，不影响运行时 |
| 实时渲染参数面板 | `src/app/ui/RenderSettingsPanel.ts` + `src/app/renderSettings.ts` + `main.ts` / PBR & GLTF Worker | UI 面板归类 Bloom / 色调映射 exposure / 光照 / 阴影 / 渲染选项；通过 `renderer.getPlugin("bloom")` / `getPlugin("shadow-spot")` 读写插件 API，再经 `render-settings` 消息同步 Worker 快照；不增加引擎层 DOM 依赖。 |
| 主聚光灯实时透视阴影 → 第一方插件（Phase 3） | `src/plugins/shadow-spot/`（`SpotShadowMapManager.ts`、`SpotShadowPlugin.ts`、`SpotShadowPass.ts`、`shadowDepth.wgsl`）；核心保留 Frame UBO secondary-shadow 槽、binding 7/8 与三份材质内联 PCF 着色契约；`renderSettings` / panel 经插件 API 配置 | 插件拥有 manager、缓存状态、Pass 与 enabled/near/far/bias API；核心只读写通用 `SecondaryShadowFrame`，不 import manager；方向光 + 主聚光灯阴影仍可并行、统计合计。 |
| 骨骼蒙皮与关键帧动画（Skeletal Skinning） | scene（新增 `Skeleton.ts`、`Mesh.skin`、`Geometry.hasSkinAttributes` 与 joints/weights 属性）+ animation（`AnimationClip`/`AnimationMixer`/四元数→YXZ）+ loader（skins/animations/JOINTS_0/WEIGHTS_0 解析与权重归一化）+ renderer（`SceneBatcher.skinMatrixStorage` 64B/骨骼、ObjectMatrices 160B+skinParams、`ForwardRenderer` group(3)/vs_skinned pipeline 选择、方向光/聚光灯阴影也蒙皮）+ 四份独立材质与 shadowDepth WGSL 的 `vs_skinned` + `SkinsAnimalTest` Demo + Node/GPU 回归 | 骨骼矩阵由 SceneBatcher 按 Skeleton 去重上传，renderer 只消费 `Mesh.skin` / `Geometry.hasSkinAttributes`；蒙皮顶点直接输出 jointWorld×inverseBind 的世界坐标（不重复乘 Mesh model），direction/spot 阴影共用同一骨骼 storage；`src/animation` 只依赖 scene Node3D，不依赖 renderer/loader；每份 WGSL 独立包含 `vs_skinned`，无公共 chunk / TS 拼接 |
| Phase 1 应用层与 Demo 拆分 | `src/app/`（main / UI / controls / renderSettings / workerErrorReporting / demoRegistry）+ `src/demos/<DemoName>/` + `tests/architecture.test.ts`；引擎目录不移动 | 应用入口与引擎目录独立；`?demo=` 选择静态 Worker 工厂，默认 `skins-animal`；边界测试禁止 engine import app/demos/ui/controls/main；无渲染行为变化、无新增插件依赖 |
| Phase 2 RenderPass 合约与 Pass 拆分（后续由 Phase 3 迁移） | renderer（`RenderPass.ts`、`RenderPassGraph.ts`、`ForwardPassContext.ts`、`passes/` 与公开 HDR getters；Phase 2 当时内置 5 个 Pass） | Phase 3 已将 SpotShadow 与 Bloom 迁入 `src/plugins/`，核心保留方向光阴影 / Main / Tonemap 三个内置 Pass 与通用插件钩子；Phase 2 的拓扑排序、isActive、同名 timing 累加与自定义 Pass 注销行为继续由 GPU/Node 回归覆盖 |
| Phase 3 第一方插件迁移 | `src/plugins/{bloom,shadow-spot,skybox,devtools}` + `RendererPlugin.ts` + `defaultPlugins.ts`；`ForwardRenderer` 移除具体插件依赖，增加 installPlugin/uninstallPlugin/getPlugin、onResize/prepareFrame/requiresShadowCasters 钩子与通用 `RenderEnvironment` / `SecondaryShadowFrame` / `FrameTimingProfiler` / `preTonemapAdditive`；参考 App 统一 `installDefaultPlugins(renderer,{skyboxSize:256})`；`renderSettings.ts` 经插件 API 读写 | 插件自有资源、Pass、API 与 resize/卸载生命周期；engine 不 import plugins，architecture test 新增 plugins 禁止项；核心只保留通用 hook 与方向光/Main/Tonemap 内置 Pass；默认 4 插件组合保持 golden、相同时序与 11 场景 / 79 checks 不变 |
| Phase 4 公共 API、资产 / Material 合约与生命周期加固 | 新增 `src/index.ts`、`src/renderer/ExtensionPoints.ts`、`AssetLoader.ts` / `AssetLoaderRegistry` + `GLTFAssetLoader`、`scene/MaterialFactory.ts` + registry；`RendererPlugin.apiVersion` / `RENDERER_PLUGIN_API_VERSION=1`；`ForwardRenderer` / `GPUContext` destroy 幂等与销毁后使用保护；`tests/asset-loader.test.ts` / `public-api.test.ts` / `renderer-plugin.test.ts` 覆盖 | 入口只导出引擎 / 合约 / 第一方插件，不导出 app / demos / 内部 Pass；`GLTFMaterialFactory` 类型化为 `MaterialFactory<GLTFMaterialContext>`；`GLTFAssetLoader` 仅声明 `.glb` / GLB magic 支持并返回 root + animations；不改变帧 / UBO / 材质 / shader 绑定与 golden；Node 63、GPU 11 场景 79 checks |
| L7 真实 GPU 回归 + benchmark（`npm run test:gpu`） | `tests/gpu/`（独立测试目录：runner / scenarios / harness）；场景 import 生产模块，不进入 `src` 构建 | 测试通过公开 API + DOM 驱动，不侵入 core/renderer/scene；headless 浏览器运行真实 GPU 校验，Node 单测仍由 `npm test` 保持快速离线 |

以后完成新的修复 / 重构，可继续在本表追加一行（修复项、所属层、边界影响）。


## 8. GPU 资源分配与显存架构

本节详细梳理引擎底层所使用的所有 **GPU 显存资源（Buffers、Textures、Samplers、Pipelines）** 的分配策略、数据结构对齐规范、双通道绑定组（`@group`）分布以及显存生命周期管理机制。

---

### 8.1 核心设计原则：三频资源隔离（Three-Frequency Binding）

为了最大化降低 CPU 录制渲染指令（Draw Call）与频繁切换 `GPUBindGroup` 的硬件开销，引擎严格按照**“数据更新频率”**将所有着色器资源划分为三个独立层级：

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ 顶点与索引输入槽 (Vertex / Index Slots — 按几何体 Geometry 切换，支持合批)     │
│  • Vertex Slot 0: position (Float32 × 3, 12B) ──► @location(0)               │
│  • Vertex Slot 1: normal   (Float32 × 3, 12B) ──► @location(1)               │
│  • Vertex Slot 2: uv       (Float32 × 2,  8B) ──► @location(2)               │
│  • Index Buffer : Uint16 (2B) / Uint32 (4B) 三角形绕序索引                    │
├──────────────────────────────────────────────────────────────────────────────┤
│ @group(0) ：【整帧全局共享频段】— 每帧仅上传 & 绑定 1 次（全场景通用）         │
│  • @binding(0) UniformBuffer (272 Bytes / 68 floats):                        │
│      - [0..15]  viewProj (mat4x4<f32>): 主相机视图投影矩阵                    │
│      - [16..31] lightViewProj (mat4x4<f32>): 平行光阴影相机视图投影矩阵        │
│      - [32..35] cameraPos (xyz) + pointLightCount (w)                        │
│      - [36..39] dirLightDirection (xyz) + dirLightIntensity (w)              │
│      - [40..43] dirLightColor (rgb) + ambientIntensity (w)                   │
│      - [44..47] spotLightCount (x) + dirShadowEnabled (y) + texelSize/bias(zw)│
│      - [48..63] secondaryShadowLightVP: SpotShadow 插件填充的阴影视图投影矩阵     │
│      - [64..67] secondaryShadowEnabled (x) + texelSize (y) + bias (z) + 保留  │
│  • @binding(1) DynamicStorageBuffer (32 Bytes / 盏): 动态多点光源数组         │
│      - [0..3]   pos (xyz) + intensity (w)                                    │
│      - [4..7]   color (rgb) + pad (w)                                        │
│  • @binding(2) GPUTextureView: 2048×2048 实时阴影深度贴图 (depth32float)      │
│  • @binding(3) GPUSampler: 硬件深度比较采样器 (sampler_comparison, "less")    │
│  • @binding(4) DynamicStorageBuffer (48 Bytes / 盏): 动态多聚光灯数组         │
│      - [0..3]   pos (xyz) + intensity (w)                                    │
│      - [4..7]   direction (xyz) + cos(innerAngle) (w)                        │
│      - [8..11]  color (rgb) + cos(outerAngle) (w)                            │
│  • @binding(5) GPUTextureView (cube): 天空盒环境反射立方体贴图 (带 Mipmap)     │
│  • @binding(6) GPUSampler: 环境贴图三线性过滤采样器 (mipmapFilter: "linear")   │
│  • @binding(7) GPUTextureView: 1024×1024 主聚光灯阴影深度贴图 (depth32float)   │
│  • @binding(8) GPUSampler: 聚光灯阴影硬件深度比较采样器 (sampler_comparison)   │
├──────────────────────────────────────────────────────────────────────────────┤
│ @group(1) ：【材质资源频段】— 仅在切换不同材质实例时重新绑定（支持状态去重）   │
│  ▶ 标准材质布局 (Basic / Lambert / Phong):                                   │
│    • @binding(0) UniformBuffer (32B 或 48B): baseColor + specularParams + alphaParams│
│    • @binding(1) GPUSampler: 双线性/Mipmap 纹理采样器 (全局缓存池复用)        │
│    • @binding(2) GPUTextureView: baseMap 基础色贴图 (无贴图时用 1×1 纯白兜底) │
│  ▶ 物理渲染材质布局 (PBRMaterial):                                           │
│    • @binding(0) UniformBuffer (64B): baseColor + pbrFactors + emissiveFactor + alphaParams│
│    • @binding(1) GPUSampler: baseMap 自身采样器                              │
│    • @binding(2) GPUTextureView: baseMap (基础反照率贴图)                     │
│    • @binding(3) GPUTextureView: metallicRoughnessMap (G:粗糙度, B:金属度)    │
│    • @binding(4) GPUTextureView: normalMap (默认 1×1 平坦法线 128,128,255)    │
│    • @binding(5) GPUTextureView: emissiveMap (自发光贴图)                     │
│    • @binding(6) GPUTextureView: occlusionMap (R: 环境遮蔽, 默认 1×1 白)      │
│    • @binding(7) GPUSampler: metallicRoughnessMap 自身采样器                 │
│    • @binding(8) GPUSampler: normalMap 自身采样器                             │
│    • @binding(9) GPUSampler: emissiveMap 自身采样器                           │
│    • @binding(10) GPUSampler: occlusionMap 自身采样器                         │
├──────────────────────────────────────────────────────────────────────────────┤
│ @group(2) ：【物体实例变换频段】— 每帧合批上传 1 次，按 instanceIdx 索引读取   │
│  • @binding(0) DynamicStorageBuffer (160 Bytes / 物体):                      │
│      - [0..15]  model (mat4x4<f32>, 64B): 物体世界变换矩阵                    │
│      - [16..31] normalMatrix (mat4x4<f32>, 64B): 模型矩阵逆转置矩阵           │
│      - [32..35] instanceColor (vec4<f32>, 16B): 实例颜色乘数                   │
│      - [36..39] skinParams (vec4<f32>, 16B): x=skinMatrix offset, y=jointCount│
├──────────────────────────────────────────────────────────────────────────────┤
│ @group(3) ：【蒙皮骨骼频段】— 当前帧所有 Skeleton 的蒙皮矩阵                   │
│  • @binding(0) DynamicStorageBuffer (64 Bytes / 骨骼):                       │
│      - jointMatrix = joint.worldMatrix × inverseBindMatrix (mat4x4<f32>)     │
└──────────────────────────────────────────────────────────────────────────────┘
```

> `@group(2)` 每个实例 **160 Bytes**：`model` 64B + `normalMatrix` 64B + `instanceColor` 16B + `skinParams` 16B；`@group(3)` 的 `skinMatrixStorage` 每骨骼 64B，由 `Skeleton.updateJointMatrices()` 按 `joint.worldMatrix × inverseBindMatrix` 计算，`SceneBatcher` 每帧按 Skeleton 去重上传（`scene.updateWorldMatrix` 之后）。

---

### 8.2 底层 GPU 资源分类明细

#### 8.2.1 缓冲区资源 (`src/core/buffer/`)

| 封装类 | WebGPU 标志 (`GPUBufferUsage`) | 容量与扩容策略 | 对齐要求 | 典型用途 |
| :--- | :--- | :--- | :--- | :--- |
| **`VertexBuffer`** | `VERTEX \| COPY_DST` | 静态固定大小 | 4 字节对齐 | SoA 独立存储顶点位置、法线、UV |
| **`IndexBuffer`** | `INDEX \| COPY_DST` | 静态固定大小 | 4 字节对齐 | 存储 `uint16` / `uint32` 三角形索引 |
| **`UniformBuffer`** | `UNIFORM \| COPY_DST` | 静态固定大小 | 16 字节对齐 | 相机/全局光照 UBO、单个材质参数 UBO |
| **`DynamicStorageBuffer`** | `STORAGE \| COPY_DST` | **2 倍自动扩容** + 差异比较的脏区间局部上传 | 紧致 4 字节 | 物体矩阵数组、动态点光源数组、动态聚光灯数组 |
| **`DynamicUniformBuffer`** | `UNIFORM \| COPY_DST` | **2 倍自动扩容** + 动态偏移 | 256 字节对齐 | 预留用于动态独立 UBO 块切片 |
| **`DynamicVertexBuffer`** | `VERTEX \| COPY_DST` | **2 倍自动扩容** + 差异比较的脏区间局部上传 | 4 字节对齐 | 预留用于动态粒子或实时变形网格 |

---

#### 8.2.2 纹理与深度缓冲资源 (`src/core/GPUContext.ts` & `Texture.ts`)

| 资源名称 | 纹理格式 (`GPUTextureFormat`) | 用途标志 (`GPUTextureUsage`) | 尺寸规格 | 所属阶段与作用 |
| :--- | :--- | :--- | :--- | :--- |
| **主屏幕颜色缓冲** | `navigator.gpu.getPreferredCanvasFormat()` | `RENDER_ATTACHMENT` | 与 Canvas 等大 | Tonemap 输出 Pass 的最终呈现目标 |
| **HDR 离屏颜色目标** | `rgba16float` | `RENDER_ATTACHMENT \| TEXTURE_BINDING \| COPY_SRC` | 与 Canvas 等大 | 主渲染通道颜色附件：线性 HDR 光照与透明混合；Tonemap Pass 读取后输出到 canvas |
| **Bloom 半分辨率目标** | `rgba16float` | `RENDER_ATTACHMENT \| TEXTURE_BINDING \| COPY_SRC` | 与 Canvas 一半（1×1 下限） | `Bloom Target` / `Bloom Temp Target`：亮部提取、水平/垂直 Gaussian 模糊 ping-pong，由 Tonemap 合成 |
| **主屏幕深度缓冲** | `depth24plus` | `RENDER_ATTACHMENT` | 与 Canvas 等大 | 主渲染通道的前后遮挡测试（Early-Z） |
| **阴影深度贴图** | `depth32float` | `RENDER_ATTACHMENT \| TEXTURE_BINDING` | `2048 × 2048` | Pass 1 写入太阳视角深度，Pass 2 采样对比阴影 |
| **聚光灯阴影深度贴图** | `depth32float` | `RENDER_ATTACHMENT \| TEXTURE_BINDING` | `1024 × 1024` | 主聚光灯（spotLights[0]）透视 Shadow Pass 写入，主通道通过 binding 7/8 采样 3×3 PCF |
| **模型与程序化贴图** | `rgba8unorm` | `TEXTURE_BINDING \| COPY_DST \| RENDER_ATTACHMENT` | 视资产而定 | 表面颜色、金属粗糙度、法线、自发光贴图（支持 GPU 全屏 Mipmap 生成） |
| **1×1 兜底纯色纹理** | `rgba8unorm` | `TEXTURE_BINDING \| COPY_DST` | `1 × 1` | 无贴图时的纯白 `(255,255,255,255)` 或平坦法线 `(128,128,255,255)` 占位；按 `GPUDevice` 共享（WeakMap + 引用计数），最后一个材质释放引用时才销毁 |

---

#### 8.2.3 多渲染通道（Multi-Pass）资源绑定映射表

每帧 `ForwardRenderer.render()` 先做帧准备，再执行 `RenderPassGraph`。下表中的主通道、方向光阴影与 Tonemap 是核心内置；Bloom 与主聚光灯阴影由参考 App 默认安装的 `src/plugins/bloom`、`src/plugins/shadow-spot` 插件注册（两者可选，`isActive` 决定是否录制）。默认最多八个通道，阴影缓存命中时跳过阴影通道：

| 渲染通道 | 颜色附件 | 深度附件 | `@group(0)` 绑定 | `@group(1)` 绑定 | `@group(2)` 绑定 | `@group(3)` 绑定 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Pass 1a: `ShadowPass`（方向光）** | 无 (`[]`) | `shadowDepthView` (`depth32float`) | `shadowLightUBO` (64B `lightViewProj`) | `modelStorage` (160B/物体，含 skinParams) | `skinMatrixStorage` (64B/骨骼) | 未使用 |
| **Pass 1b: `SpotShadowMap Pass`（主聚光灯）** | 无 (`[]`) | SpotShadow 插件 manager.depthView (`depth32float`) | `spotShadowLightUBO` (64B `lightViewProj`) | `modelStorage` (160B/物体) | `skinMatrixStorage` (64B/骨骼) | 未使用 |
| **Pass 2: `MainPass`** | `hdrTarget.view` (`rgba16float`) | `gpu.depthTextureView` (`depth24plus`) | `frameUBO` (68 floats) + `pointLightStorage` + `shadowDepthView`/`shadowSampler` (2/3) + `spotLightStorage` (4) + `envMap`/`envSampler` (5/6) + `spotShadowDepthView`/`spotShadowSampler` (7/8) | 当前合批材质的 `BindGroup` | `modelStorage` (160B/物体：model + normalMatrix + instanceColor + skinParams) | `skinMatrixStorage` (64B/骨骼；`vs_skinned` / 蒙皮阴影读取) |
| **Pass 3: `Bloom Extract Pass`** | `bloomTarget.view`（半分辨率 `rgba16float`） | 无 | `sceneColor` (binding 0) + `linearSampler` (binding 1) + `Bloom Extract Settings` UBO (binding 2) | 未使用 | 未使用 | 未使用 |
| **Pass 4: `Bloom Blur Horizontal Pass`** | `bloomTempTarget.view`（半分辨率 `rgba16float`） | 无 | `bloomTarget.view` (binding 0) + `linearSampler` (binding 1) + `Bloom Horizontal Settings` UBO (binding 2) | 未使用 | 未使用 | 未使用 |
| **Pass 5: `Bloom Blur Vertical Pass`** | `bloomTarget.view`（半分辨率 `rgba16float`） | 无 | `bloomTempTarget.view` (binding 0) + `linearSampler` (binding 1) + `Bloom Vertical Settings` UBO (binding 2) | 未使用 | 未使用 | 未使用 |
| **Pass 6: `TonemapPass`** | `currentColorView`（canvas 格式） | 无 | `hdrColor` texture (binding 0) + `hdrSampler` (binding 1) + `bloomColor` texture (binding 2) + `Tonemap Settings` UBO (binding 3: x=bloomStrength, y=exposure) | 未使用 | 未使用 | 未使用 |

---

### 8.3 显存生命周期与防泄漏管理机制

为避免 WebGPU 底层显存泄漏或 GPU 指令队列读写竞态冲突，引擎建立了严格的生命周期规则：

1. **动态缓冲扩容的队列围栏安全回收 (`DynamicBufferBase`)**：
   * 当 `DynamicStorageBuffer` 容量不足触发 2 倍扩容（`allocateStorage`）时，新缓冲立即替换并重建 `BindGroup`；旧缓冲不会立刻同步销毁，而是挂载到 `device.queue.onSubmittedWorkDone()` 回调中，**等待上一帧已提交的 GPU 指令全部执行完毕后再安全调用 `.destroy()`**。`DynamicStorageBuffer.push` / `DynamicUniformBuffer.allocateAndWrite` 在推进游标前拒绝超过 `elementFloatCount` 的 values（短于对齐槽位仍允许）；`DynamicVertexBuffer.pushVertices` 要求长度为 `elementFloatCount` 的整数倍。
2. **场景树多态去重清理 (`Node3D.dispose()`)**：
    * 切换或销毁场景时，通过 `Node3D.dispose()` 深度遍历整棵子树，利用 `Set` 登记表对跨模型共享的 `Geometry`（顶点与索引缓冲）和 `Material`（材质 UBO）进行**引用去重**；材质兜底纹理按 `GPUDevice` 共享并带引用计数，材质 `destroy()` 只减引用，最后一个引用释放时销毁一次。`GLTFLoader` 创建的贴图通过 `Material.adoptTextures()` 交给材质引用计数托管（多材质共享同一 `Texture2D` 时最后一个 material.destroy 才释放，`Texture2D.destroy()` 幂等），因此场景 `dispose()` 会一并回收 GLTF 贴图。`ForwardRenderer.destroy()` 也会释放 1×1×6 fallback 环境纹理与天空盒/阴影/缓冲等自有资源。
3. **全局只读资源池跨场景常驻复用**：
   * 编译后的 `GPUShaderModule`、`GPURenderPipeline`（保存在 `PipelineCache` 中）、`GPUBindGroupLayout`（保存在 `WeakMap` 中）以及 `GPUSampler`（保存在 `Texture2D` 采样器缓存池中）在引擎生命周期内常驻复用，消除运行时重复编译与创建开销。

---

*文档版本：2026-12-22。新增扩展点、调整层间接口或清理历史债务后，请同步更新本文档。*
