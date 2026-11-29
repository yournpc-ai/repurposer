import { Img } from "remotion";
import type { InteractiveBlockProps } from "@repurposer/video-spec";
import { Badge, BrowserFrame, DeviceFrame } from "../kit/surfaces";
import { VirtualCursor } from "../engine/cursor";
import { cueProgress, easeOutCubic } from "../engine/math";
import { Stage, type Frame, typeSize } from "./Stage";

type Block<K extends keyof InteractiveBlockProps> = {
  props: InteractiveBlockProps[K];
  frame: Frame;
};

function ScreenTitle({ text }: { text?: string | null }) {
  return (
    text && (
      <h2
        className="absolute inset-x-[180px] top-[62px] m-0 font-bold tracking-[-.045em]"
        style={{ fontSize: typeSize(text, 70, 1550) }}
      >
        {text}
      </h2>
    )
  );
}

export function ZoomFollowsClick({
  props,
  frame,
}: Block<"zoom_follows_click">) {
  const click =
    props.click_at_s ?? frame.durSec * (props.click_at_ratio ?? 0.4);
  const focus = easeOutCubic(cueProgress(frame.tSec, click, 0.58));
  const scale = 1 + focus * ((props.zoom_scale ?? 1.85) - 1);
  const cue = { x: props.target_x, y: props.target_y, click_at_s: click };
  // Pan the source plane itself. Container units clamp the focused pixel at
  // the nearest viewport edge even on a tall, full-page capture.
  const pan = (coord: number, unit: string, initial: number) =>
    `clamp(calc(100${unit} - 100%), calc(${initial * (1 - focus) + 50 * focus}${unit} - ${initial * (1 - focus) + coord * 100 * focus}%), 0px)`;
  return (
    <Stage frame={frame} style={props}>
      <ScreenTitle text={props.headline} />
      <DeviceFrame
        variant="tablet"
        className="absolute left-[180px]"
        style={{
          width: 1560,
          height: 808,
          top: props.headline ? 176 : 136,
          containerType: "size",
        }}
      >
        <div
          className="relative"
          style={{
            width: `calc(max(100cqw, 100cqh * var(--screen-ratio, 1.78)) * ${scale})`,
            transform: `translate(${pan(cue.x, "cqw", 50)}, ${pan(cue.y, "cqh", 0)})`,
          }}
        >
          <Img
            src={frame.resources[0]}
            className="block w-full"
            onImageFrame={(image) => {
              if (image.naturalHeight)
                image.parentElement?.style.setProperty(
                  "--screen-ratio",
                  String(image.naturalWidth / image.naturalHeight),
                );
            }}
          />
          <VirtualCursor
            cue={cue}
            fps={frame.fps}
            cueOffsetFrames={frame.cueOffsetFrames}
            tSec={frame.tSec}
          />
        </div>
        {props.callout_label && (
          <Badge
            tone="neutral"
            className="absolute right-8 bottom-8"
            style={{ opacity: focus, fontSize: 24 }}
          >
            {props.callout_label}
          </Badge>
        )}
      </DeviceFrame>
    </Stage>
  );
}

export function BrowserUrlLoad({ props, frame }: Block<"browser_url_load">) {
  const { tSec, durSec } = frame;
  const typeAt =
    props.type_at_s ?? Math.min(0.055 * durSec, props.load_at_s ?? durSec);
  const loadAt = props.load_at_s ?? typeAt + 0.36 * durSec;
  const chars = Array.from(props.url_text);
  const typed = Math.floor(
    chars.length * cueProgress(tSec, typeAt, loadAt - typeAt),
  );
  const progress = easeOutCubic(cueProgress(tSec, loadAt, 0.3 * durSec));
  return (
    <Stage frame={frame} style={props}>
      <ScreenTitle text={props.headline} />
      <BrowserFrame
        className="absolute inset-x-[180px] bottom-[104px]"
        style={{ top: props.headline ? 176 : 104 }}
        url={chars.slice(0, typed).join("") || " "}
        loadingProgress={progress}
      >
        <Img
          src={frame.resources[0]}
          className="h-full w-full object-cover object-top"
          style={{
            opacity: progress,
            transform: `scale(${1.015 - 0.015 * progress})`,
            transformOrigin: "top",
          }}
        />
        {props.badge && (
          <Badge
            tone="neutral"
            className="absolute right-8 bottom-8"
            style={{ opacity: progress, fontSize: 23 }}
          >
            {props.badge}
          </Badge>
        )}
      </BrowserFrame>
    </Stage>
  );
}
