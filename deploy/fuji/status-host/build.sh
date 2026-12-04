#!/usr/bin/env bash
# Build the status-host image on this machine and ship it to web-server.
#
#   ./build.sh plan      (default) print what would be built and shipped; nothing runs
#   ./build.sh image     build the image locally
#   ./build.sh ship      docker save | ssh web-server docker load
#   ./build.sh all       image, then ship
#
# ⚠⚠ --platform linux/amd64 IS NOT OPTIONAL ON AN APPLE-SILICON MAC: an arm64 image loads on
#    web-server without complaint and dies with "exec format error". Asserted below.
# ⚠ The build context is the REPOSITORY ROOT; Dockerfile.dockerignore withholds the rest.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
cfg="$here/deployment.json"
cmd="${1:-plan}"

command -v jq >/dev/null || { echo "build: jq required" >&2; exit 1; }

SSH_ALIAS="$(jq -r .host.ssh "$cfg")"
IMAGE="$(jq -r .service.image "$cfg")"
FQDN="$(jq -r .service.fqdn "$cfg")"

# Resolve docker access ON THE HOST (web-server's user is not in the docker group).
REMOTE_DOCKER='if docker ps >/dev/null 2>&1; then D=docker; elif sudo -n docker ps >/dev/null 2>&1; then D="sudo -n docker"; else echo "no docker access (neither docker-group membership nor passwordless sudo)" >&2; exit 1; fi'

arch_check() {
  local a; a="$(docker image inspect "$1" --format '{{.Architecture}}/{{.Os}}')"
  [ "$a" = "amd64/linux" ] || { echo "build: $1 is $a, not amd64/linux — web-server cannot run it" >&2; exit 1; }
  echo "  arch  $1 = $a"
}

# The public URL is configuration, not baked in, but three places must agree on it.
consistency() {
  local compose sdk
  compose="$(sed -n 's/^ *STATUS_HOST_PUBLIC_URL: *//p' "$here/compose.yaml")"
  sdk="$(jq -r .profiles.testnet.statusHostUrl "$repo/src/chain/network-profiles.json")"
  [ "$compose" = "https://$FQDN" ] && [ "$sdk" = "https://$FQDN" ] || {
    echo "build: public URL disagrees — deployment.json https://$FQDN, compose.yaml $compose, SDK testnet profile $sdk" >&2; exit 1; }
  echo "  url   https://$FQDN (deployment.json = compose.yaml = SDK testnet profile)"
}

build_image() {
  consistency
  echo "build: $IMAGE   (context: $repo)"
  docker buildx build --platform linux/amd64 -f "$here/Dockerfile" -t "$IMAGE" --load "$repo"
  arch_check "$IMAGE"
}

case "$cmd" in
  plan)
    consistency
    echo "  image $IMAGE from $repo (Dockerfile: deploy/fuji/status-host/Dockerfile, linux/amd64)"
    echo "  ship  docker save $IMAGE | ssh $SSH_ALIAS docker load"
    echo "  next  ./build.sh image && ./build.sh ship   (or ./build.sh all)"
    ;;
  image) build_image ;;
  all)   build_image; "$0" ship ;;
  ship)
    docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "build: $IMAGE not built yet" >&2; exit 1; }
    arch_check "$IMAGE"
    echo "ship: $IMAGE → $SSH_ALIAS"
    docker save "$IMAGE" | ssh -o BatchMode=yes "$SSH_ALIAS" "$REMOTE_DOCKER; \$D load"
    ssh -o BatchMode=yes "$SSH_ALIAS" "$REMOTE_DOCKER; \$D image inspect '$IMAGE' --format '  on host: {{.Architecture}}/{{.Os}} {{.Id}}'"
    ;;
  *) echo "usage: build.sh <plan|image|ship|all>" >&2; exit 1 ;;
esac
