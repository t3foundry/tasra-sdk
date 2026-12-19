# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this package follows
semantic versioning with one pre-1.0 caveat: a minor bump may change the API, a patch
never does.

## [Unreleased]

### Security

- **`submitOauthResponse` no longer follows a DPoP nonce challenge by default.** A `401`
  `use_dpop_nonce` reply is now refused as a `protocol` `VerifierAgentSessionError` and no second
  proof is minted. Following it let the agent choose the nonce the access token is bound to, and
  so steer a one-shot token to another operation. `followNonceChallenge: true` restores the old
  behaviour. An agent that already returned the session's nonce at creation never challenges, so
  callers that pass that nonce see no change.
- New `registeredOauthAuthorization` (`/app`): a checked one-shot OAuth `OperationAuthorizer`.
  Before the credential source is asked for a token, or any proof is sent, it checks the agent's
  reply (DPoP target, audience), the session's draw against the chain (`drawReader`), and the
  nonce against a local derivation from this operation's request hash. It presents only that
  nonce, refuses challenges, and reports the request hash through `onRequestId` before signing.
- `createOauthSession` and `submitOauthResponse` are deprecated for application use: they do not
  verify the agent's nonce or DPoP target. Use `registeredOauthAuthorization` or
  `openOauthDecryptSession`.

### Added

- **Relay everything an application sends (`/chain`, `/committee`).** No application account
  needs the native coin, and no operation runs twice.
  - **BREAKING: a relayed call needs a name and a store.** Every write that goes through a
    relay takes `operation`, your own id of it, and the relay configuration takes a
    `store` (`load`, `save`, `claim`) in place of `persistAttempt` and `resumeAttempt`. The same name is
    the same operation and runs once, also after a restart, a lost answer or a failed
    retry; a new name is a new operation. A name used for another call is refused with the new
    `RelayOperationConflictError`. Without a name or a store nothing is signed. Two equal
    calls used to be told apart by guessing, and a retry could pay twice. `submit` of
    `createRegisteredRelaySubmitter` takes `{operation, step?, label?, journal?, context?}`
    in place of its label. Nothing changes for a write client without a relay, which refuses
    a name. See `docs/consumer-migrations.md`.
  - **A signed request is saved and read back before it is sent.** A store that does not
    return what it was given is refused with nothing sent. The result is saved once the
    request ran, with the transaction of its allowance. A call that fails ends only when no
    `save` of it is running any more, so a write cannot land after the application released
    the lock its processes share: give `save` a time limit.
  - **A store that returns nothing for a record it holds cannot cause a second payment.** The
    SDK claims a name in the store before it signs for it, and refuses when the key exists.
    The stores of this SDK have `claim`; a store of your own must have it when there is a relay.
    `load` must reject when it cannot read. The file store now reads a claim whose process
    ended before it was written as `{claimed: true}` and no longer fails on it.
  - `wallet.transfer` reads a second key, `relay-<digest>`, for a name it has no journal of,
    also without a relay: a store wrapper must pass that read on. See `docs/consumer-migrations.md`.
  - **A slot creation keeps its ids.** `createSlot` and `createSlotCommitReveal` through a
    relay save `slotId`, `salt` and `ruleSalt` under the operation's name before anything is
    signed: a retry pays no second deposit and does not lose the `ruleSalt`. A reveal that
    was signed is resumed without asking the accountants for a seed again.
  - `createRawRelaySubmitter`: the relayer's raw route (`POST /v1/relay/raw`) for calls whose
    calldata carries its own authorisation. The signed `RelayRawAttempt` is persisted before the
    first POST; the caller supplies the outcome proof (`executed` / `void` / `undecided`);
    identical bytes are re-sent to the same provider after a busy refusal; a second provider is
    contacted only for a call declared `replaySafe`; an unproven outcome throws
    `RelayRawOutcomeUnknownError` with the attempt and fences the signer. `relayEnvelopeHash`,
    `relayEnvelopeDigest` and `relayRawRequestId` match the network's encoders.
  - `signPermitRelayCall` and `permitOutcomeProof`: an EIP-2612 `permit` for `TasraToken` (or
    another token, by passing its domain) on the raw route, proven from the owner's nonce and
    the allowance read at one block. The proof always ends: a spent nonce with another
    allowance is decided from the token's own `Approval` log of the permitted amount in the
    blocks of the permit's lifetime, whatever the age of the record (`executed`, whoever
    submitted the permit and through whatever contract), and reads `void` when no such log
    was found or that lifetime is longer than 10,000 blocks (the detail says which). For a permit, `void`
    means that it can no longer take effect, not that it never ran; it releases the signer
    for a new permit.
  - Everything that can fail without sending now happens before the wallet is asked. With a
    relay session (both submitters), and for a raw call without per-request sponsorship, the
    first usable provider is authenticated and a usable voucher is in hand before the request
    is signed; a failure there is a plain error with nothing signed, stored or sent, and the
    signed deadline is taken afterwards. Per-request sponsorship and a forwarded call without
    a session keep their order. A raw submitter offers the step on its own as `ready()`, and
    hands what it established to the one submission that follows within fifteen minutes:
    nothing `ready()` checked is checked again after a permit was signed in between.
  - `createRelaySession`: one credential presentation sponsors many requests
    of several submitters. One presentation is in flight at a time; the session key (Ed25519 by
    default, P-256 supported) stays in memory; status attestations are refreshed while requests
    flow. When the voucher lapses, a refresh is refused or the relayer refuses the voucher, the
    session presents again and the same signed request is sent under the new voucher; a second
    voucher refusal of one request is a refusal. `session` is a new option of both submitters.
    The session renews ahead of its end: a refresh or a presentation that is due runs in the
    background, one at a time, while requests keep being sent under the voucher in hand. A
    request waits only when no usable voucher is left. After `close()` nothing is requested,
    whatever was waiting. The holder is asked once at a time: while the promise an earlier
    `authorize` returned is open, no second one starts, also when the request that started it
    has given up.
  - **The write client relays its token approvals as permits.** `relay.raw`
    (`{sponsorship?}`) on the write client's relay configuration makes
    `fundSlot`, `redeemTsra` and the slot creation deposit of `createSlotCommitReveal` sign a
    permit for the same exact amount, relay it on the raw route and forward the call that
    spends it. The permit and the following call share the approvals, transport, limits and
    relay session of the one configuration. When a permit cannot be relayed the call fails
    with a `TasraError`; a direct approve is never sent in its place. Without `raw` nothing
    changes. New on the write client: `pendingRawRelayAttempt()` and `reconcileRawRelay()`.
    `RelayConfig` is now an interface extending `RegisteredRelayConfig`.
  - **A relayed permit is settled from its stored record.** The signed
    request is kept with its permit (`RelayPermitRecord`) in the relay's `store`, one record
    for each owner and token. Every call that
    can need a permit first reads that record's outcome from the chain, before the permit
    nonce is read and before the wallet is asked, also after a restart and in another write
    client: `executed` or `void` goes on, `undecided` ends in
    `RelayRawOutcomeUnknownError` with nothing signed. A record is validated first (shape,
    chain, token, owner, calldata, signature). The signature is checked against the
    token's own `DOMAIN_SEPARATOR()`, read from the chain, so a record of any EIP-2612
    token is judged under that token's domain. `createPreparedSlot`,
    `createApplicationSlot` and `tasra.slots.create` therefore settle a stored permit by
    being called again. New `reconcileRelayedPermit(chain, record)` reads the same outcome
    without a write client.
  - **One at a time, per process.** Permits of one owner on one token and chain are signed
    and relayed one after the other across write clients. A permit, or the direct approve,
    and the call that spends it run as one section for one owner and spender (`fundSlot`,
    `redeemTsra`, the creation deposit), so a second permit cannot overwrite an allowance
    that is still to be spent. Forwarded requests of one signer on one forwarder and chain
    are signed and sent one at a time across submitters. The permit signature has a limit:
    `relay.signTimeoutMs` when set, else the permit's remaining lifetime. Several
    processes for one signer need one store and one lock (see `docs/chain.md`).
  - **A permit that took effect through another contract no longer fails the call.** When
    the proof reads `executed` the spending call goes ahead; `approveTx` is the relayer's
    proven transaction, else the transaction of the token's approval log since the permit
    was signed. The call stops with the retryable error only when that history holds no
    such log.
  - **A forwarder nonce that another request spent is decided.** When the transaction that
    spent the nonce is a call to the forwarder carrying a request of the same signer, valid
    at that nonce, its EIP-712 digest is compared with the stored request's id. Equal: the
    request ran (executed or reverted), also under different signature bytes. Different:
    the request is superseded, it never ran and never can. `reconcile()` and
    `reconcileRelayAttempt` return `superseded: {txHash}` and release the signer;
    `submit` throws the new `RelaySupersededError`; a resumed superseded request is signed
    again. Everything else stays unknown. `reconcileRelay()` on the write client now
    returns the `RelayReconciliation`.
  - **An undecided request holds its signer for the whole process.** From the moment before
    the first endpoint receives a signed forward request (the voucher-intent request of a
    per-request sponsorship included) until the chain decides it, no submitter or write
    client of the process signs another request of that signer on that forwarder and chain.
    Another submitter used to sign the same nonce again. The same operation returns its
    receipt, is signed anew when its request had no effect and can have none (expired,
    superseded, or reverted in a batch), or ends in `RelayOutcomeUnknownError`. Another
    operation goes on once the request is decided, and until then ends in the new
    `RelaySignerBusyError` (`blocking: {id, deadline}`): nothing of that call was signed or
    sent. An operation with an undecided request of its own ends in
    `RelayOutcomeUnknownError` and never in `RelaySignerBusyError`. Processes do not share the
    hold; see `docs/chain.md`.
  - **A relayed receipt is read once.** The write client used to ask the node again for the
    receipt the submitter had already verified, and a read that failed there ended the call in
    a plain error although it had run. `fundSlot` now also returns the relay receipt of its own
    call when the client relays another one meanwhile.
  - **A retry is not judged by the state after its own success.** A hand-off, an amendment
    step or a rotation lock that ran is returned when it is called again, also when the slot
    has changed since.
  - Two forward requests signed by one process never share a digest, so a node that is one
    block behind cannot make a new operation read as the previous one.
  - A hand-off or rotation lock that is confirmed and cannot be read back ends in
    `not-confirmed` naming the transaction, instead of the node's bare error.
  - **A refused step is not journalled.** `submit` takes an optional `journal` callback, run
    once the signer is known to be free. Slot creation and `setVerifierPolicy` record
    `submitting` there, so a call refused for another request leaves no step to remove.
  - **Without a relay**, `redeemTsra` calls of one owner now run one after the other across
    the write clients of a process, as `fundSlot` calls already did. `wallet.transfer` also
    reads the relay record of a name it has no journal of.
  - **The forwarded call is asked first, then its allowance is signed.** `fundSlot`,
    `redeemTsra` and the creation deposit ask where the call that will spend the allowance
    stands before a permit or an approve. A call that already executed returns its result, a
    call that cannot go on ends there, and in both cases nothing is signed. With `relay.raw`
    an allowance that already covers the amount is used. New `standing(to, data, {operation})` on
    the registered submitter (`RelayCallStanding`) answers the same question and signs and
    sends nothing.
  - **A stored attempt is decided at any age.** The forwarder's log is looked for in the blocks of the
    request's own lifetime instead of the 10,000 blocks before the head, so an executed
    request is proven however old it is. A nonce spent in a block past the deadline reads
    `superseded`. A log that was not found never reads as "did not run".
  - **A stored attempt is checked where it enters.** `reconcileRelayAttempt` and a submitter
    that resumes a record check its shape, chain, id and sender's signature;
    `reconcileRelayAttempt` also asks a contract of the deployment whether it trusts the
    record's forwarder, and refuses a reader that names no such contract. A record nobody
    signed used to read as executed when the contract it named logged so.
  - **A store that does not answer releases the queue.** Every store callback awaited inside
    a process-wide queue is bounded by the relay limit, and so is the session key's signature. A store
    write that outlives its call ends before the same operation is read again.
  - **A forwarder batch is read under three rules.** A batch passes over an expired,
    untrusted or wrongly numbered entry without a log, and a request executed from inside
    another entry's call logs before that entry. A batch therefore decides a request
    (executed, reverted or superseded) only when every execution log is explained by
    exactly one entry in the batch's order, every entry of the signer paired with one of
    its nonces up to this one could run in that block (not expired, and its target
    answers `isTrustedForwarder(forwarder)` with `true` at that block), and no log of the
    signer at a lower nonce follows the log of this nonce. Anything else stays unknown.
  - **`cancelSlot`, `setRulePolicy` and the redeem of `redeemTsra` are forwarded when a relay
    is configured.** They were sent by the wallet even with a relay, although the contracts
    read the caller from the forwarded request and the relayer's policy lists them. A relay
    that refuses one of them now fails the call and names the relay; the wallet does not send
    it instead. Without a relay nothing changes.
  - **The application layer relays.** `setApprovalPolicy`, `lockKeyRotation` (`/app`),
    `createPreparedSlot`, `createApplicationSlot` and `tasra.slots.create` (also as a
    `TasraClient` option) accept `relay`. A relayed named transaction is journalled under the
    same key as a direct one; `WalletTransactionJournal` gains the optional `relay` receipt.
    `wallet.transfer` refuses a name whose relayed call is signed and not yet recorded.
  - `RegisteredRelayConfig.signTimeoutMs` and `signer`: a separate limit for the wallet
    signature with the relay clock stopped, a signed deadline that leaves 300 s to relay after
    it, and an abortable signer. Without one, a signature may still be produced after `submit`
    has failed at the limit; it is never sent.
  - `RegisteredRelayConfig.finality` and `reconcileRelayAttempt(..., {finality})`: read the
    outcome at `safe` or `finalized`. A request mined in a newer block is reported neither
    executed nor expired. `RelayReceipt` now names the block number, block hash and tag read.
  - The guarded transports admit three more requests and nothing else: the relayer's
    `POST /v1/relay/raw` and `POST /v1/relay/voucher-session-intent`, and the verifier-agent's
    `POST /v1/sessions/<id>/status-refresh` with the session's poll secret and a proof body
    (`statusRefreshRequest` on the Node and browser agent transports).
    `refreshStatusViaAgentTransport` (`/committee`) refreshes status through that guard.
    It takes the authenticated agent session in place of an agent URL, a session id and a
    poll secret: the proof and the secret go to the provider the SDK authenticated for
    that session, after the same check of its live registration a poll makes. Only the
    session object the SDK returned is accepted, never a copy or a look-alike.

- **Issuer revocation lists (`tasra.statusLists`, `/app`; primitives in `/oid4vp`).** A
  production-posture network such as Fuji refuses every credential without a revocation
  `credentialStatus`, and `credentials.issue` could not add one. `statusLists.open({issuer, url,
  store})` keeps a durable index ledger (allocate never reuses an index; revoke/unrevoke; `sign`
  emits a StatusList2021 VC-JWT with a strictly increasing `iat`). The issuer serves the signed
  list at its own HTTPS `url`; the network fetches it but does not host it.
  `credentials.issue({..., status})` writes the entry as a plain, always-disclosed claim; `status`
  is optional and omitting it changes nothing. The tutorials reuse one issuer and its ledger from
  `.tasra/issuer`; with `TASRA_STATUS_LIST_URL` set they issue every credential with a status and
  write the signed list for the issuer to serve.

- Owner-signature builders for decryption and identity-key extraction (`/committee`). A slot
  with a registered owner key refuses these requests without the owner's Ed25519 signature,
  which callers previously had to assemble themselves. `decryptUserSignaturePayload` returns the
  exact `keykeeper:user-sig:decrypt:v1` bytes a keeper verifies (slot, ciphertext fingerprint
  from `decryptUserSignatureFingerprint`, and the `x-request-id`), and
  `ibeExtractUserSignatureMarker` returns `keccak256("keykeeper:ibe-extract:v1" ‖ identity)`.
  `signDecryptUserRequest` and `signIbeExtractUserRequest` sign them with a secret key, like
  `signUserRequest` for signing. New `ownerSigner` option on `collectSealedPartials`,
  `decryptWithCommitteePartials`, `committeeDecryptRequest`, `requestIbeExtractionPartials`,
  `extractIdentityStrict`, `ibeExtractRequest` and `ibeDecryptRequest`: it is called once with
  those bytes, and the signature is sent to every keeper. Without a `requestId`, a KEM
  decryption with `ownerSigner` generates one. `committeeDecryptRequest` also accepts
  `requestId`. `userSignature` works as before; passing both is refused. New constants and the
  `OwnerSigner` type.
- Presentation delegation builder (`/oid4vp`). `presentationDelegationTypedData` returns the
  EIP-712 typed data, wire form and signing digest of the creator-signed
  `PresentationDelegation` that lets a delegate key sign operations, as the verifiers check it:
  domain `Keykeeper Presentation` v1 with the chain id and KeyRegistry, fields
  `chainId, slotIds, delegate, actions, exp, nonce`. It refuses an expiry more than 30 days
  ahead, and scope lists outside 1-64 slots or 1-8 actions. `signPresentationDelegation` has the
  creator's wallet sign it, checks that the signature recovers to the creator (skipped for an
  ERC-1271 creator with `creatorIsContract`), and returns the `delegation` value that
  `openVerifierAgentSession` takes. New `PRESENTATION_DELEGATION_TYPES`,
  `PRESENTATION_DELEGATION_TYPE`, `PRESENTATION_DELEGATION_MAX_SECS` and types.
- `writer.slotCreationDeposit()` (`/chain`): the TSRA deposit a commit-reveal creation pays now (0 when
  none). It is credited to the new slot's Settlement balance on reveal. `SlotCreationDepositError`
  (`/chain`) is raised before anything is sent when the creator holds too little TSRA. The vendored
  `keyRegistryAbi` gains the deposit reads, events and errors (`slotCreationDeposit`,
  `depositSettlement`, `commitDeposit`, `sweepExpiredCommit`, `CommitDepositPaid`/`Credited`/`Forfeited`,
  `DepositTransferFailed`, …), so these reverts and logs decode by name.
- `openOauthDecryptSession` (`/app`): the `openDecryptSession` flow for users who sign in with
  an OAuth identity provider. The config takes `credential({platformAudience, dpopHtu, nonce})`,
  returning a DPoP-bound access token and its signer, instead of `present`; the request and the
  returned session are the same. Before a token is asked for or a proof is sent, the session is
  checked against the slot's verifier draw as read from the chain and against a locally derived
  nonce for the session key. A session cannot outlive its access token; `presentAgainOnEnd`
  asks `credential` for a fresh token. New types: `OauthDecryptSessionConfig`,
  `OauthCredential`, `OauthCredentialRequest`, `DecryptSessionCommonConfig`.
- `/chain`: `createRegisteredAgentClient(...).createOauthSession`, `openRegisteredOauthSession`,
  `assertAnchoredOauthSession`, `submitRegisteredOauthResponse` and the
  `RegisteredOauthAgentSession` / `RegisteredVerifierAgentOauthSession` types: OAuth sessions at
  an approved registered verifier-agent.
- `RouteRetiredError` (`TasraHttpError` subclass, `code: 'route-retired'`, `route`,
  `replacement`) and `isRouteRetired`, from the root entry point. Raised by `nodeApi.metering`
  (`GET /v1/metering/:id`) when the keeper answers an unrouted (empty-bodied) 404 because it does
  not keep the operator-only `metering_bearer_route`; `replacement` names
  `GET /v1/metering/:id/signed`. Previously a plain `TasraHttpError`. `isAuthDenied` is false for
  it, and it is not retryable.
- `submitOauthResponse` (`/verifier-agent`) accepts `fetchImpl`, and
  `followNonceChallenge: false` to refuse a DPoP nonce challenge instead of re-minting the proof.
- `/chain`: `readCreatorMeteringStatements` and `readCreatorAuditRecords` let a slot's current
  creator, or a key it delegated `read-metering` / `read-audit` to, read one page of the slot's
  metering statements or audit records from an assigned keeper
  (`POST /v1/metering/:id/statements/by-creator` and `POST /v1/audit/:id/by-creator`). Each page
  is signed by the creator for one keeper and is single-use. The keeper's page signature and
  every window statement are verified against the keeper key registered in NodeRegistry. Also
  exported: `verifyMeteringStatement`, `verifyCreatorStatementPage`, `verifyCreatorAuditPage`,
  `creatorReadRequestBytes`, `creatorReadRequestDigest`, `creatorReadTypedData`,
  `creatorIdentityRef`, the domain and action constants, and `CreatorReadError`. See
  [Check metered spend](docs/funding.md#check-metered-spend).
- Agent skills (`@t3foundry/tasra-skills`): two new skills.
  - `tasra-sessions-and-delegation` covers who may open a decrypt session. Any key may sign the
    operation, and the slot's rule decides. It also covers open versus creator-delegated requests,
    how a `PresentationDelegation` is sent and checked (a delegation that is sent must verify),
    per-signer quotas, and the phishing risk of open sessions.
  - `tasra-ibe-extraction` covers encrypting to an identity, identity-scope rules, extraction
    versus decryption, `ibe-extract` approval bundles and extraction receipts.

  Both are listed in `bundle.json` and the bundle README, and the skills-bundle test type-checks
  their code blocks. The SDK API is unchanged.
- `/chain`: `rotateKey(slotId, reason, {expectedEpoch})` sends `KeyRegistry.rotateKeyAtEpoch`, so
  a retried or late rotation cannot rotate the next epoch. Once the slot has left that epoch the
  call throws the new `StaleEpochError` (`code` `stale-epoch`, not retryable) with
  `expectedEpoch` and `currentEpoch`, before signing when the read already shows it. Without
  `expectedEpoch`, `rotateKey` is unchanged. New type: `RotateKeyOptions`.
- Documentation: "Operator operations" in the capability catalogue lists the network writes the
  SDK deliberately does not wrap (`sweepExpiredCommit`, `challengeBatch`, `claimCumulative`,
  `claimCumulativeMany`), with their intended caller and the network tool that sends them.

### Removed

**Breaking.** Current networks do not serve the bearer-JWT routes these exports used, and both
network services refuse to start outside production posture, so they could only fail. Keepers
refuse `POST /v1/shards/key` (and `/v1/decrypt`, `/v1/shards/decrypt`) with a named 403, and
refuse `POST /v1/sign`, `/v1/shards/sign/{commit,partial}` and `/v1/sign/eoa-digest` under the
mandatory `committee_auth_only` policy. Verifiers do not register `/v1/verify-vp-jwt`,
`/v1/verify` or `/v1/renewals{,/redeem,/revoke}`.

- Managed JWT client (root): `createTasraClient`, `TasraClient`, `TasraClientConfig`, `Session`,
  `SessionAuth`, `VpJwtAuth`, `HolderProofAuth`, `OpenSessionOpts`, `SignOpts`. Use
  `openDecryptSession` + `decryptInSession`, `tasra.slots` and `tasra.credentials.authorize`
  (`/app`). `TasraClient` from `/app` is unaffected.
- Slot-driven JWT client (`/chain`): `createTasraSlotClient`, `TasraSlotClient`,
  `TasraSlotClientConfig`, `ResolvedEndpoints`. Use `createCommitteeSlotClient` (`/chain`) or
  the `/app` client.
- `fetchAndAssembleKey`: use `openDecryptSession` + `decryptInSession` (`/app`) or
  `decryptWithCommitteePartials`.
- `signCustody`, `signWithShardDelivery`, `SignCustodyOpts`, `ShardSignOpts`: use
  `tasra.slots.frost(slotId).sign` (`/app`) or `committeeSign` (`/committee`).
- The JWT-bearer `signEoaDigest` and `EoaSignOpts` (root): use `tasra.slots.ecdsa(slotId)` /
  `tasra.wallets.fromSlot` (`/app`) or `committeeSignEoaDigest` (`/committee`).
  `EoaSignature`, `ethSignatureV` and `addressFromEoaPubkey` remain.
- `verifyVpJwt`, `verifyPresentation`, `createRenewal`, `redeemRenewalToken`, `revokeRenewal`,
  `RenewalGrant`: use the verifier-agent flow (`tasra.credentials.authorize`,
  `registeredWalletAuthorization`, `openDecryptSession`). `redeemCredential`,
  `issueAdminCredential`, `revokeSlotUser` and the JWT inspection helpers remain.
- `decryptCustody`, `decryptWithShardDelivery`, `DecryptCustodyOpts`, `ShardDecryptOpts` (they
  already refused locally): use `openDecryptSession` + `decryptInSession` (`/app`) or
  `decryptWithCommitteePartials`. `BlsPeer` remains.
- `SlotRotatedError`: only the removed `Session.decrypt` raised it. A decrypt pinned to a
  rotated slot's old epoch answers HTTP 410 as a `TasraHttpError`.
- `examples/ethers-signer.ts`, `examples/viem-account.ts` (and `npm run example:ethers` /
  `example:viem`): use `toViemAccount` (`/app`) for viem. There is no replacement ethers
  `Signer` adapter; an ethers project can wrap `committeeSignEoaDigest`. `docs/signing.md`
  documents the viem adapter instead of the JWT adapters.
- `examples/personal-vault.ts` and the exportable personal-vault guide sections: the SDK has no
  call that assembles a slot key.

### Changed

- **A forwarded request inside a forwarder batch is now confirmed.** With relayer batching on,
  the transaction is `executeBatch(...)` and a successful request used to end in
  `RelayOutcomeUnknownError`. The check is as strict as for `execute`: the transaction is to the
  pinned forwarder, carries this exact signed request, and its execution logs read as that
  batch and no other way. A request that executed in a batch and whose call reverted now throws
  the new `RelayExecutionRevertedError` and releases the signer (the forwarder nonce is spent);
  it used to be reported unknown. `RelayReconciliation` gains `reverted`.

- `DecryptSessionConfig` now extends `DecryptSessionCommonConfig`; its members are unchanged.
- `awaitRegisteredVerifierAgentResult` accepts any session with `sessionId`, `requestHash` and
  `poll` (previously a full `RegisteredVerifierAgentSession`).
- **`settlementAbi` (`/chain`) is regenerated for Settlement version 9.** Every window is
  settled in a cumulative batch (version 8), first under the group key and then by committees
  that name their signers, with a claim delay and batch challenges (version 9). Per-slot
  settlement is gone, and with it `settleBls`, `settleBlsRoot`, `settleAgg`, `settleDigest`,
  `settleRootDigest`, `claim`, `claimed`, `claimRoot`, `claimPool`, `claimPoolSettledAt`,
  `claimConsolidated`, `claimConsolidatedMany`, `consolidatedClaimed`, `consolidatedDigest`,
  `consolidatedPool`, `consolidatedSweepFloor`, `startConsolidatedSweepClock`,
  `sweepClaimPool`, `sweepConsolidatedPool`, `aggQuorum`, `setAggQuorum` and
  `MAX_RECIPIENTS`; `settleConsolidated` now takes a batch header and its covered windows.
  Code that names one of these through `settlementAbi` no longer type-checks. New entries
  include `claimCumulative`, `claimCumulativeMany`, `settleCommittee`, `registerRotation`,
  `challengeBatch`, `batchMeta`, `chainState`, `pricing` / `setPricing`, `statementWindowAt`,
  and the events `WindowSettled`, `PricedWindowSettled`, `CumulativeBatchSettled`,
  `CommitteeBatchSettled`, `CumulativeClaimed`, `CommitteeRegistered`, `RotationRegistered`
  and `BatchChallenged` / `BatchChallengeUpholdPending` / `BatchChallengeUpheld` /
  `BatchChallengeVetoed` / `BatchChallengeRejected`. The calls the SDK makes (`balanceOf`,
  `lastNonce`, `operationsSettled`, `revenueSplit`, `totalHeld`, `fund`) keep their selectors
  and types, so `settlement.*` and slot funding work unchanged against versions 7, 8 and 9.
- `settlementAbi` ends with the events Settlement 0.5.0 (version 7) emitted that version 9 no
  longer does, as decode-only history: `BundleSettled`, `BundleRootSettled`, `Settled`,
  `Claimed`, `ConsolidatedSettled`, `ConsolidatedClaimed`, `SettlementWindow`,
  `OperationsSettled`, `AggSettled`, `AggQuorumChanged`, `ClaimPoolSwept`,
  `ConsolidatedPoolSwept` and `ConsolidatedSweepClockStarted`. A network upgraded in place
  (Fuji) keeps those logs, and `decodeContractLogs` / `getLogsWindowed` still decode them. No
  0.5.0 function is kept.
- **Public ABI export changed.** `keyRegistryAbi` (and so `CONTRACT_ABIS`) is refreshed from the
  network KeyRegistry artifact. `describeRevert` now names KeyRegistry and committee-draw reverts
  such as `KeeperTagRequired()`, `DrawVetoed(…)`, `IneligibleOperator(…)`, `StaleDrawFreeze(…)`,
  `FutureDrawBlock(…)` and `CommitNotExpired(…)`, which reached callers as an unknown reason.
  `settlementAbi` is unchanged here.
  - Removed from `keyRegistryAbi`: `BPS_DENOMINATOR`, `MAX_DUAL_APPROVERS`, `PK_ATTEST_DOMAIN`,
    `RESHARE_ATTEST_DOMAIN`, `ROTATE_ATTEST_DOMAIN`, `RULE_ATTEST_DOMAIN` and the
    `ECDSAInvalidSignature*` errors (still named by `describeRevert` through `tasraTokenAbi`).
    `renounceOwnership` is now `pure`.
  - `keyRegistryAbi`'s `slotCommits` now returns six values (adding `frozenAt` and `path`). A
    registry from before reveal paths still returns four, which this six-output form cannot
    decode; read only the first four words with your own four-output fragment when both
    generations must work. The SDK's own reads already do.

### Fixed

- **A request deadline could be lost on Node 22.12.** A timeout combined with another signal was
  not kept alive, so after a garbage collection it never fired and the call waited for ever. It
  affected status refreshes, slot creation, slot seeds, verifier snapshots, dual-control signing
  and the browser transport; Node 22.21 and 24 were not affected. Every combined signal in the
  SDK now keeps its sources.

- Documentation: the generated API reference now names the published package in every import
  (`@t3foundry/tasra-sdk/chain`, not `tasra-sdk/chain`), and the reference index no longer
  describes the browser transports as being for paid flows. The committee `decrypt` example in
  the chain guide now passes the required `recipient`, `binding`, `ciphertextEpoch`,
  `verifyingShares` and `threshold`. The ethers and viem adapter imports in the signing guide
  carry the `.js` extension that NodeNext requires. The error-handling snippets (and the
  `tasra-handle-errors` skill reference) are self-contained functions with their imports. The
  documentation check now fails on any SDK import specifier that the package does not export.
- Slot creation on a network that charges a slot creation deposit (AR-15). The registry's commit
  pulls the deposit from the creator with `transferFrom`, and the SDK never approved it, so every
  `createSlotCommitReveal` (and so `createPreparedSlot` and `slots.create`) reverted once the
  deposit was nonzero. Creation now reads `KeyRegistry.slotCreationDeposit()` and, when the
  creator's allowance falls short, approves the token the registry pulls (`NodeRegistry.token()`)
  before the commit. The approval goes out under the creator's own key, never through a relay,
  because TasraToken is not ERC-2771-aware. Approval and commit are serialized per owner, so
  concurrent creations cannot consume each other's allowance. A resumed creation with a saved
  commit pays nothing again, and a registry from before deposits is treated as charging none.
  The result carries `depositApproveTx` when an approval was sent.
- Sponsored relay writes: the relay deadline (`RegisteredRelayConfig.timeoutMs`, at most 120 s)
  no longer runs while `sponsorship.authorize` asks the user and completes the voucher session.
  The clock stops for that step and the full deadline restarts once the voucher is in, so the
  forwarded call is watched for the whole budget. Before, a slow approval used up the budget and
  a call that then mined was reported as `RelayOutcomeUnknownError` ("No verified chain result
  before the relay deadline"). Authorization is now bounded by the signed forward request
  instead: its `signal` aborts 60 s before the request's own deadline, which leaves time to
  forward and verify it, and nothing is forwarded after that.
- Agent skills (`@t3foundry/tasra-skills`): every `SKILL.md` frontmatter is valid YAML again
  (`metadata.package` is quoted; a plain scalar cannot start with `@`). The bundle README links
  to `skills/<name>/SKILL.md`, no longer claims the SDK package ships the skills (install them
  with `npx @t3foundry/tasra-skills`), and `bundle.json` reports the package version. Code
  blocks use real exports: the `tasra-encryption` example uses `TasraClient` and the recipient-bound
  decrypt path, its reference replaces misspelled or nonexistent APIs and documents that
  `decryptCustody`/`decryptWithShardDelivery` are retired in favour of
  `decryptWithCommitteePartials`, and the committee-path `kk.decrypt` example passes the
  required recipient, binding, epoch, verifying shares and threshold. The skills now describe
  dual-control IBE extraction (operation approval bundles) and `SlotBalanceError` (HTTP 402).
  A new hermetic test (`test/specs/skills-bundle.test.ts`) parses the frontmatter, resolves links
  and type-checks every TypeScript block against the SDK's public entry points.
- `docs/application-api.md` and `docs/native-approvals.md` no longer say multi-approver IBE is
  unsupported: native FROST approval requests cover FROST signing, and dual-control IBE
  extraction uses an approval bundle (`dualControl`, kind `ibe-extract`).

## [0.5.0] — 2026-11-24

**Prepaid billing is removed.** Every operation is metered: the slot owner funds the slot
(`fundSlot`), an operation is authorized with a credential at the verifier-agent and sent to
the keepers, and the network settles recorded usage later. The SDK has no payment code or API.
0.4.0, which carried the prepaid protocol, was withdrawn; its number is not reused. This entry
lists what changed after 0.4.0; the withdrawn entry below is kept as history.

### Migrating from the prepaid API

- `paidOperation`, `paidFinalSign`, `paidPolicyOperation`, `drivePaidSession`: authorize with
  `registeredWalletAuthorization` (an approved registered agent) or `credentialAuthorization`,
  and call the slot method: `slots.frost(id).sign`, `slots.ecdsa(id).signDigest` /
  `signIntent`, `slots.p256(id)`, `slots.bls(id).decrypt` / `decryptForIdentity` /
  `extractIdentityKey`. Drop `payment`, `random`, `execution` and `approveExecution` from every
  call. There is no journal to resume, reconcile, recover or abandon.
- `paidSessionDecrypt`, `prepareAllowances` and the allowance lanes: `openDecryptSession` once,
  then `session.decrypt` / `session.decryptMany`.
- Any key may sign the operation request (the slot creator, a creator-signed delegate, or an
  unrelated key); the slot's rule decides. A holder application needs no rule, no rule salt and
  no TSRA.
- Native approvals: `prepareOperationApproval(app, {slotId, intent | digest | payloadDigest})`
  replaces `{payment}`; `approveDualOperation` and `approveSigningIntent` no longer take
  `payment` (`approveSigningIntent` takes `slotId`).

### Removed

- `@t3foundry/tasra-sdk`: `UnderfundedSlotError`, `UnderfundedGasPayerError`, `PaidBackoffError`,
  `isPaidBackoffError`, `PaidApprovalUnresolvedError`, `isPaidApprovalUnresolved`,
  `PaidReservationQuotaError`, `PrepaidEscapeError`, `PrepaidEscapeUncertainError`,
  `isPrepaidEscapeError` and their code types; `requestId` on `StatusRefreshError` and
  `RevocationStatusPreflightError`.
- `/app`: the paid journal, reservation, allowance, operation, session and policy-operation
  exports (`paidOperation`, `prepareAllowances`, `paidFinalSign`, `paidSessionDecrypt`, their
  resume / reconcile / recover / abandon / list functions and types, `paidPolicyOperation`,
  `readPolicyOperation`, `PolicyOperationError`, `drivePaidSession`, `waitForPaidSnapshot`,
  `reserveApplicationPayment`, `reconcileApplicationPayment`, `selectApplicationGasPayer`, the
  allowance errors), `requireIntentPayment`, `MAX_MESSAGE_DEBITS`, `SessionReopened`,
  `allowLocalPaidHttp`, and `payment` / `random` / `execution` on every operation option.
- `/app/browser`: `createBrowserPaidAgentTransport`, `createBrowserKeeperRecoveryTransport`.
- `/chain/node`: `createNodePaidAgentTransport`, `createNodeKeeperRecoveryTransport`.
- `/chain`: every prepaid, billing-mode, reservation, allowance, escape, fault, pacing,
  registered-paid-agent, keeper-recovery and keeper-execution export;
  `discoverPaidOperationContext`, `readSlotFunding`, `PaidDrawMovedError`;
  `prepaidFaultOracleAbi` and `tasraSwapRouterAbi`; the address-book keys `SWAP_ROUTER`,
  `TASRA_SWAP_ROUTER` and `PREPAID_FAULT_ORACLE`.
- `/committee`: the payment-intent, allowance, debit-voucher, execution-certificate and
  execution-recovery exports; `paidDualSignApprovalPayload`; `requireDualOperationPayment`;
  `paymentHash` / `payment` on compound tokens and authorize replies (a token carrying one is
  refused); the paid-token signing domain; the `client_execution` status-refresh principal
  (`holder_key` is the principal; the refresh digest keeps 32 zero bytes where the payment hash
  was, so it is unchanged); `approveExecution` on every keeper call.
- `/oid4vp`, `/verifier-agent`: `payment` and `random` on session creation;
  `REQUEST_OBJECT_IN_PROGRESS`, `REQUEST_OBJECT_AT_CAPACITY`, `RequestObjectRetryPolicy` and
  `inProgressRetry` (`fetchRequestObject` sends one GET).

### Changed

- `accountantSlashingAbi` is refreshed for AccountantSlashing version 2: downtime slashes commit their failed liveness challenges (`slashMissedHeartbeatBatchChallenged`, `SlashChallengesCommitted`) and a wrongful slash is appealed for a refund only (`contestFalseSlashChallenged`, `FalseSlashRefunded`); `slashMissedHeartbeat`, `slashMissedHeartbeatBatch`, `contestFalseSlash` and `FalseSlashReversed` are gone.

- **A session decrypt asks only `threshold` keepers.** `decryptWithSessionGrant` (and so `session.decrypt` /
  `session.decryptMany`) used to send every request to every keeper of the slot and wait for all of
  them. It now orders the keepers per request (`sessionKeeperOrder`, by a hash of the request, so
  each keeper gets the same part of the work over time) and asks the first `threshold`. Another
  keeper is asked only for items a keeper failed, refused, answered with an invalid share, or has
  not answered within `hedgeAfterMs` (default 1500 ms plus 50 ms per item). The call returns as
  soon as every item is complete.
- **A keeper's rate-limit refusal is retried longer.** A session decrypt sends a request again after
  a keeper's `429` up to five times (was once), waiting its `Retry-After` plus a little jitter,
  for at most ten seconds in total. Nothing has run when a keeper answers `429`, and several readers
  behind one address share the keeper's per-address bucket.

- The approval statement of an operation (`keykeeper:dual-operation:v1`) no longer has
  `payment_hash`, and its `request_id` is the operation's request hash
  (`dualOperationRequestId`; `requireDualOperationRequest` checks a statement against an
  operation). Threshold ECDSA and P-256 approvals work without a payment;
  `committeeSignEoaDigest` with `dualControl` needs `chainId`.
- Renamed: `restoreUnpaidSession` to `restoreSession`, `unpaidRecovery` to `recovery`,
  `UnpaidAgentSessionRecovery` to `AgentSessionRecovery`; `PaidAgentTransport` to
  `SessionControlTransport` (`createNodeAgentTransport` now returns `SessionAgentTransport`,
  which also carries session-grant refresh and revoke); request-policy mode `'paid-agent'` to
  `'session-control'`; `OriginalVerifierPolicy` to `AnchoredVerifierDraw`;
  `PaidVerifierWitness` to `VerifierWitness`; `SlotTransferProposal.prepaidBalance` /
  `reservedBalance` to `settlementBalance`. `AgentSessionCreationUnknownError` lost its
  `paymentHash` argument. `readCurrentBeaconEpoch` and `readBeaconDrawState` take a
  `BeaconDeployment`.
- Registered verifier-agent sessions send the `decryption` binding and an optional
  `sessionGrant`; `assertRegisteredWalletRequest` checks the session-key-bound nonce.
- The Settlement ABI is regenerated from the metered-only contract (`Settlement.version()` is
  `"6"`): every prepaid, allowance and escape entry and `reservedBalanceOf` are gone, and the
  consolidated-sweep entries the contract already had are present.
- `TasraWriteClient.rotateKey` refuses a slot whose rotation is locked before signing
  (`RotationLockError`, code `locked`): a slot its creator locked, and every threshold-ECDSA
  slot, also on a KeyRegistry without the lock, where such a rotation would remove the key.
  `reshareKey` refuses a threshold-ECDSA roster that keeps fewer than the current `k` members
  (`ReshareRosterError`). Both read the slot first.
- `slots.ecdsa().signDigest` (and the new P-256 adapter) refuse, before credential consent or
  keeper work, a signature without a bundle on a slot with an installed approval policy, and a
  bundle with fewer distinct verified approvals than the on-chain quorum, a duplicate approver or
  a key outside a static approver set.
- `proposeSlotTransfer` refuses `self-custody` (a secp256k1 slot offered to its own threshold
  account) and `contract-holder` (a contract recipient; an EIP-7702 delegated account is
  accepted), and `acceptSlotTransfer` refuses `self-custody`. Keepers recover creator signatures
  with `ecrecover` only, so either creator could never sign for the slot.
  `SlotHandoffStatus` gains `slotAccount`.
- `setApprovalPolicy` judges the set-once policy before sending: an identical installed policy
  resolves `{phase: 'already-installed', slotId}` without a transaction, a different one is refused
  before sending (it used to revert on chain). Its return type is now
  `WalletTransactionJournal | ApprovalPolicyAlreadyInstalled`.
- `createSlotCommitReveal` creates slots ONLY through the accountant-seeded path and never waits
  for a beacon epoch (one to two hours at the production cadence). Accountants are asked
  concurrently (`slotSeedHedgeMs`, default 750 ms stagger; the first valid seed wins and cancels
  the rest), "not yet" answers are retried with jittered backoff that honours `Retry-After` for at
  most `slotSeedRetryMs` (default now 90 s), and a missing seed throws `SlotSeedUnavailableError`
  (`detail.committed`: whether the commitment stands and must be resumed). No epoch-path
  commitment is ever sent, no beacon is polled and no chain-time nudge is sent; a transient
  failure of the reveal-path probe now fails the call instead of committing on the epoch path.
  Resuming an older SDK's epoch-path commitment (`recovery.commitTx`) checks once and throws
  `SlotRevealNotYetError` until its target epoch. **Breaking**: `maxWaitMs` and `onEpoch` are
  removed, `slotSeed: false` is refused, `onSeed` is no longer called with `null`.
  `requestSlotSeed` gains `hedgeMs` and `signal`, asks concurrently, and retries 429 and timeouts.

- `createFileStore` queues `withLock` callers within one process in call order instead of
  refusing all but the first, so concurrent operations in one process no longer fail
  with `StoreLockedError`. A lock held by another process (or left by a crashed one) is
  waited for up to the new `lockWaitMs` option (default 10 s, 0 refuses at once) and then
  still refused with `StoreLockedError`; it is never removed or taken over. A nested lock on
  a key the same call chain already holds is still refused at once.
- Registered verifier-agent sessions check the provider's registration
  before every request with one `getService` call at the latest block, instead of a head
  number read followed by a call at that number.
- `waitForSession` (and `awaitVerifierAgentResult`) see the wallet's result sooner. Each
  request asks for a long poll (`?wait=1`). A reply whose phase moved forward is followed
  by the next request at once, and so is an unchanged reply that took 15 s or more (the
  server's hold ended). Any other unchanged reply waits for the usual backoff, so a
  verifier-agent without long-poll support is polled on the same schedule as before. Any
  phase change resets the backoff to `intervalMs`. An abort now also cancels a request
  in flight, and no request runs past the overall deadline. Each request's timer and abort
  listener are released when it settles. Re-polls after a server hold are spread by up to
  10 % of `intervalMs`, so waits that started together do not stay in lock-step.
- KEM decryption through `decryptWithCommitteePartials`, and strict IBE extraction
  through `extractIdentityStrict`/`decryptIdentityStrict`, pairing-check each share once,
  at collection, where a bad share is refused and named. The combine no longer repeats
  that check, which halves the per-share pairings. The final AEAD check (KEM) and the check
  of the combined key against the anchored group key (IBE) stay. `combineDecryptShares`
  and `ibeCombineExtract` still verify any shares they are given. These paths also hash
  the identity to G1 once per operation (it was hashed for every share and the group check),
  and decode the ciphertext's U once rather than once per share. Decoded verifying shares
  and group keys are kept in a bounded cache of 256 public points per curve group, so
  repeated operations on a slot skip their subgroup-checked decoding.
- `createTasraChainClient` groups small concurrent requests (calls, chain ID, blocks, code,
  nonces, receipts) into JSON-RPC batches of at most 32 by default, configurable with
  `rpcBatch: {batchSize, wait}` or turned off with `rpcBatch: false`. Log queries and
  transactions are never batched. If an RPC refuses a batch, that batch's requests are sent
  one by one and every later request goes alone.


### Added

- `StaleGrantError` (with `grantEpoch` and each keeper's `SealedRefusal`): `collectSealedPartials`
  and `decryptWithCommitteePartials` reject with it, instead of a plain "threshold not met", when
  every keeper refused the one-shot grant as no longer current (its committee epoch left the
  beacon's window) before running anything: the same rule the session path uses. The grant
  cannot be renewed by the SDK; confirm the beacon has moved and ask for a new grant, once. The
  fan-out waits for the remaining keepers only while every refusal so far is that one.

- `/committee`: `TOKEN_CLOCK_SKEW_SECS` (60), the protocol clock-skew tolerance for committee tokens that keepers and accountants share; `verifyCompoundToken`'s `leeway` now defaults to it.

- `/chain`: `settlement.operationsSettled(slot)`, the operations settled for a slot as signed by the
  accountant set. `settlementAbi` is refreshed for Settlement version 7 (a signed operation count on
  every settle call together with the root of the keeper statements it was derived from, the `OperationsSettled` event). `settlement.lastNonce(slot)` is the settled
  position and no longer an operation count: when accountants settle from window statements it is
  the end of the last settled window in unix seconds.

- `SlotBalanceError` and `isSlotBalanceRefusal` (main entry): a keeper refused an operation with
  HTTP 402 because the slot's Settlement balance does not cover its unsettled metered work.
  Nothing ran; the slot's owner funds the slot. Session decrypts report it on the message
  (`SessionMessageError.slotBalance`, `isSlotBalanceSessionRefusal`).
- `assertAnchoredWalletRequest` (`/chain`): the signed Request Object of a registered session is
  checked against the verifier draw read from the chain (epoch current or previous, seed, anchored
  snapshot, slot policy, recomputed committee, authenticated member keys, locally derived nonce)
  and must be signed by the member drawn to sign it. `openDecryptSession` runs it before the
  wallet step.

- The rotation lock. `TasraWriteClient.lockKeyRotation` (relayed when a relay is configured) and
  `lockKeyRotation(app, slotId, {wallet, store})` (`/app`, a durable named creator transaction)
  lock a slot's key against every rotation, irreversibly; resharing still works. Set-once: an
  already-locked slot resolves `already-locked` without sending, and so does every
  threshold-ECDSA slot (`tecdsa`, `tecdsa-p256`), which the network locks by its mode. Refusals
  before signing are a `RotationLockError` (`no-slot`, `cancelled`, `unsupported`,
  `not-creator`; `not-confirmed` after a transaction that did not take). Readers
  `readRotationLock` and `isRotationLocked`; decoders `decodeRotationLockRevert`
  (`RotationLocked()`, `TecdsaReshareKeepsTooFew(staying, k)`) and
  `decodeKeyRotationLockedLogs`; `ROTATION_LOCK_SELECTORS` and `ROTATION_LOCK_SENTINEL`. The
  KeyRegistry ABI gains `lockKeyRotation`, `lastRotatedAt`, `KeyRotationLocked`,
  `RotationLocked`, `RotationTooSoon` and `TecdsaReshareKeepsTooFew`, so `describeRevert`
  names them.
- `checkTecdsaReshareRoster` and `ReshareRosterError`: a threshold-ECDSA reshare roster must keep
  at least the current `k` members (only staying members re-deal the key), list `n` distinct
  operators and keep `2 <= k <= n <= 50`. Checked before any vote is signed, on every registry.
- Custody health. `readCustodyHealth` polls every assigned keeper's custody-health reply and
  counts a statement only when its signature verifies under the operator's key in NodeRegistry,
  it names this chain, slot and operator, it is at most 900 s old, and the reply's unsigned
  fields agree with it; anything else is listed in `refused` with a `CustodyHealthError`
  (`unsigned`, `malformed`, `bad-signature`, `stale`, `mismatch`, `not-registered`,
  `unreachable`). The committee's liveness, margin, health and rotation lock come from the SDK's
  own chain reads. The signed `lastFailure` (the keeper's last failed reshare and the operator
  it blamed) is decoded. Building blocks: `verifyCustodyHealthReply`, `parseCustodyStatement`,
  `custodyStatementHash`, `verifyCustodyStatement`, `custodyStatementIsCurrent`,
  `assessCustodyHealth`.
- Slot policy statements. `issueSlotPolicyBootstrap` (creator side) signs an EIP-712 statement
  binding the chain, KeyRegistry, slot, rule version, salted commitment, `keccak256` of the raw
  rule, the holder application key, allowed actions, lifetime and a monotonic sequence, after
  checking the rule and salt against the slot; the salt is never in it. A holder application
  checks it offline (`verifySlotPolicyBootstrap`), against its own slot read
  (`requireCurrentSlotPolicy`) and against its store's sequence high-water mark
  (`admitSlotPolicySequence`). No operation requires a statement; it tells a holder which rule
  it is judged by (for example to pin `ruleHash` for a session grant).
  `createSlotPolicyRequest` / `verifySlotPolicyRequest` authenticate a holder application's
  retrieval with its own key. Error `SlotPolicyError` with stable codes.
- `slots.p256(slotId)`: a threshold P-256 slot adapter (`getPublicKey`, `signDigest`,
  `signIntent`) with native approval bundles. `slots.ecdsa(slotId).signIntent` and
  `signingIntentDigest` derive the digest from a transaction, EIP-712 typed data, a personal
  message or (P-256) exact bytes; `approveSigningIntent` binds each approver to that intent.
- Native two-person approvals on threshold ECDSA (secp256k1, P-256) and BLS slots, matching the
  network's `dual_control` bundle: `setApprovalPolicy` installs on any ready FROST, BLS or tECDSA
  slot; `readApprovalPolicy`; `prepareOperationApproval` (the statement for one exact
  operation, from the slot's own mode and epoch) and `assembleOperationApproval` (judged against
  the on-chain quorum and approver set); `slots.ecdsa().signDigest`, `slots.p256().signDigest` and the BLS
  `decrypt` / `decryptForIdentity` / `extractIdentityKey` take `dualControl`. `approveDualOperation`, `requireDualOperationProof` and the bundle types
  are re-exported from `/app`.
- C24 session refusal codes. `SESSION_RETRYABLE_CODES` names the session-route refusals the same
  request may pass later; the new `session_verifier_behind` (503: a verifier's chain view trails
  the grant) is retried with the held grant, never ended on, pausing for its `Retry-After` or
  `SESSION_VERIFIER_BEHIND_RETRY_MS` (2 s) when an older agent relays it without one. A keeper's
  epoch-window refusal counts as stale (`isStaleSessionRefusal`) only when the grant is behind
  the keeper's window or the keeper says `session-stale`; a keeper whose beacon lags the grant
  (C24 `forbidden`, same text) is not a reason to refresh or send again.
- Session grants: one presentation, many KEM decryptions, with no payment.
  `openDecryptSession(config, request)` (`/app`) opens a session for 1..16 slots and returns
  `decrypt`, `decryptMany`, `revoke` and `stop`. Lower level: `createSessionKey`,
  `sessionGrantCreateFragment`, `acceptSessionGrant`, `loadGrantedSession`, `GrantedSession`,
  `decryptInSession`, `decryptBatchInSession` and `decryptWithSessionGrant`. A grant is verified
  against the request, the session key and each slot's verifier draw as anchored on chain
  (`createSlotDrawReader`, `readSlotVerifierDraw`) before use. `GrantedSession.observeBeacon` /
  `followBeacon` refresh a grant in the background once a CHAIN observation (the optional
  `start()` beacon poll, a fresh `readCurrentBeaconEpoch`) shows the beacon past the grant's
  epoch; a keeper's claimed epoch is never an observation. A message every keeper refuses as stale
  before executing it is sent again ONCE, and only when a fresh chain read confirms the grant is
  two epochs behind. A definite refresh refusal (`SESSION_REFUSAL_CODES`) ends the session
  (`SessionEndedError`); a transient one is a typed `SessionRefreshError`; `readBeaconDrawState`
  lets the session refresh once per epoch, at the anchor. `decryptInSession` takes `reopen`: an
  ended session is replaced through it once (single-flight across concurrent messages) and the
  message continues on the new session.
- `readSlotSharing(chain, slotId)` (`/chain`): a BLS slot's epoch, sharing version, threshold,
  keepers and authenticated verifying shares from the slot ID alone.
- `createBrowserAgentTransport` (`/app/browser`): verifier-agent discovery, session creation and
  polling, and session-grant refresh and revoke from a browser.
- `dualControl` on `decryptWithCommitteePartials` / `collectSealedPartials` and on IBE
  extraction options: the approval bundle travels in the keeper request.
- Two-step slot hand-offs on the write client: `proposeSlotTransfer`,
  `acceptSlotTransfer` and `withdrawSlotTransfer` move the creator;
  `proposeRuleAdminTransfer`, `acceptRuleAdminTransfer` and
  `withdrawRuleAdminTransfer` move the rule admin. The roles move separately, the
  guardian never moves, and the rule admin never goes to the guardian.
  `proposeSlotTransfer` returns the roles that stay, whether the caller also holds
  the rule admin, and the slot's Settlement balance (`settlementBalance`) when a Settlement is configured.
  The previous creator's delegations stop at acceptance.
  `readSlotHandoff` reads the roles and pending offers. Refusals are a typed
  `SlotHandoffError` raised before signing; a KeyRegistry without the hand-off
  refuses `unsupported` (`tasra.fuji.v1` until its upgrade).
- `pollOid4vpSession` takes optional `{wait, signal, timeoutMs}` (`PollSessionOpts`): `wait`
  asks the verifier-agent to hold the reply until the session moves (`?wait=1`), `signal`
  cancels the request, and every request now has a timeout (default 30 s, covering the
  server's 20 s hold) that ends in `unavailable`.


### Fixed

- Registered verifier-agent sessions for `decrypt` and `ibe-extract` now send the recipient
  binding the agent requires.

## [0.4.0] — 2026-11-04 (withdrawn)

> Withdrawn. 0.4.0 carried the prepaid billing protocol, which the network removed; use 0.5.0.
> The entry is kept as history: every payment, reservation, allowance and execution-consent item
> below no longer exists.


Everything since 0.3.0. `0.3.1` on npm (2026-10-28, `54e3b1b3`, `next` tag) was an untagged
snapshot inside this range; 0.4.0 is a minor bump because the API changed (below).

### Changed

- Decryption uses recipient-bound, client-sealed contributions. Create the client
  recipient before authorization; retain its private opening capability locally.
  KEM authorization binds the complete ciphertext, nonce, identity, key epoch and
  recipient. IBE authorization binds the identity, key epoch and recipient.
  `createCommitteeSlotClient().decrypt` discovers assigned endpoints, checks the
  chain and canonical epoch/quorum, and combines locally with authenticated public
  shares. Legacy custody, unsealed contribution and raw-key export routes refuse
  delivery. See [consumer migrations](docs/consumer-migrations.md).

### Added

- Paid recovery can read an original assigned contributor's exact retained sealed
  reply with `recover({transport, contributorKey})`. This read uses the original
  journal and signed assignment and performs no HPKE opening or new keeper work.

### Fixed

- Fresh paid-operation discovery draws its default coordinator uniformly from
  eligible assigned keepers. Lower operator IDs no longer receive every default
  coordination opportunity. Explicit choices and saved paid assignments stay pinned;
  this provides equal chances over time, not guaranteed turn-taking.

- `fetchRequestObject` (and so `presentToRequestUri`) no longer fails when the
  verifier-agent answers the `request_uri` GET with its explicit "paid verifier exchange in
  progress" HTTP 503, or with its "capacity saturated" HTTP 503 (refused before anything was
  sent or billed; the approval stands). It repeats the identical GET (same URL and headers;
  nothing is posted, presented or paid again) until the Request Object is served. Only a 503
  whose JSON `error` is exactly `REQUEST_OBJECT_IN_PROGRESS` or `REQUEST_OBJECT_AT_CAPACITY`,
  served by the requested URL without a redirect, is repeated, in any mix under one budget;
  401/403, an uncertain paid outcome, any other 503 or status, a redirected reply and network
  errors stay final. Each wait follows `Retry-After` (delta-seconds or HTTP-date,
  2 s when absent or malformed) clamped to 0.5–5 s. The budget defaults to 120 s, which covers
  the agent's longest detached exchange (about 118 s), and 64 attempts; it ends earlier at
  `inProgressRetry.notAfterMs` (pass the session's expiry when known). Every GET, including
  the first and its body read, is bounded; an expired authority or zero budget sends nothing.
  Custom transports that ignore cancellation cannot leave the caller waiting indefinitely.
  The new `signal` option cancels the in-flight GET or the wait
  at once. Limits are set with `inProgressRetry: {maxAttempts (1..256), maxTotalMs (0..300000),
  notAfterMs, minDelayMs (100..5000), maxDelayMs (minDelayMs..10000)}`; `maxAttempts: 1`
  restores the previous single GET. A successful reply is read and verified exactly as before.
  `PresentOpts` exposes the same metadata retry and cancellation options; cancellation while
  choosing a credential prevents the subsequent presentation POST.
  New exports on `tasra-sdk/oid4vp`: `REQUEST_OBJECT_IN_PROGRESS`, `REQUEST_OBJECT_AT_CAPACITY`,
  `FetchRequestObjectOpts`, `RequestObjectRetryPolicy`.

- Require Noble Curves 1.9.7 or a compatible later 1.x release, which exports the
  `utils.js` entry point used by paid-operation modules. Older consumer lockfiles
  could otherwise satisfy the declared range while failing to load those modules.

- Paid OAuth presentations now retain the original nested `oauth.session_id`, matching
  the agent's retained callback and credential fanout. Missing or foreign nested session
  IDs are refused before submitting, resuming or approving paid work. Applications should
  retain the complete result of `prepareOAuthPresentation` unchanged.

### Added

- Rule amendment on `tasra-sdk/chain`. The write client gains `proposeRuleUpdate`,
  `endorseRuleUpdate`, `vetoRuleUpdate` and `activateRuleUpdate`; each refuses, before
  signing, what the contract would revert (missing or immutable slot, wrong signer, an
  amendment already pending, the current rule, a policy envelope on a non-`oauth` slot or
  one keepers would not store, the timelock judged on chain time, too few keeper
  adoptions). `readRuleAmendment` reads the active rule, the amendment policy and the
  pending amendment with its adoption votes. `amendSlotRule` drives propose → deliver →
  adoption → guardian endorsement → activation, resumes from the chain state when called
  again, and returns `{version, ruleCommitment, proposeTx?, activateTx?}`. Refusals are a
  `RuleAmendmentError` with a stable `code`.
- `provisionRule` options `expect: 'pending'` (deliver a proposed amendment; keepers that
  have not yet seen the proposal are retried with the same signature, and a keeper that
  stores the rule as active is an error), `retryConflictMs` (default 120000) and
  `delegation` (a creator delegation). Each keeper result now carries `authorizedBy`
  (`creator`, `delegate` or `rule_admin`) when the keeper reports it. The default
  `expect: 'active'` delivery is unchanged.
- OAuth policy envelopes (`kk_oauth`): a slot whose holders sign in with their
  organization's identity provider can commit a Rego policy over the DPoP-bound access
  token's claims. `packEnvelope`, `unpackEnvelope`, `lintEnvelope` and `evaluateEnvelope`
  run the network's own policy engine, shipped as a pinned WebAssembly module that is
  loaded on first use and SHA-256-checked before instantiation; `isOauthEnvelope` is pure
  TypeScript. `createSlot` / `createSlotCommitReveal` accept `oauthPolicy: {policy, tokens,
  entrypoint?}`, require `authType: 'oauth'` for an envelope, refuse one keepers would not
  store before any transaction, and return the committed string as `rule`.
  `ruleCommitment` commits an envelope in canonical (RFC 8785) form. Package size: the
  module adds 965,157 bytes unpacked (about 328 KB compressed); applications that never
  call the engine do not load it. Third-party notices for the compiled engine are in
  `NOTICE`.
- Public sealed-evidence primitives on `tasra-sdk/committee`: `evidenceBindingMessage` (the
  single implementation the SDK's own sealed-evidence path also uses) and
  `verifyEvidenceBinding({tokenHash, evidenceHash, evidenceKeyId, signatures, set, drawn,
  quorum})`, the mirror of the Rust check (strict, non-ZIP-215 Ed25519). `committeeSign`,
  `committeeDecrypt` and `requestIbeExtractionPartials` keep forwarding `evidenceCt` only
  after checking it against the token's binding.
- `createDpopKey().tokenRequestProof({htm, htu, nonce?})` for identity providers that
  require a DPoP proof on the token request itself.
- `isValidSessionId`, `MAX_SESSION_ID_LEN`, `OAUTH_RESPONSE_PATH_PREFIX` and
  `OAUTH_RESPONSE_PATH_SUFFIX` in `tasra-sdk/committee`. `OAUTH_RESPONSE_PATH` and
  `legacyDpopHtu` stay exported for the pre-remediation session-independent target.

### Changed

- `dpopHtu` throws a non-retryable `TasraError` (still naming `sessionId`) for a session id
  that is not one plain path segment.
- `assertCompoundTokenWire` names a compound token that carries only some of the evidence
  fields, and a poll reply whose `evidence_ct` is not base64url is refused as such before the
  binding check.
- `submitOauthResponse` classifies failures as `VerifierAgentSessionError`: `refused` when the
  agent reports the session failed, `unavailable` for other 502/503/504, `protocol` otherwise.
- `RecipientStore.satisfies` and `validateRule` refuse a `kk_oauth` policy envelope by
  name: held credentials cannot satisfy it (`canAccess` returns `false`).
- Every tasra-releases and repository link (docs, skills, examples, issue templates and
  the generated reference `[Source]` links) now points at the `t3foundry` organisation.
- The bring-your-own-identity-provider section of the API guide now shows the `kk_oauth`
  policy envelope (`oauthPolicy`) an OAuth slot uses, and how to amend it.

### Fixed

- The docs site resolves `http-cache-semantics` 4.3.0, which fixes GHSA-ch52-4w7c-c8xp; its
  dated audit exception is removed.

- Paid sessions confirm callback HTTP 400 and 409 refusals through an authenticated
  read of the original session. Expired credentials now produce the terminal session
  refusal type; unrelated HTTP errors stay errors, and no paid write is repeated.

- Reservation collection tolerates unavailable accountants before broadcast while keeping
  one creator intent and canonical quote. Another prepared coordinator may supply the
  quorum authorization within the shared time budget. Credit/policy refusals, disagreement,
  invalid responses and cancellation remain fatal; transaction submission is still once.

- Paid operations wait within their snapshot/lifetime budget when every approved
  accountant has not yet published the original anchored verifier snapshot.
  Only exact original snapshot reads are repeated; invalid artifacts still refuse,
  and no reservation or session write is retried.

- Explicit paid-session resume recovers an uncertain original creation through
  an authenticated, verified read of that same session. The creation POST is
  never repeated; failed recovery and other uncertain writes stay blocked.

- Paid credential approvals cap the token lifetime by the earliest original
  issuer-signed credential or OAuth access-token expiry, matching the agent and
  verifiers. Fractional expiry is rounded down; substituted proposal lifetimes
  still refuse before signing or delivery.

- Paid verifier-agent sessions accept typed payment contexts and operator bodies
  when the original deployment addresses use checksum casing. The original
  initialization JSON, payment hash and session identity stay unchanged, including
  during recovery; substituted operation fields still refuse before signing.

### Added

- Unpaid verifier-agent sessions expose a private JSON `unpaidRecovery` checkpoint.
  `createRegisteredAgentClient(...).restoreUnpaidSession(checkpoint)` checks independent
  approvals, live provider identity and the original session before returning it. It never
  creates another session or switches providers. This supports durable relay sponsorship
  callbacks; paid sessions continue to use their separate payment recovery protocol.

- Registered relay sponsorship via `sponsorship: {slotId, authorize}`. The SDK requests
  a sponsor intent only from an authenticated approved relayer, checks exact chain,
  slot and forward-request binding, obtains the wallet voucher through the application's
  approved verifier-agent callback, and persists it before forwarding. Restart recovery
  reuses the original signature and voucher; an unresolvable spent nonce refuses replacement.
  Sponsorship requires durable `persistAttempt`. The relayer remains responsible for
  committee signature, membership, standing and revocation checks.

- Status refresh for an already-issued committee grant (`keykeeper/committee-status-refresh/v1`):
  a verifier re-attests credential status for the SAME token (new
  `keykeeper/committee-status-attestation/v1` statement, token hash unchanged), with no new token,
  session, payment or keeper stage. New in `tasra-sdk/committee`: `statusRefreshHash`
  (`keccak256(domain || chain_id u64 || token_hash || payment_hash|zero32 || principal u8 ||
  seq u64 || issued_at i64)`), `createStatusRefreshProof` (`client_execution`: Ed25519 under the
  original execution key; `holder_key`: compact JWS `typ: keykeeper-status-refresh+jwt`, header
  `jwk`, payload `{"refresh":"0x<hash>"}`), `statusRefreshHolderSigner`,
  `refreshStatusDirect` (`POST /v1/committee/status-refresh` at the original signers),
  `refreshStatusViaAgent` / `acceptStatusRefreshRelay` (`POST /v1/sessions/:id/status-refresh`,
  success body `{token_hash, status_attestations}`), `parseStatusRefreshReply`,
  `classifyStatusRefreshResponse`, `statusRefreshRequestBody`, `statusRefreshRelayBody` and the
  constants. Every reply is verified under the ORIGINAL roster key of a signer that verified the
  original token; anything else (unsigned, forged, another index or token, past `cap - 5 s`) is
  dropped, the merge keeps the later deadline per verifier index, and the MERGED set must meet
  the keeper rule (quorum-th largest `status_until` fresh). Never sent or retried automatically.
  Response bodies are read with a real 64 KiB bound: an advertised `Content-Length` over it is
  refused unread, and a body that streams past it (absent or lying length) is cancelled at the
  chunk that crosses it; both are `status_refresh_invalid_response`, never `_unreachable`.
- `StatusRefreshError` (`isStatusRefreshError`, `StatusRefreshCode`, `StatusRefreshFailure`):
  typed `status_refresh_unknown` (404), `_unavailable` / `_replayed` / `_context_changed` (409),
  `_expired` (410), `_unauthenticated` / `_refused` (403), `_unavailable_status` /
  `_quorum_unmet` (503), `_rate_limited` (429, `retryAfterMs`), plus client-side
  `_invalid_response`, `_unreachable` and `_http`, with per-verifier `reasons`. Never evidence
  about keeper work.
- `PaidOperation.refreshStatus(options?)`: explicit refresh of a paid grant while its journal is
  `authorized` (nothing sent), through the original agent session (default) or directly
  (`via: {verifiers}`), proving with the execution key (or `holder`). The next `seq` is journaled
  before the proof is signed or sent and is never reused (crash-safe); on success the journaled
  grant's `status_attestations` are replaced and the original list and every attempt are kept in
  the journal's refresh history; `execute` and `compound_token` then use the refreshed grant.
  After a send it is refused; `recoverPaidOperation(...).refreshStatus({explicitRecovery: true})`
  refreshes an uncertain (`executing`) grant without changing its phase — a keeper 403 or a
  recovery 404 never becomes "no work". Journals written before this release lack the agent
  session id and refresh only directly.
- Status refresh classifies every verifier outcome BEFORE merging (same rule as the verifier-agent
  relay and `tasra-cli`): ANY `status_refresh_refused` refuses the whole refresh, even beside a
  fresh quorum or still-fresh original attestations; another typed negative outcome
  (`withdrawsOriginal`: expired, unauthenticated, context changed, unavailable status, replayed)
  keeps THAT verifier's original attestation out of the result (`StatusRefreshResult.ineligible`);
  a relay's answer is taken as the whole set. Direct mode then merges the new attestations with the
  still-eligible originals (each re-verified and inside the grant caps) and judges THAT set, so one
  fresh reply beside a still-fresh eligible original can meet the quorum (no longer refused for
  counting only the new replies); beside a withdrawn original it is `status_refresh_quorum_unmet`.
  A paid operation journals the refusal
  (`statusRefresh.refused`, grant unchanged) and `execute` then refuses with
  `RevocationStatusPreflightError` code `revocation_status_refused` (nothing sent) until a later
  refresh succeeds.

- Revocation-status freshness (`keykeeper/committee-status-attestation/v1`). Compound
  tokens carry an optional `status_attestations` list (`{verifier_index, status_until,
  signature}`) beside `signatures`, outside the signed bytes: token hashes and
  `committee-token-vectors.json` are unchanged. The verifier-agent result validates it
  strictly and forwards it to keepers unchanged; paid sessions check it exactly as a keeper
  does. `gatherCommitteeToken` authenticates each verifier's `status_until` /
  `status_signature` with the verifier's committee key (`pubkey` on the verifier entry) and
  emits the list only when at least a quorum carry valid ones. New in
  `tasra-sdk/committee`: `statusAttestationHash`, `verifyStatusAttestation`,
  `verifyStatusAttestations`, `assertStatusAttestationsWire` and the bound constants.
- `RevocationStatusError` (`isRevocationStatusRefusal`): a keeper 403 with
  `revocation_status_stale` or `revocation_status_missing` is a non-retryable "present the
  credential again" refusal, not an `AuthDeniedError`; resending the same grant cannot succeed.
  It is not proof that no keeper worked: a paid operation keeps its execution uncertain.
- `RevocationStatusPreflightError` (`isRevocationStatusPreflightRefusal`, code
  `revocation_status_missing` | `revocation_status_stale` | `revocation_status_invalid`,
  `sent: false`): a grant refused locally, before any keeper call, by the keeper's own rule.
  New in `tasra-sdk/committee`: `requireStatusAttestations`, `signersThatVerify`,
  `STATUS_INVALID_CODE`. `verifyStatusAttestations` and `assertStatusAttestationsWire` now throw
  this class (messages unchanged; still an `Error`).
- Payer-side client for the Settlement prepaid timeout escape (Settlement version `"3"`), in
  `tasra-sdk/chain`: `createPrepaidEscapeClient(publicClient, {chainId, settlement})` with
  `escapableAt({slotId, requestIds})` (per request `notReserved` | `settled` (+`escapedAt`) |
  `disabled` | `notOpen` (+`opensAt`) | `open`, all read at one canonical block),
  `escapePrepaid({slotId, requestIds, signer, maxGas, maxGasPrice, persist})` (local preflight,
  sequential calls of at most `MAX_ESCAPE_PER_CALL` = 64, simulation, durable `prepared` →
  `submitted` → `confirmed` journal around one broadcast, confirmation from the
  `PrepaidEscaped`/`PrepaidBatchEscaped` events) and `reconcileEscape({record, transactionHash})`
  (reads `prepaidEscapedAt`, `prepaidSettled`, the receipt and the payer nonce; never resends).
  Also `decodePrepaidEscapeRevert`, `decodePrepaidEscapeLogs`, `prepaidEscapeId`,
  `MAX_ESCAPE_REQUESTS`. Typed errors (both entry points): `PrepaidEscapeError`
  (`isPrepaidEscapeError`, `sent: false`, `local`, code `escape_disabled` | `escape_not_open`
  (`opensAt`, the only retryable code) | `reservation_unavailable` | `invalid_escape_delay` |
  `too_many_requests` | `empty_request` | `escape_unsupported`) and `PrepaidEscapeUncertainError`
  (code `escape_uncertain`). The Settlement ABI gains the escape getters, constants, events and
  errors from the contract build; the governance-only `setPrepaidEscapeDelay` is deliberately
  not included.

### Changed

- Billing detection accepts Settlement version `"3"` (the timeout escape) exactly like `"2"`:
  `readBillingMode`, `createBillingModeDetector` and `requirePrepaidSlot` previously answered
  `unknown` for `"3"`, which would have refused every paid flow after the upgrade. Any other
  version is still `unknown`.

- **Paid operations REQUIRE revocation-status attestations.** A completed registered paid session
  (`prepareRegisteredPaidSession(...).poll`) and `PaidOperation.execute` (before its `executing`
  checkpoint) refuse a grant whose `status_attestations` are absent, `null` or empty
  (`revocation_status_missing`, as a keeper reads them; `[]` was previously reported as stale),
  stale for the quorum (`revocation_status_stale`) or malformed/forged
  (`revocation_status_invalid`). Nothing is sent, so the journal stays `certified` or
  `authorized`; `paidOperation`/`resumePaidOperation` rethrow the refusal with its `requestId`
  instead of a `PaidOperationRecoveryError`. No new session or payment is started automatically,
  and keeper refusals after a send remain uncertain execution evidence. For a deployment still
  inside the keepers' documented migration window, `allowMissingStatusAttestations: true` (on
  `PaidOperationConfig` or the `prepareRegisteredPaidSession` config; default false) accepts a
  missing list with a `console.warn`; stale or invalid lists are always refused.

### Fixed

- Preserve the original signer fence for registered relay attempts whose nonce was
  consumed outside the bounded reconciliation window. Generic restart recovery no
  longer signs a replacement, and `reconcile()` retains `pendingAttempt()` for both
  sponsored and unsponsored calls until execution or unused-nonce expiry is proved.
  This tightens the older release-on-`unresolvable` behavior; journals remain intact.

- A paid request is no longer lost to a definite HTTP 429/503 after its TASRA was reserved.
  Clients behind one egress address share the verifier-agent's per-client limiter, and the SDK
  used to turn its refusal into a fatal error (and, for an approval, a journal entry no resume
  could finish). Now, mirroring `tasra-cli`:
  - Waits honour `Retry-After` and the limiter's `x-ratelimit-after`, each parsed strictly as
    integer seconds (at most six digits; the longer wins; anything else is ignored in favour of the
    client's own backoff, 0.5 s doubling to 8 s). A valid hint is a floor and is never shortened;
    a hint above 120 s, or a wait that plus one attempt's budget would reach the deadline, fails
    with `PaidBackoffError` (`server_wait_too_long`, `deadline_exceeded`) without sleeping. The
    deadline is re-read immediately before every send (`no_time_to_send`), at most 64 attempts
    (`attempts_exhausted`). Signed expiries and deadlines are never extended.
  - The paid session's repeatable reads (proposals, Request Object, presentations, session poll,
    approval state) repeat on 429/503 inside the session's signed expiry; the continuation POST on
    429 only. Each attempt is cut off at its budget (`pacing.attemptBudgetMs`, default 60 s). Other
    statuses and transport errors are never repeated.
  - `drivePaidSession` (and so `paidOperation`/`resumePaidOperation`) signs each operator approval
    once and retains its exact request body in the application store BEFORE the first send. It is
    resent only byte-identically, never re-signed, under a durable generation-bound permit: every
    send of generation g, the first included, first wins the store's exclusive claim
    `<entry>.claim.<g>`, re-reads `permit(g)` and durably marks `in_flight(g)`; only a 429/503 to
    that send writes `permit(g+1)`. A transport error, timeout, abort, crash or any other answer
    leaves the approval unresolved and it is never resent; a resume confirms an approval the agent
    already holds and resends only one it still shows `pending` under a permit. A lost claim, a
    moved generation or a record written by an older SDK throws `PaidApprovalUnresolvedError`
    (`approval_outcome_unresolved`; a paid operation reports `session-write-uncertain`).
  - `reservePaidOperation`: an accountant `prepare` answered 429 with a valid hint (its
    per-creator reservation quota, refused before anything is recorded) is repeated identically
    within min(150 s, half the payment's remaining signed lifetime); a repeat needs 10 s left and
    its HTTP timeout is cut to the time left. The single reservation transaction still runs once.
    Other statuses, `authorize` answers and transport errors are unchanged. When waiting stops it
    throws `PaidReservationQuotaError` (`reservation_quota`, `reason`, `retryAfterMs`).
  - The Node and browser paid transports accept a 429/503 of any media type (the limiter answers
    `text/plain`) and report the raw `retryAfter` / `rateLimitAfter` headers. Browser deployments
    must expose `x-ratelimit-after` through CORS as well as `Retry-After`.
  - New API: `ApplicationStore.claim?(key)`, an atomic, durable insert-if-absent implemented by
    `createFileStore` (`O_CREAT | O_EXCL`, file and directory fsynced), `createIndexedDbStore` (a
    Web Lock plus one strict-durability transaction whose `add` aborts on an existing key) and
    `createMemoryStore`; a custom store without it keeps the previous behaviour (an approval is
    sent once and never resent). `RegisteredPaidAgentSession` gains `pacing`,
    `prepareRequestApproval`, `prepareCredentialApproval` (sign without sending),
    `sendRetainedApproval` (one send of the exact retained bytes: `accepted` | `busy`) and
    `approvalState`; `prepareRegisteredPaidSession` takes `pacing: {clock, attemptBudgetMs}` and
    `reservePaidOperation` takes `clock`. New in `tasra-sdk/chain`: `paidServerWaitMs`,
    `systemPacingClock`, `PaidPacingClock`, `PaidPacingOptions`, `RetainedPaidApproval`,
    `PaidApprovalDelivery`. New errors (root and `tasra-sdk/chain`): `PaidBackoffError`
    (`isPaidBackoffError`, `PaidBackoffCode`), `PaidApprovalUnresolvedError`
    (`isPaidApprovalUnresolved`, `PaidApprovalUnresolvedReason`), `PaidReservationQuotaError`.
    `PaidAgentHttpResponse` gains optional `retryAfter` and `rateLimitAfter`.
  - Behaviour change: a busy owner read that cannot be waited out inside the session expiry now
    throws `PaidBackoffError` (with the hint) instead of `PaidAgentControlError`.

- A paid operation is no longer refused because a beacon boundary passed between its quote and
  its use (D8). `readClientExecutionPolicy` used to re-judge the payment's `verification_epoch`
  against `{latest, latest - 1}` at its own later observation, so a payment quoted at block 354
  (epoch 65, selecting 64) and mined at block 355 (epoch 66) failed with "payment verification
  context differs from canonical chain policy". The epoch is now judged where the accountant
  quorum judged it: at the reservation's stored quote block (`Settlement.prepaidAssignmentBlock`),
  read by hash, with `beacon.epoch()` under the EIP-1898 `{blockHash, requireCanonical: true}`
  parameter and a by-number canonical recheck; the payment must name that block's epoch or the
  one before. The observation must not precede the quote block and may be at most
  `MAX_ASSIGNMENT_AGE_SECS` (3632 s = intent lifetime 3600 + quote age 30 + clock skew 2, the
  same named constants as Rust `keykeeper_eth::paid_epoch`) after it. Seed, snapshot root and
  size, verifier policy, beacon pointers, slot liveness and the unsettled reservation stay
  checked at the current observation. Failures are a `PaidEpochError` (extends `TasraError`, `name`
  `PaidEpochError`, with a `code`; not yet a public export, so branch on `isRetryable(e)`):
  an unknown quote block, pruned historical state or an unserved height is
  `paid_epoch_unavailable` (retryable; never an admission and never a fallback to the head), a
  reorganised or substituted quote block or an out-of-window epoch is `paid_epoch_refused`
  (definite). A client therefore needs an RPC that serves canonical state up to 3632 s old. An
  epoch the head would still admit but the quote block did not (n4: 66) is now refused. Unpaid
  draws (`pinnedDraw`) keep the live window.
- Secret key bytes the SDK takes from a caller are now owned COPIES that cannot share memory
  with the caller's buffer (D5). `Buffer#slice` is a view, so `createLocalExecutionSigner(seed)`
  with a Node `Buffer` seed kept the caller's memory: a caller wiping its seed after construction
  (the documented hygiene) zeroed the signer's secret while its `publicKey` still named the
  original key, and every execution signature failed (`Invalid client execution signature`).
  The same alias affected `createIdentity({seed})` (a wiped seed zeroed the identity; `destroy()`
  zeroed the caller's buffer) and `exportPrivateKey()`, which returned a view of the identity's own
  key, so a caller wiping the export (as `identityApprover` does after each signature) destroyed
  the identity. `p256HolderKey`, `ed25519HolderKey` and `randomHolderKey` now copy their key
  bytes too (they used to keep the caller's array by reference); `holder.privateKey` is a plain
  `Uint8Array` the caller may still erase. `exportPrivateKey()` returns a plain `Uint8Array`
  copy, never a `Buffer`. A store that returns a journaled paid-operation seed as a reused
  `Buffer` view no longer invalidates the resumed signer.
- `resumePaidOperation` no longer makes a new reservation for a `reserving` operation
  without proof that none was ever sent. It reconciles on chain by request ID and payer
  nonce (`reconcileApplicationReservation`, `tasra-sdk/app`), reserves only when no
  journal, payer claim or on-chain reservation exists, marks an operation `failed` once its
  quote deadline passes unreserved, and otherwise throws with the gas payer kept locked.
  A local gas payer's signed transaction hash is journaled before broadcast, so a crash
  between broadcast and the `submitted` checkpoint still leaves it to reconcile; signing
  failures now refuse before any preparation. New `reconcilePaidOperation` (and
  `resumePaidOperation(..., {reconcileOnly: true})`) reports `{phase, reservation,
  payerLocked, next}` and never reserves, drives a session or executes.

- Keeper discovery uses at most eight concurrent registry reads and fails if the
  complete roster is unavailable within 15 seconds. Committee signing and
  decryption bound approvals, HTTP and response decoding to one 15-second
  deadline, honor caller cancellation and never repeat a timed-out write.
  Omitted FROST signer sets leave participant selection to the keeper; paid
  operations retain their assigned coordinator.

- Local Hovi-profile certification now uses confirmed TASRA funding, registered
  paid sessions and original keeper approvals. P-256 credentials carry a status
  list signed by their issuer, with a separate durable allocation ledger. Snapshot
  readiness retries only absent-anchor reads; paid writes are never redelivered.

- OAuth DPoP proofs now bind the exact session response URL. `dpopHtu` requires
  the session ID; the explicit `legacyDpopHtu` helper retains the old target for
  pre-remediation integrations. Paid sessions refuse a legacy or different-session
  target and include the original session ID in verifier credential approval.

- Identity extraction completes after the first distinct, verified quorum and
  cancels unused requests. Invalid replies do not consume quorum capacity; failed
  and late decoded shares are cleared. The fan-out has a configurable 10-second
  default deadline and a 16 KiB response cap. Low-level collectors retain their
  collect-all behavior unless `threshold` is supplied; one-call IBE clients expose
  the same threshold, deadline, cancellation and keeper transport options.
- Update the root and documentation site locks to `source-map-js` 1.2.2 for
  GHSA-68fv-2mgg-jv7q; retain the existing native platform dependency metadata.
- Payment context discovery requires an approved `accountantSet` address and selects
  only a current or previous epoch with both verifier and accountant snapshots. This
  avoids reservation failures while the two role anchors are being published. All
  three registry beacon pointers must agree with the approved deployment.

### Added

- `reservePaidOperation`, `reserveApplicationPayment` and `paidOperation`'s reservation step
  take the caller's `signal`. An abort before the durable preparation refuses with the new
  `PaidReservationAbortedError` (`code: 'aborted'`, `tasra-sdk/chain`; nothing journaled,
  claimed or sent; `paidOperation` reports it as a resumable `aborted`). After it the broadcast
  is never cancelled and every journal checkpoint completes; an abort only ends the receipt
  wait as `PaidReservationUncertainError` (now carrying `code: 'reservation-uncertain'`) with
  the payer still claimed.

- `createNodeKeeperRecoveryTransport({allowLocalHttp: true})` (`tasra-sdk/chain/node`)
  reads local development keepers over plain HTTP, like the browser transport: only to
  loopback names, private IP literals and `allowedPrivateHosts`, only when every DNS answer
  is non-public, with the same route checks as HTTPS. Default off.

- `abandonPaidOperation(store, requestId, {reason})` (`tasra-sdk/app`) closes a paid
  operation (phase `abandoned`) only when nothing can still land under it: an unsent
  reservation, a `failed` or `executed` operation, or an unfinished one after payment
  expiry; otherwise it throws `PaidOperationAbandonRefusedError`. Abandoned operations are
  excluded from `listPaidOperations` unless `includeAbandoned`, refused by resume, and
  reconcile reports `next: 'closed'`. `listPaidOperations({backfill: true})` once indexes
  journals written before the index, using the new optional `ApplicationStore.list`
  (implemented by the memory, file and IndexedDB stores).

- Paid operations journal their gas payer; `listPaidOperations` and
  `reconcilePaidOperation` report it, reconciliation uses it, and resuming a reserving
  operation with another payer is refused. `selectApplicationGasPayer(store, wallets,
  {resume: requestId})` returns the recorded payer from the pool.

- `recoverPaidOperation(config, requestId)` opens the read-only `recover` /
  `recoverIbePartials` of an `executing` or `executed` operation without a resume or holder.

- `createBrowserKeeperRecoveryTransport({allowLocalHttp: true})` permits plain HTTP to
  loopback and private hosts for local development (default off).

- `PaidOperationRecoveryError` code `aborted`: a caller abort of a journaled step that sent
  nothing uncertain is resumable (unless the payment expired); an uncertain step keeps its
  own code. Aborts during the session previously rethrew the raw reason.

- `selectApplicationGasPayer(store, wallets)` (`tasra-sdk/app`) picks a dedicated gas payer
  from a small pool: payers with an unresolved reservation claim are skipped, payers idle in
  this process are preferred, and selection rotates round-robin for fairness.

- `PaidOperation.recoverIbePartials` recovers an uncertain `ibe-extract` fan-out: it reads
  each assigned contributor's retained result (stage `contributor`) with bounded
  concurrency until the payment's keeper threshold is met, decodes the partials for the
  IBE combine helpers and reports the contributors that failed. Paid operation journals
  now retain the assigned contributors.

- A local paid-session holder receives the session's `{requestUri, qrPayload}` as the second
  argument of `makePresentation` and through an optional `present` hook
  (`PaidSessionRequestLink`), so applications no longer rebuild
  `${endpoint}/v1/request/${session}`.

- `paidOperation` accepts `onRequestId`, called with the reservation identity as soon as
  it is derived (before witnesses or reservation). `listPaidOperations(store, {phase})`
  (`tasra-sdk/app`) lists journaled operations by phase from a store index, without
  depending on the store's key scheme.

- `PaidOperationRecoveryError` carries a stable `code` (`PaidOperationErrorCode`) and
  `resumable`, so applications can tell a final refusal (committee or wallet refusal,
  HTTP 403/410, a provably failed reservation, an expired payment) from an interruption
  that `resumePaidOperation` can continue, without unwrapping causes. A reservation
  failure with nothing journaled is `reservation-refused` (nothing was sent).

- Prepaid fault clients (`tasra-sdk/chain`): `submitPrepaidFaultClaim` and
  `readPrepaidFaultStatus` for an accountant's fault witness, and
  `encodePrepaidFaultContest`, `contestPrepaidFault` (simulate, then send once) and
  `readPrepaidFaultResolution` for `PrepaidFaultOracle`. Local checks mirror the
  oracle's preconditions; nothing is retried.

- `tasra-sdk/app/browser`: `createIndexedDbStore`, an `ApplicationStore` over IndexedDB
  (strict-durability commits, plain-data values) with Web Locks shared across tabs and
  extension service workers, and fetch transports `createBrowserPaidAgentTransport`,
  `createBrowserKeeperRecoveryTransport` and `createBrowserRelayTransport`. The route,
  method, bearer, bound and reply checks are now one shared policy used by the Node and
  browser transports. `StoreLockedError` is also exported from the browser entry.

- `paidOperation` (`tasra-sdk/app`) runs one paid operation end to end: billing
  guard, discovery, creator-signed operation and intent, verified drawn witnesses
  (`fetchDrawnVerifierWitnesses`, `tasra-sdk/chain`), reservation with a caller gas
  payer, execution certificate, registered session (`drivePaidSession`, local or
  external wallet), verified grant and a once-only `execute` with keeper result
  `recover`. Every billable step is journaled before sending; an uncertain one throws
  `PaidOperationRecoveryError` and `resumePaidOperation` continues from the journal
  (on-chain reconciliation, never a second reservation, session or execution).
  `createMemoryStore` is an in-process store for tests. The fleet test driver now uses
  these APIs.

- Detect a slot's billing from the chain: `readBillingMode`, the per-slot caching
  `createBillingModeDetector` and `requirePrepaidSlot` (`tasra-sdk/chain`) read
  `Settlement.version()` and, on version 2, `prepaidEnabled(slot)` and
  `prepaidFromGenesis()` at one canonical block, answering `legacy`, `prepaid` or
  `unknown` (never a guess). `discoverPaidOperationContext` refuses a legacy or
  unreadable slot with `BillingModeError`, and an unfunded prepaid-from-genesis slot
  with `UnderfundedSlotError`. `readSlotFunding` works against a version 1
  Settlement (`settlementVersion: '1'`, no reservation). Legacy paths are unchanged.

- Honor `Retry-After`. `TasraHttpError.retryAfterMs` carries the parsed header;
  425 is retryable, and so is a 409/410/422 that sends the header. New
  `retryIdempotent` waits the service-requested time plus bounded jitter (never
  less), falls back to full-jitter backoff, and gives up when a wait exceeds the
  per-wait or total budget. `fetchHolderNonce` and `createRenewal` wait out a
  verifier capacity refusal (SP-11 429); renewal creation retries nothing else.
  Paid agent and keeper recovery transports report `retryAfterMs` on their
  refusals (`PaidAgentControlError.retryAfterMs`, `KeeperRecoveryError.retryAfterMs`)
  without resending anything.
- The registered relay submitter treats the relayer's busy refusals (full lane,
  full journal, unavailable shared budget: 422 `rejected` + `Retry-After`) as
  "not now": it re-sends the identical signed request to the same provider, at
  most `busyRetries` times (default 3, 10 s total wait). Nothing is re-signed, and
  the forwarder nonce still makes a repeat unable to execute twice. Other
  refusals, including the shared daily cap, are unchanged. `isRelayBusyReason`
  classifies a reason; `RelayTransport.relayExchange` (optional, implemented by
  the Node transport) reports status and `Retry-After`.

- Refresh the Settlement ABI from the current contract build: `initializePrepaid`,
  `prepaidBatch`, `prepaidFromGenesis` and `ZeroBatchId()` are additive. Add the
  `PrepaidFaultOracle` ABI (`prepaidFaultOracleAbi`, `CONTRACT_ABIS.PrepaidFaultOracle`)
  with its `PrepaidFaultResolved` event in the `slashing` category, and resolve the
  `PREPAID_FAULT_ORACLE` deployment key to it. Existing exports are unchanged.

- Expose the keeper's optional `NodeInfo.admin_auth` capability. `separate`
  reports an independent administrative issuer; `unconfigured` reports that
  administrative routes await operator configuration. An absent field is unknown.

- Add original-client keeper approvals to FROST, ECDSA, group decryption, IBE and
  paid dual-control creation. Application methods require the original execution
  certificate and signer; direct clients accept an independent chain approver.
  Complete outgoing bodies and assigned stage signatures are checked before dispatch.
  New source and genuine-signature regression cases await full SDK/native validation.
- Add completed keeper result recovery with a fresh signature by the original
  creator-certified client. Canonical historical creator, reserved TASRA and keeper
  roster checks precede signing; worker evidence and exact result commitments precede
  disclosure. The guarded Node transport permits only evidence and recovery POSTs.
  Reads neither start work nor submit a transaction, and never retry failed key work.
  New source and regression cases await the complete SDK and native validation gates.
- Add a guarded paid verifier-agent control transport for initialization, approvals
  and callback continuation, preserving consent/recovery HTTP statuses without
  automatic POST retries. OAuth artifacts use their own scoped POST and owner header.
- `prepareRegisteredPaidSession` authenticates the approved provider, checks original
  mined backing and canonical verifier policy, reconstructs complete client approval
  bodies and verifies wallet requests and completed quorum tokens. A lost creation
  reply is reconciled through an owner-authenticated read of the original context.
  OAuth proof preparation and submission retain the same original artifacts through
  uncertain outcomes. New source/regression coverage awaits full SDK/native gates.

- Client session initialization signatures bind the approved registered agent profile
  and complete client-built creation body, including its locally generated owner
  bearer. An identical request retains its session identity; initialization earns
  no operator fee and never exposes the private execution key.

- Client-owned execution certificate and stage approval helpers in
  `tasra-sdk/committee`. Creator consent binds a local Ed25519 public key to one
  payment; stage approvals bind the complete client-built body and independently
  authenticated operator. Private keys stay with the application. The helpers do
  not automatically authorize agent proposals or dispatch operations.

- `UnderfundedSlotError` identifies an exhausted slot during payment discovery and
  an accountant's HTTP 402 reservation refusal. It carries the slot ID and any
  observed available TASRA, without implying another transaction is safe to submit.

- Native dual-sign status exposes `uncertain` when a keeper has retained an execution
  latch without a terminal result. Approval stops without another signature request;
  polling raises `OperationOutcomeUnknownError` with the original request ID.
  Credential approval checks request status before requesting paid verification work.
- Payment intents support the distinct `dual-approve` billing action for credential
  approvals. It uses ordinal 6, preserving existing payment hashes, and cannot pay for
  a final keeper signature. Native dual-control clients carry a separate final Sign
  reservation, bind every approval to its commitment, and resume with the original
  reservation ID after an uncertain creation response. Application approval clients
  resolve the payment's assigned coordinator; credential approvals pay independently.
- Paid committee-token hashing and creator payment-intent helpers in `tasra-sdk/committee`.
  Wallet and OAuth session clients can carry an already reserved payment and its fixed
  presentation random. Session results reject changed or missing payment commitments.
  These helpers do not submit reservations or settle fees.
- `readSlotFunding`, `readPaidOperationReceipt` and `resolvePaidKeeperTarget` in
  `tasra-sdk/chain`: fresh canonical TASRA observations and discovery of the signed
  coordinator, including current sharing, registered identity and creator-signature checks.
  The bundled Settlement ABI now targets v2, including prepaid calls and the changed
  legacy settlement selectors with base cursors. Legacy v1 settlement writes require
  their version-specific ABI.
- `reservePaidOperation` requests matching accountant quotes, checks creator consent and
  canonical contract simulation, then submits one gas-capped reservation with mandatory
  durable recovery checkpoints. Uncertain outcomes retain the request ID and any known
  transaction hash; the helper never automatically resubmits or changes payment identity.
- Registered verifier-agent sessions preserve prepaid intent/random and reject changed
  audience, expiry, wallet nonce context or returned payment commitment. Paid discovery
  never falls back to another provider. Settled payments cannot route a new keeper operation.
- Application ECDSA, FROST and IBE methods accept a reserved payment and fixed presentation
  random. They check canonical backing before and after authorization, preserve the payment
  commitment and route only to its selected coordinator or contributors. Returned signatures
  and IBE shares retain the existing cryptographic verification.
- `createPaidReservationJournal` adapts a durable application store to reservation checkpoints,
  preserving creator intent, transaction and private session context. Exclusive preparation
  refuses duplicate attempts across processes; restart reads never authorize resubmission.
- `discoverPaidOperationContext` reads the current keeper assignment and anchored verifier
  context before creator signing. It checks approved beacon pointers, explicit verifier
  defaults, eligible workers and positive TASRA funding at one fresh canonical block.
  Discovery, funding and receipt helpers snapshot caller inputs before asynchronous reads.
- `reconcilePaidReservation` verifies a saved transaction after restart without resubmitting.
  It checks the complete transaction identity, historical creator consent, canonical inclusion,
  confirmation depth and exact reservation backing, including expired or already settled intents.
  Reverts report native gas separately and do not assert that no other reservation exists.
- `reserveApplicationPayment` coordinates reservations through a durable lock per chain and
  gas payer. Uncertain submissions block further reservations across process restarts;
  `reconcileApplicationPayment` releases the payer only after verifying the original mined
  transaction. A retained nonce floor refuses stale RPC nonces. All callers must share one
  store and a dedicated payer; unrelated wallet transactions are outside this coordination.

### Fixed

- Locally signed reservations are decoded and their signer, destination, calldata, chain,
  nonce, value and gas verified before broadcast. Gas-payer inputs are pinned before awaits;
  expiry is rechecked after signing. Lost or false RPC replies retain the computed hash in
  the uncertainty error, without retrying the transaction.

## [0.3.0] — 2026-10-03

A minor bump: a public option is removed.

### Removed
- `clientSigner` on `requestCommitteeToken` / `committeeSignRequest` / `committeeDecryptRequest` /
  `ibeExtractRequest` and on `createCommitteeSlotClient`, with `ClientSigner` and
  `ed25519ClientSigner`. They put `client_pubkey` + `client_signature` into the keeper's
  `/v1/committee/sign`, `/v1/committee/decrypt` and `/v1/shards/ibe/extract` bodies - fields the
  keeper retired when request binding moved INTO the compound token (`request_hash` +
  `BindingStrength`, enforced by the keeper under `require_request_binding`). The keeper had been
  silently dropping them; since 2026-10-03 it refuses any undeclared field with a 422, so the
  option would now make every call fail. Nothing is lost: the holder binding the option claimed
  to provide is carried by the token on every call already. `clientBindingHash` (a pure
  function pinned by the conformance vectors) stays exported.
- `credentials` on `verifyPresentation`'s body type: the verifier's `VerifyBody` declares only
  `dcql_rule` and `presentation` and refuses anything else.

### Changed
- The committee sign / decrypt / extract bodies are asserted to carry ONLY the keys the keeper
  declares (`test/committee.one-call.ts`, `test/committee.guards.ts`) - the SDK-side mirror of the
  keeper's strict-body test.
- `verify:security` runs `scripts/audit.mjs`: `npm audit` at high/critical with EXPLICIT, dated,
  per-advisory exceptions in `security/audit-exceptions.json` (an expired or no-longer-matching
  exception fails the gate), instead of a lowered audit level. One exception is recorded:
  GHSA-ch52-4w7c-c8xp on `http-cache-semantics`, a build-time dependency of the docs site's
  `astro` with no patched release; it does not reach the published package.

## [0.2.4] — 2026-10-01

### Fixed

- Point npm package repository, issues, and homepage metadata to the publishing
  GitHub repository.
- Make the funding tutorial resolve the EURC token from the verified BondingCurve
  when the Fuji release manifest omits a separate token entry; reject conflicting
  token addresses before writes.
- Let the Fuji application examples proceed with 0.05 AVAX of creator gas and
  use a purchase amount that meets the documented 1 TSRA minimum.
- Avoid failing a consumer's install when Git is unavailable.
- Update the development Next.js dependency past the `next/og` security advisory.

## [0.2.3] — 2026-09-30

### Added

- Additive `tasra-sdk/app` entry for typed slot operations, public EVM address lookup,
  exact-operation authorization, a registered wallet adapter and viem accounts.
- Durable prepared creation journals with known-transaction recovery and explicit
  refusal to retry an uncertain submission.
- Native FROST approval lifecycle, canonical approval payloads, strict IBE extraction,
  and operation receipt preservation/verification.
- Complete encrypted-notes, document-signing and native approval TypeScript examples,
  application guides and migration notes.

- `committeeSignEoaDigest` in `tasra-sdk/committee` for request-bound threshold
  Ethereum signing with verifier-agent compound tokens and membership proofs.
- SDK-only shared-account example that creates and provisions a tECDSA slot,
  confirms Alice/Bob transactions, and verifies Mallory's server-side denial.
- Generated API reference and explicit SDK/deployment compatibility guidance.

### Changed

- All 11 application-building skills lead with the current task workflow;
  specialized and compatibility details are available in supporting references.
- The shared-account tutorial always demonstrates durable prepared creation.
- The slot-provisioning example uses the creator's signature instead of an admin JWT.

### Fixed

- Point npm package repository, issues, and homepage metadata to the publishing
  GitHub repository.
- Make the funding tutorial resolve the EURC token from the verified BondingCurve
  when the Fuji release manifest omits a separate token entry; reject conflicting
  token addresses before writes.
- Let the Fuji application examples proceed with 0.05 AVAX of creator gas and
  use a purchase amount that meets the documented 1 TSRA minimum.
- Update the development Next.js dependency past the `next/og` security advisory.
- Keep recovery salts out of public tutorial evidence; select public creation
  references explicitly.
- Align note identity/result guidance with the API and include a complete standalone
  Node TypeScript configuration.
- Point skills and onboarding docs to the published Fuji deployment pointer,
  manifest checksum and service URLs in `t3foundry/tasra-releases`; document
  bootstrap from a pinned repository commit.
- Narrow slot-creation results before reading the transaction hash in the skill's
  direct/commit-reveal example.

Install `tasra-sdk@latest` from npm. Network operations require compatible contracts
and services selected through a verified tasra-releases manifest.

## [0.2.2] — 2026-09-23

### Fixed

- Accept registered wallet Request Objects without `transaction_data`, while
  preserving operation and nonce binding checks. When `transaction_data` is present,
  continue to require exactly one entry matching the authorized operation, including
  its description.

## [0.2.1] — 2026-09-22

### Fixed

- Treat relay attempts with a consumed nonce outside the 10,000-block reconciliation
  window as terminal (`unresolvable`) and release the pending signer lock instead of
  retrying forever. Export the `RelayReconciliation` result type from `tasra-sdk/chain`.
  An unresolvable outcome does not prove that the operation failed; callers must check
  the resulting chain state before repeating the operation.

## [0.2.0] — 2026-09-22

### Added

- Per-commitment accountant seeds for faster slot creation on compatible deployments,
  with beacon-epoch fallback when a seed is unavailable.
- `requestSlotSeed`, `resolveAccountantUrls`, `ACCOUNTANT_TAG`, and the
  `SlotSeed`, `SlotSeedOptions`, and `CommitRevealOptions` types in `tasra-sdk/chain`.
- Seed-request options and a `seeded` result flag on `createSlotCommitReveal`.

### Changed

- Commit/reveal slot creation tries a seeded reveal before waiting for the beacon.
  A failed seeded reveal through a relay propagates its error to preserve relay retries.
- KeyRegistry ABI includes seeded reveal methods, `commitSeedDigest`, and related
  events and errors.

## [0.1.0]

Initial release of `tasra-sdk`: a TypeScript access layer for the Tasra network.
