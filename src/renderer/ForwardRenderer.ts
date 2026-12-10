import { GPUContext } from "../core/GPUContext";
import { PipelineCache } from "../core/PipelineCache";
import { UniformBuffer, DynamicStorageBuffer } from "../core/buffer";
import { Node3D } from "../scene/Node3D";
import { OrthographicCamera, PerspectiveCamera } from "../scene/Camera";
import { Mesh } from "../scene/Mesh";
import { DirectionalLight, PointLight, SpotLight } from "../scene/Light";
import { mat4, vec3 } from "wgpu-matrix";
import shadowDepShaderCode from "../shaders/shadowDepth.wgsl?raw";

interface RenderItem {
  mesh: Mesh;
  modelIndex: number;
}

export class ForwardRenderer {
  private readonly gpu: GPUContext;
  private readonly device: GPUDevice;
  private readonly pipelineCache: PipelineCache;

  // @group(0) 绑定 0: 全局帧 UniformBuffer (32 floats = 128 bytes)
  private readonly frameUBO: UniformBuffer;
  // @group(0) 绑定 1: 多点光源动态 StorageBuffer (每个点光源 8 floats = 32 bytes)
  private readonly pointLightStorage: DynamicStorageBuffer;
  private readonly pointLightPack = new Float32Array(8);

  private readonly frameBindGroupLayout: GPUBindGroupLayout;
  private frameBindGroup: GPUBindGroup | null = null;
  private lastLightBufferRef: GPUBuffer | null = null;

  // @group(2): 每个物体占 128 字节（64 字节 modelMatrix + 64 字节 normalMatrix）
  private readonly modelStorage: DynamicStorageBuffer;
  private readonly objectDataPack = new Float32Array(32);
  private readonly tempNormalMat = mat4.create();
  private readonly pipelineLayoutCache = new WeakMap<
    GPUBindGroupLayout,
    GPUPipelineLayout
  >();

  // 清屏背景色
  public clearColor: GPUColorDict = { r: 0.08, g: 0.1, b: 0.14, a: 1.0 };

  // 阴影系统资源
  public enableShadows = true;
  public shadowMapSize = 2048;
  public readonly shadowCameraTarget = vec3.fromValues(0, 0, 0); //正交投影相机默认的观察点
  private readonly shadowCamera: OrthographicCamera;
  private readonly shadowDepthTexture: GPUTexture;
  private readonly shadowDepthView: GPUTextureView;
  private readonly shadowSampler: GPUSampler;
  private readonly shadowLightUBO: UniformBuffer;
  private readonly shadowBindGroupLayout: GPUBindGroupLayout;
  private readonly shadowBindGroup: GPUBindGroup;
  private readonly shadowPipelineLayout: GPUPipelineLayout;

  // 多光源系统  1盏全局平行光 + 任意数量动态点光源数组 + 聚光灯
  public readonly spotLights: SpotLight[] = [];
  private readonly spotLightStorage: DynamicStorageBuffer;
  private readonly spotLightPack = new Float32Array(12); // 12 floats = 48 bytes
  private lastSpotBufferRef: GPUBuffer | null = null;

  public readonly directionalLight = new DirectionalLight(
    [0.5, 1.0, 0.6],
    [1.0, 0.98, 0.92],
    0.6,
  );
  public readonly pointLights: PointLight[] = [];
  public ambientIntensity = 0.12;

  // 极简深度通道着色器（不需要片元着色器！硬件自动写入深度缓冲）
  private static readonly shadowShaderCode = shadowDepShaderCode;

  constructor(gpu: GPUContext) {
    this.gpu = gpu;
    this.device = gpu.device;
    this.pipelineCache = new PipelineCache(this.device);

    // 初始化多聚光灯动态 StorageBuffer（每个聚光灯 48 字节）
    this.spotLightStorage = new DynamicStorageBuffer(
      this.device,
      48,
      16,
      false,
      "ForwardRenderer SpotLights Storage",
    );

    // 1. 初始化阴影正交相机（覆盖 [-8, 8] 范围）与 2048x2048 深度贴图
    this.shadowCamera = new OrthographicCamera(-8, 8, -8, 8, 0.5, 40);
    this.shadowDepthTexture = this.device.createTexture({
      label: "ShadowMap Depth Texture",
      size: [this.shadowMapSize, this.shadowMapSize, 1],
      format: "depth32float",
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowDepthView = this.shadowDepthTexture.createView();

    // 硬件比较采样器（实现自动深度对比与 PCF 软阴影过滤）
    this.shadowSampler = this.device.createSampler({
      label: "ShadowMap Comparison Sampler",
      compare: "less",
      magFilter: "linear",
      minFilter: "linear",
    });

    // ShadowPass 专用资源
    this.shadowLightUBO = new UniformBuffer(
      this.device,
      16,
      "ShadowPass LightVP UBO",
    );
    this.shadowBindGroupLayout = this.device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "uniform" },
        },
      ],
    });
    this.shadowBindGroup = this.device.createBindGroup({
      layout: this.shadowBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.shadowLightUBO.buffer } },
      ],
    });

    // 2. 扩充主渲染通道的 @group(0) Frame UBO 为 48 floats (192 bytes):
    // [0..15]:  viewProj (mat4x4)
    // [16..31]: lightViewProj (mat4x4) <-- 新增：用于把像素转换到太阳空间查阴影！
    // [32..35]: cameraPos.xyz + pointLightCount
    // [36..39]: dirLightDirection.xyz + dirLightIntensity
    // [40..43]: dirLightColor.rgb + ambientIntensity
    this.frameUBO = new UniformBuffer(
      this.device,
      48,
      "ForwardRenderer Frame UBO",
    );

    // 2. 初始化多点光源 StorageBuffer（每个点光源 32 字节）
    this.pointLightStorage = new DynamicStorageBuffer(
      this.device,
      32,
      32,
      false,
      "ForwardRenderer PointLights Storage",
    );

    // 主通道 @group(0) 新增 binding 2 (shadowMap) 与 binding 3 (shadowSampler)
    // binding 4 (spotlight)
    this.frameBindGroupLayout = this.device.createBindGroupLayout({
      label: "ForwardRenderer @group(0) layout",
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform" },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: "depth" },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: "comparison" },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: "read-only-storage" },
        },
      ],
    });

    // 所有物体的模型矩阵和法线矩阵(64 + 64)
    this.modelStorage = new DynamicStorageBuffer(
      this.device,
      128,
      1024,
      false,
      "ForwardRenderer Model Matrices",
    );

    // 阴影系统管线布局
    this.shadowPipelineLayout = this.device.createPipelineLayout({
      bindGroupLayouts: [
        this.shadowBindGroupLayout,
        this.modelStorage.bindGroupLayout,
      ],
    });
  }

  // 添加点光源
  addPointLight(light: PointLight): this {
    this.pointLights.push(light);
    return this;
  }

  // 添加聚光灯
  addSpotLight(light: SpotLight): this {
    this.spotLights.push(light);
    return this;
  }

  // 渲染流程
  render(scene: Node3D, camera: PerspectiveCamera): void {
    scene.updateWorldMatrix(false, true);
    camera.updateCameraMatrices();

    // 1. 读取追踪目标点坐标，将阴影正交相机架设在目标点沿太阳方向 18 米处，并死死盯住目标点！
    const tx = this.shadowCameraTarget.at(0) ?? 0;
    const ty = this.shadowCameraTarget.at(1) ?? 0;
    const tz = this.shadowCameraTarget.at(2) ?? 0;
    const lx = tx + (this.directionalLight.direction.at(0) ?? 0.5) * 18;
    const ly = ty + (this.directionalLight.direction.at(1) ?? 1.0) * 18;
    const lz = tz + (this.directionalLight.direction.at(2) ?? 0.6) * 18;
    this.shadowCamera.setPosition(lx, ly, lz).lookAt(tx, ty, tz);
    this.shadowCamera.updateCameraMatrices();

    this.shadowLightUBO.set(this.shadowCamera.viewProjectionMatrix, 0);
    this.shadowLightUBO.upload();

    // 2. 更新多点光源并重建 @group(0) BindGroup（包含 shadowDepthView 和 shadowSampler）
    this.pointLightStorage.resetFrame();
    for (const light of this.pointLights) {
      this.pointLightPack[0] = light.position.at(0) ?? 0;
      this.pointLightPack[1] = light.position.at(1) ?? 0;
      this.pointLightPack[2] = light.position.at(2) ?? 0;
      this.pointLightPack[3] = light.intensity;
      this.pointLightPack[4] = light.color[0];
      this.pointLightPack[5] = light.color[1];
      this.pointLightPack[6] = light.color[2];
      this.pointLightPack[7] = 0;
      this.pointLightStorage.push(this.pointLightPack);
    }
    this.pointLightStorage.upload();

    // 若 StorageBuffer 发生扩容重建了底层 GPUBuffer，自动重建 @group(0) BindGroup
    // if (
    //   !this.frameBindGroup ||
    //   this.lastLightBufferRef !== this.pointLightStorage.rawBuffer
    // ) {
    //   this.frameBindGroup = this.device.createBindGroup({
    //     label: "ForwardRenderer @group(0) bindGroup",
    //     layout: this.frameBindGroupLayout,
    //     entries: [
    //       { binding: 0, resource: { buffer: this.frameUBO.buffer } },
    //       {
    //         binding: 1,
    //         resource: { buffer: this.pointLightStorage.rawBuffer },
    //       },
    //       {
    //         binding: 2,
    //         resource: this.shadowDepthView,
    //       }, // 直接传 this.shadowDepthView
    //       { binding: 3, resource: this.shadowSampler },
    //     ],
    //   });
    //   this.lastLightBufferRef = this.pointLightStorage.rawBuffer;
    // }

    // 2.5 打包上传所有动态聚光灯（每个占 12 floats = 3 个 vec4）
    this.spotLightStorage.resetFrame();
    for (const spot of this.spotLights) {
      this.spotLightPack[0] = spot.position.at(0) ?? 0;
      this.spotLightPack[1] = spot.position.at(1) ?? 0;
      this.spotLightPack[2] = spot.position.at(2) ?? 0;
      this.spotLightPack[3] = spot.intensity;

      this.spotLightPack[4] = spot.direction.at(0) ?? 0;
      this.spotLightPack[5] = spot.direction.at(1) ?? -1;
      this.spotLightPack[6] = spot.direction.at(2) ?? 0;
      this.spotLightPack[7] = Math.cos(spot.innerAngle); // CPU 预计算内角余弦

      this.spotLightPack[8] = spot.color[0];
      this.spotLightPack[9] = spot.color[1];
      this.spotLightPack[10] = spot.color[2];
      this.spotLightPack[11] = Math.cos(
        Math.max(spot.outerAngle, spot.innerAngle + 0.001),
      ); // 保证 outerAngle > innerAngle
      this.spotLightStorage.push(this.spotLightPack);
    }
    this.spotLightStorage.upload();

    // 当点光源或聚光灯任一缓冲发生扩容重建时，刷新 @group(0) BindGroup
    if (
      !this.frameBindGroup ||
      this.lastLightBufferRef !== this.pointLightStorage.rawBuffer ||
      this.lastSpotBufferRef !== this.spotLightStorage.rawBuffer
    ) {
      this.frameBindGroup = this.device.createBindGroup({
        label: "ForwardRenderer @group(0) bindGroup",
        layout: this.frameBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: this.frameUBO.buffer } },
          {
            binding: 1,
            resource: { buffer: this.pointLightStorage.rawBuffer },
          },
          { binding: 2, resource: this.shadowDepthView },
          { binding: 3, resource: this.shadowSampler },
          { binding: 4, resource: { buffer: this.spotLightStorage.rawBuffer } },
        ],
      });
      this.lastLightBufferRef = this.pointLightStorage.rawBuffer;
      this.lastSpotBufferRef = this.spotLightStorage.rawBuffer;
    }

    // 3. 写入主渲染通道 Frame UBO (48 floats)
    this.frameUBO.set(camera.viewProjectionMatrix, 0); // 0..15  (viewProj)
    this.frameUBO.set(this.shadowCamera.viewProjectionMatrix, 16); // 16..31 (lightViewProj)
    this.frameUBO.set(
      [
        camera.worldMatrix.at(12) ?? 0,
        camera.worldMatrix.at(13) ?? 0,
        camera.worldMatrix.at(14) ?? 0,
        this.pointLights.length,
      ],
      32,
    );
    this.frameUBO.set(
      [
        this.directionalLight.direction.at(0) ?? 0.5,
        this.directionalLight.direction.at(1) ?? 1.0,
        this.directionalLight.direction.at(2) ?? 0.6,
        this.directionalLight.intensity,
      ],
      36,
    );
    this.frameUBO.set(
      [
        this.directionalLight.color[0],
        this.directionalLight.color[1],
        this.directionalLight.color[2],
        this.ambientIntensity,
      ],
      40,
    );

    this.frameUBO.set([this.spotLights.length, 0, 0, 0], 44);
    this.frameUBO.upload();

    // 4. 收集物体模型矩阵与法线矩阵
    const opaqueList: RenderItem[] = [];
    const transparentList: RenderItem[] = [];
    this.modelStorage.resetFrame();

    scene.traverse((node) => {
      if (!node.visible) return;
      if (node instanceof Mesh) {
        mat4.invert(node.worldMatrix, this.tempNormalMat);
        mat4.transpose(this.tempNormalMat, this.tempNormalMat);
        this.objectDataPack.set(node.worldMatrix, 0);
        this.objectDataPack.set(this.tempNormalMat, 16);
        const modelIndex = this.modelStorage.push(this.objectDataPack);
        const item: RenderItem = { mesh: node, modelIndex };
        if (node.material.transparent) transparentList.push(item);
        else opaqueList.push(item);
      }
    });
    this.modelStorage.upload();

    // 4. 录制绘制指令
    const encoder = this.device.createCommandEncoder();

    // ========================================================================
    // Pass 1: 阴影深度通道（从太阳视角把不透明物体的深度写入 shadowDepthView）
    // ========================================================================
    if (this.enableShadows) {
      const shadowPass = encoder.beginRenderPass({
        label: "ShadowMap Pass",
        colorAttachments: [], // 不画颜色！纯写深度！
        depthStencilAttachment: {
          view: this.shadowDepthView,
          depthClearValue: 1.0,
          depthLoadOp: "clear",
          depthStoreOp: "store",
        },
      });

      shadowPass.setBindGroup(0, this.shadowBindGroup);
      shadowPass.setBindGroup(1, this.modelStorage.group);

      for (const item of opaqueList) {
        const { mesh, modelIndex } = item;
        const shadowPipeline = this.pipelineCache.getRenderPipeline({
          label: "ShadowDepthPipeline",
          layout: this.shadowPipelineLayout,
          shaderCode: ForwardRenderer.shadowShaderCode,
          vertexBuffers: mesh.geometry.getVertexBufferLayouts(),
          depthFormat: "depth32float",
          cullMode: "front", // 正面剔除（仅画背面深度）可极大消除阴影粉刺（Shadow Acne）！
        });
        shadowPass.setPipeline(shadowPipeline);
        mesh.geometry.bind(shadowPass);
        mesh.geometry.draw(shadowPass, 1, modelIndex);
      }
      shadowPass.end();
    }

    // ========================================================================
    // Pass 2: 主渲染通道（带阴影采样）
    // ========================================================================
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

    pass.setBindGroup(0, this.frameBindGroup);
    pass.setBindGroup(2, this.modelStorage.group);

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

      if (pipeline !== lastPipeline) {
        pass.setPipeline(pipeline);
        lastPipeline = pipeline;
      }

      const matBindGroup = material.getBindGroup(this.device);
      if (matBindGroup !== lastMaterialBindGroup) {
        pass.setBindGroup(1, matBindGroup);
        lastMaterialBindGroup = matBindGroup;
      }

      geometry.bind(pass);
      geometry.draw(pass, 1, modelIndex);
    }
  }

  destroy(): void {
    this.frameUBO.destroy();
    this.pointLightStorage?.destroy();
    this.spotLightStorage?.destroy();
    this.modelStorage.destroy();
  }
}
