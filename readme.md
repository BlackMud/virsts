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
- 交互：左键拖拽旋转、右键拖拽平移、滚轮缩放；右上角按钮或直接拖入 `.glb` 可热替换模型

---

## 🏗️ 整体架构概览

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ 浏览器交互接入层 (src/controls/ & src/main.ts)                              │
│  - 浏览器入口：文件选择 / 全窗口拖拽 .glb，Transferable 零拷贝热替换         │
│  - OrbitControls：零 DOM 球坐标轨道控制、阻尼惯性、缩放与屏幕空间平移       │
├────────────────────────────────────────────────────────────────────────────┤
│ 第 3 层：模块化前向渲染调度层 (src/renderer/)                               │
│  - ForwardRenderer：三阶段 Pass 编排、全局多光源与 IBL 环境贴图同步         │
│  - ShadowMapManager：平行光正交相机追踪、2048×2048 深度贴图与 ShadowPass    │
│  - SceneBatcher：视锥体剔除、自动实例化合批与法线逆转置矩阵版本缓存         │
├────────────────────────────────────────────────────────────────────────────┤
│ 第 2 层：场景图、PBR 材质与资产层 (src/scene/, src/shaders/, src/loader/)   │
│  - Node3D & Mesh：双层脏矩阵缓存 (local/worldDirty) 与去重资源释放 dispose()│
│  - Camera & Frustum：透视/正交相机与 WebGPU [0, 1] 六平面视锥体剔除器       │
│  - Geometry & BoundingBox：SoA 顶点管理、AABB 缓存与一键自动居中归一化       │
│  - Material & Shaders：独立 .wgsl 着色器、PBR + IBL 环境反射/Phong/Lambert  │
│  - Skybox：全屏逆投影立方体天空盒与多级 Mipmap 程序化大气生成               │
│  - Light：平行光 (Directional)、动态点光源 (Point) 与聚光灯 (Spot)           │
│  - GLTFLoader：二进制 .glb 解析、完整 PBR 贴图提取与双缓冲热替换            │
├────────────────────────────────────────────────────────────────────────────┤
│ 第 1 层：底层硬件抽象层 RHI (src/core/)                                     │
│  - GPUContext：设备初始化、Canvas 自适应与深度缓冲管理                      │
│  - buffer/：统一接口的静态缓冲与 2 倍自动扩容、队列围栏延迟回收动态缓冲     │
│  - Texture：纹理视图切片、全局采样器缓存池与 GPU 全屏 Mipmap 生成器         │
│  - PipelineCache：着色器模块与纯深度/颜色渲染管线哈希缓存池                 │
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
│  • @binding(0) UniformBuffer (192 Bytes / 48 floats):                        │
│      - [0..15]  viewProj (mat4x4<f32>): 主相机视图投影矩阵                    │
│      - [16..31] lightViewProj (mat4x4<f32>): 平行光阴影相机视图投影矩阵        │
│      - [32..35] cameraPos (xyz) + pointLightCount (w)                        │
│      - [36..39] dirLightDirection (xyz) + dirLightIntensity (w)              │
│      - [40..43] dirLightColor (rgb) + ambientIntensity (w)                   │
│      - [44..47] spotLightCount (x) + shadowEnabled (y) + 保留 (zw)           │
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
├──────────────────────────────────────────────────────────────────────────────┤
│ @group(1) ：【材质资源频段】— 仅在切换不同材质实例时重新绑定（支持状态去重）   │
│  ▶ 标准材质布局 (Basic / Lambert / Phong):                                   │
│    • @binding(0) UniformBuffer (16B 或 32B): baseColor + specularParams      │
│    • @binding(1) GPUSampler: 双线性/Mipmap 纹理采样器 (全局缓存池复用)        │
│    • @binding(2) GPUTextureView: baseMap 基础色贴图 (无贴图时用 1×1 纯白兜底) │
│  ▶ 物理渲染材质布局 (PBRMaterial):                                           │
│    • @binding(0) UniformBuffer (48B): baseColor + pbrFactors + emissiveFactor│
│    • @binding(1) GPUSampler: 纹理采样器                                      │
│    • @binding(2) GPUTextureView: baseMap (基础反照率贴图)                     │
│    • @binding(3) GPUTextureView: metallicRoughnessMap (G:粗糙度, B:金属度)    │
│    • @binding(4) GPUTextureView: normalMap (默认 1×1 平坦法线 128,128,255)    │
│    • @binding(5) GPUTextureView: emissiveMap (自发光贴图)                     │
├──────────────────────────────────────────────────────────────────────────────┤
│ @group(2) ：【物体实例变换频段】— 每帧合批上传 1 次，按 instanceIdx 索引读取   │
│  • @binding(0) DynamicStorageBuffer (128 Bytes / 物体):                      │
│      - [0..15]  model (mat4x4<f32>, 64B): 物体世界变换矩阵                    │
│      - [16..31] normalMatrix (mat4x4<f32>, 64B): 模型矩阵逆转置矩阵           │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 二、 底层 GPU 资源分类明细

### 1. 缓冲区资源 (`src/core/buffer/`)

| 封装类 | WebGPU 标志 (`GPUBufferUsage`) | 容量与扩容策略 | 对齐要求 | 典型用途 |
| :--- | :--- | :--- | :--- | :--- |
| **`VertexBuffer`** | `VERTEX \| COPY_DST` | 静态固定大小 | 4 字节对齐 | SoA 独立存储顶点位置、法线、UV |
| **`IndexBuffer`** | `INDEX \| COPY_DST` | 静态固定大小 | 4 字节对齐 | 存储 `uint16` / `uint32` 三角形索引 |
| **`UniformBuffer`** | `UNIFORM \| COPY_DST` | 静态固定大小 | 16 字节对齐 | 相机/全局光照 UBO、单个材质参数 UBO |
| **`DynamicStorageBuffer`** | `STORAGE \| COPY_DST` | **2 倍自动扩容** + 脏切片局部上传 | 紧致 4 字节 | 物体矩阵数组、动态点光源数组、动态聚光灯数组 |
| **`DynamicUniformBuffer`** | `UNIFORM \| COPY_DST` | **2 倍自动扩容** + 动态偏移 | 256 字节对齐 | 预留用于动态独立 UBO 块切片 |
| **`DynamicVertexBuffer`** | `VERTEX \| COPY_DST` | **2 倍自动扩容** + 脏切片上传 | 4 字节对齐 | 预留用于动态粒子或实时变形网格 |

---

### 2. 纹理与深度缓冲资源 (`src/core/GPUContext.ts` & `Texture.ts`)

| 资源名称 | 纹理格式 (`GPUTextureFormat`) | 用途标志 (`GPUTextureUsage`) | 尺寸规格 | 所属阶段与作用 |
| :--- | :--- | :--- | :--- | :--- |
| **主屏幕颜色缓冲** | `navigator.gpu.getPreferredCanvasFormat()` | `RENDER_ATTACHMENT` | 与 Canvas 等大 | 最终呈现在屏幕上的渲染目标 |
| **主屏幕深度缓冲** | `depth24plus` | `RENDER_ATTACHMENT` | 与 Canvas 等大 | 主渲染通道的前后遮挡测试（Early-Z） |
| **阴影深度贴图** | `depth32float` | `RENDER_ATTACHMENT \| TEXTURE_BINDING` | `2048 × 2048` | Pass 1 写入太阳视角深度，Pass 2 采样对比阴影 |
| **模型与程序化贴图** | `rgba8unorm` | `TEXTURE_BINDING \| COPY_DST \| RENDER_ATTACHMENT` | 视资产而定 | 表面颜色、金属粗糙度、法线、自发光贴图（支持 GPU 全屏 Mipmap 生成） |
| **1×1 兜底纯色纹理** | `rgba8unorm` | `TEXTURE_BINDING \| COPY_DST` | `1 × 1` | 无贴图时的纯白 `(255,255,255,255)` 或平坦法线 `(128,128,255,255)` 占位 |

---

### 3. 双渲染通道（Multi-Pass）资源绑定映射表

每帧渲染时，`ForwardRenderer` 依次编码执行两个独立的渲染通道，最大程度复用已上传的缓冲区：

| 渲染通道 | 颜色附件 | 深度附件 | `@group(0)` 绑定 | `@group(1)` 绑定 | `@group(2)` 绑定 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Pass 1: `ShadowPass`** | 无 (`[]`) | `shadowDepthView` (`depth32float`) | `shadowLightUBO` (64B `lightViewProj`) | 直接复用 `modelStorage` (128B/物体) | 未使用 |
| **Pass 2: `MainPass`** | `currentColorView` | `gpu.depthTextureView` (`depth24plus`) | `frameUBO` + `pointLightStorage` + `shadowDepthView` + `shadowSampler` + `spotLightStorage` | 当前合批材质的 `BindGroup` | `modelStorage` (128B/物体) |

---

## 三、 显存生命周期与防泄漏管理机制

为避免 WebGPU 底层显存泄漏或 GPU 指令队列读写竞态冲突，引擎建立了严格的生命周期规则：

1. **动态缓冲扩容的队列围栏安全回收 (`DynamicBufferBase`)**：
   * 当 `DynamicStorageBuffer` 容量不足触发 2 倍扩容（`allocateStorage`）时，新缓冲立即替换并重建 `BindGroup`；旧缓冲不会立刻同步销毁，而是挂载到 `device.queue.onSubmittedWorkDone()` 回调中，**等待上一帧已提交的 GPU 指令全部执行完毕后再安全调用 `.destroy()`**。
2. **场景树多态去重清理 (`Node3D.dispose()`)**：
   * 切换或销毁场景时，通过 `Node3D.dispose()` 深度遍历整棵子树，利用 `Set` 登记表对跨模型共享的 `Geometry`（顶点与索引缓冲）和 `Material`（材质 UBO 与兜底纹理）进行**引用去重**，确保每个显存对象仅被销毁一次。
3. **全局只读资源池跨场景常驻复用**：
   * 编译后的 `GPUShaderModule`、`GPURenderPipeline`（保存在 `PipelineCache` 中）、`GPUBindGroupLayout`（保存在 `WeakMap` 中）以及 `GPUSampler`（保存在 `Texture2D` 采样器缓存池中）在引擎生命周期内常驻复用，消除运行时重复编译与创建开销。


---

## ✅ 已完成的核心功能与进展

### 1. 第一层：底层硬件抽象层 (`src/core/`)
- **上下文与画布管理 (`GPUContext.ts`)**：封装 `navigator.gpu` 适配器与设备获取、`OffscreenCanvas` 上下文配置，以及随窗口尺寸自动重建的 `depth24plus` 深度缓冲视图。
- **统一缓冲架构 (`src/core/buffer/`)**：
  - 定义 `IGPUBuffer`、`IVertexBuffer`、`IIndexBuffer` 统一接口契约。
  - **静态缓冲**：实现 `GPUBufferWrapper`、`VertexBuffer`、`IndexBuffer`（自动识别 `uint16`/`uint32`）和 `UniformBuffer`。
  - **动态自动扩容缓冲**：抽取抽象基类 `DynamicBufferBase`，统一实现 **2 倍自动扩容**、旧数据无缝迁移与**脏切片局部上传**，并结合 `device.queue.onSubmittedWorkDone()` 实现**异步队列围栏延迟销毁旧显存**；派生出 `DynamicUniformBuffer`、`DynamicStorageBuffer` 和 `DynamicVertexBuffer`。
- **纹理与硬件加速 Mipmap (`Texture.ts`)**：
  - 封装 `Texture2D`，内置 `GPUSampler` 全局缓存池避免重复创建。
  - 实现基于全屏大三角形降采样的 `MipmapGenerator`，支持在 Web Worker 中自动生成多级渐远纹理金字塔，并提供 1×1 兜底纯色纹理生成。
- **渲染管线缓存池 (`PipelineCache.ts`)**：按着色器源码与管线状态哈希复用 `GPUShaderModule` 与 `GPURenderPipeline`，同时支持标准颜色管线与纯深度渲染管线（Depth-Only Pipeline）。

### 2. 第二层：场景图、PBR+IBL 材质、天空盒与空间裁剪 (`src/scene/`, `src/shaders/` & `src/loader/`)
- **3D 空间节点与双层脏矩阵缓存 (`Node3D.ts`)**：
  - 支持位移、旋转（`Y -> X -> Z` 欧拉角）、缩放及多层级父子嵌套。
  - 引入 **`localDirty` 与 `worldDirty` 双层脏标记及剪枝传播**，静止物体每帧零矩阵乘法；内置 `worldMatrixVersion` 版本递增器供下游缓存识别变换状态。
  - 内置多态虚方法钩子 `dispose()`，支持跨层级共享几何体与材质的去重显存清理（零循环引用）。
  - `visible` 支持层级继承：`traverseVisible()` 遇到 `visible=false` 的节点即剪掉整棵子树，隐藏父节点后其所有后代不参与主通道合批与阴影；普通 `traverse()` 仍遍历全部节点供包围盒 / clone / dispose 使用。
- **双模式投影相机与视锥体 (`Camera.ts` & `Frustum.ts`)**：
  - **`PerspectiveCamera` & `OrthographicCamera`**：支持 `lookAt` 目标追踪与纯逆矩阵自由漫游，适配 WebGPU `[0, 1]` 深度范围。
  - **`Frustum`**：实现 Gribb-Hartmann 六平面提取算法（精准适配 WebGPU 近平面 `Z >= 0`），提供基于 AABB 投影半径的 zero-GC 视锥体相交检测 (`intersectsBox`)。
- **多槽位几何体与包围盒 (`Geometry.ts` & `BoundingBox.ts`)**：
  - 采用 SoA（分缓冲存储）模式，自动映射标准着色器端口（`position`、`normal`、`uv`），惰性计算并缓存局部空间 AABB 包围盒 (`boundingBox`)。
  - 动态形变可调用 `updateAttribute(name, data)` 原地写入 GPU 缓冲：数据字节数必须与现有缓冲一致；仅更新 `position` 会同步 CPU 侧位置数据并失效 AABB 缓存，其它属性更新不再误清包围盒。
  - 实现轴对齐包围盒 `Box3`，支持计算多层级模型的精确几何中心与三轴跨度，并提供 `fitModelToSize` 一键居中并归一化缩放外部模型。
- **面向对象材质体系与独立 WGSL 着色器 (`Material.ts` & `src/shaders/*.wgsl`)**：
  - 采用模板方法模式抽象出 `Material` 基类，统一封装颜色、贴图、UBO/BindGroup 缓存与资源销毁；采用 `uniformDirty` / `bindGroupDirty` 分级脏标记（改颜色 / 标量只重传 UBO，换贴图才重建绑定组）；着色器全部抽离为独立原生 `.wgsl` 文件并通过 Vite `?raw` 静态导入（零 `#include` 预处理，VS Code 原生零红线提示）。
  - 实现 **`BasicMaterial`**（无光照）、**`LambertMaterial`**（漫反射）、**`PhongMaterial`**（Blinn-Phong 高光）以及 **`PBRMaterial`**（Cook-Torrance 微表面物理渲染，支持 GGX 法线分布、Smith 几何遮蔽、Schlick 菲涅尔反射、偏导数免切线法线凹凸贴图 `normalMap`、金属粗糙度贴图、自发光贴图、遮蔽贴图 `occlusionMap`、**基于天空盒 Mipmap 的 IBL 真实环境漫反射与镜面反射**以及 ACES Filmic 色调映射）。
  - `PBRMaterial` 的 `metallic` / `roughness` / `normalScale` / `occlusionStrength` / `emissiveColor` 支持运行期直接赋值（自动标记 UBO 脏），并提供 `setMetallic` / `setRoughness` / `setNormalScale` / `setOcclusionStrength` / `setEmissiveColor` 链式 setter；`normalMap` / `metallicRoughnessMap` / `emissiveMap` / `occlusionMap` 可读写，变更后自动重建绑定组。
  - 全面接入**法线逆转置矩阵 (`NormalMatrix`)** 与统一控制流 **3×3 PCF 软阴影采样 (`calcShadow`)**。
- **360° 立方体天空盒 (`Skybox.ts` & `src/shaders/skybox.wgsl`)**：
  - 采用零 `VertexBuffer` 全屏大三角形 + 剥离平移的逆视图投影矩阵，输出深度 `1.0` 配合 `less-equal` 深度测试实现 Early-Z 零算力浪费渲染；支持 6 图加载与带多级模糊 Mipmap 的程序化大气生成。
- **多类型光源与模型加载 (`Light.ts` & `GLTFLoader.ts`)**：
  - 支持 `DirectionalLight`（平行光）、`PointLight`（点光源）与 `SpotLight`（内外张角聚光灯）。
  - 零依赖解析 `.glb` 二进制文件，还原节点树、几何体及完整 PBR 贴图集（`baseColor` / `metallicRoughness` / `normal` / `emissive` / `occlusion` 五类贴图与 `metallic` / `roughness` / `normalScale` / `emissiveFactor` / `occlusionStrength` 因子）；非 Unlit 材质默认由 `PBRMaterial` 渲染，贴图仅在被材质引用时按需解码上传。节点同时支持 `translation/rotation/scale` 与 `node.matrix`：matrix 会分解为 TRS（含负行列式镜像符号处理与零缩放退化保护），旋转经四元数转换为 YXZ 欧拉角写回 `Node3D`。Accessor 按 `componentType`（BYTE / UNSIGNED_BYTE / SHORT / UNSIGNED_SHORT / UNSIGNED_INT / FLOAT）读取，支持 `normalized` 归一化、interleaved `byteStride` 与 `sparse` 覆盖。

### 3. 第三层：模块化前向渲染调度与交互 (`src/renderer/`, `src/controls/`)
- **三模块解耦渲染管线 (`src/renderer/`)**：
  - **`SceneBatcher.ts`**：集成 **Arvo 18 次乘法快速世界包围盒变换**与主相机 **视锥体剔除（自动统计 `culledCount`）**；按 `(Material, Geometry)` 自动硬件实例化合批（Auto-Instancing）；基于 `worldMatrixVersion` 缓存逆转置法线矩阵，静止物体彻底跳过 `mat4.invert` 求逆运算。
  - **`ShadowMapManager.ts`**：独立管理平行光阴影正交相机追踪（`target`）、`2048×2048` `depth32float` 深度纹理、硬件比较采样器与正面剔除（`cullMode: "front"`）`ShadowPass` 录制。
  - **`ForwardRenderer.ts`**：精简总调度器，同步全局相机/光源数据与 `envMap` 立方体反射贴图（含 1×1×6 中性环境兜底），按序编排 `ShadowPass -> 不透明物体合批 -> Skybox 天空盒 -> 半透明物体合批`。
- **轨道相机控制器与浏览器文件接入 (`OrbitControls.ts`, `src/main.ts`)**：
  - 零 DOM 球坐标轨道控制（阻尼旋转、平移、缩放）；浏览器端支持文件选择与全窗口拖拽 `.glb`，通过 `Transferable` 零拷贝移交 Worker 热替换并安全回收旧显存。
- **PBR 贴图接入验证 Demo (`src/demo/pbrTest/pbrTest.worker.ts`)**：
  - 默认 PBR 工厂加载 `DamagedHelmet.glb`（五类贴图全部生效），并展示一排不同金属度 / 粗糙度的 PBR 对照球；`src/main.ts` 当前入口指向该 Demo。

---

## 🚀 下阶段开发计划 (Roadmap)

### 阶段一：动态骨骼与关键帧动画
- [ ] **骨骼蒙皮动画 (`Skeletal Skinning`)**：解析 `.glb` 中的 `skins`（关节节点列表与逆绑定矩阵 `inverseBindMatrices`）与 `animations` 关键帧通道数据，通过 `DynamicStorageBuffer` 上传骨骼矩阵数组，在顶点着色器中实现 4 骨骼权重加权蒙皮，驱动角色模型跑跳动作。

### 阶段二：光影进阶与后处理管线
- [ ] **聚光灯实时阴影 (`SpotLight Shadow Mapping`)**：在 `ShadowMapManager` 中扩展透视投影深度通道，支持主聚光灯投射动态透视阴影。
- [ ] **HDR 泛光后处理 (`Bloom Post-Processing`)**：引入离屏 HDR 颜色缓冲（`rgba16float`），对头盔自发光灯条与高光部分提取高斯模糊泛光，构建后处理渲染通道链。

### 阶段三：GPU 通用计算与特效
- [ ] **GPU 计算着色器 (`Compute Shader`) 粒子系统**：利用可读写 `DynamicStorageBuffer` 编写 `@compute` 计算管线，实现零 CPU 干预的万级物理粒子特效。
