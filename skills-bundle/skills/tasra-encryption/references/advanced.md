# Advanced and compatibility reference

Read this only for a task explicitly routed here by the main skill. This preserves
existing lower-level capabilities; it is not the default new-application path.
Check the installed declarations and the deployment's operation support before
using an older route. Never fall back from refused request-bound authorization to
JWT/admin authorization. Retry advice here applies only when the operation is known
safe to repeat; it never authorizes blindly repeating transaction submissions,
native approval POSTs or signing requests with an uncertain outcome.

# Group encryption (BLS KEM)

With BLS KEM encryption a producer needs only the slot's public group
key and AAD (additional authenticated data) to encrypt. Decryption requires
`k` keepers to each contribute a partial decryption, authorized by a verifier
committee against the slot's DCQL rule or Rego policy. The producer is offline and
permissionless; the consumer is authorized per slot.

## Encrypt (producer, offline)

```ts
import {encryptEnvelope, hexToBytes} from '@t3foundry/tasra-sdk'
const env = encryptEnvelope(hexToBytes(slotId), mpkBytes, aadBytes, plaintext, BigInt(epoch))
const ct = env.ciphertext
// ct: {u: 96 B, nonce: 12 B, aeadCt}. AAD binds the ciphertext to an application scope.
```

The raw KEM `encrypt` is internal; `encryptEnvelope` is the public low-level entry point
(it returns the KEM ciphertext inside a slot/epoch-bound envelope). A typed application
slot does the same with `(await tasra.slots.bls(slotId)).encrypt(aad, plaintext)`.

The producer needs only the slot's public group key — `fetchMpk(nodeUrl, slotId)`
from `@t3foundry/tasra-sdk` returns `{mpkBytes, epoch}`, the key as bytes (96-byte
compressed G2), for a `0x`-hex bytes32 `slotId`; `resolveSlotGroupKey` in
`@t3foundry/tasra-sdk/chain` returns `{publicKey, epoch, mode}` with the key as a `0x`
hex string, so `hexToBytes` it first — and no credentials. KEM runs on a
BLS12-381 slot only: check `(await resolveSlotGroupKey(chain, slotId)).mode === 1`
(`0` is frost — an Ed25519 signing key, not a BLS group key). Use `node:crypto`
`randomBytes` for a multi-megabyte test payload; WebCrypto's `getRandomValues`
refuses buffers over 64 KiB.

AAD is additional authenticated data bound into the AEAD — conventionally the
slot ID itself, or a stable application scope like a record identifier.
Unlike IBE, AAD does not derive a key; it authenticates the ciphertext to the
intended context. The same AAD must be supplied at decryption.

**One slot, many users.** The rule pins a credential type and issuer. Every
authorized holder can decrypt any ciphertext on the slot — the KEM does not
partition ciphertexts by identity. Use separate slots for separate access
domains, or layer application-level access control on top.

Anyone can encrypt to a slot — encryption needs only the group key — so a
producer needs no credential at all. Authorization is entirely on the read side.

When a holder presents credentials that do not satisfy the slot's rule, every
verifier refuses the authorization independently, before any keeper is contacted:

```
HTTP 403 no verified credential satisfies the slot's rule
```

It surfaces as `VerifierAgentSessionError` with `kind: 'refused'`.

## Decrypt (consumer, authorized)

**Two things about the slot, and one about the deployment, decide whether any of this
runs.** All three fail only here, at the first decryption, with a clear 403 each:

1. **The slot must have a verifier policy** — `writer.setVerifierPolicy(slotId,
   committee, quorum)`. Otherwise: `slot 0x… has no verifierPolicy (committee path not
   wired); use the JWT path`.
2. **The slot's rule must be satisfied** by the holder's credential. Otherwise:
   `no verified credential satisfies the slot's rule`. The rule is committed at
   creation and cannot be swapped, so this is a `tasra-create-slot` decision.
   Shape and grant grammar: `tasra-dcql-rules`.
3. **The deployment must not enforce request binding** for the block below to work at
   all. A keeper in the production posture sets `api.require_request_binding` and
   refuses any token that does not carry the hash of this exact request:
   `request binding required (api.require_request_binding) but token carries no
   request_hash — use a token issued by the Verifier Agent`. The verifiers cannot bind
   that hash — only the verifier agent sees the request — so **the manual decryption
   path cannot succeed there at all**. Use the Verifier Agent path instead. Everything
   above this section (encrypting, reading the group key) needs no token and is unaffected.

### Recipient-bound committee partials (fetch sealed partials, combine locally)

Server-side and shard-delivery decryption are retired on the network and removed from the
SDK. Use `decryptWithCommitteePartials`:
keepers seal their partials to a client-held recipient, and only the client opens, verifies
and combines them. Create the recipient *before* requesting authorization, and bind the
token to this exact ciphertext, epoch and recipient (`kemContentDigest`, `decryptionBinding`).

```ts
import {createDecryptionRecipient, decryptionBinding, decryptWithCommitteePartials, kemContentDigest, hexToBytes} from '@t3foundry/tasra-sdk'
import {discoverBlsSharing} from '@t3foundry/tasra-sdk/committee'
import {createTasraChainClient, addressBookFromManifest, resolveSlotKeeperUrls} from '@t3foundry/tasra-sdk/chain'

const chain = createTasraChainClient({rpcUrl, addresses: addressBookFromManifest(manifest), chainId: manifest.chainId})
const [canonical, operators] = await Promise.all([chain.readers.keyRegistry.getKeySlot(slotId), chain.readers.keyRegistry.assignedNodes(slotId)])
const epoch = Number(canonical.epoch), threshold = canonical.threshold.k
const keepers = await Promise.all(operators.map(async operator => {
  const node = await chain.readers.nodeRegistry.nodeOf(operator)
  return {operator, nodeUrl: node.url, publicKey: hexToBytes(node.pubkey)}
}))
const {verifyingShares} = await discoverBlsSharing({chainId: manifest.chainId, slotId, epoch,
  committeeVersion: Number(canonical.committeeVersion), threshold, keepers})

const recipient = await createDecryptionRecipient()
const binding = decryptionBinding(kemContentDigest(ct, aadBytes), epoch, recipient)
// Obtain `committeeToken` for binding.payloadDigest / binding.decryption through the
// verifier-agent flow (tasra-committee-path); this module does not mint tokens.
const plain = await decryptWithCommitteePartials({
  nodeUrls: await resolveSlotKeeperUrls(chain, slotId), // assigned keepers, at least k
  chainId: manifest.chainId, committeeToken, recipient,
  ciphertextEpoch: epoch, verifyingShares, threshold,
  ciphertext: ct, identity: aadBytes,                   // AAD used during encryption
})
```

`(await tasra.slots.bls(slotId)).decrypt(aad, ct, {recipient, verifyingShares, authorize})`
performs the same steps, including authorization, for application code.

### Envelope path (slot-aware, offline-friendly)

For applications that want slot/epoch binding and a self-describing wire format,
use the envelope layer. It wraps the KEM ciphertext with slot metadata and
produces the opaque `[KK]<base64>` wire form.

```ts
import {encryptEnvelope, decryptWithMasterKey, toBytes, buildTasraText, parseTasraPost, hexToBytes} from '@t3foundry/tasra-sdk'

// Encrypt
const env = encryptEnvelope(hexToBytes(slotId), mpkBytes, aadBytes, plaintext, BigInt(epoch))
const wire = buildTasraText(toBytes(env)) // "[KK]<base64>" — hand to ANY transport

// Decode: parseTasraPost returns the decoded GroupEnvelope (or null for other text)
const parsed = parseTasraPost(wire)
if (!parsed) throw new Error('not a Tasra envelope')
// Decrypt offline with an assembled master key; otherwise pass parsed.ciphertext and
// parsed.identity to decryptWithCommitteePartials (above).
const plain = decryptWithMasterKey(mskBytes, parsed.ciphertext, parsed.identity)
```

`fromBytes` decodes raw envelope bytes (`toBytes` output) when you transport bytes rather
than `[KK]` text.

For envelope decryption without assembling the master key, combine partial
decryptions through `combineDecryptShares`:

```ts
import {combineDecryptShares, verifyDecryptShare} from '@t3foundry/tasra-sdk'
// Fetch DecryptShare[] from keepers (one per partial), then:
const plain = combineDecryptShares(shares, ct, aadBytes, {verify: true})
```

### Decrypt with an assembled master key (offline only)

```ts
import {decryptWithMasterKey} from '@t3foundry/tasra-sdk'
const plain = decryptWithMasterKey(mskBytes, ct, aadBytes)
// mskBytes: 32-byte little-endian master secret scalar
```

## Verifier Agent path (request-binding deployments)

Use `tasra.slots.bls` for KEM ciphertexts. For identity-based (IBE) ciphertexts, use
`extractIdentityStrict` (or `decryptIdentityStrict`) from `@t3foundry/tasra-sdk/committee` with
chain-anchored group metadata and assigned operator identity keys, as explained
in the main skill. Do not build a trust map from `verifyingShareG2` values returned
by the same untrusted decryption response. A successful combination is not
independent proof of individual share provenance.

For offline tests only: the KEM encrypts `r*mpk` as the ephemeral key. With
the master scalar `s` (little-endian) and the 96-byte compressed G2 group key
`mpk = s*G2`:

```ts
import {bls12_381} from '@noble/curves/bls12-381'  // v1 API; npm install @noble/curves@1 (offline cryptographic testing only)
const {Fr} = bls12_381.fields                         // Fr.isLE is true: Fr.toBytes gives the 32-byte little-endian scalar
const s = Fr.fromBytes(bls12_381.utils.randomPrivateKey())
const mskBytes = Fr.toBytes(s)                        // what decryptWithMasterKey expects
const mpkBytes = bls12_381.G2.ProjectivePoint.BASE.multiply(s).toRawBytes(true) // 96-byte compressed G2
```

(`@noble/curves` 1.x API; the SDK's own helper is internal.)

## Large objects: envelopes and streaming

One KEM ciphertext (`encryptEnvelope`, `slot.encrypt`) carries plaintext up to
`MAX_PLAINTEXT_LEN` (≈1 MiB). For larger payloads, use the envelope layer with application-level
chunking, or split the payload across multiple envelopes. Each envelope is
self-describing and carries its slot/epoch binding.

## Common mistakes

- Reusing the same AAD across unrelated ciphertexts without additional binding.
  AAD authenticates the context; combine it with a unique record identifier.
- Encrypting large payloads into a single KEM ciphertext. Use envelopes or application-level chunking.
- Skipping `verifyDecryptShare` when combining partials by hand. A bad partial
  yields garbage silently; pass `{verify: true}` to `combineDecryptShares`.
- Presenting one holder proof for two decryptions. Its nonce is single-use:
  mint a fresh proof per request, or pass `holderProofPerVerifier`.
- Reaching for manual decryption before checking the deployment's posture. Under
  `api.require_request_binding` it can never succeed; the verifier-agent flow can.
- Creating the slot and only then discovering it needs a verifier policy. Decide
  before `createSlot`. Without an amendment policy configured at creation, the
  rule is immutable; replacing that slot also changes the key needed to open
  existing ciphertexts.

## Where to read more

- `node_modules/@t3foundry/tasra-sdk/docs/api.md`, "Group encryption under BLS KEM".
- `node_modules/@t3foundry/tasra-sdk/dist/crypto/kem.d.ts`, `node_modules/@t3foundry/tasra-sdk/dist/crypto/envelope.d.ts`,
  `node_modules/@t3foundry/tasra-sdk/dist/decryption/sealed.d.ts` (`decryptWithCommitteePartials`).
- Skills `tasra-chain` (chain client, address book, discovery) and
  `tasra-committee-path` (verifier set, holder proofs).
