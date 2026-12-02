# Native approval quorum for one FROST signature

Create one FROST signature after Alice and Bob approve. The approval quorum counts
people (or configured identity keys); the keeper threshold counts cryptographic
shares. They are separate numbers.

Use the manifest-based `TasraClient` and `tasra.slots.create()` to create a ready
FROST slot. Then configure the native approval policy through the SDK:

```ts
import {setApprovalPolicy, identityApprover} from '@t3foundry/tasra-sdk/app'

const signers = [identityApprover(alice), identityApprover(bob)]
await setApprovalPolicy(tasra, slot.slotId, {
  quorum: 2, approvers: signers.map(signer => signer.publicKey),
}, {wallet: creator, store})
const approvals = await slot.approvals({quorum: 2, credentialGated: false})
const request = await approvals.create(exactMessageBytes)
// Save request ID, coordinator, slot, message and expected policy before approval.
await request.approve({signer: signers[0]!})
await request.approve({signer: signers[1]!})
const signature = await request.wait({timeoutMs: 120_000})
```

`alice` and `bob` are Ed25519 identities created by `tasra.identities.create()`.
`identityApprover` adapts their keys without requiring an application signing
library. The SDK checks slot, message and quorum before requesting each signature,
and verifies the resulting FROST signature against the expected group key.

For credential-gated approval, pass `{quorum: 2, credentialPolicy: rule}` to
`setApprovalPolicy` and use `slot.approvals({quorum: 2, credentialGated: true})`.
Approve each holder with:

```ts
import {approveWithCredential} from '@t3foundry/tasra-sdk/app'

await approveWithCredential(tasra, request, exactMessageBytes, {
  identity: alice,
  authorize: tasra.credentials.authorize({
    verifierAgentUrl: tasra.verifierAgentUrl!, signer: creator.signer,
    identity: alice, credentials: [aliceCredential],
  }),
})
```

The SDK constructs the canonical approval digest, obtains the holder-bound
operation grant and signs the exact request. The network counts distinct holders;
Alice presenting again cannot stand in for Bob. The lower-level `createDualSignClient`
and explicit approval transport remain available for specialized integrations.

After a restart, use `approvals.resume(saved.requestId, saved.message)` with the
original coordinator and pinned policy. After an ambiguous POST, catch
`OperationOutcomeUnknownError` and reconcile status. Do not automatically create
a replacement request. If creation lost its request ID, the current protocol
cannot discover it through this SDK; preserve that uncertainty for an operator.

Keepers with durable dual-control storage retain approvals and completed replies across
restart. The approval window still expires after five minutes. If execution may have
started but no durable result is available, `status()` returns `uncertain`, `approve()`
sends no approval, and `wait()` raises `OperationOutcomeUnknownError` with the same request
ID. Preserve that ID and reconcile the work evidence before deciding how to proceed.

This is separate from two detached signatures in a document workflow. It covers
FROST signing only; multi-approver IBE extraction uses an approval bundle instead
([below](#threshold-ecdsa-and-bls-operations-approval-bundles)).

Two complete examples exercise these behaviors:

- [Static approver keys](../examples/native-approvals.ts): distinct approvals, duplicate-vote prevention and cross-request replay refusal.
- [Credential-gated approvals](../examples/credential-approvals.ts): Alice and Bob present separate holder-bound credentials for the exact request; Alice's repeated approval does not add another vote. The SDK verifies the final threshold signature.

## Create a fresh project and run

Before protected operations, the terminal example pauses for **TSRA usage credit**.
In a second terminal in the same project, run its printed `fund-slot.ts ... status`
command. Follow [Fund a slot](funding.md) to obtain EURC, buy TSRA from BondingCurve,
and deposit TSRA into the printed slot. Replace `.tasra/first-slot` in those commands
with this app's printed directory. Fund every new slot; creator AVAX pays gas and
does not provide usage credits. Keep the app running while funding. After its
15-minute wait expires, a new run creates fresh accounts and slots; funding
the old slot does not resume the exited run.


Use Node.js **24**. The examples download and checksum-verify the testnet manifest
from [tasra-releases](https://github.com/t3foundry/tasra-releases). The deployment
must support FROST creation and the selected native approval policy. Credential
approvals additionally require operation-bound OID4VP, SD-JWT and `did:jwk`
support. Ensure sufficient keeper/verifier membership and usage credits.
In a new terminal, create the project and install the latest SDK from npm:

```sh
mkdir my-approval-workflow
cd my-approval-workflow
npm init -y
npm pkg set type=module
npm install @t3foundry/tasra-sdk@latest
npm install --save-dev tsx typescript @types/node
cp node_modules/@t3foundry/tasra-sdk/examples/native-approvals.ts .
cp node_modules/@t3foundry/tasra-sdk/examples/credential-approvals.ts .
cp node_modules/@t3foundry/tasra-sdk/examples/tutorial-support.ts .
cp node_modules/@t3foundry/tasra-sdk/examples/tutorial-negative.ts .
cp node_modules/@t3foundry/tasra-sdk/examples/network.ts .
cp node_modules/@t3foundry/tasra-sdk/examples/fund-slot.ts .
printf '.tasra/\nnode_modules/\n' > .gitignore
npx tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck --resolveJsonModule native-approvals.ts credential-approvals.ts
npx tsx network.ts
npx tsx native-approvals.ts
npx tsx credential-approvals.ts
```

`@t3foundry/tasra-sdk` is the only application runtime dependency. The visible tutorial helper
loads the release manifest and creates fresh identities, credentials and a creator
wallet. Each run prints its creator address and waits up to 15 minutes for funding
through the network faucet or your own wallet. Each example creates its own slot and approval policy. No precreated
learner accounts, slots or credentials are required.

The static example must finish with `PASS: two distinct approvals, duplicate vote
prevented, replay refused.` The credential example must finish with `PASS: Alice and
Bob approved; duplicate holder added no vote.` Each prints the location of its
`evidence.json` containing the checked outcomes and public transaction references.

Private keys, credentials and recovery journals stay in `.tasra/`; do not publish
that whole directory. Each complete example run creates a new directory and slot.
For an interrupted prior run, preserve and reconcile its original state. A completed
setup alone does not establish that the approval flow succeeded.

`npx tsx network.ts` saves the verified manifest and its checksum pin. Keep both
files with the application so restarts use the same deployment. The examples use
`lowest-operator-id` as the explicit coordinator convention; confirm it matches
the selected service. Fund each newly printed creator address with at least one
native token on the selected chain before continuing.

## Threshold ECDSA and BLS operations: approval bundles

On a threshold ECDSA slot (secp256k1 or P-256) and on a BLS slot the network enforces the same
on-chain policy through an operation-specific **bundle** carried inside the keeper request, not
through the FROST collector. Install the policy exactly as above: `setApprovalPolicy` accepts a
ready FROST, BLS or threshold ECDSA slot. The creator wallet sends `setDualControlPolicy`; no
slot-key signature is involved. Policies are set-once: an identical installed policy resolves
`{phase: 'already-installed'}` without sending, and a different one is refused before sending.
`readApprovalPolicy` reads what is installed.

Approvals bind ONE exact operation. Prepare them shortly before the keeper request: a statement
is current for at most 300 seconds.

```ts
import {prepareOperationApproval, approveSigningIntent, assembleOperationApproval, identityApprover} from '@t3foundry/tasra-sdk/app'

const intent = {kind: 'message', message: bytes} as const
const prepared = await prepareOperationApproval(app, {slotId, intent})
// Each approver recomputes the digest from the intent it reviewed, then signs the statement.
const alice = await approveSigningIntent({prepared, slotId, intent, approver: identityApprover(aliceIdentity)})
const bob = await approveSigningIntent({prepared, slotId, intent, approver: identityApprover(bobIdentity)})
const dualControl = await assembleOperationApproval(app, {prepared, approvals: [alice, bob]})
const account = await app.slots.ecdsa(slotId)
const signature = await account.signIntent(intent, {authorize, dualControl})
```

`prepareOperationApproval(app, {slotId, ...})` names the operation by exactly one of:

| Field | Use |
|---|---|
| `intent` | A structured signing intent (ECDSA or P-256 slot); the SDK derives the digest. |
| `digest` | The exact 32-byte digest an ECDSA or P-256 slot will sign. |
| `payloadDigest` | The recipient-bound digest of a KEM decryption or an IBE extraction (BLS slot); add `identity` for an extraction. |

The statement binds the chain, slot, operation, key epoch, the operation's payload digest
(SHA-256 of a signing digest) and the operation's request hash. It binds no payment: no
operation needs one. An approver that signs a raw digest uses `approveDualOperation({prepared,
expectSlot, expectPayloadDigest, approver})`. `assembleOperationApproval` judges the bundle
against the ON-CHAIN quorum and approver set; missing approvals, a duplicate approver, a key
outside the set, a stale statement or an approval of another operation are refused before
anything is sent, and the keeper and every ECDSA member re-check all of it. Approver keys are
Ed25519 only (the network has no other approver type), and a credential-gated policy needs each
approver's own holder-bound `dual-approve` grant.

Pass the bundle as `dualControl`:

- `slots.ecdsa(slot).signDigest(digest, {authorize, dualControl})` and `signIntent(intent, ...)`;
- `slots.p256(slot).signDigest` and `signIntent({kind: 'sha256', data}, ...)`;
- `slots.bls(slot).decrypt(aad, ciphertext, {recipient, verifyingShares, authorize, dualControl})`,
  `decryptForIdentity` and `extractIdentityKey`.

### Sign a structured intent

Approvers should review what is signed, not a digest. `slots.ecdsa(slot).signIntent(intent,
options)` takes a transaction (it must name its `chainId`), EIP-712 typed data (with a domain
`chainId`) or a personal message, and derives the digest itself. An approver calls
`approveSigningIntent({prepared, slotId, intent, approver})`: it recomputes the digest from the
intent it reviewed and refuses before signing when the statement names anything else. Intents
are at most 64 KiB.

`slots.p256(slot)` is the same adapter for a threshold P-256 slot (not an Ethereum account):
`signDigest`, or `signIntent({kind: 'sha256', data})` for the SHA-256 of exact bytes, each
verified under the anchored key. On either curve a slot with an installed policy refuses a
signature without its bundle, and a bundle with fewer distinct verified approvals than the
on-chain quorum, a duplicate approver or a key outside a static set, before any credential
consent or keeper work.
