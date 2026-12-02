# How the application SDK connects to Tasra

New applications use `TasraClient` from `@t3foundry/tasra-sdk/app`. A public manifest describes
the deployment; a wallet authorizes chain writes; a durable store retains private
operation state. The SDK then exposes:

- `slots.create`: persist the commitment, create the slot, wait for its key,
  deliver the committed rule and confirm the verifier policy.
- `identities` and `credentials`: create development DIDs, issue holder-bound
  credentials, define policy and present credentials for an exact operation.
- `wallets`: create/connect a wallet or adapt an ECDSA slot for confirmed transfers.
- Typed BLS/FROST/ECDSA handles: use the slot while checking its mode, authorization
  and the returned cryptographic result.

The network remains authoritative for credential acceptance and keeper execution.
The app still owns its business rules, user consent and protected storage. See
[Application API](application-api.md) and [recovery boundaries](application-api.md#recovery-boundaries).

## Layering

```
the network ──────────────── keepers + verifiers + accountants + contracts, the source of truth
        ▲ HTTP / JSON-RPC
tasra-sdk (this repo) ───── manifest-based client + typed operations over protocol primitives
        ▲ composed by
your product ─────────────── a messaging app, a vault, a signer, an explorer — anything
```

License: Apache-2.0.

---

[Back to the README](../README.md) · [Documentation index](README.md)
