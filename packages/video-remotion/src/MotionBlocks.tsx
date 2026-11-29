import React from "react";
import { Img } from "remotion";
import type { VideoClip, VideoMotionBlockObject, VideoSpec } from "@repurposer/video-spec";

import { ImageAdapter, type Frame } from "./blocks/Stage";
import { fontStack, resolveResourceUrl } from "./blocks/legacyHelpers";
import { ProductShowcaseBlock } from "./blocks/ProductShowcaseBlock";
import { KineticTitleBlock } from "./blocks/KineticTitleBlock";
import { StatementHookBlock } from "./blocks/StatementHookBlock";
import { MetricGridBlock } from "./blocks/MetricGridBlock";
import { ClosingCtaBlock } from "./blocks/ClosingCtaBlock";
import { KineticBeatBlock } from "./blocks/KineticBeatBlock";
import { UiMontageBlock } from "./blocks/UiMontageBlock";
import { ChatDemoBlock } from "./blocks/ChatDemoBlock";
import { CodeTerminalBlock } from "./blocks/CodeTerminalBlock";
import { CursorMagneticClick, ZoomFollowsClick, BrowserUrlLoad } from "./blocks/InteractiveBlocks";
import { LogoWallBlock } from "./blocks/LogoWallBlock";
import { DeviceMockupBlock } from "./blocks/DeviceMockupBlock";
import { FlowDiagramBlock } from "./blocks/FlowDiagramBlock";
import { SplitCompareBlock } from "./blocks/SplitCompareBlock";
import { StepTimelineBlock } from "./blocks/StepTimelineBlock";
import { BentoFeaturesBlock } from "./blocks/BentoFeaturesBlock";
import { DataChartBlock } from "./blocks/DataChartBlock";
import { QuoteProofBlock } from "./blocks/QuoteProofBlock";

function narrative<P>(Block: React.ComponentType<{ props: P; frame: Frame }>) {
  return (props: VideoMotionBlockObject["props"], frame: Frame) => <Block props={props as P} frame={frame} />;
}

type DirectBlockId = "kinetic_title" | "product_showcase" | "statement_hook" | "metric_grid" | "closing_cta";
type NarrativeBlockId = Exclude<VideoMotionBlockObject["block_id"], DirectBlockId>;

const narratives = {
  cursor_magnetic_click: narrative(CursorMagneticClick),
  zoom_follows_click: narrative(ZoomFollowsClick),
  browser_url_load: narrative(BrowserUrlLoad),
  kinetic_beat: narrative(KineticBeatBlock),
  ui_montage: narrative(UiMontageBlock),
  chat_demo: narrative(ChatDemoBlock),
  code_terminal: narrative(CodeTerminalBlock),
  logo_wall: narrative(LogoWallBlock),
  device_mockup: narrative(DeviceMockupBlock),
  flow_diagram: narrative(FlowDiagramBlock),
  split_compare: narrative(SplitCompareBlock),
  step_timeline: narrative(StepTimelineBlock),
  bento_features: narrative(BentoFeaturesBlock),
  data_chart: narrative(DataChartBlock),
  quote_proof: narrative(QuoteProofBlock),
} satisfies Record<NarrativeBlockId, (props: VideoMotionBlockObject["props"], frame: Frame) => React.ReactNode>;

export const MotionBlockView: React.FC<{
  clip: VideoClip & { object: VideoMotionBlockObject };
  fonts: VideoSpec["fonts"];
  compositionStyle?: VideoSpec["style"];
  fps: number;
  frame: number;
  cueOffsetFrames?: number;
  tailFrames?: number;
  containerStyle: React.CSSProperties;
}> = ({ clip, fonts, compositionStyle, fps, cueOffsetFrames = 0, tailFrames = 0, frame, containerStyle }) => {
  const id = clip.object.block_id;
  if (id in narratives) {
    const render = narratives[id as keyof typeof narratives];
    const { layout, resources, props } = clip.object;
    const timing: Frame = {
      width: layout.width,
      height: layout.height,
      tSec: (frame - cueOffsetFrames) / fps,
      durSec: (clip.end_frame - clip.start_frame - cueOffsetFrames - tailFrames) / fps,
      scaleUnit: Math.min(layout.width / 1920, layout.height / 1080),
      fontFamily: fontStack(fonts),
      resources: resources.map((resource, i) => resolveResourceUrl(clip, clip.object, i) ?? resource.url),
      compositionStyle,
    };
    return (
      <div style={containerStyle}>
        <ImageAdapter.Provider value={Img}>{render(props, timing)}</ImageAdapter.Provider>
      </div>
    );
  }
  return (
    <div style={containerStyle}>
      {id === "product_showcase" ? (
        <ProductShowcaseBlock cueOffsetFrames={cueOffsetFrames} clip={clip} fonts={fonts} compositionStyle={compositionStyle} fps={fps} frame={frame} />
      ) : id === "statement_hook" ? (
        <StatementHookBlock cueOffsetFrames={cueOffsetFrames} clip={clip} fonts={fonts} compositionStyle={compositionStyle} fps={fps} frame={frame} />
      ) : id === "metric_grid" ? (
        <MetricGridBlock tailFrames={tailFrames} cueOffsetFrames={cueOffsetFrames} clip={clip} fonts={fonts} compositionStyle={compositionStyle} fps={fps} frame={frame} />
      ) : id === "closing_cta" ? (
        <ClosingCtaBlock clip={clip} fonts={fonts} compositionStyle={compositionStyle} fps={fps} frame={frame} />
      ) : (
        <KineticTitleBlock clip={clip} fonts={fonts} compositionStyle={compositionStyle} fps={fps} frame={frame} />
      )}
    </div>
  );
};
