# Advanced and compatibility reference

Read this only for a task explicitly routed here by the main skill. This preserves
existing lower-level capabilities; it is not the default new-application path.
Check the installed declarations and the deployment's operation support before
using an older route. Never fall back from refused request-bound authorization to
JWT/admin authorization. Retry advice here applies only when the operation is known
safe to repeat; it never authorizes blindly repeating transaction submissions,
native approval POSTs or signing requests with an uncertain outcome.

# The committee path


The committee path never reconstructs the master key in your process: per request, a verifier committee drawn by the
on-chain beacon co-signs one compound authorization token, and the keepers run
the sign or decrypt ceremony themselves, authorized, metered and audited at the
node. Endpoints come only from chain; there is no static fallback, and the flow
refuses to run without trustless `VerifierSetRegistry` inclusion proofs.

**First check that the deployment accepts this flow.** A keeper running the
production posture sets `api.require_request_binding`, which means a token is
only good for the one request whose hash it carries. The verifiers cannot bind
that hash — only the verifier agent sees the request — so a token gathered here
is refused by the keeper with HTTP 403 `request binding required
(api.require_request_binding) but token carries no request_hash — use a token
issued by the Verifier Agent`. There is no way around it from this side: on such
a deployment the authorization comes from the OID4VP flow in
`tasra-oid4vp-wallet-and-verifier-agent`, and everything below applies to
deployments that do not enforce binding. What is below still holds for reading
the slot, resolving keepers and verifiers, and encrypting, none of which needs a
token.

**Then check the slot.** The committee path reads the slot's per-request verifier
policy, and a slot created without one has none: every call fails with
`slot 0x… has no verifierPolicy (committee path not wired); use the JWT path`. It is
set once, by the slot creator, with `writer.setVerifierPolicy(slotId, committee, quorum)`
(the verifier-policy section of `tasra-create-slot/references/advanced.md`) — not something this side can work around.

```ts
import {createHolderProof, fromBytes, hexToBytes, createDecryptionRecipient, decryptionBinding, kemContentDigest, type HolderSigner} from '@t3foundry/tasra-sdk'
import {holderProofPerVerifier, discoverBlsSharing} from '@t3foundry/tasra-sdk/committee'
import {createTasraChainClient, createCommitteeSlotClient, addressBookFromManifest, VERIFIER_TAG} from '@t3foundry/tasra-sdk/chain'

// manifest is the checksum-verified download from tasra-releases.
const chainId = manifest.chainId
const chain = createTasraChainClient({rpcUrl, addresses: addressBookFromManifest(manifest), chainId})
// The committee path needs KEY_REGISTRY (slot record + verifier policy), NODE_REGISTRY (keeper and
// verifier URLs), THRESHOLD_BEACON (the per-request draw) and VERIFIER_SET_REGISTRY (the anchored
// snapshot) in the book; a missing one throws on the read that needs it, not at construction.
// verifierUrl below is one verifier from the on-chain directory — (await resolveVerifierDirectory(chain))[0].url
// (tasra-chain) — or the single verifier of a small deployment.

const holder = 'did:key:z6Mk…'                                     // the credentials' subject DID
const credentials: string[] = [/* … */]                            // compact-JWS verifiable credentials
const slotId: `0x${string}` = '0x…'                                 // bytes32 slot id, hex
const signer: HolderSigner = {alg: 'EdDSA', did: holder, secretKey}  // secretKey: Uint8Array, the DID's 32-byte Ed25519
                                                                    // authentication key; or {alg, did, sign(input)} for a callback/HSM
// ONE PROOF PER VERIFIER. A proof names its audience and burns a nonce that lives in that one
// verifier, so where the policy draws a committee the others answer 401 "aud does not include this
// verifier". Pass the function and each drawn verifier gets a fresh proof, on every request:
const audience = 'your-verifier-iss'                                // the verifier's JAR client_id
const holderProof = holderProofPerVerifier({signer, audience, credentials, slotId})
// A single string — await createHolderProof(verifierUrl, {signer, audience, credentials, slotId}) —
// is enough only where the deployment has one verifier.
const kk = createCommitteeSlotClient({
  chain, holder, credentials, holderProof,
  ttlSecs: 300,                                         // compound-token TTL (default 300)
})

// This is a BLS slot. Signing needs a separate FROST slot and authorization for that slot.
const messageBytes = new TextEncoder().encode('hello')
const env = await kk.encrypt(slotId, messageBytes, {identity: new TextEncoder().encode(slotId)})                   // Uint8Array envelope; local, group key read from KeyRegistry

// decrypt takes the envelope's parts, not the bytes: split them with fromBytes —
// ciphertext is an opaque Ciphertext structure, identity the label bytes (Uint8Array), epoch a bigint
const {ciphertext, identity, epoch} = fromBytes(env)
const slot = await chain.readers.keyRegistry.getKeySlot(slotId)
if (epoch === null || epoch !== BigInt(slot.epoch)) throw new Error('Envelope is not for the current slot key epoch')
const ciphertextEpoch = Number(slot.epoch)
const threshold = slot.threshold.k
// Verifying shares come from signed keeper reports checked against registered operator keys
// (discoverBlsSharing), never from the decryption response itself.
const keepers = await Promise.all((await chain.readers.keyRegistry.assignedNodes(slotId)).map(async operator => {
  const node = await chain.readers.nodeRegistry.nodeOf(operator)
  return {operator, nodeUrl: node.url, publicKey: hexToBytes(node.pubkey)}
}))
const {verifyingShares} = await discoverBlsSharing({
  chainId, slotId, epoch: ciphertextEpoch, committeeVersion: Number(slot.committeeVersion), threshold, keepers,
})
// Keepers seal their partials to a client-held recipient; only this client combines them.
// Create it BEFORE authorization and bind the token to this ciphertext, epoch and recipient.
const recipient = await createDecryptionRecipient() // fresh per operation; its private key stays here
const {payloadDigest} = decryptionBinding(kemContentDigest(ciphertext, identity), ciphertextEpoch, recipient)
const binding = {chainId, action: 'decrypt' as const, payloadDigest, random: crypto.getRandomValues(new Uint8Array(32)), clientId: audience}
const plaintext = await kk.decrypt(slotId, {ciphertext, identity, ciphertextEpoch, recipient, threshold, verifyingShares, binding}) // Uint8Array
```

`encrypt` needs no holder or credentials (it only reads the public group key), so
`createCommitteeSlotClient({chain})` alone is a valid encrypt-only client, built
without any network call; `sign` and `decrypt` need `holder`, `credentials` and
`holderProof`.
`decrypt` requires the client recipient, the authorization `binding`, the canonical
`ciphertextEpoch`, authenticated `verifyingShares` and `threshold` (the slot's `k`); it
refuses before any request when the binding does not match the ciphertext and recipient,
or when epoch, threshold or keeper quorum differ from the canonical slot. The historical
`decryptingSet` and `blsPeers` inputs are still accepted but ignored by sealed delivery.
`keepers` come from the slot's assigned operators and their `NodeRegistry` records. Those
on-chain URLs are often in-cluster names and must be reachable from where you run.
`examples/committee-slot.ts` in the installed SDK is a runnable version.
`VERIFIER_TAG` is `keccak256("verifier")`, the `NodeRegistry` role tag the
verifier set is discovered by.

Before the first request, the real slot must have a nonzero verifier committee
and quorum policy, a provisioned DCQL rule and funded usage. A BLS slot cannot
perform FROST signing. For a separate signing slot, obtain a fresh holder proof
bound to that slot; never reuse the encryption slot's proof. Advertised keeper
and verifier endpoints must be reachable from the application. This client
does not rewrite internal cluster hostnames into public URLs.

## Holder proofs and committees

A holder proof is bound to a nonce that lives in one verifier's store and is
consumed atomically: the verifier that validates it spends the nonce and refuses
that proof a second time, so one proof authorizes one request at one verifier.
A committee is several verifiers, so a single string cannot serve it — the ones
it does not name answer 401 `holder proof rejected: … aud does not include this
verifier`, and there is no quorum.

`holderProofPerVerifier({signer, audience, credentials, slotId})` is the answer
everywhere holder binding is enforced: it mints a fresh nonce-bound proof for
each drawn verifier, on every request. `createCommitteeSlotClient` takes it as
`holderProof`, and so do the lower-level flows (`requestCommitteeToken`,
`committeeSign`, `committeeDecrypt`) and the one-call `committeeSignRequest`,
`committeeDecryptRequest` and `ibeDecryptRequest` from `@t3foundry/tasra-sdk/committee`.
A plain string still works where the deployment has a single verifier, and a
client built around one serves exactly one request.

## `@t3foundry/tasra-sdk/committee`

The internals: `selectVerifierCommittee`, `compoundTokenHash`,
`assembleCompoundToken`, `verifyCompoundToken`, Merkle proof helpers, wire
codecs, and the orchestration (`committeeAuthorize`, `gatherCommitteeToken`,
`requestCommitteeToken`, `committeeSign`, `committeeDecrypt`,
`requestIbeExtractionPartials`). Most consumers never import it;
`createCommitteeSlotClient` drives all of it. Reach for it when auditing or
re-implementing the protocol, or to `verifyCompoundToken` offline.

## Common mistakes

- Passing `dcqlRule` in the config. It is unused: the verifier fetches the
  slot's rule from a keeper and hash-checks it. Remove it.
- Passing node or verifier URLs. There is no way to; they come from chain.
- Running against a deployment without an anchored `VerifierSetRegistry`
  snapshot. The client throws rather than degrade; ask the operator.
- One holder proof for several verifiers under `require_holder_binding`, or
  for a second request. Its nonce is single-use: mint a fresh proof, or use the
  lower-level flow with `holderProofPerVerifier`.
- Passing the envelope bytes to `decrypt`. Split them with `fromBytes` first.
- Passing a key string as `signer`. It is a `HolderSigner` object.
- Choosing this path for convenience. Choose it when the key must never be
  reconstructed; otherwise the JWT path is simpler.

## Where to read more

- `node_modules/@t3foundry/tasra-sdk/dist/chain/committeeClient.d.ts`,
  `node_modules/@t3foundry/tasra-sdk/dist/committee/index.d.ts`.
