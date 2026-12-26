import type * as ThreeNS from "three";
import type { RoomEnvironment as RoomEnvironmentClass } from "three/examples/jsm/environments/RoomEnvironment.js";

export type StudioEnvPreset =
  | "neutral_studio"
  | "soft_daylight"
  | "high_contrast_rim"
  | "warm_tungsten";

export type ProgramModelEntry = {
  url: string;
  scene: ThreeNS.Group;
  size: { x: number; y: number; z: number };
  /**
   * Clone the loaded 3D model, uniformly scaled so its largest dimension equals `targetSize`,
   * centered on X/Z with its bottom resting cleanly on y = 0, and shadows enabled on all meshes.
   */
  clone: (targetSize?: number) => ThreeNS.Group;
};

/**
 * Normalize a cloned Three.js Object3D inside a pivot Group so its bounding box max dimension
 * equals `targetSize`, centered on X/Z with min.y = 0, and cast/receive shadows enabled.
 */
export function normalizeModelGroup(
  THREE: typeof ThreeNS,
  sourceScene: ThreeNS.Object3D,
  targetSize = 1.0,
): ThreeNS.Group {
  const cloned = sourceScene.clone(true);
  const box = new THREE.Box3().setFromObject(cloned);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  const safeTarget = Number.isFinite(targetSize) && targetSize > 0 ? targetSize : 1.0;
  const scale = safeTarget / maxDim;
  cloned.scale.multiplyScalar(scale);
  cloned.position.set(
    -center.x * scale,
    -box.min.y * scale,
    -center.z * scale,
  );
  cloned.traverse((obj) => {
    const mesh = obj as ThreeNS.Mesh;
    if (mesh.isMesh) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
  });
  const pivot = new THREE.Group();
  pivot.add(cloned);
  return pivot;
}

function createSoftboxPanel(
  THREE: typeof ThreeNS,
  w: number,
  h: number,
  colorHex: string,
  intensity: number,
  pos: [number, number, number],
  lookAt: [number, number, number] = [0, 0, 0],
): ThreeNS.Mesh {
  const col = new THREE.Color(colorHex).multiplyScalar(intensity);
  const mat = new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.lookAt(lookAt[0], lookAt[1], lookAt[2]);
  return mesh;
}

/**
 * Build a procedural PMREM studio environment texture with dramatic reflection panels.
 * Works identically with WebGLRenderer and WebGPURenderer (via PMREMGenerator).
 */
export function buildStudioEnv(
  THREE: typeof ThreeNS,
  RoomEnvironment: typeof RoomEnvironmentClass,
  renderer: unknown,
  preset: StudioEnvPreset = "neutral_studio",
): ThreeNS.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer as ThreeNS.WebGLRenderer);
  let envScene: ThreeNS.Scene;
  let sigma = 0.04;
  if (preset === "warm_tungsten") {
    envScene = new THREE.Scene();
    envScene.background = new THREE.Color("#EFE7DA");
    envScene.add(createSoftboxPanel(THREE, 12, 12, "#FFF8EE", 2.2, [0, 8, 0]));
    envScene.add(createSoftboxPanel(THREE, 8, 6, "#FFE6C4", 2.8, [7, 4, 5]));
    envScene.add(createSoftboxPanel(THREE, 7, 5, "#DCE8FF", 1.3, [-7, 3, -4]));
    envScene.add(createSoftboxPanel(THREE, 10, 4, "#F5DFC8", 1.1, [0, -5, 4]));
    sigma = 0.06;
  } else if (preset === "high_contrast_rim") {
    envScene = new THREE.Scene();
    envScene.background = new THREE.Color("#070A12");
    envScene.add(createSoftboxPanel(THREE, 1.4, 9, "#7CD4FF", 5.5, [-6.5, 2.5, -3.5]));
    envScene.add(createSoftboxPanel(THREE, 1.6, 8, "#FFFFFF", 4.5, [6.5, 3.5, -2.5]));
    envScene.add(createSoftboxPanel(THREE, 10, 2.2, "#B8D8FF", 2.8, [0, 7.5, 2.0]));
    envScene.add(createSoftboxPanel(THREE, 4, 3, "#FFAE70", 1.8, [5.0, 1.0, 6.0]));
    sigma = 0.03;
  } else if (preset === "soft_daylight") {
    envScene = new THREE.Scene();
    envScene.background = new THREE.Color("#CFD6DF");
    envScene.add(createSoftboxPanel(THREE, 11, 11, "#FFFFFF", 3.2, [0, 8.5, 0]));
    envScene.add(createSoftboxPanel(THREE, 2.2, 8, "#FFFFFF", 4.2, [7.5, 3, 2.5]));
    envScene.add(createSoftboxPanel(THREE, 2.2, 8, "#E8F0FF", 3.6, [-7.5, 3, 2.5]));
    envScene.add(createSoftboxPanel(THREE, 9, 3, "#F5F7FA", 1.8, [0, 2.5, -8]));
    sigma = 0.035;
  } else {
    envScene = new RoomEnvironment();
    sigma = 0.04;
  }
  const envTex = pmrem.fromScene(envScene, sigma).texture;
  const disposableEnv = envScene as unknown as { dispose?: () => void };
  if (typeof disposableEnv.dispose === "function") {
    disposableEnv.dispose();
  } else {
    envScene.traverse((obj) => {
      const m = obj as ThreeNS.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) (Array.isArray(m.material) ? m.material : [m.material]).forEach((mat) => mat.dispose());
    });
  }
  pmrem.dispose();
  return envTex;
}

export function isModelAssetUrl(url: string): boolean {
  return /\.gl(?:b|tf)(?:$|\?)/i.test(url);
}
