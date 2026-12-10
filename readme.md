# WebGPU 3D 渲染引擎 (WebGPU 3D Engine)

一个基于现代 WebGPU 与 TypeScript 从零构建的轻量化、高性能 3D 渲染引擎。项目采用**“底层硬件抽象 -> 中层场景图 -> 上层渲染调度”**的三层解耦架构，全核心代码实现 **100% 零 DOM 依赖**，原生支持基于 `OffscreenCanvas` 的 Web Worker 离屏多线程渲染。

---

## 🏗️ 整体架构概览

```text
┌───────────────────────────────────────────────────────────┐
│ 第 3 层：渲染调度与交互层 (src/renderer/ & src/controls/)  │
│  - ForwardRenderer：双通道阴影、自动实例化合批、三频资源绑定│
│  - OrbitControls：球坐标轨道控制、阻尼惯性、缩放与屏幕平移 │
├───────────────────────────────────────────────────────────┤
│ 第 2 层：场景图、材质与资产层 (src/scene/, src/shaders/)   │
│  - Node3D：局部变换 (T * R * S)、世界矩阵级联与递归资源释放 │
│  - Camera：透视相机 (Perspective) 与正交相机 (Orthographic)│
│  - Geometry & BoundingBox：SoA 顶点管理与 AABB 自动归一化 │
│  - Material & Shaders：独立 .wgsl 着色器与 PBR/Phong/Lambert│
│  - Light：平行光 (Directional)、点光源 (Point) 与聚光灯 (Spot)│
│  - GLTFLoader：二进制 .glb 解析、PBR 贴图提取与自定义钩子  │
├───────────────────────────────────────────────────────────┤
│ 第 1 层：底层硬件抽象层 RHI (src/core/)                    │
│  - GPUContext：设备初始化、Canvas 自适应与深度缓冲管理     │
│  - buffer/：统一接口的静态缓冲与 2 倍自动扩容延迟回收缓冲  │
│  - Texture：纹理视图切片、采样器缓存与 GPU 全屏 Mipmap     │
│  - PipelineCache：着色器模块与纯深度/颜色渲染管线缓存池    │
└───────────────────────────────────────────────────────────┘
```

---

## ✅ 已完成的核心功能与进展

### 1. 第一层：底层硬件抽象层 (`src/core/`)
- **上下文与画布管理 (`GPUContext.ts`)**：封装 `navigator.gpu` 适配器与设备获取、`OffscreenCanvas` 上下文配置，以及随窗口尺寸自动重建的 `depth24plus` 深度缓冲视图。
- **统一缓冲架构 (`src/core/buffer/`)**：
  - 定义 `IGPUBuffer`、`IVertexBuffer`、`IIndexBuffer` 统一接口契约。
  - **静态缓冲**：实现 `GPUBufferWrapper`、`VertexBuffer`、`IndexBuffer`（自动识别 `uint16`/`uint32`）和 `UniformBuffer`。
  - **动态自动扩容缓冲**：抽取抽象基类 `DynamicBufferBase`，实现 **2 倍自动扩容**、旧数据无缝迁移与**脏切片局部上传**，并结合 `device.queue.onSubmittedWorkDone()` 实现**异步队列围栏延迟销毁旧显存**；派生出 `DynamicUniformBuffer`、`DynamicStorageBuffer` 和 `DynamicVertexBuffer`。
- **纹理与硬件加速 Mipmap (`Texture.ts`)**：
  - 封装 `Texture2D`，内置 `GPUSampler` 全局缓存池避免重复创建。
  - 实现基于全屏大三角形降采样的 `MipmapGenerator`，支持在 Web Worker 中自动生成多级渐远纹理金字塔，并提供 1×1 兜底纯色纹理生成。
- **渲染管线缓存池 (`PipelineCache.ts`)**：按着色器源码与管线状态哈希复用 `GPUShaderModule` 与 `GPURenderPipeline`，同时支持标准颜色管线与纯深度渲染管线（Depth-Only Pipeline）。

### 2. 第二层：场景图、PBR 材质与多光源系统 (`src/scene/`, `src/shaders/` & `src/loader/`)
- **3D 空间节点与资源生命周期 (`Node3D.ts`)**：支持位移、旋转（`Y -> X -> Z` 欧拉角）、缩放及多层级父子嵌套，深度优先遍历自动计算 `worldMatrix`；内置多态虚方法钩子 `dispose()`，支持跨层级共享几何体与材质的去重显存清理（零循环引用）。
- **双模式投影相机 (`Camera.ts`)**：
  - **`PerspectiveCamera`**：支持 `lookAt` 目标追踪与纯逆矩阵自由漫游模式。
  - **`OrthographicCamera`**：正交平行投影相机，原生适配 WebGPU `` 深度范围，为平行光阴影与 2D 投影提供数学支撑。
- **多槽位几何体与包围盒 (`Geometry.ts` & `BoundingBox.ts`)**：
  - 采用 SoA（分缓冲存储）模式，自动映射标准着色器端口（`position`、`normal`、`uv`），内置 `createBox`、`createPlane`、`createSphere` 工厂方法。
  - 实现轴对齐包围盒 `Box3`，支持计算多层级模型的精确几何中心与三轴跨度，并提供 `fitModelToSize` 一键居中并归一化缩放外部模型。
- **面向对象材质体系与独立 WGSL 着色器 (`Material.ts` & `src/shaders/*.wgsl`)**：
  - 采用模板方法模式抽象出 `Material` 基类，统一封装颜色、贴图、UBO/BindGroup 缓存与资源销毁；着色器全部抽离为独立原生 `.wgsl` 文件并通过 Vite `?raw` 静态导入。
  - 实现 **`BasicMaterial`**（无光照）、**`LambertMaterial`**（漫反射）、**`PhongMaterial`**（Blinn-Phong 高光）以及 **`PBRMaterial`**（基于 Cook-Torrance 微表面模型的物理渲染，支持 GGX 法线分布、Smith 几何遮蔽、Schlick 菲涅尔反射、偏导数免切线法线凹凸贴图 `normalMap`、金属粗糙度贴图、自发光贴图与 ACES Filmic 色调映射）。
  - 全面接入**法线逆转置矩阵 (`NormalMatrix`)** 与统一控制流 **3×3 PCF 软阴影采样 (`calcShadow`)**。
- **多类型光源系统 (`Light.ts`)**：
  - **`DirectionalLight`**：全局平行光，支持实时投影追踪。
  - **`PointLight`**：带二次多项式距离衰减的动态点光源。
  - **`SpotLight`**：支持照射方向、`lookAt` 目标瞄准、内外圆锥张角与 `smoothstep` 边缘柔化过渡的聚光灯。
- **二进制模型加载器 (`GLTFLoader.ts`)**：零外部依赖解析 `.glb` 文件的 JSON 描述块与 BIN 二进制流，自动还原 `Node3D` 节点树、多图元几何体及完整 PBR 贴图集（BaseColor、MetallicRoughness、Normal、Emissive），支持自动材质分发与 `GLTFMaterialFactory` 自定义覆盖钩子。

### 3. 第三层：合批前向渲染调度与相机交互 (`src/renderer/` & `src/controls/`)
- **自动合批双通道前向渲染器 (`ForwardRenderer.ts`)**：
  - **自动硬件实例化合批 (Auto-Instancing)**：每帧按 `(Material, Geometry)` 自动分组归类并连续紧凑写入物体矩阵缓冲，在 `ShadowPass` 和主渲染通道中将共享相同模型的物体合并为单条实例化 Draw Call，大幅降低 CPU 提交开销。
  - **Pass 1 (`ShadowPass`)**：支持动态追踪目标 (`shadowCameraTarget`) 的 `2048×2048` `depth32float` 深度渲染通道，结合正面剔除 (`cullMode: "front"`) 消除阴影粉刺。
  - **Pass 2 (主渲染通道)**：采用“全局相机/阴影/平行光 `UniformBuffer` + 动态多点光源 `StorageBuffer` + 动态多聚光灯 `StorageBuffer` + 阴影深度采样器 (`@group(0)`) + 材质 (`@group(1)`) + 实例化物体变换与法线矩阵 (`@group(2)`)”的三频内存架构，渲染循环内零临时对象分配。
- **轨道相机控制器 (`OrbitControls.ts`)**：零 DOM 依赖的球坐标数学控制器，完整支持**鼠标左键 360° 旋转、右键屏幕空间平移（Pan）、滚轮缩放（Zoom）及丝滑阻尼缓动惯性**。

---

## 🚀 下阶段开发计划 (Roadmap)

### 阶段一：环境氛围与光影进阶
- [ ] **立方体天空盒 (`CubeMap Skybox`)**：利用 `GPUTextureView` 的 `"cube"` 维度与全屏逆投影大三角形构建 360° 环境天空背景，并为 `PBRMaterial` 提供基于环境的镜面反射（IBL）。
- [ ] **聚光灯实时阴影 (`SpotLight Shadow Mapping`)**：为聚光灯引入透视投影深度通道，支持探照灯与手电筒投射动态透视阴影。
- [ ] **体积光束 / 丁达尔效应 (`Volumetric Lighting`)**：实现渐变透明光锥材质或基于 `ShadowMap` 的光线步进（Ray Marching）体积雾散射效果。

### 阶段二：动画系统与跨平台兼容
- [ ] **骨骼蒙皮动画 (`Skeletal Skinning`)**：解析 `.glb` 中的 `skins`（逆绑定矩阵）与 `animations` 关键帧数据，通过 `DynamicStorageBuffer` 上传骨骼矩阵数组，驱动真实角色模型跑跳动作。
- [ ] **浏览器兼容性降级策略**：在入口层增加 WebGPU 与 `OffscreenCanvas` 能力探测，实现“优先 Web Worker 离屏多线程渲染 + 不支持环境（如部分 Safari/Firefox）自动降级主线程渲染”的全平台兼容。

### 阶段三：大规模场景性能优化
- [ ] **视锥体剔除 (`Frustum Culling`) 与脏矩阵缓存**：结合已实现的 `Box3` 包围盒提取视锥体六平面检测，跳过屏幕外物体绘制；为 `Node3D` 添加 `isDirty` 缓存避免静止物体每帧重复矩阵运算。
- [ ] **GPU 计算着色器 (`Compute Shader`) 粒子系统**：利用可读写 `DynamicStorageBuffer` 编写计算管线，实现零 CPU 干预的万级粒子特效。
