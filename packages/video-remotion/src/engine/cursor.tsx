import { Cursor } from "../kit/pointer";

export interface CursorCue {
  x: number; y: number;
  click_at_s: number;
  start_x?: number | null; start_y?: number | null;
}

export function clickCameraScale(elapsed: number): number {
  return elapsed < 0 ? 1 : 1 + .025 * Math.sin(Math.min(1,elapsed/.38)*Math.PI) * Math.exp(-4*elapsed);
}

export function VirtualCursor({cue, fps, cueOffsetFrames, tSec, size = 32}: {
  cue: CursorCue; fps: number; cueOffsetFrames: number; tSec: number; size?: number;
}) {
  const start = Math.max(0, cue.click_at_s - .85);
  if (tSec < start) return null;
  return <Cursor size={size} normalized points={[
    {atFrame: cueOffsetFrames + start * fps, x: cue.start_x ?? .08, y: cue.start_y ?? .88},
    {atFrame: cueOffsetFrames + cue.click_at_s * fps, x: cue.x, y: cue.y, click: true},
  ]}/>;
}
