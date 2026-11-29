import { tokenizeLine } from "@repurposer/video-spec";
import type { BackdropStyle } from "../engine/backdrop";
import { clamp01 } from "../engine/math";
import { Badge, Reveal } from "../kit";
import { Stage, type Frame, typeSize } from "./Stage";

interface Props {
  headline: string;
  eyebrow?: string | null;
  highlight_phrase?: string | null;
  highlight_at_s?: number | null;
  word_reveals_s?: number[];
  subheadline?: string | null;
  theme?: "light" | "dark" | null;
  layout_variant?: "centered" | "editorial_left";
  accent_color?: string | null;
  entrance_duration_s?: number;
  exit_duration_s?: number;
  backdrop_style?: BackdropStyle | null;
  show_backdrop?: boolean;
}

export function StatementHookBlock({
  props,
  frame,
}: {
  props: Props;
  frame: Frame;
}) {
  const centered = props.layout_variant !== "editorial_left";
  const entrance = props.entrance_duration_s ?? 0.9;
  const exit = Math.min(frame.durSec * 0.35, props.exit_duration_s ?? 0.35);
  const highlight = props.highlight_phrase?.toLowerCase();
  let index = 0;
  return (
    <Stage frame={frame} style={props}>
      <div
        className={`absolute inset-x-[140px] inset-y-20 flex flex-col justify-center gap-8 ${centered ? "items-center text-center" : "items-start"}`}
        style={{
          opacity: exit ? clamp01((frame.durSec - frame.tSec) / exit) : 1,
        }}
      >
        {props.eyebrow && (
          <Badge style={{ fontSize: 22 }}>{props.eyebrow}</Badge>
        )}
        <div
          className="leading-[1.06] font-bold tracking-[-.045em]"
          style={{ fontSize: typeSize(props.headline, 116, 1630, 4) }}
        >
          {props.headline.split("\n").map((line, n) => {
            const first = highlight
              ? line.toLowerCase().indexOf(highlight)
              : -1;
            let pos = 0;
            return (
              <div
                className={`flex flex-wrap ${centered ? "justify-center" : ""}`}
                style={{ columnGap: /\s/.test(line) ? ".22em" : 0 }}
                key={n}
              >
                {tokenizeLine(line).map((word, i) => {
                  const start = line.indexOf(word, pos);
                  pos = start + word.length;
                  const marked =
                    first >= 0 &&
                    pos > first &&
                    start < first + (highlight?.length ?? 0);
                  const at =
                    props.word_reveals_s?.[index] ??
                    Math.min(index * 0.035, entrance * 0.6);
                  index++;
                  return (
                    <Reveal
                      key={i}
                      delayFrames={
                        frame.cueOffsetFrames + Math.round(at * frame.fps)
                      }
                      durationFrames={Math.ceil(0.28 * frame.fps)}
                      style={{
                        color:
                          marked &&
                          frame.tSec >= (props.highlight_at_s ?? entrance / 2)
                            ? "var(--mk-accent-text)"
                            : undefined,
                      }}
                    >
                      {word}
                    </Reveal>
                  );
                })}
              </div>
            );
          })}
        </div>
        {props.subheadline && (
          <Reveal
            className="max-w-[1180px] text-[38px] leading-snug text-(--mk-ink-muted)"
            delayFrames={
              frame.cueOffsetFrames + Math.round(entrance * 0.5 * frame.fps)
            }
          >
            {props.subheadline}
          </Reveal>
        )}
      </div>
    </Stage>
  );
}
