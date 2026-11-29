import React from "react";
import { scaleBand, scaleLinear } from "d3-scale";
import { area as d3Area, curveMonotoneX, line as d3Line } from "d3-shape";
import { evolvePath } from "@remotion/paths";

import { cueProgress, easeInOutCubic, hexToRgba, springOut } from "../engine/math";
import { appear, Heading, itemTime, palette, Stage, typeSize, type Frame, type StudioStyle } from "./Stage";

interface Point {
  label: string;
  value: number;
  display_value?: string;
  reveal_at_s?: number;
}

interface ChartProps extends StudioStyle {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  chart_type: "line" | "bar";
  unit?: string;
  points: Point[];
  highlight_index?: number;
}

/**
 * DataChartBlock upgraded onto L1 (d3-scale + d3-shape + @remotion/paths + Tailwind v4)
 * and unified L2 Stage theme tokens.
 */
export function DataChartBlock({ props, frame }: { props: ChartProps; frame: Frame }): React.JSX.Element {
  const c = palette(props, frame.compositionStyle);
  const { points } = props;
  const chartWidth = 1640;
  const plotTop = 92;
  const plotHeight = 356;
  const plotBottom = plotTop + plotHeight;

  // Normalize domain so extreme magnitudes never overflow SVG coordinates.
  const magnitude = Math.max(...points.map((p) => Math.abs(p.value)), 1);
  const normalized = points.map((p) => p.value / magnitude);
  const lo = Math.min(0, ...normalized);
  const hi = Math.max(0, ...normalized) || 1;

  const xBand = scaleBand<number>()
    .domain(points.map((_, i) => i))
    .range([0, chartWidth])
    .paddingInner(0.32)
    .paddingOuter(0.18);

  const yScale = scaleLinear()
    .domain([lo, hi])
    .range([plotBottom, plotTop]);

  const zeroY = yScale(0);
  const columnW = chartWidth / Math.max(1, points.length);
  const cx = (i: number) => (xBand(i) ?? i * columnW) + xBand.bandwidth() / 2;
  const times = points.map((p, i) => itemTime(p.reveal_at_s, i, points.length, frame.durSec));

  const isBar = props.chart_type === "bar";
  const barRadius =
    c.cardTreatment === "brutal_offset"
      ? 0
      : c.cardTreatment === "editorial_rule" || c.cardTreatment === "minimal_hairline"
        ? 3
        : 8;
  const barStroke =
    c.cardTreatment === "editorial_rule"
      ? c.line
      : c.cardTreatment === "brutal_offset"
        ? c.accentSecondary
        : undefined;

  const lineColor = c.cardTreatment === "editorial_rule" ? c.accentSecondary : c.accent;
  const gradId = `mk-chart-area-${props.title.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12) || "g"}`;

  // Build smooth D3 monotone line & area paths for line charts.
  let linePath = "";
  let areaPath = "";
  let lineRevealProgress = 0;
  if (!isBar && points.length > 0) {
    const coords = points.map((_, i) => ({ x: cx(i), y: yScale(normalized[i]) }));
    linePath =
      d3Line<{ x: number; y: number }>()
        .x((d) => d.x)
        .y((d) => d.y)
        .curve(curveMonotoneX)(coords) ?? "";
    areaPath =
      d3Area<{ x: number; y: number }>()
        .x((d) => d.x)
        .y0(zeroY)
        .y1((d) => d.y)
        .curve(curveMonotoneX)(coords) ?? "";
    const firstStart = times[0] ?? 0.2;
    const lastEnd = (times[times.length - 1] ?? 0.8) + 0.45;
    lineRevealProgress = easeInOutCubic(
      cueProgress(frame.tSec, firstStart, Math.max(0.45, lastEnd - firstStart)),
    );
  }

  const evolvedLine =
    linePath && lineRevealProgress > 0
      ? evolvePath(Math.min(1, Math.max(0.001, lineRevealProgress)), linePath)
      : null;

  return (
    <Stage style={props} frame={frame}>
      <Heading title={props.title} eyebrow={props.eyebrow} colors={c} />
      {props.subtitle && (
        <div
          className="absolute left-[138px] top-[306px]"
          style={{
            width: chartWidth,
            color: c.secondary,
            fontSize: typeSize(props.subtitle, 29, chartWidth, 1),
          }}
        >
          {props.subtitle}
        </div>
      )}

      <div className="absolute left-[140px] top-[358px]" style={{ width: chartWidth, height: 580 }}>
        <svg width={chartWidth} height="475" className="absolute overflow-visible">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={lineColor} stopOpacity={c.tokens.isDark ? 0.34 : 0.22} />
              <stop offset="100%" stopColor={lineColor} stopOpacity={0.01} />
            </linearGradient>
          </defs>

          {/* D3 linear grid ticks */}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const gy = plotTop + t * plotHeight;
            return (
              <path
                key={t}
                d={`M0 ${gy}H${chartWidth}`}
                fill="none"
                stroke={c.line}
                strokeWidth="1"
                strokeDasharray={t > 0 && t < 1 ? "4 6" : undefined}
                opacity={c.cardTreatment === "editorial_rule" ? 0.26 : 0.46}
              />
            );
          })}
          <path d={`M0 ${zeroY}H${chartWidth}`} stroke={c.line} strokeWidth="2" />

          {/* Smooth D3 area + @remotion/paths line draw */}
          {!isBar && areaPath ? (
            <path
              d={areaPath}
              fill={`url(#${gradId})`}
              opacity={lineRevealProgress}
            />
          ) : null}

          {!isBar && linePath && evolvedLine ? (
            <path
              d={linePath}
              fill="none"
              stroke={lineColor}
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={evolvedLine.strokeDasharray}
              strokeDashoffset={evolvedLine.strokeDashoffset}
            />
          ) : null}

          {/* Bars or line points */}
          {points.map((p, i) => {
            const start = times[i];
            const grow = springOut(frame.tSec - start);
            const valueY = yScale(normalized[i]);
            const selected = i === props.highlight_index;

            if (isBar) {
              const barX = xBand(i) ?? 0;
              const barW = xBand.bandwidth();
              const height = Math.abs(valueY - zeroY) * grow;
              const yPos = p.value >= 0 ? zeroY - height : zeroY;
              const fill = selected
                ? c.accent
                : props.highlight_index == null
                  ? c.accent
                  : c.cardTreatment === "editorial_rule"
                    ? "#D6CFC0"
                    : hexToRgba(c.line, c.tokens.isDark ? 0.75 : 0.9);
              return (
                <g key={i}>
                  {c.cardTreatment === "editorial_rule" && height > 2 && (
                    <rect
                      x={barX + 5}
                      width={barW}
                      rx={barRadius}
                      y={yPos + 5}
                      height={height}
                      fill={c.line}
                      opacity={selected ? 0.9 : 0.35}
                    />
                  )}
                  {c.cardTreatment === "brutal_offset" && selected && height > 2 && (
                    <rect
                      x={barX + 6}
                      width={barW}
                      y={yPos + 6}
                      height={height}
                      fill={c.accentSecondary}
                    />
                  )}
                  <rect
                    x={barX}
                    width={barW}
                    rx={barRadius}
                    y={yPos}
                    height={height}
                    fill={fill}
                    stroke={selected ? barStroke : c.cardTreatment === "editorial_rule" ? c.line : undefined}
                    strokeWidth={barStroke ? 2 : undefined}
                  />
                </g>
              );
            }

            const dotColor = selected || props.highlight_index == null ? lineColor : c.line;
            return (
              <g key={i}>
                {selected && grow > 0.05 ? (
                  <circle
                    cx={cx(i)}
                    cy={valueY}
                    r={22 * grow}
                    fill={hexToRgba(c.accent, 0.18)}
                  />
                ) : null}
                <circle
                  cx={cx(i)}
                  cy={valueY}
                  r={(selected ? 12 : 8) * grow}
                  fill={selected ? c.accent : c.surface}
                  stroke={selected && c.cardTreatment === "editorial_rule" ? c.line : dotColor}
                  strokeWidth={grow * 4}
                />
              </g>
            );
          })}
        </svg>

        {/* Value pills & X-axis labels */}
        {points.map((point, i) => {
          const value = point.display_value ?? `${point.value}${props.unit ?? ""}`;
          const selected = i === props.highlight_index;
          const centerX = cx(i);
          const labelW = Math.max(96, columnW - 12);
          return (
            <React.Fragment key={i}>
              <div
                className="absolute text-center leading-[1.1]"
                style={{
                  ...appear(frame.tSec, times[i] + 0.16),
                  left: centerX - labelW / 2,
                  width: labelW,
                  bottom: 580 - yScale(normalized[i]) + 22,
                  fontWeight: c.headingWeight,
                  fontSize: typeSize(value, 36, labelW - 10, 2),
                }}
              >
                <span
                  className="inline-block px-2.5 py-0.5"
                  style={{
                    background:
                      selected && c.cardTreatment === "editorial_rule" ? c.accent : c.surface,
                    color: selected
                      ? c.cardTreatment === "editorial_rule"
                        ? c.accentInk
                        : c.accentText
                      : c.ink,
                    border:
                      c.cardTreatment === "editorial_rule"
                        ? `1.5px solid ${c.line}`
                        : selected
                          ? `1.5px solid ${hexToRgba(c.accent, 0.65)}`
                          : `1px solid ${hexToRgba(c.line, 0.4)}`,
                    borderRadius: c.cardTreatment === "brutal_offset" ? 2 : 8,
                  }}
                >
                  {value}
                </span>
              </div>
              <div
                className="absolute top-[466px] text-center leading-[1.18]"
                style={{
                  ...appear(frame.tSec, times[i]),
                  left: centerX - labelW / 2,
                  width: labelW,
                  fontWeight: selected ? 700 : 500,
                  color: selected ? c.ink : c.secondary,
                  fontSize: typeSize(point.label, 28, labelW, 3),
                }}
              >
                {point.label}
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </Stage>
  );
}
