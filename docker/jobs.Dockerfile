# No `# syntax=` line (#2146 review): the pinned builder's own Dockerfile frontend parses this file; a remote
# frontend would be one more image pulled by tag while the registry login is live.
# docker/jobs.Dockerfile, NEVER the repo root: Railway builds every service with a root Dockerfile (8 Nov P0, the fleet
# failed on this file). deploy-prod builds it with `-f docker/jobs.Dockerfile` and the repo root as the context.
# CVL-770: ONE image for every Railway job service (the crons and ask-worker), built once per deployed commit by
# deploy-prod's `image` job (self-hosted x64, label cvl-docker) and pushed to ghcr.io/Convertlyft/convertlyft-jobs:<sha>.
# It replaces Railway's own Railpack build of each service (about 40 builds per deploy, 3 Nov: the builder never
# drained). Each service keeps its own start command and variables (scripts/railway-fleet.mjs); the image is the same.
#
# Node 24.22.1, by digest: what Railpack ran in prod ("railpack default (lts)", build logs 3 Nov), not CI's 22.
FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c AS base

# Only the package manifests, so the dependency layer below is rebuilt (and re-pushed, and re-pulled by each service)
# only when a dependency changes, not on every commit. No workspace has an install script, so manifests are enough.
FROM base AS manifests
WORKDIR /src
COPY . .
RUN mkdir /out && find . -name node_modules -prune -o \( -name package.json -o -name package-lock.json \) -print0 \
  | tar --null -cf - -T - | tar -xf - -C /out

FROM base
WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright NPM_CONFIG_UPDATE_NOTIFIER=false

# python3: operator-worker (was RAILPACK_DEPLOY_APT_PACKAGES=python3).
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*

# heatmap-capture and site-reviews drive a headless Chromium (was RAILPACK_NODE_PLAYWRIGHT_INSTALL=1, which runs
# `playwright install --only-shell`). The lockfile's own Playwright version, so the browser matches the library.
COPY package-lock.json /tmp/lock.json
RUN npx -y "playwright@$(node -p "require('/tmp/lock.json').packages['node_modules/playwright'].version")" install --with-deps --only-shell chromium \
  && rm -rf /var/lib/apt/lists/* /root/.npm /tmp/lock.json

# Every dependency, dev included, exactly as locked: a superset of what Railpack's `npm install` gave each service.
COPY --from=manifests /out/ ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .

# The commit this image is, for every reader of the deployed sha (packages/db/src/job-runs.ts deployedSha; ask-worker's
# release gate). An image deploy has no RAILWAY_GIT_COMMIT_SHA (canary 3 Nov). scripts/railway-image.mjs also writes it
# as a literal service variable before each deploy, so a `${{RAILWAY_GIT_COMMIT_SHA}}` reference can never blank it.
ARG SHA
RUN test "$(printf '%s' "$SHA" | grep -cE '^[0-9a-f]{40}$')" = 1 || { echo "build-arg SHA must be the 40-hex commit"; exit 1; }
ENV CONVERTLYFT_DEPLOYED_SHA=$SHA
# The revision is checked by digest before anything deploys it (railway-image.mjs imageVerified, #2146 review); the
# source links the package to the repo on ghcr.io.
LABEL org.opencontainers.image.revision=$SHA org.opencontainers.image.source=https://github.com/Convertlyft/convertlyft
