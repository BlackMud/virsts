/**
 * 渲染管线配置参数接口
 * @param label - 管线标签（可选）
 * @param layout - 管线布局（可选，若不传则使用自动布局）
 * @param shaderCode - WGSL 着色器代码  
 * @param vertexEntry - 顶点着色器入口函数名（默认 "vs_main"）
 * @param fragmentEntry - 片元着色器入口函数名（默认 "fs_main"）
 * @param vertexBuffers - 顶点缓冲布局数组（对应 Geometry.getVertexBufferLayouts()）  
 * @param colorFormat - 渲染目标颜色格式（对应 GPUCanvasContext.getCurrentTexture().format）
 * @param depthFormat - 深度缓冲格式（可选，若不传则不启用深度测试）
 * @param cullMode - 剔除模式（可选，默认 "back"）  
 * @param topology - 图元拓扑类型（可选，默认 "triangle-list"）
 * @param blend - 混合状态（可选，若不传则不启用混合）
 * @param depthWriteEnabled - 是否启用深度写入（可选，默认 true）
 * @param depthCompare - 深度比较函数（可选，默认 "less"）  
 * @remarks
 * 该接口用于描述渲染管线的配置参数，供 PipelineCache.getRenderPipeline() 方法使用。  
 * 通过传入不同的配置参数，可以创建不同的渲染管线，以满足不同的渲染需求。  
 * 注意：若传入 layout，则会使用自定义的管线布局，否则使用自动布局。  
 */
export interface PipelineConfig {
  label?: string;
  layout?: GPUPipelineLayout;
  shaderCode: string;
  vertexEntry?: string;
  fragmentEntry?: string;
  /** 片段着色器 WGSL pipeline-overridable constants（override 名称 -> 数值） */
  fragmentConstants?: Record<string, number>;
  vertexBuffers?: GPUVertexBufferLayout[];
  colorFormat?: GPUTextureFormat;
  depthFormat?: GPUTextureFormat;
  cullMode?: GPUCullMode;
  topology?: GPUPrimitiveTopology;
  blend?: GPUBlendState;
  depthWriteEnabled?: boolean;
  depthCompare?: GPUCompareFunction;
}

export class PipelineCache {
  private readonly device: GPUDevice;
  private readonly shaderCache = new Map<string, GPUShaderModule>();
  private readonly shaderIds = new WeakMap<GPUShaderModule, number>();
  private readonly pipelineCache = new Map<string, GPURenderPipeline>();
  private readonly layoutIds = new WeakMap<GPUPipelineLayout, number>();
  private nextCacheId = 1;

  constructor(device: GPUDevice) {
    this.device = device;
  }

  // 获取或编译 ShaderModule
  getShaderModule(code: string, label = "shader module"): GPUShaderModule {
    let module = this.shaderCache.get(code);
    if (!module) {
      module = this.device.createShaderModule({ label, code });
      this.shaderCache.set(code, module);
    }
    return module;
  }

  /** 为已缓存的 shader module / pipeline layout 分配稳定数值 ID，避免把整段 WGSL 放进缓存键 */
  private getShaderId(module: GPUShaderModule): number {
    let id = this.shaderIds.get(module);
    if (id === undefined) {
      id = this.nextCacheId++;
      this.shaderIds.set(module, id);
    }
    return id;
  }

  private getLayoutId(layout: GPUPipelineLayout | undefined): number {
    if (!layout) return 0; // 0 代表 auto layout
    let id = this.layoutIds.get(layout);
    if (id === undefined) {
      id = this.nextCacheId++;
      this.layoutIds.set(layout, id);
    }
    return id;
  }

  // 获取或创建 RenderPipeline
  getRenderPipeline(config: PipelineConfig): GPURenderPipeline {
    const shaderModule = this.getShaderModule(config.shaderCode, config.label);
    // 对象 key 顺序不应影响缓存命中，按名称排序后一并纳入配置指纹。
    const fragmentConstants = config.fragmentConstants
      ? Object.entries(config.fragmentConstants).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        )
      : undefined;

    // 生成轻量配置指纹作为缓存 Key：
    // shader / layout 使用对象身份对应的数值 ID（不含整段 WGSL 源码），
    // 这样相同 shader 与 layout 不同时不会误用同一条管线（修复原 key 漏掉 layout 的问题）。
    const cacheKey = JSON.stringify({
      shader: this.getShaderId(shaderModule),
      layout: this.getLayoutId(config.layout),
      vs: config.vertexEntry ?? "vs_main",
      fs: config.fragmentEntry ?? "fs_main",
      fragmentConstants,
      buffers: config.vertexBuffers,
      colorFormat: config.colorFormat,
      depthFormat: config.depthFormat,
      cullMode: config.cullMode ?? "back",
      topology: config.topology ?? "triangle-list",
      blend: config.blend,
      depthWrite: config.depthWriteEnabled ?? true,
      depthCompare: config.depthCompare ?? "less",
    });

    let pipeline = this.pipelineCache.get(cacheKey);
    if (pipeline) return pipeline;

    pipeline = this.device.createRenderPipeline({
      label: config.label ?? "cached render pipeline",
      layout: config.layout ?? "auto",
      vertex: {
        module: shaderModule,
        entryPoint: config.vertexEntry ?? "vs_main",
        buffers: config.vertexBuffers,
      },
      // 仅当明确传入 colorFormat 时才注入 fragment 属性，完美满足严格可选属性检查
      ...(config.colorFormat
        ? {
            fragment: {
              module: shaderModule,
              entryPoint: config.fragmentEntry,
              ...(config.fragmentConstants
                ? { constants: config.fragmentConstants }
                : {}),
              targets: [
                {
                  format: config.colorFormat,
                  ...(config.blend ? { blend: config.blend } : {}),
                },
              ],
            },
          }
        : {}),
      primitive: {
        topology: config.topology ?? "triangle-list",
        cullMode: config.cullMode ?? "back", // 3D 渲染默认开启背面剔除
      },
      depthStencil: config.depthFormat
        ? {
            format: config.depthFormat,
            depthWriteEnabled: config.depthWriteEnabled ?? true,
            depthCompare: config.depthCompare ?? "less",
          }
        : undefined,
    });

    this.pipelineCache.set(cacheKey, pipeline);
    return pipeline;
  }
}
