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

# GPU 资源与显存架构指南

本文档详细梳理了引擎底层所使用的所有 **GPU 显存资源（Buffers、Textures、Samplers、Pipelines）** 的分配策略、数据结构对齐规范、双通道绑定组（`@group`）分布以及显存生命周期管理机制。

---

## 一、 核心设计原则：三频资源隔离（Three-Frequency Binding）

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

## 二、 底层 GPU 资源分类明细

### 1. 缓冲区资源 (`src/core/buffer/`)

| 封装类 | WebGPU 标志 (`GPUBufferUsage`) | 容量与扩容策略 | 对齐要求 | 典型用途 |
| :--- | :--- | :--- | :--- | :--- |
| **`VertexBuffer`** | `VERTEX \| COPY_DST` | 静态固定大小 | 4 字节对齐 | SoA 独立存储顶点位置、法线、UV |
| **`IndexBuffer`** | `INDEX \| COPY_DST` | 静态固定大小 | 4 字节对齐 | 存储 `uint16` / `uint32` 三角形索引 |
| **`UniformBuffer`** | `UNIFORM \| COPY_DST` | 静态固定大小 | 16 字节对齐 | 相机/全局光照 UBO、单个材质参数 UBO |
| **`DynamicStorageBuffer`** | `STORAGE \| COPY_DST` | **2 倍自动扩容** + 差异比较的脏区间局部上传 | 紧致 4 字节 | 物体矩阵数组、动态点光源数组、动态聚光灯数组 |
| **`DynamicUniformBuffer`** | `UNIFORM \| COPY_DST` | **2 倍自动扩容** + 动态偏移 | 256 字节对齐 | 预留用于动态独立 UBO 块切片 |
| **`DynamicVertexBuffer`** | `VERTEX \| COPY_DST` | **2 倍自动扩容** + 差异比较的脏区间局部上传 | 4 字节对齐 | 预留用于动态粒子或实时变形网格 |

---

### 2. 纹理与深度缓冲资源 (`src/core/GPUContext.ts` & `Texture.ts`)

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

### 3. 多渲染通道（Multi-Pass）资源绑定映射表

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

## 三、 显存生命周期与防泄漏管理机制

为避免 WebGPU 底层显存泄漏或 GPU 指令队列读写竞态冲突，引擎建立了严格的生命周期规则：

1. **动态缓冲扩容的队列围栏安全回收 (`DynamicBufferBase`)**：
   * 当 `DynamicStorageBuffer` 容量不足触发 2 倍扩容（`allocateStorage`）时，新缓冲立即替换并重建 `BindGroup`；旧缓冲不会立刻同步销毁，而是挂载到 `device.queue.onSubmittedWorkDone()` 回调中，**等待上一帧已提交的 GPU 指令全部执行完毕后再安全调用 `.destroy()`**。`DynamicStorageBuffer.push` / `DynamicUniformBuffer.allocateAndWrite` 在推进游标前拒绝超过 `elementFloatCount` 的 values（短于对齐槽位仍允许）；`DynamicVertexBuffer.pushVertices` 要求长度为 `elementFloatCount` 的整数倍。
2. **场景树多态去重清理 (`Node3D.dispose()`)**：
    * 切换或销毁场景时，通过 `Node3D.dispose()` 深度遍历整棵子树，利用 `Set` 登记表对跨模型共享的 `Geometry`（顶点与索引缓冲）和 `Material`（材质 UBO）进行**引用去重**；材质兜底纹理按 `GPUDevice` 共享并带引用计数，材质 `destroy()` 只减引用，最后一个引用释放时销毁一次。`GLTFLoader` 创建的贴图通过 `Material.adoptTextures()` 交给材质引用计数托管（多材质共享同一 `Texture2D` 时最后一个 material.destroy 才释放，`Texture2D.destroy()` 幂等），因此场景 `dispose()` 会一并回收 GLTF 贴图。`ForwardRenderer.destroy()` 也会释放 1×1×6 fallback 环境纹理与天空盒/阴影/缓冲等自有资源。
3. **全局只读资源池跨场景常驻复用**：
   * 编译后的 `GPUShaderModule`、`GPURenderPipeline`（保存在 `PipelineCache` 中）、`GPUBindGroupLayout`（保存在 `WeakMap` 中）以及 `GPUSampler`（保存在 `Texture2D` 采样器缓存池中）在引擎生命周期内常驻复用，消除运行时重复编译与创建开销。


---

## ✅ 已完成的核心功能与进展

### 1. 第一层：底层硬件抽象层 (`src/core/`)
- **上下文与画布管理 (`GPUContext.ts`)**：封装 `navigator.gpu` 适配器与设备获取、`OffscreenCanvas` 上下文配置，以及随窗口尺寸自动重建的 `depth24plus` 深度缓冲视图。监听 `uncapturederror`（日志带 `[WebGPU uncaptured error] <label>: <message>`）与 `device.lost`；`create(canvas, label?, options?)` 可传上下文标签；`options.enableTimestampQuery=true` 时在适配器支持时请求 `timestamp-query` feature，并提供 `timestampQueryEnabled`。提供 `onError`、`isDeviceLost`、`lastError`、`lostInfo`、`deviceLost`。Worker 中设备丢失会自动 `postMessage({type:"gpu-error", kind:"device-lost", ...})`，`main.ts` 显示设备丢失错误浮层（不自动重建设备，提示刷新）。主动 `destroy()` 的 `destroyed` 不当作错误。
- **离屏颜色目标 (`RenderTarget.ts`)**：默认 `rgba16float`（HDR），usage 含 `RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_SRC`；`resize()` 按设备 `maxTextureDimension2D` clamp、尺寸不变不重建，新纹理创建成功后才销毁旧纹理、失败回滚旧目标；`destroy()` 幂等。`ForwardRenderer` 将 `ForwardRenderer HDR Color Target` 作为主 Pass 颜色附件（材质 / 天空盒管线 colorFormat=`rgba16float`），每次 `render()` 开头懒同步画布尺寸并在 `destroy()` 释放；`BloomPass` 同样用 `RenderTarget` 管理两个半分辨率 `rgba16float` ping-pong 目标。
- **统一缓冲架构 (`src/core/buffer/`)**：
  - 定义 `IGPUBuffer`、`IVertexBuffer`、`IIndexBuffer` 统一接口契约。
  - **静态缓冲**：实现 `GPUBufferWrapper`、`VertexBuffer`、`IndexBuffer`（自动识别 `uint16`/`uint32`）和 `UniformBuffer`。
  - **动态自动扩容缓冲**：抽取抽象基类 `DynamicBufferBase`，统一实现 **2 倍自动扩容**、旧数据无缝迁移与**基于差异比较的脏区间局部上传**（每帧 push 相同数据不产生 GPU 写入；只写变化元素覆盖的 `[dirtyStart, dirtyEnd)` 连续区间；扩容后新缓冲强制重传全部已用元素；`values` 只比较实际写入的 float 数，兼容 256B 对齐的 uniform 槽位），并结合 `device.queue.onSubmittedWorkDone()` 实现**异步队列围栏延迟销毁旧显存**；派生出 `DynamicUniformBuffer`、`DynamicStorageBuffer` 和 `DynamicVertexBuffer`。
- **纹理与硬件加速 Mipmap (`Texture.ts`)**：
  - 封装 `Texture2D`，内置 `GPUSampler` 全局缓存池避免重复创建。
  - 实现基于全屏大三角形降采样的 `MipmapGenerator`，支持在 Web Worker 中自动生成多级渐远纹理金字塔，并提供 1×1 兜底纯色纹理生成。
- **渲染管线缓存池 (`PipelineCache.ts`)**：按 shader module / pipeline layout 的数值 ID 与管线状态生成轻量 key，复用 `GPUShaderModule` 与 `GPURenderPipeline`（key 不含整段 WGSL，layout 也纳入 key）；同时支持标准颜色管线与纯深度渲染管线（Depth-Only Pipeline）。渲染侧 `ForwardRenderer` 按材质 × 几何体 × 材质贴图特性（`featureKey`）缓存管线变体（着色器、cullMode、depth 状态、transparent、绑组布局或顶点布局变化才失效），`ShadowMapManager` 按 Geometry 缓存阴影管线，`Skybox` 缓存自身管线，未变化帧不再逐 batch 查缓存。`PipelineConfig.fragmentConstants`（WGSL override 值）纳入 PipelineCache key（key 按名称排序规范化）并在创建管线时传给 fragment 阶段，不同贴图组合不会误用同一管线。

### 2. 第二层：场景图、PBR+IBL 材质、天空盒与空间裁剪 (`src/scene/`, `src/shaders/` & `src/loader/`)
- **3D 空间节点与双层脏矩阵缓存 (`Node3D.ts`)**：
  - 支持位移、旋转（`Y -> X -> Z` 欧拉角）、缩放及多层级父子嵌套。
  - 引入 **`localDirty` 与 `worldDirty` 双层脏标记及剪枝传播**，静止物体每帧零矩阵乘法；内置 `worldMatrixVersion` 版本递增器供下游缓存识别变换状态。
  - 维护层级图不变量：`add()` 沿当前节点祖先链检查，`child` 为自身或祖先（会成环）时直接忽略且不修改现有关系；`updateWorldMatrix()` 即使 `updateParents=false`，只要直接父节点为脏就先向上结算整条脏父链，避免用过期父世界矩阵计算子节点后错误清除脏标记；`updateChildren=false` 留下的脏子树之后从根更新仍会正确修正。
  - 内置多态虚方法钩子 `dispose()`，支持跨层级共享几何体与材质的去重显存清理（零循环引用）；销毁前会先把自己从父节点摘除，并用子节点快照递归销毁，逐个清空 `child.parent`，不会因边遍历边 splice 跳过兄弟节点。
  - `visible` 支持层级继承：`traverseVisible()` 遇到 `visible=false` 的节点即剪掉整棵子树，隐藏父节点后其所有后代不参与主通道合批与阴影；普通 `traverse()` 仍遍历全部节点供包围盒 / clone / dispose 使用。
- **双模式投影相机与视锥体 (`Camera.ts` & `Frustum.ts`)**：
  - **`PerspectiveCamera` & `OrthographicCamera`**：支持 `lookAt` 目标追踪与纯逆矩阵自由漫游，适配 WebGPU `[0, 1]` 深度范围；复用缓存 `eye: Vec3` 不再每帧新建。`PerspectiveCamera.updateCameraMatrices()` 以 `worldMatrixVersion + lookAt 模式 + projectionVersion` 缓存 view/VP，稳态直接跳过重算；`getLookAtTarget(out?)` / `isLookAtActive` 供控制器读取初始 lookAt 目标。
  - **`Frustum`**：实现 Gribb-Hartmann 六平面提取算法（精准适配 WebGPU 近平面 `Z >= 0`），提供基于 AABB 投影半径的 zero-GC 视锥体相交检测 (`intersectsBox`)。
- **多槽位几何体与包围盒 (`Geometry.ts` & `BoundingBox.ts`)**：
  - 采用 SoA（分缓冲存储）模式，自动映射标准着色器端口（`position`、`normal`、`uv`，以及蒙皮 `joints`/`weights` vec4 到 location 4/5），惰性计算并缓存局部空间 AABB 包围盒 (`boundingBox`)；内部用一次标量 min/max 扫描 `positionData`，不再逐顶点 `.at()` / `expandByPoint`。
  - 动态形变可调用 `updateAttribute(name, data)` 原地写入 GPU 缓冲：数据字节数必须与现有缓冲一致；仅更新 `position` 会同步 CPU 侧位置数据并失效 AABB 缓存，其它属性更新不再误清包围盒。`setAttribute` 在修改任何状态前校验 `itemSize` 为 1–4 整数、`data.length` 可整除、且与已有属性顶点数一致；`setIndex` 校验最大索引 < 顶点数；`VertexBuffer` 校验 stride 为正的 4 的倍数且数据字节数可整除，保证 `vertexCount` 为整数。
  - 实现轴对齐包围盒 `Box3`，支持计算多层级模型的几何中心与三轴跨度，并提供 `fitModelToSize` 一键居中并归一化缩放外部模型。`Box3.setFromObject(root, precise=false)` 默认对每个 Mesh 的缓存局部 AABB 做 8 角点相对变换（快速、保守），只有传 `precise=true` 才回退逐顶点紧致 AABB；`fitModelToSize(model, targetSize, precise=false)` 透传该选项。注意 `fitModelToSize` 会覆盖 model 根节点原有 position / scale（子节点变换保留）。
- **骨骼与关键帧动画 (`src/scene/Skeleton.ts`, `src/animation/Animation.ts`)**：
  - `Skeleton` 持有 joints、`inverseBindMatrices` 与 `jointMatrices`；`updateJointMatrices()` 计算 `joint.worldMatrix × inverseBind`（蒙皮顶点的世界空间矩阵）；`Mesh.skin` 引用对应 Skeleton，clone 时保留同一 Skeleton。
  - `AnimationMixer` 播放 `AnimationClip`：translation/scale 的 LINEAR 线性插值、rotation 四元数 slerp、STEP 阶梯保持；quaternion 经 `quaternionToEulerYXZ` 写入 Node3D 的 YXZ 欧拉角；`play` / `pause` / `resume` / `stop` / `setTime` / `setSpeed` / `update` 完整循环；CUBICSPLINE 暂不支持（加载器跳过）。
- **面向对象材质体系与独立 WGSL 着色器 (`Material.ts` & `src/shaders/*.wgsl`)**：
  - 采用模板方法模式抽象出 `Material` 基类，统一封装颜色、贴图、UBO/BindGroup 缓存与资源销毁；采用 `uniformDirty` / `bindGroupDirty` 分级脏标记（改颜色 / 标量只重传 UBO，换贴图才重建绑定组）；着色器全部抽离为独立原生 `.wgsl` 文件并通过 Vite `?raw` 静态导入（零 `#include` 预处理，VS Code 原生零红线提示）。
  - 实现 **`BasicMaterial`**（无光照）、**`LambertMaterial`**（漫反射）、**`PhongMaterial`**（Blinn-Phong 高光）以及 **`PBRMaterial`**（Cook-Torrance 微表面物理渲染，支持 GGX 法线分布、Smith 几何遮蔽、Schlick 菲涅尔反射、偏导数免切线法线凹凸贴图 `normalMap`、金属粗糙度贴图、自发光贴图、遮蔽贴图 `occlusionMap`、**基于天空盒 Mipmap 的近似 IBL 环境光照**（按粗糙度做 mip 级反射模糊 + 标量 `envBRDF` 近似，无预卷积 / 无 BRDF LUT）。材质输出线性 HDR，由 TonemapPass 统一 ACES Filmic + sRGB 编码）。
  - `PBRMaterial` 的 `metallic` / `roughness` / `normalScale` / `occlusionStrength` / `emissiveColor` 支持运行期直接赋值（自动标记 UBO 脏），并提供 `setMetallic` / `setRoughness` / `setNormalScale` / `setOcclusionStrength` / `setEmissiveColor` 链式 setter；`normalMap` / `metallicRoughnessMap` / `emissiveMap` / `occlusionMap` 可读写，变更后自动重建绑定组。
  - PBR 每张贴图绑定**自己的 sampler 与 view**（base 1/2、MR 7/3、normal 8/4、emissive 9/5、occlusion 10/6）。无 baseMap 时 1×1 纯白兜底纹理的 nearest sampler 只用于 baseMap（binding 1），不会污染其它真实贴图的采样；`Texture2D` 的各自 sampler 设置均生效。
  - 统一线性颜色工作流：GLTF 的 `baseColor` / `emissive` 贴图用 `rgba8unorm-srgb` 创建（GPU 采样自动 sRGB→线性解码），`normal` / `metallicRoughness` / `occlusion` 保持线性 `rgba8unorm`；贴图缓存 key 包含 image 索引 + 目标格式 + glTF sampler 配置。Lambert / Phong / PBR 与 Basic / Skybox 均输出线性 HDR：主 Pass 渲染到 `rgba16float` 离屏 `RenderTarget`，透明混合在线性 HDR 空间完成；主 Pass 结束后，默认开启的 `BloomPass` 对 HDR 做半分辨率亮部提取 + 水平/垂直 9-tap Gaussian 模糊（独立 `bloomExtract.wgsl` / `bloomBlur.wgsl`），`TonemapPass` 再用独立的 `tonemap.wgsl` 在 ACES 前叠加 Bloom 并做 ACES Filmic → sRGB OETF 输出到 canvas（`bloomEnabled=false` 时完全跳过 Bloom Pass）。按用户约束，每个材质 WGSL 文件保持独立（不抽公共 WGSL chunk、不做 TS 字符串拼接）；ACES/sRGB 函数只存在于后处理 shader。Skybox 立方体纹理为 `rgba8unorm-srgb`，PBR IBL 采样自动线性化。四个材质 shader 均以独立文件内的 WGSL `override hasBaseMap`（PBR 另有 `hasMetallicRoughnessMap` / `hasNormalMap` / `hasEmissiveMap` / `hasOcclusionMap`）做编译期特化：`Material.getPipelineFeatureKey()` / `getPipelineConstants()` 给 `ForwardRenderer` 选变体，`PipelineCache.fragmentConstants` 传入创建管线；无贴图时跳过对应 `textureSample` / TBN `dpdx/dpdy` 分支，走与 1×1 兜底等价的数学默认值（无 baseMap：baseColor；无 MR：factor；无 normal：几何法线；无 emissive：emissiveFactor；无 occlusion：1）。不拼 WGSL 字符串，不抽公共 chunk。
  - Alpha 测试：Basic / Lambert / Phong / PBR 的材质 UBO 末尾都有 `alphaParams`（`x = alphaCutoff`），每份独立 WGSL 各自在 `alphaCutoff > 0 && alpha < alphaCutoff` 时 `discard`；GLTF `alphaMode=MASK` 默认 cutoff 0.5，`BLEND` 仍设 `transparent=true` 并关闭 depthWrite。
- 全面接入**法线逆转置矩阵 (`NormalMatrix`)** 与统一控制流 **3×3 PCF 软阴影采样 (`calcShadow`)**；平行光 PCF 的 `texelSize` 与按光源深度范围归一化的 `bias` 由 Frame UBO（`spotLightCountAndFlags.z/.w`）传入，三份材质 shader 各自独立读取并同步维护（不抽公共 WGSL chunk）。主聚光灯另用 `spotLightViewProj` + `spotShadowParams` 与 binding 7/8 的独立 1024² 深度图做同样的 3×3 PCF，仅作用于 `spotLights[0]`。
- **GPU 4 骨骼蒙皮 (`vs_skinned`)**：Basic / Lambert / Phong / PBR 四份独立 WGSL 各自提供 `vs_main` 与 `vs_skinned` 两个顶点入口；`vs_skinned` 读取 `@location(4) joints` / `@location(5) weights`（vec4 float32），按 `Σ weight_i × skinMatrices[skinOffset + joint_i]` 蒙皮位置与法线（`jointWorld × inverseBind` 直接得到世界空间）；renderer 按 `Geometry.hasSkinAttributes` 选择顶点入口与独立 pipeline variant。loader 负责权重归一化。
- **360° 立方体天空盒（第一方 Skybox 插件，`src/plugins/skybox/Skybox.ts` + `SkyboxPlugin.ts` + `skybox.wgsl`）**：
  - 采用零 `VertexBuffer` 全屏大三角形 + 剥离平移的逆视图投影矩阵，输出深度 `1.0` 配合 `less-equal` 深度测试实现 Early-Z 零算力浪费渲染；支持 6 图加载与带多级模糊 Mipmap 的程序化大气生成。`Skybox.fromUrls` 的 6 图模式只创建 base level（不生成 mip），粗糙度反射不会模糊；多级 mip 仅程序化天空生成。
- **多类型光源与模型加载 (`Light.ts` & `GLTFLoader.ts`)**：
  - 支持 `DirectionalLight`（平行光）、`PointLight`（点光源）与 `SpotLight`（内外张角聚光灯）。
  - 零依赖解析 `.glb` 二进制文件，还原节点树、几何体及完整 PBR 贴图集（`baseColor` / `metallicRoughness` / `normal` / `emissive` / `occlusion` 五类贴图与 `metallic` / `roughness` / `normalScale` / `emissiveFactor` / `occlusionStrength` 因子）；非 Unlit 材质默认由 `PBRMaterial` 渲染。加载前先遍历当前 `scene` 的可达节点，只构建可达 mesh、只为可达 material 解码上传贴图，不可达资源不会创建 GPU 对象。贴图支持 `image.bufferView` 与 `image.uri`（data URI / 相对或绝对外部 URL，`load(url)` 以 GLB URL 解析相对路径）；每个唯一 source 并发解码一次，`textures[i].sampler` 的 mag/min/mipmap/wrap 映射为 `GPUSamplerDescriptor`（无 Mipmap 的 minFilter 不生成 mip），同图不同 sampler 分别缓存 Texture2D。支持 `alphaMode=MASK` + `alphaCutoff`、`BLEND`、`KHR_materials_emissive_strength`。加载失败会释放已创建纹理/几何体/内置材质并关闭 bitmap；`parseGLB` 长度、chunk header、chunkLength 越界均抛可读错误。尚未支持 `KHR_texture_transform`、Draco / Meshopt / KTX2 压缩。节点同时支持 `translation/rotation/scale` 与 `node.matrix`：matrix 会分解为 TRS（含负行列式镜像符号处理与零缩放退化保护），旋转经四元数转换为 YXZ 欧拉角写回 `Node3D`。Accessor 按 `componentType`（BYTE / UNSIGNED_BYTE / SHORT / UNSIGNED_SHORT / UNSIGNED_INT / FLOAT）读取，支持 `normalized` 归一化、interleaved `byteStride` 与 `sparse` 覆盖。

  - 蒙皮与动画：解析 `JOINTS_0` / `WEIGHTS_0`（权重每顶点归一化）、`skins`（joints + 可选 inverseBindMatrices，默认单位阵）并绑定到对应 Mesh；解析 `animations` 的 translation / rotation / scale 通道（LINEAR / STEP；CUBICSPLINE 与 morph weights 跳过）。`getAnimations(root)` 返回该根节点携带的 `AnimationClip[]`；根节点可以用 `fitModelToSize` 包装，动画目标仍为内部的原始关节节点。

### 3. 第三层：模块化前向渲染调度与交互 (`src/renderer/`, `src/app/`)
- **三模块解耦渲染管线 (`src/renderer/`)**：
  - **`SceneBatcher.ts`**：集成 **Arvo 18 次乘法快速世界包围盒变换**与主相机 **视锥体剔除（自动统计 `culledCount`）**；按 `(Material, Geometry)` 自动硬件实例化合批（Auto-Instancing）；基于 `worldMatrixVersion` 缓存逆转置法线矩阵，静止物体彻底跳过 `mat4.invert` 求逆运算。透明实例单独收集：按相机视空间深度（局部 AABB 中心经世界矩阵 + viewMatrix 计算）从远到近排序后写入 `modelStorage`，只合并排序后相邻且同 `(Material, Geometry)` 的实例为一批，保证全局混合顺序又不牺牲相邻实例化机会。`objectDataPack` 扩为 160B（追加 `skinParams`：x=skinMatrix offset、y=jointCount），并维护 64B/骨骼的 `skinMatrixStorage`：每帧对每个 Skeleton 去重调用 `updateJointMatrices()` 后追加；包含蒙皮 caster 时 `shadowCastersChanged=true` 强制阴影随动画更新。
  - **`ShadowMapManager.ts`**：独立管理平行光阴影正交相机追踪、`2048×2048` `depth32float` 深度纹理、硬件比较采样器与正面剔除（`cullMode: "front"`）`ShadowPass` 录制。支持**自动拟合**（默认 `autoFit=true`，按所有不透明 caster 的世界 AABB 包围球 + `fitPadding` 计算 `near/far/lightDistance`，并做 texel snapping 防抖）和手动 `setShadowBounds()`；`fitPadding` / `shadowBias` 可配置。`SceneBatcher` 输出 caster 签名（Mesh / `worldMatrixVersion` / Geometry / `Geometry.version`），`ForwardRenderer` 据此做**静态阴影缓存**：仅光源方向、target、配置、caster 集合/变换/几何数据变化时重绘 Shadow Pass，主相机移动、材质颜色、instanceColor、透明物体移动等不触发阴影重算。阴影 Pass 只使用 position-only 顶点布局（`Geometry.getPositionVertexBufferLayouts()` / `bindPosition()`），只绑定 position 与 index，并缓存上一管线与每 Pass 绑定状态。
  - **主聚光灯阴影插件 (`src/plugins/shadow-spot/`)**：`SpotShadowMapManager` 管理主聚光灯（`spotLights[0]`）的 `1024×1024` `depth32float` 透视深度图、比较采样器、`PerspectiveCamera`（`fov = 2 × outerAngle`、aspect 1）与 position-only 阴影管线；`SpotShadowPlugin` 持有旧核心缓存的状态（光源位置/方向/外角、near/far/bias 的 settingsRevision、caster 变化）、缓存失效判断与 `SpotShadowPass`，并通过通用 `SecondaryShadowFrame` 写入 Frame UBO 的次级阴影槽和 binding 7/8。插件 API：`enabled / near / far / shadowBias / manager`；参考 App 默认安装，方向光与主聚光灯阴影的 `stats.shadow*` 仍按两套 Pass 合计。
  - **`ForwardRenderer.ts`**：帧准备 + 插件宿主 + Pass 图执行。同步相机 / 光源 / 通用 secondary shadow 到 Frame UBO，准备批次与方向光阴影缓存，然后 `passGraph.execute(context)`。核心只创建方向光阴影 / HDR 主通道 / Tonemap 资源与 Pass；Bloom、SpotShadow、Skybox、Devtools 的资源和 Pass 归 `src/plugins/` 的第一方插件所有。`ForwardPassContext` 暴露 `environment`、可变的 `preTonemapAdditive` 槽、`drawBatchList`、批次/统计/计时等通用服务。`destroy()` 先卸载全部插件，再释放核心资源；`clearColor` 为线性 HDR 清屏色，TonemapPass 做 ACES Filmic + sRGB OETF。Tonemap 暴露 `exposure`；Bloom 的 `enabled / threshold / strength / radius / view` 由 Bloom 插件 API 提供，`spotShadowEnabled / spotShadowManager / skybox / bloom*` 等旧 ForwardRenderer 字段已移除。可选 GPU 计时由 Devtools 插件提供 `enableGpuTiming() / readGpuTiming() / supported`，核心只保留通用 `FrameTimingProfiler` 接口；`renderer.stats`、HDR 资源只读 getters（`hdrColorView / hdrColorTexture / hdrColorFormat / hdrColorWidth / hdrColorHeight`）与 `renderer.pipelineCache / gpuDevice / gpuContext` 继续供插件使用。
- **RenderPass / RenderPassGraph 合约 (`src/renderer/RenderPass.ts`, `RenderPassGraph.ts`, `ForwardPassContext.ts`, `passes/`)**：
  - `RenderPass`：`id`、`label`、`after` / `before` 软依赖、`gpuTimingLabel`、可选 `isActive` 与 `execute(context)`、`dispose()`。
  - `RenderPassGraph`：稳定拓扑排序、未知依赖忽略、重复 id / 循环依赖报错、只执行活跃 Pass、同名 GPU timing 标签累加、`dispose()` 回收 Pass 资源。
  - 核心内置 3 个 Pass：`shadow.directional` → `main` → `tonemap`。参考 App 默认安装的插件额外注册 `shadow.spot`（after directional、before main）与 `bloom`（after main、before tonemap），最终顺序为 `shadow.directional → shadow.spot → main → bloom → tonemap`。
  - 插件宿主：`renderer.installPlugin(plugin)`（返回 API）、`uninstallPlugin(id)`、`getPlugin<TApi>(id)`、`installedPluginIds`；`RendererPlugin` 支持 `install / uninstall`、`onResize`、`requiresShadowCasters`、`prepareFrame` 钩子。通用扩展接口包括 `RenderEnvironment`、`SecondaryShadowFrame`、`FrameTimingProfiler` 与 `preTonemapAdditive`。
  - 公开只读资源：`hdrColorView / hdrColorTexture / hdrColorFormat / hdrColorWidth / hdrColorHeight`；Bloom 结果视图改为 Bloom 插件 API 的 `view`。`registerRenderPass / unregisterRenderPass / passGraph` 仍可用于插入自定义 Pass。
  - 轻量 Pass 图尚未实现 transient RenderTarget 自动分配/别名、资源读写自动推导与跨 Pass 颜色路由；`ForwardRenderer` 仍保留帧准备、UBO、方向光缓存、管线缓存、合批绘制与统计等职责。
- **第一方插件 (`src/plugins/`，Phase 3)**：
  - `bloom/BloomPlugin.ts`：拥有 `BloomPass`（半分辨率亮部提取 + 水平/垂直模糊）与 `BloomRenderPass`；Pass 执行后填充核心的 `preTonemapAdditive` 槽，TonemapPass 在 ACES 前叠加。API：`enabled / threshold / strength / radius / view`；`onResize` 重建内部目标。
  - `shadow-spot/SpotShadowPlugin.ts`：拥有 `SpotShadowMapManager`、缓存状态、`SpotShadowPass` 与 `SecondaryShadowFrame`；API：`enabled / near / far / shadowBias / manager`。核心保留材质中的聚光灯阴影采样契约（Frame UBO 槽与 binding 7/8）。
  - `skybox/SkyboxPlugin.ts`：拥有 `Skybox`、procedural sky 生成、环境贴图与 `renderSkybox`；安装时设置 `renderer.environment`。
  - `devtools/DevtoolsPlugin.ts`：按需创建并拥有 `GpuTimestampProfiler`，通过核心通用 `FrameTimingProfiler` 接入；API：`supported / enableGpuTiming / readGpuTiming`。
  - `installDefaultPlugins(renderer, { skyboxSize })`：参考 App 的默认组合（Bloom + SpotShadow + Devtools + Skybox）；`skyboxSize: null` 跳过 Skybox。Worker 在创建 renderer 后调用它；`renderSettings.ts` 通过 `getPlugin("bloom") / getPlugin("shadow-spot")` 读写设置。
- **轨道相机控制器与浏览器文件接入 (`src/app/controls/OrbitControls.ts`, `src/app/main.ts`)**：
  - 零 DOM 球坐标轨道控制（阻尼旋转、平移、缩放）；`update(dt = 1/60)` 用 `alpha = 1 - exp(-lambda * dt)` 做帧率无关阻尼（`dampingFactor` 是 60Hz 参考比例，`dt` 内部 clamp 到 0.1s），旋转/缩放/平移收敛后不再每帧 `setPosition + lookAt` 标脏相机；构造时若相机已 lookAt 会采用其当前目标，`syncFromCamera()` 仍支持手动 target 反推。四个 demo 的 rAF 循环都传入实际 dt。浏览器端支持文件选择与全窗口拖拽 `.glb`，通过 `Transferable` 零拷贝移交 Worker 热替换并安全回收旧显存；`pointerup` / `pointercancel` / `lostpointercapture` / 窗口失焦都会统一复位拖拽指针，文件读取与发送失败通过轻量 toast 提示。Worker 注册 `error` / `messageerror` 监听，demo worker 通过 `installWorkerErrorReporting()` 把未处理的 Promise rejection 和 `glb-load` 失败以 `{type:"app-error", source, message}` 发到主线程显示 toast（`workerErrorReporting.ts`）。
- **骨骼蒙皮 / 关键帧动画 Demo (`src/demos/SkinsAnimalTest/SkinsAnimalTest.worker.ts`)**：
  - `src/app/main.ts` 的默认入口（`?demo=skins-animal`）。Fox（24 关节，Survey/Walk/Run 三段 LINEAR 动画，按 Run→Walk→Survey 自动循环）与 CesiumMan（19 关节，translation/rotation/scale 通道）由 PBR `vs_skinned` 在 GPU 上做 4 骨骼蒙皮；两者在 Lambert 地面上由方向光与舞台 SpotLight 实时投出蒙皮阴影（阴影 Pass 也读取同一骨骼 storage），并支持 OrbitControls、resize、错误上报与渲染参数面板。
  - 模型来自 Khronos glTF-Sample-Assets：`Fox.glb`（PixelMannen CC0；tomkranis / @AsoboStudio / @scurest CC-BY 4.0）与 `CesiumMan.glb`（Cesium CC-BY 4.0）；本地文件位于 `public/models/`。
- **PBR 贴图接入验证 Demo (`src/demos/pbrTest/pbrTest.worker.ts`)**：
  - 默认 PBR 工厂加载 `DamagedHelmet.glb`（五类贴图全部生效），并展示一排不同金属度 / 粗糙度的 PBR 对照球；通过 `?demo=pbr` 查看。
- **GLTF 舞台聚光灯阴影 Demo (`src/demos/gltTest/gltfTest.worker.ts`)**：
  - 5 个头盔克隆沿 X 轴排列并持续旋转，后上方暖白 `SpotLight` 通过 `SpotShadowMapManager` 投射实时透视阴影；阴影随头盔旋转逐帧更新，可用面板“启用聚光灯阴影”开关与“深度偏移 Bias”实时调整（通过 `?demo=gltf` 查看）。
- **独立 SpotLight 阴影测试 Demo (`src/demos/shadowTest/SpotLitghtShadow.woker.ts`)**：
  - 不加载外部模型：Lambert 地板 + PBR 旋转方块 + Phong 蓝球 / Lambert 绿球 / PBR 后场小方块，由一盏缓慢左右扫动的主聚光灯照明并投射 3×3 PCF 透视阴影，物体持续运动让阴影实时变化；支持 OrbitControls、resize、错误上报与渲染参数面板（通过 `?demo=shadow` 查看；默认入口是 SkinsAnimalTest Demo）。

---

## 🚀 下阶段开发计划 (Roadmap)

### 阶段一：动态骨骼与关键帧动画
- [x] **骨骼蒙皮动画 (`Skeletal Skinning`)**：`Skeleton` + `AnimationMixer` + `GLTFLoader`（skins / animations / JOINTS_0 / WEIGHTS_0）；`SceneBatcher` 的 64B/骨骼 `DynamicStorageBuffer` + ObjectMatrices `skinParams`；Basic/Lambert/Phong/PBR 四份独立 WGSL 的 `vs_skinned` 做 4 骨骼加权蒙皮，蒙皮位置/法线同时接入方向光与聚光灯阴影；`SkinsAnimalTest` Demo 已作为 `src/app/main.ts` 默认入口。

### 阶段二：光影进阶与后处理管线
- [x] **聚光灯实时阴影 (`SpotLight Shadow Mapping`)**：已迁为 `src/plugins/shadow-spot` 第一方插件（`SpotShadowMapManager` + `SpotShadowPlugin` + `SpotShadowPass`），为主聚光灯 `spotLights[0]` 生成 `1024×1024` 透视深度图，三份受光材质使用独立深度图/采样器 3×3 PCF；通过 `SpotShadowPluginApi` 配置 `enabled / near / far / shadowBias / manager`，已接入渲染参数面板及 `gltfTest` / `shadowTest` Demo。
- [x] **HDR 泛光后处理 (`Bloom Post-Processing`)**：已迁为 `src/plugins/bloom` 第一方插件，包含 `BloomPass`、`BloomRenderPass` 与独立 bloom shaders；参考 App 默认安装，通过 `BloomPluginApi` 配置 `enabled / threshold / strength / radius`，Tonemap 通过核心通用 `preTonemapAdditive` 槽叠加。

### 阶段三：GPU 通用计算与特效
- [ ] **GPU 计算着色器 (`Compute Shader`) 粒子系统**：利用可读写 `DynamicStorageBuffer` 编写 `@compute` 计算管线，实现零 CPU 干预的万级物理粒子特效。
