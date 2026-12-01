import React from "react";
import type { VideoCustomComponentObject } from "@repurposer/video-spec";

export interface CustomComponentScope {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  resources: VideoCustomComponentObject["resources"];
}

export const CustomComponentScopeContext = React.createContext<CustomComponentScope | null>(null);
