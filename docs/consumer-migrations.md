# Migrate to the application API

Use `@t3foundry/tasra-sdk/app` to adopt the application API one operation at a time.
Existing lower-level SDK imports remain available.
Creation and provisioning integrations must adopt the required `rule` property
and migrate any older recovery journals as described below.
Download the selected network manifest from
[tasra-releases](https://github.com/t3foundry/tasra-releases) and verify its checksum.
Confirm that the deployment supports the required key modes, authorization formats
and service routes before executing protected operations.

## Choose the boundary to migrate

| Existing application code | Application API | Preserve or check |
|---|---|---|
| Separate registry reads and custom slot-mode checks | `TasraClient` from the public manifest and typed slot handles | Pin the intended chain and registries; handle missing, cancelled, unready and wrong-mode slots. |
| Custom Ethereum address derivation or wallet glue | `wallets.fromSlot` and durable `wallet.transfer` (`toViemAccount` remains an advanced adapter) | Authorize the exact operation for the acting holder; verify gas funding separately from metering. |
| Manual IBE partial collection and combination | BLS `decrypt` | Use the intended identity and authorization; require receipts when your application depends on them. Keep the anchored-group assurance limits explicit. |
| Custom create/status/approve transport | `setApprovalPolicy`, `identityApprover`, `approveWithCredential` and native FROST approval lifecycle | Preserve request ID, message, coordinator and policy; distinguish uncertain submission from a confirmed failure. |
| Ad hoc slot-creation retry state | `slots.create` with a stable name and `createFileStore` | Restore the same wallet, manifest and named request to resume; reconcile unknown outcomes. Expired commitments and abandoned locks still require operator intervention. |
| Legacy `keykeeper-sdk` package imports | Corresponding `@t3foundry/tasra-sdk` entry points | Check exported types and the [SDK reference](reference/README.md); package-name replacement alone does not validate behavior. |

The [application API guide](application-api.md) shows the typed operations and error
handling. Complete [shared-account](shared-account.md), [encrypted-notes](encrypted-notes.md),
[native approval](native-approvals.md) and [document-signing](document-signing.md)
examples demonstrate the surrounding application responsibilities.

## Decrypt with a client-held recipient

Upgrade keepers, workers, verifier agents, CLI and SDK consumers together. Deploy
workers that understand sealed delivery before routing the new requests to them.
The retired custody, unsealed contribution and raw-key export endpoints always
refuse; JWTs and older request shapes do not restore them.

Create `createDecryptionRecipient()` before requesting holder or creator
authorization. Use `kemContentDigest` and `decryptionBinding` to bind a complete KEM
ciphertext, its identity, canonical key epoch and public recipient. For IBE, use
SHA-256 of the original identity bytes as the content digest. Pass the public
`decryption` metadata into authorization-session creation before approving the
body. Keep the client recipient, or its client-held random recovery seed, in private
client storage; never include private recipient material in a session or journal.

Use `decryptWithCommitteePartials` or the migrated
`createCommitteeSlotClient().decrypt`. The slot client requires `recipient`,
`ciphertextEpoch`, `verifyingShares`, `threshold` and the original `binding`.
It discovers assigned keeper URLs and retains anchored verifier
snapshot checks. Authenticate public BLS reports with `discoverBlsSharing` using
independently registered operator keys and canonical epoch/version. A signed
self-report does not commit the full polynomial on chain; retain contribution
pairing checks and final verification against the anchored group key.

Only the client opens and combines contributions. Clear sensitive partials and
recovered keys after use. An older signed intent without a recipient
binding cannot authorize a new sealed operation.

## Use generic rule names

Pass the clear policy as `rule` in `CreateSlotArgs`, `prepareSlot` and
`provisionRule`. This is a breaking input change: `dcqlRule` is rejected,
including when supplied alongside an identical `rule`. Rename the property in
creation and provisioning calls, then typecheck your application. Do not replace
the clear rule with its hash. `RuleInput`, `CreateSlotArgs` and `ProvisionRuleArgs`
are interfaces requiring `rule`; custom interfaces can extend them directly.

Creation journals require `intent.rule`; the SDK rejects journals containing
`intent.dcqlRule` and does not migrate them automatically. Before resuming an older
journal, back it up privately and rename only `intent.dcqlRule` to `intent.rule`.
Preserve the exact rule string, both salts, slot ID, creator, authorization type,
deployment, transaction hashes and all other recovery state. If both fields are
already present or the original value is uncertain, reconcile the saved state
before editing it. Do not delete the journal or create a replacement slot to bypass
this check. Application stores may nest this journal under `creation`; retain the
surrounding named request and provisioning state as well.

The slot stores `ruleCommitment`, the salted commitment, rather than `dcqlHash`.
Creation and provisioning still need the rule preimage and `ruleSalt`; retain both
in private recovery state. Credential and OAuth DCQL rules are canonicalized before
commitment hashing. OAuth/BYOIDP therefore does not imply a raw-byte commitment.

The SDK continues to send `dcql_rule` and `dcql_salt` on the keeper HTTP wire to
support deployed services. The SDK property rename requires no keeper upgrade and
changes neither the contract ABI nor the commitment algorithm. Advanced HTTP
integrations should preserve the deployed wire schema until their fleet supports a
versioned migration.

For the application API, `slots.create({policy, ...})` keeps the readable `policy`
property. Its default authorization type is `oid4vp`; select `authType: 'oauth'`
for an OAuth-only policy. Both types validate the policy family before creation.
Existing named credential requests with an omitted authorization type retain their
OID4VP meaning. Resume with the original policy and authorization type.

## Administrative authority slots

Chain writers require `mode: 'bls-bn254', authType: 'governance'` for the separate
BN254 platform authority. The contract also enforces this pairing. Its administrative
JWT policy cannot authorize customer wallet operations; the application slot API
continues to use OID4VP or OAuth. Existing type ordinals stay unchanged, and
`unspecified` retains OID4VP semantics. Fleet readers must support the appended
`Governance=3` ordinal before creating authority slots; older three-member readers
cannot decode them. This change requires a compatible fresh deployment or a planned
reader-first upgrade, rather than assuming legacy image compatibility.

## Preserve unknown relay outcomes

Registered relay recovery now keeps the signer fenced when a consumed nonce cannot be
explained from the blocks that are searched, for sponsored and unsponsored requests alike.
`submit` throws `RelayOutcomeUnknownError`; `reconcile()` reports `unresolvable`
without clearing `pendingAttempt()`. Older releases could release that signer and
sign a replacement. Retain existing journals and investigate the original outcome
before authorizing another operation. See [relay recovery](chain.md#recover-registered-relay-writes).

## Relay every write

**A relayed call now needs a name and a store.** This is the one change that every
application with a relay must make.

**Without a relay, check one thing: the store you give `wallet.transfer`.** For a name it has no
journal of, `wallet.transfer` now reads a second key, `relay-<digest>`, to see whether a relayed
call was made under that name. Pass that read to your store like any other. A wrapper that throws
for a key it does not know makes every such transfer fail before it is signed, and one that always
answers "nothing" removes the check.

1. Replace `persistAttempt` and `resumeAttempt` in the relay configuration by one `store`
   with `load(key)`, `save(key, record)` and `claim(key)` (see [The store](chain.md#the-store)).
   The stores of this SDK are such stores; an `ApplicationStore` of your own needs its `claim`,
   which is optional without a relay. The application layer (`/app`) uses the store you already pass.
2. Give every relayed write a name: `operation` in the arguments of `createSlot` and
   `createSlotCommitReveal`, and as the last argument of every other method
   (`fundSlot(slotId, amount, {operation: row.id})`). Use the id of the work in your own
   records, and the same one for every retry.
3. After any failure, make the same call again under the same name. Remove code that
   decided by itself whether to pay again.
4. A call to `submit` of `createRegisteredRelaySubmitter` takes
   `{operation, label?, journal?}` in place of its label. The type `RelayIntent`, the
   argument of the old `resumeAttempt`, is gone; `RelayStore` describes the store.

Before you upgrade, let every relayed call of the old version end, and read each
`RelayAttempt` your own store still holds as undecided with `reconcileRelayAttempt`. The new
version does not look into your old records: a retry of such a call under a new name would be
a new operation.

Why: the SDK used to take two calls with the same target and calldata for one operation or
for two by guessing, and a retry could pay twice. See
[Name every relayed call](chain.md#name-every-relayed-call).

The rest are additions, or results that are reported differently without any new option:

- A request the relayer sent in a forwarder batch (`executeBatch`) is now confirmed. It
  used to end in `RelayOutcomeUnknownError` although it had executed.
- A request that executed in a batch and whose call reverted now throws
  `RelayExecutionRevertedError` and releases the signer. It used to be reported unknown
  ("Nonce consumed without a matching successful forward request"). Handle the new class
  where you handle `RelayOutcomeUnknownError`; it does not extend it.
- A request whose forwarder nonce another request of the same signer spent is now decided
  as superseded when the chain shows that other request: `reconcile()` and
  `reconcileRelayAttempt` return `{expired: false, superseded: {txHash}}` and release the
  signer, and `submit` throws `RelaySupersededError`. It used to stay
  `RelayOutcomeUnknownError` for good. Code that reads a reconciliation as "executed"
  whenever it is neither `expired` nor `reverted` must check `superseded` first: such a
  request never ran. A submitter that resumes a stored superseded request signs the same
  call again.
- Forwarded requests of one signer on one forwarder and chain are signed and sent one at a
  time within a process, also from separate submitters or write clients. Two calls that
  used to collide on one forwarder nonce now run one after the other.
- A request left undecided now holds its signer for the whole process, not only for the
  submitter that signed it. Another submitter or write client used to sign the same
  forwarder nonce again. Now the same operation returns the first request's result, or ends in
  `RelayOutcomeUnknownError` for it while it is undecided. Another operation ends in the new
  `RelaySignerBusyError` while the request can still run: nothing of that call was signed
  or sent, and `blocking` names the request and its deadline. Handle the new class where
  you handle `RelayOutcomeUnknownError`; it does not extend it, and there is no attempt to
  reconcile for it. With per-request `sponsorship` the signer is held from the
  voucher-intent request on, so a consent the user declines holds it until the signed
  request has expired (at most 300 s, plus `signTimeoutMs`).
- `createSlot` and `createSlotCommitReveal` through a relay save `slotId`, `salt` and
  `ruleSalt` under the operation's name before anything is signed, so a retry continues the
  same creation. A retry with newly generated values used to pay a second creation deposit.
- Some things change without a relay too. A creation whose `recovery.commitTx` is saved is no
  longer refused because too few keepers are active today: its draw was fixed when the commit ran. A
  prepared creation on a node that does not show the paid commitment yet ends in a retryable
  error; it used to say that the saved creation does not match. `lockKeyRotation` of the application layer reports a slot
  that is both locked and cancelled as `already-locked`; it used to throw `cancelled`. A hand-off step or a rotation lock that is confirmed and
  cannot be read back now ends in `not-confirmed`, which names the transaction, instead of the
  node's bare error. `redeemTsra` calls of one owner run one after the
  other across the write clients of a process, as `fundSlot` calls already did, so a wallet
  prompt that nobody answers holds the next one. `wallet.transfer` reads a second key,
  `relay-<digest>`, for a name it has no record of: a store must answer an unknown key
  with nothing and not throw. `TasraWriteClient` has new methods and `reconcileRelay()`
  returns a wider type, so a hand-written stand-in for it needs them to compile.
- A stored attempt is checked before it is trusted: its shape, its chain, its `id` as the
  digest of its request, and its sender's signature. `reconcileRelayAttempt` also asks a
  contract of the deployment whether it trusts the record's forwarder, so its chain reader
  must be made from the deployment's address book. A record that was edited, or that
  nobody signed, is refused with an error.
- A request that executed is proven at any age. The forwarder's log is looked for in the
  blocks of the request's own lifetime, up to its deadline, whatever the age of the
  record. It used to read `unresolvable` once the head was more than 10,000 blocks past
  `fromBlock`. A nonce spent in a block past the deadline reads `superseded`. A log that
  was not found still decides nothing.
- `wallet.transfer` refuses a name that a relayed call has taken and that is not yet
  recorded as done, also when nothing was signed for that call yet. Make the relayed call again under that name to complete it.
- `redeemTsra` holds its approve and its redeem together: a second `redeemTsra`,
  `fundSlot` or creation deposit of the same owner for the same spender waits for it.
- A closed relay session requests nothing more, and a status refresh that was given up
  counts from its end towards the ten seconds between two refreshes.

With a relay session, and for a raw call without per-request sponsorship, a submitter now
authenticates a provider and holds a usable voucher before it asks the wallet to sign. A
failure there is a plain error and leaves nothing signed or stored; it used to come after
the signature. Per-request sponsorship and a forwarded call without a session keep their
order.

With a relay configured, the write client now forwards `cancelSlot`, `setRulePolicy` and
the redeem of `redeemTsra`. They used to be sent by the wallet, which therefore needed the
native coin for them. A relayer that does not sponsor one of these calls now fails it with
an error that names the relay; nothing is sent from the wallet in its place. An
application that wants the wallet to send them configures no relay on that write client.

The write client and the application layer relay more, and only when asked to:

- `relay.raw` on the write client's relay configuration turns the TSRA approve of
  `fundSlot`, `redeemTsra` and the slot creation deposit into a relayed permit. Without
  `raw` those approvals are sent by the wallet as before. `RelayConfig` is now an interface
  that extends `RegisteredRelayConfig`; code that named either type keeps compiling.
  The signed permits are kept in the same `store`. With `raw`
  an allowance that already covers the amount is used and no permit is signed, and the
  forwarded call is asked where it stands before its allowance is signed.
- `setApprovalPolicy`, the application-level `lockKeyRotation`, `createPreparedSlot`,
  `createApplicationSlot` and `tasra.slots.create` accept `relay`. Without it they send from
  the wallet as before. A relayed named transaction is journalled under the same key as a
  direct one, with the relayer's receipt in the new optional `relay` member of
  `WalletTransactionJournal`.

`RelayReceipt` gains `blockNumber`, `blockHash` and `finality`; `RelayReconciliation` gains
`reverted` and `superseded`. An application that runs several processes for one signer
reads [Several processes for one signer](chain.md#several-processes-for-one-signer). See [relay recovery](chain.md#recover-registered-relay-writes),
[raw calls](chain.md#relay-a-raw-call) and [relay sessions](chain.md#relay-sessions).

## Validate your application

1. Install the [latest SDK from npm](installation.md) and keep
   its exact version and integrity in your application's lockfile.
2. Typecheck and build your application in its actual Node or browser environment.
   The application API needs only `@t3foundry/tasra-sdk` at runtime; provide browser WebCrypto.
   Install `viem` directly only if your own code intentionally imports its adapters.
3. Exercise the migrated operation on a compatible development deployment with
   newly issued development credentials. Include a refused holder, wrong operation
   binding and a malformed result where the operation supports them.
4. Check restart and retry behavior. An ambiguous network error is not proof that a
   write failed; retain transaction hashes, creation journals and approval request IDs.
5. Compare application-visible results with your existing flow before changing
   production traffic. Build success alone does not establish network compatibility.

Never copy demo issuer keys, holder credentials or recovery journals into production.
See [security guidance](../SECURITY.md) and [errors and retries](errors.md).
