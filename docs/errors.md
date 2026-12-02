# Handling failures

> The error taxonomy, what is retryable, and how to tell a denial from an outage.

Use exported error classes and fields instead of matching `err.message`.
`TasraError` covers the typed failures in the table below, but some SDK errors
extend plain `Error`, including the reconciliation errors described later.

For a read that is safe to repeat, classify the failure before scheduling a
bounded retry. The recovery functions below are application callbacks:

```ts
import {
  isAuthDenied, isRetryable, ThresholdNotMetError,
} from '@t3foundry/tasra-sdk'

interface ReadRecovery {
  readStatus(): Promise<void> // An application read with no write effects.
  reclaimCredential(): Promise<void>
  scheduleBoundedReadRetry(): Promise<void>
}

async function readStatusOrRecover(app: ReadRecovery): Promise<void> {
  try {
    await app.readStatus()
  } catch (e) {
    if (isAuthDenied(e)) return app.reclaimCredential() // 401/403 — retrying is futile
    if (e instanceof ThresholdNotMetError) {
      // One reason per participant that failed.
      console.warn(`only ${e.got}/${e.need} answered:`, e.reasons)
    }
    if (isRetryable(e)) return app.scheduleBoundedReadRetry()
    throw e
  }
}
```

| Class | Carries | `retryable` |
|---|---|---|
| `TasraError` | base for all of the below | — |
| `TasraHttpError` | `status`, `url`, `body` (200 chars), `retryAfterMs?` | 5xx / 429 / 425; 409/410/422 with `Retry-After` |
| `AuthDeniedError` | as above; 401/403 | **never** |
| `SlotBalanceError` | as above; 402, `code: 'slot-balance'`: the slot's balance does not cover its unsettled metered work. Nothing ran; the slot's owner funds the slot (`fundSlot`) | **never** |
| `RouteRetiredError` | as `TasraHttpError`; `code: 'route-retired'`, `route`, `replacement`: a legacy route is not served on this network: today `nodeApi.metering` (`GET /v1/metering/:id`) answering an unrouted 404 because the keeper does not keep `metering_bearer_route`. Use `replacement` (`GET /v1/metering/:id/signed`); a new credential does not help. `isRouteRetired(e)` | **never** |
| `SlotCreationDepositError` (`/chain`) | `deposit`, `balance`, `creator`, `token`: the registry charges a slot creation deposit and the creator holds too little TSRA. Raised before anything is approved or committed; buy TSRA, then create again | **never** |
| `NodeUnreachableError` | `url` — no HTTP answer at all | yes |
| `ThresholdNotMetError` | `got`, `need`, `reasons[]` | yes, unless the thrower sets `retryable: false` |
| `CommitteeAuthorizeError` | as `TasraHttpError` — a verifier refused to co-sign | 5xx / 429 |
| `DcqlMalformedError` | the rule is not well-formed OID4VP-DCQL | **never** |
| `VerifierAgentSessionError` | `kind`, `correlation`, `httpStatus?` — a Verifier Agent session failed | `timeout` / `unavailable` only |
| `RuleAmendmentError` | `code`, `slotId`, and when known `pendingVersion`, `pendingCommitment`, `hasGuardian`, `notBefore`, `chainTime`, `have`, `need`, `results`, `phase` — a rule amendment refused before signing, or one that did not reach the asked state | `timelock` / `below-threshold` / `timeout` only |

`isRetryable(e)` returns `false` for errors outside the `TasraError` hierarchy.
A `true` result describes a possibly transient failure; it does not prove that
repeating the operation is safe. Restrict automatic retries to safe reads, with
an attempt limit, deadline and cancellation. Never automatically repeat a
transaction, signing request or approval submission after an uncertain outcome.
For a request that is safe to send again, `retryIdempotent(work, {policy, signal})`
waits at least the service's `Retry-After` (plus bounded jitter), backs off without
one, and rethrows the last failure once a wait would exceed `maxDelayMs` or
`maxTotalWaitMs`. It cannot tell whether a request is safe to repeat; never wrap a
transaction, signing request or approval with it.

`isAuthDenied(e)` is keyed on HTTP status rather than class, so it also catches a
403 from `CommitteeAuthorizeError`. It is false for `RevocationStatusError` and
`RouteRetiredError`, which a re-claimed credential cannot fix.

Argument validation (a malformed slot id, a client configured with no nodes) still
throws plain `Error` — those are programming mistakes, not runtime conditions to
branch on.

## Uncertain submissions

Retain the original operation details and reconcile before submitting again:

| Error | Import | Retained details and recovery |
|---|---|---|
| `CreationReconciliationRequiredError` | `@t3foundry/tasra-sdk/app` | `slotId`, `step`; preserve the creation journal and reconcile the wallet transaction before resuming. |
| `ApplicationSlotRecoveryError` | `@t3foundry/tasra-sdk/app` | `code`, `recoveryName`, optional `slotId` and `transactionHash`; inspect the saved named intent or original verifier-policy transaction before resuming. `VERIFIER_POLICY_OUTCOME_UNKNOWN` means a submission may have happened without a recorded hash; never submit another policy transaction until reconciled. `VERIFIER_POLICY_RECEIPT_PENDING` has a saved hash and can resume receipt observation. |
| `SessionRevokeIncompleteError` | `@t3foundry/tasra-sdk/app` | `code`; a session revoke did not reach a quorum of every draw inside its deadline. The session no longer serves locally; call `revoke()` again. |
| `OperationOutcomeUnknownError` | `@t3foundry/tasra-sdk/committee` | `operation`, optional `requestId`; inspect the original approval request. If its ID was lost, retain that uncertainty. |
| `RelayOutcomeUnknownError` | `@t3foundry/tasra-sdk/chain` | `attempt`; use `reconcileRelayAttempt` with that signed request and the trusted chain reader before considering a replacement. |
| `AgentSessionCreationUnknownError` | `@t3foundry/tasra-sdk/chain` | `profile`; session creation may have reached that provider. A replacement requires explicitly opening a fresh wallet session; do not transfer session secrets or presentations. |

The last two classes extend plain `Error`, so check them explicitly with
`instanceof`. Unknown errors and cancellation after submission also leave the
remote outcome uncertain. Stopping local work does not undo a submitted request.
Log only public diagnostic references, never entire errors, signed requests,
credentials or tokens.

---

[Back to the README](../README.md) · [Documentation index](README.md)
