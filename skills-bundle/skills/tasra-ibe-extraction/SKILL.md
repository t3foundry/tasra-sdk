---
name: tasra-ibe-extraction
description: Encrypt to an identity string and extract or use that identity's key on a Tasra BLS slot. Use for identity-based encryption (IBE), identity-scope rules, ibe-extract dual-control approvals and extraction receipts.
compatibility: Requires @t3foundry/tasra-sdk to be installed (npm install @t3foundry/tasra-sdk)
metadata:
  package: "@t3foundry/tasra-skills"
  sources: "node_modules/@t3foundry/tasra-sdk/docs/application-api.md, node_modules/@t3foundry/tasra-sdk/docs/native-approvals.md, node_modules/@t3foundry/tasra-sdk/dist/app/client.d.ts, node_modules/@t3foundry/tasra-sdk/dist/app/approvals.d.ts, node_modules/@t3foundry/tasra-sdk/dist/committee/extraction.d.ts, node_modules/@t3foundry/tasra-sdk/dist/crypto/ibe.d.ts"
---

# Identity-based encryption and identity-key extraction

A BLS slot serves two schemes: KEM key wrapping (`tasra-encryption`) and
identity-based encryption (IBE). With IBE, anyone holding the slot's public group key
encrypts to an **identity string**, such as `<issuer DID>/labs/2026-08`. This works
offline, and the identity's key does not need to exist yet. To decrypt, a client
**extracts** that identity's private key from a threshold of keeper shares. The keepers
seal the shares to the client, and the client combines them. The platform never
assembles the identity key.

Identities are bound cryptographically. A key extracted for one identity cannot open
another identity's ciphertexts. One slot therefore serves a whole **policy class**,
such as "routine clinical notes". A new subject or document needs no new slot,
transaction or ceremony.

IBE is on the BLS handle, `tasra.slots.bls(slotId)`. There is no separate IBE slot
mode or handle.

## The rule decides WHO and WHICH

Ordinary rules answer *who* may use a slot. An extraction must also be limited to
*which* identity. Build the rule with an identity scope:

```ts
import {credentialPolicy, type TasraIdentity} from '@t3foundry/tasra-sdk/app'

export function notesPolicy(issuer: TasraIdentity) {
  return credentialPolicy({issuer, type: 'DocumentReader', identityScope: {claim: 'documents', namespace: 'issuer'}})
}
```

- A rule without an identity scope cannot authorize an extraction. A scoped rule
  refuses operations that carry no identity.
- The holder's credential names the granted scope in that claim. A scope is an exact
  identity, a prefix `p/*` that covers `p` and everything under `p/`, or `*`. The value
  may be a string or an array. Comparison is byte-exact and case-sensitive.
- With `namespace: 'issuer'` (the default), the identity's first `/` segment must
  equal the **verified issuer DID** of the granting credential. An issuer can grant
  access only to its own namespace. `'any'` is for administrative issuers. The network
  refuses it unless the rule pins issuers, which `credentialPolicy` always does.
- The verifier committee evaluates the scope. The token then commits to
  `keccak256(identity)`, so a grant for one identity is useless for any other.

## Encrypt and decrypt

```ts
import {createDecryptionRecipient} from '@t3foundry/tasra-sdk'
import type {BlsSlot, OperationAuthorizer} from '@t3foundry/tasra-sdk/app'

export async function roundTrip(notes: BlsSlot, issuerDid: string, verifyingShares: ReadonlyMap<number, Uint8Array>,
  authorize: OperationAuthorizer) {
  // One fresh identity per immutable document version.
  const identity = `${issuerDid}/notes/${crypto.randomUUID()}/version/1`
  const ciphertext = await notes.encryptForIdentity(identity, new TextEncoder().encode('Hello')) // offline, no credential

  const recipient = await createDecryptionRecipient() // fresh, created BEFORE authorization
  const {plaintext, evidence, shareTrust} = await notes.decryptForIdentity(identity, ciphertext,
    {recipient, verifyingShares, authorize, requireReceipts: true, signal: AbortSignal.timeout(120_000)})
  return {plaintext, evidence, shareTrust}
}
```

`verifyingShares` comes from `discoverBlsSharing` (`@t3foundry/tasra-sdk/committee`),
as in the `tasra-encryption` skill. `ibeEncrypt(groupKey, identityBytes, plaintext)`
from the root export does the same encryption without a slot handle, given the 96-byte
anchored group key.

`decryptForIdentity` extracts the key, decrypts, and clears the key. Use
`extractIdentityKey(identity, options)` only when your application must hold the key
itself. It returns `{key, epoch, shareTrust, evidence}`, and `key` is a **durable
capability**:

- Token expiry, credential revocation and rule changes do not revoke an extracted key.
  It can only be outlived. Time-box identities (for example
  `<issuer>/labs/2026-08`) so that each key covers a narrow, expiring slice.
- `ibeDecryptWithKey(key, ciphertext, identityBytes)` decrypts offline later. Zero
  `key` with `key.fill(0)` when you are done.
- Revoking a credential (short lifetimes, a status list) blocks **new** extractions.
  Rotating the slot cuts off every ciphertext in the class. It is a response to a
  compromise, not an erasure tool.

Extraction finishes on the first verified quorum of distinct assigned keepers. The
default deadline is 10 s, settable with `timeoutMs`. It starts after wallet
authorization. Each share is checked by pairing, and the combined key is checked
against the group key anchored on chain (`shareTrust: 'anchored-group'`).

## Dual control: `ibe-extract` approvals

If the slot's creator installed a native approval policy (`setApprovalPolicy`), every
extraction also needs a bundle of M distinct approvals of **that exact extraction**.
The statement binds the chain, slot, key epoch, the request hash and the exact identity.
Its payload digest is bound to the recipient, so prepare it after creating the
recipient, and use that same recipient for the extraction:

```ts
import {sha256} from '@noble/hashes/sha256'
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils'
import {createDecryptionRecipient, decryptionBinding, type IbeCiphertext} from '@t3foundry/tasra-sdk'
import {prepareOperationApproval, approveDualOperation, assembleOperationApproval, identityApprover,
  type BlsSlot, type OperationAuthorizer, type TasraClient, type TasraIdentity} from '@t3foundry/tasra-sdk/app'

export async function approvedDecrypt(tasra: TasraClient, notes: BlsSlot, identity: string, ciphertext: IbeCiphertext,
  verifyingShares: ReadonlyMap<number, Uint8Array>, authorize: OperationAuthorizer, alice: TasraIdentity, bob: TasraIdentity) {
  const recipient = await createDecryptionRecipient()
  const epoch = Number((await tasra.chain.readers.keyRegistry.getKeySlot(notes.slotId)).epoch)
  const {payloadDigest} = decryptionBinding(sha256(utf8ToBytes(identity)), epoch, recipient)
  const prepared = await prepareOperationApproval(tasra, {slotId: notes.slotId, payloadDigest, identity}) // at most 300 s
  // Each approver reviews the identity and recipient, then signs on their own device.
  const expect = {expectSlot: notes.slotId, expectPayloadDigest: bytesToHex(payloadDigest)}
  const approvals = [
    await approveDualOperation({prepared, ...expect, approver: identityApprover(alice)}),
    await approveDualOperation({prepared, ...expect, approver: identityApprover(bob)}),
  ]
  const dualControl = await assembleOperationApproval(tasra, {prepared, approvals})
  return notes.decryptForIdentity(identity, ciphertext, {recipient, verifyingShares, authorize, dualControl})
}
```

- `prepareOperationApproval` picks `ibe-extract` because the slot is BLS and an
  `identity` is given. Without `identity`, it prepares a KEM `kem-decrypt` statement.
- Approver keys are Ed25519. `assembleOperationApproval` checks the bundle against the
  **on-chain** quorum and approver set before anything is sent. The handle checks it
  again against this slot, epoch and digest before asking for any credential. Keepers
  re-check everything.
- Approvals add to the holder's ordinary grant and do not replace it. `authorize` is
  still required, even with a static approver policy.
- In credential-gated mode, each approver also needs their own holder-bound
  `dual-approve` grant **for the same identity**. Pass it as `authorization` to
  `approveDualOperation`. A grant without a scope, or for another identity, is refused.
- Approval is required for the extraction, not for later offline use of a key already
  extracted.

## Receipts and evidence

With `requireReceipts: true`, every share used must carry a keeper operation receipt
that verifies against that keeper's Ed25519 key from the NodeRegistry. Otherwise the
call fails. Each `evidence` entry names the operator, share identifier, node URL and
`receiptStatus` (`'verified'`, `'unverified'` or `'absent'`). A present receipt that
fails verification always fails the call. Keep the evidence with your own access log.
A receipt shows that this keeper attested this operation. It does not prove that the
keeper's log is complete. The network's audit stores the SHA-256 of the identity,
never the identity itself.

## Mistakes to avoid

- Do not reuse a recipient across operations, and do not change it when you retry
  after a timeout. A timed-out extraction has an uncertain outcome, and keepers keep
  no copy of a served result.
- Do not reuse one identity across document versions or subjects.
- IBE extraction is not available in decrypt sessions (`tasra-sessions-and-delegation`).
  Sessions cover KEM only.
- For independently authenticated per-keeper verifying shares (`pinned-shares`) and
  the strict committee helpers, read [the advanced reference](references/advanced.md).
