import React from "react";
import { Terminal } from "../kit/surfaces";
import {
  Stage,
  type Frame,
  type StudioStyle,
  typeSize,
} from "./Stage";

interface Props extends StudioStyle {
  mode: "typing_cli" | "diff_highlight" | "command_palette";
  title?: string;
  lines: string[];
  prompt_prefix?: string;
  highlight_line?: number;
}

export function CodeTerminalBlock({
  props,
  frame,
}: {
  props: Props;
  frame: Frame;
}): React.JSX.Element {
  const typing = props.mode === "typing_cli";
  let remaining = Math.floor(props.lines.reduce((n,line) => n + Array.from(line).length, 0)
    * Math.max(0, Math.min(1, frame.tSec / (frame.durSec * .74))));
  const lines = props.lines.map((line, i) => {
    const chars = Array.from(line);
    const prefix = props.mode === "command_palette" ? "› " : i === 0 && !line.startsWith(props.prompt_prefix ?? "$") ? (props.prompt_prefix ?? "$") + " " : "";
    const visible = typing ? chars.slice(0, Math.max(0,remaining)).join("") : line;
    const cursor = typing && remaining >= 0 && remaining < chars.length;
    remaining -= chars.length;
    const selected = i+1 === (props.highlight_line ?? (props.mode === "command_palette" ? 1 : 0));
    return {text: (visible ? prefix + visible : "") + (cursor ? "▍" : ""),
      kind: selected || line.startsWith("+") ? "accent" as const : line.startsWith("-") ? "muted" as const : "output" as const};
  });
  return <Stage style={props} frame={frame}>
    <Terminal title={props.title ?? ""} lines={lines} lineStaggerFrames={0}
      className="absolute inset-x-[260px] top-[190px] min-h-[670px] [&>div:first-child]:px-10 [&>div:first-child_span:last-child]:text-[24px] [&>div:last-child]:p-10"
      style={{"--terminal-font-size": `${Math.min(...props.lines.map(line => typeSize(line, 37, 1260)))}px`} as React.CSSProperties} />
  </Stage>;
}
