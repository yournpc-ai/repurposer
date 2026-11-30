// The video composition: tracks → clips → objects over the output timeline.
// TextPart identity/timing and all frame quantization arrive compiled; this
// adapter only evaluates values and paints the explicit inline layout.
import React from "react";
import {
  AbsoluteFill,
  Audio,
  Img,
  OffthreadVideo,
  Sequence,
  cancelRender,
  continueRender,
  delayRender,
  useCurrentFrame,
} from "remotion";

import {
  evaluateProperty,
  type AnimValue,
  type VideoClip,
  type VideoMotionBlockObject,
  type VideoSpec,
  type VideoTextObject,
  type VideoTextPart,
} from "@repurposer/video-spec";
import { hexToRgba } from "./engine/math";
import {
  colorBalanceMatrix,
  computeClipFx,
  croppedMediaStyle,
  evaluateColorGrade,
  frameStyle,
  GradeOverlayLayers,
  sanitizeSvgId,
  type ClipFxComputation,
} from "./engine/effects";
import { evaluateTransition } from "./engine/transitions";
import { CustomComponentScopeContext } from "./kit/scope";
import { MotionKitThemeContext, resolveMotionKitTokens, themeCssVars } from "./kit/tokens";
import { MotionBlockView } from "./MotionBlocks";

export { CustomComponentScopeContext } from "./kit/scope";

function scalar(v: AnimValue | undefined, fallback: number): number {
  return typeof v === "number" ? v : fallback;
}

function stringValue(v: AnimValue | undefined, fallback: string): string {
  return typeof v === "string" ? v : fallback;
}

function vec2(v: AnimValue | undefined): [number, number] | undefined {
  return Array.isArray(v) ? [v[0], v[1]] : undefined;
}

const gainLinear = (db: number) => Math.pow(10, db / 20);
const originCss = (origin: "center" | "top_left") =>
  origin === "top_left" ? "0% 0%" : "50% 50%";

const VARIABLE_FONT_IDS = new Set([
  "noto-serif-sc",
  "inter",
  "montserrat",
  "oswald",
  "playfair-display",
  "jetbrains-mono",
]);

const FontResources: React.FC<{
  fonts: VideoSpec["fonts"];
  onReady?: () => void;
  onError?: () => void;
}> = ({ fonts, onReady, onError }) => {
  const [handle] = React.useState(() => delayRender("video: loading pinned font resources"));
  React.useEffect(() => {
    let active = true;
    Promise.all(
      fonts.map(async (resource) => {
        const isVariableFace =
          VARIABLE_FONT_IDS.has(resource.font_id) &&
          resource.family !== "Noto Sans SC" &&
          resource.family !== "Noto Emoji";
        const face = new FontFace(
          resource.family,
          `url(${JSON.stringify(resource.url)}) format("${resource.format}")`,
          {
            style: "normal",
            weight: isVariableFace ? "100 900" : String(resource.weight),
            ...(resource.unicode_range ? { unicodeRange: resource.unicode_range } : {}),
          },
        );
        await face.load();
        if (active) {
          (document.fonts as FontFaceSet & { add(font: FontFace): void }).add(face);
        }
      }),
    )
      .then(() => {
        if (active) {
          continueRender(handle);
          onReady?.();
        }
      })
      .catch((error) => {
        if (!active) return;
        if (onError) {
          continueRender(handle);
          onError();
          return;
        }
        cancelRender(error);
      });
    return () => {
      active = false;
    };
  }, [fonts, handle, onReady, onError]);
  return null;
};

function wholeObjectStyle(
  clip: VideoClip,
  frame: number,
  fx?: ClipFxComputation,
): React.CSSProperties {
  const obj = clip.object;
  if (obj.kind === "audio") throw new Error("audio object has no visual layout");
  const { animations } = clip;
  const position =
    vec2(evaluateProperty(animations, obj.object_id, "transform.position", frame)) ??
    ([0, 0] as [number, number]);
  const scale = scalar(
    evaluateProperty(animations, obj.object_id, "transform.scale", frame),
    obj.transform.scale,
  );
  const rotation = scalar(
    evaluateProperty(animations, obj.object_id, "transform.rotation", frame),
    obj.transform.rotation,
  );
  const opacity = scalar(
    evaluateProperty(animations, obj.object_id, "opacity", frame),
    obj.opacity,
  );
  const blur =
    fx === undefined
      ? scalar(evaluateProperty(animations, obj.object_id, "filter.blur", frame), 0) ?? 0
      : 0;
  const flipX = obj.transform.flip_x ? -1 : 1;
  const flipY = obj.transform.flip_y ? -1 : 1;
  const scaleCss =
    flipX === 1 && flipY === 1
      ? `scale(${scale})`
      : `scale(${scale * flipX}, ${scale * flipY})`;
  return {
    position: "absolute",
    left: obj.layout.x,
    top: obj.layout.y,
    width: obj.layout.width,
    height: obj.layout.height,
    opacity,
    filter: fx ? fx.filterCss : blur > 0 ? `blur(${blur}px)` : undefined,
    mixBlendMode:
      obj.blend_mode && obj.blend_mode !== "normal"
        ? (obj.blend_mode as React.CSSProperties["mixBlendMode"])
        : undefined,
    ...(fx?.maskStyle ?? {}),
    transformOrigin: originCss(obj.transform.origin),
    transform: `translate(${obj.transform.x + position[0]}px, ${
      obj.transform.y + position[1]
    }px) ${scaleCss} rotate(${rotation}deg)`,
  };
}

function textPaintStyle(
  clip: VideoClip & { object: VideoTextObject },
  frame: number,
  textPartId: string | null = null,
): React.CSSProperties {
  const { animations, object } = clip;
  const objectId = object.object_id;
  const base = object.style;
  const wholeColor = stringValue(
    evaluateProperty(animations, objectId, "text.color", frame),
    base.color,
  );
  const wholeWeight = scalar(
    evaluateProperty(animations, objectId, "text.weight", frame),
    base.weight,
  );
  const wholeStrokeColor = stringValue(
    evaluateProperty(animations, objectId, "text.stroke_color", frame),
    base.stroke?.color ?? "transparent",
  );
  const wholeStrokeWidth = scalar(
    evaluateProperty(animations, objectId, "text.stroke_width", frame),
    base.stroke?.width ?? 0,
  );
  const color =
    textPartId === null
      ? wholeColor
      : stringValue(
          evaluateProperty(animations, objectId, "text.color", frame, textPartId),
          wholeColor,
        );
  const weight =
    textPartId === null
      ? wholeWeight
      : scalar(
          evaluateProperty(animations, objectId, "text.weight", frame, textPartId),
          wholeWeight,
        );
  const strokeColor =
    textPartId === null
      ? wholeStrokeColor
      : stringValue(
          evaluateProperty(animations, objectId, "text.stroke_color", frame, textPartId),
          wholeStrokeColor,
        );
  const strokeWidth =
    textPartId === null
      ? wholeStrokeWidth
      : scalar(
          evaluateProperty(animations, objectId, "text.stroke_width", frame, textPartId),
          wholeStrokeWidth,
        );
  const shadow = base.shadow;
  return {
    color,
    fontWeight: weight,
    WebkitTextStrokeColor: strokeColor,
    WebkitTextStrokeWidth: strokeWidth,
    paintOrder: strokeWidth > 0 ? "stroke fill" : undefined,
    ...(textPartId === null && shadow
      ? {
          textShadow: `${shadow.offset[0]}px ${shadow.offset[1]}px ${shadow.blur}px ${shadow.color}`,
        }
      : {}),
  };
}

function textPartStyle(
  clip: VideoClip & { object: VideoTextObject },
  part: VideoTextPart,
  frame: number,
  line: boolean,
): React.CSSProperties {
  const objectId = clip.object.object_id;
  const position =
    vec2(evaluateProperty(clip.animations, objectId, "transform.position", frame, part.part_id)) ??
    ([0, 0] as [number, number]);
  const scale = scalar(
    evaluateProperty(clip.animations, objectId, "transform.scale", frame, part.part_id),
    1,
  );
  const rotation = scalar(
    evaluateProperty(clip.animations, objectId, "transform.rotation", frame, part.part_id),
    0,
  );
  const opacity = scalar(
    evaluateProperty(clip.animations, objectId, "opacity", frame, part.part_id),
    1,
  );
  const blur = scalar(
    evaluateProperty(clip.animations, objectId, "filter.blur", frame, part.part_id),
    0,
  ) ?? 0;
  const wholeLetterSpacing = scalar(
    evaluateProperty(clip.animations, objectId, "text.letter_spacing", frame),
    clip.object.style.letter_spacing,
  );
  const letterSpacing = scalar(
    evaluateProperty(clip.animations, objectId, "text.letter_spacing", frame, part.part_id),
    wholeLetterSpacing,
  );
  return {
    ...textPaintStyle(clip, frame, part.part_id),
    display: line ? "block" : "inline-block",
    whiteSpace: line ? "pre-wrap" : "pre",
    position: !line && scale !== 1 ? "relative" : undefined,
    zIndex: !line && scale > 1.001 ? 2 : undefined,
    opacity,
    filter: blur > 0 ? `blur(${blur}px)` : undefined,
    letterSpacing: `${letterSpacing}em`,
    transformOrigin: "50% 50%",
    transform: `translate(${position[0]}px, ${position[1]}px) scale(${scale}) rotate(${rotation}deg)`,
  };
}

function targetedParts(
  object: VideoTextObject,
  kind: "word" | "grapheme",
  line: VideoTextPart,
): VideoTextPart[] {
  return object.parts
    .filter(
      (part) =>
        part.kind === kind &&
        part.layout_range.start === line.text_range.start &&
        part.layout_range.end === line.text_range.end,
    )
    .sort((a, b) => a.text_range.start - b.text_range.start);
}

const TextLine: React.FC<{
  clip: VideoClip & { object: VideoTextObject };
  line: VideoTextPart;
  lineIndex: number;
  granular: "word" | "grapheme" | null;
  frame: number;
  lineChipStyle?: React.CSSProperties;
}> = ({ clip, line, lineIndex, granular, frame, lineChipStyle }) => {
  const object = clip.object;
  const bgMode = object.style.background_mode ?? "box";
  const secondaryScale = object.style.secondary_line_scale ?? 1;
  const secondaryOpacity = object.style.secondary_line_opacity ?? 1;
  const isSecondary = lineIndex >= 1 && (secondaryScale < 1 || secondaryOpacity < 1);
  const partStyle = textPartStyle(clip, line, frame, true);
  const baseOpacity = typeof partStyle.opacity === "number" ? partStyle.opacity : 1;
  const baseStrokeWidth =
    typeof partStyle.WebkitTextStrokeWidth === "number" ? partStyle.WebkitTextStrokeWidth : 0;
  const secondaryOverrides: React.CSSProperties = isSecondary
    ? {
        fontSize:
          secondaryScale < 1
            ? Math.max(12, Math.round(object.style.font_size * secondaryScale))
            : undefined,
        opacity: baseOpacity * secondaryOpacity,
        marginTop:
          bgMode !== "line"
            ? Math.max(4, Math.round(object.style.font_size * 0.14))
            : undefined,
        ...(baseStrokeWidth > 0 && secondaryScale < 1
          ? {
              WebkitTextStrokeWidth: Math.max(
                1.5,
                Math.round(baseStrokeWidth * secondaryScale * 10) / 10,
              ),
            }
          : {}),
      }
    : {};
  const layoutOverrides: React.CSSProperties =
    bgMode === "line"
      ? {
          display: "inline-block",
          width: "fit-content",
          maxWidth: "100%",
          boxSizing: "border-box",
          ...lineChipStyle,
        }
      : bgMode === "pill"
        ? { width: "fit-content", maxWidth: "100%" }
        : { width: "100%" };
  const mergedLineStyle: React.CSSProperties = {
    ...partStyle,
    ...layoutOverrides,
    ...secondaryOverrides,
  };
  const finish = object.style.finish;
  if (finish === "chrome" || finish === "split_ink") {
    mergedLineStyle.backgroundImage = finish === "chrome"
      ? "linear-gradient(#fff 8%,#dce6ed 44%,#80909d 50%,#e9f3fb 80%)"
      : "linear-gradient(100deg,#fff2dc 53%,#ff9e87 53%)";
    mergedLineStyle.backgroundClip = "text";
    mergedLineStyle.WebkitTextFillColor = "transparent";
  } else if (finish === "outline") {
    mergedLineStyle.WebkitTextFillColor = "transparent";
  } else if (finish === "neon") {
    mergedLineStyle.textShadow = `0 0 ${8 + 4*Math.cos(frame*.13)}px #13c9c0`;
  }
  if (!granular) {
    return <div style={mergedLineStyle}>{line.text || "\u200b"}</div>;
  }
  const parts = targetedParts(object, granular, line);
  const chars = Array.from(object.text);
  const children: React.ReactNode[] = [];
  let cursor = line.text_range.start;
  for (const part of parts) {
    if (part.text_range.start < cursor) {
      throw new Error(`overlapping TextParts in ${object.object_id}`);
    }
    if (part.text_range.start > cursor) {
      children.push(chars.slice(cursor, part.text_range.start).join(""));
    }
    children.push(
      <span key={part.part_id} style={textPartStyle(clip, part, frame, false)}>
        {part.text}
      </span>,
    );
    cursor = part.text_range.end;
  }
  if (cursor < line.text_range.end) children.push(chars.slice(cursor, line.text_range.end).join(""));
  if (children.length === 0) children.push("\u200b");
  return <div style={mergedLineStyle}>{children}</div>;
};

const TextObjectView: React.FC<{
  clip: VideoClip & { object: VideoTextObject };
  fonts: VideoSpec["fonts"];
  frame: number;
  fx: ClipFxComputation;
}> = ({ clip, fonts, frame, fx }) => {
  const object = clip.object;
  const families = fonts.filter(
    (resource) =>
      resource.font_id === object.style.font.font_id &&
      resource.font_set_digest === object.style.font.digest,
  );
  if (families.length === 0) throw new Error(`no pinned font for ${object.object_id}`);
  const partKinds = new Set(
    object.parts
      .filter((part) =>
        clip.animations.some((animation) => animation.target_text_part_id === part.part_id),
      )
      .map((part) => part.kind),
  );
  const granular = partKinds.has("grapheme") ? "grapheme" : partKinds.has("word") ? "word" : null;
  const lines = object.parts.filter((part) => part.kind === "line");
  const letterSpacing = scalar(
    evaluateProperty(clip.animations, object.object_id, "text.letter_spacing", frame),
    object.style.letter_spacing,
  );
  const bgMode = object.style.background_mode ?? "box";
  const bgOpacity = object.style.background_opacity ?? 1;
  const [padX, padY] = object.style.background_padding ?? [0, 0];
  const bgRadius = object.style.background_radius ?? 0;
  const border = object.style.border ?? null;
  const textTransform = object.style.text_transform ?? "none";

  const bgColor = object.style.background
    ? bgOpacity < 1
      ? hexToRgba(object.style.background, bgOpacity)
      : object.style.background
    : null;
  const paddingCss = padX > 0 || padY > 0 ? `${padY}px ${padX}px` : undefined;
  const radiusCss = bgRadius > 0 ? bgRadius : undefined;
  const borderCss =
    border && border.width > 0 ? `${border.width}px solid ${border.color}` : undefined;
  const surfaceStyle: React.CSSProperties = {
    background: object.style.finish === "gradient_pill" ? "linear-gradient(110deg,#e2e9fd,#ebdaf5 60%,#f8e7ef)" : bgColor ?? "transparent",
    padding: paddingCss,
    borderRadius: radiusCss,
    border: borderCss,
  };
  const alignItems: React.CSSProperties["alignItems"] =
    object.style.align === "center"
      ? "center"
      : object.style.align === "right"
        ? "flex-end"
        : "flex-start";

  const lineElements = lines.map((line, lineIndex) => (
    <TextLine
      key={line.part_id}
      clip={clip}
      line={line}
      lineIndex={lineIndex}
      granular={granular}
      frame={frame}
      lineChipStyle={bgMode === "line" ? surfaceStyle : undefined}
    />
  ));

  return (
    <>
      {fx.svgDefs}
      <div
        style={{
          ...wholeObjectStyle(clip, frame, fx),
          ...textPaintStyle(clip, frame),
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems,
          boxSizing: "border-box",
          gap:
            bgMode === "line" ? Math.max(6, Math.round(object.style.font_size * 0.16)) : undefined,
          ...(bgMode === "box" ? surfaceStyle : { background: "transparent" }),
          fontFamily: families.map((resource) => resource.family).join(", "),
          fontSynthesis: "none",
          fontSize: object.style.font_size,
          textAlign: object.style.align,
          textTransform: textTransform === "uppercase" ? "uppercase" : undefined,
          letterSpacing: `${letterSpacing}em`,
          lineHeight: object.style.line_height,
          whiteSpace: "pre-wrap",
        }}
      >
        {bgMode === "pill" ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems,
              width: "fit-content",
              maxWidth: "100%",
              boxSizing: "border-box",
              ...surfaceStyle,
            }}
          >
            {lineElements}
          </div>
        ) : (
          lineElements
        )}
      </div>
    </>
  );
};

const VideoObjectView: React.FC<{ clip: VideoClip; frame: number; gain: number; fx: ClipFxComputation }> = ({
  clip,
  frame,
  gain,
  fx,
}) => {
  if (clip.object.kind !== "video" || !clip.source) return null;
  const object = clip.object;
  const base = gainLinear(object.gain_db) * gain;
  const gainAnim = clip.animations.find(
    (animation) =>
      animation.target_object_id === object.object_id &&
      animation.target_text_part_id === null &&
      animation.property === "audio.gain",
  );
  const volumeProp = gainAnim
    ? (localFrame: number) =>
        base *
        scalar(
          evaluateProperty(clip.animations, object.object_id, "audio.gain", localFrame),
          1,
        )
    : base;
  const hasOverride = Boolean(clip.audio_override && !object.muted);
  const playbackRate = clip.playback_rate ?? 1;
  const hasFrame = Boolean(object.frame);
  const mediaEl = (
    <OffthreadVideo
      src={clip.source.url}
      startFrom={clip.source.start_frame ?? 0}
      endAt={clip.source.end_frame}
      playbackRate={playbackRate}
      muted={object.muted || hasOverride}
      volume={hasOverride ? 0 : volumeProp}
      style={croppedMediaStyle(object.fit, object.crop)}
    />
  );
  return (
    <>
      {fx.svgDefs}
      <div style={wholeObjectStyle(clip, frame, fx)}>
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            overflow: object.crop || hasFrame ? "hidden" : undefined,
            ...frameStyle(object.frame),
          }}
        >
          {mediaEl}
          {fx.gradeOverlays}
        </div>
      </div>
      {hasOverride && clip.audio_override && (
        <Audio
          src={clip.audio_override.url}
          startFrom={clip.audio_override.start_frame ?? 0}
          endAt={clip.audio_override.end_frame}
          volume={volumeProp}
        />
      )}
    </>
  );
};

const ShapeObjectView: React.FC<{ clip: VideoClip; frame: number; fx: ClipFxComputation }> = ({ clip, frame, fx }) => {
  if (clip.object.kind !== "shape") return null;
  const object = clip.object;
  const { width, height } = object.layout;
  const paint = {
    fill: object.fill ?? "none",
    stroke: object.stroke ?? "none",
    strokeWidth: object.stroke_width,
  };
  const reveal = scalar(
    evaluateProperty(clip.animations, object.object_id, "path.reveal", frame),
    1,
  );
  return (
    <>
      {fx.svgDefs}
      <div style={wholeObjectStyle(clip, frame, fx)}>
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${width} ${height}`}
          role="presentation"
        >
          {object.shape === "rect" ? (
            <rect x={0} y={0} width={width} height={height} rx={object.corner_radius} {...paint} />
          ) : object.shape === "ellipse" ? (
            <ellipse cx={width / 2} cy={height / 2} rx={width / 2} ry={height / 2} {...paint} />
          ) : (
            <path
              d={object.path ?? ""}
              {...paint}
              pathLength={1}
              strokeDasharray={1}
              strokeDashoffset={1 - reveal}
            />
          )}
        </svg>
      </div>
    </>
  );
};

type CustomComponents = Record<string, React.ComponentType<Record<string, unknown>>>;

const VisualObjectView: React.FC<{
  clip: VideoClip;
  fonts: VideoSpec["fonts"];
  customComponents?: CustomComponents;
  compositionStyle?: VideoSpec["style"];
  fps: number;
  gain: number;
  cueOffsetFrames: number;
  tailFrames: number;
  idScope: string;
}> = ({ clip, fonts, compositionStyle, fps, gain, cueOffsetFrames, tailFrames, customComponents, idScope }) => {
  const frame = useCurrentFrame();
  const obj = clip.object;
  if (obj.kind === "audio") return null;
  const fx = computeClipFx(clip, frame, idScope);
  if (obj.kind === "text") {
    return <TextObjectView clip={clip as VideoClip & { object: VideoTextObject }} fonts={fonts} frame={frame} fx={fx} />;
  }
  if (obj.kind === "video") {
    return <VideoObjectView clip={clip} frame={frame} gain={gain} fx={fx} />;
  }
  if (obj.kind === "shape") {
    return <ShapeObjectView clip={clip} frame={frame} fx={fx} />;
  }
  if (obj.kind === "custom_component") {
    const Component = customComponents?.[obj.program_digest];
    return (
      <>
        {fx.svgDefs}
        <div
          className="mk-deterministic"
          style={{
            ...wholeObjectStyle(clip, frame, fx),
            background: obj.background === "transparent" ? undefined : obj.background,
          }}
        >
          {Component && (
            <CustomComponentScopeContext.Provider
              value={{
                width: obj.layout.width,
                height: obj.layout.height,
                fps,
                durationInFrames: clip.end_frame - clip.start_frame,
                resources: obj.resources,
              }}
            >
              <Component {...obj.props} />
            </CustomComponentScopeContext.Provider>
          )}
        </div>
      </>
    );
  }
  if (obj.kind === "motion_block") {
    return (
      <>
        {fx.svgDefs}
        <MotionBlockView
          clip={clip as VideoClip & { object: VideoMotionBlockObject }}
          fonts={fonts}
          compositionStyle={compositionStyle}
          fps={fps}
          frame={frame}
          tailFrames={tailFrames}
          cueOffsetFrames={cueOffsetFrames}
          containerStyle={wholeObjectStyle(clip, frame, fx)}
        />
      </>
    );
  }
  if (!clip.source) throw new Error(`${obj.kind} clip ${clip.clip_id} carries no source`);
  const imageCrop = obj.kind === "image" ? obj.crop : undefined;
  const imageFrame = obj.kind === "image" ? obj.frame : undefined;
  return (
    <>
      {fx.svgDefs}
      <div style={wholeObjectStyle(clip, frame, fx)}>
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            overflow: imageCrop || imageFrame ? "hidden" : undefined,
            ...frameStyle(imageFrame),
          }}
        >
          <Img src={clip.source.url} style={croppedMediaStyle(obj.fit, imageCrop)} />
          {fx.gradeOverlays}
        </div>
      </div>
    </>
  );
};

const AudioClipView: React.FC<{ clip: VideoClip }> = ({ clip }) => {
  if (clip.object.kind !== "audio" || !clip.source) return null;
  const src = clip.source;
  const base = gainLinear(clip.object.gain_db);
  const gainAnim = clip.animations.find(
    (animation) =>
      animation.target_object_id === clip.object.object_id &&
      animation.target_text_part_id === null &&
      animation.property === "audio.gain",
  );
  const volumeProp = gainAnim
    ? (frame: number) =>
        base *
        scalar(
          evaluateProperty(clip.animations, clip.object.object_id, "audio.gain", frame),
          1,
        )
    : base;
  if (clip.audio_override) {
    return (
      <Audio
        src={clip.audio_override.url}
        startFrom={clip.audio_override.start_frame ?? 0}
        endAt={clip.audio_override.end_frame}
        volume={volumeProp}
      />
    );
  }
  return (
    <Audio
      src={src.url}
      startFrom={src.start_frame ?? 0}
      endAt={src.end_frame}
      playbackRate={clip.playback_rate ?? 1}
      volume={volumeProp}
    />
  );
};

export const Video: React.FC<{
  spec: VideoSpec;
  customComponents?: CustomComponents;
  onFontsReady?: () => void;
  onFontsError?: () => void;
}> = ({ spec, customComponents, onFontsReady, onFontsError }) => {
  const frame = useCurrentFrame();
  const idScope = sanitizeSvgId(React.useId());
  const compGradeFilterId = `${idScope}_comp_grade_wb`;
  const cueOffsets = new Map((spec.transitions ?? []).map(t => [t.to_clip_id, t.cut_frame - t.start_frame]));
  const tailFrames = new Map((spec.transitions ?? []).map(t => [t.from_clip_id, t.end_frame - t.cut_frame]));
  const transitionAt = (clipId: string) => {
    for (const transition of spec.transitions ?? []) {
      if (frame < transition.start_frame || frame >= transition.end_frame) continue;
      const incoming = clipId === transition.to_clip_id;
      if (!incoming && clipId !== transition.from_clip_id) continue;
      const p = (frame - transition.start_frame) / (transition.end_frame - transition.start_frame - 1);
      return { style: evaluateTransition(transition.kind, incoming, p), gain: incoming ? p : 1 - p };
    }
    return { style: {}, gain: 1 };
  };
  const visualTracks = spec.tracks
    .filter((track) => track.kind === "visual")
    .sort((a, b) => a.order - b.order);
  const audioTracks = spec.tracks.filter((track) => track.kind === "audio");
  const kitTokens = resolveMotionKitTokens(spec.style);
  const compGrade = spec.color_grade ? evaluateColorGrade(spec.color_grade) : null;
  const compFilterParts: string[] = [];
  if (compGrade) {
    if (Math.abs(compGrade.brightness - 1) > 0.002) {
      compFilterParts.push(`brightness(${compGrade.brightness.toFixed(4)})`);
    }
    if (Math.abs(compGrade.contrast - 1) > 0.002) {
      compFilterParts.push(`contrast(${compGrade.contrast.toFixed(4)})`);
    }
    if (Math.abs(compGrade.saturate - 1) > 0.002) {
      compFilterParts.push(`saturate(${compGrade.saturate.toFixed(4)})`);
    }
    if (compGrade.hasColorMatrix) {
      compFilterParts.push(`url(#${compGradeFilterId})`);
    }
  }
  const visualNodes = visualTracks.flatMap((track) =>
    track.clips.map((clip) => {
      const { style, gain } = transitionAt(clip.clip_id);
      return (
        <Sequence
          key={clip.clip_id}
          from={clip.start_frame}
          durationInFrames={clip.end_frame - clip.start_frame}
        >
          <AbsoluteFill style={style}>
            <VisualObjectView
              clip={clip}
              fonts={spec.fonts}
              customComponents={customComponents}
              compositionStyle={spec.style}
              fps={spec.fps.num / spec.fps.den}
              tailFrames={tailFrames.get(clip.clip_id) ?? 0}
              cueOffsetFrames={cueOffsets.get(clip.clip_id) ?? 0}
              gain={gain}
              idScope={idScope}
            />
          </AbsoluteFill>
        </Sequence>
      );
    }),
  );
  return (
    <MotionKitThemeContext.Provider value={kitTokens}>
      <AbsoluteFill style={{ background: spec.background, ...themeCssVars(kitTokens) }}>
      <FontResources
        fonts={spec.fonts}
        onReady={onFontsReady}
        onError={onFontsError}
      />
      {compGrade?.hasColorMatrix && (
        <svg
          width={0}
          height={0}
          aria-hidden="true"
          style={{ position: "absolute", width: 0, height: 0, overflow: "hidden", pointerEvents: "none" }}
        >
          <defs>
            <filter id={compGradeFilterId} colorInterpolationFilters="sRGB">
              <feColorMatrix
                type="matrix"
                values={colorBalanceMatrix(compGrade.temperature, compGrade.tint)}
              />
            </filter>
          </defs>
        </svg>
      )}
      {compGrade ? (
        <AbsoluteFill style={{ filter: compFilterParts.length ? compFilterParts.join(" ") : undefined }}>
          {visualNodes}
          {(compGrade.vignette > 0.005 || compGrade.grain > 0.005) && (
            <GradeOverlayLayers
              idPrefix={`${idScope}_composition`}
              vignette={compGrade.vignette}
              grain={compGrade.grain}
              frame={frame}
            />
          )}
        </AbsoluteFill>
      ) : (
        visualNodes
      )}
      {audioTracks.flatMap((track) =>
        track.clips.map((clip) => (
          <Sequence
            key={clip.clip_id}
            from={clip.start_frame}
            durationInFrames={clip.end_frame - clip.start_frame}
          >
            <AudioClipView clip={clip} />
          </Sequence>
        )),
      )}
      </AbsoluteFill>
    </MotionKitThemeContext.Provider>
  );
};
