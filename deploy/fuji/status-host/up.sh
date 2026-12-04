#!/usr/bin/env bash
# Run the hosted status-list service on web-server.
#
#   ./up.sh plan      (default) print what each verb would do; nothing runs
#   ./up.sh sync      create the workdir + data directory (uid 1000, 750) and copy compose.yaml
#   ./up.sh config    validate the compose file on the host, change nothing
#   ./up.sh start     up -d
#   ./up.sh restart   up -d --force-recreate   (the ONLY way a newly loaded image takes effect)
#   ./up.sh stop      stop the container (data stays)
#   ./up.sh status    container state + health + what the proxy and the public name answer
#   ./up.sh logs      tail
#   ./up.sh backup    stream a tar.gz of the data directory to ./status-host-backup-<UTC>.tgz
#
# ⚠⚠ THERE IS NO `down`. This stack holds the issuers' signed lists; removing the data loses them
#    and verifiers refuse every credential naming a lost list until its issuer re-publishes.
# ⚠⚠ `docker restart` loads no new image — use `restart` here (--force-recreate).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cfg="$here/deployment.json"
cmd="${1:-plan}"
command -v jq >/dev/null || { echo "up: jq required" >&2; exit 1; }

SSH_ALIAS="$(jq -r .host.ssh "$cfg")"
WORKDIR="$(jq -r .host.workdir "$cfg")"
DATA="$(jq -r .host.data "$cfg")"
PROJECT="$(jq -r .service.project "$cfg")"
CONTAINER="$(jq -r .service.container "$cfg")"
FQDN="$(jq -r .service.fqdn "$cfg")"
PORT="$(jq -r .service.port "$cfg")"

REMOTE_DOCKER='if docker ps >/dev/null 2>&1; then D=docker; DC="docker compose"; elif sudo -n docker ps >/dev/null 2>&1; then D="sudo -n docker"; DC="sudo -n docker compose"; else echo "no docker access" >&2; exit 1; fi'

remote() { ssh -o BatchMode=yes "$SSH_ALIAS" "$REMOTE_DOCKER; $*"; }
compose() { remote "cd '$WORKDIR' && \$DC -p '$PROJECT' $*"; }

case "$cmd" in
  plan)
    echo "  host     $SSH_ALIAS:$WORKDIR   (data: $DATA, uid/gid 1000, mode 750)"
    echo "  project  $PROJECT   container $CONTAINER:$PORT on the proxy network, nothing published"
    echo "  order    ./up.sh sync → ./up.sh config → ./up.sh start → ./up.sh status"
    echo "  public   https://$FQDN/healthz once ingress.sh dns/host/ssl are done"
    ;;
  sync)
    # /srv is root-owned: bootstrap the workdir once with sudo, then hand it to the ssh user.
    ssh -o BatchMode=yes "$SSH_ALIAS" "test -d '$WORKDIR' || sudo -n install -d -o \"\$(id -un)\" -g \"\$(id -gn)\" -m 755 '$WORKDIR'"
    # The container runs as `node` (uid 1000) on a read-only root; only /data is writable.
    ssh -o BatchMode=yes "$SSH_ALIAS" "test -d '$DATA' || sudo -n install -d -o 1000 -g 1000 -m 750 '$DATA'"
    scp -q -o BatchMode=yes "$here/compose.yaml" "$SSH_ALIAS:$WORKDIR/compose.yaml"
    echo "  sent  compose.yaml → $SSH_ALIAS:$WORKDIR/  (data dir $DATA present)"
    ;;
  config)  compose config >/dev/null && echo "  compose file is valid on $SSH_ALIAS" ;;
  start)   compose up -d ;;
  restart) compose up -d --force-recreate ;;
  stop)    compose stop ;;
  status)
    remote "\$D ps --filter name=$CONTAINER --format '  {{.Names}}  {{.Image}}  {{.Status}}'" || true
    # Probe the path NPM uses, from inside the proxy: separates a broken service from a proxy/DNS problem.
    printf '  upstream %s  (%s:%s/healthz, as NPM reaches it)\n' \
      "$(remote "\$D exec traefik-app-1 curl -sS -o /dev/null -w '%{http_code}' --max-time 8 http://$CONTAINER:$PORT/healthz" 2>/dev/null || echo unreachable)" "$CONTAINER" "$PORT"
    printf '  https    %s  (https://%s/healthz — needs the NPM host AND the DNS record)\n' \
      "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "https://$FQDN/healthz" 2>/dev/null || echo unreachable)" "$FQDN"
    printf '  lists    %s\n' "$(remote "find '$DATA/lists' -name '*.jwt' 2>/dev/null | wc -l" 2>/dev/null || echo unknown)"
    ;;
  logs)    remote "\$D logs --tail 80 -f $CONTAINER" ;;
  backup)
    out="status-host-backup-$(date -u +%Y%m%dT%H%M%SZ).tgz"
    ssh -o BatchMode=yes "$SSH_ALIAS" "sudo -n tar -C '$DATA' -czf - ." > "$out"
    echo "  wrote $out ($(wc -c < "$out" | tr -d ' ') bytes) — restore: tar -C $DATA -xzf $out, chown -R 1000:1000"
    ;;
  *) echo "usage: up.sh <plan|sync|config|start|restart|stop|status|logs|backup>" >&2; exit 1 ;;
esac
