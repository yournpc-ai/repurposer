import React from "react";
import { Img } from "remotion";
import { Badge, BrowserFrame, GlassCard } from "../kit/surfaces";
import { cueProgress, easeInOutCubic, lerp } from "../engine/math";
import { evaluateCamera, type CameraPreset } from "../engine/camera";
import type { BackdropStyle } from "../engine/backdrop";
import { VirtualCursor, type CursorCue } from "../engine/cursor";
import { Stage, type Frame } from "./Stage";

interface ProductShowcaseCallout {
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string | null;
}
interface Props {
  url_bar?: string | null;
  badge?: string | null;
  theme?: "dark" | "light" | null;
  chrome_mode?: "browser" | "frameless";
  camera_motion?: "subtle_push" | "settle_tilt" | "drift_focus" | "static";
  entrance_duration_s?: number;
  zoom_scale?: number;
  focus_x?: number;
  focus_y?: number;
  camera_preset?: CameraPreset;
  scroll_from_y?: number;
  scroll_to_y?: number;
  cursor?: CursorCue | null;
  callout_steps?: (ProductShowcaseCallout & {
    start_s: number;
    end_s: number;
    zoom_scale?: number;
  })[];
  callout?: ProductShowcaseCallout | null;
  accent_color?: string | null;
  backdrop_style?: BackdropStyle | null;
  show_backdrop?: boolean;
}

export function ProductShowcaseBlock({
  props,
  frame,
}: {
  props: Props;
  frame: Frame;
}) {
  const { tSec } = frame;
  const cueSec = tSec;
  const focusX = props.focus_x ?? 0.5,
    focusY = props.focus_y ?? 0.35;
  const zoomScale = props.zoom_scale ?? 1.05;
  const entranceDur = props.entrance_duration_s ?? 0.9;
  const cameraMotion = props.camera_motion ?? "settle_tilt";
  const steps = props.callout_steps ?? [];
  const stepCamera =
    props.camera_preset !== "scroll_reveal" &&
    (steps.length >= 2 || steps.some((s) => s.zoom_scale != null));
  let x = focusX;
  let y = focusY;
  let zoom = zoomScale;
  if (stepCamera) {
    for (const [i, step] of steps.entries()) {
      // Touching windows still need a continuous move into the next focus.
      const previous = steps[i - 1];
      const from = !previous
        ? step.start_s - 0.45
        : previous.end_s < step.start_s
          ? previous.end_s
          : Math.max(previous.start_s, step.start_s - 0.45);
      const blend = easeInOutCubic(
        cueProgress(cueSec, from, step.start_s - from),
      );
      x = lerp(x, step.x + step.width / 2, blend);
      y = lerp(y, step.y + step.height / 2, blend);
      zoom = lerp(zoom, step.zoom_scale ?? Math.max(zoomScale, 1.32), blend);
      if (cueSec < step.start_s) break;
    }
  }
  const camera = evaluateCamera(
    props.camera_preset ?? "flat",
    tSec,
    Math.max(1, frame.durSec),
    x,
    y,
    zoom,
    props.scroll_from_y ?? 0,
    props.scroll_to_y ?? 1,
    { motion: cameraMotion, entranceSec: entranceDur, unit: 1, stepCamera },
  );

  const step = steps.find((s) => s.start_s <= cueSec && cueSec < s.end_s);
  const box = steps.length ? step : props.callout;
  const sizeCapture = React.useCallback((image: HTMLImageElement) => {
    if (image.naturalHeight > 0)
      image.parentElement?.style.setProperty(
        "--capture-ratio",
        String(image.naturalWidth / image.naturalHeight),
      );
  }, []);
  const capture = (
    <div
      className="absolute inset-0 overflow-hidden"
      style={{
        containerType: "size",
        transformOrigin: camera.origin,
        transform: camera.viewport,
        filter: camera.blur ? `blur(${camera.blur}px)` : undefined,
      }}
    >
      <div
        className="absolute"
        style={{
          left: `${camera.cropX}%`,
          top: `${camera.cropY}%`,
          transform: `translate(-${camera.cropX}%, -${camera.cropY}%)`,
          width: "max(100%, calc(100cqh * var(--capture-ratio, 1.7778)))",
        }}
      >
        <Img
          src={frame.resources[0]}
          onImageFrame={sizeCapture}
          className="block w-full"
        />
        {props.cursor && (
          <VirtualCursor
            cue={props.cursor}
            tSec={cueSec}
            fps={frame.fps}
            cueOffsetFrames={frame.cueOffsetFrames}
          />
        )}
        {box && (
          <div
            className="absolute rounded-lg border border-(--mk-accent)"
            style={{
              left: `${box.x * 100}%`,
              top: `${box.y * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
              opacity: cueProgress(
                tSec,
                step?.start_s ?? entranceDur * 0.68,
                0.25,
              ),
            }}
          >
            {box.label && (
              <Badge
                tone="accent"
                className={
                  box.y > 0.14
                    ? "absolute bottom-full mb-2"
                    : "absolute top-full mt-2"
                }
              >
                {box.label}
              </Badge>
            )}
          </div>
        )}
      </div>
    </div>
  );
  return (
    <Stage frame={frame} style={props}>
      <div
        className="absolute inset-x-[120px] inset-y-[100px]"
        style={{ perspective: camera.perspective }}
      >
        <div
          className="relative h-full"
          // During an incoming transition the outer clip already reveals the page.
          style={{ transform: camera.stage, opacity: frame.cueOffsetFrames > 0 ? 1 : camera.opacity }}
        >
          {props.chrome_mode === "frameless" ? (
            <GlassCard className="relative h-full overflow-hidden">
              {capture}
            </GlassCard>
          ) : (
            <BrowserFrame url={props.url_bar ?? ""} className="h-full">
              {capture}
            </BrowserFrame>
          )}
          {props.badge && (
            <Badge className="absolute right-6 bottom-6" tone="neutral">
              {props.badge}
            </Badge>
          )}
        </div>
      </div>
    </Stage>
  );
}
