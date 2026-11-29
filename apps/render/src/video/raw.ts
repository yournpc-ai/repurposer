import { renderMedia, selectComposition } from "@remotion/renderer";
import type { VideoSpec } from "@repurposer/video-spec";

export const hasAudio = (spec: VideoSpec) => spec.tracks.some(track =>
  track.clips.some(({ object }) => object.kind === "audio" || (object.kind === "video" && !object.muted)));

export async function renderRawVideo(spec: VideoSpec, serveUrl: string, outputLocation: string, browserExecutable?: string) {
  const inputProps = { spec };
  const port = browserExecutable && process.env.COMPONENT_RENDER_PORT ? Number(process.env.COMPONENT_RENDER_PORT) : undefined;
  const composition = await selectComposition({ serveUrl, id: "Video", inputProps, browserExecutable, port });
  const hasSoundSource = hasAudio(spec);
  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    ...(hasSoundSource ? { audioCodec: "pcm-16" as const } : { muted: true }),
    // The parallel pre-stitcher writes video only. Preserve its frame clock until MOV stitching.
    ffmpegOverride: ({ type, args }) => type === "pre-stitcher" && hasSoundSource
      ? [...args.slice(0, -1), "-f", "mp4", args[args.length - 1]]
      : args,
    outputLocation,
    browserExecutable, port,
    inputProps,
    timeoutInMilliseconds: 180_000,
  });
}
