---
name: tasra-encryption
description: Encrypt and decrypt data with typed BLS KEM slots. Use for encrypted notes, private records, share provenance and large encrypted objects.
compatibility: Requires @t3foundry/tasra-sdk to be installed (npm install @t3foundry/tasra-sdk)
metadata:
  package: "@t3foundry/tasra-skills"
  sources: "node_modules/@t3foundry/tasra-sdk/dist/app/client.d.ts, node_modules/@t3foundry/tasra-sdk/dist/committee/extraction.d.ts, node_modules/@t3foundry/tasra-sdk/dist/crypto/kem.d.ts, node_modules/@t3foundry/tasra-sdk/dist/crypto/envelope.d.ts"
---

# Encrypt data with BLS KEM

A BLS KEM slot produces a **symmetric key** wrapped under the slot's BLS12-381
group public key. The slot never sees the payload: your application encrypts the
actual data (file, note, message) with the symmetric key using AES-256-GCM,
and the BLS KEM encapsulates *only* that key. Decryption reverses the flow —
the committee authorizes the keeper partials, the BLS KEM recovers the
symmetric key, and your application decrypts the payload with it.

```
┌─ encryption ──────────────────────────────────────────────────────┐
│                                                               │
│  payload ──► AES-256-GCM ◄── dataKey (32 B random)          │
│                    │                │                        │
│                    ▼                ▼                        │
│            aesCiphertext ←──┐  BLS KEM.encrypt(mpk, aad, dataKey) │
│                               │         │                        │
│                               │         ▼                        │
│                               └─► kemCiphertext: {u, nonce, aeadCt} │
│                                                               │
│  wire = kemCiphertext + aesCiphertext                       │
└─────────────────────────────────────────────────────────────────┘
```

## Encrypted data schema

All encrypted payloads produced or consumed by this skill follow the
`tasra-encrypt/v2` envelope format. The top-level JSON object contains two
keys: `manifest` (record identity and cryptographic parameters) and `envelope`
(the actual ciphertext material).

```json
{
  "manifest": {
    "schema":          "tasra-encrypt/v2",
    "recordId":        "<uuid>",
    "title":           "<human-readable label>",
    "version":         <monotonic integer>,
    "documentSha256":   "<sha-256 hex digest of the plaintext>",
    "chainId":         <Ethereum chain id (e.g. 43113 for Fuji)>,
    "keyRegistry":      "0x<contract address>",
    "slotId":           "0x<32-byte slot identifier>"
  },
  "envelope": {
    "encryptedAesKey": "<base64-encoded BLS KEM ciphertext (u ‖ nonce ‖ aeadCt)>",
    "aesCiphertext":   "<base64-encoded AES-256-GCM ciphertext>",
    "epoch":           <slot epoch at encryption time>
  }
}
```

**Manifest fields (all required)**

| Field | Type | Description |
|---|---|---|
| `schema` | string | Always `"tasra-encrypt/v2"`. Agents should reject unknown values. |
| `recordId` | string (uuid) | Stable identifier for the record. Used in logs, receipts, and AAD derivation. |
| `title` | string | Human-readable label; opaque to the crypto layer. |
| `version` | number | Monotonic version counter for the plaintext. Bumped on every update. |
| `documentSha256` | string (hex) | SHA-256 hash of the original plaintext (pre-encryption). Anchors integrity. |
| `chainId` | number | EVM chain where the slot's `KeyRegistry` contract is deployed. |
| `keyRegistry` | string | Hex-encoded contract address of the BLS key registry. |
| `slotId` | string | 32-byte BLS slot identifier, hex-encoded with `0x` prefix. |

**Envelope fields (all required)**

| Field | Type | Description |
|---|---|---|
| `encryptedAesKey` | string (base64) | BLS KEM ciphertext encoding the three components `u` (G₂ element), `nonce` (16 bytes), and `aeadCt` (GCM ciphertext over the data key). |
| `aesCiphertext` | string (base64) | The payload encrypted under AES-256-GCM with the data key from the KEM. |
| `epoch` | number | Slot epoch at the moment of encryption. Decryption must use the same epoch. |

**Agent guidance**

1. **Always set `schema` to `"tasra-encrypt/v2"`.** Consumers must reject
   unknown schema values.
2. **Derive AAD from `recordId`.** The AAD passed to AES-GCM and the BLS
   KEM should be a stable, collision-resistant scope derived from `recordId`
   (e.g. `SHA-256("tasra-encrypt/v2:" ‖ recordId)`).
3. **`documentSha256` is the plaintext hash**, not the ciphertext hash. Hash
   before encrypting. Verifiers recompute the hash after decryption to detect
   tampering upstream of the KEM.
4. **`version` is monotonic.** Every ciphertext produced for the same
   `recordId` should increment `version`. Consumers can use it to detect stale
   or replayed ciphertexts.
5. **The `envelope.encryptedAesKey` encodes the full BLS KEM ciphertext.**
   The on-chain KEM contract expects `u` ‖ `nonce` ‖ `aeadCt` concatenated;
   the base64 value in the envelope holds that exact byte sequence.

## Full example

The complete, type-checked application is `examples/encrypted-notes.ts` in the installed SDK;
`docs/encrypted-notes.md` explains how to run it. Its core, using the manifest-first `TasraClient`:

```ts
import {randomUUID, webcrypto} from 'node:crypto'  // or the Web Crypto API in the browser
import {sha256} from '@noble/hashes/sha256'
import {utf8ToBytes} from '@noble/hashes/utils'
import {TasraClient, type BlsSlot} from '@t3foundry/tasra-sdk/app'
import {createFileStore} from '@t3foundry/tasra-sdk/app/node'
import {createDecryptionRecipient, hexToBytes, type Ciphertext} from '@t3foundry/tasra-sdk'
import {discoverBlsSharing} from '@t3foundry/tasra-sdk/committee'

// ── Setup ───────────────────────────────────────────────────────
// manifest: the checksum-verified deployment manifest (see tasra-chain).
const store = createFileStore('.tasra/notes')
const wallet = new TasraClient({manifest}).wallets.create() // fund it with gas before creating slots
const tasra = new TasraClient({manifest, wallet, store})
const issuer = tasra.identities.create()
const alice = tasra.identities.create()
const recordId = randomUUID()
const aad = sha256(utf8ToBytes(`tasra-encrypt/v2:${recordId}`))

// Create the slot with a credential-gated rule (the SDK creates, provisions and readies it)
const policy = tasra.credentials.policy({issuer, type: 'DocumentReader', subjects: [alice.did]})
const notes = await tasra.slots.create({name: 'private-notes', mode: 'bls', policy,
  threshold: {k: 2, n: 3}, verifiers: {committee: 3, quorum: 2}})
// Fund the slot's TSRA usage credit before decrypting (docs/funding.md).

// Issue Alice a holder-bound credential
const credential = tasra.credentials.issue({issuer, holder: alice, type: 'DocumentReader', claims: {}})

// ── Encrypt (producer — no credential needed) ──────────────
async function encryptNote(slot: BlsSlot, note: Uint8Array, aad: Uint8Array):
  Promise<{kemCt: Ciphertext; aesCt: Uint8Array; iv: Uint8Array}> {
  // 1. Generate a random AES-256 data key
  const dataKey = webcrypto.getRandomValues(new Uint8Array(32))
  // 2. Encrypt the payload with AES-256-GCM
  const iv = webcrypto.getRandomValues(new Uint8Array(12))
  const aesKey = await webcrypto.subtle.importKey('raw', dataKey, 'AES-GCM', false, ['encrypt'])
  const aesCt = new Uint8Array(await webcrypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: aad}, aesKey, note))
  // 3. BLS KEM-wrap the data key, then zeroize it
  const kemCt = await slot.encrypt(aad, dataKey)
  dataKey.fill(0)
  return {kemCt, aesCt, iv}
}

// ── Decrypt (consumer — credential required) ──────────────
// A fresh client recipient plus the slot's authenticated verifying shares: keepers seal
// their partials to the recipient, and only this client combines them.
async function sealedTo(slot: BlsSlot) {
  const chain = tasra.chain
  const [canonical, chainId, operators] = await Promise.all([chain.readers.keyRegistry.getKeySlot(slot.slotId),
    chain.client.getChainId(), chain.readers.keyRegistry.assignedNodes(slot.slotId)])
  const keepers = await Promise.all(operators.map(async operator => {
    const node = await chain.readers.nodeRegistry.nodeOf(operator)
    return {operator, nodeUrl: node.url, publicKey: hexToBytes(node.pubkey)}
  }))
  const sharing = await discoverBlsSharing({chainId, slotId: slot.slotId, epoch: Number(canonical.epoch),
    committeeVersion: Number(canonical.committeeVersion), threshold: canonical.threshold.k, keepers})
  return {recipient: await createDecryptionRecipient(), verifyingShares: sharing.verifyingShares}
}

async function decryptNote(slot: BlsSlot, kemCt: Ciphertext, aesCt: Uint8Array, iv: Uint8Array,
  aad: Uint8Array): Promise<Uint8Array> {
  // Authorize per operation — Alice presents her credential to the verifier committee
  const authorize = tasra.credentials.authorize({
    verifierAgentUrl: tasra.verifierAgentUrl!, // an approved verifier agent
    signer: wallet.signer,                     // creator or delegated EIP-712 signer
    identity: alice,
    credentials: [credential],
    approve: () => true,                       // show a consent dialog here
  })
  // 1. The BLS KEM recovers the symmetric key
  const {plaintext: dataKey} = await slot.decrypt(aad, kemCt, {...await sealedTo(slot), authorize,
    requireReceipts: true, signal: AbortSignal.timeout(120_000)})
  try {
    // 2. Decrypt the payload with AES-256-GCM
    const aesKey = await webcrypto.subtle.importKey('raw', dataKey, 'AES-GCM', false, ['decrypt'])
    return new Uint8Array(await webcrypto.subtle.decrypt({name: 'AES-GCM', iv, additionalData: aad}, aesKey, aesCt))
  } finally {
    dataKey.fill(0) // 3. Zeroize the data key
  }
}

const sealed = await encryptNote(notes, new TextEncoder().encode('A private note'), aad)
const opened = await decryptNote(notes, sealed.kemCt, sealed.aesCt, sealed.iv, aad)
```

Encryption needs only the slot's public group key — no credential, no network
round-trip. The `aad` (additional authenticated data) binds the ciphertext to
an application scope; use a stable record identifier. `requireReceipts` refuses
an absent or invalid keeper receipt. The decryption result contains `plaintext:
Uint8Array`, `evidence` and `shareTrust`. Always zeroize key buffers when done.

## Integrating an existing application

For identity-based (IBE) ciphertexts, `decryptIdentityStrict` (and `extractIdentityStrict`)
from `@t3foundry/tasra-sdk/committee` accepts an independently
anchored group key, expected slot/epoch/threshold and assigned operator
identities/public keys. Supply the operation's token and verifier membership
proofs; do not rebuild collection/combination around untrusted response data.

Two assurance modes have different requirements:

- `anchored-group` verifies the combined result against the trusted group key.
  This is the application handle's mode. It does not independently authenticate each
  keeper's polynomial verifying share.
- `pinned-shares` additionally needs verifying shares/identifiers from an independent
  trusted source. A share returned alongside its own decryption response is not that source.

For offline cryptographic tests and lower-level KEM operations (custody path,
shard delivery, envelopes), read [advanced KEM operations](references/advanced.md).
