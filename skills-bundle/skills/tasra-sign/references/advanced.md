# Advanced and compatibility reference

Read this only for a task explicitly routed here by the main skill. This preserves
existing lower-level capabilities; it is not the default new-application path.
Check the installed declarations and the deployment's operation support before
using an older route. Never fall back from refused request-bound authorization to
JWT/admin authorization. Retry advice here applies only when the operation is known
safe to repeat; it never authorizes blindly repeating transaction submissions,
native approval POSTs or signing requests with an uncertain outcome.

# Sign and decrypt over the threshold

## Signing

Committee signing is the only signing route: FROST-Ed25519 through `committeeSign`
(`/committee`) or `tasra.slots.frost(slotId).sign` (`/app`), and threshold ECDSA over
secp256k1 through `committeeSignEoaDigest` (`/committee`) or `tasra.slots.ecdsa(slotId)` /
`tasra.wallets.fromSlot` (`/app`). No key is assembled. A threshold-ECDSA slot is a
distinct key type: create it with `createSlot({..., mode: 'tecdsa'})` (`KeyRegistry.Mode`
also has `bls-bn254` and `tecdsa-p256`). The keepers must **key** that mode (otherwise the
slot never gets a group key) and be able to **complete the signing ceremony**.

**Wait for key generation.** tECDSA includes an AuxInfo phase; completion time
depends on the deployment and committee. Poll with a deadline rather than treating
one empty-key response as an unsupported mode. Preserve the original slot intent
if readiness does not complete.

## Threshold ECDSA

Use `committeeSignEoaDigest` from `@t3foundry/tasra-sdk/committee` for
`POST /v1/committee/sign/eoa-digest`. Install with `npm install @t3foundry/tasra-sdk@latest`.
Load a verified network manifest from tasra-releases and confirm that its services
support operation-bound ECDSA authorization and signing.

```ts
import {keccak256, serializeTransaction, hexToBytes, toHex} from 'viem'
import {committeeSignEoaDigest} from '@t3foundry/tasra-sdk/committee'
import {openVerifierAgentSession, awaitVerifierAgentResult, presentToRequestUri} from '@t3foundry/tasra-sdk/oid4vp'

const digest = keccak256(serializeTransaction(tx))
const session = await openVerifierAgentSession({
  verifierAgentUrl, chainId, keyRegistry, slotId, signer: creatorAccount,
  action: 'sign', message: hexToBytes(digest), description: 'Treasury transaction',
})
await presentToRequestUri(session.qrPayload, [{sdJwt: credential}], holder)
const {token, verifierProofs} = await awaitVerifierAgentResult(session)
const signature = await committeeSignEoaDigest({
  nodeUrl: coordinatorUrl, committeeToken: token, verifierProofs, digest: hexToBytes(digest),
})
const signed = serializeTransaction(tx, {
  r: toHex(signature.r), s: toHex(signature.s), yParity: signature.yParity,
})
```

The session's message is the 32-byte transaction digest. Its binding hashes those
bytes with SHA-256; the ECDSA ceremony signs the original digest. Do not substitute
a serialized transaction or a second Ethereum hash. The wire response uses
`signature_v`, not `recovery_id`; the SDK converts it to `yParity` and rejects
P-256 replies. Verify recovered sender before broadcasting.

Select a keeper according to the deployment’s coordinator convention. The
`lowest-operator-id` convention orders assigned keepers by their on-chain operator
IDs; registry draw order is different. The application API applies the configured
convention. Verify receipts and recovered sender before recording success.
Do not treat arbitrary HTTP 400s as permission to retry on another keeper.

**Who may spend is the slot's DCQL rule, and it can admit several people.** Give the
rule a `values` list and each holder presents their own credential, independently —
no coordination, no shared key material:

```json
{"credentials":[{"id":"signer","format":"dc+sd-jwt","meta":{"vct_values":["TreasurySigner"]},
  "claims":[{"path":["iss"],"values":["did:web:hr.acme.example"]},
            {"path":["sub"],"values":["did:demo:alice","did:demo:bob"]}]}]}
```

A normal wallet filters out nonmatching credentials locally. To prove server-side
authorization, the negative test in `examples/shared-account.ts` deliberately sends
Mallory's presentation with the lower-level wallet APIs and checks the verifier's
explicit policy refusal; it does not count a timeout or wallet filter as that proof.

**Dual control and tECDSA do not compose.** `KeyRegistry`'s dual-control policy
(the CLI's `slot dual-control` / `dual-approve`; the SDK write client exposes
neither) makes the committee EOA handler refuse the slot before it does anything
else — `slot requires dual-control approval` — and the approval route
`/v1/dual-sign` takes `{key_slot_id, message_hex, signing_set}`, the FROST shape,
not an EOA digest. A tECDSA slot with a dual-control policy pinned cannot sign at
all, and the policy is set-once, so recovering from it means a new slot. To let
several people share one EVM account today, use the multi-holder rule above.

Helpers, when you drive it yourself:

- `aggregateFrostSignature` and `verifyFrostSignature` finish a FROST signature locally.
- `signUserRequest(secretKey, slotId, message, requestId)` — a user-side
  authorization signature the node can verify (`userSignaturePayload` is the bytes);
  pass it as the operation's `userSignature`.
- `committeeSignEoaDigest(...)` →
  `{groupPublicKey: Uint8Array /* 33-byte compressed secp256k1 */, r: Uint8Array /* 32 BE */,
  s: Uint8Array /* 32 BE, low-s */, yParity: 0 | 1}`. r and s are byte arrays;
  convert them with viem's `bytesToHex` where a library wants hex.
- `addressFromEoaPubkey(pubkey: Uint8Array)` → EIP-55 address (33-byte
  compressed or 65-byte `0x04…` uncompressed; a bare 64-byte X‖Y is not accepted).
- `ethSignatureV(yParity: number, chainId?: number)` → `number`: omit `chainId` for `personal_sign`
  and EIP-712 (27/28) and for typed transactions (use `yParity` directly); pass
  it only for legacy EIP-155 transactions.
- `fetchMpk(nodeUrl, slotId)` → `{mpkBytes: Uint8Array, epoch}`, unauthenticated:
  the 33-byte compressed key of a threshold-ECDSA slot, hence its address.

### viem

`toViemAccount(slot, {authorize})` from `@t3foundry/tasra-sdk/app` turns a ready tECDSA slot
(`await tasra.slots.ecdsa(slotId)`) into a viem `LocalAccount`. Each signing call requests
fresh authorization; it signs messages, typed data and transactions, checks that the
signature recovers to the slot's address, and never broadcasts. The SDK ships no ethers
`Signer`; an ethers project can wrap `committeeSignEoaDigest` the same way.

`account.signTransaction` is typed as a plain `Hex`; cast to
`TransactionSerialized` before `parseTransaction` / `recoverTransactionAddress`.
Declare typed-data literals `as const` so `signTypedData` infers the primary type.

## Decryption

| Call | Assembles the key? | Use when |
|---|---|---|
| `openDecryptSession` + `decryptInSession` (`/app`) | no | recipient-bound committee partials, combined on the client |
| `createCommitteeSlotClient(...).decrypt(slotId, ...)` | no | committee path (`tasra-committee-path`) |
| `decryptWithCommitteePartials(opts)` | no | you drive the recipient-bound request yourself |
| `combineDecryptShares(shares, ct, identity, {verify})` | no | you already hold the shares; `verifyDecryptShare` checks each |
| `decryptWithMasterKey(msk, ct, identity)` | you already hold it | pure local crypto |

The paths that send the ciphertext to keepers are bounded by the node's request limits: a
64 KiB request body by default, with the ciphertext base64-encoded in it, which leaves roughly
45 KiB of plaintext per envelope. For larger data, put a random data key in the envelope and
encrypt the data locally with it.

Verifying a FROST result: `verifyFrostSignature(sig.groupPublicKey, message, sig.signature)`
takes the original message bytes, not `sig.messageSha256`.

## Common mistakes

- Using a `bls` slot for signing, a `frost` slot for encryption, or either
  for `committeeSignEoaDigest`. The slot's mode decides which ceremonies it supports.
- Forgetting `chainId` in `ethSignatureV` for **legacy** transactions (typed
  transactions and messages want 27/28 or the bare `yParity`).
- Treating `r`/`s` as bigints or hex strings. The SDK returns 32-byte arrays; convert
  with `bytesToHex` only where a library wants hex.
- Passing `chainId` to `ethSignatureV` for a message or typed-data signature.
  Those want 27/28; only legacy transactions want the EIP-155 form. Typed
  transactions are serialised from `yParity`; a `v` you also pass is ignored.

## Where to read more

- `node_modules/@t3foundry/tasra-sdk/dist/signing/*.d.ts`,
  `node_modules/@t3foundry/tasra-sdk/dist/committee/*.d.ts`,
  `node_modules/@t3foundry/tasra-sdk/dist/decryption/*.d.ts`.
