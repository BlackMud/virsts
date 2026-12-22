# virsts 已完成功能代码审查与优化建议

> **审查基准**：`readme.md` 的「✅ 已完成的核心功能与进展」  
> **审查范围**：`src/` 全部源码文件（约 8000 行，其中 `src/demos/` 含若干试验用 worker）及内置模型 `public/models/DamagedHelmet.glb` 的元数据（审查时曾包含的 Electron 入口后续已按用户要求移除）
> **代码版本**：git `6505038`（审查时工作区干净）  
> **审查日期**：2026-12-19  
> **验证方式**：逐文件静态审查 + `tsc --noEmit` 通过（exit 0）+ Python 解析 GLB 的 JSON 块  
> **局限**：没有在真实浏览器 / GPU 上运行复现。文中「运行时失败」类结论是按 WebGPU 规范与代码路径推导的，全部需要在真机上按文末清单复测。
>
> **修复进度**：H1–H7 全部高优先级项已完成；中优先级 M1（glTF `node.matrix` 旋转分解）、M2（accessor `componentType` / `normalized` / `sparse`）、M3（管线缓存键轻量化 + 渲染侧管线变体缓存）、M4（动态缓冲差异脏区间上传）、M5（透明实例按相机深度排序）、M6（PBR 每张贴图独立 sampler）、M7（线性颜色管线：sRGB 输入解码 + 统一 tone mapping / sRGB 输出编码）、M8（Node3D 层级不变量：防成环 / 脏父链自动结算 / dispose 解除父子关系）、M9（layout 纳入 PipelineCache key）、M10（阴影自动拟合 / texelSize 与 bias 入 UBO / `ndc.z < 0` 越界）、M11（静态阴影缓存 + caster 签名）、M12（资源生命周期：renderer fallback 环境纹理 / 共享材质兜底纹理 / GLTF 可达资源过滤 / Skybox.fromUrls 失败清理）、M13（GLTFLoader 并发解码、image.uri、sampler、alphaMode MASK、失败清理、GLB chunk 边界校验与 KHR_materials_emissive_strength）、M14（OrbitControls 帧率无关阻尼 / 收敛跳过相机写入 / 初始 lookAt target 同步 / Camera eye 缓存与稳态 view/VP 缓存）、M15（Box3.setFromObject 默认 8 角点快速 AABB + precise 逐顶点回退；Geometry.boundingBox 标量扫描）、M17（Geometry / VertexBuffer / 动态缓冲输入校验、setIndex 索引范围、GPUContext device.lost / 带标签错误通知）已修复；后续补充完成 GLTF 贴图所有权引用计数释放（`Material.adoptTextures`）、L7 Node 自动化测试套件（`tests/`，`npm test`），以及 `ForwardRenderer.stats` 渲染统计基线 / L2 不透明批次稳定排序 / 每 RenderPass 几何绑定缓存 / L3 阴影 position-only 布局与管线复用；测试中还附带修复了 Skybox 之后透明批次未恢复 frameBindGroup 的校验错误；Electron 桌面端已按用户要求移除；**M16 已按用户要求整体忽略**（不处理 `ShaderPreprocessor` / WGSL 重复结构提取）；清理 L1 的危险重复分支、完成 D1 / D4 / D5 / D6 README 修订，完成 L5 主线程输入中断复位 / worker 错误桥与 toast 提示、L4 材质贴图特性管线特化（WGSL override constants），固化 `npm run test:gpu` 真实浏览器 / WebGPU 回归与 benchmark 基线（`tests/gpu/`），并完成 HDR 线性渲染目标 + Tonemap 输出 Pass（主 Pass `rgba16float`、材质 / Skybox 输出线性 HDR、独立 `tonemap.wgsl`、像素回读回归），并完成默认开启的 Bloom 三 Pass 管线（半分辨率亮部提取 + 可分离 Gaussian 模糊，Tonemap 合成、`bloomEnabled` / threshold / strength / radius 配置、Bloom 像素回读回归），并补充 `visual` 端到端 HDR 像素回归（不透明线性色 / 透明线性混合 / Tonemap 输出 / 阴影像素差异），以及 GPU `timestamp-query` 基准（`GpuTimestampProfiler`、`gpu-timing` 场景：shadow/main/bloom/tonemap 真实 GPU ms），并加入 160×120 golden PNG 截图容差回归（`screenshots` 场景，`--update-golden` 可重建），以及画布右侧可折叠渲染参数面板（Bloom / 色调映射 exposure / 光照 / 阴影 / 渲染选项，滑块与开关实时同步 PBR 与 GLTF Worker），并完成主聚光灯实时透视阴影（`SpotShadowMapManager`、1024² 深度图、PBR/Lambert/Phong 3×3 PCF、`spotShadowEnabled`、缓存与双阴影聚合、`gltfTest` 舞台聚光灯 Demo 与 `spot-shadow` GPU 回归），并完成骨骼蒙皮动画（`Skeleton`、`AnimationMixer`、GLTFLoader skins/animations/JOINTS_0/WEIGHTS_0、`SceneBatcher` 骨骼 storage + 160B ObjectMatrices、四份独立 WGSL 的 `vs_skinned` 与蒙皮阴影、`SkinsAnimalTest` Demo 作为默认入口与 `skinning` GPU 回归），并完成 Phase 1 应用层拆分：UI / controls / main / renderSettings / workerErrorReporting 独立到 `src/app/`，Demo Worker 独立到 `src/demos/`，`?demo=` 注册表选择、默认 `skins-animal`，以及 engine 导入边界测试，并完成 Phase 2 RenderPass / RenderPassGraph / ForwardPassContext 合约、ForwardRenderer 的五个内置 Pass 拆分（shadow.directional / shadow.spot / main / bloom / tonemap）、公开 HDR/Bloom getters、插件 Pass 注册/注销与 GPU timing 同名标签累加（golden 与统计不变）；其余条目仍为审查时状态。

---

## 一、结论速览

整体评价：**架构分层清晰、主链路完整，很多细节已经做得不错**（三频绑定组、2 倍自动扩容、脏矩阵版本缓存、法线矩阵版本缓存、Arvo 包围盒变换、GPU Mipmap 生成器、采样器缓存等都在源码中真实存在，不是空文档）。主要问题不是「不能跑」，而是**几处正确性缺陷、几处 API 陷阱、README 与代码不同步，以及每个物体 / 每一帧都会重复付出的 CPU 开销**。

本次共记录：

| 分类 | 数量 | 说明 |
| :--- | :---: | :--- |
| **H 高优先级** | 7 | 常见使用会触发，或直接与 README 承诺不符 |
| **M 中优先级** | 17 | 正确性风险、性能瓶颈、健壮性 / 可维护性 |
| **L 低成本优化** | 7 | 顺手可以做的清理与质量提升 |
| **D README 修订** | 6 | 文档与当前实现不一致的条目 |

**如果只看三件事：**

1. **README 宣称的「GLTF 完整 PBR 贴图提取」还没有接入**：`GLTFLoader` 只读了 `baseColorTexture`，默认工厂只返回 Basic / Lambert / Phong，`PBRMaterial` 在整个 `src` 里没有被任何地方实例化。自带头盔模型有 5 张贴图，当前只用到 1 张。（H3）
2. **阴影有两处正确性问题**：`enableShadows = false` 不会真正关掉阴影；阴影投射者复用了主相机的视锥剔除结果，主相机看不见的遮挡物不会投影。（H1、H2）
3. **基础 API 有几个会静默出错的点**：奇数个 `Uint16` 索引会触发 `writeBuffer` 4 字节对齐校验错误；改 `PBRMaterial.metallic` 等字段不生效；`Geometry.updateAttribute` 更新 position 后 AABB 仍用旧数据；父节点 `visible=false` 不隐藏子节点。（H4–H7）

### 与 README 功能对照

| README 已完成功能 | 主要代码 | 结论 |
| :--- | :--- | :--- |
| GPUContext 上下文 / 深度缓冲 | `src/core/GPUContext.ts` | ✅ 基本符合；缺 `device.lost` 处理（M17） |
| 静态 / 动态缓冲 | `src/core/buffer/*` | ⚠ 扩容与接口真实存在；写入对齐有坑（H4），「脏切片上传」未实现（M4、D2） |
| Texture / Mipmap / Sampler 缓存 | `src/core/Texture.ts` | ✅ 基本符合；PBR 采样器共用有问题（M6）、颜色空间（M7） |
| PipelineCache | `src/core/PipelineCache.ts` | ✅ 功能符合；每帧重建 key（M3）、key 缺 layout（M9） |
| Node3D 双层脏矩阵 / dispose | `src/scene/Node3D.ts` | ⚠ 主体符合；层级不变量有漏洞（H7、M8） |
| Camera / Frustum | `src/scene/Camera.ts`、`Frustum.ts` | ✅ 算法正确；少量每帧分配（M14） |
| Geometry / Box3 / fitModelToSize | `src/scene/Geometry.ts`、`BoundingBox.ts` | ⚠ AABB 更新过期（H6）、索引写入（H4）、逐顶点计算可优化（M15） |
| Basic / Lambert / Phong / PBR 材质 | `src/scene/Material.ts`、`src/shaders/*.wgsl` | ⚠ 着色器都已实现；PBR 运行期修改不生效（H5）、采样器（M6）、颜色管线（M7） |
| Skybox（6 图 / 程序化 Mip） | `src/scene/Skybox.ts` | ✅ 基本符合；6 图模式无 Mip，粗糙度反射无模糊（D4） |
| Directional / Point / Spot Light | `src/scene/Light.ts`、`ForwardRenderers.ts` | ✅ 基本符合；仅平行光有阴影，阴影问题见 H1、H2、M10 |
| GLTFLoader | `src/loader/GLTFLoader.ts` | ❌ 「完整 PBR 贴图提取」未实现（H3）；另有 glTF 规范兼容缺口（M1、M2、M13） |
| SceneBatcher | `src/renderer/SceneBatcher.ts` | ⚠ 合批与法线缓存正确；可见性（H7）、透明排序（M5） |
| ShadowMapManager | `src/renderer/ShadowMapManager.ts` | ⚠ 可工作；H2、阴影范围硬编码（M10）、无静态缓存（M11） |
| ForwardRenderer | `src/renderer/ForwardRenderers.ts` | ⚠ 主链路符合；H1、H2、M3、M11、L1 及资源泄漏（M12） |
| OrbitControls | `src/app/controls/OrbitControls.ts` | ✅ 基本符合；帧率相关阻尼、初始目标假设（M14） |

---

## 二、问题总表

### 高优先级

| 编号 | 问题 | 主要位置 |
| :---: | :--- | :--- |
| **H1**（✅ 已修复） | `enableShadows=false` 后主通道仍采样旧阴影贴图 | `src/renderer/ForwardRenderers.ts:151-162, 261-264, 345-346`；三份 WGSL 的 `calcShadow` |
| **H2**（✅ 已修复） | 阴影投影者复用了主相机剔除结果，视锥外物体不投影 | `src/renderer/ForwardRenderers.ts:228-241`；`ShadowMapManager.ts:101-139` |
| **H3**（✅ 已修复） | GLTFLoader 未提取 / 接入 PBR 贴图，PBRMaterial 从未被实例化 | `src/loader/GLTFLoader.ts:5-11, 286-308, 487-515` |
| **H4**（✅ 已修复） | 奇数长度的 `Uint16Array` 索引写入违反 WebGPU 4 字节对齐 | `src/core/buffer/StaticBuffers.ts:31-39, 87-101` |
| **H5**（✅ 已修复） | PBRMaterial 公开参数首次绑定后再修改不生效 | `src/scene/Material.ts:318-347, 397-437` |
| **H6**（✅ 已修复） | `updateAttribute('position')` 后 AABB 仍按旧 `positionData` 计算 | `src/scene/Geometry.ts:163-172, 254-273` |
| **H7**（✅ 已修复） | 父节点 `visible=false` 不会隐藏子节点 | `src/renderer/SceneBatcher.ts:125-158`；`Node3D.ts:230-235` |

### 中优先级

| 编号 | 问题 | 主要位置 |
| :---: | :--- | :--- |
| **M1**（✅ 已修复） | glTF 节点 `matrix` 的旋转部分被丢弃 | `GLTFLoader.ts:396-415` |
| **M2**（✅ 已修复） | glTF accessor 一律按 float32 读取，`componentType` / `normalized` 被忽略 | `GLTFLoader.ts:454-485` |
| **M3**（✅ 已修复） | 每帧每个 batch 都把整段 WGSL `JSON.stringify` 成管线缓存 key | `ForwardRenderers.ts:402-451`、`PipelineCache.ts:57-74` |
| **M4**（✅ 已修复） | 动态缓冲每帧全量上传，无脏区 / 无变化跳过（README 描述为「脏切片局部上传」） | `DynamicBuffers.ts:116-128, 320-325` |
| **M5**（✅ 已修复） | 透明批次没有按相机距离排序 | `SceneBatcher.ts:141-162, 172-229` |
| **M6**（✅ 已修复） | PBR 四类贴图共用一个采样器；无 baseMap 时退化为 nearest、无 Mip 过滤 | `Material.ts:416-431`；`Texture.ts:163-166` |
| **M7**（✅ 已修复） | 颜色空间管线不完整：未做 sRGB 解码 / 编码，仅 PBR 做了 ACES | `Texture.ts:87-110`；`pbr.wgsl:306-313`；`lamber.wgsl` / `phong.wgsl` |
| **M8**（✅ 已修复） | Node3D 层级不变量有漏洞：可成环、局部更新留下过期世界矩阵、dispose 后 parent 残留 | `Node3D.ts:81-114, 160-189, 247-253` |
| **M9**（✅ 已修复，随 M3） | PipelineCache 的 key 没有包含 `layout` | `PipelineCache.ts:57-74` |
| **M10**（✅ 已修复） | 阴影范围、光源距离、PCF texelSize、mapSize 多处硬编码 | `ShadowMapManager.ts:35, 85-87`；三份 WGSL 的 `calcShadow` |
| **M11**（✅ 已修复） | 阴影 Pass 与 UBO 每帧无条件重算 / 重绘，静止场景无缓存 | `ForwardRenderers.ts:187-190, 236-241`；`ShadowMapManager.ts:80-93, 124-136` |
| **M12**（✅ 已修复） | 资源生命周期遗漏：fallbackEnvTexture 未 destroy、每材质重复兜底纹理、glTF 未用贴图未释放 | `ForwardRenderers.ts:66-89, 454-461`；`Material.ts:153-159, 402-414`；`GLTFLoader.ts:250-273` |
| **M13**（✅ 已修复） | GLTF 贴图流程串行、全量预解码；忽略 sampler / uri；不支持 alphaMode MASK；失败无清理 | `GLTFLoader.ts:250-273, 286-308, 377-381` |
| **M14**（✅ 已修复） | OrbitControls / Camera 每帧路径：阻尼与帧率相关、lookAt 每帧 new Vec3、初始目标假设 | `OrbitControls.ts:41-69, 133-171`；`Camera.ts:60-99, 242-264` |
| **M15**（✅ 已修复） | Box3.setFromObject 逐顶点 CPU 变换；boundingBox 的 `.at()` + 逐点 expand 有优化空间 | `BoundingBox.ts:93-126`；`Geometry.ts:254-273` |
| **M16**（⏭ 按用户要求忽略） | ShaderPreprocessor 引用不存在的 chunks；公共 WGSL 结构被复制多份 | `ShaderPreprocessor.ts:1-8`；`shaders/lamber.wgsl` / `phong.wgsl` / `pbr.wgsl` |
| **M17**（✅ 已修复） | 防御性校验不足（setAttribute / push 长度 / 索引范围）；无 device.lost 处理 | `Geometry.ts:92-154`；`StaticBuffers.ts:54-76`；`DynamicBuffers.ts:320-325`；`GPUContext.ts:37-68` |

### 低成本优化（L）与 README 修订（D）

见第五节与第六节。

---

## 三、高优先级问题详情

### H1　`enableShadows = false` 之后，主通道仍然按旧阴影贴图着色

> **修复状态（2026-12-19）**：已修复。`ForwardRenderers.ts` 把 `shadowManager.enabled` 写入 Frame UBO `[44..47].y`，禁用时跳过 `shadowManager.update()`；`lamber.wgsl` / `phong.wgsl` / `pbr.wgsl` 的 `calcShadow()` 在开关关闭时直接返回 `1.0`。WGSL 字段原名 `spotLightCountAndPad` 同步更名为 `spotLightCountAndFlags`。仍需按下方第 3 条做真机复测。

**位置**：`src/renderer/ForwardRenderers.ts:151-162`（setter 只改 `shadowManager.enabled`）、`:261-264`、`:345-346`（主 pass 始终绑定 depthView / sampler）；`src/shaders/lamber.wgsl:95-124`、`phong.wgsl:88-116`、`pbr.wgsl:135-160`（`calcShadow` 没有开关判断）。

**现状**：`ShadowMapManager.renderPass()` 在 `enabled === false` 时直接 `return`（`ShadowMapManager.ts:106`），但是：

- 主 Pass 的 `frameBindGroup` 仍然绑定 `shadowManager.depthView` 和 `shadowManager.sampler`；
- 三个带光照的片元着色器都无条件调用 `calcShadow`；
- `FrameUniforms` 里没有任何「阴影是否启用」的字段（`spotLightCountAndPad.yzw` 目前只是 0）。

**影响**：关闭阴影后画面仍有阴影（读的是上一帧的旧贴图）；如果首帧就关闭，读到的是未写入过的深度纹理（WebGPU 新建纹理按 0 初始化），结果会全黑或全亮。

**建议**：

1. 把 `spotLightCountAndPad.y` 当作 `shadowEnabled` 开关写入（0 / 1），在 `calcShadow` 开头用一致的控制流返回 `1.0`；或返回 `mix(1.0, shadow, frame.shadowEnabled)`。
2. `render()` 中在禁用时跳过 `shadowManager.update()` 和阴影 Pass。
3. 补一个开关前后截图对比用例（启用 → 关闭必须是「无阴影」而不是「冻结阴影」）。

### H2　主相机视锥外的物体被剔除后，不再参与阴影贴图

> **修复状态（2026-12-19）**：已修复。`SceneBatcher.prepareBatches` 新增 `shadowOnlyGroupMap` 与 `shadowBatches` 返回值：被主相机视锥剔除、但仍需投射阴影的不透明物体，其矩阵仍会追加到 `modelStorage` 并生成阴影专用批次；`ForwardRenderer` 向 `ShadowMapManager.renderPass` 传入 `shadowBatches`。主通道的 `opaqueBatches` / `transparentBatches` 与 `culledCount` 语义不变；阴影关闭时通过 `collectShadowCasters=false` 不额外收集。已用假 GPUDevice 驱动真实 SceneBatcher 验证（主相机外不透明物体进入 shadowBatches、透明物体不进入、槽位 x=1000 正确）。仍需做真机画面复测。

**位置**：`src/renderer/ForwardRenderers.ts:228-241`；`src/renderer/SceneBatcher.ts:125-139`；`src/renderer/ShadowMapManager.ts:101-139`。

**现状**：`prepareBatches(scene, camera.viewProjectionMatrix)` 只收集「主相机视锥内」的 Mesh；随后 `shadowManager.renderPass(encoder, modelStorage, opaqueBatches)` 直接使用这份被主相机裁剪过的 `opaqueBatches` 录制阴影深度。阴影 Pass 内没有再判断光源视锥。

**影响**：典型场景是「一堵在相机后方 / 侧上方的墙，把影子投到画面内的地面」——这块阴影会消失；相机稍微转动，投影者进入主视锥，影子又突然出现。阴影随相机方向变化而闪烁。

**建议**：

- 阴影 caster 与主相机 pass 的绘制列表解耦：单独遍历场景的所有不透明 Mesh（或用**光源的正交相机**做视锥剔除），为其分配 modelStorage 槽位并生成 `shadowBatches`；主 Pass 继续使用主相机剔除后的批次。
- 最小改法：`opaqueBatches` 不再按主相机剔除收集，主 Pass 另存一份剔除后的列表即可（略微多画不可见物体，但正确）。
- 验收：把投影物移到相机背后，地面阴影应保持存在。

### H3　GLTFLoader 没有接入 PBR 材质与完整贴图集（README 偏差最大）

> **修复状态（2026-12-19）**：已修复。`GLTFLoader` 现在只解码被材质引用的图片（按 image 索引缓存共享），读取 `baseColorTexture` / `metallicRoughnessTexture` / `normalTexture` / `emissiveTexture` / `occlusionTexture` 与全部对应因子；`GLTFMaterialContext` 同步扩展；默认工厂对非 Unlit 材质返回 `PBRMaterial`，未指定材质的 primitive 使用中性非金属 PBR 默认材质。`PBRMaterial` + `pbr.wgsl` 新增 `occlusionMap` / `occlusionStrength`（binding 6，AO 只作用于 IBL）。新增 `src/demos/pbrTest/pbrTest.worker.ts` 并已接入 `src/app/main.ts`。真机端到端验证（无头 Edge / Intel GPU）：DamagedHelmet 默认加载材质为 `PBRMaterial`，5 张贴图全部存在（2048²，12 级 Mip），用 `ForwardRenderer` 实渲两帧无 validation / uncaptured error。

**位置**：`src/loader/GLTFLoader.ts:5-11`（只导入 Basic / Lambert / Phong / Material）、`:48-57`（`GLTFMaterialContext` 无任何法线 / MR / 自发光字段）、`:286-308`（只读取 `baseColorTexture`）、`:487-515`（`createDefaultMaterial` 只返回 Basic / Lambert / Phong）；`src/scene/Material.ts:318` 起定义了 `PBRMaterial`，但全 `src/` 仅在 Material.ts 内出现，**没有任何地方实例化它**。

**现状**：

- 只读取 `pbr.baseColorTexture`；`normalTexture`、`normalTexture.scale`、`pbr.metallicRoughnessTexture`、`emissiveTexture`、`emissiveFactor` 从未被读取，`occlusionTexture` 连 JSON 类型里都没有。
- 默认工厂按金属度和粗糙度映射到 Phong，而非 PBR。
- `GLTFLoader` 同时把 `gltf.images` 里所有的图片都 `createImageBitmap` + 上传 GPU + 生成 Mipmap（`:250-273`）。

**用自带模型核实的事实**：解析 `public/models/DamagedHelmet.glb` 的 JSON 块得到：1 个材质，包含 `baseColorTexture`、`metallicRoughnessTexture`、`normalTexture`、`emissiveTexture`、`occlusionTexture`、`emissiveFactor`，共 5 张贴图 / 5 张图片；loader 只用到其中 1 张 baseColor。由于文件里没有写 `metallicFactor` / `roughnessFactor`（glTF 默认均为 1.0），`createDefaultMaterial` 的 `metallic <= 0.05 && roughness >= 0.85` 为 false → 实际走 `PhongMaterial` 分支（`shininess = 8`，`specularStrength = 1.2`）。另外 4 张贴图被解码并上传到 GPU 后引用丢失、从未 `destroy()`。

**影响**：README 的「完整 PBR 贴图提取」「还原……完整 PBR 贴图集」在默认加载路径上并未生效；头盔的法线凹凸、金属度 / 粗糙度变化、自发光灯条都不会出现，PBR 着色器事实上没有经过加载链路的验证。

**建议**：

1. 扩展 `GLTFMaterialContext` / `GLTFJson`：增加 `normalMap`、`normalScale`、`metallicRoughnessMap`、`emissiveMap`、`emissiveColor`（以及 occlusion 可选）；新默认工厂在需要 PBR 时直接构造 `PBRMaterial`。
2. 只解码被实际引用的图片；未被任何材质引用的 `Texture2D` 应立刻 `destroy()`，不要留在显存里。
3. README 与示例 worker 注释同步改名（目前 `gltfTest.worker.ts:151` 的注释写着 “PBRMaterial references”，实际是 Phong）。
4. 为 PBR 加一个独立 demo / 截图回归：法线、MR、emissive 三张图都确实生效。

### H4　奇数个 `Uint16` 索引写入缓冲区会触发 `writeBuffer` 校验错误

> **修复状态（2026-12-19）**：已修复。`GPUBufferWrapper.write()` 在 `data.byteOffset % 4 !== 0 || data.byteLength % 4 !== 0` 时复制到向上对齐的临时 `Uint8Array`（尾部补 0）再上传，补齐不会影响 `indexCount` 与绘制结果；对齐数据仍走原零拷贝路径。另增加 `bufferOffset` 必须为非负 4 的倍数以及写入越界的 `RangeError` 校验。逻辑测试覆盖 3 个 `Uint16` 索引（6→8 字节）、非对齐 `subarray`、正常对齐路径与越界报错，全部通过。

**位置**：`src/core/buffer/StaticBuffers.ts:31-39`（`GPUBufferWrapper.write`）、`:87-101`（`IndexBuffer`）；调用方 `src/scene/Geometry.ts:180-186`。

**现状**：

```ts
this.device.queue.writeBuffer(
  this.buffer,
  byteOffset,
  data.buffer as ArrayBuffer,
  data.byteOffset,
  data.byteLength,
);
```

WebGPU 要求 `GPUQueue.writeBuffer` 的 `contentsSize`（换算成字节）**必须是 4 的倍数**（见文末规范链接）。`IndexBuffer` 直接写入原始 `Uint16Array`：

- 3 个索引（一个三角形）→ 6 字节 → 非 4 的倍数 → **OperationError / 校验失败**；
- 9、15、21… 个索引同样失败；偶数个或 6、12、18 个索引恰好通过。
- 自带头盔的索引数是 46356（92712 字节，恰好是 4 的倍数），所以 demo 没暴露问题。很多小型手写几何体或截断的 glTF 会踩中。

**建议**：在 `GPUBufferWrapper.write()` 统一处理对齐，或至少在 `IndexBuffer` 中处理：

```ts
let bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
if (data.byteOffset % 4 !== 0 || bytes.byteLength % 4 !== 0) {
  const padded = new Uint8Array(Math.ceil(bytes.byteLength / 4) * 4);
  padded.set(bytes);
  bytes = padded; // 仅非对齐场景多一次小拷贝
}
this.device.queue.writeBuffer(this.buffer, byteOffset, bytes.buffer, bytes.byteOffset, bytes.byteLength);
```

同时补单测：3 / 6 / 9 个索引各构造一次 `IndexBuffer`，并在真机确认无验证错误。

### H5　`PBRMaterial` 的公开参数改完之后不生效

> **修复状态（2026-12-20）**：已修复。`Material` 的单一 `isDirty` 拆为 `uniformDirty`（只重写并上传 UBO）与 `bindGroupDirty`（只有贴图 / 采样器变化才重建绑定组），`setColor` / Phong setter 只标 `uniformDirty`；`PBRMaterial` 的 `metallic` / `roughness` / `normalScale` / `occlusionStrength` / `emissiveColor` 改为 getter/setter（直接赋值即自动标脏，相同值跳过），四张 PBR 贴图（含基类 base `map`）可读写并标 `bindGroupDirty`；新增 `setMetallic` / `setRoughness` / `setNormalScale` / `setOcclusionStrength` / `setEmissiveColor` / `setMetallicRoughnessMap` / `setNormalMap` / `setEmissiveMap` / `setOcclusionMap` 链式 setter。`destroy()` 会复位脏标记，再次 `getBindGroup()` 仍能正确重建。已用真实 WebGPU（无头 Edge / Intel GPU）验证 28 项检查全部通过：UBO-only 改动复用同一 `GPUBindGroup` 与 `UniformBuffer`、贴图改动重建绑定组、测试后继续 `ForwardRenderer.render()` 无 validation / uncaptured error；顺带验证了 H4 奇数 `Uint16` 索引在真实设备写入正常。

**位置**：`src/scene/Material.ts:318-347`（`metallic` / `roughness` / `normalScale` / `emissiveColor` 是 public 字段，3 个 map 是 private 且没有 setter）、`:397-437`（只在 `this.isDirty || !this.pbrBindGroup` 时写入 UBO 并重建绑定组）。对照：`PhongMaterial.setShininess` / `setSpecularStrength` 有 `this.isDirty = true`（`:232-241`）。

**现状**：首次 `getBindGroup()` 之后 `isDirty = false`、`pbrBindGroup` 被缓存。之后写 `material.roughness = 0.2` 或 `material.emissiveColor = [...]` **不会**把 `isDirty` 置 true，UBO 不会重写，绑定组也不重建；逻辑上 `normalMap` 等私有字段更是无法在构造后修改。

**影响**：运行时调参、材质面板滑杆、动画中改 PBR 参数全部静默无效，极易造成「我明明改了却不生效」的调试困惑。

**建议**：

- 为四类标量 / 颜色 / 贴图都提供 setter（或在基类暴露 `markDirty()`），setter 内置 `this.isDirty = true`；或改为每帧比较一次快照。
- 更细粒度地拆 `uniformDirty` 与 `bindingDirty`：改颜色 / 金属度只需重写 UBO，不必重建 `GPUBindGroup`（目前 `setColor` 也会重建绑定组）。

### H6　`Geometry.updateAttribute` 更新 position 后，AABB / 视锥剔除仍用旧顶点

> **修复状态（2026-12-20）**：已修复。`updateAttribute()` 先校验 `data.byteLength === entry.buffer.byteLength`（不一致抛 `RangeError`，不写入也不改状态），写入成功且 `name === "position"` 时同步 `this.positionData = data` 并把 `_boundingBox` 置空；更新 normal / uv 等不再清空包围盒缓存；返回 `this` 支持链式调用。已用假 GPUDevice 驱动真实 `Geometry` 完成 16 项逻辑检查：初始 AABB、position 更新后 AABB 刷新为 `{min:[1,2,3], max:[10,11,12]}`、GPU 字节一致、`getPositions()` 返回新数组、normal 更新后缓存对象不变、短 / 长数据均抛 `RangeError` 且未写入、缺失属性抛错、二次 position 更新继续生效。

**位置**：`src/scene/Geometry.ts:163-172`（只 `entry.buffer.write(data)` 和 `this._boundingBox = null`）、`:98-101`（`positionData` 在 `setAttribute` 时保存引用）、`:254-273`（`boundingBox` 始终遍历 `this.positionData`）；使用方 `src/renderer/SceneBatcher.ts:130-137`。

**现状**：`updateAttribute("position", newData)` 只更新了 GPU 缓冲，**没有**执行 `this.positionData = data`。下一帧 `boundingBox` getter 因为 `_boundingBox === null` 重新计算，但读取的仍是旧数组 → 得到旧包围盒。另外：

- 对 `normal` / `uv` 调用也会清空 `_boundingBox`，产生不必要的重算；
- 新数据 `byteLength` 大于旧缓冲容量时会触发 WebGPU writeBuffer 越界校验，方法本身没有任何大小检查。

**影响**：动态形变网格（README 说这条 API 就是给动态形变用的）若顶点移出旧包围盒，会被视锥误剔除而整块消失；或浪费在旧范围的剔除上。

**建议**：

```ts
updateAttribute(name, data): this {
  // ...存在性检查
  if (data.byteLength !== entry.buffer.byteLength) throw new Error(...);
  entry.buffer.write(data);
  if (name === "position") {
    this.positionData = data;
    this._boundingBox = null;
  }
  return this;
}
```

如果需要支持变大，应重建缓冲（或内部用 DynamicVertexBuffer），而不是原地 write。

### H7　父节点 `visible = false` 不会隐藏子节点

> **修复状态（2026-12-20）**：已修复。`Node3D` 新增 `traverseVisible(callback)`：节点 `visible=false` 时直接返回、不递归后代；`SceneBatcher.prepareBatches` 改用 `scene.traverseVisible(...)` 收集批次（移除原先只看当前节点的 `if (!node.visible) return`）。普通 `traverse()` 保持遍历全部节点，供 `Box3.setFromObject` / `clone` / `dispose` 使用。已用假 GPUDevice 驱动真实 SceneBatcher 验证 10 项检查：隐藏容器时嵌套子树与隐藏 Mesh 的子节点都不进主通道与阴影、`traverseVisible` 剪枝正确、`traverse` 仍见全部 8 个节点、恢复可见后批次恢复（含嵌套透明物体）、隐藏状态不计入 `culledCount`、根节点隐藏时无批次。

**位置**：`src/renderer/SceneBatcher.ts:125-158`（`scene.traverse((node) => { if (!node.visible) return; if (node instanceof Mesh) ... })`）；`src/scene/Node3D.ts:230-235`（`traverse` 无条件递归全部 children）。

**现状**：回调里的 `return` 只跳过当前节点。子节点的 `visible` 仍是自己的默认值 `true`，照样会被加入合批。Three.js 等引擎中隐藏父级应隐藏整棵子树。

**影响**：想整组隐藏一个模型（`modelRoot.visible = false`）不生效，只有直接 Mesh 节点本身设 false 才生效。

**建议**：新增 `traverseVisible(callback)`（遇到 `visible === false` 就不递归子节点），或在 `SceneBatcher` 中改为递归收集并携带父级可见性。验收：对 `helmetRow` 设 `visible = false` 后画面应无该组头盔。

---

## 四、中优先级问题详情

### M1　glTF `node.matrix` 的旋转被丢弃

> **修复状态（2026-12-20）**：已修复。`GLTFLoader` 新增 `applyNodeMatrix(node, matrix)`（`nodeDef.matrix` 分支调用）：平移写入 `position`；三列向量长度作为缩放绝对值，按 3×3 行列式符号处理镜像并把负号吸收到 X 轴缩放；归一化三列得到旋转矩阵，用 `quat.fromMat` 转四元数，再经既有 `quatToEulerYXZ` 转成与 `Node3D.updateLocalMatrix()` 一致的 YXZ 欧拉角写入 `rotation`。某轴缩放为 0 的退化矩阵保留平移 / 缩放且不产生 NaN。验证：构造只含 `node.matrix` 的最小 GLB 交给真实 `GLTFLoader.parseGLB`，29 个矩阵节点的 `localMatrix` 与原始 TRS 矩阵最大误差 `8.05e-7`（含 ±90° 万向锁、负缩放、24 组随机 TRS）；子节点 `worldMatrix = 父矩阵 × 子 TRS` 误差 `3e-8`；零缩放节点矩阵有限。仅改 loader 层，未触碰 renderer / core。

`GLTFLoader.ts:396-415`：当节点使用 `matrix` 而不是 TRS 时，代码只调用了 `mat4.getTranslation(m, node.position)` 与 `mat4.getScaling(m, node.scale)`，**没有提取旋转**。glTF 2.0 允许用 16 元 matrix 表达 TRS，带旋转的矩阵节点会摆错姿态。建议用四元数分解（`mat4.getRotation` / `mat4.decompose` 一类）后写入 `rotation`，或者给 Node3D 增加直接设置局部矩阵的接口并绕过 TRS。带 `matrix` 的节点在自带头盔中为 0 个，所以 demo 没暴露。

### M2　accessor 只按 float32 读，忽略 `componentType` 与 `normalized`

> **修复状态（2026-12-20）**：已修复。`GLTFLoader` 的 accessor 读取改为：按 `componentType` 分类型 little-endian 读取（BYTE / UNSIGNED_BYTE / SHORT / UNSIGNED_SHORT / UNSIGNED_INT / FLOAT）；`normalized=true` 时按 glTF 2.0 规则归一化，BYTE/SHORT 负最小值钳制到 `-1.0`；支持没有 `bufferView` 的零初始化 accessor 与 `sparse` 覆盖（indices 支持 UNSIGNED_BYTE / UNSIGNED_SHORT / UNSIGNED_INT）；校验 `count`、`byteStride`（不得小于元素大小、须为组件大小倍数）、读取范围与稀疏下标；`TYPE_COUNT` 补齐 MAT2/MAT3。仅改 loader 层与相关内部类型，未跨层。验证：22 项检查全部通过（六种 componentType、normalized 有符号钳制、interleaved byteStride、两类 sparse、非法 stride / 越界 / 非法 sparse 抛错），并通过真实 `parseGLB` 的 normalized UNSIGNED_BYTE UV 小型 GLB 夹具（UV 上传值为 `[0,1,128/255,128/255,1,0]`）。

`GLTFLoader.ts:129-141`（`GLTFJson.accessors` 没有 `normalized` / `sparse` 字段）、`:454-485`：虽然算了 `compSize`，真正取值时永远 `dataView.getFloat32(elemOffset + c * 4, true)`。glTF 允许 UV / 法线 / 切线使用 `UNSIGNED_BYTE` / `UNSIGNED_SHORT` 归一化整数（以及 `KHR_mesh_quantization` 的量化 position）。这类模型会被读成乱数（UV 飞掉、法线错乱）。建议按 `componentType` 分支读取并正确解归一化（如 `u16 / 65535`），检查 `stride` 与元素大小关系，补上稀疏 accessor 支持，并加一个带 normalized UV 的小型夹具测试。

### M3　每帧每个 batch 都重新拼整段 WGSL 当管线 key

> **修复状态（2026-12-20）**：已修复。`core/PipelineCache` 现在先按源码取得缓存好的 shader module，再用 `WeakMap<GPUShaderModule, number>` / `WeakMap<GPUPipelineLayout, number>` 分配稳定数值 ID；缓存 key 只包含数值 ID 与小型管线状态（vertexBuffers / blend / formats / cull / depth 等），不再包含整段 WGSL（同时把 layout 纳入 key，见 M9）。渲染侧新增两级复用：`ForwardRenderer` 的 `materialPipelineCache`（`WeakMap<Material, MaterialPipelineEntry>`，按材质状态 + `WeakMap<Geometry, {vertexBuffers, pipeline}>` 缓存；比较 shaderCode / cullMode / depthWriteEnabled / depthCompare / transparent / pipelineLayout / colorFormat / depthFormat，任一变化才失效；顶点布局数组引用变化也失效）；`ShadowMapManager` 按 `Geometry` 缓存阴影管线（vertexBuffers 引用变化才重建）；`Skybox` 缓存自身 `GPURenderPipeline`（cache / 颜色格式 / 深度格式变化时重查）。透明混合状态提为模块常量 `TRANSPARENT_BLEND_STATE`。验证：PipelineCache 单测 11 项全过（50KB shader 的缓存键 JSON 最长 312 字节）；真实 WebGPU 18 项全过：预热创建 3 条管线（ShadowDepthPipeline / PBRPipeline / SkyboxPipeline），之后 3 帧不变时 0 次 `getRenderPipeline` 查询；`setColor` 0 次；cullMode / depthCompare / transparent 变化各 1 次后恢复 0；同材质+同几何体第二个 Mesh 0 次；新几何体主/阴影各 1 次（共 2）；几何体布局变化主/阴影各 1 次；纯变换变化 0 次；禁用/重新启用阴影 0 次；全程无 validation / uncaptured error。
>
> **附带修复**：测试透明状态失效路径时发现既有 bug —— `Skybox.render()` 把 `@group(0)` 设为天空盒 BindGroup 后，`ForwardRenderer` 直接绘制排在天空盒之后的透明批次，未重新绑定 `frameBindGroup`，触发 WebGPU 布局不匹配校验错误；已在 `ForwardRenderer.render` 中天空盒绘制完成后、透明批次之前恢复 `pass.setBindGroup(0, this.frameBindGroup)`。修复后透明路径渲染校验通过。

**位置**：`ForwardRenderers.ts:414-439`（`drawBatchList` 对每个 batch 调 `getRenderPipeline`，传入完整 shader 源码）、`ShadowMapManager.ts:125-132`、`Skybox.ts:219-228`；`PipelineCache.ts:57-74` 会先 `JSON.stringify({ code: config.shaderCode, buffers, blend, ... })` 再 `Map.get`。

**问题**：`JSON.stringify` 的输入包含整段 WGSL（PBR 约 11.5 KB、Phong/Lambert 约 6 KB），每个 batch 每帧重复序列化并计算字符串哈希；100 个 batch 意味着每帧约 1 MB 级临时字符串与对应 GC。这完全抵消了「缓存池」想省的开销。

**建议**：让材质实例缓存自己的 `GPURenderPipeline` / 数值 `stateVersion`；key 用 (device, colorFormat, depthFormat, geometryLayoutVersion, cullMode, depthTest/Write, transparentVersion) 组合，状态变化时失效。或把 `PipelineCache` 的 API 改为接收稳定 key（数字 ID / 嵌套 WeakMap），而不是每次重新序列化 shader 源码。

### M4　动态缓冲只是「每帧全量上传」，没有文档说的「脏切片」

> **修复状态（2026-12-20）**：已修复。`DynamicBufferBase` 新增 `uploadedCount`（GPU 已与 CPU 数据一致的前缀元素数）与 `[dirtyStart, dirtyEnd)` 脏区间；`writeElement()` / `writeElementRange()` 在写入前与上一份 CPU 数据逐元素比较（只比较 `values.length` 个 float，避免把 `DynamicUniformBuffer` 的 256B 对齐填充误判为变化），只有变化元素或尚未上传的新槽位才标脏；`upload()` 只调用一次 `bufferWrapper.write(slice, dirtyStart * elementByteSize)` 上传脏区间并清空它。`allocateStorage()` 扩容后把 `uploadedCount` 归零并标脏 `[0, currentCursor)`，确保新 GPUBuffer 全量重传已用元素；`pushVertices()` 增加数据长度须为 `elementFloatCount` 整数倍的 `RangeError` 校验。验证：假 GPUDevice 模拟 `queue.writeBuffer` 的字节输出，覆盖 storage / uniform / vertex 三类动态缓冲——相同数据新帧 0 写、单元素变化只写 16/24 字节、变化跨元素合并区间、256B 对齐槽位仅比较实际数据、扩容后新 buffer offset=0 全量重传、旧 buffer 在 `onSubmittedWorkDone` 后销毁，全部通过；真实 WebGPU 7 项全过：首帧模型矩阵 288B，之后静态帧 0 写，仅移动 slot1 写 offset=144/144B，仅移动 slot0 写 offset=0/144B，两个槽位同时变化合并写 offset=0/288B，全部渲染无 validation / uncaptured error。

**位置**：`DynamicBuffers.ts:116-128`（`resetFrame` 只重置游标；`upload()` 永远 `subarray(0, currentCursor * elementFloatCount)` 一次写回）、`:320-325`、`:369-378`；对比 `readme.md:106,156` 的「脏切片局部上传」。`SceneBatcher.prepareBatches`（`:160-163`）每帧 reset → push 全部物体 → upload 全部矩阵。

**问题**：静止物体、没变化的光源数组也每帧上传完整数据；`UniformBuffer.upload()` 同理。数据量 = 物体数 × 144 B / 帧。对 demo 的少量物体影响小，对上万静态实例就白白占用 PCIe 带宽。此外重分配时还会把旧的 CPU 数组拷贝一遍（`:78-82`）。

**建议**：为每个 buffer 维护 `dirtyMin / dirtyMax`（push 时更新），`upload()` 只写 `[dirtyMin, dirtyMax)`；或按元素记录版本号，跳过未变实例。README 在实现前改为「整段上传」。另外注意 `GPUQueue.writeBuffer` 的 offset / size 同样必须 4 字节对齐，切片时需取整到 4 的倍数（本类 elementFloatCount 结构天然是 4 的倍数，问题不大）。

### M5　透明批次没有排序

> **修复状态（2026-12-20）**：已修复。`SceneBatcher` 移除按 `(Material, Geometry)` 分组的透明 map，改为每帧收集 `transparentMeshes` 扁平实例列表；`prepareBatches(scene, viewProjectionMatrix?, collectShadowCasters = true, viewMatrix?)` 新增可选 `viewMatrix` 参数，`ForwardRenderer.render` 传入 `camera.viewMatrix`。排序键为透明 mesh 的几何局部 AABB 中心经 `worldMatrix` 变换到世界后，再用 `viewMatrix` 变换得到的视空间 z（相机看向 -Z，z 越负越远）；按 z 升序（远→近）排序，随后按此顺序 `pushMeshInstance` 写入 `modelStorage`（`firstInstance` 连续），只把排序后**相邻且 Material / Geometry 相同**的实例合并为一个 `RenderBatch`。未传 `viewMatrix` 时保持遍历顺序（向后兼容旧调用）。不透明批次与阴影批次路径保持不变。验证：假 GPUDevice 驱动真实 SceneBatcher 全部通过——同材质 3 个透明实例合并 1 batch 且槽位 z = `[-3,0,2]`；A/B 材质交错的 4 个实例拆成 4 个单实例 batch、槽位 z = `[-5,-2,1,3]` 且 material 顺序 A,B,A,B；排序后相邻同材质合并为 `[matA×2(first=0), matB×1(first=2)]`；旋转相机（+X 看向原点）按视空间深度得到 x = `[-3,0,2]`；旧签名无 viewMatrix 保持 `[2,-3]` 遍历顺序；不透明/透明/阴影批次数量与槽位顺序回归正常。

**位置**：`SceneBatcher.ts:141-162, 172-229`（transparent 单独 Map，但顺序只是「首次遇到材质 / 几何体的顺序」）；`ForwardRenderers.ts:266-279` 在天空盒之后按 batch 顺序画透明物体。

**问题**：Alpha 混合结果依赖绘制顺序。两个半透明物体一前一后重叠时，按发现顺序画会得到错误的混合结果；目前没有按相机空间深度从远到近排序。

**建议**：透明阶段按每个实例（最好是每个 batch 内实例）到相机的距离降序排列，并让 `modelStorage` 中的槽位顺序与绘制顺序一致（`firstInstance` 连续）；跨 batch 的透明实例需要拆 batch 或先排序再合批。短期也可以在文档中明确「透明物体请自行保证插入顺序」。

### M6　PBR 的四类贴图只绑定了 baseMap 的采样器

> **修复状态（2026-12-20）**：已修复。`PBRMaterial` 的 `@group(1)` 布局在原有 0–6 号 binding 基础上新增 7–10 号 fragment sampler：7 = metallicRoughnessMap sampler、8 = normalMap sampler、9 = emissiveMap sampler、10 = occlusionMap sampler；binding 1 的 sampler 只服务于 baseMap（binding 2）。`getBindGroup()` 为每个 active map（真实贴图或对应 1×1 fallback）绑定其自身的 `sampler` 与 `view`；`pbr.wgsl` 中 normal / MR / emissive / occlusion 的 `textureSample` 分别改用对应 `normalSampler` / `metallicRoughnessSampler` / `emissiveSampler` / `occlusionSampler`，`baseSampler` 仅用于 `baseMap`。验证：假 device 捕获 `createBindGroup` 描述，20 项检查全过——五张贴图的 view / sampler 全部一一对应指定 binding、无 baseMap 时 binding 1 为 fallback nearest 且 binding 7–10 仍是各自真实 sampler、normalOnly 材质不拿 fallback nearest 采 normal、换 `normalMap` 后新 sampler 在 binding 8 生效；真实 WebGPU 编译 + 渲染全贴图材质与无 baseMap 的 normalOnly 材质、切换 normalMap 后重建绑定组均无 validation / uncaptured error。glTF `samplers` 定义的解析仍属 M13 范围。

**位置**：`Material.ts:416-431`：`activeBase = map ?? fallbackWhiteTex`，然后 binding 1 的 sampler 与四个 texture binding 都使用 `activeBase.sampler`；而每个 `Texture2D` 有自己的 `sampler`（`Texture.ts:119-126` 从 SamplerCache 取）。`Texture2D.createSolidColor` 默认创建的是 `magFilter: nearest / minFilter: nearest`（`Texture.ts:163-166`）。

**问题**：

- 当四张贴图配置了不同的 wrap / filter 时，只有 base map 的采样器生效，normal / MR / emissive 的设置被忽略；
- 当 `map == null` 时，`activeBase.sampler` 是 1×1 兜底纹理的 **nearest 采样器**（mipmapFilter 默认也是 nearest），于是所有带 Mipmap 的 normalMap / MR 贴图都被最近邻采样 → 明显闪烁、锯齿。glTF 里「有法线贴图但没 baseColorTexture」是合法组合。
- glTF 的 `samplers` 定义（wrapS / wrapT / minFilter / magFilter）当前根本没有读取（见 M13）。

**建议**：PBR 的四个纹理各绑定自己的 sampler（layout 增加 binding），或统一约定材质贴图必须用共享的线性 Mipmap 采样器并写清楚；兜底纹理不要复用「nearest 采样器」来给真实贴图采样。glTF 导入时按 `textures[i].sampler` 生成对应 `sampler` 描述。

### M7　颜色空间管线不完整：输入未 sRGB 解码，输出未 gamma 编码

> **后续 HDR 改造（2026-12-20）**：材质 / Skybox 现在均输出线性 HDR 到 `rgba16float` 离屏 `RenderTarget`，透明混合在线性 HDR 空间完成；ACES Filmic → sRGB OETF 统一由主 Pass 之后的 `TonemapPass`（独立 `tonemap.wgsl`）完成。材质 shader 中不再内联 tone mapping / sRGB 函数，也不再直接写 canvas。`ForwardRenderer.clearColor` 改为线性 HDR 清屏色（默认值按原背景观感近似换算）；`renderer.stats.postProcessDrawCalls` 单独记录 Tonemap 输出 draw，`drawCalls` 仍为主 + 阴影场景 draw。真实 GPU `hdr` 场景回读验证：输入 0.18 → sRGB 141、alpha 0.5 → 128、HDR 4.0 → 252 无溢出；`renderer` 场景验证 resize 后 HDR target / tonemap bind group 重建与无 validation error。原“材质 shader 内联显示变换”描述保留为当时 M7 的历史实现；以本条为准。默认开启的 Bloom 由独立 `BloomPass` 在 Tonemap 前叠加（半分辨率亮部提取 + 水平/垂直 9-tap Gaussian，配置见 README）。

> **修复状态（2026-12-20）**：已修复。输入侧：`GLTFLoader.getTexture(textureIndex, colorSpace)` 为 `baseColor` / `emissive` 使用 `rgba8unorm-srgb`（GPU 采样自动解码为线性），`metallicRoughness` / `normal` / `occlusion` 保持 `rgba8unorm` 线性数据；贴图缓存 key 改为 `${sourceIndex}:${format}`，同一图片跨颜色/数据用途会得到正确格式的独立纹理；`Texture.ts` 注释明确 `format` 语义，默认仍为线性 `rgba8unorm`。输出侧：按用户约束不抽公共 WGSL chunk，`wpAcesFilmic()` / `wpLinearToSrgb()` 直接内联重复写入各独立 shader 文件（Lambert / Phong / PBR 两份函数都有，Basic / Skybox 只需 OETF），`Material.ts` / `Skybox.ts` 直接 `?raw` 导入各自完整 wgsl（曾短暂使用共享 presentation chunk，已按用户要求撤回并删除 chunks 目录）。Lambert / Phong / PBR 输出改为 `wpLinearToSrgb(wpAcesFilmic(linearColor))`；Basic unlit 与 Skybox 仅做 `wpLinearToSrgb()` 保持显示参考色，alpha 不编码。`Skybox.fromUrls` / `createProceduralSky` 的 cube 纹理改为 `rgba8unorm-srgb`，PBR IBL 采样自动线性化，Skybox 片元输出前做 sRGB OETF。验证：loader 格式单元测试 6 项全过（格式序列 srgb,linear,linear,srgb,linear，同图跨格式独立缓存、同格式复用、bitmap 释放）；真实 WebGPU 5 项全过（compute 数值：`wpLinearToSrgb(0.18/0.5/1)=[0.46136,0.73536,1.0]`、`wpAcesFilmic(1)=0.8038` 与 JS 公式误差 <1e-3；`rgba8unorm-srgb` 2D 纹理 + Mipmap、sRGB 程序化天空盒、Basic/Lambert/Phong/PBR 渲染均无 validation / uncaptured error）。**说明**：这是对观感的真实改动（光照/贴图亮度与色调会变化），本次仅做数值与校验测试，未做修改前后的视觉 A/B 截图；如需可按实际 demo 画面微调曝光/ACES 参数。Canvas 仍用 preferred format（通常非 sRGB），由片元着色器显式编码；`ForwardRenderer` 的 1×1×6 中性环境 fallback 仍是线性 `rgba8unorm`（仅作 IBL 常数占位）。

**位置**：`Texture.ts:87`（默认 `rgba8unorm`；`fromImageBitmap` 没有按用途选 sRGB 格式）、`GLTFLoader.ts:263-265`（所有贴图同一格式）、`pbr.wgsl:306-313`（只做 ACES Filmic，output 直接写 `finalColor`，没有做线性 → sRGB 的编码）；`lamber.wgsl:177`、`phong.wgsl:185` 甚至没有 tone mapping。`GPUContext.ts:60` 使用 `getPreferredCanvasFormat()`，通常是 `bgra8unorm`（非 sRGB）。

**问题**：

- glTF 的 baseColor / emissive 是 sRGB 编码的；用 `rgba8unorm` 采样后当线性值用，金属 / 介质的亮度、饱和度与参考实现会有可见偏差；
- PBR 输出 ACES 后没有做 sRGB OETF，画面会偏暗（典型 ACES 后还需要 `pow(color, 1/2.2)`）；Lambert / Phong / Basic 与 PBR 的色调处理不一致；
- 没有统一「线性工作空间」约定，后续加 HDR / Bloom 会更难统一。

**建议**：明确线性工作流：baseColor / emissive 用 `rgba8unorm-srgb`（或采样后手动 `pow(2.2)`），normal / MR 保持线性格式；所有材质统一在线性空间算光照，最后统一 tone mapping + sRGB encode（或 canvas 使用 sRGB 格式）。这是对观感影响较大的改动，建议先做 A/B 截图再定参数。

### M8　Node3D 层级不变量有三个边界漏洞

> **修复状态（2026-12-20）**：已修复。(1) `add(child)` 沿 `this` 的祖先链（含 `this` 自身）检查，若 `child` 是自身或祖先（`c.add(a)` / `b.add(a)` / `a.add(a)`）则直接 `return this`，不 remove 也不修改任何父子关系；合法 reparent（含子树移动）仍正常。(2) `updateWorldMatrix(updateParents=false, ...)` 在 `this.parent.worldDirty` 为真时仍先调用 `parent.updateWorldMatrix(true, false)` 结算父链再计算自身，避免用旧父矩阵后清掉自己的 `worldDirty`；`updateChildren=false` 留下的脏子树之后从根更新仍可修正，父链结算后不会重复递增 `worldMatrixVersion`。(3) `dispose()` 先 `this.parent.remove(this)` 解除自身与父节点的关系，再用 `this.children.slice()` 快照递归 dispose 并最终清空 children；每个子节点在 dispose 开头会从父 children 中摘除并置 `parent = null`，因此不会在 for-of 中因 splice 跳过兄弟节点，已销毁节点也不再残留于 `parent.children`。验证：纯 `Node3D` 临时测试 23 项全过——成环尝试被忽略且原 a→b→c 树不变、traverse 仍访问 3 个节点；父移动 1→10 后直接 `c.updateWorldMatrix()` 得到 c.x=12、g.x=12（旧实现会停在 3 并永久 stale）；直接更新孙节点得到 p=5,c=2→g.x=7,y=1；`updateChildren=false` 后 g 仍脏、随后从根更新修到 x=8；`dispose(root)` 销毁 5 个节点各一次且全部 parent=null / children 为空；非根子树 dispose 后从 `root.children` 摘除、兄弟保留；正常 reparent 不产生重复。

1. **`add()` 可形成环**（`Node3D.ts:92-101`）：只挡了 `child === this`，没有检查 child 是否为本节点的祖先。`a.add(b); b.add(a)` 之后 `updateWorldMatrix` / `traverse` 会无限递归。建议沿 `child` 的祖先链检查是否包含 `this`。
2. **局部 `updateWorldMatrix()` 可能留下过期世界矩阵**（`:81-87, 160-189`）：默认 `updateParents = false`。若父节点已 `setPosition` 变脏，直接调用子节点的 `updateWorldMatrix()`，子节点会用旧的父 `worldMatrix` 计算并清掉自己的 `worldDirty`；之后调用父的 `updateWorldMatrix()` 时父已变干净，子节点 `worldDirty` 也是 false，于是子节点永久保留旧世界矩阵。建议：`updateParents=false` 且祖先仍脏时也强制向上更新，或不要清掉子节点的 `worldDirty`；团队约定只从根更新并写进文档。
3. **`dispose()` 不解除父子关系**（`:247-253`）：清空 `children` 后没有 `child.parent = null`；外部持有的旧子节点仍指向已被清空的父节点。建议遍历时顺手清 parent。

### M9　PipelineCache 的 key 没有包含 `layout`

> **修复状态（2026-12-20）**：已随 M3 修复。`PipelineCache` 通过 `WeakMap<GPUPipelineLayout, number>` 给显式 layout 分配 ID 并放进 cache key，`undefined`（auto layout）使用 ID `0` 单独区分。PipelineCache 单测验证：同一配置但不同 explicit layout 创建不同 pipeline；相同 explicit layout 复用；auto layout 有独立缓存槽。源码位置见 M3 修复说明。

`PipelineCache.ts:57-74`：`cacheKey` 序列化了 shader / entry / buffers / colorFormat / depthFormat / cull / topology / blend / depth，但**没有 `config.layout`**（也没有 label）。两个配置只在 `GPUPipelineLayout` 不同时会命中同一个缓存，返回用另一个 layout 创建的 pipeline → 绑定组布局不匹配。目前各调用方的 shader 各不相同，暂时没撞上，但这是随时可能爆的隐性风险。建议用 `WeakMap<GPUPipelineLayout, number>` 给 layout 分配 ID 放进 key（`layout:"auto"` 也要单独区分）。

### M10　阴影质量参数多处硬编码

> **修复状态（2026-12-20）**：已修复。`ShadowMapManager` 新增自动/手动阴影边界：`autoFit` 默认 `true`，`SceneBatcher` 遍历时对所有不透明 caster（包含被主相机剔除、进入 `shadowOnlyGroupMap` 的 caster，排除透明物体）累计世界 AABB 并集；`update(light, casterBounds)` 以包围球半径 + `fitPadding`（默认 0.5）拟合正交相机并做 texel snapping，`near/far/lightDistance` 不再固定为 0.5/40/18。保留手动模式 `setShadowBounds({left,right,bottom,top,near,far,lightDistance})`、`useAutoShadowBounds()`，`autoFit` / `fitPadding` / `shadowBias` 可配置并递增 `settingsRevision`。FrameUniforms 的 `spotLightCountAndFlags.zw` 现在写入 `1/mapSize` 与按 `far-near` 归一化的 bias；**`lamber.wgsl` / `phong.wgsl` / `pbr.wgsl` 三份独立 shader 分别内联修改**，各自读取 `frame.spotLightCountAndFlags.z/.w`、各自补 `ndc.z < 0.0 || ndc.z > 1.0` 越界判断（未抽公共 WGSL chunk）。验证：真实 WebGPU 联合测试 50 项全过——3 类/大小 AABB 自动拟合后 8 个角点全部落在 NDC（x/y∈[-1,1]、z∈[0,1]）；亚 texel 平移后光源 VP 最大差 8.94e-8；`mapSize=512` 的 `texelSize=1/512`；Frame UBO `z=1/2048`、`w=depthBias` 与实际值一致；自动/手动/恢复切换、bias/padding 变更均正确触发重绘；全程无 validation / uncaptured error。

- `ShadowMapManager.ts:35`：正交相机固定 `[-8, 8] × [-8, 8]`、near 0.5、far 40；`:85-87` 光源位置固定 `target + direction * 18`。场景大于 ±8 时阴影直接被裁掉；目标物很小时 2048 贴图分辨率被浪费。
- 三份 WGSL 的 `calcShadow` 都把 `texelSize = 1.0 / 2048.0` 写死（`lamber.wgsl:106`、`phong.wgsl:95`、`pbr.wgsl:142`），而 `ShadowMapManager` 构造函数明明接受 `mapSize` 参数（`:30`）。一旦传入非 2048，PCF 偏移就是错的；改代码时也容易漏改三处。
- `outOfBounds` 只判断 `ndc.z > 1.0`，没有处理 `ndc.z < 0.0`（位于光源近平面之后）的情况（三份 shader 相同）。

**建议**：提供 `setShadowBounds()` 或根据场景包围球自动拟合（并做 texel 对齐防抖）；把 `texelSize`、`bias` 等放进 FrameUniforms；光照相机参数可配置；三份材质 shader 的 `calcShadow` 同步修改（按用户约束不抽公共 WGSL chunk，每种材质保持独立 wgsl、共享数学重复内联；见 M16 状态说明）。

### M11　阴影 Pass 每帧无条件重算 / 重绘

> **修复状态（2026-12-20）**：已修复。`SceneBatcher.prepareBatches` 新增返回 `shadowBounds` 与 `shadowCastersChanged`；caster 签名由遍历到的所有不透明 caster 的 `Mesh` 引用、`worldMatrixVersion`、`Geometry` 引用和新增的 `Geometry.version` 逐项组成（引用+版本比较，非累加哈希）。`Geometry.version` 在 `setAttribute` / `updateAttribute` / `setIndex` 成功时递增。`ForwardRenderer.render` 调整顺序：先 `prepareBatches`，再根据 `shadowCacheValid`、`settingsRevision`、光源 direction、target、caster 签名判断是否失效；仅失效时调用 `shadowManager.update()` 并录制 Shadow Pass，否则复用现有深度图；`enableShadows=false` 时跳过阴影 Pass 并将缓存标为无效，重新开启第一帧必定重绘。验证：真实 WebGPU 包装 `shadowManager.update/renderPass` 计数 50 项检查全过——首帧各 1 次，之后静态帧 0 次；移动主相机 / 改材质颜色、instanceColor、光源颜色强度、环境光 / 移动透明物体均 0 次；移动不透明 caster、`updateAttribute` 几何版本、切换 caster 可见性、切换 `material.transparent`、增删 caster、改光源方向、手动 bounds/target/fitPadding/shadowBias、关再开阴影各恰好 +1 次，随后静态帧回到 0 次；全程无 validation / uncaptured error。

`ForwardRenderers.ts:187-190` 每帧 `shadowManager.update()` 并上传 UBO；`:236-241` 每帧重画整个阴影 Pass；`ShadowMapManager.ts:124-136` 每个 batch 再走一次 pipeline 查找。即使**场景静止、光源未动、阴影目标未变**，也完整重做一遍。

**建议**：为场景维护聚合版本（例如根节点的 `worldMatrixVersion` 总和 + 光源 direction / target / enabled 的变更计数），无变化时跳过 `update` + 阴影 Pass，复用现有深度图；再配合 H2 的独立 caster 列表做光源视锥剔除。动画场景收益有限，静态展示 / 编辑器场景收益明显。

### M12　资源生命周期遗漏

> **补充修复（2026-12-20）**：解决 GLTF 成功加载后贴图随场景销毁的遗留泄漏。`Material.adoptTextures()` 用模块级 `WeakMap<Texture2D, refCount>` 接管 GLTFLoader 创建的贴图；`GLTFLoader` 对每个创建出的材质调用 `adoptTextures([baseMap, metallicRoughnessMap, normalMap, emissiveMap, occlusionMap])`。多材质共享同一 `Texture2D` 时按引用计数，只有最后一个材质 `destroy()` 才释放；`Mesh.destroySelf -> Material.destroy` 的既有场景 dispose 流程自动生效。`Texture2D.destroy()` 改为幂等，避免失败清理等路径重复 destroy。新增 `tests/gltf-texture-ownership.test.ts` 回归（Material 级共享引用计数、GLTF 两材质共享贴图在 `root.dispose()` 后仅销毁一次、失败清理仍只销毁一次）。

> **修复状态（2026-12-20）**：已修复。`ForwardRenderer.destroy()` 现在销毁 `fallbackEnvTexture`（1×1×6）。材质兜底纹理改为按 `GPUDevice` 共享：模块内 `WeakMap` + 引用计数，首个真正需要 fallback 的材质获取共享 `{white, flatNormal}`，所有标准材质与无贴图 PBR 共用同两份 1×1 纹理；PBR 五张贴图全部提供时不创建任何 fallback；`Material.destroy()` 只释放自己的引用，最后一个引用释放时才销毁共享纹理并清除 `WeakMap` 项，重复 destroy 安全，之后新材质可重新获取。`GLTFLoader.buildScene` 先遍历当前 `scene` 的节点图得到可达 mesh / material 集合，只构建可达 mesh、只为可达 material 解码贴图与创建材质（不可达资源不再创建 GPU 对象）。`Skybox.fromUrls` 改为逐张检查 `res.ok`，fetch / createImageBitmap / copyExternalImageToTexture / Skybox 构造任意一步失败都会在 `finally` 关闭已创建的 bitmap，复制/构造异常时还会销毁已创建的 cube texture；成功路径同样在 finally 关闭全部 bitmap。验证：假 device 单元测试 23 项全过——5 个材质（3 标准 + 2 PBR）只建 2 张共享 fallback、绑定组引用同一纹理、destroy 一个不影响其他引用、最后一个释放各销毁一次、重复 destroy 安全、重新获取有效；全贴图 PBR / 带图标准材质建 0 张 fallback；GLTF 仅解码可达 material 的 1 张图片且只构建可达 mesh（3 个顶点缓冲）、不可达材质/网格不创建资源；Skybox HTTP 失败关闭已有 bitmap、后续 decode 失败关闭前序 bitmap、copy 第 3 层失败关闭全部 6 个 bitmap 并销毁 cube texture、成功关闭全部 6 个并只创建 1 张 texture。真实 WebGPU 4 项全过：5 个无贴图材质共享 fallback 渲染两帧、`renderer.destroy()`（含 fallbackEnvTexture / skybox / shadow 资源）均无 validation / uncaptured error。

- `ForwardRenderers.ts:66-89` 创建的 `fallbackEnvTexture` 在 `destroy()`（`:454-461`）里**没有 destroy**，释放渲染器后 1×1×6 的纹理仍在。
- 每个无贴图的标准材质各自建一张 `ownedFallbackTex`（`Material.ts:153-159`）；每个 PBR 材质各自建 `fallbackWhiteTex` + `fallbackFlatNormalTex`（`:402-414`），即使 baseMap 存在，white 纹理仍会创建。材质多时浪费 GPU 对象，建议按 device 共享兜底纹理（只在销毁 renderer/device 时销毁一次）。
- `GLTFLoader.ts:250-273` 预加载的所有贴图里未被使用的部分没有 `destroy()`（见 H3）。
- `Skybox.fromUrls`（`Skybox.ts:73-112`）某张图失败时，前面已 `createImageBitmap` 的 bitmap 不会 `close()`；`res.ok` 也未检查。

### M13　GLTF 贴图流程的健壮性与能力缺口

> **修复状态（2026-12-20）**：已修复。加载顺序为可达性过滤（M12）→ 收集可达材质引用的 source → `Promise.allSettled` 并发解码每个唯一 source 一次 → 创建纹理/材质/几何体。`image.bufferView` 与 `image.uri`（data URI、相对/绝对外部 URL）均支持；`load(url)` 把 `url` 传给 `parseGLB(buffer, factory?, baseUrl?)`，相对 baseUrl 会先基于 `location.href` 解析为绝对地址再解析 image.uri。纹理 GPU 上传 / Mipmap 生成仍逐张同步执行，但 CPU bitmap 解码已并发且同 source 不再重复解码。`textures[i].sampler` 现解析为 `GPUSamplerDescriptor`：mag 9728/9729 → nearest/linear，min 9728/9729 → 无 mipmap（`generateMipmaps=false`，mipLevelCount=1），9984/9985/9986/9987 → 对应 min/mipmap 组合，wrapS/T 33071/33648/10497 → clamp-to-edge/mirror-repeat/repeat，缺省值按 glTF 规范（LINEAR / LINEAR_MIPMAP_LINEAR / REPEAT）；纹理缓存 key 加入 sampler 配置，同一 source 使用不同 sampler 时各自创建带正确采样器的 `Texture2D`。`alphaMode: "MASK"` / `alphaCutoff`（默认 0.5）已支持：`BaseMaterialOptions.alphaCutoff` 进入 `Material`，四份独立 shader 各自新增 `alphaParams: vec4<f32>` 并在 `alphaCutoff > 0 && alpha < alphaCutoff` 时 `discard`；材质 UBO 变为 Basic/Lambert 8 floats、Phong 12 floats、PBR 16 floats；BLEND 仍设 `transparent=true` 且关闭 depthWrite。另支持 `KHR_materials_emissive_strength`（乘入 emissiveFactor）。失败清理：`buildScene` 外层记录本次创建的 textures / geometries / 内置 materials / bitmaps，任何步骤抛错时释放 GPU 资源并关闭 bitmap；自定义 `materialFactory` 返回的材质归调用方，不重复 destroy。`parseGLB` 校验 `<12` 字节、chunk header 越界、chunkLength 超过剩余长度，均抛出可读 Error 而非原生 RangeError。验证：假 device 单测 22 项全过（3 项 GLB 越界；data URI 原样 fetch、相对 image.uri 基于 baseUrl 解析；3 个唯一 source 仅 3 次 bitmap 解码且全部 close；同图不同 sampler → 2 张纹理；格式/顺序 sRGB-linear-linear-sRGB、mipLevelCount 1/1/2/2；采样器描述符 nearest/linear/mipmapFilter/clamp/mirror-repeat 转换；MASK 0.35 → transparent=false+cutoff=.35、BLEND → transparent=true+cutoff=0；中途 invalid accessor 失败后 texture/buffer 全销毁、bitmap 关闭；fetch 500 失败关闭已解码 bitmap 且无纹理残留；四类材质 UBO 长度 8/12/16 且 cutoff 位于末尾 offset 4/8/12，setter clamp [0,1]）。真实 WebGPU 3 项全过：四类材质带 `alphaCutoff=0.5` 编译并渲染两帧，无 validation / uncaptured error。**仍为 Roadmap**：`KHR_texture_transform`、Draco / Meshopt / KTX2 压缩解码未实现。

`GLTFLoader.ts:250-273` 的图片解码是 `for ... of` 里逐个 `await createImageBitmap`，且每张都立刻 `Texture2D.fromImageBitmap`（内部还会 submit 一次 Mipmap 生成命令），贴图多时加载时间线性累积；`buildScene` 途中任何一步抛错，之前创建好的纹理 / 几何体 / 材质都不会清理（没有 `try/catch/finally`）。

能力边界：只认 `image.bufferView`，`image.uri`（data URI 或外部路径）直接变 `null`；`textures[i].sampler` 被忽略（永远 repeat + 线性 Mip）；`alphaMode: "MASK"` 与 `alphaCutoff` 未实现（`GLTFLoader.ts:302` 只判断了 `BLEND`，半透明裁切会变不透明）；`KHR_texture_transform`、`KHR_materials_emissive_strength`、Draco / Meshopt / KTX2 未支持（可列入 Roadmap）。另外 `parseGLB` 没有校验 chunkLength 是否越过 buffer 尾部，畸形文件会抛原生 RangeError 而不是可读错误。

### M14　OrbitControls / Camera 每帧路径与初始目标

> **后续修复（2026-12-20）**：`OrbitControls.onPan` 不再读取上一帧 `camera.viewMatrix`，改为从当前实际球坐标 `yaw/pitch` 推导 right/up（基向量与 lookAt 的 viewMatrix 同源）：`right=(cos yaw, 0, -sin yaw)`、`up=(-sin yaw·sin pitch, cos pitch, -cos yaw·sin pitch)`，消除 `controls.update` 后同帧旋转再 pan 使用旧方向的问题。`tests/camera-controls.test.ts` 新增回归：先让 `camera.viewMatrix` 保持旧朝向，再调用 `onPan` 并通过公开 `target` 验证平移方向与当前朝向一致且不同于旧 viewMatrix 推导结果（29 项全过）；`npm test` 现在先运行 `tests/tsconfig.json` 类型检查，测试不再直接访问 private 字段。

> **修复状态（2026-12-20）**：已修复。`OrbitControls.update(dt = 1/60)` 改为帧率无关指数阻尼：`dampingFactor`（默认 0.12）作为 60Hz 参考帧的每帧比例，`lambda = -ln(1 - factor) × 60`，实际 `alpha = 1 - exp(-lambda × dt)`；`dt` 限制在 `[0, 0.1]` 秒（NaN 回退 1/60）；禁用阻尼时仍即时吸附，数值收敛阈值 1e-6。记录上一次已写入相机的 yaw/pitch/radius/target 与 `hasAppliedCamera`：只有状态变化、target 变化（含 `setTarget` / 直接改 target）或首帧才调用 `setPosition().lookAt()`，收敛后的静态帧不再标脏相机。四个 demo 的 rAF 循环都改为用时间戳计算 dt 传入 `controls.update(dt)`。初始目标：`PerspectiveCamera` 新增 `isLookAtActive` 与 `getLookAtTarget(out?)`（返回拷贝）；`OrbitControls` 构造函数在相机已 lookAt 时以该目标为球心，`syncFromCamera()` 仍保留手动 target 反推工作流的旧语义。Camera 每帧路径：`PerspectiveCamera` / `OrthographicCamera` 缓存复用 `eye: Vec3`（不再 `vec3.fromValues` 每帧分配）；`PerspectiveCamera.updateCameraMatrices()` 以 `worldMatrixVersion + useLookAt 模式 + projectionVersion` 作为缓存键，未变化的稳态直接提前返回，位置/父级变化、lookAt、cancelLookAt、`updateProjectionMatrix()` 均正确失效。验证：纯逻辑单测 27 项全过——lookAt(1,2,3) 构造控制器后 target/radius/yaw/pitch 正确；未 lookAt 的手动 target + syncFromCamera 保留 target；60Hz 与 144Hz 跑同样 0.25s yaw/pitch 一致（差 <1e-6），与 `1-exp(-lambda*dt)` 公式一致；`update()` 默认等于 `update(1/60)`；`update(10)` 等价 `update(0.1)`；关闭阻尼即时吸附；稳态连续更新无 setPosition/lookAt，旋转/收敛后重新计数仍为 0，`setTarget` 后下一帧重新写入；view/VP 哨兵证明未变化时跳过、位置/lookAt/投影/cancelLookAt 变化时重算；OrthographicCamera 正常。真实 WebGPU 集成测试 6 项全过：ForwardRenderer + OrbitControls 阻尼旋转 8 帧相机 VP 有变化、120 次更新后收敛、稳态 VP 不再变化、全程无 validation / uncaptured error。

- **阻尼与帧率相关**：`OrbitControls.ts:133-158` 的 `value += (target - value) * dampingFactor` 是每帧固定比例，60Hz 与 144Hz 的手感和收敛速度不同。建议按 dt 用 `1 - Math.exp(-lambda * dt)`。
- **每帧都标脏相机**：`update()` 结尾（`:169-171`）总是 `setPosition() + lookAt()`，即使已经收敛到目标附近；`lookAt` 不 `cancelLookAt`，`PerspectiveCamera.updateCameraMatrices`（`Camera.ts:81-92`）每帧都走 `mat4.lookAt` 并 **`vec3.fromValues` 新建眼睛向量**（`OrthographicCamera` 在 `:248-253` 同样每次新建）。README 强调的 zero-GC 只覆盖了视锥，建议缓存 `eye: Vec3`，并在没有输入且已收敛时跳过更新。
- **初始目标假设**：`syncFromCamera()`（`:41-69`）只从相机位置反推球坐标，target 用的是自身默认的 `(0,0,0)`（`camera.target` 是 private，控制器读不到）。如果相机在构造控制器前 `lookAt(1,2,3)`，第一次 `update()` 会把相机拉向原点观察，画面跳变。建议构造函数接受 `target`，或让相机暴露 `getLookAtTarget()`。
- ~~另外 `onPan` 用的 `camera.viewMatrix` 是上一帧的，同一帧先 rotate 再 pan 会有轻微滞后，一般可接受。~~ 已修复（见上方后续修复）：改为从当前 yaw/pitch 推导 right/up。

### M15　Box3 / boundingBox 的逐顶点 CPU 计算

> **修复状态（2026-12-20）**：已修复。`Box3.setFromObject(root, precise = false)` 默认走快速路径：对每个仍存在 CPU `position` 的 Mesh，把其缓存局部 `geometry.boundingBox` 的 8 个角点乘上相对 root 的矩阵 `invRootWorld × node.worldMatrix`，用标量 min/max 直接合并为 root 本地空间 AABB（不再逐顶点 `vec3.transformMat4` / `expandByPoint`）。快速路径是保守包围盒（旋转后的 OBB 包围盒略大于真实紧致 AABB），作为剔除/适配包围体足够；`precise = true` 回退逐顶点变换，同样改为直接下标与标量矩阵运算。空 `positions` 仍跳过（保持旧语义），root 自身是 Mesh 也包含在结果中。`fitModelToSize(model, targetSize=2.0, precise=false)` 透传 precise，并注明会覆盖 model 根节点 position/scale 的既有设计。`Geometry.boundingBox` 改为一次扫描 `positionData` 的标量 min/max，去掉每顶点 `.at()` 与 `expandByPoint` 调用；仍惰性缓存，`updateAttribute(position)` 失效逻辑与空几何 `[-0.5,0.5]^3` 兜底保持不变。验证：纯逻辑单测 16 项全过——手工 4 点 AABB 正确、缓存复用同一 Box3、updateAttribute 后新 bounds 生效、空几何兜底；5 万顶点随机数据与参考扫描逐分量 f32 一致；无旋转场景 fast == precise == 手工期望；45° 旋转三角网格 precise 与逐顶点手算一致，fast 为保守 AABB 且 maxY 从 √0.5 扩大到 √2，并完整包含 tight；root 世界平移不影响 root-local 结果；空 root 为空盒，root 自身 Mesh 可被包含；fitModelToSize 仍包装/缩放模型并接受 precise 参数。

`BoundingBox.ts:93-126` 的 `setFromObject` 对每个 Mesh 的每个顶点做一次 `vec3.transformMat4` 再 `expandByPoint`（`fitModelToSize` 时对每个模型至少几千到几万次）。其实每个 Mesh 的 `geometry.boundingBox` 已经缓存了局部 AABB，常见做法是变换 8 个角点再合并（对旋转后的精确 AABB 会略松，但作为包围体完全够用）。只有确实需要「紧致 AABB」时才回退到逐顶点。`Geometry.boundingBox` 的循环（`Geometry.ts:254-273`）用了 `.at()` 与 `Math.min/Math.max` + `vec3.set`，在百万顶点级别的计算可以改成直接下标读写的紧循环。`fitModelToSize` 会覆盖根节点原有 position / scale（按当前设计如此），对已带非单位变换的根节点需注意。

### M16　WGSL 公共片段重复 + 一个指向不存在文件的死模块

- `ShaderPreprocessor.ts:1-2` 从 `../shaders/chunks/common.wgsl?raw` 与 `shadow.wgsl?raw` 导入，但 `src/shaders/chunks/` 不存在（`Test-Path` 为 False）。目前没有入口 import 它，所以 `tsc` 因 `vite/client` 的 `*?raw` 通配声明而通过；**一旦有人用 `preprocessShader`，Vite 会因找不到文件报错**。要么删掉它，要么补上 chunks 并真正接入。
- `FrameUniforms` / `PointLight` / `SpotLight` / `ObjectMatrices` 与 `calcShadow` 在 `lamber.wgsl`、`phong.wgsl`、`pbr.wgsl`（以及 `basic.wgsl`、`shadowDepth.wgsl` 的结构体）里复制了多份；README 里「ObjectMatrices 128B」的过时描述就是这种漂移的结果（实际 144B，见 D1）。建议把共享结构体、`calcShadow`、`texelSize` 抽成 `chunks/`，用 `preprocessShader` 展开；或者 build 时生成一份。改其中一处时其余几处要同步。

> **状态（2026-12-20）**：**M16 按用户要求整体忽略，不作为后续修复项。** WGSL 不抽公共 chunk、不做 TS 字符串拼接；每种材质保持独立一个 `.wgsl` 文件，即使共享变量、结构体、函数也必须在各自文件中重复内联。`ShaderPreprocessor` 不删除、不补 chunks、不接入构建。M16 的“抽 chunks”建议作废；M10 的 `calcShadow` / `texelSize` / `bias` 修改必须在三份材质 shader 中分别同步，M7 曾短暂引入的 `presentation.wgsl` 共享 chunk 已撤回并删除。

### M17　防御性校验与设备丢失处理不足

> **修复状态（2026-12-20）**：已修复。输入校验：(1) `Geometry.setAttribute` 在修改 `positionData` / 旧缓冲之前校验 `itemSize` 必须是 1–4 整数、`data.length % itemSize === 0`、与已有属性的顶点数一致；失败抛出带属性名 / 数量的 RangeError 且不产生任何状态变化（不销毁旧 buffer、不清包围盒、不递增 version）。`Geometry.setIndex` 在有属性时检查最大索引 < vertexCount，失败保留旧 IndexBuffer。`VertexBuffer` 在分配 GPU buffer 前校验 `arrayStride` 为正的 4 的倍数、`data.byteLength` 可被 stride 整除，保证 `vertexCount` 为整数。(2) 动态缓冲 `DynamicBufferBase.assertElementValues` 拒绝单次写入超过 `elementFloatCount` 的 `values`；`DynamicStorageBuffer.push` / `DynamicUniformBuffer.allocateAndWrite` 在 `ensureCapacity` 与推进游标前调用，失败不污染状态；短于对齐槽位仍允许（256B 对齐的 mat4 uniform）。`DynamicVertexBuffer.pushVertices` 保持 elementFloatCount 整数倍校验。错误处理：(3) `GPUContext` 构造时监听 `uncapturederror` 与 `device.lost`；`create(canvas, label="GPUContext")` 可传标签，新增 `GPUContextErrorInfo`、`onError(listener)`（返回退订函数）、`isDeviceLost`、`lastError`、`lostInfo`、`deviceLost`。未捕获错误日志为 `[WebGPU uncaptured error] <label>: <message>` 并带原始 GPUError；`device.lost`（非主动 destroy / 非 reason="destroyed"）设置状态、通知 listeners，并在 DedicatedWorker 中自动 `postMessage({type:"gpu-error", kind:"device-lost", label, reason, message})`；`main.ts` 收到后显示不可忽略的设备丢失错误浮层（不自动重建 device，提示刷新页面）；主动 `gpu.destroy()` 导致的 destroyed 不触发错误事件/主线程通知。验证：假 device 单测 38 项全过（itemSize 0/5/-1/2.5/NaN 拒绝；长度不整除拒绝且 state 不变；不同属性顶点数不一致拒绝且旧 buffer 不销毁；非法 position 替换保持原 positions/version；color itemSize4 正常；VertexBuffer 非法 stride/长度不创建 buffer、合法 vertexCount 整数；setIndex 越界抛 RangeError 且旧索引保留、Uint32 有效；storage/uniform 超长拒绝不推进 count/uniform cursor，短写仍允许；pushVertices 非整数倍拒绝不推进 vertexCount；GPUContext uncapturederror 的 label/message/onError/console 日志；device.lost 状态/listener/lostInfo 与 worker postMessage 形状；退订生效；主动 destroy 抑制 destroyed 事件）。真实 WebGPU 集成 4 项全过：使用新 GPUContext 加载真实 DamagedHelmet.glb（GLTF + Geometry 校验 + fitModelToSize + PBR/天空盒渲染）两帧无 validation / uncaptured error，正常路径 `isDeviceLost=false, lastError=null`，主动 `gpu.destroy()` 不产生 device-lost 错误。**未实现**：设备丢失后自动重建整个 device / 场景（当前只通知 + 浮层提示刷新）。

- `Geometry.setAttribute`（`Geometry.ts:92-154`）：不校验 `itemSize`（1–4 之外会拼出非法 `float32x5` / `float32x0` 格式）、不校验 `data.length` 能否被 `itemSize` 整除、不校验各属性顶点数一致；`VertexBuffer.vertexCount = data.byteLength / arrayStride`（`StaticBuffers.ts:73`）可能是小数。
- `DynamicStorageBuffer.push` / `DynamicVertexBuffer.pushVertices` 没有校验 `values.length` 是否符合元素大小，过长会 `data.set` 越界或写到下一个槽位。
- `GPUContext.create`（`GPUContext.ts:37-68`）没有监听 `device.lost`，也没有 `uncapturederror` 之外的错误恢复 / 提示；只打印 `message`，不带 `label` / 上下文。
- 建议：加 `assert` / 可读的 throw；把验证错误的 label 打全；在 worker 中把 `device.lost` 通知主线程（显示错误浮层或重建 device）；对 `setAttribute` 的非法输入写单测。

---

## 五、低成本优化建议（L）

- **L1　删除 `uploadLights` 的重复 / 不可达分支**（✅ 已修复，2026-12-20）：已删除永远不可达且缺 binding 5/6 的第二个 `if` 分支，只保留 7 项完整绑定路径；`tests/renderer-stats.test.ts` 校验所有 ForwardRenderer frameBindGroup 都含 binding 0..6。原问题：`ForwardRenderers.ts:330-355` 的第一个 `if` 已覆盖 `!frameBindGroup`、点 / 聚光 buffer 变更和 envView 变更；`:357-378` 的第二个 `if` 条件是其子集，永远进不去。更危险的是它构造的 bindGroup **缺 binding 5、6**（layout 要求 7 个 entry），若将来重构让条件命中会直接验证失败。直接删掉即可。
- **L2　不透明批次排序**（✅ 已修复，2026-12-20）：`ForwardRenderer.orderOpaqueBatches()` 在录制主 Pass 前，对不透明批次按实际解析出的 **pipeline → Geometry → 材质 BindGroup** 排名做稳定排序（`sortOpaqueBatches` 默认开启，可关闭做 A/B）；同一管线内按 Geometry 分组以复用顶点 / 索引绑定，再让同材质绑定组相邻，不改变透明批次的相机深度排序。`getOrCreatePipeline()` 从 `drawBatchList` 抽出供排序与绘制共用。新增 `tests/renderer-stats.test.ts` 回归：3 个材质 / 3 个 Geometry（P1、P2、P1 布局）排序后主 Pass `pipelineSwitches` 从 3 降到 2；另一个含同 Geometry 多材质的场景排序后 `vertexBindCalls` / `indexBindCalls` 从 3/3 降到 2/2（配合绑定缓存）。
- **L3　阴影 Pass 的顶点布局可裁剪**（✅ 已修复，2026-12-20）：`Geometry` 新增 `getPositionVertexBufferLayouts()`（按 position 属性版本缓存 `[position layout]`，作为 slot 0 的布局描述）、`bindPosition(pass, cache, stats)`（只 `setVertexBuffer(0, position)` + 索引缓冲）；`ShadowMapManager.renderPass` 改用 position-only 布局 / 绑定并缓存上一管线（仅切换时 `setPipeline`），每 Pass 复用独立 `GeometryBindCache`。PipelineCache 的 vertexBuffer key 对应 position-only 布局，真实 WebGPU 编译验证通过。`tests/renderer-stats.test.ts`：主 Pass 3 个属性 → `mainVertexBindCalls=3`，阴影同几何体 → `shadowVertexBindCalls=1`、`shadowIndexBindCalls=1`、`shadowPipelineSwitches=1`；真实 WebGPU 冒烟首帧主 Pass 12 次 vertex bind / 4 次 index bind，阴影 Pass 4 个批次只 3 次 vertex bind / 3 次 index bind / 1 次 pipeline switch（Geometry 绑定缓存命中），静态第二帧阴影 draw=0，移动 caster 后阴影重绘（4 draw / 3 vertex bind）。
- **L4　按材质特性编译特化管线**（✅ 已修复，2026-12-20）：遵守“每个材质独立 `.wgsl`、不抽公共 chunk、不做 TS 字符串拼接”约束，使用 WGSL pipeline-overridable constants：`basic.wgsl` / `lamber.wgsl` / `phong.wgsl` 各自声明 `override hasBaseMap: u32 = 1u`；`pbr.wgsl` 声明 `hasBaseMap` / `hasMetallicRoughnessMap` / `hasNormalMap` / `hasEmissiveMap` / `hasOcclusionMap`。无贴图时跳过对应 `textureSample` 与 `perturbNormal`（含 `dpdx/dpdy` / TBN 求逆平方根）：baseMap 缺失用 `mat.baseColor * instanceColor`（等价白兜底）、MR 缺失用 `mat.pbrFactors`、normal 缺失用几何法线、emissive 缺失用 `mat.emissiveFactor`、occlusion 缺失用 1。`Material.getPipelineFeatureKey()` / `getPipelineConstants()` 给出位掩码与 fragment constants（Basic/Lambert/Phong bit0=baseMap；PBR bit0..4=五张贴图）；`PipelineConfig.fragmentConstants` 纳入 PipelineCache key（key 按名称排序规范化）并只传给 fragment stage；`ForwardRenderer.getOrCreatePipeline()` 改为每 Geometry 的 `Map<featureKey, variant>`，按实际 map 组合缓存并复用，贴图切换不会误用旧管线，切回原组合命中旧变体。阴影仍使用 H1 的运行时 uniform 分支（已有 early return；未额外生成阴影开/关两套管线）。验证：`npm test` 38 项全过（新增 4 项 `material-specialization.test.ts`：Basic/Lambert/Phong baseMap 0/1、PBR 五张 map 位掩码与 constants、PipelineCache fragmentConstants 纳入 key 且对象属性顺序不影响命中并传给 fragment、ForwardRenderer 贴图切换生成不同变体且切回复用原变体）；真实 WebGPU 8 项全过（Basic/Lambert/Phong 无贴图、Basic+贴图、PBR 无贴图/仅 normal/五张贴图全部真实编译渲染；PBR normalMap 与 Basic baseMap 运行期 on/off 均无 validation / uncaptured 错误；同组合打回复用原管线）。
- **L5　主线程输入与错误提示**（✅ 已修复，2026-12-20）：`main.ts` 的指针拖拽改为记录 `dragPointerId`，`pointerup` / `pointercancel` / `lostpointercapture` / 窗口 `blur` 统一调用 `releaseDrag()` 复位，释放捕获前检查 `hasPointerCapture` 并 try/catch；文件选择与拖拽的 `File.arrayBuffer()` / `worker.postMessage` 失败均 catch 并显示 toast。新增非阻塞 `showToast()`（最多叠 3 条、错误 8s / info 4s 自动消失、1s 内重复消息去重）以及 worker `error` / `messageerror` 监听；`workerErrorReporting.ts` 提供 `installWorkerErrorReporting()`（捕获 worker 未处理 Promise rejection）与 `reportWorkerError(error, source)`，已接入全部 12 个 demo worker；pbrTest / gltfTest 的 .glb 加载 catch 使用 `reportWorkerError(err, "glb-load")`，主线程收到 `{type:"app-error", source, message}` 后显示「模型加载失败」/「渲染线程错误」toast。GPU device-lost 全屏浮层保持原样。验证：`npm test` 34 项全过（新增 2 项 workerErrorReporting 单测：unhandledrejection → app-error payload、Error/string/plain-object 格式化）；真实无头 Edge DOM 冒烟 11 项全过（pointercancel / lostpointercapture 后不再发 orbit/pan；worker error/messageerror/app-error toast；有效 .glb 拖拽仍发送 `load-glb-buffer` 且 transfer 1；`File.arrayBuffer` rejection 被 catch 并显示 toast；GPU device-lost 浮层仍正常）。
- ~~**L6　Electron 侧的小优化**~~：已随 Electron 桌面端移除而作废（`electron/`、`dist-electron/`、相关依赖与 Vite 插件均已删除）。
- **L7　加测试与计时工具**（✅ 已完成 Node 单测部分，2026-12-20）：已建立 `tests/`，`npm test` 先执行 `tests/tsconfig.json` 类型检查，再使用 Node 内置 `node:test` + esbuild（自定义 `.wgsl?raw` 插件）运行，当前 **55 个测试全部通过**，覆盖 Buffer 4 字节对齐、动态缓冲脏区间 / 扩容重传 / 长度校验、Geometry 输入校验 / setIndex 范围 / boundingBox / updateAttribute、Box3 fast+precise、Node3D 环 / 脏父链 / dispose / traverseVisible、Camera view 缓存、OrbitControls 帧率无关阻尼与 onPan 当前朝向、GPUContext device.lost / uncaptured error 通知、Material dirty / alphaCutoff / 共享 fallback / 贴图所有权、GLTFLoader GLB 边界 / sampler / image.uri / alphaMode / node.matrix / 场景贴图释放、Frustum、ForwardRenderer 统计 / L2 排序 / 绑定缓存 / 阴影 position-only 裁剪、workerErrorReporting 错误桥、材质特化 feature key / fragmentConstants、RenderTarget HDR 目标创建/resize/回滚/销毁与 ForwardRenderer HDR 目标生命周期、渲染参数归一化 / apply-capture 往返、主聚光灯阴影 Pass 调度 / 缓存 / 设置范围、Skeleton 矩阵 / AnimationMixer 插值 / Geometry skin 属性 / 权重归一化 / 合成 glTF skin+animation 解析、应用层拆分后的 engine→app/demos 导入边界 / Demo Registry 回退、RenderPassGraph 拓扑排序/isActive/timing/dispose 与 ForwardRenderer 自定义 Pass 注册。另已固化 `npm run test:gpu` 真实浏览器回归：`tests/gpu/scenarios/` 下 `renderer`（L2/L3/L4/统计/静态阴影/HDR 输出/Bloom 开关/resize，13 checks）、`gltf`（真实 DamagedHelmet 加载渲染 + `scene.dispose()` 触发 5 张贴图销毁，6 checks）、`hdr`（TonemapPass rgba16float→rgba8unorm 像素回读：0.18→141、alpha 0.5→128、4.0→252、exposure×2 时 0.18→188，5 checks）、`bloom`（BloomPass 8×8 亮块像素回读：3 passes、暗邻 26→201、高阈值抑制、关闭路径一致，6 checks）、`visual`（真实 ForwardRenderer HDR 目标像素回读：不透明线性色 / 透明 0.5 alpha 线性混合 / Tonemap 端到端 / 阴影暗像素差异，5 checks）、`spot-shadow`（主聚光灯透视阴影：Pass 调度 / 缓存复用 / 关闭重开 / 移动光源 / 方向光+聚光灯双 Pass / 200 像素变暗，7 checks）、`skinning`（真实 Fox 24 关节 / 3 个 AnimationClip：HDR 像素随姿势变化、蒙皮阴影每帧重绘，5 checks）、`screenshots`（160×120 golden PNG 容差对比：HDR + Bloom + 透明混合 + clearColor；`--update-golden` 可重建，4 checks）、`gpu-timing`（timestamp-query 实测 shadow/main/bloom/tonemap GPU ms：静态 0.094 / 阴影失效 0.239 本机示例，7 checks）、`ui`（FakeWorker DOM pointer/worker/toast + 渲染参数面板折叠 / 滑块消息 / 开关联动 / 重置 / 快照同步，17 checks）、`benchmark`（64 实例 + 12 不透明批次 + 6 透明物体；稳态 13/6/13 批、19 main draw；L2 A/B vertex bind 12 vs 39、index bind 4 vs 13、material switch 19 vs 11，4 checks），共 11 场景 79 checks；runner 自动探测 Edge/Chrome、esbuild 打包、本地 HTTP、失败 exit 1。示例基线见 `tests/gpu/README.md`（CPU 墙钟、非 GPU timestamp；本机数据仅参考）。**仍待补**：CI 中真实 GPU job 接入；更多 GPU / 驱动上的 golden 抽查与视觉调参。

---

## 六、README 需要修订的条目（D）

| 编号 | README 位置 | 现状描述 | 建议 |
| :---: | :--- | :--- | :--- |
| **D1**（✅ 已修复） | `readme.md:89-91`、`:131` | `@group(2)` 写的是 128 Bytes / 物体（model + normalMatrix） | 实际为 **144 Bytes**（`SceneBatcher.ts:19` `Float32Array(36)`、`:45-51` 传入 144）：`model` + `normalMatrix` + `instanceColor: vec4<f32>`。已修复（2026-12-20）：README 已补上 `instanceColor` 字段与 144 字节说明 |
| **D2**（已随 M4 解决） | `readme.md` 动态缓冲「脏切片局部上传」 | 已实现基于差异比较的脏区间上传：未变化元素不写 GPU、仅写变化区间、扩容后全量重传；README 已补充为「差异比较的脏区间局部上传」 |
| **D3**（已随 H3 修复） | `readme.md:27`、`:181` | GLTFLoader「完整 PBR 贴图提取」「还原……完整 PBR 贴图集」 | 已修复：loader 现读取 `baseColor` / `metallicRoughness` / `normal` / `emissive` / `occlusion` 五类贴图与对应因子，默认非 Unlit 材质走 `PBRMaterial`；README 已补全贴图与因子清单、按需解码说明 |
| **D4**（✅ 已修复） | `readme.md:175` | PBR「基于天空盒 Mipmap 的 IBL 真实环境漫反射与镜面反射」 | 实现是基于 mip 层的近似（`pbr.wgsl:244-265` 的 `envBRDF` 标量近似，无预卷积 / 无 BRDF LUT）；`Skybox.fromUrls` 还不生成 mip。已修复（2026-12-20）：README 改为近似 IBL 环境光照（mip 反射 + 标量 `envBRDF`，无预卷积 / BRDF LUT），并注明 `Skybox.fromUrls` 6 图模式不生成 mip、粗糙度反射不模糊 |
| **D5**（✅ 已修复） | `readme.md:131` | Pass 2 主通道的 @group(0) 绑定只列了 5 项（frameUBO、点光、阴影深度、阴影采样器、聚光） | 同文档上方虽写了 binding 5/6，但 Pass 表漏了 `envMap`（binding 5）与 `envSampler`（binding 6）；已修复（2026-12-20）：README Pass 2 已补 `envMap` (binding 5) 与 `envSampler` (binding 6) |
| **D6**（✅ 已修复） | `readme.md:160` | 「按着色器源码与管线状态哈希复用」 | 实际是 `JSON.stringify` 整个配置（含整段 shader 源码）当字符串 key，不是哈希；已修复（2026-12-20）：M3 后 README 已改为 shader module / pipeline layout 数值 ID + 管线状态的轻量配置 key（无整段 WGSL、无「哈希」表述） |

> 另外 `readme.md:158` 的「采样器全局缓存池」、`:185` 的「法线逆转置矩阵版本缓存」「Arvo 18 次乘法」、`:186` 的「正面剔除 ShadowPass」、`:178` 的「全屏大三角形 depth=1.0」都与代码一致，无需改动。

---

## 七、做得好的地方（建议保留的设计）

- **三频绑定组**（帧 / 材质 / 物体）划分干净，`@group(1)` 用 `WeakMap<GPUDevice, GPUBindGroupLayout>` 复用，`ForwardRenderer` 也有 pipelineLayout 缓存，方向是对的。
- **动态缓冲**基类抽取合理：统一容量检查、2 倍扩容、切换缓冲后重建 BindGroup、并延迟 destroy；静态 / 动态统一接口契约。
- **脏标记体系**：`localDirty` / `worldDirty` 剪枝、`worldMatrixVersion` + WeakMap 缓存法线逆转置矩阵，静止物体跳过了最贵的 `mat4.invert`；`instanceColor` 放进每物体 storage 避免了「染色就破合批」。
- **视锥剔除**：Gribb-Hartmann 平面提取正确用了 WebGPU `[0,1]` 的近平面行；`intersectsBox` 用中心 / 半长投影半径，无对象分配；`transformBoxFast` 的 Arvo 变换是零分配的。
- **纹理侧**：`ImageBitmap` 在拷贝后立刻 `close()`；Mipmap 生成器按设备 + 格式缓存 pipeline、用单个 `submit` 生成整条 mip 链；`SamplerCache` 避免重复创建。
- **`GLTFLoader` 的 `quatToEulerYXZ`** 分解顺序与 `Node3D` 的 `Ry * Rx * Rz` 约定一致（这一点推导核对过）；`createPlane` / `createSphere` / `createBox` 的索引与 UV 朝向基本正确；`Skybox` 用 3 顶点全屏三角形、剥离平移后的逆 VP 输出 depth 1.0 是标准做法。

---

## 八、建议的修复顺序与验收

### 第 1 批：小改动、高收益（先让基础 API 不再静默出错）

1. **H4** 对齐写入（+ 3 / 6 / 9 个索引的测试）。
2. **H5** 给 PBRMaterial 加 setter / dirty 标记（顺带拆分 uniformDirty / bindingDirty）。
3. **H6** `updateAttribute` 同步 `positionData` 并校验大小。
4. **H7** 可见性继承（加 `traverseVisible` 或收集时剪枝）。
5. **H1** 阴影开关写入 UBO 并让 `calcShadow` 受控；**M9** key 加 layout；**L1** 删死代码。

### 第 2 批：渲染正确性

6. **H2** 阴影 caster 独立于主相机剔除（可用光源视锥）。
7. **M5** 透明排序；**M10** 阴影范围自适应 / texel 参数入 UBO；**M6** 采样器按贴图绑定 / 正确的线性 Mip 兜底。
8. **M7** 颜色空间统一（改动观感，先出 A/B 截图再调参）。
9. **M3** 管线查找缓存化（材质自带 pipeline 句柄或结构化 key）。

### 第 3 批：GLTF / PBR 补齐与文档

10. **H3** PBR 接入（先打通 baseColor + normal + MR + emissive + 系数，再谈 occlusion / 扩展）。
11. **M1** matrix 旋转、**M2** componentType / normalized、**M13** sampler / uri / alpha MASK / 失败清理。
12. **D1–D6** README 修订；~~**M16** 处理 ShaderPreprocessor（删或补 chunks）~~（按用户要求整体忽略）。

### 第 4 批：性能与体验

13. **M4** 动态缓冲脏区上传；**M11** 静态场景阴影缓存；**M12** 补 destroy；**M14** 缓存 eye、dt 驱动阻尼；**M15** Box3 快路径；L2–L4。

### 真机复测清单（每条都可以做一个最小用例）

- [ ] 手工构造只有 3 个索引的三角形 Geometry，不再出现 `writeBuffer` 校验错误（H4）。
- [ ] 阴影开启 → 截图 → `renderer.enableShadows = false` → 阴影消失而不是停住（H1）。
- [ ] 把一个投影物移到相机视锥之外、但影子仍落在可视地面上 → 阴影仍在（H2）。
- [ ] 用 `PBRMaterial` 加载一个含法线 / MR / emissive 的模型 → 三张贴图分别生效应可见；自带 DamagedHelmet 不再是 Phong（H3）。
- [ ] `material.roughness = 0.2` 后画面变化；`normalScale`、`emissiveColor` 同理（H5）。
- [ ] `updateAttribute("position", 位移后的数组)` → `geometry.boundingBox` 随数据变化，移出旧包围盒的物体不被剔除（H6）。
- [ ] `helmetRow.visible = false` → 整组隐藏（H7）。
- [ ] `node.matrix` 带 90° 旋转的 glTF；带 normalized Uint16 的 UV；各一个夹具（M1、M2）。
- [ ] 两个互相重叠的透明平面调换加载顺序 → 混合结果不再依赖插入顺序（M5）。
- [ ] 无法线贴图 / 无 baseMap 的 PBR 材质 × 带 Mipmap 的 normalMap → 分别检查采样器效果（M6）。
- [ ] 用 `PBRMaterial` 与 `LambertMaterial` 各渲一个中性灰球，对比亮部是否在同一线性工作流（M7）。
- [ ] `a.add(b); b.add(a)` 被拒绝；先改父再只更新子最后再更新父，验证世界矩阵不会过期（M8）。
- [ ] 用 Spector / Chrome WebGPU 校验层或 `device.pushErrorScope("validation")` 跑一遍 demo，确认无验证错误日志。

---

## 九、附：外部规范依据（H4）

- WebGPU 规范 `GPUQueue.writeBuffer`：`contentsSize, converted to bytes, is a multiple of 4 bytes.`  
  <https://www.w3.org/TR/webgpu/#dom-gpuqueue-writebuffer>
- gpuweb 相关讨论（说明「必须 4 字节」来自 Metal 限制，后来有考虑放宽但当前规范仍要求）：  
  <https://github.com/gpuweb/gpuweb/issues/5203>、<https://github.com/gpuweb/gpuweb/issues/4966>

> 原审查只针对 README 中当时「已完成」的功能；Roadmap 中的骨骼蒙皮、聚光灯阴影、Bloom、Compute 粒子当时未做审查（Bloom 与聚光灯阴影后续已实现并补充测试，不在原审查范围内）。
