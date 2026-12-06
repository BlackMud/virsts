import { GPUContext } from "../core/GPUContext";
import { PipelineCache } from "../core/PipelineCache";
import { UniformBuffer, DynamicStorageBuffer } from "../core/buffer";
import { Node3D } from "../scene/Node3D";
import { PerspectiveCamera } from "../scene/Camera";
import { Mesh } from "../scene/Mesh";
import { vec3 } from "wgpu-matrix";

interface RenderItem {
  mesh: Mesh; // 对应的 Mesh 对象
  modelIndex: number; // 在 DynamicStorageBuffer 数组中的下标
}

export class ForwardRenderer {
  private readonly gpu: GPUContext;
  private readonly device: GPUDevice;
  private readonly pipelineCache: PipelineCache;

  // 全局方向光配置（指向光源的方向、太阳光颜色、环境光底色）
  public readonly lightDirection = vec3.normalize(
    vec3.fromValues(0.6, 1.0, 0.8),
  );
  public readonly lightColor: [number, number, number] = [1.0, 0.98, 0.92];
  public readonly ambientColor: [number, number, number] = [0.22, 0.25, 0.3];

  // @group(0): 全局相机矩阵 UBO（低频全局统一，命中 SM 常量缓存）
  private readonly frameUBO: UniformBuffer;
  private readonly frameBindGroupLayout: GPUBindGroupLayout;
  private readonly frameBindGroup: GPUBindGroup;

  // @group(2): 所有物体的模型矩阵动态扩展缓冲（紧凑 64 字节/物体，零对齐浪费）
  private readonly modelStorage: DynamicStorageBuffer;

  // 按材质的 @group(1) 布局缓存拼接好的 PipelineLayout，消除每帧重复创建开销
  private readonly pipelineLayoutCache = new WeakMap<
    GPUBindGroupLayout,
    GPUPipelineLayout
  >();

  // 背景清屏颜色
  public clearColor: GPUColorDict = { r: 0.1, g: 0.12, b: 0.16, a: 1.0 };

  constructor(gpu: GPUContext) {
    this.gpu = gpu;
    this.device = gpu.device;
    this.pipelineCache = new PipelineCache(this.device);

    // 1. 初始化 @group(0) 全局相机资源和光照参数 UBO（24 个 float，96 字节，完美符合 16 字节对齐）
    // 扩充 @group(0) 全局 UBO 为 24 个 float（96 字节，完美符合 16 字节对齐）：
    // [0..15]: viewProj (mat4x4)
    // [16..19]: lightDir (vec3) + padding (1 float)
    // [20..23]: lightColor (vec3) + ambientIntensity (1 float)
    this.frameUBO = new UniformBuffer(
      this.device,
      24,
      "ForwardRenderer Frame UBO",
    );

    this.frameBindGroupLayout = this.device.createBindGroupLayout({
      label: "ForwardRenderer @group(0) layout",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform" },
        },
      ],
    });
    this.frameBindGroup = this.device.createBindGroup({
      label: "ForwardRenderer @group(0) bindGroup",
      layout: this.frameBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameUBO.buffer } }],
    });

    // 2. 初始化 @group(2) 动态模型矩阵 StorageBuffer（每个 mat4x4 紧凑占 64 字节）
    this.modelStorage = new DynamicStorageBuffer(
      this.device,
      64,
      1024,
      false,
      "ForwardRenderer Model Matrices",
    );
  }

  /**
   * 渲染整个场景图
   */
  render(scene: Node3D, camera: PerspectiveCamera): void {
    // 1. 递归更新整棵场景树的世界矩阵
    scene.updateWorldMatrix(false, true);

    // 2. 更新相机矩阵和全局光照参数并上传到 @group(0)
    camera.updateCameraMatrices();
    this.frameUBO.set(camera.viewProjectionMatrix, 0);
    this.frameUBO.set(
      [
        this.lightDirection.at(0) ?? 0.6,
        this.lightDirection.at(1) ?? 1.0,
        this.lightDirection.at(2) ?? 0.8,
        0,
      ],
      16,
    );
    this.frameUBO.set(
      [
        this.lightColor[0],
        this.lightColor[1],
        this.lightColor[2],
        0.25, // 环境光强度（保证背光面不会变成死黑）
      ],
      20,
    );
    this.frameUBO.upload();

    // 3. 收集所有可见 Mesh，分类为“不透明”与“半透明”，并将世界矩阵推入 StorageBuffer
    const opaqueList: RenderItem[] = [];
    const transparentList: RenderItem[] = [];

    this.modelStorage.resetFrame();

    scene.traverse((node) => {
      if (!node.visible) return;
      if (node instanceof Mesh) {
        const modelIndex = this.modelStorage.push(node.worldMatrix);
        const item: RenderItem = { mesh: node, modelIndex };
        if (node.material.transparent) {
          transparentList.push(item);
        } else {
          opaqueList.push(item);
        }
      }
    });

    // 整帧一次性上传所有有效物体的世界矩阵切片
    this.modelStorage.upload();

    // 4. 开启 RenderPass 并绘制
    const encoder = this.device.createCommandEncoder({
      label: "ForwardRenderer Encoder",
    });
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.gpu.getCurrentColorView(),
          clearValue: this.clearColor,
          loadOp: "clear",
          storeOp: "store",
        },
      ],
      depthStencilAttachment: {
        view: this.gpu.depthTextureView,
        depthClearValue: 1.0,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    });

    // 整帧只需绑定一次 @group(0) 全局相机与 @group(2) 模型矩阵大数组！
    pass.setBindGroup(0, this.frameBindGroup);
    pass.setBindGroup(2, this.modelStorage.group);

    // 先画不透明物体，再画半透明物体
    this.drawRenderList(pass, opaqueList);
    this.drawRenderList(pass, transparentList);

    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private getOrCreatePipelineLayout(
    matLayout: GPUBindGroupLayout,
  ): GPUPipelineLayout {
    let layout = this.pipelineLayoutCache.get(matLayout);
    if (!layout) {
      layout = this.device.createPipelineLayout({
        bindGroupLayouts: [
          this.frameBindGroupLayout,
          matLayout,
          this.modelStorage.bindGroupLayout,
        ],
      });
      this.pipelineLayoutCache.set(matLayout, layout);
    }
    return layout;
  }

  private drawRenderList(pass: GPURenderPassEncoder, list: RenderItem[]): void {
    let lastPipeline: GPURenderPipeline | null = null;
    let lastMaterialBindGroup: GPUBindGroup | null = null;

    for (const item of list) {
      const { mesh, modelIndex } = item;
      const { geometry, material } = mesh;

      const matLayout = material.getBindGroupLayout(this.device);
      const pipelineLayout = this.getOrCreatePipelineLayout(matLayout);

      // 从缓存池获取渲染管线
      const pipeline = this.pipelineCache.getRenderPipeline({
        label: material.name || "ForwardPipeline",
        layout: pipelineLayout,
        shaderCode: material.getShaderCode(),
        vertexBuffers: geometry.getVertexBufferLayouts(),
        colorFormat: this.gpu.format,
        depthFormat: this.gpu.depthFormat,
        cullMode: material.cullMode,
        depthWriteEnabled: material.depthWriteEnabled,
        depthCompare: material.depthCompare,
        blend: material.transparent
          ? {
              color: {
                srcFactor: "src-alpha",
                dstFactor: "one-minus-src-alpha",
                operation: "add",
              },
              alpha: {
                srcFactor: "one",
                dstFactor: "one-minus-src-alpha",
                operation: "add",
              },
            }
          : undefined,
      });

      // 状态去重：只有管线变化时才重新绑定
      if (pipeline !== lastPipeline) {
        pass.setPipeline(pipeline);
        lastPipeline = pipeline;
      }

      // 绑定 @group(1) 材质资源（同样做状态去重）
      const matBindGroup = material.getBindGroup(this.device);
      if (matBindGroup !== lastMaterialBindGroup) {
        pass.setBindGroup(1, matBindGroup);
        lastMaterialBindGroup = matBindGroup;
      }

      // 绑定几何体槽位，并将 modelIndex 作为 firstInstance 传给 @builtin(instance_index)！
      geometry.bind(pass);
      geometry.draw(pass, 1, modelIndex);
    }
  }

  destroy(): void {
    this.frameUBO.destroy();
    this.modelStorage.destroy();
  }
}
