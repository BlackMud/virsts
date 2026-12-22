import { mat4, type Mat4 } from "wgpu-matrix";
import { DynamicStorageBuffer } from "../core/buffer";
import { Node3D } from "../scene/Node3D";
import { Geometry } from "../scene/Geometry";
import { Material } from "../scene/Material";
import { Mesh } from "../scene/Mesh";
import { Frustum } from "../scene/Frustum";
import { Box3 } from "../scene/BoundingBox";
import type { Skeleton } from "../scene/Skeleton";

export interface RenderBatch {
  geometry: Geometry;
  material: Material;
  firstInstance: number;
  instanceCount: number;
}

export class SceneBatcher {
  public readonly modelStorage: DynamicStorageBuffer;
  /** 骨骼矩阵 storage：每骨骼 16 floats(64B)，按当前帧每个 Skeleton 去重追加 */
  public readonly skinMatrixStorage: DynamicStorageBuffer;
  // 16 model + 16 normalMatrix + 4 baseColor + 4 skinParams(x=skinOffset, y=jointCount)
  private readonly objectDataPack = new Float32Array(40);
  private readonly skinOffsetBySkeleton = new Map<Skeleton, number>();

  public frustumCulling = true; //开启视锥体剔除功能
  public culledCount = 0; // 记录本帧被视锥体剔除的物体数量（方便性能调试）
  private readonly frustum = new Frustum(); //实例化一个视锥体
  private readonly tempWorldBox = new Box3(); // 实例化一个临时绑定盒

  //非透明材质的mesh组
  private readonly opaqueGroupMap = new Map<Material, Map<Geometry, Mesh[]>>();

  // 透明材质的实例列表：每帧按相机视空间深度从远到近排序（不再走材质分组）
  private readonly transparentMeshes: Mesh[] = [];

  // 被主相机视锥剔除、但仍需要参与阴影贴图的不透明 mesh 分组
  // （主相机看不到的遮挡物同样可能把影子投进画面，所以阴影 Pass 不能复用主相机的剔除结果）
  private readonly shadowOnlyGroupMap = new Map<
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

  // 阴影 caster 签名（M11）：收集当前帧所有不透明 caster 的 Mesh/世界版本/Geometry/几何版本
  private readonly shadowCasterMeshes: Mesh[] = [];
  private readonly shadowCasterWorldVersions: number[] = [];
  private readonly shadowCasterGeometries: Geometry[] = [];
  private readonly shadowCasterGeometryVersions: number[] = [];
  private shadowCasterCount = 0;
  /** 本帧是否存在蒙皮 caster：骨骼动画不会改变 Mesh.worldMatrixVersion，需强制刷新阴影 */
  private hasSkinnedShadowCaster = false;
  private readonly prevShadowCasterMeshes: Mesh[] = [];
  private readonly prevShadowCasterWorldVersions: number[] = [];
  private readonly prevShadowCasterGeometries: Geometry[] = [];
  private readonly prevShadowCasterGeometryVersions: number[] = [];
  private prevShadowCasterCount = 0;
  /** 本帧 caster 集合/变换/几何数据是否相对上一帧发生变化（仅 collectShadowCasters=true 时有意义） */
  public shadowCastersChanged = true;
  // 所有不透明 caster 的世界 AABB 并集，供 ShadowMapManager 自动拟合；复用以避免每帧分配
  private readonly shadowBounds = new Box3();
  private hasShadowBounds = false;

  constructor(device: GPUDevice, initialCapacity = 1024) {
    this.modelStorage = new DynamicStorageBuffer(
      device,
      160,
      initialCapacity,
      false,
      "SceneBatcher Object Matrices",
    );
    this.skinMatrixStorage = new DynamicStorageBuffer(
      device,
      64,
      256,
      false,
      "SceneBatcher Skin Matrices",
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
   * 把 mesh 放入指定分组，复用同一个 (Material, Geometry) 分组与 mesh 数组池
   */
  private addMeshToGroup(
    groupMap: Map<Material, Map<Geometry, Mesh[]>>,
    mesh: Mesh,
  ): void {
    let geoMap = groupMap.get(mesh.material);
    if (!geoMap) {
      geoMap = new Map<Geometry, Mesh[]>();
      groupMap.set(mesh.material, geoMap);
    }

    let meshList = geoMap.get(mesh.geometry);
    if (!meshList) {
      meshList = this.meshArrayPool.pop() ?? [];
      geoMap.set(mesh.geometry, meshList);
    }
    meshList.push(mesh);
  }

  /**
   * 按材质的透明类型进行 mesh 合批
   *
   * 主相机视锥剔除只影响主通道的 opaqueBatches / transparentBatches；
   * 被剔除的不透明物体仍会进入 shadowBatches 参与阴影深度绘制。
   *
   * @param scene - 场景根节点
   * @param viewProjectionMatrix - 主相机视图投影矩阵；不传则不做视锥剔除
   * @param collectShadowCasters - 是否收集被主相机剔除的阴影投射者（阴影关闭时可传 false 省开销）
   * @param viewMatrix - 主相机视图矩阵；传入后透明实例按视空间深度从远到近排序，不传则保持遍历顺序
   * @returns opaqueBatches / transparentBatches 供主通道使用，shadowBatches 供阴影 Pass 使用，
   *          shadowBounds 为所有不透明 caster 的世界 AABB 并集（内部复用 Box3，仅在本次返回后至下次调用前有效），
   *          shadowCastersChanged 表示 caster 签名相对上一帧是否变化
   */
  prepareBatches(
    scene: Node3D,
    viewProjectionMatrix?: Mat4,
    collectShadowCasters = true,
    viewMatrix?: Mat4,
  ): {
    opaqueBatches: RenderBatch[];
    transparentBatches: RenderBatch[];
    shadowBatches: RenderBatch[];
    shadowBounds: Box3 | null;
    shadowCastersChanged: boolean;
  } {
    // 初始剔除个数
    this.culledCount = 0;
    const doCull = this.frustumCulling && viewProjectionMatrix !== undefined;
    if (doCull) {
      this.frustum.setFromProjectionMatrix(viewProjectionMatrix);
    }
    this.transparentMeshes.length = 0;
    this.shadowCasterCount = 0;
    this.hasSkinnedShadowCaster = false;
    this.shadowBounds.makeEmpty();
    this.hasShadowBounds = false;

    // traverseVisible：父节点 visible=false 时整棵子树被剪枝，不参与主通道与阴影收集
    scene.traverseVisible((node) => {
      if (node instanceof Mesh) {
        const isTransparent = node.material.transparent;
        // 视锥体剔除检测：完全在镜头外的物体直接跳过矩阵求逆与上传！
        let inFrustum = true;
        if (doCull) {
          this.transformBoxFast(
            node.geometry.boundingBox,
            node.worldMatrix,
            this.tempWorldBox,
          );
          inFrustum = this.frustum.intersectsBox(this.tempWorldBox);
          if (!inFrustum) this.culledCount++;
        }

        // 阴影 caster 与主相机剔除无关：遍历到的所有不透明物体都要计入签名和拟合包围盒。
        // 被主相机剔除的 caster 仍照旧进入 shadowOnlyGroupMap 供阴影 Pass 绘制。
        if (collectShadowCasters && !isTransparent) {
          if (node.geometry.hasSkinAttributes) {
            this.hasSkinnedShadowCaster = true;
          }
          if (!doCull) {
            this.transformBoxFast(
              node.geometry.boundingBox,
              node.worldMatrix,
              this.tempWorldBox,
            );
          }
          this.recordShadowCaster(node);
          if (!this.tempWorldBox.isEmpty()) {
            this.hasShadowBounds = true;
            this.shadowBounds
              .expandByPoint(
                this.tempWorldBox.min.at(0) ?? Infinity,
                this.tempWorldBox.min.at(1) ?? Infinity,
                this.tempWorldBox.min.at(2) ?? Infinity,
              )
              .expandByPoint(
                this.tempWorldBox.max.at(0) ?? -Infinity,
                this.tempWorldBox.max.at(1) ?? -Infinity,
                this.tempWorldBox.max.at(2) ?? -Infinity,
              );
          }
        }

        if (!inFrustum) {
          // 不透明物体虽然不在主相机视野内，但仍可能把阴影投射到画面中：
          // 单独收集它们，供阴影 Pass 使用（透明物体不投射阴影，直接跳过）。
          if (collectShadowCasters && !isTransparent) {
            this.addMeshToGroup(this.shadowOnlyGroupMap, node);
          }
          return;
        }

        if (isTransparent) {
          this.transparentMeshes.push(node);
        } else {
          this.addMeshToGroup(this.opaqueGroupMap, node);
        }
      }
    });

    this.modelStorage.resetFrame();
    this.skinMatrixStorage.resetFrame();
    this.skinOffsetBySkeleton.clear();
    const opaqueBatches = this.buildBatches(this.opaqueGroupMap);
    const transparentBatches = this.buildTransparentBatches(viewMatrix);
    const shadowOnlyBatches = this.buildBatches(this.shadowOnlyGroupMap);
    this.modelStorage.upload();
    this.skinMatrixStorage.upload();

    // 阴影 Pass 需要绘制全部不透明物体：主相机可见的 opaqueBatches + 仅参与阴影的批次。
    // buildBatches 已按顺序为所有物体分配连续的 modelStorage 槽位，因此这里直接拼接即可。
    const shadowBatches = shadowOnlyBatches.length
      ? opaqueBatches.concat(shadowOnlyBatches)
      : opaqueBatches;

    this.updateShadowCasterSignature();
    if (this.hasSkinnedShadowCaster) {
      // 蒙皮网格的关节世界矩阵每帧可能变化（不体现在 Mesh.worldMatrixVersion 上）
      this.shadowCastersChanged = true;
    }
    const shadowBounds =
      this.hasShadowBounds && !this.shadowBounds.isEmpty()
        ? this.shadowBounds
        : null;
    return {
      opaqueBatches,
      transparentBatches,
      shadowBatches,
      shadowBounds,
      shadowCastersChanged: this.shadowCastersChanged,
    };
  }

  /**
   * 记录当前帧的一个阴影 caster（供签名比较；包围盒由调用方同步累加）
   */
  private recordShadowCaster(mesh: Mesh): void {
    const i = this.shadowCasterCount++;
    this.shadowCasterMeshes[i] = mesh;
    this.shadowCasterWorldVersions[i] = mesh.worldMatrixVersion;
    this.shadowCasterGeometries[i] = mesh.geometry;
    this.shadowCasterGeometryVersions[i] = mesh.geometry.version;
  }

  /**
   * 比较并保存 caster 签名：用引用 + 版本号逐项比较，避免版本累加哈希碰撞。
   */
  private updateShadowCasterSignature(): void {
    const count = this.shadowCasterCount;
    const prevCount = this.prevShadowCasterCount;
    let changed = count !== prevCount;
    if (!changed) {
      for (let i = 0; i < count; i++) {
        if (
          this.shadowCasterMeshes[i] !== this.prevShadowCasterMeshes[i] ||
          this.shadowCasterWorldVersions[i] !==
            this.prevShadowCasterWorldVersions[i] ||
          this.shadowCasterGeometries[i] !==
            this.prevShadowCasterGeometries[i] ||
          this.shadowCasterGeometryVersions[i] !==
            this.prevShadowCasterGeometryVersions[i]
        ) {
          changed = true;
          break;
        }
      }
    }
    this.shadowCastersChanged = changed;
    for (let i = 0; i < count; i++) {
      this.prevShadowCasterMeshes[i] = this.shadowCasterMeshes[i];
      this.prevShadowCasterWorldVersions[i] =
        this.shadowCasterWorldVersions[i];
      this.prevShadowCasterGeometries[i] = this.shadowCasterGeometries[i];
      this.prevShadowCasterGeometryVersions[i] =
        this.shadowCasterGeometryVersions[i];
    }
    this.prevShadowCasterMeshes.length = count;
    this.prevShadowCasterWorldVersions.length = count;
    this.prevShadowCasterGeometries.length = count;
    this.prevShadowCasterGeometryVersions.length = count;
    this.prevShadowCasterCount = count;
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
          const slotIndex = this.pushMeshInstance(mesh);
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

  /**
   * 将一个 mesh 的模型矩阵 / 法线矩阵 / 实例颜色写入 modelStorage 并返回槽位索引
   */
  private pushMeshInstance(mesh: Mesh): number {
    let cached = this.normalMatCache.get(mesh);
    if (!cached) {
      cached = { version: -1, normalMat: mat4.create() };
      this.normalMatCache.set(mesh, cached);
    }

    // 仅当该物体的 worldMatrixVersion 发生变化时，才重新求逆转置
    if (cached.version !== mesh.worldMatrixVersion) {
      mat4.invert(mesh.worldMatrix, cached.normalMat);
      mat4.transpose(cached.normalMat, cached.normalMat);
      cached.version = mesh.worldMatrixVersion;
    }

    this.objectDataPack.set(mesh.worldMatrix, 0);
    this.objectDataPack.set(cached.normalMat, 16);
    this.objectDataPack[32] = mesh.instanceColor[0];
    this.objectDataPack[33] = mesh.instanceColor[1];
    this.objectDataPack[34] = mesh.instanceColor[2];
    this.objectDataPack[35] = mesh.instanceColor[3];
    let skinOffset = 0;
    let jointCount = 0;
    const skin = mesh.skin;
    if (skin && skin.jointCount > 0) {
      jointCount = skin.jointCount;
      const cached = this.skinOffsetBySkeleton.get(skin);
      if (cached !== undefined) {
        skinOffset = cached;
      } else {
        skin.updateJointMatrices();
        skinOffset = this.skinMatrixStorage.count;
        for (let j = 0; j < jointCount; j++) {
          this.skinMatrixStorage.push(
            skin.jointMatrices.subarray(j * 16, j * 16 + 16),
          );
        }
        this.skinOffsetBySkeleton.set(skin, skinOffset);
      }
    }
    this.objectDataPack[36] = skinOffset;
    this.objectDataPack[37] = jointCount;
    this.objectDataPack[38] = 0;
    this.objectDataPack[39] = 0;
    return this.modelStorage.push(this.objectDataPack);
  }

  /**
   * 计算 mesh 中心（几何局部 AABB 中心经世界矩阵变换后）的相机视空间 z。
   * 相机看向 -Z：z 越小（越负）表示离相机越远。
   */
  private computeViewDepth(mesh: Mesh, viewMatrix: Mat4): number {
    const box = mesh.geometry.boundingBox;
    const cx = ((box.min[0] ?? 0) + (box.max[0] ?? 0)) * 0.5;
    const cy = ((box.min[1] ?? 0) + (box.max[1] ?? 0)) * 0.5;
    const cz = ((box.min[2] ?? 0) + (box.max[2] ?? 0)) * 0.5;

    const m = mesh.worldMatrix;
    const wx = (m[0] ?? 0) * cx + (m[4] ?? 0) * cy + (m[8] ?? 0) * cz + (m[12] ?? 0);
    const wy = (m[1] ?? 0) * cx + (m[5] ?? 0) * cy + (m[9] ?? 0) * cz + (m[13] ?? 0);
    const wz = (m[2] ?? 0) * cx + (m[6] ?? 0) * cy + (m[10] ?? 0) * cz + (m[14] ?? 0);

    const v = viewMatrix;
    return (
      (v[2] ?? 0) * wx + (v[6] ?? 0) * wy + (v[10] ?? 0) * wz + (v[14] ?? 0)
    );
  }

  /**
   * 构建透明批次：先按相机视空间深度从远到近排序（viewMatrix 提供时），
   * 再按排序后的实例顺序写入 modelStorage；只合并相邻且同 (Material, Geometry) 的实例。
   * 这样既保证全局混合顺序正确，又保留相邻同状态实例的硬件实例化机会。
   */
  private buildTransparentBatches(viewMatrix?: Mat4): RenderBatch[] {
    const meshes = this.transparentMeshes;
    if (meshes.length === 0) return [];

    if (viewMatrix) {
      const entries: Array<{ mesh: Mesh; viewZ: number }> = [];
      for (let i = 0; i < meshes.length; i++) {
        const mesh = meshes.at(i);
        if (mesh) entries.push({ mesh, viewZ: this.computeViewDepth(mesh, viewMatrix) });
      }
      // 视空间 z 升序：越负越远 → 先画最远的
      entries.sort((a, b) => a.viewZ - b.viewZ);
      for (let i = 0; i < entries.length; i++) {
        const entry = entries.at(i);
        if (entry) meshes[i] = entry.mesh;
      }
      meshes.length = entries.length;
    }

    const batches: RenderBatch[] = [];
    let current: RenderBatch | null = null;
    for (const mesh of meshes) {
      const slotIndex = this.pushMeshInstance(mesh);
      if (
        current &&
        current.material === mesh.material &&
        current.geometry === mesh.geometry
      ) {
        current.instanceCount++;
      } else {
        current = {
          geometry: mesh.geometry,
          material: mesh.material,
          firstInstance: slotIndex,
          instanceCount: 1,
        };
        batches.push(current);
      }
    }
    meshes.length = 0;
    return batches;
  }

  destroy(): void {
    this.modelStorage.destroy();
    this.skinMatrixStorage.destroy();
  }
}
