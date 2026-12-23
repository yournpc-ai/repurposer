# Repurposer web (TanStack Start, SSR). Node + pnpm workspace.
#
# Build context is the REPO ROOT so the native video workspace packages resolve.
#
# NOTE: serves the built SSR app via `vite preview`. That's fine for MVP/staging;
# a high-traffic deploy would swap in a small node http adapter around the
# exported fetch handler (dist/server/server.js) — see docs/DECISIONS.md.
FROM node:22-bookworm-slim

# Pin pnpm to the repo's version (matches local; lockfile is v9.0) so corepack
# doesn't pull pnpm 11.x, whose minimumReleaseAge policy rejects day-old deps.
RUN corepack enable && corepack prepare pnpm@10.20.0 --activate

WORKDIR /repo

# Workspace descriptors first for a cached install layer.
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/html-runtime-contract/package.json packages/html-runtime-contract/package.json
COPY packages/motion-math/package.json packages/motion-math/package.json
COPY packages/sound-engine/package.json packages/sound-engine/package.json
COPY packages/video-spec/package.json packages/video-spec/package.json
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/render/package.json apps/render/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --filter web... --frozen-lockfile

# Source + build.
COPY packages/html-runtime-contract packages/html-runtime-contract
COPY packages/motion-math packages/motion-math
COPY packages/sound-engine packages/sound-engine
COPY packages/video-spec packages/video-spec
COPY apps/api/app/editing/text_presets.json apps/api/app/editing/text_presets.json
COPY apps/web apps/web
WORKDIR /repo/apps/web
ARG VITE_API_URL
ARG VITE_DISCORD_URL
ARG VITE_YOUTUBE_URL
ARG VITE_X_URL
ARG VITE_TIKTOK_URL
ARG VITE_THREADS_URL
ARG VITE_REDDIT_URL
ARG VITE_WECHAT_GROUP_QR_URL
ARG VITE_OPERATOR_NAME
ARG VITE_OPERATOR_NAME_ZH
ARG VITE_PUBLIC_DOMAIN
ARG VITE_SUPPORT_EMAIL
ARG VITE_LEGAL_JURISDICTION
ARG VITE_LEGAL_JURISDICTION_ZH
ARG VITE_TERMS_URL
ARG VITE_PRIVACY_URL
ARG VITE_REFUND_POLICY_URL
ENV VITE_API_URL=${VITE_API_URL}
ENV VITE_DISCORD_URL=${VITE_DISCORD_URL}
ENV VITE_YOUTUBE_URL=${VITE_YOUTUBE_URL}
ENV VITE_X_URL=${VITE_X_URL}
ENV VITE_TIKTOK_URL=${VITE_TIKTOK_URL}
ENV VITE_THREADS_URL=${VITE_THREADS_URL}
ENV VITE_REDDIT_URL=${VITE_REDDIT_URL}
ENV VITE_WECHAT_GROUP_QR_URL=${VITE_WECHAT_GROUP_QR_URL}
ENV VITE_OPERATOR_NAME=${VITE_OPERATOR_NAME}
ENV VITE_OPERATOR_NAME_ZH=${VITE_OPERATOR_NAME_ZH}
ENV VITE_PUBLIC_DOMAIN=${VITE_PUBLIC_DOMAIN}
ENV VITE_SUPPORT_EMAIL=${VITE_SUPPORT_EMAIL}
ENV VITE_LEGAL_JURISDICTION=${VITE_LEGAL_JURISDICTION}
ENV VITE_LEGAL_JURISDICTION_ZH=${VITE_LEGAL_JURISDICTION_ZH}
ENV VITE_TERMS_URL=${VITE_TERMS_URL}
ENV VITE_PRIVACY_URL=${VITE_PRIVACY_URL}
ENV VITE_REFUND_POLICY_URL=${VITE_REFUND_POLICY_URL}
RUN pnpm build

EXPOSE 3000
CMD ["pnpm", "preview", "--port", "3000", "--host"]
