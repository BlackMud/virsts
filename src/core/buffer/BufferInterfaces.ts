export type TypedArray = Float32Array | Uint16Array | Uint32Array | Int32Array;

// 所有缓冲的顶层基础接口
export interface IGPUBuffer {
  readonly rawBuffer: GPUBuffer;
  destroy(): void;
}

// 统一顶点缓冲接口（静态和动态顶点缓冲共同遵守）
export interface IVertexBuffer extends IGPUBuffer {
  readonly vertexCount: number;
  readonly arrayStride: number;
}

// 统一索引缓冲接口
export interface IIndexBuffer extends IGPUBuffer {
  readonly indexCount: number;
  readonly indexFormat: GPUIndexFormat;
}
