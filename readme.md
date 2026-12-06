# 自研 WebGPU 3D 渲染引擎架构与开发路线图

## 一、 整体三层解耦架构总览

本引擎严格遵循**“底层硬件抽象 -> 中层场景图 -> 上层渲染调度”**的三层分层架构，所有核心模块均实现 **100% 零 DOM 依赖**，原生支持主线程与 `OffscreenCanvas` Web Worker 离屏多线程渲染。

```text
┌───────────────────────────────────────────────────────────┐
│ 第 3 层：渲染调度与交互层 (src/renderer/ & src/controls/)  │
│  - ForwardRenderer：场景树遍历、材质状态去重、三频资源绑定 │
│  - OrbitControls：球坐标轨道计算、阻尼惯性与视野缩放       │
├───────────────────────────────────────────────────────────┤
│ 第 2 层：场景图与资源抽象层 (src/scene/ & src/loaders/)    │
│  - Node3D：局部变换 (T * R * S) 与父子世界矩阵级联         │
│  - PerspectiveCamera：视图矩阵 (逆矩阵 / lookAt) 与投影矩阵│
│  - Geometry：SoA 多槽位顶点属性管理 (@location 0/1/2)     │
│  - Material & Mesh：材质渲染状态、着色器契约与可渲染实体   │
│  - GLTFLoader：二进制 .glb 解析与场景层级还原              │
├───────────────────────────────────────────────────────────┤
│ 第 1 层：底层硬件抽象层 RHI (src/core/)                    │
│  - GPUContext：设备初始化、Canvas 自适应与深度缓冲管理     │
│  - buffer/：统一接口的静态缓冲与 2 倍自动扩容动态缓冲      │
│  - Texture：纹理视图切片、采样器缓存与 GPU 全屏 Mipmap     │
│  - PipelineCache：着色器模块与渲染管线哈希缓存池           │
└───────────────────────────────────────────────────────────┘
```

---

## 二、 已完成的核心功能清单

### 1. 第一层：底层硬件抽象层 (`src/core/`)
* **上下文与深度缓冲 (`GPUContext.ts`)**：完成 `navigator.gpu` 适配器与设备获取、`OffscreenCanvas` 上下文配置，以及随画布尺寸自动重建的 `depth24plus` 深度纹理视图。
* **统一缓冲架构 (`src/core/buffer/`)**：
  * 定义 `IGPUBuffer`、`IVertexBuffer`、`IIndexBuffer` 统一契约接口。
  * **静态缓冲 (`StaticBuffers.ts`)**：实现 `GPUBufferWrapper`、`VertexBuffer`、`IndexBuffer`（自动识别 `uint16`/`uint32`）和 `UniformBuffer`。
  * **动态自动扩容缓冲 (`DynamicBuffers.ts`)**：抽取抽象基类 `DynamicBufferBase`，统一实现 **2 倍自动扩容**、旧数据无缝迁移与**脏切片局部上传**，派生出 `DynamicUniformBuffer`（自动 256 字节对齐）、`DynamicStorageBuffer`（紧凑 4 字节对齐）和 `DynamicVertexBuffer`。
* **纹理与硬件 Mipmap (`Texture.ts`)**：
  * 封装 `Texture2D`，内置 `GPUSampler` 全局缓存池避免重复创建。
  * 实现基于全屏大三角形降采样的 `MipmapGenerator`，支持在 Web Worker 中自动生成多级渐远纹理金字塔，并提供 `createSolidColor` 1×1 兜底纯色纹理。
* **管线与着色器缓存池 (`PipelineCache.ts`)**：按着色器源码与关键管线状态哈希复用 `GPUShaderModule` 与 `GPURenderPipeline`，避免渲染循环中重复编译管线。

### 2. 第二层：场景图与模型加载 (`src/scene/` & `src/loaders/`)
* **3D 空间节点 (`Node3D.ts`)**：支持位移、旋转（`Y -> X -> Z` 欧拉角）、缩放及父子层级嵌套，通过深度优先遍历自动计算 `worldMatrix = parent.worldMatrix * localMatrix`。
* **透视投影相机 (`Camera.ts`)**：继承自 `Node3D`，支持 `lookAt` 盯住目标模式与纯逆矩阵自由漫游模式，自动生成 `viewProjectionMatrix`。
* **多槽位几何体 (`Geometry.ts`)**：采用 SoA（分缓冲存储）模式，自动映射标准着色器端口（`position -> @location(0)`、`normal -> @location(1)`、`uv -> @location(2)`），支持动态局部更新与 `Box` / `Plane` 工厂生成。
* **材质与网格 (`Material.ts` & `Mesh.ts`)**：
  * 实现基类 `Material`、基础材质 `BasicMaterial` 以及支持点光源距离衰减的朗伯漫反射材质 `LambertMaterial`。
  * 封装 `Mesh` 组合几何体与材质，作为场景树中的可渲染叶子节点。
* **二进制模型加载器 (`GLTFLoader.ts`)**：支持解析 `.glb` 文件的 JSON 描述块与 BIN 二进制流，自动还原 `Node3D` 节点树、多图元几何体及内嵌贴图。

### 3. 第三层：渲染调度与交互 (`src/renderer/` & `src/controls/`)
* **前向渲染器 (`ForwardRenderer.ts`)**：
  * 采用**“相机与全局灯光放 `UniformBuffer` (`@group(0)`) + 材质放 `@group(1)` + 所有物体模型矩阵放 `DynamicStorageBuffer` (`@group(2)`)”**的三频内存策略。
  * 缓存 `GPUPipelineLayout`，渲染循环内实现零临时对象分配与状态切换去重，支持不透明与半透明物体分类绘制。
* **轨道相机控制器 (`OrbitControls.ts`)**：纯粹零 DOM 依赖的球坐标数学控制器，支持鼠标左键 360° 旋转、滚轮缩放及阻尼缓动惯性。

---

## 三、 待完成功能与后续演进路线图

### 阶段一：交互与基础光照完善（近期推荐）
1. **`OrbitControls` 右键平移（Pan）**：支持按住鼠标右键沿着相机局部右方向（`+X`）和上方向（`+Y`）平移观察目标点 `target`。
2. **Blinn-Phong 镜面高光与多光源支持**：在材质中加入高光反射（Specular）计算，并将单点光源扩展为支持**平行光 + 多点光源数组**（存入 `StorageBuffer`）。
3. **法线矩阵修正（`NormalMatrix`）**：针对非均匀缩放（如 `setScale(1, 3, 1)`）的物体，在顶点着色器中使用模型矩阵左上角 3×3 逆转置矩阵变换法线，避免光照变形。

### 阶段二：真实感渲染进阶（中期目标）
1. **实时阴影系统（Shadow Mapping）**：新增深度渲染通道（`ShadowPass`），从光源视角渲染深度贴图并在主渲染通道中进行 PCF 软阴影采样。
2. **PBR 物理渲染材质（`PBRMaterial`）**：支持金属度（Metallic）、粗糙度（Roughness）、法线贴图（Normal Map）和自发光贴图（Emissive Map），完整还原 `.glb` 模型的物理质感。
3. **天空盒（CubeMap Skybox）**：利用 `GPUTextureView` 的 `"cube"` 维度构建环境天空盒，并为金属材质提供环境反射。

### 阶段三：动画与大规模场景优化（高阶拓展）
1. **骨骼蒙皮动画（Skeletal Skinning）**：解析 `.glb` 中的 `skins`（逆绑定矩阵）与 `animations` 关键帧，利用 `DynamicStorageBuffer` 上传骨骼矩阵数组，让人物角色实现跑跳动作。
2. **视锥体剔除（Frustum Culling）与脏矩阵优化**：为 `Node3D` 添加 `isDirty` 缓存与包围球（Bounding Sphere）检测，跳过屏幕外物体与静止物体的计算。
3. **GPU 粒子系统（Compute Shader）**：利用可读写 `DynamicStorageBuffer` 编写计算着色器，实现零 CPU 干预的万级粒子特效。
