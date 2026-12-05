import { BufferAttribute, BufferGeometry, Color, OrthographicCamera, Points, Scene, ShaderMaterial, WebGLRenderer } from "three";
import {
  BOKEH_PARTICLE_FRAGMENT_GLSL, BOKEH_PARTICLE_VERTEX_GLSL, evaluateSpiralParticles, sampleShapePoints,
  type ParticleTransitionSpec,
} from "@rookie/motion-math";

export type ParticleInput = ParticleTransitionSpec & { color?: string };

// One GL context per page. Every semantic layer receives its own copy of the explicitly rendered surface.
let renderer: WebGLRenderer | undefined;
function sharedRenderer() {
  renderer ??= new WebGLRenderer({ alpha: true, antialias: false, preserveDrawingBuffer: true });
  return renderer;
}

export function particleLayer(canvas: HTMLCanvasElement) {
  const gl = sharedRenderer();
  const context = canvas.getContext("2d")!;
  const { width, height } = canvas;
  const camera = new OrthographicCamera(0, width, 0, height, -1e6, 1e6);
  const geometry = new BufferGeometry();
  const material = new ShaderMaterial({
    uniforms: { uPixelRatio: { value: 1 }, uColor: { value: new Color() } },
    vertexShader: BOKEH_PARTICLE_VERTEX_GLSL, fragmentShader: BOKEH_PARTICLE_FRAGMENT_GLSL,
    transparent: true, depthTest: false, depthWrite: false,
  });
  const scene = new Scene();
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  scene.add(points);
  let from: Float32Array, to: Float32Array, buffers: ReturnType<typeof evaluateSpiralParticles>;
  let cloud: string;
  return {
    draw(input: ParticleInput, progress: number) {
      const key = JSON.stringify([input.from_path, input.to_path, input.count, input.seed]);
      if (cloud !== key) {
        geometry.dispose();
        from = sampleShapePoints(input.from_path, input.count, input.seed);
        to = sampleShapePoints(input.to_path, input.count, input.seed);
        buffers = evaluateSpiralParticles(from, to, progress, input);
        for (const name of ["position", "radius", "opacity"] as const)
          geometry.setAttribute(name, new BufferAttribute(buffers[name], name === "position" ? 3 : 1));
        cloud = key;
      } else evaluateSpiralParticles(from, to, progress, input, buffers);
      for (const name of ["position", "radius", "opacity"]) geometry.getAttribute(name).needsUpdate = true;
      material.uniforms.uColor.value.set(input.color ?? "#ffffff");
      if (gl.domElement.width !== width || gl.domElement.height !== height) gl.setSize(width, height, false);
      gl.setClearColor(0, 0);
      gl.render(scene, camera);
      if (gl.getContext().isContextLost()) throw new Error("WebGL context lost");
      context.clearRect(0, 0, width, height);
      context.drawImage(gl.domElement, 0, 0);
    },
    dispose() { geometry.dispose(); material.dispose(); },
  };
}
