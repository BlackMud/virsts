# virsts 架构边界与扩展约定（ARCHITECTURE）

> 本文档补充 [readme.md](./readme.md) 的「整体架构概览」，是修改、审查代码时的规范性约定。
> 关键词：**必须** = 合并前必须满足；**禁止** = 不得新增；**建议** = 推荐做法，可按实际情况说明偏离原因。
> 目标：保持三层职责独立、依赖单向、低耦合，让材质、资产格式、渲染特性等后续可以按插件方式扩展，而不是不断改动核心。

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
│ 第 3 层：渲染调度层（src/renderer/）                                  │
│   ForwardRenderers.ts、SceneBatcher.ts、ShadowMapManager.ts、          │
│   SpotShadowMapManager.ts                                             │
│   - 视锥剔除、材质/几何合批、阴影与主 Pass 编排、每帧渲染入口            │
└────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌────────────────────────────────────────────────────────────────────┐
│ 第 2 层：场景图、材质、资产（src/scene/、src/animation/、src/shaders/、src/loader/）│
│   Node3D / Mesh / Geometry / Material / Camera / Frustum / Light /   │
│   Skybox / Skeleton、AnimationMixer、独立 WGSL 着色器、GLTFLoader       │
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

`src/shaders/` 里的 `.wgsl` 是**共享着色器文本资源**，通过 Vite `?raw` 导入，不是 TS 模块；允许第 2 层材质与第 3 层 Pass 读取，但不要在这些 WGSL 中依赖 JS 层类型。

> **WGSL 组织约定（用户要求）**：每种材质保持一个独立的 `.wgsl` 文件；即使变量、结构体或函数完全相同，也必须重复写入各自文件，不抽公共 WGSL chunk、不做 TS 字符串拼接（`ShaderPreprocessor` 仍不属于构建流程）。修改共享数学/结构时必须同步多个材质 shader。

---

## 2. 允许的依赖方向

| 来源层 \ 可依赖层 | `core` | `scene` | `shaders`（`?raw`） | `loader` | `renderer` | `controls` / `main` / `demo` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `core` | — | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 |
| `scene` | ✅ 允许 | — | ✅ 允许 | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 |
| `loader` | ✅ 允许 | ✅ 允许 | ✅ 允许 | — | ❌ 禁止 | ❌ 禁止 |
| `renderer` | ✅ 允许 | ✅ 允许 | ✅ 允许 | ❌ 禁止 | —（同层协作） | ❌ 禁止 |
| `controls` / `main` / `demo` | ✅ 允许 | ✅ 允许 | ✅ 允许 | ✅ 允许 | ✅ 允许 | —（同层协作） |

> 备注：`src/core/ShaderPreprocessor.ts` 是早期 WGSL 不支持 `#include` 时尝试的预处理器实验（后来改用 `?raw` 静态导入方案），实际从未使用、不参与构建；它不属于架构依赖规则的一部分，不在后续维护 / 重构范围内，依赖检查时忽略即可。

> 动画辅助模块：`src/animation/Animation.ts` 只依赖 `scene/Node3D` 类型（采样后调用公开 TRS setter），不依赖 core / renderer / loader；`GLTFLoader` 负责把 glTF animation 数据转换为 `AnimationClip`，Demo 创建 `AnimationMixer` 驱动 `Skeleton`。

补充规则：

- **禁止反向依赖**：`core` 不能 import `scene` / `renderer` / `loader`；`scene` / `loader` 不能 import `renderer`；任何引擎层不能 import `controls`、`main.ts`、`demo`。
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
- `Skybox`：立方体纹理 + 程序化大气数据（当前还包含 `render()`，属于历史遗留，见第 6 节）。
- `loader/GLTFLoader.ts`：`.glb` 二进制解析、贴图按需加载、还原 `Node3D` / `Geometry` / `Material` / `Skeleton` 层级与 `AnimationClip[]`（`getAnimations(root)`）；支持外部注入 `GLTFMaterialFactory`。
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

- `ForwardRenderer`：每帧渲染入口；同步相机 / 光照 / 环境贴图到帧 UBO，准备批次/阴影缓存，再通过 `RenderPassGraph` 执行已注册 Pass；`registerRenderPass` / `unregisterRenderPass` 提供插件入口，只读 HDR / Bloom getters 暴露资源视图。当前仍保留帧准备、UBO 上传、阴影缓存、管线缓存、合批绘制与统计等职责，后续继续拆。
- `RenderPass` / `RenderPassGraph` / `ForwardPassContext` / `passes/`（Phase 2）：轻量 FrameGraph 合约；`after`/`before` 软依赖稳定拓扑排序，`isActive` 跳过，`gpuTimingLabel` 做 Pass 级 GPU 计时（同名标签累加），`dispose()` 释放插件资源；内置方向光阴影、主聚光灯阴影、Main、Bloom、Tonemap 五个 Pass。尚未实现 transient RenderTarget 分配/别名、资源读写自动推导与跨 Pass 颜色路由。
- `SceneBatcher`：视锥剔除、按 `(Material, Geometry)` 合批、模型 / 法线矩阵缓存、返回 `RenderBatch` 与阴影批次。
- `ShadowMapManager`：平行光阴影相机、深度纹理、阴影 Pass 录制。
- `SpotShadowMapManager`：主聚光灯（`spotLights[0]`）独立透视阴影相机、1024² 深度纹理、Pass 录制与 near/far/bias 设置；与方向光并行，缓存失效由 `ForwardRenderer` 调度。
- 未来的后处理 / 计算 Pass 调度、渲染特性插件注册等。

**禁止**

- 不 import `loader` / `controls` / `main` / `demo`。
- 不在 renderer 中 `instanceof PBRMaterial` / 硬编码读取具体材质字段来决定渲染路径；应通过 `Material` 抽象接口（`getShaderCode` / `getBindGroupLayout` / `getBindGroup` 等）与通用参数工作。
- 不把新的 UI / 输入 / Demo 逻辑塞进 renderer。
- 不把某个 Pass 的私有状态塞进 `core` 的通用缓冲类；Pass 专属资源放在 Pass / Manager 自己内部。

### 3.4 接入层：`src/app/main.ts`、`src/app/controls/`、`src/app/ui/`、`src/demos/`

- 负责浏览器入口、输入事件、Demo 装配；可以依赖引擎所有层。
- 不能成为引擎层反向 import 的对象。
- `src/app/ui/RenderSettingsPanel.ts` 只负责画布右侧可折叠参数面板的 DOM / 交互 / 展示；共享设置模型（默认值、归一化、`applyRenderSettings` / `captureRenderSettings`）在 `src/app/renderSettings.ts`，主线程与 PBR / GLTF Worker 通过 `render-settings` / `render-settings-snapshot` 消息同步，不把 DOM 带入 renderer。
- `src/app/demoRegistry.ts` 集中登记可用 Demo（`skins-animal` / `pbr` / `gltf` / `shadow`）；`src/app/main.ts` 只按 `?demo=` 选择 worker，默认 `skins-animal`，新增 Demo 不再修改注释列表。所有 Worker 演示入口独立放在 `src/demos/<DemoName>/`。
- `tests/architecture.test.ts` 自动扫描引擎目录（core / scene / renderer / loader / animation / shaders / math）的 import，禁止引用 app / demos / ui / controls / main；确保应用层拆分不会回流。
- Demo worker 里的演示 / 调试代码（如只读的控制台日志）不要把业务逻辑写进引擎模块。

---

## 4. 现有扩展点（插件化基础）

| 扩展点 | 所在层 | 现状 | 使用方式 |
| :--- | :--- | :--- | :--- |
| `GLTFMaterialFactory` | loader（第 2 层） | ✅ 已有 | `load(url, factory)` / `parseGLB(buffer, factory)` 传入自定义工厂，按 `GLTFMaterialContext` 返回任意 `Material` 子类；不改解析器就能换材质策略 |
| `Material` 抽象基类 | scene（第 2 层） | ✅ 已有 | 新材质继承 `Material`：实现 `getShaderCode()`，按需重写 `getUniformFloatCount()` / `writeExtraUniforms()` / `getBindGroupLayout()` / `getBindGroup()`；`ForwardRenderer` 无需改动即可通过 `PipelineCache` 编译并绘制 |
| `Material` 的脏标记机制 | scene（第 2 层） | ✅ 已有 | 子类内用 `markUniformDirty()`（只重传 UBO）或 `markBindGroupDirty()`（重建绑定组）；不要把材质状态改成让 renderer 每帧轮询具体字段 |
| `PipelineCache` / `PipelineConfig` | core（第 1 层） | ✅ 已有 | 通用 shader、顶点缓冲布局、颜色 / 深度格式、混合、深度状态等配置；新增管线类型优先扩展通用配置字段，不要加“只给某个材质用”的分支 |
| `IGPUBuffer` / `IVertexBuffer` / `IIndexBuffer` | core（第 1 层） | ✅ 已有 | 新缓冲 / 顶点来源实现接口即可被 `Geometry` 或 renderer 消费，具体实现可替换 |
| `Geometry` 工厂 / 属性接口 | scene（第 2 层） | ✅ 已有 | `setAttribute` / `setIndex` / 内置 `createBox` / `createPlane` / `createSphere`；外部可生成自定义几何体再包成 `Mesh`；新增几何类型不必修改 renderer |
| `Node3D` 子类 / 组合 | scene（第 2 层） | ✅ 已有 | `Mesh`、`Camera`、`Light`（Light 目前是数据对象）等；自定义场景节点可继承 / 组合 |
| `RenderPass` / `RenderPassGraph`（轻量 FrameGraph） | renderer（第 3 层） | ✅ 已有（Phase 2） | `renderer.registerRenderPass(pass)` 注册；`after` / `before` 软依赖稳定拓扑排序，`isActive` 跳过，`gpuTimingLabel` 进行 Pass 级 GPU 计时（同名累加），`dispose()` 释放插件资源；`ForwardPassContext` 暴露 encoder / HDR / depth / output / stats / batches 与 forward services。尚未实现 transient RenderTarget 自动分配/别名、资源读写自动推导与跨 Pass 颜色路由 |
| `MaterialRegistry` / `AssetLoader` 接口（建议） | loader（第 2 层） | ⏳ 可演进 | 当需要更多材质 / 模型格式插件时，在 loader 层加注册表 / 解析器接口；renderer 永远保持对格式无感 |

**新功能落点示例**

- 新材质（如 Toon、ClearCoat）：第 2 层 `Material` 子类 + WGSL → 通过 `GLTFMaterialFactory` 或正常场景装配使用；不需要改 renderer / core。
- 新后处理（Bloom、SSAO）：第 3 层新建 Pass / Manager 或插槽插件；需要新的缓冲区 / 纹理时复用 core 的通用 `Texture2D` / `DynamicStorageBuffer`，而不是在 core 里 import 具体后处理类。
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
| `src/scene/Skybox.ts` | 自带 `render(pass, pipelineCache, camera, ...)`，内部持有 pipelineLayout / UBO / bindGroup 并录制全屏三角形；依赖 `PipelineCache` 与 `GPURenderPassEncoder`，把部分 Pass 录制逻辑放在了场景层 | 属历史可接受的妥协，但**不要**再把新的 Pass / 调度逻辑放进 scene；后续可抽成 renderer 的 `SkyboxPass` / `SkyboxRenderer`，`Skybox` 只保留纹理与程序化生成数据 |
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
| Bloom 后处理（默认 3 Pass） | renderer（`BloomPass.ts`：两个半分辨率 RenderTarget、提取 / 水平 / 垂直模糊；`ForwardRenderer` 配置与调度；`TonemapPass` 合成）+ shaders（独立 `bloomExtract.wgsl` / `bloomBlur.wgsl`，修改 `tonemap.wgsl` 叠加 bloom）+ tests/gpu（`bloom.ts` 像素回读） | Bloom 配置留在 renderer；三个 Bloom shader 独立自包含，无公共 chunk / 无 TS 拼接；Tonemap 仍只读取 HDR / Bloom view 写 canvas；resize 时复用 RenderTarget / bindGroup 重建逻辑，无反向依赖 |
| 视觉 / 像素级回归（L7 延伸） | `tests/gpu/scenarios/visual.ts` + `tests/gpu/half.ts`；仅消费生产 renderer 公开/运行时可见资源，不进入 `src` | 测试读取真实 HDR 目标与 Tonemap 输出做像素断言；不侵入运行时 API，不改变渲染逻辑 |
| GPU timestamp-query 基准 | core（`GPUContext.create` 可选请求 `timestamp-query` + `timestampQueryEnabled`）+ renderer（`GpuTimestampProfiler`、`ForwardRenderer.enableGpuTiming()/readGpuTiming()` 在 Pass 边界写 timestamp）+ `tests/gpu/scenarios/gpu-timing.ts` | 计时是 opt-in，未请求 feature 时 `enableGpuTiming()` 返回 false；profiler 只管理 query set / resolve / map readback，不改变 Pass 逻辑；不支持 feature 的硬件场景 skipped |
| Golden PNG 截图回归 | `tests/gpu/screenshotScene.ts` + `tests/gpu/scenarios/screenshots.ts` + `tests/gpu/golden/hdr-bloom.png` + runner 的 `/golden/` 与 `--update-golden` 支持 | 测试独立目录，不进入 src 构建；场景消费生产模块 + 真实 HDR/Bloom 目标，仅做容差比较；golden 需显式重建，不影响运行时 |
| 实时渲染参数面板 | `src/app/ui/RenderSettingsPanel.ts` + `src/app/renderSettings.ts` + `main.ts` / PBR & GLTF Worker | UI 面板归类 Bloom / 色调映射 exposure / 光照 / 阴影 / 渲染选项；只通过 `render-settings` 消息改 `ForwardRenderer` 公开字段，Worker 回传快照同步；面板可折叠、恢复默认；不增加引擎层 DOM 依赖 |
| 主聚光灯实时透视阴影 | renderer（新增 `SpotShadowMapManager.ts`；`ForwardRenderer` 的缓存/双阴影 Pass 调度、Frame UBO 68 floats、binding 7/8、`spotShadowEnabled`；`renderSettings` 与面板开关）+ shaders（`pbr.wgsl` / `lamber.wgsl` / `phong.wgsl` 各自新增 `calcSpotShadow`，不共享 chunk）+ scene（`SpotLight` 既有字段，无新增依赖）+ demo（`gltfTest.worker.ts` 舞台聚光灯）+ tests（fake-GPU `spot-shadow.test.ts` / GPU `spot-shadow.ts`） | 聚光灯阴影仍由 renderer 负责；材质只消费 Frame UBO / 独立深度图 binding 做 3×3 PCF，仅主 `spotLights[0]` 乘阴影；方向光阴影兼容并存，`stats.shadow*` 聚合两套 Pass；无 scene/core 反向依赖、无公共 WGSL chunk / TS 字符串拼接 |
| 骨骼蒙皮与关键帧动画（Skeletal Skinning） | scene（新增 `Skeleton.ts`、`Mesh.skin`、`Geometry.hasSkinAttributes` 与 joints/weights 属性）+ animation（`AnimationClip`/`AnimationMixer`/四元数→YXZ）+ loader（skins/animations/JOINTS_0/WEIGHTS_0 解析与权重归一化）+ renderer（`SceneBatcher.skinMatrixStorage` 64B/骨骼、ObjectMatrices 160B+skinParams、`ForwardRenderer` group(3)/vs_skinned pipeline 选择、方向光/聚光灯阴影也蒙皮）+ 四份独立材质与 shadowDepth WGSL 的 `vs_skinned` + `SkinsAnimalTest` Demo + Node/GPU 回归 | 骨骼矩阵由 SceneBatcher 按 Skeleton 去重上传，renderer 只消费 `Mesh.skin` / `Geometry.hasSkinAttributes`；蒙皮顶点直接输出 jointWorld×inverseBind 的世界坐标（不重复乘 Mesh model），direction/spot 阴影共用同一骨骼 storage；`src/animation` 只依赖 scene Node3D，不依赖 renderer/loader；每份 WGSL 独立包含 `vs_skinned`，无公共 chunk / TS 拼接 |
| Phase 1 应用层与 Demo 拆分 | `src/app/`（main / UI / controls / renderSettings / workerErrorReporting / demoRegistry）+ `src/demos/<DemoName>/` + `tests/architecture.test.ts`；引擎目录不移动 | 应用入口与引擎目录独立；`?demo=` 选择静态 Worker 工厂，默认 `skins-animal`；边界测试禁止 engine import app/demos/ui/controls/main；无渲染行为变化、无新增插件依赖 |
| Phase 2 RenderPass 合约与 ForwardRenderer Pass 拆分 | renderer（新增 `RenderPass.ts`、`RenderPassGraph.ts`、`ForwardPassContext.ts`、`passes/*`；`ForwardRenderer` 注册 5 个内置 Pass，render() 只做帧准备 + `passGraph.execute`，公开 `registerRenderPass` / `unregisterRenderPass` 与 HDR/Bloom 资源 getters；`GpuTimestampProfiler` 同名标签累加）+ tests（`render-pass-graph.test.ts`、GPU 测试改用公开 getters） | 通用合约定义在 renderer 层，不 import app/demos/loader；5 个 Pass 通过 `ForwardPassContext` 消费 forward services，未改变帧/Pipeline/UBO 排布与 golden 输出；轻量图只做排序/调度，transient resource 和 UBO 拆分留到后续阶段 |
| L7 真实 GPU 回归 + benchmark（`npm run test:gpu`） | `tests/gpu/`（独立测试目录：runner / scenarios / harness）；场景 import 生产模块，不进入 `src` 构建 | 测试通过公开 API + DOM 驱动，不侵入 core/renderer/scene；headless 浏览器运行真实 GPU 校验，Node 单测仍由 `npm test` 保持快速离线 |

以后完成新的修复 / 重构，可继续在本表追加一行（修复项、所属层、边界影响）。

---

*文档版本：2026-12-20。新增扩展点、调整层间接口或清理历史债务后，请同步更新本文档。*
