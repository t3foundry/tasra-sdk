# Advanced and compatibility reference

Read this only for a task explicitly routed here by the main skill. This preserves
existing lower-level capabilities; it is not the default new-application path.
Check the installed declarations and the deployment's operation support before
using an older route. Never fall back from refused request-bound authorization to
JWT/admin authorization. Retry advice here applies only when the operation is known
safe to repeat; it never authorizes blindly repeating transaction submissions,
native approval POSTs or signing requests with an uncertain outcome.

# Admin credentials, JWT inspection and holder proofs

The SDK no longer obtains bearer JWTs for slot operations: current networks do not
serve the JWT shard, sign, mint and renewal routes, and the SDK's managed JWT session
client and JWT mint/renewal helpers were removed (the CHANGELOG lists them). Authorize
each operation through the
verifier agent instead (`tasra.credentials.authorize`, `registeredWalletAuthorization`,
`registeredOauthAuthorization` or `openDecryptSession` from `/app`), which yields a
holder-bound committee grant, not a bearer JWT.

**Which route a slot accepts is decided by its rule:** a rule naming the
`oauth+access-token+dpop` format takes the OAuth session kind
(`registeredOauthAuthorization` / `openOauthDecryptSession`; see
`tasra-oid4vp-wallet-and-verifier-agent` and `tasra-dcql-rules`); a credential rule takes
the wallet presentation.

## Admin credentials and JWT inspection

```ts
import {
  redeemCredential, issueAdminCredential, revokeSlotUser,
  decodeJwtClaims, jwtExpMs, isJwtExpiringSoon,
  type RedemptionGrant, type IssuedToken, type JwtClaims,
} from '@t3foundry/tasra-sdk'

// `verifierUrl` is the verifier's base URL (a string) in every call below.

// operator-side: mint a redemption grant for a holder (needs the verifier's admin secret — a
// deployment that publishes none has no admin path at all; see the common mistakes below).
// `scopes` (non-empty) are rule strings the grant may satisfy. ttlSecs is optional (default 600).
const grant: RedemptionGrant =                             // {redemptionToken, expiresAt: Unix SECONDS}
  await issueAdminCredential(verifierUrl, adminSecret, {scopes: [dcqlRule], slotIds: [slotId], ttlSecs: 3600})

// exchange it for a JWT; the third argument is the recipient DID.
const issued: IssuedToken = await redeemCredential(verifierUrl, grant.redemptionToken, 'did:example:alice')
// issued.token, issued.holder, issued.exp (Unix SECONDS — jwtExpMs(issued.token) gives milliseconds)

// revoke a holder's access to a slot; rotate: true re-keys so old keys stop working
await revokeSlotUser(verifierUrl, adminSecret, {slotId, did: 'did:example:alice', rotate: true})
```

`JwtClaims` carries optional `iss`, `sub`, `aud` (strings), `exp` and `iat`
(Unix seconds) and `scope` (`string | string[]`), plus an index signature for
whatever else the verifier put in the token.
`decodeJwtClaims(jwt): JwtClaims | null`, `jwtExpMs(jwt): number | null` and
`isJwtExpiringSoon(jwt, skewMs = 30_000): boolean` are client-side inspection for
UX only; the first two return `null` for a malformed token or a missing `exp`,
and `isJwtExpiringSoon` returns `false` in that case (it is not fail-safe).
They never verify a signature.

## Holder proofs

Verifiers that require holder binding demand a proof-of-possession signed by
the holder DID's authentication key, bound to a fresh nonce from that verifier:

```ts
import {createHolderProof, ed25519DidKey} from '@t3foundry/tasra-sdk'
import {ed25519} from '@noble/curves/ed25519'

// The holder DID is NOT a free choice — see "Which holder DID" below.
const did = ed25519DidKey(ed25519.getPublicKey(holderSeed))   // did:key for an Ed25519 key
const signer = {alg: 'EdDSA', did, secretKey: holderSeed} as const   // a HolderSigner, in full
const holderProof = await createHolderProof(verifierUrl, {signer, audience: 'your-verifier-iss', credentials, slotId})
```

`signer` is a `HolderSigner`, which is either of two plain objects — no factory
involved:

```ts
import type {HolderSigner} from '@t3foundry/tasra-sdk'

// the SDK signs (kid is optional)
const local: HolderSigner = {alg: 'EdDSA', did, secretKey}             // secretKey: Uint8Array
// an HSM, wallet or agent signs (kid is optional)
const remote: HolderSigner = {alg: 'ES256', did, sign: async (input: Uint8Array) => hsm.sign(input)}
```

`createHolderProof(verifierUrl, {signer, audience, credentials, slotId})` builds the
proof string for one verifier. On the wallet
side the equivalent object is a `HolderKey` from `ed25519HolderKey(seed)` /
`randomHolderKey()` / `p256HolderKey(seed)` in `@t3foundry/tasra-sdk/oid4vp` — a different type
for a different job (KB-JWTs), so do not mix them up.

### Which holder DID

A verifier enforces a configured **DID-method accept-list**, and the holder DID has to
agree with the key that signs the proof. Two refusals, in order:

- `HTTP 401 holder proof rejected: holder DID method not accepted: <did>` — the method
  is not on the list. `did:example:` and `did:demo:` never are. Deployments typically
  accept `did:key`, and may accept `did:jwk`, `did:web` or `did:pkh`.
- `HTTP 403 credentials[0]: holder binding violated` — the method passed, but the
  credential's `sub` is a different DID than the proof's holder.

So the holder DID, the holder key and the credential's `sub` are one decision, not
three. For `did:key` the DID is self-certifying: derive it from the key first with
`ed25519DidKey`, then have the credential issued **to** that DID. With the platform CLI
that is `tasra-cli vc issue-sd-jwt --holder <did:key…> --holder-key <same seed>`;
`--holder-key` is what makes the two agree, since without it the issuer mints a fresh
holder key and the binding check fails. The `did:example:alice` used as a readable
placeholder elsewhere in these skills is exactly what a real verifier turns away.

A proof is bound to one verifier's nonce and consumed atomically. One proof
cannot be fanned out to several verifiers; for the committee path use
`holderProofPerVerifier` from `@t3foundry/tasra-sdk/committee`.

## Common mistakes

- Reusing a redemption token. It is single-use.
- Treating `decodeJwtClaims` as verification. Signatures are checked by the
  nodes and the verifier, never client-side.
- Expecting first-credential issuance to be self-serve. `issueAdminCredential`
  and `revokeSlotUser` are the only two calls here that take an admin secret, and
  both send it as `X-Admin-Secret`. A production deployment often publishes no
  admin secret at all, and then neither call is open to you: the holder gets
  signed VCs from a credential issuer
  (`tasra-oid4vp-wallet-and-verifier-agent`) and presents them per operation.
- Sending one holder proof to several verifiers. Each verifier needs its own.
- Inventing a holder DID (`did:example:…`, `did:demo:…`) or choosing one independently
  of the holder key. See "Which holder DID".
- Ignoring `AuthDeniedError` and retrying. A 401/403 will repeat; re-claim
  a credential instead (see `tasra-handle-errors`).

## Where to read more

- `node_modules/@t3foundry/tasra-sdk/docs/api.md` and `docs/application-api.md`.
- `node_modules/@t3foundry/tasra-sdk/dist/auth/*.d.ts` (grants, tokens, holder proofs).
