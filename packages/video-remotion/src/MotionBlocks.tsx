import React from "react";
import { Img } from "remotion";
import type { VideoClip, VideoMotionBlockObject, VideoSpec } from "@repurposer/video-spec";

import { ImageAdapter, type Frame } from "./blocks/Stage";
import { CustomComponentScopeContext } from "./kit/scope";
import { ProductShowcaseBlock } from "./blocks/ProductShowcaseBlock";
import { StatementHookBlock } from "./blocks/StatementHookBlock";
import { MetricGridBlock } from "./blocks/MetricGridBlock";
import { ClosingCtaBlock } from "./blocks/ClosingCtaBlock";
import { KineticBeatBlock } from "./blocks/KineticBeatBlock";
import { UiMontageBlock } from "./blocks/UiMontageBlock";
import { ChatDemoBlock } from "./blocks/ChatDemoBlock";
import { CodeTerminalBlock } from "./blocks/CodeTerminalBlock";
import { ZoomFollowsClick, BrowserUrlLoad } from "./blocks/InteractiveBlocks";
import { LogoWallBlock } from "./blocks/LogoWallBlock";
import { DeviceMockupBlock } from "./blocks/DeviceMockupBlock";
import { FlowDiagramBlock } from "./blocks/FlowDiagramBlock";
import { SplitCompareBlock } from "./blocks/SplitCompareBlock";
import { StepTimelineBlock } from "./blocks/StepTimelineBlock";
import { BentoFeaturesBlock } from "./blocks/BentoFeaturesBlock";
import { DataChartBlock } from "./blocks/DataChartBlock";
import { QuoteProofBlock } from "./blocks/QuoteProofBlock";
import { EditorialGridFrameBlock } from "./blocks/EditorialGridFrameBlock";

function narrative<P>(Block: React.ComponentType<{ props: P; frame: Frame }>) {
  return (props: VideoMotionBlockObject["props"], frame: Frame) => <Block props={props as P} frame={frame} />;
}

const narratives = {
  product_showcase: narrative(ProductShowcaseBlock),
  statement_hook: narrative(StatementHookBlock),
  metric_grid: narrative(MetricGridBlock),
  closing_cta: narrative(ClosingCtaBlock),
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
  editorial_grid_frame: narrative(EditorialGridFrameBlock),
} satisfies Record<VideoMotionBlockObject["block_id"], (props: VideoMotionBlockObject["props"], frame: Frame) => React.ReactNode>;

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
  const { block_id, layout, resources, props } = clip.object;
  const families = [...new Set(fonts.map(font => JSON.stringify(font.family)))];
  const duration = clip.end_frame - clip.start_frame;
  const timing: Frame = {
    ...layout, fps, cueOffsetFrames, compositionStyle,
    tSec: (frame - cueOffsetFrames) / fps, durSec: (duration - cueOffsetFrames - tailFrames) / fps,
    scaleUnit: Math.min(layout.width / 1920, layout.height / 1080),
    fontFamily: [...families, '"Inter"', "sans-serif"].join(", "),
    resources: resources.map((res, i) => i === 0 && clip.source?.digest === res.digest ? clip.source.url : res.url),
    mediaResources: resources.map((res, i) => ({
      ...res,
      url: i === 0 && clip.source?.digest === res.digest ? clip.source.url : res.url,
    })),
  };
  if (!resources.length && clip.source) timing.resources.push(clip.source.url);
  return <div style={containerStyle}>
    <CustomComponentScopeContext.Provider value={{...layout, fps, resources, durationInFrames: duration}}>
      <ImageAdapter.Provider value={Img}>{narratives[block_id](props, timing)}</ImageAdapter.Provider>
    </CustomComponentScopeContext.Provider>
  </div>;
};
