import React from "react";
import type { VideoMotionBlockObject } from "@repurposer/video-spec";

export interface CustomComponentScope {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  resources: VideoMotionBlockObject["resources"];
}

export const CustomComponentScopeContext = React.createContext<CustomComponentScope | null>(null);
