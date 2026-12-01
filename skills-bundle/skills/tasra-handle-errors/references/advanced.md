# Advanced and compatibility reference

Read this only for a task explicitly routed here by the main skill. This preserves
existing lower-level capabilities; it is not the default new-application path.
Check the installed declarations and the deployment's operation support before
using an older route. Never fall back from refused request-bound authorization to
JWT/admin authorization. Retry advice here applies only when the operation is known
safe to repeat; it never authorizes blindly repeating transaction submissions,
native approval POSTs or signing requests with an uncertain outcome.

# Handling failures

The typed failures in the table below extend `TasraError` and carry a
`retryable` flag. Other SDK errors can extend plain `Error`; see
`node_modules/@t3foundry/tasra-sdk/docs/errors.md`, under Uncertain submissions, for relay and
agent-session reconciliation. Branch on exported types and fields, not `message`. Pure-crypto helpers (`decryptWithMasterKey`, `ibeDecryptWithKey`,
`combineDecryptShares`, …) throw a plain `Error` on a bad key or ciphertext;
`isRetryable` correctly reports `false` for those. All classes below are
importable from `@t3foundry/tasra-sdk`.

```ts
import {isAuthDenied, isRetryable, ThresholdNotMetError} from '@t3foundry/tasra-sdk'

// Application callbacks: a read with no write effects, and its recovery paths.
interface ReadRecovery<T> {
  readStatus(): Promise<T>
  reclaimCredential(): Promise<T>
  scheduleBoundedReadRetry(): Promise<T>
}

async function readStatusOrRecover<T>(app: ReadRecovery<T>): Promise<T> {
  try {
    return await app.readStatus()
  } catch (e) {
    if (isAuthDenied(e)) return app.reclaimCredential() // 401/403: retrying is futile
    if (e instanceof ThresholdNotMetError) {
      console.warn(`${e.got}/${e.need}`, e.reasons) // one reason per node
      if (!e.retryable) throw e // the thrower knows this cannot clear on its own
    }
    if (isRetryable(e)) return app.scheduleBoundedReadRetry()
    throw e // programming error or non-retryable
  }
}
```

For reads known to be safe to repeat, cap the attempts and the delay, jitter the backoff, count
re-claims separately, and rethrow the original error rather than a wrapper.

```ts
import {isAuthDenied, isRetryable, ThresholdNotMetError} from '@t3foundry/tasra-sdk'

async function withReadRetry<T>(op: () => Promise<T>, reclaim: () => Promise<boolean>): Promise<T> {
  let reclaims = 0
  for (let attempt = 1; ; attempt++) {
    try { return await op() } catch (e) {
      if (isAuthDenied(e) && reclaims++ < 1 && await reclaim()) continue // a re-claim is not an attempt
      if (!isRetryable(e) || attempt >= 4) throw e
      const delay = Math.min(200 * 2 ** (attempt - 1), 5_000) // double, then cap
      await new Promise(r => setTimeout(r, delay * (0.5 + Math.random() / 2))) // jitter
    }
  }
}
```

## The taxonomy

| Class | Carries | `retryable` |
|---|---|---|
| `TasraError` | base; `retryable`, optional `cause` | per subclass |
| `TasraHttpError` | `status`, `url`, `body` (≤ 200 chars) | 5xx and 429 |
| `AuthDeniedError` | extends `TasraHttpError`; HTTP 401/403 | never |
| `SlotBalanceError` | extends `TasraHttpError`; HTTP 402, `code: 'slot-balance'`: the slot's balance does not cover its unsettled metered work. Nothing ran; the slot's owner funds the slot (`fundSlot`) | never |
| `NodeUnreachableError` | `url`; no HTTP answer at all (DNS, refused, CORS, timeout) | yes |
| `ThresholdNotMetError` | `got`, `need`, `reasons[]` | defaults to yes; a thrower may pass `retryable: false` |
| `RouteRetiredError` | extends `TasraHttpError`; `code: 'route-retired'`, `route`, `replacement` — a keeper does not serve a legacy route (today `nodeApi.metering` without `metering_bearer_route`) | never |
| `CommitteeAuthorizeError` | extends `TasraHttpError` (positional constructor: `status, message, {url?, body?}`); a verifier refused to co-sign — notably 403 when that verifier was not drawn for this request | 5xx and 429 |
| `DcqlMalformedError` | the rule is not well-formed DCQL | never |
| `VerifierAgentSessionError` | `kind`, `correlation`, `httpStatus?` | only `timeout` and `unavailable` |

`isRetryable(e)` returns `false` for anything that is not a `TasraError`, so
a `TypeError` from your own code is never retried. It returns a plain boolean
and does not narrow the type; `isAuthDenied` narrows to `TasraHttpError`.
Under strict TypeScript, test `e instanceof TasraError` first when you need
the fields. `body` on `TasraHttpError` is truncated to 200 characters by the
network layer, not by you. `isAuthDenied(e)` keys on the
HTTP status, so it also catches a 403 wrapped in `CommitteeAuthorizeError`; it
is `false` for a `ThresholdNotMetError` even when every reason is a 401 — read
`e.retryable` for that case, never the `reasons` strings — and `false` for a
`VerifierAgentSessionError`, which is not an HTTP error at all: a 401 from the
verifier-agent arrives as `kind: 'protocol'` with `httpStatus: 401`.

A rotated slot is reported by the decrypt paths themselves: a `ciphertextEpoch` pinned to a
rotated slot answers HTTP 410, which arrives as a non-retryable `TasraHttpError`.

## Constructing errors (tests, simulations)

```ts
import {
  TasraHttpError, AuthDeniedError, NodeUnreachableError, ThresholdNotMetError,
  VerifierAgentSessionError, CommitteeAuthorizeError, DcqlMalformedError,
} from '@t3foundry/tasra-sdk'

const url = 'https://keeper.example/v1/decrypt', body = 'simulated reply'
const cause = new Error('connect ECONNREFUSED'), reasons = ['keeper 2: HTTP 401', 'keeper 3: HTTP 401']
const sessionId = 'session-123', httpStatus = 504

new TasraHttpError({status: 503, url, body}) // 5xx/429 → retryable
new AuthDeniedError({status: 403, url, body}) // never retryable
new NodeUnreachableError({url, cause})
new ThresholdNotMetError({got: 1, need: 3, reasons, retryable: false}) // retryable defaults to true
new VerifierAgentSessionError('timeout', sessionId, 'poll: gave up', httpStatus) // (kind, correlation, message, httpStatus?)
new CommitteeAuthorizeError(403, 'verifier refused to co-sign', {url, body}) // positional too: (status, message, opts?)
new DcqlMalformedError('rule is not an object')
```

## Reading `ThresholdNotMetError`

`reasons` has one string per node that failed, so a DNS failure on one node and
a cold DKG on another are distinguishable. Fewer than `k` answered; a restarting
node or a DKG that has not finished clears on its own, which is why it defaults
to retryable. The SDK does not inspect `reasons`; a thrower that knows the failure
cannot clear passes `retryable: false` explicitly. Log `reasons` rather than
matching on them.

## `VerifierAgentSessionError.kind`

`timeout` (poll gave up, session may still complete), `unavailable` (verifier-agent could
not answer), `refused` (a verifier or the wallet said no), `protocol`
(malformed reply, 401/404), `cancelled` (your `AbortSignal` fired).
`correlation` is the session id and is safe to log.

## Refusals that are not `TasraError`s

Two ordinary outcomes arrive as a **plain `Error`**, so `isRetryable` reports `false`
(correctly) but nothing in the taxonomy names them. Both are decisions, not faults —
handle them where they are thrown rather than in the generic catch:

| thrown by | message | what it means |
|---|---|---|
| `presentToRequestUri` | `no held credential answers: <query id>` | the wallet refused to present: nothing it holds satisfies the slot's rule. Nothing was sent. |
| `presentToRequestUri` | `presentation declined` | your `choose` callback returned `undefined` with candidates available. |

The pure-crypto helpers behave the same way (`decryptWithMasterKey`,
`ibeDecryptWithKey`, `combineDecryptShares` throw a plain `Error` on a bad key or
tampered ciphertext). A committee refusal, by contrast, *is* typed — it reaches you as
`VerifierAgentSessionError` with `kind: 'refused'` when the verifiers decline, so an
out-of-scope identity or an unsatisfied rule at the committee is distinguishable from a
wallet-side refusal by type alone.

## Common mistakes

- Regexing `err.message`. Wording changes; types and fields do not.
- Reading every refusal as "my credential is wrong". Some are about the *route*: a
  `RouteRetiredError` names a route the keeper does not serve and its `replacement`.
  No credential fixes it.
- Retrying `AuthDeniedError`. The same credential will be refused again;
  obtain fresh authorization instead. A 403 from one verifier on the
  committee path is not always about the credential — that verifier may not have
  been drawn, and the gather tolerates it as long as the quorum co-signs.
- Treating a non-empty `reasons` as fatal. Check whether any node succeeded
  and whether the failures are transient.
- Retrying writes because `isRetryable` returned true. Only safe reads belong in a generic retry loop; reconcile uncertain submissions first.
- Treating a wallet refusal as a failure of your code. `no held credential answers`
  is the wallet working correctly; surface it to the holder.

## Where to read more

- What a live run needs (endpoints, slot, credential): `tasra-getting-started`.
- `node_modules/@t3foundry/tasra-sdk/dist/errors.d.ts`; `CommitteeAuthorizeError` is declared in
  `dist/committee/client.d.ts` (re-exported from the main entry).
