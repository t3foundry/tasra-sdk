---
name: tasra-chain
description: Load pinned Tasra deployment manifests and read public registry or slot state. Use for tasra-releases, Fuji configuration, keeper discovery, explorer queries, events and advanced chain integration.
compatibility: Requires @t3foundry/tasra-sdk to be installed (npm install @t3foundry/tasra-sdk)
metadata:
  package: "@t3foundry/tasra-skills"
  sources: "node_modules/@t3foundry/tasra-sdk/docs/fuji.md, node_modules/@t3foundry/tasra-sdk/docs/application-api.md, node_modules/@t3foundry/tasra-sdk/docs/chain.md, node_modules/@t3foundry/tasra-sdk/dist/chain/index.d.ts"
---

# Configure a deployment and read public state

Canonical public records are in https://github.com/t3foundry/tasra-releases.
For Fuji, fetch `networks/testnet/current.json` and the manifest it names,
`deployments/tasra-fuji-v1.json`, relative to that directory. Pin both to the same
reviewed repository commit. Verify the original manifest bytes using the trusted
pointer checksum with `parsePinnedNetworkManifest`, then call `addressBookFromManifest`.
The pointer and manifest must agree on network, chain and active status.
A checksum from an untrusted source does not establish authenticity.
`observeNetworkManifest` compares deployed code with the pinned record; it does
not certify keeper, issuer or authorization readiness. Confirm support for the
specific protected operation before using it.

Use the release manifest for all network configuration. Report missing services
explicitly and keep TLS verification enabled. Obtain creator funds from the
selected network's faucet or a wallet controlled by the user.

## Application reads

```ts
import {TasraClient, type ApplicationManifest} from '@t3foundry/tasra-sdk/app'

export async function inspectSlot(manifest: ApplicationManifest, slotId: `0x${string}`) {
  const tasra = new TasraClient({manifest, coordinator: 'lowest-operator-id'})
  return tasra.slots.get(slotId)
}
```

`new TasraClient({manifest})` validates manifest configuration; it does not authenticate
its source. `TasraClient.fromManifest(url, {sha256, coordinator})` downloads a release manifest
and checks an independently trusted digest. Supply the deployment’s coordinator
convention explicitly; it is not recorded in the release schema.
`tasra.check()` checks chain and registry code. `slots.get` returns metadata;
`(await tasra.slots.ecdsa(slotId)).getAddress()` reads an Ethereum address without
credentials. Pass `keeperUrl` only for an explicitly approved routing map.

## Advanced chain consumers

Every relayed write needs a name and a store. `relay.store` is `{load(key), save(key, record)}`,
private and durable. `operation` is your own id of the work, chosen before the first call:
`writer.fundSlot(slotId, amount, {operation: 'topup-4711'})`, or a field of the arguments of
`createSlot` / `createSlotCommitReveal`. The same name is the same operation and runs once; a
new name is a new payment. After ANY failure make the same call again under the same name,
and never generate the name inside the retry. `RelayOperationConflictError` means that the
name belongs to another call. A write client without a relay refuses a name.

User-class registered relay writes require `sponsorship: {slotId, authorize}`. Approve the sponsorship slot and the
verifier-agent independently. The callback completes the wallet flow for the supplied
sponsor intent and returns a wire voucher for the original attempt; it must not sign
another forward request or reserve TASRA. Retain session recovery by `attempt.id`.
The relayer verifies committee signatures and revocation freshness. See
`docs/chain.md` for request binding, recovery and expired-voucher limits.

For every registered relay write, an unresolvable consumed nonce retains the original
attempt, and its name is never signed again. Preserve its record and
investigate the outcome; never use a new name to bypass missing history.

An undecided forwarded request holds its signer for the whole process. The same operation
returns its result or ends in `RelayOutcomeUnknownError`; another one ends in
`RelaySignerBusyError` (`blocking: {id, deadline}`) with nothing signed or sent, so call
it again later and reconcile nothing for it. Two processes that sign for one account need
one shared store and one lock around each call. `reconcileRelayAttempt` needs a chain
reader made from the deployment's addresses.

A request the relayer sent inside a forwarder batch is confirmed like a single one when
the batch's logs prove which request ran; a batch that does not prove it leaves the
outcome unknown (the three rules are in `docs/chain.md`). One
that executed in a batch and reverted throws `RelayExecutionRevertedError`: definitive,
the nonce is spent and the signer is free; it does not extend `RelayOutcomeUnknownError`.
A request whose forwarder nonce another request of the same signer spent is decided as
superseded when the chain shows that request: `reconcile()` and `reconcileRelayAttempt`
return `superseded: {txHash}`, `submit` throws `RelaySupersededError`, the signer is free
and the call can be signed again. Never read a reconciliation as executed without
checking `superseded`, `reverted` and `expired`.
Optional additions: `finality` (read the outcome at `safe` or `finalized`),
`signTimeoutMs` and an abortable `signer` for slow signers, `createRelaySession` (one
presentation sponsors many requests of several submitters), and
`createRawRelaySubmitter` with `signPermitRelayCall` for calls that carry their own
authorisation. A raw call has no forwarder nonce: you supply its outcome proof, and
after `RelayRawOutcomeUnknownError` nothing is signed or sent until `reconcile(outcome)`
reads `executed` or `void`. With a relay session, and for a raw call without per-request
sponsorship, a provider is authenticated and a voucher is in hand before the wallet signs;
a failure there is a plain error with nothing signed. A session renews its voucher ahead of
its end, so requests do not wait for it. See `docs/chain.md`.

To keep the native coin out of an application account, give the write client
`relay: {..., store, raw: {}}`: `fundSlot`, `redeemTsra` and the
slot creation deposit then sign an EIP-2612 permit for the exact amount, relay it and
forward the call that spends it. The signed permit is kept in the same `store`, one record
for each owner and token. The write client settles that record
from the chain before it signs another permit, also after a restart; while it is
undecided the call ends in `RelayRawOutcomeUnknownError` with nothing signed, and calling
again later goes on. An allowance that already covers the amount is used, and no permit is
signed for a forwarded call that cannot go on. When the permit cannot be relayed the
call fails with a clear `TasraError`; never add a direct `approve` as a fallback. Without
`raw` the approvals are sent by the wallet as before. Within one process the SDK signs
one permit and one forwarded request of a signer at a time; several processes for one
signer need one shared store and one lock (`docs/chain.md`). `setApprovalPolicy`,
`lockKeyRotation` (`/app`), `createPreparedSlot` and `tasra.slots.create` take the same
`relay` configuration. `cancelSlot`, `setRulePolicy` and the redeem of `redeemTsra` are
forwarded whenever a relay is configured. Plain transfers, EURC calls, burn, treasury and
vesting calls, key rotation and resharing are sent by the wallet.

Explorer/indexer applications should keep `createTasraChainClient` and typed
readers/events from `@t3foundry/tasra-sdk/chain`. An existing read client may be injected into
`createTasra({deployment, chain})`; its registry addresses and chain must agree.
Use `assignedNodes` plus NodeRegistry records for the slot's keeper identities;
a configured URL list alone is not evidence of assignment.

Read [manifest, discovery, address-book and event details](references/advanced.md)
for these integrations. The SDK retains advanced writers, governance and metering
APIs; choose them by capability, not a fixed number of clients. `chainId` must be
explicit for the chosen deployment, and slot IDs are 32-byte hex strings.

Billing is metered. The slot owner deposits TSRA with `writer.fundSlot(slotId, amount)` and reads
`writer.settlementBalance(slotId)`; keepers serve authorized operations and the accountants settle
recorded usage later. There is no payment, reservation or execution-consent step in the SDK, and a
holder application needs nothing the owner holds. See `docs/funding.md`.

For many KEM decryptions under one presentation use `openDecryptSession` from
`@t3foundry/tasra-sdk/app` (`docs/encryption.md`). Its chain reads are exported from
`@t3foundry/tasra-sdk/chain`: `readSlotSharing` (a BLS slot's keepers and authenticated verifying
shares from the slot ID), `createSlotDrawReader` / `readSlotVerifierDraw` (a slot's verifier draw
as anchored on chain, with membership proofs from an accountant's snapshot artifact) and
`readCurrentBeaconEpoch` / `readBeaconDrawState`. `createNodeAgentTransport` (`/chain/node`)
carries verifier-agent sessions and the session grant's refresh and revoke.

Native approvals on FROST use `frostSlot.approvals({quorum, credentialGated})`. ECDSA, P-256 and
BLS operations carry an approval bundle (`prepareOperationApproval`, `approveDualOperation` or
`approveSigningIntent`, `assembleOperationApproval`) as `dualControl`; the statement binds the
chain, slot, operation, key epoch, payload digest and request hash. See `docs/native-approvals.md`.

The SDK includes its wallet/chain runtime dependencies. Add `viem` directly only
when your application intentionally imports its advanced APIs. Only `/chain/node` imports Node TLS helpers;
keep it out of browser/extension bundles. Missing services in a manifest should
be reported explicitly; the manifest does not contain keys or bearer tokens.
