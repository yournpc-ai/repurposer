import type { VideoSpec } from "@repurposer/video-spec";
import { stageRemoteSource } from "../stage";

export type StageSourceFn = (
  url: string,
  cacheKey?: string,
  expectedSha256?: string,
) => Promise<string>;

/**
 * Stage all remote fonts, clip sources, and MotionBlock resources into the
 * shared local loopback cache so Chromium/Remotion never hits external URLs
 * directly inside delayRender.
 */
export async function stageVideoSpecSources(
  spec: VideoSpec,
  stageFn: StageSourceFn = stageRemoteSource,
): Promise<VideoSpec> {
  return {
    ...spec,
    fonts: await Promise.all(
      spec.fonts.map(async (font) => ({
        ...font,
        url: await stageFn(font.url, undefined, font.digest),
      })),
    ),
    tracks: await Promise.all(
      spec.tracks.map(async (track) => ({
        ...track,
        clips: await Promise.all(
          track.clips.map(async (clip) => {
            const stagedSource = clip.source
              ? {
                  ...clip.source,
                  url: await stageFn(clip.source.url, undefined, clip.source.digest),
                }
              : clip.source;
            if ((clip.object.kind === "motion_block" || clip.object.kind === "custom_component") && clip.object.resources.length > 0) {
              const stagedResources = await Promise.all(
                clip.object.resources.map(async (resource) => ({
                  ...resource,
                  url: await stageFn(resource.url, undefined, resource.digest),
                })),
              );
              return {
                ...clip,
                source: stagedSource,
                object: {
                  ...clip.object,
                  resources: stagedResources,
                },
              };
            }
            return stagedSource !== clip.source ? { ...clip, source: stagedSource } : clip;
          }),
        ),
      })),
    ),
  };
}
