import React from "react";
import { GlassCard } from "../kit/surfaces";
import { evolvePath } from "@remotion/paths";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowRight01Icon } from "@hugeicons/core-free-icons";

import { cueProgress, easeInOutCubic, hexToRgba } from "../engine/math";
import {
  activeFocusStyle,
  appear,
  Heading,
  itemTime,
  palette,
  Stage,
  typeSize,
  type Frame,
  type StudioStyle,
} from "./Stage";

interface Node {
  step_label?: string;
  title: string;
  detail?: string;
  badge?: string;
  reveal_at_s?: number;
}

interface FlowProps extends StudioStyle {
  eyebrow?: string;
  title?: string;
  nodes: Node[];
}

/**
 * FlowDiagramBlock upgraded onto L1 (@remotion/paths + Hugeicons + Tailwind v4)
 * and unified L2 Stage theme tokens.
 */
export function FlowDiagramBlock({ props, frame }: { props: FlowProps; frame: Frame }): React.JSX.Element {
  const c = palette(props, frame.compositionStyle);
  const { nodes } = props;
  const gap = 68;
  const width = (1660 - (nodes.length - 1) * gap) / Math.max(1, nodes.length);
  const cardTop = props.title || props.eyebrow ? 378 : 296;
  const height = 404;
  const times = nodes.map((item, i) => itemTime(item.reveal_at_s, i, nodes.length, frame.durSec));

  const connectorPath = `M 0 16 H ${gap - 14}`;

  return (
    <Stage style={props} frame={frame}>
      <Heading title={props.title} eyebrow={props.eyebrow} colors={c} />
      <div className="absolute left-[130px]" style={{ top: cardTop }}>
        {nodes.map((node, i) => {
          const start = times[i];
          const travel = easeInOutCubic(cueProgress(frame.tSec, start, 0.42));
          const left = i * (width + gap);
          const inner = width - 52;
          const evolved =
            travel > 0 ? evolvePath(Math.min(1, Math.max(0.001, travel)), connectorPath) : null;

          return (
            <React.Fragment key={i}>
              {i > 0 && (
                <div
                  className="pointer-events-none absolute flex items-center"
                  style={{
                    left: left - gap,
                    top: height / 2 - 16,
                    width: gap,
                    height: 32,
                  }}
                >
                  <svg width={gap} height="32" viewBox={`0 0 ${gap} 32`} className="overflow-visible">
                    <path
                      d={connectorPath}
                      fill="none"
                      stroke={hexToRgba(c.line, 0.55)}
                      strokeWidth="2"
                      strokeDasharray="4 4"
                    />
                    {evolved ? (
                      <path
                        d={connectorPath}
                        fill="none"
                        stroke={c.accent}
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        strokeDasharray={evolved.strokeDasharray}
                        strokeDashoffset={evolved.strokeDashoffset}
                      />
                    ) : null}
                    {travel > 0.04 ? (
                      <circle cx={(gap - 14) * travel} cy="16" r="5" fill={c.accent} />
                    ) : null}
                  </svg>
                  <span
                    className="absolute right-0 inline-flex items-center"
                    style={{ opacity: Math.min(1, travel * 1.4) }}
                  >
                    <HugeiconsIcon
                      icon={ArrowRight01Icon}
                      size={22}
                      strokeWidth={2.4}
                      color={c.accent}
                    />
                  </span>
                </div>
              )}

              <GlassCard
                className="absolute flex flex-col justify-center gap-4 px-6 py-7"
                style={{
                  ...appear(frame.tSec, start, activeFocusStyle(frame.tSec, times, i, frame.durSec)),
                  left,
                  width,
                  height,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="uppercase tracking-[0.08em]"
                    style={{
                      color: c.secondary,
                      fontWeight: 600,
                      fontSize: typeSize(node.step_label ?? "01", 22, inner, 2),
                    }}
                  >
                    {node.step_label ?? String(i + 1).padStart(2, "0")}
                  </span>
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{
                      background: c.accent,
                      opacity: 0.3 + 0.7 * travel,
                    }}
                  />
                </div>

                <div
                  className="h-[3px] rounded-full"
                  style={{ background: c.accent, width: Math.round(52 * travel) }}
                />

                <strong
                  className="leading-[1.14]"
                  style={{
                    fontWeight: c.headingWeight,
                    fontSize: typeSize(node.title, 42, inner, 3),
                  }}
                >
                  {node.title}
                </strong>

                {node.detail && (
                  <div
                    className="leading-[1.35]"
                    style={{
                      color: c.secondary,
                      fontSize: typeSize(node.detail, 25, inner, 4),
                    }}
                  >
                    {node.detail}
                  </div>
                )}

                {node.badge && (
                  <span
                    className="mt-1 self-start px-3 py-1 font-bold"
                    style={{
                      borderRadius: c.cardTreatment === "brutal_offset" ? 2 : 8,
                      background: c.tint,
                      color: c.cardTreatment === "editorial_rule" ? c.ink : c.accentText,
                      fontSize: typeSize(node.badge, 20, inner - 20, 2),
                    }}
                  >
                    {node.badge}
                  </span>
                )}
              </GlassCard>
            </React.Fragment>
          );
        })}
      </div>
    </Stage>
  );
}
