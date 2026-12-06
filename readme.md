# 自研 WebGPU 3D 渲染引擎 (WebGPU 3D Engine)

一个基于现代 WebGPU 与 TypeScript 从零构建的轻量化、高性能 3D 渲染引擎。项目采用**“底层硬件抽象 -> 中层场景图 -> 上层渲染调度”**的三层解耦架构，全核心代码实现 **100% 零 DOM 依赖**，原生支持基于 `OffscreenCanvas` 的 Web Worker 离屏多线程渲染。

---

## 🏗️ 整体架构概览

```text
┌───────────────────────────────────────────────────────────┐
│ 第 3 层：渲染调度与交互层 (src/renderer/ & src/controls/)  │
│  - ForwardRenderer：场景树遍历、材质状态去重、三频资源绑定 │
│  - OrbitControls：球坐标轨道控制、阻尼惯性、缩放与屏幕平移 │
├───────────────────────────────────────────────────────────┤
│ 第 2 层：场景图与资源加载层 (src/scene/ & src/loader/)     │
│  - Node3D：局部变换 (T * R * S) 与父子世界矩阵级联         │
│  - PerspectiveCamera：视图矩阵 (逆矩阵 / lookAt) 与投影矩阵│
│  - Geometry：SoA 多槽位顶点属性管理与内置基础几何体生成器  │
│  - Material & Mesh：多光源光照材质体系与可渲染实体         │
│  - Light：平行光 (DirectionalLight) 与动态点光源 (PointLight)│
│  - GLTFLoader：二进制 .glb 模型与内嵌贴图解析器            │
├───────────────────────────────────────────────────────────┤
│ 第 1 层：底层硬件抽象层 RHI (src/core/)                    │
│  - GPUContext：设备初始化、Canvas 自适应与深度缓冲管理     │
│  - buffer/：统一接口的静态缓冲与 2 倍自动扩容动态缓冲      │
│  - Texture：纹理视图切片、采样器缓存与 GPU 全屏 Mipmap     │
│  - PipelineCache：着色器模块与渲染管线哈希缓存池           │
└───────────────────────────────────────────────────────────┘
```

---

## ✅ 已完成的核心功能与进展

### 1. 第一层：底层硬件抽象层 (`src/core/`)
- **上下文与画布管理 (`GPUContext.ts`)**：封装 `navigator.gpu` 适配器与设备获取、`OffscreenCanvas` 上下文配置，以及随窗口尺寸自动重建的 `depth24plus` 深度缓冲视图。
- **统一缓冲架构 (`src/core/buffer/`)**：
  - 定义 `IGPUBuffer`、`IVertexBuffer`、`IIndexBuffer` 统一接口契约。
  - **静态缓冲**：实现 `GPUBufferWrapper`、`VertexBuffer`、`IndexBuffer`（自动识别 `uint16`/`uint32`）和 `UniformBuffer`。
  - **动态自动扩容缓冲**：抽取抽象基类 `DynamicBufferBase`，统一实现 **2 倍自动扩容**、旧数据无缝迁移与**脏切片局部上传**，派生出 `DynamicUniformBuffer`（自动 256 字节对齐）、`DynamicStorageBuffer`（紧凑 4 字节对齐）和 `DynamicVertexBuffer`。
- **纹理与硬件加速 Mipmap (`Texture.ts`)**：
  - 封装 `Texture2D`，内置 `GPUSampler` 全局缓存池避免重复创建。
  - 实现基于全屏大三角形降采样的 `MipmapGenerator`，支持在 Web Worker 中自动生成多级渐远纹理金字塔，并提供 1×1 兜底纯色纹理生成。
- **管线与着色器缓存池 (`PipelineCache.ts`)**：按着色器源码与关键渲染管线状态哈希复用 `GPUShaderModule` 与 `GPURenderPipeline`，消除渲染循环内的管线编译开销。

### 2. 第二层：场景图、光照与模型加载 (`src/scene/` & `src/loader/`)
- **3D 空间节点 (`Node3D.ts`)**：支持位移、旋转（`Y -> X -> Z` 欧拉角）、缩放及多层级父子嵌套，通过深度优先遍历自动计算 `worldMatrix = parent.worldMatrix * localMatrix`。
- **透视投影相机 (`Camera.ts`)**：继承自 `Node3D`，支持 `lookAt` 目标追踪模式与纯逆矩阵自由漫游模式，自动生成 `viewProjectionMatrix`。
- **多槽位几何体 (`Geometry.ts`)**：采用 SoA（分缓冲存储）模式，自动映射标准着色器端口（`position -> @location(0)`、`normal -> @location(1)`、`uv -> @location(2)`），支持局部动态更新，内置 `createBox`、`createPlane`、`createSphere`（经纬度平滑法线球体）工厂方法。
- **多光源材质与光照体系 (`Material.ts` & `Light.ts`)**：
  - 实现 `DirectionalLight`（平行光）与 `PointLight`（点光源）数据抽象。
  - 封装 `BasicMaterial`（无光照基础材质）、`LambertMaterial`（漫反射材质）以及 **`PhongMaterial`（支持平行光 + 动态多点光源数组 + Blinn-Phong 镜面高光反射）**。
- **二进制模型加载器 (`GLTFLoader.ts`)**：零外部依赖解析 `.glb` 文件的 JSON 描述块与 BIN 二进制流，自动还原 `Node3D` 节点树、多图元几何体及内嵌贴图。

### 3. 第三层：前向渲染调度与相机交互 (`src/renderer/` & `src/controls/`)
- **高性能前向渲染器 (`ForwardRenderer.ts`)**：
  - 采用**“相机与全局平行光放 `UniformBuffer` (`@group(0)`) + 动态多点光源放 `DynamicStorageBuffer` (`@group(0)`) + 材质放 `@group(1)` + 所有物体模型矩阵放 `DynamicStorageBuffer` (`@group(2)`)”**的三频内存分配策略。
  - 缓存 `GPUPipelineLayout`，渲染循环内实现零临时对象分配与状态切换去重，支持不透明与半透明物体分类渲染。
- **轨道相机控制器 (`OrbitControls.ts`)**：零 DOM 依赖的球坐标数学控制器，完整支持**鼠标左键 360° 旋转、右键屏幕空间平移（Pan）、滚轮缩放（Zoom）及丝滑阻尼缓动惯性**。

---

## 🚀 下阶段开发计划 (Roadmap)

### 阶段一：几何与光照细节完善
- [ ] **法线矩阵修正 (`NormalMatrix`)**：引入模型矩阵左上角 3×3 的逆转置矩阵变换法线，修复物体在非均匀缩放（如压扁拉伸）时法线方向偏移导致的假光照问题。
- [ ] **外部 `.glb` 模型综合场景实战**：使用 `GLTFLoader` 加载高精度复杂 3D 模型到多光源高光场景中，验证多图元与复杂贴图渲染效果。
- [ ] **浏览器兼容性降级策略**：在入口层增加能力探测，实现“优先 Web Worker 离屏渲染 + 不支持环境自动降级主线程渲染”的全平台兼容。

### 阶段二：真实感渲染进阶
- [ ] **正交相机 (`OrthographicCamera`) 与实时阴影系统 (`Shadow Mapping`)**：新增光源视角深度渲染通道（`ShadowPass`），并在主渲染通道中实现 PCF 软阴影采样。
- [ ] **PBR 物理渲染材质 (`PBRMaterial`)**：支持金属度（Metallic）、粗糙度（Roughness）、法线贴图（Normal Map）和自发光贴图（Emissive Map），完整还原现代 3D 资产的物理质感。
- [ ] **立方体天空盒 (`CubeMap Skybox`)**：利用 `GPUTextureView` 的 `"cube"` 维度构建环境天空盒，并为高光/金属材质提供环境反射。

### 阶段三：动画系统与大规模场景优化
- [ ] **骨骼蒙皮动画 (`Skeletal Skinning`)**：解析 `.glb` 中的 `skins`（逆绑定矩阵）与 `animations` 关键帧数据，通过 `DynamicStorageBuffer` 上传骨骼矩阵数组，驱动角色模型动作。
- [ ] **视锥体剔除 (`Frustum Culling`) 与脏矩阵缓存**：为 `Node3D` 添加 `isDirty` 缓存与包围球检测，跳过屏幕外物体及静止物体的重复矩阵计算。
- [ ] **GPU 计算着色器 (`Compute Shader`) 粒子系统**：利用可读写 `DynamicStorageBuffer` 编写计算管线，实现零 CPU 干预的万级粒子特效。
