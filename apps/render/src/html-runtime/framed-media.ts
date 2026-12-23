import type { VideoClip } from "@rookie/video-spec";
import type { createMedia } from "./media";
import { px } from "./scene-motion";

const boxShadows = {
  none: "none",
  soft: "0 10px 28px rgba(15, 23, 42, 0.08), 0 2px 8px rgba(15, 23, 42, 0.04)",
  elevated: "0 24px 56px rgba(15, 23, 42, 0.15), 0 8px 20px rgba(15, 23, 42, 0.07)",
};

const dropShadows = {
  none: "",
  soft: "drop-shadow(0 10px 14px rgba(15, 23, 42, 0.08)) drop-shadow(0 2px 4px rgba(15, 23, 42, 0.04))",
  elevated: "drop-shadow(0 24px 28px rgba(15, 23, 42, 0.15)) drop-shadow(0 8px 10px rgba(15, 23, 42, 0.07))",
};

function glowDrops(color: string, radiusPx: number): string {
  const inner = Math.max(1, Math.round(radiusPx * 0.25));
  return `drop-shadow(0 0 ${inner}px ${color}) drop-shadow(0 0 ${radiusPx}px ${color})`;
}

export type MediaFrame = NonNullable<Extract<VideoClip["object"], { kind: "image" }>["frame"]>;

export function framedMedia(
  media: ReturnType<typeof createMedia>,
  frame: MediaFrame,
  layout: { width: number; height: number },
) {
  const frameHost = document.createElement("div");
  const phone = frame.device_frame === "iphone", browser = frame.device_frame === "browser";
  const shadowKey = frame.shadow ?? "none";
  const shadow = boxShadows[shadowKey];
  // Plain media without a device shell or border uses alpha-aware drop-shadow so transparent
  // rounded widgets, pills, stickers, and cutouts never cast a rectangular box halo.
  const useAlphaShadow = !phone && !browser && !frame.border_width && shadowKey !== "none";
  const filters: string[] = [];
  if (useAlphaShadow) filters.push(dropShadows[shadowKey]);
  if (frame.glow_color && frame.glow_px && frame.glow_px > 0) {
    filters.push(glowDrops(frame.glow_color, frame.glow_px));
  }
  // Grow the shell outwards so the media keeps its exact size and position.
  Object.assign(frameHost.style, {
    position: "absolute",
    boxSizing: "content-box",
    borderRadius: px(frame.corner_radius),
    boxShadow: useAlphaShadow ? "none" : shadow,
    filter: filters.join(" "),
  });
  const screen = document.createElement("div");
  Object.assign(screen.style, {
    position: "relative", width: "100%", height: "100%", overflow: "hidden", borderRadius: "inherit",
    isolation: "isolate",
  });
  frameHost.append(screen);
  screen.append(media.element);
  media.element.style.display = "block";
  if (media.isCanvas) {
    Object.assign(media.element.style, { position: "absolute", width: px(layout.width), height: px(layout.height) });
  }
  if (phone) {
    const outer = shadow === "none" ? boxShadows.elevated : shadow;
    Object.assign(frameHost.style, {
      background: "linear-gradient(145deg, #4B433D 0%, #26211E 28%, #161311 72%, #3A322D 100%)",
      boxShadow: outer + ", inset 0 1.5px 2px rgba(255,255,255,0.22), inset 0 -1.5px 2px rgba(0,0,0,0.5)",
    });
    for (const [side, top, height] of [["left", "22%", "6%"], ["left", "30%", "6%"], ["right", "28%", "10%"]]) {
      const button = document.createElement("div");
      Object.assign(button.style, {
        position: "absolute", [side]: "-3px", top, height, width: "3px", borderRadius: "2px",
        background: "linear-gradient(#514942, #26211E 70%, #423B35)",
      });
      frameHost.append(button);
    }
  } else if (browser) {
    Object.assign(frameHost.style, {
      overflow: "hidden", borderRadius: "14px", border: "1px solid rgba(15,23,42,0.10)",
      marginLeft: "-1px", marginTop: "calc(-1px - var(--bar-height))", paddingTop: "var(--bar-height)",
    });
    screen.style.borderRadius = "0";
    const bar = document.createElement("div");
    Object.assign(bar.style, {
      position: "absolute", inset: "0 0 auto", height: "var(--bar-height)", background: "#F5F5F4",
      display: "flex", alignItems: "center", gap: "6px", paddingLeft: "12px",
      borderBottom: "1px solid rgba(15,23,42,0.10)",
    });
    for (const color of ["#FF5F57", "#FEBC2E", "#28C840"]) {
      const dot = document.createElement("div");
      Object.assign(dot.style, { width: "8px", height: "8px", borderRadius: "50%", background: color });
      bar.append(dot);
    }
    frameHost.prepend(bar);
  }
  // Paint above the image without shrinking its content box.
  if (phone || frame.border_width) {
    const rim = document.createElement("div");
    Object.assign(rim.style, {
      position: "absolute", inset: "0", borderRadius: "inherit", pointerEvents: "none",
      border: frame.border_width ? px(frame.border_width) + " solid " + (frame.border_color ?? "#000000") : "",
      boxShadow: phone ? "inset 0 0 0 1px rgba(255,255,255,0.08)" : "",
    });
    screen.append(rim);
  }
  let lastWidth = 0, lastHeight = 0;
  return {
    frameHost,
    position() {
      const { left, top, width, height } = media.contentBox();
      // For a fixed layout the centered offsets only change with the decoded aspect ratio.
      if (width === lastWidth && height === lastHeight) return;
      lastWidth = width;
      lastHeight = height;
      Object.assign(frameHost.style, { left: px(left), top: px(top), width: px(width), height: px(height) });
      if (phone) {
        const bezel = Math.max(4, Math.round(width * 0.032));
        const outerR = Math.round(width * 0.145);
        const innerR = Math.max(4, Math.round(outerR - bezel * 0.85));
        Object.assign(frameHost.style, { padding: px(bezel), margin: px(-bezel), borderRadius: px(outerR) });
        screen.style.borderRadius = px(innerR);
      } else if (browser) {
        const barHeight = Math.max(24, Math.round(width * 0.028));
        frameHost.style.setProperty("--bar-height", px(barHeight));
      } else if (frame.corner_radius > 0) {
        const minSide = Math.min(width, height);
        const isCircle = Math.abs(width - height) <= 1 && frame.corner_radius >= minSide / 2;
        screen.style.clipPath = isCircle
          ? "circle(50% at 50% 50%)"
          : "inset(0 round " + px(Math.min(frame.corner_radius, minSide / 2)) + ")";
      }
      if (media.isCanvas) Object.assign(media.element.style, { left: px(-left), top: px(-top) });
    },
  };
}
