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
  private readonly pipelineCache = new Map<string, GPURenderPipeline>();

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

  // 获取或创建 RenderPipeline
  getRenderPipeline(config: PipelineConfig): GPURenderPipeline {
    // 生成配置指纹作为缓存 Key
    const cacheKey = JSON.stringify({
      code: config.shaderCode,
      vs: config.vertexEntry ?? "vs_main",
      fs: config.fragmentEntry ?? "fs_main",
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

    const shaderModule = this.getShaderModule(config.shaderCode, config.label);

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
