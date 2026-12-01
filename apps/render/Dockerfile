# Remotion render service (video-spec -> MP4). Node + pnpm workspace.
#
# Build context is the REPO ROOT so the native video workspace packages resolve.
FROM node:22-bookworm-slim AS render-base

# @remotion/renderer ships its own Chromium binary but launches it through
# these system shared libs (headless Chrome runtime deps + base fonts).
# fontconfig registers the vendored CJK font copied in below.
RUN apt-get update && apt-get install -y --no-install-recommends \
        libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
        libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 \
        libxrandr2 libgbm1 libxshmfence1 libasound2 libpango-1.0-0 \
        libcairo2 libatspi2.0-0 fonts-liberation fonts-noto-color-emoji \
        ffmpeg fontconfig ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Pin pnpm to the repo's version (matches local; lockfile is v9.0). Without a
# packageManager field, bare `corepack enable` grabs the latest pnpm (11.x),
# whose minimumReleaseAge supply-chain policy rejects freshly-published deps
# (e.g. a day-old Remotion release) even against a committed --frozen-lockfile.
RUN corepack enable && corepack prepare pnpm@10.20.0 --activate

WORKDIR /repo

# Workspace descriptors first so dependency install is a cached layer.
# Every workspace member's manifest must be present for pnpm to resolve the
# graph, even though --filter only installs the render branch.
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY patches/ patches/
COPY packages/html-runtime-contract/package.json packages/html-runtime-contract/package.json
COPY packages/sound-engine/package.json packages/sound-engine/package.json
COPY packages/video-spec/package.json packages/video-spec/package.json
COPY packages/video-remotion/package.json packages/video-remotion/package.json
COPY apps/render/package.json apps/render/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --filter @repurposer/render... --frozen-lockfile

# Source for the render branch only.
COPY packages/html-runtime-contract packages/html-runtime-contract
COPY packages/sound-engine packages/sound-engine
COPY packages/video-spec packages/video-spec
COPY packages/video-remotion packages/video-remotion
COPY apps/render apps/render

# Vendored CJK font: registered with fontconfig so headless Chromium's
# per-character fallback has CJK glyphs. Without it the slim image's fonts are
# Latin-only (fonts-liberation) and Chinese titles/captions bake as tofu.
COPY apps/api/assets/fonts /usr/share/fonts/opentype/noto-sc
RUN fc-cache -f

# NOTE: Remotion's headless Chromium (~90MB) is fetched lazily on the first
# render, not baked at build time. Build-time downloads make the image build
# depend on outbound network (and hang on constrained/CI networks); the render
# service already has network at run time (it fetches source clips over HTTP).
# To avoid re-downloading on every container restart, mount a cache volume at
# the Remotion download dir in production.

WORKDIR /repo/apps/render
ENV RENDER_PORT=3001
EXPOSE 3001
CMD ["pnpm", "start"]

# Offline component runner. The distro Chromium is present before disconnecting the network.
FROM render-base AS component-runner
RUN apt-get update && apt-get install -y --no-install-recommends chromium procps \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0750 /run/component
USER node
CMD ["node", "node_modules/tsx/dist/cli.mjs", "src/server.ts"]

FROM render-base AS render
