# HTML + CDP render service.
#
# Build context is the REPO ROOT so the native video workspace packages resolve.
FROM node:22-bookworm-slim AS render

# The HTML renderer uses system Chromium. FFmpeg and ffprobe handle media and the four audio buses.
# fontconfig registers the vendored CJK font copied in below.
RUN apt-get update && apt-get install -y --no-install-recommends \
        libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
        libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 \
        libxrandr2 libgbm1 libxshmfence1 libasound2 libpango-1.0-0 \
        libcairo2 libatspi2.0-0 fonts-liberation fonts-noto-color-emoji \
        chromium ffmpeg fontconfig ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Match the workspace package manager and lockfile.
RUN corepack enable && corepack prepare pnpm@10.20.0 --activate

WORKDIR /repo

# Workspace descriptors first so dependency install is a cached layer.
# Every workspace member's manifest must be present for pnpm to resolve the
# graph, even though --filter only installs the render branch.
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/html-runtime-contract/package.json packages/html-runtime-contract/package.json
COPY packages/motion-math/package.json packages/motion-math/package.json
COPY packages/sound-engine/package.json packages/sound-engine/package.json
COPY packages/video-spec/package.json packages/video-spec/package.json
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/render/package.json apps/render/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --filter @rookie/render... --frozen-lockfile

# Source for the render branch only.
COPY packages/html-runtime-contract packages/html-runtime-contract
COPY packages/motion-math packages/motion-math
COPY packages/sound-engine packages/sound-engine
COPY packages/video-spec packages/video-spec
COPY apps/api/app/editing/text_presets.json apps/api/app/editing/text_presets.json
COPY apps/render apps/render

# Vendored CJK font: registered with fontconfig so headless Chromium's
# per-character fallback has CJK glyphs. Without it the slim image's fonts are
# Latin-only (fonts-liberation) and Chinese titles/captions bake as tofu.
COPY apps/api/assets/fonts /usr/share/fonts/opentype/noto-sc
RUN fc-cache -f

WORKDIR /repo/apps/render
ENV RENDER_PORT=3001
ENV ROOKIE_CHROME=/usr/bin/chromium ROOKIE_ANGLE_BACKEND=swiftshader
EXPOSE 3001
CMD ["pnpm", "start"]
