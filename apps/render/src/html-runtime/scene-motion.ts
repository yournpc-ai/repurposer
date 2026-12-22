import type { Vec2 } from "@rookie/motion-math";
import { evaluateProperty, type VideoClip, type VideoSpec } from "@rookie/video-spec";
import { computeCornerPinMatrix3d } from "./homography";
import { evaluateTransitions } from "./transitions";

export const px = (n: number) => n + "px";
export const unit = (n: number) => Math.max(0, Math.min(1, n));
export const numberValue = (v: unknown, fallback: number) => typeof v === "number" ? v : fallback;

type Prop = Parameters<typeof evaluateProperty>[2];

export const propertyReader = (fps: VideoSpec["fps"]) =>
  (clip: VideoClip, p: Prop, f: number, part: string | null = null) =>
    evaluateProperty(clip.animations, clip.object.object_id, p, f, part, fps);

export type SceneMotion = ReturnType<typeof sceneMotion>;

function around(css: string, x: number, y: number) {
  return new DOMMatrix().translate(x, y).multiply(new DOMMatrix(css)).translate(-x, -y);
}

// Keep the projective mapping of z=0 while dropping depth between flattened layers.
export function projectedPlane(matrix: DOMMatrix) {
  if (matrix.is2D) return matrix;
  const plane = DOMMatrix.fromMatrix(matrix);
  plane.m13 = plane.m23 = plane.m43 = plane.m31 = plane.m32 = plane.m34 = 0;
  plane.m33 = 1;
  return plane;
}

function transformQuad(
  dst: [Vec2, Vec2, Vec2, Vec2],
  scale: number,
  rotationDeg: number,
  flipX: boolean,
  flipY: boolean,
): [Vec2, Vec2, Vec2, Vec2] {
  let quad: [Vec2, Vec2, Vec2, Vec2] = dst;
  if (flipX) quad = [quad[1], quad[0], quad[3], quad[2]];
  if (flipY) quad = [quad[3], quad[2], quad[1], quad[0]];
  if (scale === 1 && rotationDeg === 0) return quad;
  const cx = (quad[0][0] + quad[1][0] + quad[2][0] + quad[3][0]) / 4;
  const cy = (quad[0][1] + quad[1][1] + quad[2][1] + quad[3][1]) / 4;
  const rad = rotationDeg * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return quad.map(([x, y]) => {
    const vx = (x - cx) * scale;
    const vy = (y - cy) * scale;
    return [cx + vx * cos - vy * sin, cy + vx * sin + vy * cos] as Vec2;
  }) as [Vec2, Vec2, Vec2, Vec2];
}

export function has3DStage(spec: VideoSpec, clips: VideoClip[]): boolean {
  if (spec.camera?.animations.some(a => a.property === "camera.z")) return true;
  return clips.some(c => {
    if (c.object.kind === "audio") return false;
    if ((c.object.transform.z ?? 0) !== 0) return true;
    return c.animations.some(a => a.property === "transform.z");
  });
}

/** Resolve an entire parent chain in canvas coordinates, independent of paint order.
 * Only followers and velocity samples need numeric matrices. Ordinary layers keep CSS transforms. */
export function sceneMotion(spec: VideoSpec, clips: VideoClip[], isHud: (clip: VideoClip) => boolean) {
  const byId = new Map(clips.map(c => [c.clip_id, c]));
  const prop = propertyReader(spec.fps);
  const is3D = has3DStage(spec, clips);
  const stagePerspective = spec.camera?.perspective ?? 1200;

  function localPlacement(clip: VideoClip, frame: number) {
    const obj = clip.object;
    if (obj.kind === "audio") throw new Error("Audio has no placement");
    const local = frame - clip.start_frame;
    const tf = obj.transform;
    const offset = (prop(clip, "transform.position", local) ?? [0, 0]) as Vec2;
    const tr = evaluateTransitions(spec, clip, frame);
    const left = obj.layout.x + tf.x + offset[0] + tr.dx;
    const top = obj.layout.y + tf.y + offset[1] + tr.dy;
    const z = numberValue(prop(clip, "transform.z", local), tf.z ?? 0);
    const scale = numberValue(prop(clip, "transform.scale", local), tf.scale) * tr.scaleMul;
    const rot = numberValue(prop(clip, "transform.rotation", local), tf.rotation);

    const animTl = prop(clip, "transform.corner_tl", local) as Vec2 | undefined;
    const animTr = prop(clip, "transform.corner_tr", local) as Vec2 | undefined;
    const animBr = prop(clip, "transform.corner_br", local) as Vec2 | undefined;
    const animBl = prop(clip, "transform.corner_bl", local) as Vec2 | undefined;
    const staticPin = tf.corner_pin;
    if (staticPin || animTl || animTr || animBr || animBl) {
      const bx0 = obj.layout.x / spec.width, by0 = obj.layout.y / spec.height;
      const bx1 = (obj.layout.x + obj.layout.width) / spec.width, by1 = (obj.layout.y + obj.layout.height) / spec.height;
      const tl = animTl ?? staticPin?.[0] ?? [bx0, by0];
      const trPt = animTr ?? staticPin?.[1] ?? [bx1, by0];
      const br = animBr ?? staticPin?.[2] ?? [bx1, by1];
      const bl = animBl ?? staticPin?.[3] ?? [bx0, by1];
      const dx = left - obj.layout.x, dy = top - obj.layout.y;
      const baseDst: [Vec2, Vec2, Vec2, Vec2] = [
        [tl[0] * spec.width + dx, tl[1] * spec.height + dy],
        [trPt[0] * spec.width + dx, trPt[1] * spec.height + dy],
        [br[0] * spec.width + dx, br[1] * spec.height + dy],
        [bl[0] * spec.width + dx, bl[1] * spec.height + dy],
      ];
      const dst = transformQuad(baseDst, scale, rot, Boolean(tf.flip_x), Boolean(tf.flip_y));
      const mat = computeCornerPinMatrix3d(obj.layout.width, obj.layout.height, dst);
      if (mat) return { css: mat, origin: "0 0", ox: 0, oy: 0 };
    }

    const rx = numberValue(prop(clip, "transform.rotate_x", local), tf.rotate_x ?? 0);
    const ry = numberValue(prop(clip, "transform.rotate_y", local), tf.rotate_y ?? 0);
    const sx = scale * (tf.flip_x ? -1 : 1), sy = scale * (tf.flip_y ? -1 : 1);
    const center = tf.origin === "center";
    const move = is3D
      ? `translate3d(${left.toFixed(3)}px,${top.toFixed(3)}px,${z.toFixed(3)}px)`
      : `translate3d(${left.toFixed(3)}px,${top.toFixed(3)}px,0)`;
    const tilt = rx || ry
      ? (is3D ? `${move} rotateX(${rx}deg) rotateY(${ry}deg)` : `perspective(${tf.perspective ?? 1200}px) ${move} rotateX(${rx}deg) rotateY(${ry}deg)`)
      : move;
    const css = tilt + (sx !== 1 || sy !== 1 ? ` scale(${sx},${sy})` : "") + (rot ? ` rotate(${rot}deg)` : "");
    return {
      css,
      origin: center ? "center" : "top left",
      ox: center ? obj.layout.width / 2 : 0,
      oy: center ? obj.layout.height / 2 : 0,
    };
  }

  function resolve(frame: number) {
    const camera = spec.camera;
    let cameraCss = "";
    if (camera) {
      const get = (key: string) => evaluateProperty(camera.animations, "camera", "camera." + key, frame, spec.fps);
      const [x, y] = (get("pan") ?? [0, 0]) as Vec2;
      let zoom = Math.max(0.001, numberValue(get("zoom"), 1));
      const panAnim = camera.animations.find(a => a.property === "camera.pan" && a.wiggle && a.wiggle.amplitude > 0);
      if (panAnim?.wiggle) {
        const range = panAnim.wiggle_range;
        if (!range || (frame >= range[0] && frame < range[1])) {
          const minEdge = Math.min(spec.width, spec.height);
          const overscan = 1 + (2 * (panAnim.wiggle.amplitude * 1.25 + 1)) / Math.max(1, minEdge);
          if (zoom < overscan) zoom = overscan;
        }
      }
      const rx = numberValue(get("rotate_x"), 0), ry = numberValue(get("rotate_y"), 0), roll = numberValue(get("rotation"), 0);
      const cz = numberValue(get("z"), 0);
      cameraCss = is3D
        ? `translate3d(${x.toFixed(3)}px,${y.toFixed(3)}px,${cz.toFixed(3)}px) rotate(${roll}deg) rotateX(${rx}deg) rotateY(${ry}deg) scale(${zoom})`
        : (rx || ry ? `perspective(${camera.perspective}px) rotateX(${rx}deg) rotateY(${ry}deg) ` : "") +
          `rotate(${roll}deg) translate3d(${x}px,${y}px,0) scale(${zoom})`;
    }
    const world = new Map<VideoClip, DOMMatrix>();
    const placements = new Map<VideoClip, ReturnType<typeof localPlacement>>();
    function placement(clip: VideoClip): ReturnType<typeof localPlacement> {
      const cached = placements.get(clip);
      if (cached) return cached;
      let own = localPlacement(clip, frame);
      if (clip.parent_clip_id) {
        const parent = byId.get(clip.parent_clip_id)!;
        if (parent.object.kind === "audio") throw new Error("Invalid parent");
        const { x, y } = parent.object.layout;
        const matrix = globalMatrix(parent).translate(-x, -y).multiply(around(own.css, own.ox, own.oy));
        world.set(clip, matrix);
        own = { css: matrix.toString(), origin: "0 0", ox: 0, oy: 0 };
      }
      placements.set(clip, own);
      return own;
    }
    function globalMatrix(clip: VideoClip): DOMMatrix {
      const { css, ox, oy } = placement(clip);
      if (!world.has(clip)) world.set(clip, around(css, ox, oy));
      return world.get(clip)!;
    }
    function screen(clip: VideoClip) {
      const matrix = globalMatrix(clip);
      if (!cameraCss || isHud(clip)) return matrix;
      if (is3D) {
        return around(`perspective(${stagePerspective}px) ${cameraCss}`, spec.width / 2, spec.height / 2).multiply(matrix);
      }
      // worldContent flattens its children before applying the camera projection.
      return around(cameraCss, spec.width / 2, spec.height / 2).multiply(projectedPlane(matrix));
    }
    return { cameraCss, placement, screen, globalMatrix };
  }

  const frames = new Map<number, ReturnType<typeof resolve>>();
  function at(frame: number) {
    if (!frames.has(frame)) {
      if (frames.size === 2) frames.delete(frames.keys().next().value!);
      frames.set(frame, resolve(frame));
    }
    return frames.get(frame)!;
  }

  function blur(clip: VideoClip, frame: number, amount: number): Vec2 {
    if (clip.object.kind === "audio") return [0, 0];
    const { width, height } = clip.object.layout;
    const sample = (f: number) => {
      const m = at(f).screen(clip);
      const center = m.transformPoint({ x: width / 2, y: height / 2 });
      const x = center.x / center.w, y = center.y / center.w;
      const edge = m.transformPoint({ x: width, y: height / 2 });
      const scale = Math.hypot(edge.x / edge.w - x, edge.y / edge.w - y) * 2 / width;
      return { x, y, scale };
    };
    const a = sample(frame - 1), b = sample(frame);
    // Approximate shutter travel in local pixels, including the motion of a zooming edge.
    const sigma = (distance: number, extent: number) => {
      const speed = Math.hypot(distance, extent * (b.scale - a.scale) / 2);
      return speed > 1 ? Math.min(48, speed * amount / (3 * Math.max(0.01, b.scale))) : 0;
    };
    return [sigma(b.x - a.x, width), sigma(b.y - a.y, height)];
  }

  return { at, blur };
}
