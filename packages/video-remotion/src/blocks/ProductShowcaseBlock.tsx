import React from "react";
import { Img } from "remotion";
import type { VideoClip, VideoMotionBlockObject, VideoSpec } from "@repurposer/video-spec";
import { cueProgress, easeInOutCubic, lerp, easeOutCubic, hexToRgba, springOut } from "../engine/math";
import { StudioBackdrop, type BackdropStyle } from "../engine/backdrop";
import { evaluateCamera, type CameraPreset } from "../engine/camera";
import { VirtualCursor, type CursorCue } from "../engine/cursor";
import { cardSurfaceStyle, resolveBlockStyle, type ResolvedStyleTokens } from "../engine/styles";
import { fontStack, resolveResourceUrl } from "./legacyHelpers";

interface ProductShowcaseCallout {
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string | null;
}

export const ProductShowcaseBlock: React.FC<{
  clip: VideoClip & { object: VideoMotionBlockObject };
  fonts: VideoSpec["fonts"];
  compositionStyle?: ResolvedStyleTokens;
  fps: number;
  frame: number;
  cueOffsetFrames: number;
}> = ({ clip, fonts, compositionStyle, fps, cueOffsetFrames, frame }) => {
  const obj = clip.object;
  const props = obj.props as {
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
    callout_steps?: (ProductShowcaseCallout & { start_s: number; end_s: number; zoom_scale?: number })[];
    callout?: ProductShowcaseCallout | null;
    accent_color?: string | null;
    backdrop_style?: BackdropStyle | null;
    show_backdrop?: boolean;
  };

  const width = obj.layout.width;
  const height = obj.layout.height;
  const scaleUnit = Math.min(width / 1920, height / 1080);
  const durationFrames = Math.max(1, clip.end_frame - clip.start_frame);
  const tSec = frame / fps;

  const tokens = resolveBlockStyle(compositionStyle, props, {
    theme: "light",
    accent: "#0D9488",
    backdrop_style: "ambient_mesh",
  });
  const isDark = tokens.isDark;
  const chromeMode = props.chrome_mode ?? "browser";
  const accent = tokens.accent;
  const showBackdrop = props.show_backdrop ?? true;
  const cameraMotion = props.camera_motion ?? "settle_tilt";
  const entranceDur = Math.max(0.2, props.entrance_duration_s ?? 0.9);
  const zoomScale = Math.max(1.0, Math.min(1.35, props.zoom_scale ?? 1.05));
  const focusX = Math.max(0.1, Math.min(0.9, props.focus_x ?? 0.5));
  const focusY = Math.max(0.1, Math.min(0.9, props.focus_y ?? 0.35));

  const cueSec = (frame - cueOffsetFrames) / fps;
  const steps = props.callout_steps ?? [];
  const stepCamera = props.camera_preset !== "scroll_reveal" && (steps.length >= 2 || steps.some(s => s.zoom_scale != null));
  let x = focusX;
  let y = focusY;
  let zoom = zoomScale;
  if (stepCamera) {
    for (const [i, step] of steps.entries()) {
      // Touching windows still need a continuous move into the next focus.
      const previous = steps[i - 1];
      const from = !previous ? step.start_s - 0.45
        : previous.end_s < step.start_s ? previous.end_s
        : Math.max(previous.start_s, step.start_s - 0.45);
      const blend = easeInOutCubic(cueProgress(cueSec, from, step.start_s - from));
      x = lerp(x, step.x + step.width / 2, blend);
      y = lerp(y, step.y + step.height / 2, blend);
      zoom = lerp(zoom, step.zoom_scale ?? Math.max(zoomScale, 1.32), blend);
      if (cueSec < step.start_s) break;
    }
  }
  const camera = evaluateCamera(
    props.camera_preset ?? "flat", tSec, Math.max(1, durationFrames - 1) / fps,
    x, y, zoom, props.scroll_from_y ?? 0, props.scroll_to_y ?? 1,
    { motion: cameraMotion, entranceSec: entranceDur, unit: scaleUnit, stepCamera },
  );
  const imageUrl = resolveResourceUrl(clip, obj, 0);
  const padX = Math.round((chromeMode === "frameless" ? 72 : 96) * scaleUnit);
  const padTop = Math.round((chromeMode === "frameless" ? 50 : 62) * scaleUnit);
  const padBottom = Math.round((chromeMode === "frameless" ? 56 : 78) * scaleUnit);
  const radius = tokens.hasCompositionStyle
    ? tokens.cardTreatment === "brutal_offset"
      ? Math.round(2 * scaleUnit)
      : tokens.cardTreatment === "editorial_rule"
        ? Math.round(4 * scaleUnit)
        : tokens.cardTreatment === "minimal_hairline"
          ? Math.round(6 * scaleUnit)
          : Math.round(16 * scaleUnit)
    : Math.round(16 * scaleUnit);
  const chromeHeight = Math.round(38 * scaleUnit);
  const dotSize = Math.max(6, Math.round(9 * scaleUnit));

  const chromeBg = tokens.hasCompositionStyle ? tokens.surfaceBg : (isDark ? "#11141C" : "#FFFFFF");
  const dividerColor = tokens.hasCompositionStyle
    ? hexToRgba(tokens.lineColor, tokens.cardTreatment === "editorial_rule" ? 0.9 : 0.55)
    : (isDark ? "rgba(255, 255, 255, 0.07)" : "rgba(15, 23, 42, 0.08)");
  const urlBg = tokens.hasCompositionStyle
    ? hexToRgba(tokens.lineColor, isDark ? 0.25 : 0.14)
    : (isDark ? "rgba(255, 255, 255, 0.045)" : "rgba(15, 23, 42, 0.045)");
  const urlText = tokens.hasCompositionStyle ? tokens.secondaryInk : (isDark ? "#BFCAD3" : "#3A474C");

  const frameSurface: React.CSSProperties = tokens.hasCompositionStyle
    ? {
        ...cardSurfaceStyle(tokens, { scaleUnit, elevated: true }),
        borderRadius: radius,
        background: chromeBg,
      }
    : {
        borderRadius: radius,
        border: `1px solid ${isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(15, 23, 42, 0.11)"}`,
        background: chromeBg,
        boxShadow: isDark
          ? `0 ${Math.round(36 * scaleUnit)}px ${Math.round(90 * scaleUnit)}px rgba(0, 0, 0, 0.62), 0 ${Math.round(6 * scaleUnit)}px ${Math.round(20 * scaleUnit)}px rgba(0, 0, 0, 0.4)`
          : `0 ${Math.round(28 * scaleUnit)}px ${Math.round(72 * scaleUnit)}px rgba(15, 23, 42, 0.14), 0 ${Math.round(4 * scaleUnit)}px ${Math.round(14 * scaleUnit)}px rgba(15, 23, 42, 0.06)`,
      };

  const { cropX, cropY } = camera;
  const sizeCapture = React.useCallback((image: HTMLImageElement) => {
    // Remotion calls this after decode, before releasing the frame for capture.
    if (image.parentElement && image.naturalWidth > 0 && image.naturalHeight > 0) {
      image.parentElement.style.setProperty("--capture-ratio", String(image.naturalWidth / image.naturalHeight));
    }
  }, []);

  const step = props.callout_steps?.find(s => s.start_s <= cueSec && cueSec < s.end_s);
  const callout = props.callout_steps?.length ? step : props.callout;
  const sinceReveal = step ? cueSec - step.start_s : tSec - entranceDur * 0.68;
  const calloutT = callout ? springOut(Math.max(0, sinceReveal), 11.5, 0.84) : 0;
  const calloutAlpha = callout ? easeOutCubic(sinceReveal / 0.42) : 0;
  const bracketLen = Math.round(14 * scaleUnit);
  const bracketThick = Math.max(1.5, Math.round(2 * scaleUnit));

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        background: showBackdrop
          ? tokens.hasCompositionStyle
            ? tokens.canvasBg
            : (isDark ? "#070B11" : "#F5F7FA")
          : "transparent",
        fontFamily: fontStack(fonts),
      }}
    >
      {showBackdrop ? (
        <StudioBackdrop
          theme={tokens.theme}
          accent={accent}
          accentSecondary={tokens.accentSecondary}
          canvasBg={tokens.hasCompositionStyle ? tokens.canvasBg : undefined}
          lineColor={tokens.hasCompositionStyle ? tokens.lineColor : undefined}
          scaleUnit={scaleUnit}
          style={tokens.backdropStyle}
          tSec={tSec}
        />
      ) : null}

      <div
        style={{
          position: "absolute",
          left: padX,
          right: padX,
          top: padTop,
          bottom: padBottom,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          perspective: camera.perspective,
        }}
      >
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            overflow: "hidden",
            ...frameSurface,
            opacity: camera.opacity,
            transform: camera.stage,
            transformOrigin: "50% 60%",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* Precision specular top edge highlight */}
          <div
            style={{
              position: "absolute",
              top: 0,
              left: "12%",
              right: "12%",
              height: 1,
              background: isDark
                ? "linear-gradient(90deg, transparent, rgba(255,255,255,0.28), transparent)"
                : "linear-gradient(90deg, transparent, rgba(255,255,255,0.9), transparent)",
              pointerEvents: "none",
              zIndex: 4,
            }}
          />

          {chromeMode === "browser" ? (
            <div
              style={{
                height: chromeHeight,
                flexShrink: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: `0 ${Math.round(16 * scaleUnit)}px`,
                background: chromeBg,
                borderBottom: `1px solid ${dividerColor}`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: Math.round(7 * scaleUnit), width: "22%" }}>
                {["#B8776B", "#B59963", "#739883"].map(color => (
                  <span key={color} style={{ width: dotSize, height: dotSize, borderRadius: "50%", background: color }} />
                ))}
              </div>

              {props.url_bar ? (
                <div
                  style={{
                    padding: `${Math.round(4 * scaleUnit)}px ${Math.round(16 * scaleUnit)}px`,
                    borderRadius: Math.round(6 * scaleUnit),
                    background: urlBg,
                    color: urlText,
                    fontSize: Math.max(11, Math.round(13 * scaleUnit)),
                    letterSpacing: "0.02em",
                    fontWeight: 500,
                    maxWidth: "52%",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {props.url_bar}
                </div>
              ) : (
                <div />
              )}

              <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", width: "22%" }}>
                {props.badge ? (
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: Math.round(6 * scaleUnit),
                      padding: `${Math.round(3 * scaleUnit)}px ${Math.round(10 * scaleUnit)}px`,
                      borderRadius:
                        tokens.cardTreatment === "editorial_rule" || tokens.cardTreatment === "brutal_offset"
                          ? Math.round(3 * scaleUnit)
                          : 999,
                      background:
                        tokens.cardTreatment === "editorial_rule" || tokens.cardTreatment === "brutal_offset"
                          ? accent
                          : hexToRgba(accent, isDark ? 0.16 : 0.12),
                      border:
                        tokens.cardTreatment === "editorial_rule"
                          ? `1.5px solid ${tokens.lineColor}`
                          : `1px solid ${hexToRgba(accent, 0.34)}`,
                      color:
                        tokens.cardTreatment === "editorial_rule" || tokens.cardTreatment === "brutal_offset"
                          ? tokens.accentInk
                          : tokens.hasCompositionStyle
                            ? tokens.accentText
                            : (isDark ? "#E2E8F0" : "#0F172A"),
                      fontSize: Math.max(10, Math.round(11.5 * scaleUnit)),
                      fontWeight: tokens.headingWeight === 900 ? 900 : 600,
                      letterSpacing: "0.04em",
                    }}
                  >
                    {tokens.cardTreatment !== "editorial_rule" && tokens.cardTreatment !== "brutal_offset" ? (
                      <span
                        style={{
                          width: Math.max(5, Math.round(6 * scaleUnit)),
                          height: Math.max(5, Math.round(6 * scaleUnit)),
                          borderRadius: "50%",
                          background: accent,
                        }}
                      />
                    ) : null}
                    {props.badge}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Captured UI viewport with subtle camera push-in & optional precision callout */}
          <div
            style={{
              position: "relative",
              flex: 1,
              overflow: "hidden",
              background: isDark ? "#0B0E14" : "#FFFFFF",
            }}
          >
            <div
              style={{
                position: "absolute",
                inset: 0,
                containerType: "size",
                transformOrigin: camera.origin,
                filter: camera.blur > 0 ? `blur(${camera.blur}px)` : undefined,
                transform: camera.viewport,
              }}
            >
              {/* Crop one source-sized plane so the image and its normalized box travel together. */}
              <div
                style={{
                  position: "absolute",
                  left: `${cropX}%`,
                  top: `${cropY}%`,
                  transform: `translate(-${cropX}%, -${cropY}%)`,
                  width: "max(100%, calc(100cqh * var(--capture-ratio, 1.7778)))",
                }}
              >
                {imageUrl ? (
                  <Img src={imageUrl} onImageFrame={sizeCapture} style={{ display: "block", width: "100%" }} />
                ) : null}

                {props.cursor && <VirtualCursor cue={props.cursor} tSec={cueSec} scaleUnit={scaleUnit} accent={accent} />}
                {callout && calloutAlpha > 0.005 ? (
                  <div
                    style={{
                      position: "absolute",
                      left: `${callout.x * 100}%`,
                      top: `${callout.y * 100}%`,
                      width: `${callout.width * 100}%`,
                      height: `${callout.height * 100}%`,
                      borderRadius: Math.round(10 * scaleUnit),
                      boxSizing: "border-box",
                      border: `1px solid ${hexToRgba(accent, isDark ? 0.52 : 0.36)}`,
                      boxShadow: `0 0 0 9999px rgba(${isDark ? "7, 11, 17" : "15, 23, 42"}, ${(isDark ? 0.3 : 0.16) * calloutAlpha}), inset 0 0 0 1px ${isDark ? "rgba(255, 255, 255, 0.14)" : "rgba(255, 255, 255, 0.65)"}, 0 ${Math.round(8 * scaleUnit)}px ${Math.round(24 * scaleUnit)}px ${hexToRgba(accent, isDark ? 0.22 : 0.14)}`,
                      opacity: calloutAlpha,
                      transform: step ? undefined : `scale(${0.97 + 0.03 * calloutT})`,
                      pointerEvents: "none",
                      zIndex: 3,
                    }}
                  >
                    {/* Subtle precision corner ticks */}
                    <span style={{ position: "absolute", top: -1, left: -1, width: bracketLen, height: bracketLen, borderTop: `${bracketThick}px solid ${hexToRgba(accent, 0.85)}`, borderLeft: `${bracketThick}px solid ${hexToRgba(accent, 0.85)}`, borderTopLeftRadius: Math.round(9 * scaleUnit) }} />
                    <span style={{ position: "absolute", top: -1, right: -1, width: bracketLen, height: bracketLen, borderTop: `${bracketThick}px solid ${hexToRgba(accent, 0.85)}`, borderRight: `${bracketThick}px solid ${hexToRgba(accent, 0.85)}`, borderTopRightRadius: Math.round(9 * scaleUnit) }} />
                    <span style={{ position: "absolute", bottom: -1, left: -1, width: bracketLen, height: bracketLen, borderBottom: `${bracketThick}px solid ${hexToRgba(accent, 0.85)}`, borderLeft: `${bracketThick}px solid ${hexToRgba(accent, 0.85)}`, borderBottomLeftRadius: Math.round(9 * scaleUnit) }} />
                    <span style={{ position: "absolute", bottom: -1, right: -1, width: bracketLen, height: bracketLen, borderBottom: `${bracketThick}px solid ${hexToRgba(accent, 0.85)}`, borderRight: `${bracketThick}px solid ${hexToRgba(accent, 0.85)}`, borderBottomRightRadius: Math.round(9 * scaleUnit) }} />

                    {callout.label ? (
                      <div
                        style={{
                          position: "absolute",
                          left: 0,
                          ...(callout.y > 0.14
                            ? { bottom: "100%", marginBottom: Math.round(10 * scaleUnit) }
                            : { top: "100%", marginTop: Math.round(10 * scaleUnit) }),
                          display: "inline-flex",
                          alignItems: "center",
                          gap: Math.round(7 * scaleUnit),
                          padding: `${Math.round(6 * scaleUnit)}px ${Math.round(13 * scaleUnit)}px`,
                          borderRadius: 999,
                          background: isDark ? "rgba(11, 17, 26, 0.9)" : "rgba(15, 23, 42, 0.86)",
                          border: `1px solid ${hexToRgba(accent, 0.4)}`,
                          color: "#F8FAFC",
                          fontSize: Math.max(12, Math.round(13.5 * scaleUnit)),
                          fontWeight: 600,
                          letterSpacing: "0.015em",
                          whiteSpace: "nowrap",
                          boxShadow: `0 ${Math.round(8 * scaleUnit)}px ${Math.round(22 * scaleUnit)}px rgba(0, 0, 0, 0.24)`,
                        }}
                      >
                        <span style={{ width: Math.max(5, Math.round(6 * scaleUnit)), height: Math.max(5, Math.round(6 * scaleUnit)), borderRadius: "50%", background: accent }} />
                        {callout.label}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

