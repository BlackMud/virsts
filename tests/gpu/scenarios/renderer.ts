// 真实 WebGPU 回归：L4 材质特化、L3 阴影裁剪/静态缓存、L2 排序 / 绑定缓存、renderer.stats
import { runScenario } from "../harness.ts";
import { GPUContext } from "../../../src/core/GPUContext.ts";
import { ForwardRenderer } from "../../../src/renderer/ForwardRenderers.ts";
import { Node3D } from "../../../src/scene/Node3D.ts";
import { Mesh } from "../../../src/scene/Mesh.ts";
import { Geometry } from "../../../src/scene/Geometry.ts";
import { PerspectiveCamera } from "../../../src/scene/Camera.ts";
import {
  BasicMaterial,
  LambertMaterial,
  PhongMaterial,
  PBRMaterial,
} from "../../../src/scene/Material.ts";
import { Texture2D } from "../../../src/core/Texture.ts";
import { Skybox } from "../../../src/scene/Skybox.ts";

runScenario(async ({ check, data }) => {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 240;
  document.body.appendChild(canvas);
  const gpu = await GPUContext.create(canvas, "gpu-test-renderer");
  gpu.resize(320, 240);
  const device = gpu.device;
  const uncaptured: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    uncaptured.push((event as GPUUncapturedErrorEvent).error.message);
  });

  const textures: Texture2D[] = [];
  const makeTex = (rgba: [number, number, number, number], label: string) => {
    const texture = Texture2D.createSolidColor(device, rgba, label);
    textures.push(texture);
    return texture;
  };
  const baseTex = makeTex([255, 255, 255, 255], "gpu-test-base");
  const mrTex = makeTex([0, 180, 20, 255], "gpu-test-mr");
  const normalTex = makeTex([128, 128, 255, 255], "gpu-test-normal");
  const emissiveTex = makeTex([0, 0, 0, 255], "gpu-test-emissive");
  const occTex = makeTex([255, 255, 255, 255], "gpu-test-occlusion");

  const renderer = new ForwardRenderer(gpu);
  const scene = new Node3D();
  const camera = new PerspectiveCamera(60, gpu.aspect, 0.1, 100);
  camera.setPosition(0, 1.6, 8).lookAt(0, 0, 0);
  camera.updateCameraMatrices();
  const box = Geometry.createBox(device, 0.8, 0.8, 0.8);

  const basicNoMap = new BasicMaterial().setColor(0.8, 0.2, 0.2, 1);
  const basicMap = new BasicMaterial({ map: baseTex }).setColor(0.9, 0.9, 0.9, 1);
  const lambertNoMap = new LambertMaterial().setColor(0.2, 0.7, 0.3, 1);
  const phongNoMap = new PhongMaterial().setColor(0.2, 0.4, 0.8, 1);
  const pbrNoMap = new PBRMaterial({ metallic: 0.2, roughness: 0.55 });
  const pbrNormalOnly = new PBRMaterial({ normalMap: normalTex, metallic: 0.5, roughness: 0.4 });
  const pbrFull = new PBRMaterial({
    map: baseTex,
    metallicRoughnessMap: mrTex,
    normalMap: normalTex,
    emissiveMap: emissiveTex,
    occlusionMap: occTex,
    metallic: 0.8,
    roughness: 0.35,
  });
  const materials = [basicNoMap, basicMap, lambertNoMap, phongNoMap, pbrNoMap, pbrNormalOnly, pbrFull];
  const meshes: Mesh[] = [];
  materials.forEach((material, i) => {
    const mesh = new Mesh(box, material).setPosition((i - 3) * 0.95, 0, 0);
    meshes.push(mesh);
    scene.add(mesh);
  });
  renderer.skybox = Skybox.createProceduralSky(device, 32);

  const renderFrame = async () => {
    renderer.render(scene, camera);
    await device.queue.onSubmittedWorkDone();
    return { ...renderer.stats };
  };

  device.pushErrorScope("validation");
  const first = await renderFrame();
  check("first frame draws 7 material variants + 7 shadow batches", first.mainDrawCalls === 7 && first.shadowDrawCalls === 7, first);
  check(
    "first frame renders to HDR target and runs 4 post-process draws (3 Bloom + tonemap)",
    (renderer as any).hdrTarget.format === "rgba16float" && first.postProcessDrawCalls === 4,
    { hdrFormat: (renderer as any).hdrTarget.format, postProcessDrawCalls: first.postProcessDrawCalls },
  );
  check(
    "first-frame stats totals equal main + shadow",
    first.drawCalls === first.mainDrawCalls + first.shadowDrawCalls &&
      first.vertexBindCalls === first.mainVertexBindCalls + first.shadowVertexBindCalls &&
      first.indexBindCalls === first.mainIndexBindCalls + first.shadowIndexBindCalls &&
      first.pipelineSwitches === first.mainPipelineSwitches + first.shadowPipelineSwitches,
    first,
  );
  check(
    "same-GEOMETRY batches hit per-pass bind cache (main 3 vertex binds for 7 draws) and L3 shadow binds position only",
    first.mainVertexBindCalls === 3 && first.shadowVertexBindCalls === 1 && first.shadowIndexBindCalls === 1,
    { mainVertexBindCalls: first.mainVertexBindCalls, shadowVertexBindCalls: first.shadowVertexBindCalls, shadowIndexBindCalls: first.shadowIndexBindCalls },
  );
  check("first frame has no uncaptured error", uncaptured.length === 0, uncaptured);

  const second = await renderFrame();
  check(
    "static second frame skips shadow pass but draws main pass",
    second.shadowDrawCalls === 0 && second.shadowVertexBindCalls === 0 && second.mainDrawCalls === 7 && second.postProcessDrawCalls === 4,
    second,
  );

  // L4: 运行期切换 PBR normalMap / Basic baseMap，应命中不同特化管线且可切回。
  pbrNoMap.normalMap = normalTex;
  const withNormal = await renderFrame();
  pbrNoMap.normalMap = null;
  const withoutNormal = await renderFrame();
  basicNoMap.setMap(baseTex);
  await renderFrame();
  basicNoMap.setMap(null);
  const afterToggle = await renderFrame();
  check(
    "runtime PBR normalMap and Basic baseMap toggles keep drawing 7 batches",
    withNormal.mainDrawCalls === 7 && withoutNormal.mainDrawCalls === 7 && afterToggle.mainDrawCalls === 7,
    { withNormal: withNormal.mainDrawCalls, withoutNormal: withoutNormal.mainDrawCalls, afterToggle: afterToggle.mainDrawCalls },
  );

  // 移动一个 caster，静态阴影缓存应失效并重绘。
  meshes[0].setPosition(-2.9, 0.25, 0);
  const afterMove = await renderFrame();
  check("moving a caster invalidates shadow cache and redraws shadow", afterMove.shadowDrawCalls === 7 && afterMove.shadowVertexBindCalls === 1, { shadowDrawCalls: afterMove.shadowDrawCalls, shadowVertexBindCalls: afterMove.shadowVertexBindCalls });

  renderer.sortOpaqueBatches = false;
  const unsorted = await renderFrame();
  renderer.sortOpaqueBatches = true;
  check("sortOpaqueBatches=false still renders without validation error", unsorted.mainDrawCalls === 7 && uncaptured.length === 0, unsorted);

  renderer.bloomEnabled = false;
  const noBloom = await renderFrame();
  renderer.bloomEnabled = true;
  check(
    "bloomEnabled=false skips Bloom passes and uses only Tonemap (postProcessDrawCalls=1)",
    noBloom.postProcessDrawCalls === 1 && noBloom.mainDrawCalls === 7 && uncaptured.length === 0,
    noBloom,
  );

  gpu.resize(160, 120);
  camera.aspect = gpu.aspect;
  camera.updateProjectionMatrix();
  const resized = await renderFrame();
  check(
    "canvas resize rebuilds HDR target + tonemap bind group and still draws 7 batches",
    resized.mainDrawCalls === 7 &&
      resized.postProcessDrawCalls === 4 &&
      (renderer as any).hdrTarget.width === 160 &&
      (renderer as any).hdrTarget.height === 120 &&
      uncaptured.length === 0,
    { stats: resized, width: (renderer as any).hdrTarget.width, height: (renderer as any).hdrTarget.height },
  );

  const err = await device.popErrorScope();
  await device.queue.onSubmittedWorkDone();
  check("all renderer frames: no validation / uncaptured errors", err === null && uncaptured.length === 0, err ? err.message : uncaptured);

  data.firstFrame = first;
  data.staticFrame = second;
  data.afterToggle = afterToggle;

  renderer.destroy();
  for (const texture of textures) texture.destroy();
  gpu.destroy();
  await Promise.resolve();
  await Promise.resolve();
  check("destroy completes without extra error", uncaptured.length === 0, uncaptured);
});
