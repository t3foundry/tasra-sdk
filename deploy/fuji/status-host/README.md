# Hosted status-list service — deployment

[`services/status-host`](../../../services/status-host) served from `web-server` behind Nginx Proxy
Manager at **<https://status.t3-foundry.fuji.tasra.network>**.

It exists because a production-posture network (Fuji) refuses every credential without a
revocation `credentialStatus`, and an outside developer has nowhere to publish the
StatusList2021 list that status names. The SDK (`tasra.statusLists.host()`) publishes here by
default on testnet. Nothing on the network side changes: verifiers fetch the list like any other
public HTTPS URL and verify its signature themselves.

## What it does

| Route | |
|---|---|
| `PUT /v1/lists/{issuerKey}/{name}` | Body: the list VC-JWT, `Content-Type: application/jwt`, ≤ 256 KiB. `201` new, `200` replaced or identical. |
| `GET /v1/lists/{issuerKey}/{name}` | The latest stored JWT, `application/jwt`, `Cache-Control: public, max-age=10`. `404` unknown. |
| `GET /healthz` | `{"ok":true,"lists":N}` |

`issuerKey` = first 32 hex characters of SHA-256(UTF-8 issuer DID); `name` =
`[a-z0-9][a-z0-9-]{0,63}`. Any other path is `404`, including queries and percent-encoding.

**The signature is the authentication; there are no accounts.** A PUT is stored only when the
JWT verifies under its `iss` (did:jwk or did:key, Ed25519 or P-256, resolved offline — no network
fetch), `issuerKey` is that DID's key, `vc.id` = `jti` = `sub` = exactly
`https://status.t3-foundry.fuji.tasra.network/v1/lists/{issuerKey}/{name}`, `credentialSubject.id`
names the same list, type/subject type/purpose are `StatusList2021Credential`/`StatusList2021`/
`revocation`, `encodedList` decodes (≤ 1 MiB), `exp` is in the future and at most 7 days away,
`iat` is present and not ahead of the clock by more than 60 s, any `nbf` has passed — and the
new `iat` is **strictly later** than the stored list's. That mirrors the verifiers' SP-05
rollback floor: the host can never serve a list the verifiers would refuse, and nobody (the
issuer included) can roll a revocation back through it.

Abuse bounds (all in `compose.yaml`): body cap, PUTs and GETs per client address per minute,
new issuers per client address per UTC day, lists per issuer, total lists. The address is
`X-Real-IP` from NPM (`STATUS_HOST_TRUST_PROXY=true`), which is safe only because nothing is
published to the host. Rate-limit counters are in memory and reset on restart.

## The data — back it up

Lists live in `/srv/tasra-status-host/fuji/data/lists/<issuerKey>/<name>.jwt` (plus an
informative `<name>.meta.json`), written atomically (temp file, fsync, rename). The `.jwt` file
is the source of truth. **Losing it fails closed:** verifiers refuse every credential naming a
lost list until its issuer re-publishes (the SDK re-signs and re-publishes on demand, and a
re-signed list always carries a later `iat`). Restoring an OLD backup is harmless for the same
reason: issuers' next upload is newer, and verifiers keep their own floor.

```sh
./up.sh backup     # → ./status-host-backup-<UTC>.tgz
```

## First deployment (operator; every script defaults to `plan`)

```sh
cd deploy/fuji/status-host
./ingress.sh plan          # no credentials used — read this first
./ingress.sh dns           # Cloudflare A record status.t3-foundry → 195.154.104.141, DNS only
dig +short status.t3-foundry.fuji.tasra.network    # must answer before the next step
./ingress.sh host          # NPM proxy host → tasra-status-host:8080, http only
./ingress.sh ssl           # Let's Encrypt, then force https

./build.sh plan            # checks deployment.json = compose.yaml = SDK testnet statusHostUrl
./build.sh all             # build linux/amd64 + ship (docker save | ssh docker load)
./up.sh sync               # workdir + data dir (uid 1000, 750) + compose.yaml
./up.sh config && ./up.sh start
./up.sh status             # upstream from inside NPM, public https, list count
```

⚠ **Order matters.** `ssl` before DNS resolves burns a Let's Encrypt attempt against the weekly
per-domain limit shared with the fleet names.

## Updating

```sh
./build.sh all && ./up.sh restart     # restart = up -d --force-recreate
```

## Things that bite

- ⚠⚠ **Three places name the public URL** — `deployment.json`, `STATUS_HOST_PUBLIC_URL` in
  `compose.yaml`, and `statusHostUrl` in the SDK's `src/chain/network-profiles.json`. A list is
  accepted only when its signed `vc.id` starts with that URL, so a mismatch refuses every upload.
  `build.sh` refuses to build when they disagree.
- ⚠⚠ **Forward to the CONTAINER port (8080), never a published host port** — a published port
  does not exist inside the container, so the proxy gets connection-refused and reports 502.
- ⚠⚠ **No NPM caching** on this host: a cached list hides a revocation from verifiers.
- ⚠ **The A record must stay DNS-only (grey cloud)**: HTTP-01 is answered by NPM, and the name is
  three labels below the apex, outside Cloudflare's Universal SSL.
- ⚠ **`docker restart` loads no new image** — `up.sh restart` is `--force-recreate`.
- ⚠ **There is no `down` verb.** The data directory is state; remove it only on purpose.
- ⚠ Every new issuer permanently consumes one row of every verifier's rollback-floor table
  (quota 100 000). The per-address new-issuer cap bounds how fast this host can be used to burn
  them; the SDK tutorials reuse one issuer per developer machine for the same reason.
- ⚠ `ingress.sh` never modifies a DNS record or proxy host it did not create. One nginx serves
  ~35 unrelated production sites.
