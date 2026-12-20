// 测试用轻量假 GPUDevice：不依赖浏览器 / WebGPU，支持 Buffer / Texture / Sampler /
// BindGroup / 最小 RenderPass（MipmapGenerator 需要）与 device.lost 事件。

(globalThis as any).GPUBufferUsage ??= {
  MAP_READ: 1,
  MAP_WRITE: 2,
  COPY_SRC: 4,
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
  QUERY_RESOLVE: 512,
};
(globalThis as any).GPUShaderStage ??= {
  VERTEX: 1,
  FRAGMENT: 2,
  COMPUTE: 4,
};
(globalThis as any).GPUTextureUsage ??= {
  COPY_SRC: 1,
  COPY_DST: 2,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
};

const noop = () => {};

export function createFakeDevice() {
  const createdBuffers: any[] = [];
  const createdTextures: any[] = [];
  const createdSamplers: any[] = [];
  const createdBindGroups: any[] = [];
  const writes: any[] = [];
  const listeners = new Map<string, Function[]>();
  let lostResolve: ((info: any) => void) | null = null;
  const lost = new Promise<any>((resolve) => {
    lostResolve = resolve;
  });

  const device: any = {
    limits: {
      minUniformBufferOffsetAlignment: 256,
      maxTextureDimension2D: 8192,
    },
    createBuffer(desc: any) {
      const buffer: any = {
        desc,
        destroyCount: 0,
        destroy() {
          buffer.destroyCount++;
        },
      };
      createdBuffers.push(buffer);
      return buffer;
    },
    createTexture(desc: any) {
      const texture: any = {
        desc,
        destroyCount: 0,
        createView(viewDesc?: any) {
          return { texture, viewDesc };
        },
        destroy() {
          texture.destroyCount++;
        },
      };
      createdTextures.push(texture);
      return texture;
    },
    createSampler(desc: any) {
      const sampler: any = { desc };
      createdSamplers.push(sampler);
      return sampler;
    },
    createBindGroupLayout(desc: any) {
      return { kind: "bindGroupLayout", desc };
    },
    createBindGroup(desc: any) {
      createdBindGroups.push(desc);
      return { kind: "bindGroup", desc };
    },
    createPipelineLayout(desc: any) {
      return { kind: "pipelineLayout", desc };
    },
    createShaderModule(desc: any) {
      return { kind: "shaderModule", desc };
    },
    createRenderPipeline(desc: any) {
      return {
        kind: "renderPipeline",
        desc,
        getBindGroupLayout: () => ({ kind: "autoLayout" }),
      };
    },
    createCommandEncoder() {
      return {
        beginRenderPass() {
          return {
            setPipeline: noop,
            setBindGroup: noop,
            draw: noop,
            end: noop,
          };
        },
        finish() {
          return {};
        },
      };
    },
    queue: {
      writeBuffer(
        buffer: any,
        offset: number,
        data: any,
        dataOffset?: number,
        size?: number,
      ) {
        writes.push({ buffer, offset, data, dataOffset, size });
      },
      writeTexture: noop,
      copyExternalImageToTexture: noop,
      submit: noop,
      async onSubmittedWorkDone() {},
    },
    addEventListener(type: string, fn: Function) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type)!.push(fn);
    },
    removeEventListener(type: string, fn: Function) {
      const list = listeners.get(type);
      if (!list) return;
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    },
    lost,
    resolveLost(info: any) {
      lostResolve?.(info);
    },
    fire(type: string, event: any) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
    destroy() {
      device.destroyed = true;
    },
    destroyed: false,
  };

  return {
    device,
    createdBuffers,
    createdTextures,
    createdSamplers,
    createdBindGroups,
    writes,
    listeners,
  };
}

/** 安装假 createImageBitmap；返回计数与恢复函数。 */
export function installFakeImageBitmap(width = 1, height = 1) {
  const original = (globalThis as any).createImageBitmap;
  const stats = { created: 0, closed: 0 };
  (globalThis as any).createImageBitmap = async () => {
    stats.created++;
    return {
      width,
      height,
      close() {
        stats.closed++;
      },
    };
  };
  return {
    stats,
    restore() {
      if (original === undefined) {
        delete (globalThis as any).createImageBitmap;
      } else {
        (globalThis as any).createImageBitmap = original;
      }
    },
  };
}

export const noopFunction = noop;
