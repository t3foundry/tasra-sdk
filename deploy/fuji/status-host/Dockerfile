# syntax=docker/dockerfile:1
# The hosted StatusList2021 service (services/status-host), from the REPOSITORY ROOT:
#
#   docker buildx build --platform linux/amd64 -f deploy/fuji/status-host/Dockerfile \
#     -t tasra-status-host:fuji --load .
#
# The service imports the SDK by its package name (`@t3foundry/tasra-sdk/oid4vp`), which Node
# resolves to this repository's own dist/ through the package's `exports` (self-reference), so the
# image builds the SDK first. Node 24 runs the service's TypeScript directly (type stripping).
# ⚠ --platform linux/amd64 is required on an Apple-silicon Mac; build.sh asserts it.

FROM node:24-alpine AS build
WORKDIR /build
COPY package.json package-lock.json ./
# --ignore-scripts: the root `prepare` builds and installs git hooks; there is no git here.
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY scripts/copy-rego-wasm.mjs scripts/check-rego-pins.mjs ./scripts/
COPY src ./src
RUN npm run build
RUN npm prune --omit=dev --ignore-scripts

FROM node:24-alpine AS run
WORKDIR /srv/status-host
COPY --from=build /build/package.json ./package.json
COPY --from=build /build/node_modules ./node_modules
COPY --from=build /build/dist ./dist
COPY services/status-host/src ./services/status-host/src
ENV NODE_ENV=production \
    STATUS_HOST_PORT=8080 \
    STATUS_HOST_DATA_DIR=/data
USER node
EXPOSE 8080
CMD ["node", "services/status-host/src/main.ts"]
