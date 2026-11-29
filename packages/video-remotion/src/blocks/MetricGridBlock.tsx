import type { BackdropStyle } from "../engine/backdrop";
import { GlassCard, Badge, NumberRoll, Reveal } from "../kit";
import {
  Heading,
  Stage,
  activeFocusStyle,
  palette,
  type Frame,
  typeSize,
} from "./Stage";

interface MetricGridItem {
  reveal_at_s?: number | null;
  value: string;
  label: string;
  detail?: string | null;
  badge?: string | null;
}

interface Props {
  eyebrow?: string | null;
  title?: string | null;
  items: MetricGridItem[];
  columns?: 2 | 3;
  theme?: "light" | "dark" | null;
  accent_color?: string | null;
  stagger_s?: number;
  count_up?: boolean;
  backdrop_style?: BackdropStyle | null;
  show_backdrop?: boolean;
}
export function MetricGridBlock({
  props,
  frame,
}: {
  props: Props;
  frame: Frame;
}) {
  const times = props.items.map(
    (item, i) => item.reveal_at_s ?? 0.22 + i * (props.stagger_s ?? 0.14),
  );
  const columns = props.items.length === 3 ? (props.columns ?? 3) : 2;
  const c = palette(props, frame.compositionStyle);
  return (
    <Stage style={props} frame={frame}>
      {(props.eyebrow || props.title) && (
        <Heading eyebrow={props.eyebrow} title={props.title} colors={c} />
      )}
      <div
        className="absolute inset-x-[132px] bottom-[136px] grid content-center gap-7"
        style={{
          top: props.title || props.eyebrow ? 295 : 120,
          gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
        }}
      >
        {props.items.map((item, i) => {
          const start =
            frame.cueOffsetFrames + Math.round(times[i] * frame.fps);
          const num =
            props.count_up !== false &&
            item.value.match(/^(.*?)([+-]?\d[\d,]*(?:\.\d+)?)(.*)$/);
          return (
            <Reveal key={i} delayFrames={start} className="h-full">
              <GlassCard
                className="flex h-full min-h-[208px] flex-col justify-center gap-3 p-9"
                style={activeFocusStyle(frame.tSec, times, i, frame.durSec)}
              >
                <div className="flex items-center justify-between gap-4 text-[24px] text-(--mk-ink-muted)">
                  {item.label}
                  {item.badge && <Badge>{item.badge}</Badge>}
                </div>
                <strong
                  className="leading-none tracking-[-.04em]"
                  style={{ fontSize: typeSize(item.value, 80, 1400 / columns) }}
                >
                  {num ? (
                    <NumberRoll
                      prefix={num[1]}
                      to={Number(num[2].replaceAll(",", ""))}
                      decimals={num[2].split(".")[1]?.length ?? 0}
                      separator={num[2].includes(",") ? "," : ""}
                      suffix={num[3]}
                      startFrame={start}
                      durationFrames={frame.fps}
                    />
                  ) : (
                    item.value
                  )}
                </strong>
                {item.detail && (
                  <div className="text-[25px] leading-tight text-(--mk-ink-muted)">
                    {item.detail}
                  </div>
                )}
              </GlassCard>
            </Reveal>
          );
        })}
      </div>
    </Stage>
  );
}
