import { mat4, type Mat4 } from "wgpu-matrix";
import { DynamicStorageBuffer } from "../core/buffer";
import { Node3D } from "../scene/Node3D";
import { Geometry } from "../scene/Geometry";
import { Material } from "../scene/Material";
import { Mesh } from "../scene/Mesh";
import { Frustum } from "../scene/Frustum";
import { Box3 } from "../scene/BoundingBox";

export interface RenderBatch {
  geometry: Geometry;
  material: Material;
  firstInstance: number;
  instanceCount: number;
}

export class SceneBatcher {
  public readonly modelStorage: DynamicStorageBuffer;
  private readonly objectDataPack = new Float32Array(36); // 16 model + 16 normalMatrix + 4 baseColor
  // private readonly tempNormalMat = mat4.create();

  public frustumCulling = true; //开启视锥体剔除功能
  public culledCount = 0; // 记录本帧被视锥体剔除的物体数量（方便性能调试）
  private readonly frustum = new Frustum(); //实例化一个视锥体
  private readonly tempWorldBox = new Box3(); // 实例化一个临时绑定盒

  //非透明材质的mesh组
  private readonly opaqueGroupMap = new Map<Material, Map<Geometry, Mesh[]>>();

  //透明材质的mesh组
  private readonly transparentGroupMap = new Map<
    Material,
    Map<Geometry, Mesh[]>
  >();

  //建立一个mesh array缓冲池，避免重复重复创建，回收等性能开销
  private readonly meshArrayPool: Mesh[][] = [];
  // 法线矩阵缓存池
  private readonly normalMatCache = new WeakMap<
    Mesh,
    { version: number; normalMat: Mat4 }
  >();

  constructor(device: GPUDevice, initialCapacity = 1024) {
    this.modelStorage = new DynamicStorageBuffer(
      device,
      144,
      initialCapacity,
      false,
      "SceneBatcher Object Matrices",
    );
  }

  /**
   * 仅用 18 次乘法把局部 AABB 快速变换为世界空间 AABB（Arvo 算法，零对象分配）
   */
  private transformBoxFast(localBox: Box3, m: Mat4, outBox: Box3): void {
    const minX = localBox.min.at(0) ?? 0;
    const minY = localBox.min.at(1) ?? 0;
    const minZ = localBox.min.at(2) ?? 0;
    const maxX = localBox.max.at(0) ?? 0;
    const maxY = localBox.max.at(1) ?? 0;
    const maxZ = localBox.max.at(2) ?? 0;

    // 中心点坐标
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;

    const ex = (maxX - minX) * 0.5;
    const ey = (maxY - minY) * 0.5;
    const ez = (maxZ - minZ) * 0.5;

    const m0 = m.at(0) ?? 0,
      m1 = m.at(1) ?? 0,
      m2 = m.at(2) ?? 0;
    const m4 = m.at(4) ?? 0,
      m5 = m.at(5) ?? 0,
      m6 = m.at(6) ?? 0;
    const m8 = m.at(8) ?? 0,
      m9 = m.at(9) ?? 0,
      m10 = m.at(10) ?? 0;
    const m12 = m.at(12) ?? 0,
      m13 = m.at(13) ?? 0,
      m14 = m.at(14) ?? 0;

    // 变换中心点
    const worldCx = m0 * cx + m4 * cy + m8 * cz + m12;
    const worldCy = m1 * cx + m5 * cy + m9 * cz + m13;
    const worldCz = m2 * cx + m6 * cy + m10 * cz + m14;

    // 变换半轴跨度（取矩阵元素的绝对值）
    const worldEx = Math.abs(m0) * ex + Math.abs(m4) * ey + Math.abs(m8) * ez;
    const worldEy = Math.abs(m1) * ex + Math.abs(m5) * ey + Math.abs(m9) * ez;
    const worldEz = Math.abs(m2) * ex + Math.abs(m6) * ey + Math.abs(m10) * ez;

    outBox.min[0] = worldCx - worldEx;
    outBox.min[1] = worldCy - worldEy;
    outBox.min[2] = worldCz - worldEz;
    outBox.max[0] = worldCx + worldEx;
    outBox.max[1] = worldCy + worldEy;
    outBox.max[2] = worldCz + worldEz;
  }

  /**
   * 按材质的透明类型进行mesh合批
   * @param scene
   * @param viewProjectionMatrix
   * @returns
   */
  prepareBatches(
    scene: Node3D,
    viewProjectionMatrix?: Mat4,
  ): {
    opaqueBatches: RenderBatch[];
    transparentBatches: RenderBatch[];
  } {
    // 初始剔除个数
    this.culledCount = 0;
    const doCull = this.frustumCulling && viewProjectionMatrix !== undefined;
    if (doCull) {
      this.frustum.setFromProjectionMatrix(viewProjectionMatrix);
    }

    scene.traverse((node) => {
      if (!node.visible) return;
      if (node instanceof Mesh) {
        // 视锥体剔除检测：完全在镜头外的物体直接跳过矩阵求逆与上传！
        if (doCull) {
          this.transformBoxFast(
            node.geometry.boundingBox,
            node.worldMatrix,
            this.tempWorldBox,
          );
          if (!this.frustum.intersectsBox(this.tempWorldBox)) {
            this.culledCount++;
            return;
          }
        }

        const targetGroup = node.material.transparent
          ? this.transparentGroupMap
          : this.opaqueGroupMap;

        let geoMap = targetGroup.get(node.material);
        if (!geoMap) {
          geoMap = new Map<Geometry, Mesh[]>();
          targetGroup.set(node.material, geoMap);
        }

        let meshList = geoMap.get(node.geometry);
        if (!meshList) {
          meshList = this.meshArrayPool.pop() ?? [];
          geoMap.set(node.geometry, meshList);
        }
        meshList.push(node);
      }
    });

    this.modelStorage.resetFrame();
    const opaqueBatches = this.buildBatches(this.opaqueGroupMap);
    const transparentBatches = this.buildBatches(this.transparentGroupMap);
    this.modelStorage.upload();

    // console.log(`meshCount:${opaqueBatches.length},instanceCount`);
    return { opaqueBatches, transparentBatches };
  }

  /**
   * 构建多实例合批处理
   */
  private buildBatches(
    groupMap: Map<Material, Map<Geometry, Mesh[]>>,
  ): RenderBatch[] {
    const batches: RenderBatch[] = [];

    for (const [material, geoMap] of groupMap) {
      for (const [geometry, meshList] of geoMap) {
        if (meshList.length === 0) continue;

        let firstInstance = 0;
        for (let i = 0; i < meshList.length; i++) {
          const mesh = meshList.at(i);
          if (!mesh) continue;

          // 在 buildBatches 的循环内替换原来的每次求逆：
          let cached = this.normalMatCache.get(mesh);
          if (!cached) {
            cached = { version: -1, normalMat: mat4.create() };
            this.normalMatCache.set(mesh, cached);
          }

          // 仅当该物体的 worldMatrixVersion 发生变化时，才重新求逆转置！
          if (cached.version !== mesh.worldMatrixVersion) {
            mat4.invert(mesh.worldMatrix, cached.normalMat); // 视图矩阵 = 世界矩阵的逆
            mat4.transpose(cached.normalMat, cached.normalMat); // 正交投影矩阵= 视图矩阵的转置
            cached.version = mesh.worldMatrixVersion;
          }

          this.objectDataPack.set(mesh.worldMatrix, 0); // 世界矩阵
          this.objectDataPack.set(cached.normalMat, 16); // 法线矩阵
          this.objectDataPack[32] = mesh.instanceColor[0]; // 材质baseColor
          this.objectDataPack[33] = mesh.instanceColor[1];
          this.objectDataPack[34] = mesh.instanceColor[2];
          this.objectDataPack[35] = mesh.instanceColor[3];

          const slotIndex = this.modelStorage.push(this.objectDataPack);
          if (i === 0) {
            firstInstance = slotIndex;
          }
        }

        batches.push({
          geometry,
          material,
          firstInstance,
          instanceCount: meshList.length,
        });

        meshList.length = 0;
        this.meshArrayPool.push(meshList);
      }
      geoMap.clear();
    }
    groupMap.clear();

    // console.log(`cullcount:${this.culledCount}`);
    return batches;
  }

  destroy(): void {
    this.modelStorage.destroy();
  }
}
