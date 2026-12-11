import { mat4 } from "wgpu-matrix";
import { DynamicStorageBuffer } from "../core/buffer";
import { Node3D } from "../scene/Node3D";
import { Geometry } from "../scene/Geometry";
import { Material } from "../scene/Material";
import { Mesh } from "../scene/Mesh";

export interface RenderBatch {
  geometry: Geometry;
  material: Material;
  firstInstance: number;
  instanceCount: number;
}

export class SceneBatcher {
  public readonly modelStorage: DynamicStorageBuffer;
  private readonly objectDataPack = new Float32Array(32); // 16 model + 16 normalMatrix
  private readonly tempNormalMat = mat4.create();

  private readonly opaqueGroupMap = new Map<Material, Map<Geometry, Mesh[]>>();
  private readonly transparentGroupMap = new Map<
    Material,
    Map<Geometry, Mesh[]>
  >();
  private readonly meshArrayPool: Mesh[][] = [];

  constructor(device: GPUDevice, initialCapacity = 1024) {
    this.modelStorage = new DynamicStorageBuffer(
      device,
      128,
      initialCapacity,
      false,
      "SceneBatcher Object Matrices",
    );
  }

  prepareBatches(scene: Node3D): {
    opaqueBatches: RenderBatch[];
    transparentBatches: RenderBatch[];
  } {
    scene.traverse((node) => {
      if (!node.visible) return;
      if (node instanceof Mesh) {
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

    return { opaqueBatches, transparentBatches };
  }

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

          mat4.invert(mesh.worldMatrix, this.tempNormalMat);
          mat4.transpose(this.tempNormalMat, this.tempNormalMat);
          this.objectDataPack.set(mesh.worldMatrix, 0);
          this.objectDataPack.set(this.tempNormalMat, 16);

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

    return batches;
  }

  destroy(): void {
    this.modelStorage.destroy();
  }
}
