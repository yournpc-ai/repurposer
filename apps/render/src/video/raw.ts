import { renderMedia, selectComposition } from "@remotion/renderer";
import type { VideoSpec } from "@repurposer/video-spec";

export async function renderRawVideo(spec: VideoSpec, serveUrl: string, outputLocation: string, browserExecutable = process.env.ROOKIE_CHROME, frameRange?: [number, number]) {
  const inputProps = { spec };
  const port = browserExecutable && process.env.COMPONENT_RENDER_PORT ? Number(process.env.COMPONENT_RENDER_PORT) : undefined;
  const composition = await selectComposition({ serveUrl, id: "Video", inputProps, browserExecutable, port });
  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    muted: true, frameRange,
    outputLocation,
    browserExecutable, port,
    inputProps,
    timeoutInMilliseconds: 180_000,
  });
}
