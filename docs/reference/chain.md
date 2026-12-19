# @t3foundry/tasra-sdk/chain

Generated from public TypeScript exports.

[SDK reference](README.md) · [Task guides](../README.md) · [Errors](../errors.md)

## Classes

Clients, adapters and error classes.

<details>
<summary>Browse 18 classes</summary>

- [AgentSessionCreationUnknownError](#agentsessioncreationunknownerror)
- [CreatorReadError](#creatorreaderror)
- [CustodyHealthError](#custodyhealtherror)
- [RelayExecutionRevertedError](#relayexecutionrevertederror)
- [RelayOperationConflictError](#relayoperationconflicterror)
- [RelayOutcomeUnknownError](#relayoutcomeunknownerror)
- [RelayRawOutcomeUnknownError](#relayrawoutcomeunknownerror)
- [RelaySignerBusyError](#relaysignerbusyerror)
- [RelaySupersededError](#relaysupersedederror)
- [ReshareRosterError](#resharerostererror)
- [RotationLockError](#rotationlockerror)
- [RuleAmendmentError](#ruleamendmenterror)
- [SlotCommitmentExpiredError](#slotcommitmentexpirederror)
- [SlotCreationDepositError](#slotcreationdepositerror)
- [SlotHandoffError](#slothandofferror)
- [SlotRevealNotYetError](#slotrevealnotyeterror)
- [SlotSeedUnavailableError](#slotseedunavailableerror)
- [StaleEpochError](#staleepocherror)

</details>

### AgentSessionCreationUnknownError

Session creation may have reached the provider, so automatic retry is unsafe.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredAgent.ts#L107)

Import: `import {AgentSessionCreationUnknownError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class AgentSessionCreationUnknownError {
    constructor(profile: Readonly<ApprovedAgentProfile>, cause?: unknown);
}
```

- ` readonly profile: Readonly<ApprovedAgentProfile>; ` — Approved verifier-agent profile whose session creation outcome is unknown.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### CreatorReadError

A creator read that failed, or a reply that was not accepted.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L133)

Import: `import {CreatorReadError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class CreatorReadError {
    constructor(code: CreatorReadErrorCode, message: string, opts?: {
        status?: number;
        keeperCode?: string;
        retryable?: boolean;
        cause?: unknown;
    });
}
```

- ` readonly code: CreatorReadErrorCode; ` — Refusal category; never infer it from the message.

- ` readonly status?: number; ` — HTTP status of a keeper refusal.

- ` readonly keeperCode?: string; ` — The keeper's stable refusal code (for example `not_creator`, `auth_replayed`, `statement_log_off`).

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### CustodyHealthError

A custody-health reply that was not counted, or a slot that could not be read.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L99)

Import: `import {CustodyHealthError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class CustodyHealthError {
    constructor(code: CustodyHealthErrorCode, message: string, opts?: {
        operator?: Address;
        cause?: unknown;
    });
}
```

- ` readonly code: CustodyHealthErrorCode; ` — Refusal category; never infer it from the message.

- ` readonly operator?: Address; ` — Operator whose reply was refused, when the refusal is about one keeper.

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### RelayExecutionRevertedError

A relayed request executed inside a forwarder batch and its inner call reverted. This is a
definitive failure: the forwarder nonce is spent, the call had no effect and the signer is free
to sign another operation.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L213)

Import: `import {RelayExecutionRevertedError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class RelayExecutionRevertedError {
    constructor(attempt: RelayAttempt, receipt: RelayReceipt);
}
```

- ` readonly attempt: RelayAttempt; ` — Signed relay attempt whose call reverted.

- ` readonly receipt: RelayReceipt; ` — Verified batch transaction that executed and reverted the request.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### RelayOperationConflictError

The name already belongs to another call: this call signed and sent nothing. The call the name was
first used for may have run, or may still run. Repeat that one with its original arguments to learn
what became of it: the same work under a new name could be done twice.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayOperation.ts#L62)

Import: `import {RelayOperationConflictError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class RelayOperationConflictError {
    constructor(operation: string, detail: string);
}
```

- ` readonly operation: string; ` — The name that is taken.

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### RelayOutcomeUnknownError

A relay request has no verified terminal result and must be reconciled before replacement.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L201)

Import: `import {RelayOutcomeUnknownError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class RelayOutcomeUnknownError {
    constructor(attempt: RelayAttempt, reason?: string);
}
```

- ` readonly attempt: RelayAttempt; ` — Persisted signed relay attempt whose execution outcome remains unknown.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### RelayRawOutcomeUnknownError

A raw relay request has no proven outcome: reconcile it before signing another operation.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L172)

Import: `import {RelayRawOutcomeUnknownError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class RelayRawOutcomeUnknownError {
    constructor(attempt: RelayRawAttempt, reason?: string);
}
```

- ` readonly attempt: RelayRawAttempt; ` — Signed raw attempt (id, envelope digest and request) whose outcome remains unknown.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### RelaySignerBusyError

Nothing of this call was signed or sent. Another forwarded request of the same signer left this
process and is not decided yet, and a request signed now would take the forwarder nonce that one
can still use. Unlike `RelayOutcomeUnknownError`, this error is about a call that has no signed
request of its own: there is nothing to keep and nothing to reconcile for it. Call again once the
blocking request is decided; while it can still run, that is at the latest when a block's time
is past `blocking.deadline`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L240)

Import: `import {RelaySignerBusyError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class RelaySignerBusyError {
    constructor(blocking: {
        readonly id: Hex;
        readonly deadline: number;
    }, reason?: string);
}
```

**blocking** — The undecided request that holds the signer: its id and the Unix seconds of its deadline.

```ts
readonly blocking: {
    readonly id: Hex;
    readonly deadline: number;
};
```

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### RelaySupersededError

Another request of the same signer spent this request's forwarder nonce. This request never ran
and never can: a definitive result, unlike an unknown outcome, and unlike an expiry the nonce is
gone. The signer is free; signing the same call again makes a new request at the next nonce.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L225)

Import: `import {RelaySupersededError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class RelaySupersededError {
    constructor(attempt: RelayAttempt, txHash: Hex);
}
```

- ` readonly attempt: RelayAttempt; ` — Signed relay attempt that lost its nonce.

- ` readonly txHash: Hex; ` — Transaction in which the other request spent the nonce.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### ReshareRosterError

A reshare roster refused before any vote was signed.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/reshareRoster.ts#L25)

Import: `import {ReshareRosterError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class ReshareRosterError {
    constructor(code: ReshareRosterErrorCode, message: string, opts?: {
        staying?: number;
        k?: number;
    });
}
```

- ` readonly code: ReshareRosterErrorCode; ` — Refusal category; never infer it from the message.

- ` readonly staying?: number; ` — Current members the roster keeps; set for `keeps-too-few`.

- ` readonly k?: number; ` — Current threshold the roster must keep; set for `keeps-too-few`.

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### RotationLockError

A lock or rotation refused before signing, or a lock the chain did not show after it mined.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L52)

Import: `import {RotationLockError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class RotationLockError {
    constructor(code: RotationLockErrorCode, slotId: Hex, message: string, opts?: {
        cause?: unknown;
    });
}
```

- ` readonly code: RotationLockErrorCode; ` — Refusal category; never infer it from the message.

- ` readonly slotId: Hex; ` — Slot the refused call targeted.

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### RuleAmendmentError

A rule-amendment call refused before signing, or an amendment that did not reach the state the
caller asked for. Retryable only for `timelock`, `below-threshold` and `timeout`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/ruleAmendmentCore.ts#L70)

Import: `import {RuleAmendmentError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class RuleAmendmentError {
    constructor(code: RuleAmendmentErrorCode, slotId: Hex, message: string, details?: RuleAmendmentErrorDetails);
}
```

- ` readonly code: RuleAmendmentErrorCode; ` — Refusal category; never infer it from the message.

- ` readonly slotId: Hex; ` — Slot the refused call targeted.

- ` readonly pendingVersion?: number; ` — Version of the amendment already pending on chain.

- ` readonly pendingCommitment?: Hex; ` — Salted commitment of the amendment already pending on chain.

- ` readonly hasGuardian?: boolean; ` — Whether the slot has a guardian that could veto the pending amendment.

- ` readonly notBefore?: number; ` — Chain time (Unix seconds) from which the pending amendment may activate.

- ` readonly chainTime?: number; ` — Latest block timestamp (Unix seconds) the check was made against.

- ` readonly have?: number; ` — Keeper adoption votes recorded for the pending amendment.

- ` readonly need?: number; ` — Keeper adoption votes activation needs.

- ` readonly results?: readonly KeeperProvisionResult[]; ` — Per-keeper delivery outcomes, when the refusal came from rule delivery.

- ` readonly phase?: string; ` — Orchestrator phase that was running when the refusal was raised.

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### SlotCommitmentExpiredError

A creation may keep its slot/rule inputs, but needs a durably saved new commit salt.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/commitmentRecovery.ts#L10)

Import: `import {SlotCommitmentExpiredError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class SlotCommitmentExpiredError {
    constructor(chainId: number, keyRegistry: Address, slotId: Hex, commitment: Hex, creator: Address, salt: Hex);
}
```

- ` readonly chainId: number; ` — Chain containing the expired creation commitment.

- ` readonly keyRegistry: Address; ` — KeyRegistry contract that stores the commitment.

- ` readonly slotId: Hex; ` — Slot identifier reserved by the original creation intent.

- ` readonly commitment: Hex; ` — Expired commit-reveal commitment hash.

- ` readonly creator: Address; ` — Account that submitted the original commitment.

- ` readonly salt: Hex; ` — Original private commit salt; preserve it until outstanding requests are reconciled.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### SlotCreationDepositError

The registry charges a slot creation deposit (AR-15) and the creator holds less TSRA than it.
Raised before anything is approved or committed, so retrying after acquiring TSRA is free. The
deposit is credited to the new slot's Settlement balance on the reveal; a commitment left to
expire forfeits it.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/commitmentRecovery.ts#L54)

Import: `import {SlotCreationDepositError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class SlotCreationDepositError {
    constructor(deposit: bigint, balance: bigint, creator: Address, token: Address);
}
```

- ` readonly deposit: bigint; ` — Deposit the commit would pull, in TSRA base units.

- ` readonly balance: bigint; ` — The creator's TSRA balance.

- ` readonly creator: Address; ` — Account that would pay the deposit.

- ` readonly token: Address; ` — Token the registry pulls (`NodeRegistry.token()`).

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### SlotHandoffError

A hand-off refused before signing, or one that did not reach the state the caller asked for.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotHandoff.ts#L40)

Import: `import {SlotHandoffError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class SlotHandoffError {
    constructor(code: SlotHandoffErrorCode, slotId: Hex, message: string, opts?: {
        cause?: unknown;
    });
}
```

- ` readonly code: SlotHandoffErrorCode; ` — Refusal category; never infer it from the message.

- ` readonly slotId: Hex; ` — Slot the refused call targeted.

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### SlotRevealNotYetError

An existing beacon-epoch commitment (made by an older SDK) cannot be revealed yet. The check is made
once; the SDK never waits for the epoch. Resume the same creation once the beacon reaches `targetEpoch`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/commitmentRecovery.ts#L65)

Import: `import {SlotRevealNotYetError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class SlotRevealNotYetError {
    constructor(slotId: Hex, commitment: Hex, targetEpoch: number, currentEpoch: number, expiryEpoch: number);
}
```

- ` readonly slotId: Hex; ` — Slot identifier reserved by the creation intent.

- ` readonly commitment: Hex; ` — The epoch-path commitment.

- ` readonly targetEpoch: number; ` — First beacon epoch in which it can be revealed.

- ` readonly currentEpoch: number; ` — Beacon epoch observed by the check.

- ` readonly expiryEpoch: number; ` — Last beacon epoch in which it can be revealed.

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### SlotSeedUnavailableError

No accountant seed could be had for a creation within the bounded window. There is no beacon-epoch
fallback: the epoch seed comes from the same accountant set, so waiting for it adds no liveness,
only up to two hours. `committed` says whether a commitment is already on chain.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/commitmentRecovery.ts#L24)

Import: `import {SlotSeedUnavailableError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class SlotSeedUnavailableError {
    constructor(detail: {
        slotId: Hex;
        committed: boolean;
        commitment: Hex;
        commitTx?: Hex;
        expiryEpoch?: number;
        failure: SlotSeedFailure;
    });
}
```

**detail** — Which creation, whether its commitment is on chain, and every accountant's last answer.

```ts
readonly detail: {
    slotId: Hex;
    committed: boolean;
    commitment: Hex;
    commitTx?: Hex;
    expiryEpoch?: number;
    failure: SlotSeedFailure;
};
```

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

### StaleEpochError

A rotation bound to an epoch (`rotateKey(slotId, reason, {expectedEpoch})`) that the slot has
already moved past: refused before signing, or reverted on chain as
`StaleEpoch(expectedEpoch, currentEpoch)`. Never retryable: the identical call is refused again.
Read the slot and decide afresh whether the key at `currentEpoch` needs rotating; after a retry
of your own rotation, `currentEpoch` above `expectedEpoch` usually means the first send landed.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L238)

Import: `import {StaleEpochError} from '@t3foundry/tasra-sdk/chain'`

```ts
declare class StaleEpochError {
    constructor(slotId: Hex, expectedEpoch: bigint, currentEpoch: bigint, opts?: {
        txHash?: Hex;
        cause?: unknown;
    });
}
```

- ` readonly code: "stale-epoch"; ` — Stable refusal category.

- ` readonly slotId: Hex; ` — Slot the refused rotation targeted.

- ` readonly expectedEpoch: bigint; ` — Epoch the caller decided to rotate.

- ` readonly currentEpoch: bigint; ` — Epoch the slot is at now.

- ` readonly txHash?: Hex; ` — Transaction that mined and reverted, when the refusal came from its receipt.

- ` readonly retryable: boolean; ` — `false` when retrying the identical request cannot succeed.

- ` name: string; `

- ` message: string; `

- ` stack?: string; `

- ` cause?: unknown; `

## Functions

Operations you can import and call.

<details>
<summary>Browse 113 functions</summary>

- [addressBookFromBroadcast](#addressbookfrombroadcast)
- [addressBookFromEnv](#addressbookfromenv)
- [addressBookFromManifest](#addressbookfrommanifest)
- [addressBookFromObject](#addressbookfromobject)
- [amendSlotRule](#amendslotrule)
- [applicationServiceProfilesDocument](#applicationserviceprofilesdocument)
- [assertAnchoredOauthSession](#assertanchoredoauthsession)
- [assertAnchoredWalletRequest](#assertanchoredwalletrequest)
- [assertEurcFaucetAllowed](#asserteurcfaucetallowed)
- [assertExpiredSlotCommitment](#assertexpiredslotcommitment)
- [assertRegisteredWalletRequest](#assertregisteredwalletrequest)
- [assertRelayVoucher](#assertrelayvoucher)
- [assertRelayVoucherIntent](#assertrelayvoucherintent)
- [assertVoucherBinding](#assertvoucherbinding)
- [assertVoucherIntentBinding](#assertvoucherintentbinding)
- [assessCustodyHealth](#assesscustodyhealth)
- [authenticateApprovedService](#authenticateapprovedservice)
- [awaitRegisteredVerifierAgentResult](#awaitregisteredverifieragentresult)
- [categoryFor](#categoryfor)
- [checkTecdsaReshareRoster](#checktecdsareshareroster)
- [createCommitteeSlotClient](#createcommitteeslotclient)
- [createHeadFollower](#createheadfollower)
- [createRawRelaySubmitter](#createrawrelaysubmitter)
- [createRegisteredAgentClient](#createregisteredagentclient)
- [createRegisteredRelaySubmitter](#createregisteredrelaysubmitter)
- [createRelaySession](#createrelaysession)
- [createRelaySessionKey](#createrelaysessionkey)
- [createSlotDrawReader](#createslotdrawreader)
- [createTasraChainClient](#createtasrachainclient)
- [createTasraWriteClient](#createtasrawriteclient)
- [creatorIdentityRef](#creatoridentityref)
- [creatorReadRequestBytes](#creatorreadrequestbytes)
- [creatorReadRequestDigest](#creatorreadrequestdigest)
- [creatorReadTypedData](#creatorreadtypeddata)
- [custodyStatementHash](#custodystatementhash)
- [custodyStatementIsCurrent](#custodystatementiscurrent)
- [decodeContractLogs](#decodecontractlogs)
- [decodeKeyRotationLockedLogs](#decodekeyrotationlockedlogs)
- [decodeRotationLockRevert](#decoderotationlockrevert)
- [deriveServiceId](#deriveserviceid)
- [drawnVerifierWitnesses](#drawnverifierwitnesses)
- [encodeServiceChallenge](#encodeservicechallenge)
- [encodeServiceManifest](#encodeservicemanifest)
- [eventNamesOf](#eventnamesof)
- [fetchDrawnVerifierWitnesses](#fetchdrawnverifierwitnesses)
- [followHeads](#followheads)
- [formatBps](#formatbps)
- [formatUnits](#formatunits)
- [formatWad](#formatwad)
- [generateClientKey](#generateclientkey)
- [hashServiceManifest](#hashservicemanifest)
- [headFollowerOf](#headfollowerof)
- [isRelayBusyReason](#isrelaybusyreason)
- [isRelayVoucherRefusal](#isrelayvoucherrefusal)
- [isRotationLocked](#isrotationlocked)
- [jsonSafe](#jsonsafe)
- [networkNameForChain](#networknameforchain)
- [observeNetworkManifest](#observenetworkmanifest)
- [openRegisteredOauthSession](#openregisteredoauthsession)
- [openRegisteredVerifierAgentSession](#openregisteredverifieragentsession)
- [parseApplicationServiceProfiles](#parseapplicationserviceprofiles)
- [parseCustodyStatement](#parsecustodystatement)
- [parseNetworkManifest](#parsenetworkmanifest)
- [parsePinnedNetworkManifest](#parsepinnednetworkmanifest)
- [parsePrometheus](#parseprometheus)
- [parseServiceChallenge](#parseservicechallenge)
- [permitOutcomeProof](#permitoutcomeproof)
- [provisionRule](#provisionrule)
- [provisionRuleTypedData](#provisionruletypeddata)
- [readApprovedServiceRecord](#readapprovedservicerecord)
- [readBeaconDrawState](#readbeacondrawstate)
- [readCreatorAuditRecords](#readcreatorauditrecords)
- [readCreatorMeteringStatements](#readcreatormeteringstatements)
- [readCurrentBeaconEpoch](#readcurrentbeaconepoch)
- [readCustodyHealth](#readcustodyhealth)
- [readRelaySessionMaxAge](#readrelaysessionmaxage)
- [readRotationLock](#readrotationlock)
- [readRuleAmendment](#readruleamendment)
- [readSlotHandoff](#readslothandoff)
- [readSlotSharing](#readslotsharing)
- [readSlotVerifierDraw](#readslotverifierdraw)
- [reconcileRelayAttempt](#reconcilerelayattempt)
- [reconcileRelayedPermit](#reconcilerelayedpermit)
- [relayEnvelopeDigest](#relayenvelopedigest)
- [relayEnvelopeHash](#relayenvelopehash)
- [relayRawRequestId](#relayrawrequestid)
- [relaySessionDigest](#relaysessiondigest)
- [relaySessionProofHash](#relaysessionproofhash)
- [requestSlotSeed](#requestslotseed)
- [requireAddress](#requireaddress)
- [requireVaultAddress](#requirevaultaddress)
- [resolveAccountantUrls](#resolveaccountanturls)
- [resolveNetworkProfile](#resolvenetworkprofile)
- [resolveSlotGroupKey](#resolveslotgroupkey)
- [resolveSlotKeeperUrls](#resolveslotkeeperurls)
- [resolveVerifierDirectory](#resolveverifierdirectory)
- [ruleCommitment](#rulecommitment)
- [serviceChallengeTypedData](#servicechallengetypeddata)
- [signPermitRelayCall](#signpermitrelaycall)
- [submitRegisteredOauthResponse](#submitregisteredoauthresponse)
- [truncateHex](#truncatehex)
- [unfollowHeads](#unfollowheads)
- [validateServiceChallenge](#validateservicechallenge)
- [validateServiceEndpoint](#validateserviceendpoint)
- [vaultKey](#vaultkey)
- [verifyCreatorAuditPage](#verifycreatorauditpage)
- [verifyCreatorStatementPage](#verifycreatorstatementpage)
- [verifyCustodyHealthReply](#verifycustodyhealthreply)
- [verifyCustodyStatement](#verifycustodystatement)
- [verifyMeteringStatement](#verifymeteringstatement)
- [verifyRuleCommitment](#verifyrulecommitment)
- [verifyServiceIdentity](#verifyserviceidentity)
- [verifyServiceManifest](#verifyservicemanifest)

</details>

### addressBookFromBroadcast

Build an AddressBook from a parsed Foundry broadcast run JSON. The last
deployment of a given contract name wins (re-deploys later in the run
override). Proxied contracts resolve to the proxy, which is the address
callers must actually talk to.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L160)

Import: `import {addressBookFromBroadcast} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function addressBookFromBroadcast(json: unknown): AddressBook;
```

| Parameter | Type | Description |
|---|---|---|
| ` json ` | ` unknown ` | Parsed Foundry broadcast artifact containing deployment transactions. |

Returns: ` AddressBook `.

### addressBookFromEnv

Parse supported deployment environment keys or a KEY=VALUE text blob into contract addresses. Empty values and entries that are not valid addresses are ignored. Prefer deployment addresses from a tasra-releases network manifest.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L264)

Import: `import {addressBookFromEnv} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function addressBookFromEnv(src: string | Record<string, string | undefined>): AddressBook;
```

| Parameter | Type | Description |
|---|---|---|
| ` src ` | ` string \| Record<string, string \| undefined> ` | Environment key-value object or serialized environment text. |

Returns: ` AddressBook `.

Return details: Address book keyed by canonical contract names.

### addressBookFromManifest

Planned and retired records can be displayed, but cannot configure a live client.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/manifest.ts#L159)

Import: `import {addressBookFromManifest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function addressBookFromManifest(manifest: NetworkManifest): AddressBook;
```

| Parameter | Type | Description |
|---|---|---|
| ` manifest ` | ` NetworkManifest ` | Network manifest whose lifecycle status must be active. |

Returns: ` AddressBook `.

### addressBookFromObject

Normalise an explicit object into an AddressBook (validates addresses).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L288)

Import: `import {addressBookFromObject} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function addressBookFromObject(obj: Record<string, string>): AddressBook;
```

| Parameter | Type | Description |
|---|---|---|
| ` obj ` | ` Record<string, string> ` | Object containing canonical contract names or supported environment aliases. |

Returns: ` AddressBook `.

### amendSlotRule

Amend a slot's rule end to end: propose (as the rule admin), deliver the rule to the keepers,
wait for their adoption votes, endorse when a guardian client is given, wait for chain time to
pass `notBefore`, activate, and confirm the active commitment on chain.

Resumable: a proposal already pending with this rule is not proposed again, and a rule already
active returns at once. Every refusal it can know in advance is raised before anything is signed.
It never activates on a timer alone: activation needs the observed votes AND chain time.

An amendable rule means whoever holds the admin key can change who may sign with this key,
without changing the key. Keep the admin key as safe as the slot itself. The guardian can veto
during the delay; without a guardian nobody can. Slots created without a rule admin can never
become amendable.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/ruleAmendment.ts#L131)

Import: `import {amendSlotRule} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function amendSlotRule(writer: TasraWriteClient, chain: TasraChainClient, a: AmendSlotRuleArgs): Promise<AmendSlotRuleResult>;
```

| Parameter | Type | Description |
|---|---|---|
| ` writer ` | ` TasraWriteClient ` | Write client of the slot's rule admin; it proposes and activates. |
| ` chain ` | ` TasraChainClient ` | Reader for the deployment that owns the slot. |
| ` a ` | ` AmendSlotRuleArgs ` | The amendment, its deliverer, an optional guardian client and wait controls. |

Returns: ` Promise<AmendSlotRuleResult> `.

### applicationServiceProfilesDocument

Publish only public approvals, with no runtime transport or private key material.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceProfiles.ts#L86)

Import: `import {applicationServiceProfilesDocument} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function applicationServiceProfilesDocument(profiles: ApplicationServiceProfiles): Record<string, unknown>;
```

| Parameter | Type | Description |
|---|---|---|
| ` profiles ` | ` ApplicationServiceProfiles ` | Application-approved service profiles to serialize without private runtime data. |

Returns: ` Record<string, unknown> `.

### assertAnchoredOauthSession

Check an `oauth` session before any access token or DPoP proof is sent for it. An OAuth session
has no signed Request Object, so the checks rest on the chain and on local derivation alone:
- the binding preimage names exactly this session's signed operation and, in session mode, this
  client's session key (and none otherwise);
- its draw context equals the slot's draw as the chain gives it, its committee is the one
  recomputed from it, and every drawn member is authenticated against the anchored root
  (as [assertAnchoredWalletRequest](#assertanchoredwalletrequest));
- the nonce is derived locally from that context, the request hash and the session key's
  thumbprint, and BOTH the nonce the agent answered at creation (the one the DPoP proof will
  carry) and the preimage's nonce must equal it.
Returns the verified nonce.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredOperation.ts#L295)

Import: `import {assertAnchoredOauthSession} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assertAnchoredOauthSession(session: RegisteredVerifierAgentOauthSession, status: SessionStatusResult, trust: SlotDrawTrust): string;
```

| Parameter | Type | Description |
|---|---|---|
| ` session ` | ` RegisteredVerifierAgentOauthSession ` | Authenticated `oauth` session bound to the signed operation. |
| ` status ` | ` SessionStatusResult ` | Session status carrying the operation binding preimage. |
| ` trust ` | ` SlotDrawTrust ` | The slot's draw at the session's epoch, read from the chain with authenticated members. |

Returns: ` string `.

### assertAnchoredWalletRequest

As [assertRegisteredWalletRequest](#assertregisteredwalletrequest), and re-anchored on the session's own verifier draw as
the CHAIN gives it, before anything is presented or a QR is shown. Nothing the agent reports
about its draw is taken on trust:
- the draw (`readSlotVerifierDraw` / `createSlotDrawReader`, for the slot and the epoch the
  session names) is the chain's: the epoch is the beacon's current or previous one, the seed is
  `seedAt(epoch)`, the root and size are the verifier set's `snapshotAt(epoch)`, the committee
  and quorum the slot's policy; the session's reported context must equal it field for field;
- the committee is recomputed locally from those values and must be the one the session names,
  with every drawn member's key proven against the anchored root (`trust.witnesses`);
- the Request Object must verify under the authenticated key of the member drawn to sign it,
  whatever key its DID document served;
- the nonce is derived locally from that anchored context (and, in session mode, this client's
  session key).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredOperation.ts#L214)

Import: `import {assertAnchoredWalletRequest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assertAnchoredWalletRequest(session: RegisteredVerifierAgentSession, ro: VerifiedRequestObject, status: SessionStatusResult, trust: SlotDrawTrust): void;
```

| Parameter | Type | Description |
|---|---|---|
| ` session ` | ` RegisteredVerifierAgentSession ` | Authenticated session bound to the signed operation. |
| ` ro ` | ` VerifiedRequestObject ` | Wallet request object as fetched from the session's `requestUri`. |
| ` status ` | ` SessionStatusResult ` | Session status carrying the operation binding preimage. |
| ` trust ` | ` SlotDrawTrust ` | The slot's draw at the session's epoch, read from the chain with authenticated members. |

Returns: ` void `.

### assertEurcFaucetAllowed

Recheck the actual RPC chain immediately before any faucet transaction.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/networks.ts#L89)

Import: `import {assertEurcFaucetAllowed} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assertEurcFaucetAllowed(profile: ResolvedNetworkProfile, actualChainId: number, actualEurcAddress: string): void;
```

| Parameter | Type | Description |
|---|---|---|
| ` profile ` | ` ResolvedNetworkProfile ` | Approved network profile and its mock-token faucet policy. |
| ` actualChainId ` | ` number ` | Chain ID read from the RPC immediately before the transaction. |
| ` actualEurcAddress ` | ` string ` | EURC contract address targeted by the mint transaction. |

Returns: ` void `.

### assertExpiredSlotCommitment

Read-only recovery gate. The caller must also reconcile every outstanding signed request.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/commitmentRecovery.ts#L78)

Import: `import {assertExpiredSlotCommitment} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assertExpiredSlotCommitment(chain: TasraChainClient, error: SlotCommitmentExpiredError): Promise<void>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment owning the expired commitment. |
| ` error ` | ` SlotCommitmentExpiredError ` | Saved commitment context to check before replacing its commit salt. |

Returns: ` Promise<void> `.

### assertRegisteredWalletRequest

Bind the wallet's signed request to the operation and authenticated session before disclosure.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredOperation.ts#L159)

Import: `import {assertRegisteredWalletRequest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assertRegisteredWalletRequest(session: RegisteredVerifierAgentSession, ro: VerifiedRequestObject, status: SessionStatusResult): void;
```

| Parameter | Type | Description |
|---|---|---|
| ` session ` | ` RegisteredVerifierAgentSession ` | Authenticated session bound to the signed operation. |
| ` ro ` | ` VerifiedRequestObject ` | Verified wallet request object whose claims will be presented. |
| ` status ` | ` SessionStatusResult ` | Session status carrying the operation binding preimage. |

Returns: ` void `.

### assertRelayVoucher

Validate voucher shape/binding before submission; signature, standing and status authority remain the relayer's gate.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayVoucher.ts#L105)

Import: `import {assertRelayVoucher} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assertRelayVoucher(raw: unknown, attempt: RelayAttempt, slotId: Hex): asserts raw is RelayVoucher;
```

| Parameter | Type | Description |
|---|---|---|
| ` raw ` | ` unknown ` | Wire voucher returned by the application's approved wallet flow. |
| ` attempt ` | ` RelayAttempt ` | Original signed forward request to which the voucher must be bound. |
| ` slotId ` | ` Hex ` | Independently approved sponsorship slot. |

Returns: ` asserts raw is RelayVoucher `.

### assertRelayVoucherIntent

Validate intent shape and exact request/chain/slot binding; creator authority is verified by the approved agent.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayVoucher.ts#L60)

Import: `import {assertRelayVoucherIntent} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assertRelayVoucherIntent(raw: unknown, attempt: RelayAttempt, slotId: Hex): asserts raw is RelayVoucherIntent;
```

| Parameter | Type | Description |
|---|---|---|
| ` raw ` | ` unknown ` | Sponsor intent received from the authenticated approved relayer. |
| ` attempt ` | ` RelayAttempt ` | Original signed forward request, retained before wallet authorization. |
| ` slotId ` | ` Hex ` | Independently approved sponsorship slot. |

Returns: ` asserts raw is RelayVoucherIntent `.

### assertVoucherBinding

The voucher checks shared by every relay sponsorship flow.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayVoucher.ts#L115)

Import: `import {assertVoucherBinding} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assertVoucherBinding(raw: unknown, attempt: RelayVoucherBinding, slotId: Hex): asserts raw is RelayVoucher;
```

| Parameter | Type | Description |
|---|---|---|
| ` raw ` | ` unknown ` | Wire voucher returned by the application's approved wallet flow. |
| ` attempt ` | ` RelayVoucherBinding ` | Digest and chain the voucher's token must bind. |
| ` slotId ` | ` Hex ` | Independently approved sponsorship slot. |

Returns: ` asserts raw is RelayVoucher `.

### assertVoucherIntentBinding

The intent checks shared by every relay sponsorship flow.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayVoucher.ts#L84)

Import: `import {assertVoucherIntentBinding} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assertVoucherIntentBinding(raw: unknown, attempt: RelayVoucherBinding, slotId: Hex): asserts raw is RelayVoucherIntent;
```

| Parameter | Type | Description |
|---|---|---|
| ` raw ` | ` unknown ` | Sponsor intent received from the authenticated approved relayer. |
| ` attempt ` | ` RelayVoucherBinding ` | Digest, chain and optional deadline the intent must bind. |
| ` slotId ` | ` Hex ` | Independently approved sponsorship slot. |

Returns: ` asserts raw is RelayVoucherIntent `.

### assessCustodyHealth

Classify a committee by its live members: `frozen` below `k`, `ok` when all are live or more
than one above `k`, `at_risk` otherwise. The keepers' reshare monitor rule with a margin of one.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L330)

Import: `import {assessCustodyHealth} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function assessCustodyHealth(live: number, k: number, n: number): CustodyHealthLevel;
```

| Parameter | Type | Description |
|---|---|---|
| ` live ` | ` number ` | Live committee members. |
| ` k ` | ` number ` | Signing threshold. |
| ` n ` | ` number ` | Committee size. |

Returns: ` CustodyHealthLevel `.

### authenticateApprovedService

Uncached, bounded discovery only. A result is a short-lived observation, not verifier-agent or gas authorization.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L260)

Import: `import {authenticateApprovedService} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function authenticateApprovedService(chain: TasraChainClient, approved: ServiceApproval, transport: ServiceDiscoveryTransport): Promise<AuthenticatedService>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Trusted chain reader for the service registry. |
| ` approved ` | ` ServiceApproval ` | Application-approved service identity, revision and manifest hash. |
| ` transport ` | ` ServiceDiscoveryTransport ` | Guarded HTTPS transport for manifest and identity requests. |

Returns: ` Promise<AuthenticatedService> `.

### awaitRegisteredVerifierAgentResult

Poll the original authenticated session only; no URL reconstruction or provider failover.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredOperation.ts#L73)

Import: `import {awaitRegisteredVerifierAgentResult} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function awaitRegisteredVerifierAgentResult(session: Pick<RegisteredVerifierAgentSession, 'sessionId' | 'requestHash' | 'poll'>, opts?: {
    intervalMs?: number;
    timeoutMs?: number;
} & WaitOpts): Promise<VerifierAgentResult>;
```

| Parameter | Type | Description |
|---|---|---|
| ` session ` | ` Pick<RegisteredVerifierAgentSession, 'sessionId' \| 'requestHash' \| 'poll'> ` | Previously opened authenticated session. |
| ` opts? ` | ` { intervalMs?: number; timeoutMs?: number; } & WaitOpts ` | Polling cadence, deadline, cancellation and phase notifications. |

Returns: ` Promise<VerifierAgentResult> `.

### categoryFor

Choose the event category, including event-specific overrides for a contract.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/events.ts#L69)

Import: `import {categoryFor} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function categoryFor(contract: ContractName, eventName: string): EventCategory;
```

| Parameter | Type | Description |
|---|---|---|
| ` contract ` | ` ContractName ` | Contract that emitted the event. |
| ` eventName ` | ` string ` | Decoded event name used for category overrides. |

Returns: ` EventCategory `.

### checkTecdsaReshareRoster

Check a threshold-ECDSA reshare proposal against the network's overlap rule before anything is signed: a
well-formed roster (`n` distinct addresses, `2 <= k <= n <= 50`, since threshold ECDSA needs at
least two signers) that keeps at least the current `k` members. Refuses `invalid-roster` and
`keeps-too-few` as a `ReshareRosterError`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/reshareRoster.ts#L79)

Import: `import {checkTecdsaReshareRoster} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function checkTecdsaReshareRoster(input: TecdsaReshareRosterInput): TecdsaReshareRosterPlan;
```

| Parameter | Type | Description |
|---|---|---|
| ` input ` | ` TecdsaReshareRosterInput ` | Current committee and threshold, and the proposed roster and threshold. |

Returns: ` TecdsaReshareRosterPlan `.

### createCommitteeSlotClient

Create registry-discovered threshold signing, encryption and decryption operations. Signing and decryption require holder credentials and proofs against an anchored verifier snapshot. Encryption needs only the public group key read from the chain. The master key is not reconstructed by these threshold operations.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/committeeClient.ts#L146)

Import: `import {createCommitteeSlotClient} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createCommitteeSlotClient(cfg: CommitteeSlotClientConfig): CommitteeSlotClient;
```

| Parameter | Type | Description |
|---|---|---|
| ` cfg ` | ` CommitteeSlotClientConfig ` | Chain reader and optional holder credentials and proof callbacks. |

Returns: ` CommitteeSlotClient `.

Return details: Committee client whose operations each take a slot ID.

### createHeadFollower

Create a head follower for `client`. It does nothing until started or fed.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/headFollower.ts#L95)

Import: `import {createHeadFollower} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createHeadFollower(client: PublicClient, options?: HeadFollowerOptions): HeadFollower;
```

| Parameter | Type | Description |
|---|---|---|
| ` client ` | ` PublicClient ` | Trusted client of the deployment (the same RPC the operation reads). |
| ` options? ` | ` HeadFollowerOptions ` | Finality, window, liveness and polling. |

Returns: ` HeadFollower `.

### createRawRelaySubmitter

One envelope signer per instance. Submissions are serialised and a request whose outcome is not
proven blocks every further signature until `reconcile` settles it.

Contract: the signed request is persisted before any endpoint receives it. The identical bytes
are re-sent to the same provider after a busy refusal; another provider is contacted only for a
call declared `replaySafe`. `submit` resolves when the caller's proof reads `executed`, throws a
plain error when it reads `void`, and otherwise throws [RelayRawOutcomeUnknownError](#relayrawoutcomeunknownerror)
carrying the attempt, after which nothing more is sent.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L256)

Import: `import {createRawRelaySubmitter} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createRawRelaySubmitter(chain: TasraChainClient, config: RawRelayConfig, wallet: WalletClient<Transport, Chain, Account>): {
    submit: (call: RelayRawCall) => Promise<RelayRawReceipt>;
    pendingAttempt: () => RelayRawAttempt | undefined;
    ready(): Promise<void>;
    reconcile(outcome: RelayRawOutcomeProof, timeoutMs?: number): Promise<RelayRawOutcome | undefined>;
};
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Trusted chain reader. |
| ` config ` | ` RawRelayConfig ` | Approved providers, durable persistence and limits. |
| ` wallet ` | ` WalletClient<Transport, Chain, Account> ` | Account-bound and chain-bound wallet that signs the envelope. |

Returns:

```ts
{
    submit: (call: RelayRawCall) => Promise<RelayRawReceipt>;
    pendingAttempt: () => RelayRawAttempt | undefined;
    ready(): Promise<void>;
    reconcile(outcome: RelayRawOutcomeProof, timeoutMs?: number): Promise<RelayRawOutcome | undefined>;
}
```

### createRegisteredAgentClient

Selection authenticates public metadata first. Once POSTed, never silently switch providers.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredAgent.ts#L233)

Import: `import {createRegisteredAgentClient} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createRegisteredAgentClient(chain: TasraChainClient, config: {
    profiles: readonly ApprovedAgentProfile[];
    transport: AgentTransport;
}): {
    restoreSession(input: AgentSessionRecovery, options?: {
        signal?: AbortSignal;
    }): Promise<RegisteredAgentSession>;
    createSession: (params: CreateSessionParams, options?: {
        profileIndex?: number;
        signal?: AbortSignal;
    }) => Promise<RegisteredAgentSession>;
    createOauthSession: (params: CreateSessionParams, options?: {
        profileIndex?: number;
        signal?: AbortSignal;
    }) => Promise<RegisteredOauthAgentSession>;
};
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the approved service registry. |
| ` config ` | ` { profiles: readonly ApprovedAgentProfile[]; transport: AgentTransport; } ` | Independently approved provider profiles and guarded HTTP transport. |

Returns:

```ts
{
    restoreSession(input: AgentSessionRecovery, options?: {
        signal?: AbortSignal;
    }): Promise<RegisteredAgentSession>;
    createSession: (params: CreateSessionParams, options?: {
        profileIndex?: number;
        signal?: AbortSignal;
    }) => Promise<RegisteredAgentSession>;
    createOauthSession: (params: CreateSessionParams, options?: {
        profileIndex?: number;
        signal?: AbortSignal;
    }) => Promise<RegisteredOauthAgentSession>;
}
```

### createRegisteredRelaySubmitter

Submit named calls of one signer through approved relayers, each operation at most once.

The name. Every call carries `operation`, the application's own id of what it is for. The same
name is the same operation, whenever and however often it is submitted, in this process or after
a restart; a new name is a new operation, also when its target and calldata are equal. A name
that already belongs to another call ends in `RelayOperationConflictError`.

The record. A signed request is saved in `store` under its name, and read back, before any
relayer receives it. A call whose name has a record first reads from the chain what became of
that request: executed returns its receipt and signs nothing; undecided throws
`RelayOutcomeUnknownError` for it, and with a session or a sponsorship the same signed bytes are
sent again; only a request that had no effect and can have none (it expired, lost its nonce to
another request, or reverted inside a batch) is replaced by a new one. A verified result is saved
as well. When only that last save fails, `submit` still returns the receipt: the record of the
request stays, and the next call reads the result from the chain again.

An uncertain outcome (a lost relayer answer, a status of `unknown`, a relay deadline) ends in
`RelayOutcomeUnknownError` carrying the signed attempt. Call again under the same name. Before
that point the IDENTICAL signed bytes may have been offered to up to three approved providers, by
design: the forwarder spends the request's nonce once, so the same request cannot execute twice
whoever sends it.

The signer. Submitters of one signer on one forwarder and chain share one queue within a process.
A signed request holds the signer from the moment before the first endpoint receives it until it
can no longer run. Another operation submitted meanwhile ends in `RelaySignerBusyError`, which
says that nothing of it was signed or sent and names the blocking request and its deadline.
Processes do not share the queue: two that sign for one account must not run the same operation
at the same time, so hold a lock of your own around the call.

A request is confirmed from its own `execute` transaction or from a forwarder batch
(`executeBatch`) that carries this request, to the pinned forwarder, with the forwarder's
log for its signer and nonce. A request that executed inside a batch and whose call reverted is
a definitive failure: `submit` throws `RelayExecutionRevertedError` and the signer is free.
So is a request whose nonce another request of the signer spent: `submit` throws
`RelaySupersededError`, and the same call can be signed again.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L788)

Import: `import {createRegisteredRelaySubmitter} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createRegisteredRelaySubmitter(chain: TasraChainClient, config: RegisteredRelayConfig, wallet: WalletClient<Transport, Chain, Account>): {
    submit: (to: Address, data: Hex, options: RelaySubmitOptions) => Promise<RelayReceipt>;
    standing: (to: Address, data: Hex, options: RelaySubmitOptions) => Promise<RelayCallStanding>;
    pendingAttempt: () => RelayAttempt | undefined;
    reconcile(): Promise<RelayReconciliation | undefined>;
};
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Trusted chain reader used for nonce and receipt verification. |
| ` config ` | ` RegisteredRelayConfig ` | Approved relay providers, pinned forwarder and recovery controls. |
| ` wallet ` | ` WalletClient<Transport, Chain, Account> ` | Account-bound and chain-bound wallet that signs forward requests. |

Returns:

```ts
{
    submit: (to: Address, data: Hex, options: RelaySubmitOptions) => Promise<RelayReceipt>;
    standing: (to: Address, data: Hex, options: RelaySubmitOptions) => Promise<RelayCallStanding>;
    pendingAttempt: () => RelayAttempt | undefined;
    reconcile(): Promise<RelayReconciliation | undefined>;
}
```

### createRelaySession

Open a relay session. Nothing is sent until the first submitter needs a voucher.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L257)

Import: `import {createRelaySession} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createRelaySession(config: RelaySessionConfig): RelaySession;
```

| Parameter | Type | Description |
|---|---|---|
| ` config ` | ` RelaySessionConfig ` | Chain, sponsorship slot, session key and the application's presentation callbacks. |

Returns: ` RelaySession `.

### createRelaySessionKey

Create a fresh relay session key: Ed25519 by default, held in memory only. `ES256` asks for a
NON-EXTRACTABLE WebCrypto P-256 key and falls back to an in-memory one where WebCrypto ECDSA is
missing. The private key is reachable through `sign` alone: it is not a property of the handle
and never appears in a persisted attempt, an error or a request.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L116)

Import: `import {createRelaySessionKey} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createRelaySessionKey(opts?: {
    alg?: 'Ed25519' | 'ES256';
}): Promise<RelaySessionKey>;
```

| Parameter | Type | Description |
|---|---|---|
| ` opts? ` | ` { alg?: 'Ed25519' \| 'ES256'; } ` | Key algorithm. |

Returns: ` Promise<RelaySessionKey> `.

### createSlotDrawReader

A reader of slot draws for session grants: for `(slot, epoch)` it reads the anchored draw from
the chain, fetches the epoch's verifier snapshot from an approved accountant, verifies every
leaf against the anchored root and returns the drawn verifiers' keys and membership proofs.
A verified result is kept per `(slot, epoch)` (an anchored epoch never changes); a failure is
never kept.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L240)

Import: `import {createSlotDrawReader} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createSlotDrawReader(config: SlotDrawReaderConfig): (slot: Hex, epoch: bigint, signal?: AbortSignal) => Promise<SlotDrawTrust>;
```

| Parameter | Type | Description |
|---|---|---|
| ` config ` | ` SlotDrawReaderConfig ` | - Chain client, deployment, snapshot hosts and the default verifier policy. |

Returns: ` (slot: Hex, epoch: bigint, signal?: AbortSignal) => Promise<SlotDrawTrust> `.

### createTasraChainClient

Create a read-only chain client with typed contract readers and windowed event queries. Configure addresses and the chain ID from a network manifest downloaded from tasra-releases.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/client.ts#L350)

Import: `import {createTasraChainClient} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createTasraChainClient(cfg: ChainClientConfig): TasraChainClient;
```

| Parameter | Type | Description |
|---|---|---|
| ` cfg ` | ` ChainClientConfig ` | RPC endpoint, deployed addresses, chain ID and optional batching limits. |

Returns: ` TasraChainClient `.

Return details: Client exposing the viem public client, readers, event queries and address book.

### createTasraWriteClient

Create an account-bound client for slot lifecycle, settlement and token transactions. Use deployed addresses and the chain ID from a tasra-releases network manifest.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L710)

Import: `import {createTasraWriteClient} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function createTasraWriteClient(cfg: WriteClientConfig): TasraWriteClient;
```

| Parameter | Type | Description |
|---|---|---|
| ` cfg ` | ` WriteClientConfig ` | RPC, manifest contract addresses, chain ID and an explicit signing account. |

Returns: ` TasraWriteClient `.

### creatorIdentityRef

The per-slot pseudonym a creator sees instead of an identity hash in decrypt and IBE audit rows:
`keccak256("keykeeper-creator-identity-ref:v1" ‖ u64 chain_id ‖ 32 slot ‖ 32 identity_sha256)`.
Compare it with a row's `identityRef` to test whether a known identity was used on the slot.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L355)

Import: `import {creatorIdentityRef} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function creatorIdentityRef(chainId: number, slotId: Hex, identitySha256: Uint8Array | Hex): Hex;
```

| Parameter | Type | Description |
|---|---|---|
| ` chainId ` | ` number ` | Chain of the slot. |
| ` slotId ` | ` Hex ` | 32-byte slot id. |
| ` identitySha256 ` | ` Uint8Array \| Hex ` | SHA-256 of the identity string (32 bytes, or its hex). |

Returns: ` Hex `.

### creatorReadRequestBytes

The canonical bytes of a read request under `keyRegistry` (`keykeeper-creator-read:v1`):
`u64 chain_id ‖ 20 key_registry ‖ 32 slot_id ‖ 20 audience ‖ u8 resource ‖ u64 from ‖ u64 to
‖ opt(u64 cursor) ‖ u32 limit ‖ u64 issued_at ‖ 16 nonce`, after the domain tag.
Throws a `TasraError` for a request the keeper would refuse for its widths, range, page or cursor.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L306)

Import: `import {creatorReadRequestBytes} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function creatorReadRequestBytes(request: CreatorReadRequest, keyRegistry: Address): Uint8Array;
```

| Parameter | Type | Description |
|---|---|---|
| ` request ` | ` CreatorReadRequest ` | Request to encode. |
| ` keyRegistry ` | ` Address ` | The deployment's KeyRegistry, the EIP-712 `verifyingContract`. |

Returns: ` Uint8Array `.

### creatorReadRequestDigest

keccak256 of [creatorReadRequestBytes](#creatorreadrequestbytes): the `payloadDigest` the creator signs and the
`request_digest` the keeper's page names.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L321)

Import: `import {creatorReadRequestDigest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function creatorReadRequestDigest(request: CreatorReadRequest, keyRegistry: Address): Hex;
```

| Parameter | Type | Description |
|---|---|---|
| ` request ` | ` CreatorReadRequest ` | Request to hash. |
| ` keyRegistry ` | ` Address ` | The deployment's KeyRegistry. |

Returns: ` Hex `.

### creatorReadTypedData

The EIP-712 `PresentationOperation` a creator (or its delegate) signs to authorize one read:
domain `Keykeeper Presentation` v1 on the KeyRegistry, action `read-metering` or `read-audit`,
`payloadDigest` = [creatorReadRequestDigest](#creatorreadrequestdigest).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L331)

Import: `import {creatorReadTypedData} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function creatorReadTypedData(input: {
    request: CreatorReadRequest;
    keyRegistry: Address;
    description: string;
    exp: number;
}): {
    domain: {
        name: string;
        version: string;
        chainId: number;
        verifyingContract: `0x${string}`;
    };
    types: {
        readonly PresentationOperation: readonly [
            {
                readonly name: "chainId";
                readonly type: "uint256";
            },
            {
                readonly name: "slotId";
                readonly type: "bytes32";
            },
            {
                readonly name: "action";
                readonly type: "string";
            },
            {
                readonly name: "payloadDigest";
                readonly type: "bytes32";
            },
            {
                readonly name: "description";
                readonly type: "string";
            },
            {
                readonly name: "exp";
                readonly type: "uint256";
            }
        ];
    };
    primaryType: "PresentationOperation";
    message: {
        chainId: bigint;
        slotId: `0x${string}`;
        action: string;
        payloadDigest: `0x${string}`;
        description: string;
        exp: bigint;
    };
};
```

| Parameter | Type | Description |
|---|---|---|
| ` input ` | ` { request: CreatorReadRequest; keyRegistry: Address; description: string; exp: number; } ` | The request, the KeyRegistry, the wallet-visible description and the expiry (Unix seconds, at most 300 s after `issuedAt`). |

Returns:

```ts
{
    domain: {
        name: string;
        version: string;
        chainId: number;
        verifyingContract: `0x${string}`;
    };
    types: {
        readonly PresentationOperation: readonly [
            {
                readonly name: "chainId";
                readonly type: "uint256";
            },
            {
                readonly name: "slotId";
                readonly type: "bytes32";
            },
            {
                readonly name: "action";
                readonly type: "string";
            },
            {
                readonly name: "payloadDigest";
                readonly type: "bytes32";
            },
            {
                readonly name: "description";
                readonly type: "string";
            },
            {
                readonly name: "exp";
                readonly type: "uint256";
            }
        ];
    };
    primaryType: "PresentationOperation";
    message: {
        chainId: bigint;
        slotId: `0x${string}`;
        action: string;
        payloadDigest: `0x${string}`;
        description: string;
        exp: bigint;
    };
}
```

### custodyStatementHash

`keccak256(domain || fields)`, every field fixed-width or length-prefixed and every optional
field tagged: the 32 bytes a keeper signs. Identical to the network's `custody_statement_hash`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L129)

Import: `import {custodyStatementHash} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function custodyStatementHash(s: CustodyStatement): Uint8Array;
```

| Parameter | Type | Description |
|---|---|---|
| ` s ` | ` CustodyStatement ` | Statement to hash; integers must be non-negative safe integers. |

Returns: ` Uint8Array `.

### custodyStatementIsCurrent

Whether a verified statement proves the keeper holds a share of the chain's current generation:
`current`, a share of the chain's key, at the chain's committee version. The rule the keepers
apply before retiring old shares.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L315)

Import: `import {custodyStatementIsCurrent} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function custodyStatementIsCurrent(s: CustodyStatement, chain: {
    committeeVersion: number;
    publicKey: Hex;
}): boolean;
```

| Parameter | Type | Description |
|---|---|---|
| ` s ` | ` CustodyStatement ` | A verified statement. |
| ` chain ` | ` { committeeVersion: number; publicKey: Hex; } ` | The chain's committee version and public key. |

Returns: ` boolean `.

### decodeContractLogs

Decode raw logs (already filtered to `address`) against `contract`'s ABI.
Non-matching / anonymous logs are skipped. `strict:false` tolerates logs
whose indexed topics can't be fully decoded.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/events.ts#L131)

Import: `import {decodeContractLogs} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function decodeContractLogs(contract: ContractName, address: Address, logs: Log[]): DecodedEvent[];
```

| Parameter | Type | Description |
|---|---|---|
| ` contract ` | ` ContractName ` | Contract ABI used to decode each log. |
| ` address ` | ` Address ` | Deployed emitting contract address. |
| ` logs ` | ` Log[] ` | Raw logs carrying topics, data and optional block metadata. |

Returns: ` DecodedEvent[] `.

### decodeKeyRotationLockedLogs

Decode every `KeyRotationLocked(bytes32 indexed slotId)` among `logs`. Other events are skipped.
A tECDSA slot is locked by its mode and may never emit one; use `isRotationLocked` for the state.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L225)

Import: `import {decodeKeyRotationLockedLogs} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function decodeKeyRotationLockedLogs(logs: readonly Log[], keyRegistry?: Address): KeyRotationLockedEvent[];
```

| Parameter | Type | Description |
|---|---|---|
| ` logs ` | ` readonly Log[] ` | Raw logs, from a receipt or `getLogs`. |
| ` keyRegistry? ` | ` Address ` | When given, logs from any other contract are skipped. |

Returns: ` KeyRotationLockedEvent[] `.

### decodeRotationLockRevert

Decode `RotationLocked()` or `TecdsaReshareKeepsTooFew(staying, k)` from an error or raw revert
data; `undefined` for anything else. Both are final: the identical call reverts again.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L194)

Import: `import {decodeRotationLockRevert} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function decodeRotationLockRevert(error: unknown): RotationLockRevert | undefined;
```

| Parameter | Type | Description |
|---|---|---|
| ` error ` | ` unknown ` | A viem or RPC error carrying revert data, or the revert data itself. |

Returns: ` RotationLockRevert | undefined `.

### deriveServiceId

Matches serviceIdFor on the proxy. Provider transfer does not change this ID.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/services.ts#L120)

Import: `import {deriveServiceId} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function deriveServiceId(chainId: bigint, registry: Address, creator: Address, salt: Hex): Hex;
```

| Parameter | Type | Description |
|---|---|---|
| ` chainId ` | ` bigint ` | EVM chain ID used in the registry identifier domain. |
| ` registry ` | ` Address ` | Deployed ServiceRegistry address. |
| ` creator ` | ` Address ` | Original provider address that registered the service. |
| ` salt ` | ` Hex ` | Provider-chosen 32-byte registration salt. |

Returns: ` Hex `.

### drawnVerifierWitnesses

Verify a snapshot artifact against the anchored draw and return the drawn members with
Merkle proofs. Every leaf is checked against the anchored root, operators are strictly
ordered and keys distinct; the draw is recomputed locally from the anchored seed.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/verifierSnapshot.ts#L85)

Import: `import {drawnVerifierWitnesses} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function drawnVerifierWitnesses(value: unknown, original: AnchoredVerifierDraw, registry: Address): VerifierWitness[];
```

| Parameter | Type | Description |
|---|---|---|
| ` value ` | ` unknown ` | Parsed artifact JSON from an approved host; untrusted. |
| ` original ` | ` AnchoredVerifierDraw ` | The slot's anchored verifier draw. |
| ` registry ` | ` Address ` | Independently approved VerifierSetRegistry address. |

Returns: ` VerifierWitness[] `.

### encodeServiceChallenge

Canonical wire encoding accepted by both responder implementations.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L175)

Import: `import {encodeServiceChallenge} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function encodeServiceChallenge(challenge: ServiceChallenge): Uint8Array;
```

| Parameter | Type | Description |
|---|---|---|
| ` challenge ` | ` ServiceChallenge ` | Validated challenge to encode in the protocol wire format. |

Returns: ` Uint8Array `.

### encodeServiceManifest

Canonical v1 bytes: fixed field order, compact ASCII JSON, one LF. No optional/unknown fields.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L106)

Import: `import {encodeServiceManifest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function encodeServiceManifest(manifest: ServiceManifest): Uint8Array;
```

| Parameter | Type | Description |
|---|---|---|
| ` manifest ` | ` ServiceManifest ` | Versioned service metadata to validate and encode canonically. |

Returns: ` Uint8Array `.

### eventNamesOf

The set of event names declared by a contract's ABI.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/events.ts#L83)

Import: `import {eventNamesOf} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function eventNamesOf(contract: ContractName): string[];
```

| Parameter | Type | Description |
|---|---|---|
| ` contract ` | ` ContractName ` | Contract whose vendored ABI supplies the event definitions. |

Returns: ` string[] `.

### fetchDrawnVerifierWitnesses

Fetch an epoch's verifier snapshot from the first approved accountant that serves a bounded,
identity-encoded JSON body (no redirects), and return the drawn witnesses for the draw.
A host whose artifact does not verify is skipped; the call fails if none does.
`waitForPublicationMs` defaults to zero. A positive value (at most 150000 ms)
permits paced reads only while every host returns 404, using the original
policy captured at entry. Invalid artifacts and other failures are not retried.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/verifierSnapshot.ts#L133)

Import: `import {fetchDrawnVerifierWitnesses} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function fetchDrawnVerifierWitnesses(hosts: readonly string[], original: AnchoredVerifierDraw, registry: Address, options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
    waitForPublicationMs?: number;
    fetch?: typeof fetch;
}): Promise<{
    witnesses: VerifierWitness[];
    artifact: unknown;
    host: string;
}>;
```

| Parameter | Type | Description |
|---|---|---|
| ` hosts ` | ` readonly string[] ` | Independently approved accountant origins, in preference order. |
| ` original ` | ` AnchoredVerifierDraw ` | The slot's anchored verifier draw. |
| ` registry ` | ` Address ` | Independently approved VerifierSetRegistry address. |
| ` options? ` | ` { signal?: AbortSignal; timeoutMs?: number; waitForPublicationMs?: number; fetch?: typeof fetch; } ` | Cancellation, per-host timeout (default 15000 ms), optional bounded publication wait and a fetch implementation. |

Returns:

```ts
Promise<{
    witnesses: VerifierWitness[];
    artifact: unknown;
    host: string;
}>
```

### followHeads

Follow `client`'s chain head: operations on this client then read block-pinned facts from
the followed tip and its pre-reads, falling back to RPC whenever the follower cannot vouch.
Replaces (and stops) a follower attached before. Returns the started follower.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/headFollower.ts#L240)

Import: `import {followHeads} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function followHeads(client: PublicClient, options?: HeadFollowerOptions): HeadFollower;
```

| Parameter | Type | Description |
|---|---|---|
| ` client ` | ` PublicClient ` | Trusted client of the deployment. |
| ` options? ` | ` HeadFollowerOptions ` | Finality (declare `instant` only for a chain whose accepted blocks are final), window, liveness, polling. |

Returns: ` HeadFollower `.

### formatBps

Format a basis-points integer (e.g. 1000) as a percentage string ("10%").

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/format.ts#L45)

Import: `import {formatBps} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function formatBps(bps: number | bigint): string;
```

| Parameter | Type | Description |
|---|---|---|
| ` bps ` | ` number \| bigint ` | Rate in basis points, where 100 basis points is one percent. |

Returns: ` string `.

### formatUnits

Format a token amount with thousands separators and truncated fractional digits.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/format.ts#L22)

Import: `import {formatUnits} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function formatUnits(value: bigint, decimals?: number, maxFractionDigits?: number): string;
```

| Parameter | Type | Description |
|---|---|---|
| ` value ` | ` bigint ` | Signed integer amount in token base units. |
| ` decimals? ` | ` number ` | Number of decimal places used by the token. |
| ` maxFractionDigits? ` | ` number ` | Maximum fractional digits retained without rounding. |

Returns: ` string `.

### formatWad

WAD (1e18 fixed-point) value to a decimal string, e.g. a price.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/format.ts#L55)

Import: `import {formatWad} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function formatWad(wad: bigint, maxFractionDigits?: number): string;
```

| Parameter | Type | Description |
|---|---|---|
| ` wad ` | ` bigint ` | Signed integer value scaled by 10 to the power of 18. |
| ` maxFractionDigits? ` | ` number ` | Maximum fractional digits retained without rounding. |

Returns: ` string `.

### generateClientKey

Fresh 0x-prefixed 32-byte private key for a new sovereign client account.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L677)

Import: `import {generateClientKey} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function generateClientKey(): Hex;
```

Returns: ` Hex `.

### hashServiceManifest

Hash the exact downloaded/published bytes; never parse and re-serialize before checking.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/services.ts#L145)

Import: `import {hashServiceManifest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function hashServiceManifest(bytes: Uint8Array): Hex;
```

| Parameter | Type | Description |
|---|---|---|
| ` bytes ` | ` Uint8Array ` | Exact canonical manifest bytes; do not parse and reserialize before hashing. |

Returns: ` Hex `.

### headFollowerOf

The follower attached to `client`, if any.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/headFollower.ts#L229)

Import: `import {headFollowerOf} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function headFollowerOf(client: PublicClient): HeadFollower | undefined;
```

| Parameter | Type | Description |
|---|---|---|
| ` client ` | ` PublicClient ` | Client the follower was attached to. |

Returns: ` HeadFollower | undefined `.

### isRelayBusyReason

True for a relayer refusal about its own load rather than the request: a full lane, a full
journal or an unavailable shared sponsorship budget. The relayer answers these 422 `rejected`
with `Retry-After` before journaling anything. "shared daily spend cap reached", quota and
policy refusals are not busy.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L107)

Import: `import {isRelayBusyReason} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function isRelayBusyReason(reason: unknown): boolean;
```

| Parameter | Type | Description |
|---|---|---|
| ` reason ` | ` unknown ` | The `reason` text of a relayer `rejected` status. |

Returns: ` boolean `.

### isRelayVoucherRefusal

Whether a relayer `rejected` reason refuses the voucher itself (the relayer's exact prefix
`voucher invalid: `), as opposed to policy, budget or load. Only this refusal starts a new
presentation.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L450)

Import: `import {isRelayVoucherRefusal} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function isRelayVoucherRefusal(reason: unknown): boolean;
```

| Parameter | Type | Description |
|---|---|---|
| ` reason ` | ` unknown ` | The `reason` text of a relayer `rejected` status. |

Returns: ` boolean `.

### isRotationLocked

Whether no rotation can change the slot's key: the creator locked it, or it is a threshold
ECDSA slot (locked by its mode). Refuses `no-slot` and `unsupported` as a `RotationLockError`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L134)

Import: `import {isRotationLocked} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function isRotationLocked(chain: TasraChainClient, slotId: Hex): Promise<boolean>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment that owns the slot. |
| ` slotId ` | ` Hex ` | Slot to read. |

Returns: ` Promise<boolean> `.

### jsonSafe

Recursively convert bigints to strings so a decoded event can be JSON
serialized / stored. Leaves everything else intact.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/events.ts#L167)

Import: `import {jsonSafe} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function jsonSafe<T>(value: T): unknown;
```

| Parameter | Type | Description |
|---|---|---|
| ` value ` | ` T ` | Value to convert recursively, including bigint and byte arrays. |

Returns: ` unknown `.

### networkNameForChain

Map a supported EVM chain ID to its network profile; reject unknown chains.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/networks.ts#L49)

Import: `import {networkNameForChain} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function networkNameForChain(chainId: number): NetworkName;
```

| Parameter | Type | Description |
|---|---|---|
| ` chainId ` | ` number ` | EVM chain ID to resolve to a supported profile. |

Returns: ` NetworkName `.

### observeNetworkManifest

Observe a single finalized block. This verifies code identity, not business wiring or audit quality.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/manifest.ts#L208)

Import: `import {observeNetworkManifest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function observeNetworkManifest(manifest: NetworkManifest, rpcUrl: string): Promise<{
    chainId: number;
    blockNumber: string;
    blockHash: `0x${string}`;
    observedAt: string;
    contracts: ContractObservation[];
    matches: boolean;
}>;
```

| Parameter | Type | Description |
|---|---|---|
| ` manifest ` | ` NetworkManifest ` | Manifest containing expected deployment addresses and code hashes. |
| ` rpcUrl ` | ` string ` | RPC endpoint for the same chain as the manifest. |

Returns:

```ts
Promise<{
    chainId: number;
    blockNumber: string;
    blockHash: `0x${string}`;
    observedAt: string;
    contracts: ContractObservation[];
    matches: boolean;
}>
```

### openRegisteredOauthSession

As [openRegisteredVerifierAgentSession](#openregisteredverifieragentsession), for an `oauth` session: the client
presents a DPoP-bound access token from its own identity provider instead of a wallet.
Check the session with [assertAnchoredOauthSession](#assertanchoredoauthsession) before any token or proof is sent.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredOperation.ts#L262)

Import: `import {openRegisteredOauthSession} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function openRegisteredOauthSession(client: Pick<ReturnType<typeof createRegisteredAgentClient>, 'createOauthSession'>, opts: Parameters<typeof openRegisteredVerifierAgentSession>[1]): Promise<RegisteredVerifierAgentOauthSession>;
```

| Parameter | Type | Description |
|---|---|---|
| ` client ` | ` Pick<ReturnType<typeof createRegisteredAgentClient>, 'createOauthSession'> ` | Registered agent client with independently approved providers. |
| ` opts ` | ` Parameters<typeof openRegisteredVerifierAgentSession>[1] ` | Exact operation, authorizing signer and optional delegation, session grant or cancellation. |

Returns: ` Promise<RegisteredVerifierAgentOauthSession> `.

### openRegisteredVerifierAgentSession

Sign once, authenticate an explicitly approved provider, and retain its pinned poll closure.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredOperation.ts#L38)

Import: `import {openRegisteredVerifierAgentSession} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function openRegisteredVerifierAgentSession(client: Pick<ReturnType<typeof createRegisteredAgentClient>, 'createSession'>, opts: OperationInput & {
    signer: TypedDataSigner;
    delegation?: PresentationDelegation;
    profileIndex?: number;
    signal?: AbortSignal;
    sessionGrant?: SessionGrantRequestWire;
}): Promise<RegisteredVerifierAgentSession>;
```

| Parameter | Type | Description |
|---|---|---|
| ` client ` | ` Pick<ReturnType<typeof createRegisteredAgentClient>, 'createSession'> ` | Registered agent client with independently approved providers. |
| ` opts ` | See detailed type below. | Exact operation, authorizing signer and optional delegation or cancellation. |

**` opts ` type**

```ts
OperationInput & {
    signer: TypedDataSigner;
    delegation?: PresentationDelegation;
    profileIndex?: number;
    signal?: AbortSignal;
    sessionGrant?: SessionGrantRequestWire;
}
```

Returns: ` Promise<RegisteredVerifierAgentSession> `.

### parseApplicationServiceProfiles

Parse the public, JSON-safe deployment approval file. Decimal revisions preserve uint64.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceProfiles.ts#L50)

Import: `import {parseApplicationServiceProfiles} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function parseApplicationServiceProfiles(value: unknown): ApplicationServiceProfiles;
```

| Parameter | Type | Description |
|---|---|---|
| ` value ` | ` unknown ` | Parsed approval object or its JSON text. |

Returns: ` ApplicationServiceProfiles `.

### parseCustodyStatement

Parse a statement as the network serializes it (snake case). Refuses unknown fields: they would
not be covered by the signature. Throws `CustodyHealthError` with code `malformed`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L193)

Import: `import {parseCustodyStatement} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function parseCustodyStatement(raw: unknown): CustodyStatement;
```

| Parameter | Type | Description |
|---|---|---|
| ` raw ` | ` unknown ` | The `attestation.statement` value of a reply. |

Returns: ` CustodyStatement `.

### parseNetworkManifest

Validate data only. Authenticity requires a trusted digest or signature separately.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/manifest.ts#L104)

Import: `import {parseNetworkManifest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function parseNetworkManifest(value: unknown): NetworkManifest;
```

| Parameter | Type | Description |
|---|---|---|
| ` value ` | ` unknown ` | Untrusted parsed JSON to validate against the supported manifest schema. |

Returns: ` NetworkManifest `.

### parsePinnedNetworkManifest

The digest must come from a verified release checksum file or application pin.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/manifest.ts#L148)

Import: `import {parsePinnedNetworkManifest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function parsePinnedNetworkManifest(text: string, expectedSha256: string): NetworkManifest;
```

| Parameter | Type | Description |
|---|---|---|
| ` text ` | ` string ` | Exact UTF-8 manifest text downloaded from tasra-releases. |
| ` expectedSha256 ` | ` string ` | Independently trusted lowercase SHA-256 digest of that text. |

Returns: ` NetworkManifest `.

### parsePrometheus

Parse finite numeric Prometheus samples into a map keyed by metric name and labels. Ignore comment lines and nonnumeric values; histogram buckets remain separate samples.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L209)

Import: `import {parsePrometheus} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function parsePrometheus(text: string): Record<string, number>;
```

| Parameter | Type | Description |
|---|---|---|
| ` text ` | ` string ` | Prometheus text exposition returned by a metrics endpoint. |

Returns: ` Record<string, number> `.

### parseServiceChallenge

Call only after enforcing the same limit while receiving the HTTP body.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L190)

Import: `import {parseServiceChallenge} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function parseServiceChallenge(bytes: Uint8Array): ServiceChallenge;
```

| Parameter | Type | Description |
|---|---|---|
| ` bytes ` | ` Uint8Array ` | UTF-8 challenge JSON bytes to decode and validate. |

Returns: ` ServiceChallenge `.

### permitOutcomeProof

The proof of a permit's outcome, read at ONE block. It always ends: a spent nonce is final, and
so is a passed deadline.

For a permit, `void` means that it can no longer take effect, not that it never ran: a permit
only sets an allowance, and the new permit a `void` leads to sets it again to the amount wanted.

- The owner's permit nonce has moved past the signed one and the allowance equals the permitted
  amount: `executed`.
- The nonce has moved and the allowance differs: the token's `Approval(owner, spender)` logs are
  read over the permit's own lifetime, from the attempt's `fromBlock` to the last block whose
  time is not past the permit deadline (the token refuses the permit in every later block),
  whatever the age of the record. A log for exactly the permitted amount: `executed` (the
  allowance was used or changed since), whoever sent that transaction. No such log found:
  `void`, because a spent nonce cannot run again; the detail says that the log was not found,
  which does not show whether the permit ran.
- The nonce has moved, the allowance differs and the lifetime holds more than 10000 blocks (or
  starts after the block read): `void`, with a detail saying that the lifetime was not searched.
  The permit may have run and its allowance been used since; either way it can no longer set
  the allowance.
- The nonce has not moved and the block's time is past the permit deadline: `void`, the token
  refuses the permit in every later block.
- Otherwise `undecided`: the permit can still run.

`void` rests on what the chain shows at the block read: a spent nonce, or an unused nonce past
the deadline. It never rests on a log that was not found; that only leaves `executed` unproven.

A log for the permitted amount is also what a direct `approve` of that amount, or another permit
for it, leaves. Reading `executed` for it is safe for the same reason: the allowance was set to
the amount wanted, and the call that spends it reads the allowance itself.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayPermit.ts#L183)

Import: `import {permitOutcomeProof} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function permitOutcomeProof(chain: TasraChainClient, permit: SignedPermit): RelayRawOutcomeProof;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Trusted chain reader. |
| ` permit ` | ` SignedPermit ` | The signed permit, as `signPermitRelayCall` returned it. |

Returns: ` RelayRawOutcomeProof `.

### provisionRule

Deliver the clear rule and its salt to every assigned keeper using creator authorization. Throws if any delivery fails; inspect cause.results for individual outcomes.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/provisionRule.ts#L207)

Import: `import {provisionRule} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function provisionRule(chain: TasraChainClient, args: ProvisionRuleArgs): Promise<ProvisionRuleResult>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment that owns the slot. |
| ` args ` | ` ProvisionRuleArgs ` | Rule, saved salt, creator signer and optional transport controls. |

Returns: ` Promise<ProvisionRuleResult> `.

Return details: Commitment and successful delivery results for every selected keeper.

### provisionRuleTypedData

Build the EIP-712 authorization a keeper verifies against the slot creator. The payload digest is the salted rule commitment.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/provisionRule.ts#L144)

Import: `import {provisionRuleTypedData} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function provisionRuleTypedData(input: {
    chainId: number;
    keyRegistry: Address;
    slotId: Hex;
    commitment: Hex;
    description: string;
    exp: number;
}): {
    domain: {
        name: string;
        version: string;
        chainId: number;
        verifyingContract: `0x${string}`;
    };
    types: {
        readonly PresentationOperation: readonly [
            {
                readonly name: "chainId";
                readonly type: "uint256";
            },
            {
                readonly name: "slotId";
                readonly type: "bytes32";
            },
            {
                readonly name: "action";
                readonly type: "string";
            },
            {
                readonly name: "payloadDigest";
                readonly type: "bytes32";
            },
            {
                readonly name: "description";
                readonly type: "string";
            },
            {
                readonly name: "exp";
                readonly type: "uint256";
            }
        ];
    };
    primaryType: "PresentationOperation";
    message: {
        chainId: bigint;
        slotId: `0x${string}`;
        action: string;
        payloadDigest: `0x${string}`;
        description: string;
        exp: bigint;
    };
};
```

| Parameter | Type | Description |
|---|---|---|
| ` input ` | ` { chainId: number; keyRegistry: Address; slotId: Hex; commitment: Hex; description: string; exp: number; } ` | Chain, registry, slot, commitment, consent description and expiry in Unix seconds. |

Returns:

```ts
{
    domain: {
        name: string;
        version: string;
        chainId: number;
        verifyingContract: `0x${string}`;
    };
    types: {
        readonly PresentationOperation: readonly [
            {
                readonly name: "chainId";
                readonly type: "uint256";
            },
            {
                readonly name: "slotId";
                readonly type: "bytes32";
            },
            {
                readonly name: "action";
                readonly type: "string";
            },
            {
                readonly name: "payloadDigest";
                readonly type: "bytes32";
            },
            {
                readonly name: "description";
                readonly type: "string";
            },
            {
                readonly name: "exp";
                readonly type: "uint256";
            }
        ];
    };
    primaryType: "PresentationOperation";
    message: {
        chainId: bigint;
        slotId: `0x${string}`;
        action: string;
        payloadDigest: `0x${string}`;
        description: string;
        exp: bigint;
    };
}
```

Return details: Typed data ready for the creator wallet to sign.

### readApprovedServiceRecord

Read metadata only after matching an explicit application approval. Never contacts the service.
This does not authenticate its endpoint, verify its manifest or authorize a verifier-agent
origin. Those checks must precede sending any credentials, session secrets or transactions.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/services.ts#L190)

Import: `import {readApprovedServiceRecord} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readApprovedServiceRecord(chain: ServiceRegistryChainReader, approval: ServiceApproval): Promise<{
    record: ServiceRecord;
    blockNumber: bigint;
}>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` ServiceRegistryChainReader ` | Trusted chain reader with ServiceRegistry access. |
| ` approval ` | ` ServiceApproval ` | Independently approved identity, owner, revision and manifest hash. |

Returns:

```ts
Promise<{
    record: ServiceRecord;
    blockNumber: bigint;
}>
```

### readBeaconDrawState

The beacon's latest epoch and its draw epoch ([BeaconDrawState](#beacondrawstate)) at ONE fresh observed head
(the followed tip when live, else `latest`), through block-pinned reads. The previous epoch's
snapshot is read only while the latest one is not anchored. Performs no transaction.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L117)

Import: `import {readBeaconDrawState} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readBeaconDrawState(client: PublicClient, deployment: BeaconDeployment): Promise<BeaconDrawState>;
```

| Parameter | Type | Description |
|---|---|---|
| ` client ` | ` PublicClient ` | - Trusted bounded Viem RPC client for the selected deployment. |
| ` deployment ` | ` BeaconDeployment ` | - Independently approved chain and contract addresses, the beacon and verifier set included. |

Returns: ` Promise<BeaconDrawState> `.

### readCreatorAuditRecords

Read one page of a slot's audit records of one kind from one assigned keeper, as the slot's
creator or its `read-audit` delegate (`POST /v1/audit/:id/by-creator`). Rows are newest first
over `[from, to)`; pass `cursor: page.nextCursor` for the next, older page until it is `null`.

Rows name the presentation's `vp_hash` as subject and an identity pseudonym
([creatorIdentityRef](#creatoridentityref)), never a stable holder identity, error text or raw identity hash.
The page is verified under the keeper's registered key as for
[readCreatorMeteringStatements](#readcreatormeteringstatements). Throws a [CreatorReadError](#creatorreaderror).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L791)

Import: `import {readCreatorAuditRecords} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readCreatorAuditRecords(chain: TasraChainClient, options: CreatorReadOptions & {
    resource: CreatorAuditResource;
    cursor?: number | null;
}): Promise<CreatorAuditPage>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment that owns the slot. |
| ` options ` | ` CreatorReadOptions & { resource: CreatorAuditResource; cursor?: number \| null; } ` | Slot, keeper, signer, kind of record, range, cursor and transport. |

Returns: ` Promise<CreatorAuditPage> `.

### readCreatorMeteringStatements

Read one page of a slot's metering statements from one assigned keeper, as the slot's creator
or its `read-metering` delegate (`POST /v1/metering/:id/statements/by-creator`).

The SDK reads the keeper's registered key and URL from NodeRegistry and checks that it is
assigned to the slot, signs one request bound to that keeper, and verifies the reply: the page
signature and every window statement under the registered key. Windows are ascending; resume
with `from: page.nextFrom` until it is `null`. A window's billed count is the per-subject
maximum across the slot's keepers, so read every assigned keeper to reconstruct a bill.
Throws a [CreatorReadError](#creatorreaderror); a keeper refusal carries its `status` and `keeperCode`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L774)

Import: `import {readCreatorMeteringStatements} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readCreatorMeteringStatements(chain: TasraChainClient, options: CreatorReadOptions & {
    windowSecs?: number;
}): Promise<CreatorStatementPage>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment that owns the slot. |
| ` options ` | ` CreatorReadOptions & { windowSecs?: number; } ` | Slot, keeper, signer, inclusive window range and transport; `windowSecs` pins the statement grid. |

Returns: ` Promise<CreatorStatementPage> `.

### readCurrentBeaconEpoch

The beacon's current epoch at a fresh observed head (the followed tip when live, else `latest`),
through a block-pinned read. Performs no transaction.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L89)

Import: `import {readCurrentBeaconEpoch} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readCurrentBeaconEpoch(client: PublicClient, deployment: BeaconDeployment, options?: {
    fresh?: boolean;
}): Promise<bigint>;
```

| Parameter | Type | Description |
|---|---|---|
| ` client ` | ` PublicClient ` | - Trusted bounded Viem RPC client for the selected deployment. |
| ` deployment ` | ` BeaconDeployment ` | - Independently approved chain and contract addresses, the beacon included. |
| ` options? ` | ` { fresh?: boolean; } ` | - `fresh`: read at an RPC `latest` head of its own, never a followed tip. For a decision a tip lagging the chain would get wrong (confirming that a grant left the window: a keeper judged it at a newer head). |

Returns: ` Promise<bigint> `.

### readCustodyHealth

Poll every assigned keeper of a slot for its custody health and verify each reply against the
operator's registered identity key. The committee's liveness, margin, health and rotation lock
come from the SDK's own chain reads; the keepers contribute only their signed statements.
A keeper whose reply is refused is listed in `refused` and never counted. Refuses `no-slot`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L413)

Import: `import {readCustodyHealth} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readCustodyHealth(chain: TasraChainClient, slotId: Hex, options?: ReadCustodyHealthOptions): Promise<CustodyHealthReport>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment that owns the slot. |
| ` slotId ` | ` Hex ` | Slot to poll. |
| ` options? ` | ` ReadCustodyHealthOptions ` | Expected chain, transport, cancellation and freshness policy. |

Returns: ` Promise<CustodyHealthReport> `.

### readRelaySessionMaxAge

Read `voucher_session_max_age_secs` from an authenticated relayer's public policy
(`GET /v1/relay/policy`) through a guarded status transport. Undefined when the relayer runs no
relay sessions or the reply does not carry a usable value.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L462)

Import: `import {readRelaySessionMaxAge} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readRelaySessionMaxAge(transport: ServiceDiscoveryTransport, endpoint: string, signal: AbortSignal): Promise<number | undefined>;
```

| Parameter | Type | Description |
|---|---|---|
| ` transport ` | ` ServiceDiscoveryTransport ` | Guarded service status transport. |
| ` endpoint ` | ` string ` | Authenticated relayer endpoint. |
| ` signal ` | ` AbortSignal ` | Cancellation. |

Returns: ` Promise<number | undefined> `.

### readRotationLock

Read a slot's rotation lock: whether the creator locked it, whether its mode locks it, and the
effective lock. Refuses `no-slot` and `unsupported` as a `RotationLockError`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L124)

Import: `import {readRotationLock} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readRotationLock(chain: TasraChainClient, slotId: Hex): Promise<RotationLockStatus>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment that owns the slot. |
| ` slotId ` | ` Hex ` | Slot to read. |

Returns: ` Promise<RotationLockStatus> `.

### readRuleAmendment

Read a slot's active rule commitment, amendment policy and pending amendment, including the
keeper adoption votes and the votes activation needs.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/ruleAmendment.ts#L61)

Import: `import {readRuleAmendment} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readRuleAmendment(chain: TasraChainClient, slotId: Hex): Promise<RuleAmendmentStatus>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment that owns the slot. |
| ` slotId ` | ` Hex ` | Slot to read; a missing or cancelled slot throws `RuleAmendmentError` code `no-slot`. |

Returns: ` Promise<RuleAmendmentStatus> `.

### readSlotHandoff

Read a slot's creator, rule admin, guardian and any pending hand-off of either role.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotHandoff.ts#L129)

Import: `import {readSlotHandoff} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readSlotHandoff(chain: TasraChainClient, slotId: Hex): Promise<SlotHandoffStatus>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment that owns the slot. |
| ` slotId ` | ` Hex ` | Slot to read; refuses `no-slot`, `cancelled` and `unsupported` as a `SlotHandoffError`. |

Returns: ` Promise<SlotHandoffStatus> `.

### readSlotSharing

Read a BLS slot's current sharing: the slot's epoch, sharing version and threshold, its assigned
keepers with their registered identity keys, and each keeper's authenticated 144-byte public
verifying share. This is everything a recipient-sealed decryption or a session decrypt needs
beside its authorization. Performs no transaction; fetches no secret.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSharing.ts#L45)

Import: `import {readSlotSharing} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readSlotSharing(chain: TasraChainClient, slotId: Hex, options?: SlotSharingOptions): Promise<SlotSharing>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | - Reader for the deployment owning the slot. |
| ` slotId ` | ` Hex ` | - 32-byte slot ID of a BLS slot with a published key. |
| ` options? ` | ` SlotSharingOptions ` | - Keeper route mapping, transport, local HTTP and cancellation. |

Returns: ` Promise<SlotSharing> `.

### readSlotVerifierDraw

One slot's verifier draw at `epoch`, read at ONE fresh observed head: the beacon seed and the
anchored verifier-set snapshot of that epoch, and the slot's committee policy. The epoch must be
the beacon's latest or previous one (no keeper or verifier admits another) with its seed and
snapshot anchored, and the registries must point at this beacon. Performs no transaction.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L152)

Import: `import {readSlotVerifierDraw} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function readSlotVerifierDraw(client: PublicClient, deployment: SessionDrawDeployment, slot: Hex, epoch: bigint, options?: SlotVerifierDrawOptions): Promise<AnchoredVerifierDraw>;
```

| Parameter | Type | Description |
|---|---|---|
| ` client ` | ` PublicClient ` | - Trusted bounded Viem RPC client for the selected deployment. |
| ` deployment ` | ` SessionDrawDeployment ` | - Independently approved chain and contract addresses. |
| ` slot ` | ` Hex ` | - 32-byte slot ID. |
| ` epoch ` | ` bigint ` | - The grant's (or token's) draw epoch. |
| ` options? ` | ` SlotVerifierDrawOptions ` | - The deployment's default verifier policy. |

Returns: ` Promise<AnchoredVerifierDraw> `.

### reconcileRelayAttempt

Recover from a lost HTTP response or process restart using the trusted RPC, without broadcasting.

The record is checked before anything is decided from it: it must be a well-formed attempt for
the chain read, its `id` must be the EIP-712 digest of its own request under its own forwarder,
and its signature must be its sender's, in the encoding the forwarder accepts. The first
contract of the deployment that the reader's address book names (`KeyRegistry`, `Settlement`,
`NodeRegistry` or `BondingCurve`) must trust the record's forwarder; a reader that names none of
them is refused. A record that fails is refused with an error; nothing is read from the forwarder it names.

It reads one signed request. To learn what became of a named operation, make its call again under
the same name: it returns the result when the operation ran, and signs nothing then.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L714)

Import: `import {reconcileRelayAttempt} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function reconcileRelayAttempt(chain: TasraChainClient, attempt: RelayAttempt, timeoutMs?: number, options?: {
    finality?: RelayFinality;
}): Promise<RelayReconciliation>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Trusted reader for the chain on which the forward request may have executed. |
| ` attempt ` | ` RelayAttempt ` | Persisted signed request and original log-scan start block. |
| ` timeoutMs? ` | ` number ` | Maximum reconciliation duration in milliseconds; defaults to 30000. |
| ` options? ` | ` { finality?: RelayFinality; } ` | Block tag to read the outcome at; `latest` when omitted. |

Returns: ` Promise<RelayReconciliation> `.

### reconcileRelayedPermit

Read from the trusted chain what became of a stored relayed permit, without signing or sending
anything: after a restart, or from an application that holds the record and no write client.
`executed` and `void` are final and another permit may be signed; `undecided` means the permit
can still run, and no other permit of this owner on this token may be signed until it is decided
(at the latest when its deadline has passed). A write client asks the same question by itself
before it signs a permit.

The record is checked first: it must carry its own permit in a request signed by its owner, on
the chain read, and the permit's signature must be the owner's under the token's own
`DOMAIN_SEPARATOR()`, read from that chain. A record that fails is refused with an error naming
the stored permit record. The token may be any EIP-2612 token.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayPermit.ts#L302)

Import: `import {reconcileRelayedPermit} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function reconcileRelayedPermit(chain: TasraChainClient, record: RelayPermitRecord, timeoutMs?: number, options?: {
    finality?: RelayFinality;
}): Promise<RelayRawOutcome>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Trusted reader for the chain of the token. |
| ` record ` | ` RelayPermitRecord ` | The stored record, as the relay store holds it. |
| ` timeoutMs? ` | ` number ` | Maximum duration in milliseconds; defaults to 30000. |
| ` options? ` | ` { finality?: RelayFinality; } ` | Block tag to read the outcome at; `latest` when omitted. |

Returns: ` Promise<RelayRawOutcome> `.

### relayEnvelopeDigest

The envelope digest the relayer recovers the signer from: the EIP-191 digest of
[relayEnvelopeHash](#relayenvelopehash). A per-request voucher is bound to this digest.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L64)

Import: `import {relayEnvelopeDigest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function relayEnvelopeDigest(chainId: number | bigint, to: Address, data: Hex, deadline: number | bigint, nonce: number | bigint, value?: bigint): Hex;
```

| Parameter | Type | Description |
|---|---|---|
| ` chainId ` | ` number \| bigint ` | Chain the call is for. |
| ` to ` | ` Address ` | Target contract. |
| ` data ` | ` Hex ` | Exact calldata. |
| ` deadline ` | ` number \| bigint ` | Unix seconds after which the relayer no longer sends the call. |
| ` nonce ` | ` number \| bigint ` | Caller-chosen envelope nonce. |
| ` value? ` | ` bigint ` | Native value; the relayer sponsors zero only. |

Returns: ` Hex `.

### relayEnvelopeHash

The 32-byte hash a raw relay request's signer signs as an EIP-191 personal message:
`keccak256(keccak256("keykeeper/relay-envelope/v1") ‖ chain id ‖ to ‖ keccak256(data) ‖ value ‖
deadline ‖ nonce)`, every scalar a 32-byte big-endian word and the address left-padded.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L48)

Import: `import {relayEnvelopeHash} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function relayEnvelopeHash(chainId: number | bigint, to: Address, data: Hex, deadline: number | bigint, nonce: number | bigint, value?: bigint): Hex;
```

| Parameter | Type | Description |
|---|---|---|
| ` chainId ` | ` number \| bigint ` | Chain the call is for. |
| ` to ` | ` Address ` | Target contract. |
| ` data ` | ` Hex ` | Exact calldata. |
| ` deadline ` | ` number \| bigint ` | Unix seconds after which the relayer no longer sends the call. |
| ` nonce ` | ` number \| bigint ` | Caller-chosen envelope nonce. |
| ` value? ` | ` bigint ` | Native value; the relayer sponsors zero only. |

Returns: ` Hex `.

### relayRawRequestId

The id of a raw relay request: `keccak256(signer ‖ envelope digest)`. The envelope digest names
no signer, so the id is what the relayer journals and what a relay-session proof covers.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L74)

Import: `import {relayRawRequestId} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function relayRawRequestId(signer: Address, digest: Hex): Hex;
```

| Parameter | Type | Description |
|---|---|---|
| ` signer ` | ` Address ` | Account that signed the envelope. |
| ` digest ` | ` Hex ` | Envelope digest from [relayEnvelopeDigest](#relayenvelopedigest). |

Returns: ` Hex `.

### relaySessionDigest

`keccak256("keykeeper-committee/relay-session/v1" ‖ chain_id u64 BE ‖ slot_id ‖ session key
thumbprint)`: the message a relay-session presentation is bound to. Its SHA-256 is the payload
digest of the token's `relay` request hash.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L79)

Import: `import {relaySessionDigest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function relaySessionDigest(chainId: number | bigint, slotId: Uint8Array, thumbprint: Uint8Array): Uint8Array;
```

| Parameter | Type | Description |
|---|---|---|
| ` chainId ` | ` number \| bigint ` | Chain the session relays on. |
| ` slotId ` | ` Uint8Array ` | 32-byte sponsorship slot. |
| ` thumbprint ` | ` Uint8Array ` | 32-byte RFC 7638 thumbprint of the session key. |

Returns: ` Uint8Array `.

### relaySessionProofHash

`keccak256("keykeeper-committee/relay-session-proof/v1" ‖ token_hash ‖ request id)`: what the
session key signs for one request. The request id is the forwarded request's EIP-712 digest, or a
raw request's `keccak256(signer ‖ envelope digest)`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L94)

Import: `import {relaySessionProofHash} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function relaySessionProofHash(tokenHash: Uint8Array, requestId: Uint8Array): Uint8Array;
```

| Parameter | Type | Description |
|---|---|---|
| ` tokenHash ` | ` Uint8Array ` | 32-byte hash of the session's compound token. |
| ` requestId ` | ` Uint8Array ` | 32-byte relay request id. |

Returns: ` Uint8Array `.

### requestSlotSeed

Request a committee draw seed and compare its digest with the registry. Checks signature encoding and rejects the point at infinity; signature cryptography is verified during the on-chain reveal. Accountants are asked concurrently and the first valid seed wins.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSeed.ts#L227)

Import: `import {requestSlotSeed} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function requestSlotSeed(chain: TasraChainClient, keyRegistry: `0x${string}`, commitment: Hex, opts?: SlotSeedOptions): Promise<SlotSeed | null>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment owning the commitment. |
| ` keyRegistry ` | `` `0x${string}` `` | Registry that will receive the reveal transaction. |
| ` commitment ` | ` Hex ` | Previously submitted creation commitment. |
| ` opts? ` | ` SlotSeedOptions ` | Accountant endpoints, request timeout, retry window and cancellation. |

Returns: ` Promise<SlotSeed | null> `.

Return details: A seed response, or null when no accountant returns an acceptable response within the window.

### requireAddress

Resolve a contract address, throwing a clear error if missing.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L325)

Import: `import {requireAddress} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function requireAddress(book: AddressBook, name: ContractName): Address;
```

| Parameter | Type | Description |
|---|---|---|
| ` book ` | ` AddressBook ` | Resolved deployment addresses. |
| ` name ` | ` ContractName ` | Canonical contract name or supported address-book key. |

Returns: ` Address `.

### requireVaultAddress

Resolve the named vesting allocation. The unqualified vault address is accepted as a fallback; callers aggregating allocations must deduplicate resolved addresses.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L305)

Import: `import {requireVaultAddress} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function requireVaultAddress(book: AddressBook, tranche: VaultTranche): Address;
```

| Parameter | Type | Description |
|---|---|---|
| ` book ` | ` AddressBook ` | Deployment contract addresses. |
| ` tranche ` | ` VaultTranche ` | Vesting allocation to resolve. |

Returns: ` Address `.

Return details: Address of the allocation vault; throws when missing.

### resolveAccountantUrls

Read active accountant HTTP endpoints through the registry role index, preserving registry order.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/discovery.ts#L146)

Import: `import {resolveAccountantUrls} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function resolveAccountantUrls(chain: TasraChainClient): Promise<string[]>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the registry containing accountant role registrations. |

Returns: ` Promise<string[]> `.

### resolveNetworkProfile

Validate network overrides and resolve the required EURC token address.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/networks.ts#L61)

Import: `import {resolveNetworkProfile} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function resolveNetworkProfile(environment: NetworkName, options?: {
    chainId?: number;
    rpcUrl?: string;
    eurcAddress?: string;
}): ResolvedNetworkProfile;
```

| Parameter | Type | Description |
|---|---|---|
| ` environment ` | ` NetworkName ` | Supported network profile identifier. |
| ` options? ` | ` { chainId?: number; rpcUrl?: string; eurcAddress?: string; } ` | Explicit chain, RPC and EURC address overrides from approved configuration. |

Returns: ` ResolvedNetworkProfile `.

### resolveSlotGroupKey

Read the slot's group public key + epoch straight from `KeyRegistry.getKeySlot` - so
`encrypt` needs no verifier, no JWT, and no node round-trip (it's local + offline once
you hold the key).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/discovery.ts#L124)

Import: `import {resolveSlotGroupKey} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function resolveSlotGroupKey(chain: TasraChainClient, slotId: `0x${string}`): Promise<SlotGroupKey>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment owning the slot. |
| ` slotId ` | `` `0x${string}` `` | Slot whose anchored public key and epoch are required. |

Returns: ` Promise<SlotGroupKey> `.

### resolveSlotKeeperUrls

The slot's assigned keeper nodes, resolved to their HTTP base URLs. These are the
nodes any `/v1/committee/{sign,decrypt}` request for this slot must target. Order
follows `assignedNodes`; url-less operators are skipped.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/discovery.ts#L47)

Import: `import {resolveSlotKeeperUrls} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function resolveSlotKeeperUrls(chain: TasraChainClient, slotId: `0x${string}`): Promise<string[]>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader configured from the approved network manifest. |
| ` slotId ` | `` `0x${string}` `` | Slot whose assigned keeper endpoints are required. |

Returns: ` Promise<string[]> `.

### resolveVerifierDirectory

Read active verifier records in ascending operator-address order. Stable indices must match the anchored verifier snapshot; unreadable records reject discovery rather than silently renumbering the committee.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/discovery.ts#L68)

Import: `import {resolveVerifierDirectory} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function resolveVerifierDirectory(chain: TasraChainClient): Promise<CommitteeVerifier[]>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Reader for the deployment registry. |

Returns: ` Promise<CommitteeVerifier[]> `.

Return details: Verifier endpoints, public keys and snapshot indices.

### ruleCommitment

Compute the salted rule commitment. OID4VP queries and `kk_oauth` policy envelopes use canonical JSON; other rule formats retain their exact bytes.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L651)

Import: `import {ruleCommitment} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function ruleCommitment(ruleSalt: Hex, rule: string): Hex;
```

| Parameter | Type | Description |
|---|---|---|
| ` ruleSalt ` | ` Hex ` | Private 32-byte salt saved with the slot creation intent. |
| ` rule ` | ` string ` | Clear authorization rule; OID4VP queries and policy envelopes are canonicalized before hashing. |

Returns: ` Hex `.

### serviceChallengeTypedData

Build validated EIP-712 data binding a challenge to the approved service revision and endpoint.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L149)

Import: `import {serviceChallengeTypedData} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function serviceChallengeTypedData(challenge: ServiceChallenge): {
    domain: {
        name: string;
        version: string;
        chainId: number;
        verifyingContract: `0x${string}`;
    };
    primaryType: "ServiceIdentity";
    types: {
        ServiceIdentity: {
            name: string;
            type: string;
        }[];
    };
    message: {
        serviceId: `0x${string}`;
        revision: bigint;
        endpoint: string;
        manifestHash: `0x${string}`;
        nonce: `0x${string}`;
        expiresAt: bigint;
    };
};
```

| Parameter | Type | Description |
|---|---|---|
| ` challenge ` | ` ServiceChallenge ` | Challenge binding the service revision, endpoint, nonce and expiry. |

Returns:

```ts
{
    domain: {
        name: string;
        version: string;
        chainId: number;
        verifyingContract: `0x${string}`;
    };
    primaryType: "ServiceIdentity";
    types: {
        ServiceIdentity: {
            name: string;
            type: string;
        }[];
    };
    message: {
        serviceId: `0x${string}`;
        revision: bigint;
        endpoint: string;
        manifestHash: `0x${string}`;
        nonce: `0x${string}`;
        expiresAt: bigint;
    };
}
```

### signPermitRelayCall

Sign an EIP-2612 permit for an exact amount and deadline and build the raw relay call that
submits it: `permit(owner, spender, value, deadline, v, r, s)` on the token, declared
replay-safe, with [permitOutcomeProof](#permitoutcomeproof) as its outcome proof. The token's own
`DOMAIN_SEPARATOR()` must equal the domain signed here, so a wrong name or version is refused
before the wallet is asked. Pass `domain` for another EIP-2612 token.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayPermit.ts#L227)

Import: `import {signPermitRelayCall} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function signPermitRelayCall(chain: TasraChainClient, wallet: WalletClient<Transport, Chain, Account>, params: PermitRelayParams): Promise<PermitRelayCall>;
```

| Parameter | Type | Description |
|---|---|---|
| ` chain ` | ` TasraChainClient ` | Trusted chain reader. |
| ` wallet ` | ` WalletClient<Transport, Chain, Account> ` | Account-bound and chain-bound wallet of the allowance's owner. |
| ` params ` | ` PermitRelayParams ` | Token, spender, exact amount and deadline, and signing options. |

Returns: ` Promise<PermitRelayCall> `.

### submitRegisteredOauthResponse

Deliver a DPoP-bound access token to a checked `oauth` session, at the session's authenticated
endpoint and with the nonce [assertAnchoredOauthSession](#assertanchoredoauthsession) verified. An agent that challenges
for any other nonce is refused rather than followed (a challenge nonce is not derived locally).
The request is sent without following redirects or carrying ambient credentials.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredOperation.ts#L310)

Import: `import {submitRegisteredOauthResponse} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function submitRegisteredOauthResponse(session: RegisteredVerifierAgentOauthSession, args: {
    nonce: string;
    accessToken: string;
    signer: DpopSigner;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
}): Promise<void>;
```

| Parameter | Type | Description |
|---|---|---|
| ` session ` | ` RegisteredVerifierAgentOauthSession ` | Authenticated `oauth` session. |
| ` args ` | ` { nonce: string; accessToken: string; signer: DpopSigner; fetchImpl?: typeof fetch; signal?: AbortSignal; } ` | Verified nonce, the access token, its DPoP signer and the HTTP implementation. |

Returns: ` Promise<void> `.

### truncateHex

Abbreviate an address or hash by retaining its leading and trailing digits.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/format.ts#L9)

Import: `import {truncateHex} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function truncateHex(hex: string, lead?: number, tail?: number): string;
```

| Parameter | Type | Description |
|---|---|---|
| ` hex ` | ` string ` | Address or hash, with or without a hexadecimal prefix. |
| ` lead? ` | ` number ` | Number of leading hexadecimal digits to retain. |
| ` tail? ` | ` number ` | Number of trailing hexadecimal digits to retain. |

Returns: ` string `.

### unfollowHeads

Detach and stop the follower of `client`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/headFollower.ts#L252)

Import: `import {unfollowHeads} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function unfollowHeads(client: PublicClient): void;
```

| Parameter | Type | Description |
|---|---|---|
| ` client ` | ` PublicClient ` | Client whose follower to stop. |

Returns: ` void `.

### validateServiceChallenge

Responder must validate against its own configured profile before asking its dedicated key to sign.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L206)

Import: `import {validateServiceChallenge} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function validateServiceChallenge(challenge: ServiceChallenge, approval: ServiceApproval, endpoint: string, now: number): void;
```

| Parameter | Type | Description |
|---|---|---|
| ` challenge ` | ` ServiceChallenge ` | Parsed challenge received from the client. |
| ` approval ` | ` ServiceApproval ` | Approved service identity and revision. |
| ` endpoint ` | ` string ` | Expected canonical service endpoint. |
| ` now ` | ` number ` | Current Unix time in seconds used to validate the expiry. |

Returns: ` void `.

### validateServiceEndpoint

Reject aliases instead of signing a URL which another implementation normalizes differently.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L90)

Import: `import {validateServiceEndpoint} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function validateServiceEndpoint(endpoint: string): URL;
```

| Parameter | Type | Description |
|---|---|---|
| ` endpoint ` | ` string ` | Canonical HTTPS base URL without credentials, query or fragment. |

Returns: ` URL `.

### vaultKey

Address-book key for one vesting tranche, e.g. TasraVestingVault_team.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L77)

Import: `import {vaultKey} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function vaultKey(tranche: VaultTranche): string;
```

| Parameter | Type | Description |
|---|---|---|
| ` tranche ` | ` VaultTranche ` | Vesting allocation name. |

Returns: ` string `.

### verifyCreatorAuditPage

Verify a keeper's audit page against the request it answers: the envelope names this chain,
keeper, slot, request digest, resource and range; it holds at most `limit` rows; a `next_cursor`
is the last row's id; and the page signature covers every row field. Throws a [CreatorReadError](#creatorreaderror).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L618)

Import: `import {verifyCreatorAuditPage} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function verifyCreatorAuditPage(reply: unknown, expected: ExpectedCreatorPage): CreatorAuditPage;
```

| Parameter | Type | Description |
|---|---|---|
| ` reply ` | ` unknown ` | The parsed JSON reply. |
| ` expected ` | ` ExpectedCreatorPage ` | The request, KeyRegistry, keeper and its registered key. |

Returns: ` CreatorAuditPage `.

### verifyCreatorStatementPage

Verify a keeper's statement page against the request it answers: the envelope names this
chain, keeper, slot, request digest and range; every statement verifies under the keeper key
and is the keeper's own statement about this slot, inside the range, ascending; `next_from` lies
past the last window; and the page signature covers all of it. Throws a [CreatorReadError](#creatorreaderror).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L573)

Import: `import {verifyCreatorStatementPage} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function verifyCreatorStatementPage(reply: unknown, expected: ExpectedCreatorPage): CreatorStatementPage;
```

| Parameter | Type | Description |
|---|---|---|
| ` reply ` | ` unknown ` | The parsed JSON reply. |
| ` expected ` | ` ExpectedCreatorPage ` | The request, KeyRegistry, keeper and its registered key. |

Returns: ` CreatorStatementPage `.

### verifyCustodyHealthReply

Verify one keeper's custody-health reply and return its signed statement. Refused, as a
`CustodyHealthError`: `unsigned` (no attestation), `malformed`, `mismatch` (another chain, slot
or operator, a key other than the registered one, or an unsigned field that contradicts the
signed statement), `bad-signature`, and `stale` (older or newer than the allowed age).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L270)

Import: `import {verifyCustodyHealthReply} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function verifyCustodyHealthReply(reply: unknown, expected: ExpectedCustodyReply): VerifiedCustodyReport;
```

| Parameter | Type | Description |
|---|---|---|
| ` reply ` | ` unknown ` | The parsed JSON reply. |
| ` expected ` | ` ExpectedCustodyReply ` | What the reply must be about and the operator's registered key. |

Returns: ` VerifiedCustodyReport `.

### verifyCustodyStatement

Whether `signature` is the operator's ed25519 signature over the statement. Take `publicKey`
from NodeRegistry for `statement.operator`, never from the reply.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L150)

Import: `import {verifyCustodyStatement} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function verifyCustodyStatement(statement: CustodyStatement, publicKey: Uint8Array, signature: Uint8Array): boolean;
```

| Parameter | Type | Description |
|---|---|---|
| ` statement ` | ` CustodyStatement ` | Statement as parsed from the reply. |
| ` publicKey ` | ` Uint8Array ` | The operator's registered 32-byte identity key. |
| ` signature ` | ` Uint8Array ` | 64-byte signature from the reply. |

Returns: ` boolean `.

### verifyMeteringStatement

Verify one keeper-signed window statement exactly as the accountants do
(`keykeeper-accountant` `verify_signed_statement`): structure and caps, chain, optional window
grid, keccak256 of the canonical bytes against the claimed digest, then the keeper's strict
ed25519 signature under the statement's own domain. It does not check that `keeperPublicKey` is
the key NodeRegistry holds for `statement.keeper` or that the keeper is assigned to the slot;
[readCreatorMeteringStatements](#readcreatormeteringstatements) does both. Throws a [CreatorReadError](#creatorreaderror).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L490)

Import: `import {verifyMeteringStatement} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function verifyMeteringStatement(signed: unknown, keeperPublicKey: Uint8Array | Hex, options: {
    chainId: number;
    windowSecs?: number;
}): VerifiedMeteringStatement;
```

| Parameter | Type | Description |
|---|---|---|
| ` signed ` | ` unknown ` | A `{statement, digest, signature}` object as the keeper serializes it. |
| ` keeperPublicKey ` | ` Uint8Array \| Hex ` | The keeper's registered 32-byte ed25519 key (bytes or hex). |
| ` options ` | ` { chainId: number; windowSecs?: number; } ` | Expected chain and, when known, the window length. |

Returns: ` VerifiedMeteringStatement `.

### verifyRuleCommitment

Return whether the disclosed rule and salt reproduce the on-chain commitment. Invalid inputs and mismatches return false.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L664)

Import: `import {verifyRuleCommitment} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function verifyRuleCommitment(rule: string, ruleSalt: Hex, onChainRuleCommitment: Hex): boolean;
```

| Parameter | Type | Description |
|---|---|---|
| ` rule ` | ` string ` | Clear rule received for the slot. |
| ` ruleSalt ` | ` Hex ` | Private salt associated with that rule commitment. |
| ` onChainRuleCommitment ` | ` Hex ` | Commitment read from the on-chain slot. |

Returns: ` boolean `.

### verifyServiceIdentity

Verify the challenge response against the registry authentication key and expected request digest.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L221)

Import: `import {verifyServiceIdentity} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function verifyServiceIdentity(challenge: ServiceChallenge, signature: Hex, authKey: Address, now: number): Promise<void>;
```

| Parameter | Type | Description |
|---|---|---|
| ` challenge ` | ` ServiceChallenge ` | Expected challenge whose digest must be signed. |
| ` signature ` | ` Hex ` | Hex-encoded EIP-712 signature returned by the service. |
| ` authKey ` | ` Address ` | Authentication address pinned by the registry record. |
| ` now ` | ` number ` | Current Unix time in seconds used to validate the expiry. |

Returns: ` Promise<void> `.

### verifyServiceManifest

Verify exact manifest bytes against the approved hash, canonical encoding and registry record.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L131)

Import: `import {verifyServiceManifest} from '@t3foundry/tasra-sdk/chain'`

```ts
declare function verifyServiceManifest(bytes: Uint8Array, approval: ServiceApproval, record: ServiceRecord): ServiceManifest;
```

| Parameter | Type | Description |
|---|---|---|
| ` bytes ` | ` Uint8Array ` | Exact downloaded service manifest bytes. |
| ` approval ` | ` ServiceApproval ` | Application-approved service identity and pinned manifest hash. |
| ` record ` | ` ServiceRecord ` | Registry record whose endpoint and hash must match the manifest. |

Returns: ` ServiceManifest `.

## Types

Options, data structures and return types.

<details>
<summary>Browse 157 types</summary>

- [Address](#address)
- [AddressBook](#addressbook)
- [AgentHttpResponse](#agenthttpresponse)
- [AgentSessionRecovery](#agentsessionrecovery)
- [AgentTransport](#agenttransport)
- [AmendmentPhase](#amendmentphase)
- [AmendSlotRuleArgs](#amendslotruleargs)
- [AmendSlotRuleResult](#amendslotruleresult)
- [AnchoredVerifierDraw](#anchoredverifierdraw)
- [ApplicationServiceProfiles](#applicationserviceprofiles)
- [ApprovedAgentProfile](#approvedagentprofile)
- [ApprovedServiceProfile](#approvedserviceprofile)
- [AuthenticatedService](#authenticatedservice)
- [BeaconDeployment](#beacondeployment)
- [BeaconDrawState](#beacondrawstate)
- [ChainClientConfig](#chainclientconfig)
- [CommitRevealOptions](#commitrevealoptions)
- [CommitteeDecryptOptions](#committeedecryptoptions)
- [CommitteeSignOptions](#committeesignoptions)
- [CommitteeSlotClient](#committeeslotclient)
- [CommitteeSlotClientConfig](#committeeslotclientconfig)
- [ContractName](#contractname)
- [ContractObservation](#contractobservation)
- [ContractRecord](#contractrecord)
- [CreateSlotArgs](#createslotargs)
- [CreateSlotFromPolicyArgs](#createslotfrompolicyargs)
- [CreatorAuditPage](#creatorauditpage)
- [CreatorAuditResource](#creatorauditresource)
- [CreatorAuditRow](#creatorauditrow)
- [CreatorReadErrorCode](#creatorreaderrorcode)
- [CreatorReadOptions](#creatorreadoptions)
- [CreatorReadRequest](#creatorreadrequest)
- [CreatorReadResource](#creatorreadresource)
- [CreatorStatementPage](#creatorstatementpage)
- [CustodyFailure](#custodyfailure)
- [CustodyHealthErrorCode](#custodyhealtherrorcode)
- [CustodyHealthLevel](#custodyhealthlevel)
- [CustodyHealthReport](#custodyhealthreport)
- [CustodyReshareState](#custodyresharestate)
- [CustodyStatement](#custodystatement)
- [DecodedEvent](#decodedevent)
- [EventCategory](#eventcategory)
- [ExpectedCreatorPage](#expectedcreatorpage)
- [ExpectedCustodyReply](#expectedcustodyreply)
- [FetchOpts](#fetchopts)
- [FollowedHead](#followedhead)
- [GetLogsWindowedOpts](#getlogswindowedopts)
- [HeadFollower](#headfollower)
- [HeadFollowerOptions](#headfolloweroptions)
- [KeeperProvisionResult](#keeperprovisionresult)
- [KeyListReply](#keylistreply)
- [KeyRotationLockedEvent](#keyrotationlockedevent)
- [KeySlotSummary](#keyslotsummary)
- [MeteringReply](#meteringreply)
- [MeteringStatement](#meteringstatement)
- [NetworkManifest](#networkmanifest)
- [NetworkName](#networkname)
- [NetworkPreset](#networkpreset)
- [NodeInfo](#nodeinfo)
- [PermitRelayCall](#permitrelaycall)
- [PermitRelayParams](#permitrelayparams)
- [ProposeRuleArgs](#proposeruleargs)
- [ProposeRuleResult](#proposeruleresult)
- [ProvisionRuleArgs](#provisionruleargs)
- [ProvisionRuleResult](#provisionruleresult)
- [RawRelayConfig](#rawrelayconfig)
- [ReadCustodyHealthOptions](#readcustodyhealthoptions)
- [RegisteredAgentSession](#registeredagentsession)
- [RegisteredOauthAgentSession](#registeredoauthagentsession)
- [RegisteredRelayConfig](#registeredrelayconfig)
- [RegisteredVerifierAgentOauthSession](#registeredverifieragentoauthsession)
- [RegisteredVerifierAgentSession](#registeredverifieragentsession)
- [RelayAbortableSigner](#relayabortablesigner)
- [RelayAttempt](#relayattempt)
- [RelayCallStanding](#relaycallstanding)
- [RelayConfig](#relayconfig)
- [RelayedWriteOptions](#relayedwriteoptions)
- [RelayFinality](#relayfinality)
- [RelayHttpResponse](#relayhttpresponse)
- [RelayOperation](#relayoperation)
- [RelayPermitRecord](#relaypermitrecord)
- [RelayRawAttempt](#relayrawattempt)
- [RelayRawCall](#relayrawcall)
- [RelayRawIntent](#relayrawintent)
- [RelayRawOutcome](#relayrawoutcome)
- [RelayRawOutcomeProof](#relayrawoutcomeproof)
- [RelayRawPermitConfig](#relayrawpermitconfig)
- [RelayRawReceipt](#relayrawreceipt)
- [RelayRawSponsorshipConfig](#relayrawsponsorshipconfig)
- [RelayReceipt](#relayreceipt)
- [RelayReconciliation](#relayreconciliation)
- [RelaySession](#relaysession)
- [RelaySessionConfig](#relaysessionconfig)
- [RelaySessionGrant](#relaysessiongrant)
- [RelaySessionKey](#relaysessionkey)
- [RelaySessionProof](#relaysessionproof)
- [RelaySponsorshipConfig](#relaysponsorshipconfig)
- [RelayStore](#relaystore)
- [RelaySubmitOptions](#relaysubmitoptions)
- [RelayTransport](#relaytransport)
- [RelayVoucher](#relayvoucher)
- [RelayVoucherBinding](#relayvoucherbinding)
- [RelayVoucherIntent](#relayvoucherintent)
- [ReshareRosterErrorCode](#resharerostererrorcode)
- [ResolvedNetworkProfile](#resolvednetworkprofile)
- [RotateKeyOptions](#rotatekeyoptions)
- [RotationLockErrorCode](#rotationlockerrorcode)
- [RotationLockResult](#rotationlockresult)
- [RotationLockRevert](#rotationlockrevert)
- [RotationLockStatus](#rotationlockstatus)
- [RpcBatchOptions](#rpcbatchoptions)
- [RuleAmendmentErrorCode](#ruleamendmenterrorcode)
- [RuleAmendmentStatus](#ruleamendmentstatus)
- [RuleInput](#ruleinput)
- [ServiceApproval](#serviceapproval)
- [ServiceChallenge](#servicechallenge)
- [ServiceDiscoveryTransport](#servicediscoverytransport)
- [ServiceManifest](#servicemanifest)
- [ServiceRecord](#servicerecord)
- [ServiceStatus](#servicestatus)
- [ServiceType](#servicetype)
- [SessionAgentTransport](#sessionagenttransport)
- [SessionControlHttpResponse](#sessioncontrolhttpresponse)
- [SessionControlTransport](#sessioncontroltransport)
- [SessionDrawDeployment](#sessiondrawdeployment)
- [SignedHeartbeat](#signedheartbeat)
- [SignedPermit](#signedpermit)
- [SlotAuthType](#slotauthtype)
- [SlotCommitteeDecryptOptions](#slotcommitteedecryptoptions)
- [SlotCommitteeSignOptions](#slotcommitteesignoptions)
- [SlotDrawReaderConfig](#slotdrawreaderconfig)
- [SlotDrawTrust](#slotdrawtrust)
- [SlotGroupKey](#slotgroupkey)
- [SlotHandoffErrorCode](#slothandofferrorcode)
- [SlotHandoffStatus](#slothandoffstatus)
- [SlotMode](#slotmode)
- [SlotSeed](#slotseed)
- [SlotSeedAnswer](#slotseedanswer)
- [SlotSeedFailure](#slotseedfailure)
- [SlotSeedOptions](#slotseedoptions)
- [SlotSharing](#slotsharing)
- [SlotSharingOptions](#slotsharingoptions)
- [SlotTransferProposal](#slottransferproposal)
- [SlotVerifierDrawOptions](#slotverifierdrawoptions)
- [TasraChainClient](#tasrachainclient)
- [TasraWriteClient](#tasrawriteclient)
- [TecdsaReshareRosterInput](#tecdsaresharerosterinput)
- [TecdsaReshareRosterPlan](#tecdsaresharerosterplan)
- [VaultTranche](#vaulttranche)
- [VerifiedCustodyReport](#verifiedcustodyreport)
- [VerifiedMeteringStatement](#verifiedmeteringstatement)
- [VerifierInfo](#verifierinfo)
- [VerifierProofWire](#verifierproofwire)
- [VerifierWitness](#verifierwitness)
- [WriteClientConfig](#writeclientconfig)
- [WriteClientKeyConfig](#writeclientkeyconfig)
- [WriteClientWalletConfig](#writeclientwalletconfig)

</details>

### Address

Hex-encoded EVM contract or account address.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L23)

```ts
export type Address = `0x${string}`;
```

### AddressBook

Canonical contract name to deployed address (lowercased keys allowed too).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L26)

```ts
export type AddressBook = Partial<Record<ContractName, Address>> & {
    [k: string]: Address | undefined;
};
```

### AgentHttpResponse

A session-creation reply read with its status; the body stays bounded by the caller.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredAgent.ts#L26)

```ts
export interface AgentHttpResponse {
    status: number;
    body: Uint8Array;
    retryAfterMs?: number;
}
```

Fields:

- **` status `**: HTTP status of the reply.
- **` body `**: Bounded reply bytes.
- **` retryAfterMs `**: Parsed Retry-After, in milliseconds, when the agent sent one.

### AgentSessionRecovery

Private application state for restoring the original session, never a provider approval.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredAgent.ts#L91)

```ts
export interface AgentSessionRecovery extends Pick<CreateSessionResult, 'sessionId' | 'pollSecret' | 'qrPayload' | 'requestUri'> {
    version: 1;
    serviceProfile: {
        chainId: number;
        registry: string;
        serviceId: string;
        serviceType: 1;
        owner: string;
        revision: string;
        manifestHash: string;
        authKey: string;
        endpoint: string;
        clientId: string;
    };
    pendingOwner: string;
}
```

Fields:

- **` version `**: Checkpoint format.
- **` serviceProfile `**: Creation identity, compared with independent approvals and the live registry.
- **` pendingOwner `**: Pending owner at creation; a later transfer stops recovery before bearer delivery.
- **` sessionId `**: Opened authorization session identifier.
- **` pollSecret `**: Bearer token for polling - treat as a secret
- **` qrPayload `**: OpenID4VP deep link for a wallet or QR code.
- **` requestUri `**: URL from which the wallet retrieves the signed request.

### AgentTransport

Guarded HTTPS transport for service discovery and verifier-agent sessions.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredAgent.ts#L15)

```ts
export interface AgentTransport extends ServiceDiscoveryTransport {
    agentRequest(url: string, options: {
        body?: Uint8Array;
        bearer?: string;
        maxBytes: number;
        signal: AbortSignal;
    }): Promise<Uint8Array>;
    agentExchange?(url: string, options: {
        body: Uint8Array;
        maxBytes: number;
        signal: AbortSignal;
    }): Promise<AgentHttpResponse>;
}
```

Fields:

- **` agentRequest `**: Same socket/TLS policy as discovery; bearer is allowed only on a session GET.
- **` agentExchange `**: Optional session-creation exchange that also returns a 503 with its status and Retry-After, so the agent's one retryable pre-creation refusal can be retried. Without it creation never retries.
- **` request `**: Perform a bounded request using the required destination, TLS and cancellation policy; return response bytes.

### AmendmentPhase

Progress points `amendSlotRule` reports, in order.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/ruleAmendment.ts#L83)

```ts
export type AmendmentPhase = 'proposed' | 'delivered' | 'adopted' | 'endorsed' | 'activated';
```

### AmendSlotRuleArgs

Arguments of [amendSlotRule](#amendslotrule): the amendment, who delivers it, and optional guardian endorsement.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/ruleAmendment.ts#L86)

```ts
export type AmendSlotRuleArgs = ProposeRuleArgs & {
    deliverer: TypedDataSigner;
    guardian?: TasraWriteClient;
    onPhase?: (p: AmendmentPhase, d?: unknown) => void;
    maxWaitMs?: number;
    signal?: AbortSignal;
};
```

Fields:

- **` slotId `**: 32-byte identifier of the slot whose rule changes.
- **` ruleSalt `**: The slot's rule salt (from creation). Amendments reuse it; it is never minted here.
- **` deliverer `**: Signs the rule delivery to the keepers: the slot creator or the rule admin.
- **` guardian `**: The guardian's write client; when given, it endorses the amendment to waive the remaining delay.
- **` onPhase `**: Called at each completed phase with that phase's result.
- **` maxWaitMs `**: Milliseconds allowed from delivery to activation (default: the slot's timelock plus 10 minutes).
- **` signal `**: Cancels waiting and keeper requests.

### AmendSlotRuleResult

Outcome of [amendSlotRule](#amendslotrule).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/ruleAmendment.ts#L100)

```ts
export interface AmendSlotRuleResult {
    version: number;
    ruleCommitment: Hex;
    proposeTx?: Hex;
    activateTx?: Hex;
}
```

Fields:

- **` version `**: Rule version now active.
- **` ruleCommitment `**: Salted commitment of the rule now active.
- **` proposeTx `**: Proposal transaction; absent when the proposal already existed (a resumed run).
- **` activateTx `**: Activation transaction; absent when the rule was already active or another party activated it.

### AnchoredVerifierDraw

One slot's verifier draw at one epoch, as anchored on chain: the beacon seed and the verifier-set
snapshot root and size of the epoch, and the slot's committee policy. Read it from the chain
(`readSlotVerifierDraw`), never from a service.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/verifierSnapshot.ts#L18)

```ts
export interface AnchoredVerifierDraw {
    chain_id: number;
    slot: Hex;
    verification_epoch: number;
    verification_seed: Hex;
    verification_root: Hex;
    verification_registry_size: number;
    verification_committee: number;
    verification_quorum: number;
}
```

Fields:

- **` chain_id `**: Deployment chain ID.
- **` slot `**: 32-byte slot ID.
- **` verification_epoch `**: Beacon epoch of the draw.
- **` verification_seed `**: `beacon.seedAt(epoch)`.
- **` verification_root `**: Anchored verifier-set snapshot root of the epoch.
- **` verification_registry_size `**: Anchored verifier-set size of the epoch.
- **` verification_committee `**: The slot's verifier committee size.
- **` verification_quorum `**: Signatures required from that committee.

### ApplicationServiceProfiles

Reviewed application configuration, never a list downloaded from a service registry.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceProfiles.ts#L21)

```ts
export interface ApplicationServiceProfiles {
    chainId: number;
    registry: Address;
    relayers: ApprovedServiceProfile[];
    verifierAgents: ApprovedAgentProfile[];
    vaultServices: ApprovedServiceProfile[];
}
```

Fields:

- **` chainId `**: Chain shared by all approved service profiles.
- **` registry `**: ServiceRegistry contract shared by the approved profiles.
- **` relayers `**: Independently approved relay providers in application preference order.
- **` verifierAgents `**: Independently approved verifier agents and their pinned audiences.
- **` vaultServices `**: Independently approved vault-service identities and endpoints.

### ApprovedAgentProfile

Both the application and committee verifiers must independently approve this verifier-agent identity.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredAgent.ts#L44)

```ts
export interface ApprovedAgentProfile {
    approval: ServiceApproval;
    endpoint: string;
    clientId: string;
}
```

Fields:

- **` approval `**: Independently approved service registry identity and revision.
- **` endpoint `**: Expected canonical verifier-agent endpoint.
- **` clientId `**: Approved OID4VP client identifier derived from the agent DID.

### ApprovedServiceProfile

Application-approved service identity and its expected endpoint.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceProfiles.ts#L9)

```ts
export interface ApprovedServiceProfile {
    approval: ServiceApproval;
    endpoint: string;
}
```

Fields:

- **` approval `**: Independently reviewed registry identity and metadata pins.
- **` endpoint `**: Expected canonical service endpoint.

### AuthenticatedService

Approved registry record and canonical manifest authenticated by a fresh endpoint challenge.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L241)

```ts
export interface AuthenticatedService {
    approval: ServiceApproval;
    record: ServiceRecord;
    manifest: ServiceManifest;
    blockNumber: bigint;
    expiresAt: number;
}
```

Fields:

- **` approval `**: Application-supplied service identity and metadata pins that were checked.
- **` record `**: Registry record checked during endpoint authentication.
- **` manifest `**: Canonical service manifest matching the approved hash and registry record.
- **` blockNumber `**: Chain block used for the final registry record check.
- **` expiresAt `**: Expiration of the endpoint authentication challenge in Unix seconds.

### BeaconDeployment

The beacon and verifier-set registry of a deployment, independently approved by the application.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L27)

```ts
export interface BeaconDeployment {
    chainId: number;
    beacon: Address;
    verifierSet: Address;
}
```

Fields:

- **` chainId `**: Deployment chain ID; the RPC's chain must equal it.
- **` beacon `**: ThresholdRandomBeacon address.
- **` verifierSet `**: VerifierSetRegistry address.

### BeaconDrawState

The beacon's latest epoch and the newest epoch a session grant can be drawn on now.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L98)

```ts
export interface BeaconDrawState {
    latest: bigint;
    draw?: bigint;
}
```

Fields:

- **` latest `**: The beacon's latest epoch.
- **` draw `**: `latest` once its verifier-set snapshot is anchored, else `latest - 1` when that one is, else absent: the epoch the verifier-agent draws a new grant (or a session continuation) on, as the agent picks it (`pick_draw_epoch`). A refresh before it moves past a grant's epoch can only re-sign the grant on its own epoch.

### ChainClientConfig

RPC and contract configuration for read-only network access.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/client.ts#L63)

```ts
export interface ChainClientConfig {
    rpcUrl: string;
    addresses: AddressBook;
    chainId?: number;
    logWindow?: number;
    multicall3?: Address | false;
    rpcBatch?: RpcBatchOptions | false;
}
```

Fields:

- **` rpcUrl `**: JSON-RPC HTTP endpoint of the chain.
- **` addresses `**: Resolved deployment addresses.
- **` chainId `**: Chain id; defaults to DEFAULT_CHAIN_ID (the RPC is never consulted).
- **` logWindow `**: getLogs block-window size; keep <= the RPC's range cap (anvil/besu: large; public: ~2k).
- **` multicall3 `**: Multicall3 address for batching. Omit to probe the canonical address, supply an explicit address to probe that deployment, or set false to disable batching. Unavailable batching falls back to individual reads. Block-pinned reads batch through it only where its code matches the canonical Multicall3.
- **` rpcBatch `**: JSON-RPC batching for small requests (calls, chain ID, blocks, code, nonces): requests issued together share one HTTP request of at most `batchSize` (default 32, at most 1000) after waiting `wait` milliseconds (default 0, at most 100). Each request keeps its own result and error. Log queries and transactions are never batched. Set false for an RPC without batches.

### CommitRevealOptions

Recovery and timing controls for commit-reveal creation. Creation uses only the accountant-seeded path: the seed is asked for concurrently, retried within a bounded window, and its absence is a typed error ([SlotSeedUnavailableError](#slotseedunavailableerror)); there is no beacon-epoch wait.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L241)

```ts
export interface CommitRevealOptions {
    recovery?: {
        commitTx?: Hex;
        revealTx?: Hex;
        seeded?: boolean;
        onTransaction: (event: {
            step: 'commit' | 'reveal';
            phase: 'submitting' | 'submitted' | 'confirmed';
            hash?: Hex;
            seeded?: boolean;
        }) => Promise<void>;
    };
    signal?: AbortSignal;
    accountantUrls?: string[];
    slotSeedTimeoutMs?: number;
    slotSeedRetryMs?: number;
    slotSeedHedgeMs?: number;
    onSeed?: (seed: SlotSeed) => void;
    onSeedError?: (failure: SlotSeedFailure) => void;
}
```

Fields:

- **` recovery `**: Durable creation flow. Awaited before submission and after receiving each hash. Enabling recovery disables automatic transaction resubmission. Only supply hashes from the same persisted intent; never reconstruct lost salts. Resuming a beacon-epoch commitment made by an older SDK checks its target epoch ONCE and throws [SlotRevealNotYetError](#slotrevealnotyeterror) until it is reached; it never waits.
- **` signal `**: Cancel cooperative creation waits; already submitted transactions remain on chain.
- **` accountantUrls `**: Accountant base URLs for the seed request. Resolved from `NodeRegistry` when omitted.
- **` slotSeedTimeoutMs `**: Per-accountant HTTP timeout for the seed request (default 20 s, capped by the retry window).
- **` slotSeedRetryMs `**: Total time to keep re-asking the accountant set while it answers "not yet" (404 before its view reaches the commit receipt, 503 while it leads another creation's round, 429, a timeout). Backs off with jitter and honours `Retry-After`. Default ` DEFAULT_SLOT_SEED_RETRY_MS ` (90 s).
- **` slotSeedHedgeMs `**: Stagger between the concurrent asks of one round (default ` DEFAULT_SLOT_SEED_HEDGE_MS `; 0 asks every accountant at once).
- **` onSeed `**: The seed that was obtained, before the reveal is sent.
- **` onSeedError `**: Why no seed was obtained (each accountant's last answer), just before [SlotSeedUnavailableError](#slotseedunavailableerror) is thrown.

### CommitteeDecryptOptions

Decryption options for a registry-discovered committee slot.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/committeeClient.ts#L114)

```ts
export type CommitteeDecryptOptions = SlotCommitteeDecryptOptions;
```

Fields:

- **` binding `**: Original authorization preimage binding the complete ciphertext, identity, recipient and epoch.
- **` ciphertext `**: Group ciphertext to decrypt through committee authorization.
- **` identity `**: Original associated data used when encrypting the group ciphertext.
- **` decryptingSet `**: Historical coordinator selection; ignored by client-sealed delivery.
- **` blsPeers `**: Historical coordinator peer map; ignored by client-sealed delivery.
- **` userSignature `**: Optional Ed25519 slot-owner signature required by the keeper policy.
- **` ciphertextEpoch `**: Expected slot key epoch for detecting ciphertext-key rotation.
- **` targetKeykeeper `**: Pin the keeper this request targets (anti-Sybil); an on-chain assigned operator.
- **` threshold `**: Required number of distinct authenticated and pairing-verified contributions.
- **` recipient `**: Original client-held recipient created before requesting authorization.
- **` signal `**: Cancel the complete fan-out, including approvals and response bodies.
- **` verifyingShares `**: Authenticate this package against the slot's published commitment before use. Keys are keeper identifiers, values are 144-byte G2 || G1 verifying shares.
- **` fetchImpl `**: Guarded HTTP transport; defaults to global fetch.
- **` requestId `**: Sent as `x-request-id`. Use the same id when producing the KEM owner signature.

### CommitteeSignOptions

Signing options for a registry-discovered committee slot.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/committeeClient.ts#L110)

```ts
export type CommitteeSignOptions = SlotCommitteeSignOptions;
```

Fields:

- **` signingSet `**: Optional FROST participant identifiers selected for signing.
- **` userSignature `**: Optional Ed25519 slot-owner approval signature for the signing request.
- **` targetKeykeeper `**: Pin the keeper this request targets (anti-Sybil). Must be one of the slot's on-chain assigned operators; there is no way to point at an off-chain node.

### CommitteeSlotClient

Slot-based committee operations that discover keepers and verifiers from the chain.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/committeeClient.ts#L119)

```ts
export interface CommitteeSlotClient {
    sign(slotId: string, message: Uint8Array, opts?: SlotCommitteeSignOptions): Promise<FrostSignResult>;
    encrypt(slotId: string, plaintext: Uint8Array, opts?: {
        identity?: Uint8Array;
        epoch?: bigint | null;
    }): Promise<Uint8Array>;
    decrypt(slotId: string, opts: SlotCommitteeDecryptOptions): Promise<Uint8Array>;
    verifierDirectory(): Promise<CommitteeVerifier[]>;
}
```

Fields:

- **` sign `**: Committee-authorized threshold FROST signature over `message`.
- **` encrypt `**: Encrypt to the slot's group key. Local - reads the public key from chain, then does the crypto in-process: no verifier, no JWT, no keeper node, and **no credentials** (a client built with only `{chain}` can call this). BLS (encryption) slots only.
- **` decrypt `**: Discover assigned keepers, validate canonical epoch/quorum and collect client-sealed contributions. Recipient and request binding are required before holder authorization; no custody fallback exists.
- **` verifierDirectory `**: The resolved active verifier directory (discovered once, then cached).

### CommitteeSlotClientConfig

Chain discovery and holder-proof configuration for threshold signing and identity decryption.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/committeeClient.ts#L37)

```ts
export interface CommitteeSlotClientConfig {
    chain: TasraChainClient;
    holder?: string;
    credentials?: string[];
    dcqlRule?: string;
    holderProof?: string | HolderProofPerVerifier;
    ttlSecs?: number;
}
```

Fields:

- **` chain `**: Read client for the deployment (RPC + address book).
- **` holder `**: Holder DID (the credentials' subject). Required for ` CommitteeSlotClient.sign ` and ` CommitteeSlotClient.decrypt `, which must present credentials to the verifier committee. Not needed for ` CommitteeSlotClient.encrypt `, which only reads the slot's public group key from chain.
- **` credentials `**: Compact-JWS verifiable credentials presented to the committee. Required for sign/decrypt.
- **` dcqlRule `**: Ignored compatibility field. Verifiers fetch the committed rule from a keeper; supplying this field does not change authorization.
- **` holderProof `**: Holder proof-of-possession for the holder DID authentication key. Required for sign/decrypt. One string serves one verifier: the proof names its audience and burns a nonce that lives in that verifier, so on any deployment whose policy draws a committee the others answer 401 ("aud does not include this verifier"). Pass `holderProofPerVerifier({signer, audience, credentials, slotId})` there - it mints a fresh proof per drawn verifier, on every request.
- **` ttlSecs `**: Compound-token TTL in seconds (default 300).

### ContractName

Canonical contract names supported by the bundled ABI registry.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/index.ts#L67)

```ts
export type ContractName = keyof typeof CONTRACT_ABIS;
```

### ContractObservation

Observed contract code and proxy implementation compared with a manifest record.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/manifest.ts#L172)

```ts
export interface ContractObservation {
    name: string;
    address: Address;
    expectedCodeHash: Hex | null;
    observedCodeHash: Hex | null;
    implementation: Address | null;
    implementationCodeHash: Hex | null;
    matches: boolean;
}
```

Fields:

- **` name `**: Contract name from the manifest.
- **` address `**: Address read at the finalized block.
- **` expectedCodeHash `**: Runtime hash pinned by the manifest.
- **` observedCodeHash `**: Observed runtime hash, or null when no code exists.
- **` implementation `**: Observed proxy implementation address, if present.
- **` implementationCodeHash `**: Observed implementation runtime hash, if present.
- **` matches `**: Whether deployed code and any proxy implementation match the manifest.

### ContractRecord

Manifest record of one deployed contract and its code, transaction and proxy evidence.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/manifest.ts#L10)

```ts
export interface ContractRecord {
    name: string;
    address: Address;
    abi: string;
    runtimeCodeHash: Hex | null;
    deployment: {
        transactionHash: Hex;
        blockNumber: string;
    } | null;
    create2: {
        factory: Address;
        salt: Hex;
        initCodeHash: Hex;
    } | null;
    proxy: {
        implementation: Address;
        runtimeCodeHash: Hex;
        upgradeAuthority: Address | null;
    } | null;
}
```

Fields:

- **` name `**: Canonical contract name used as the address-book key.
- **` address `**: Deployed contract address.
- **` abi `**: Relative ABI artifact path in the release repository.
- **` runtimeCodeHash `**: Expected runtime-bytecode hash, or null before deployment evidence exists.
- **` deployment `**: Deployment transaction and decimal block number, or null when unavailable.
- **` create2 `**: Deterministic deployment inputs, or null for other deployment methods.
- **` proxy `**: Expected implementation, code hash and upgrade authority for a proxy.

### CreateSlotArgs

Slot key mode, keeper threshold, private authorization rule and creation policies.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L277)

```ts
export interface CreateSlotArgs extends RuleInput {
    ruleSalt?: Hex;
    k: number;
    n: number;
    mode: SlotMode;
    authType?: SlotAuthType;
    tags?: string[];
    slotId?: Hex;
    salt?: Hex;
    rulePolicy?: RulePolicyArgs;
    exportable?: boolean;
}
```

Fields:

- **` ruleSalt `**: Private 32-byte authorization-rule salt, generated when omitted. Distinct from the committee-selection salt.
- **` k `**: Minimum participating keeper shares required for an operation.
- **` n `**: Total keeper shares assigned to the slot.
- **` mode `**: Key algorithm and threshold operation family.
- **` authType `**: `KeyRegistry.AuthType` for this slot - how a holder authorises against the rule. Defaults to `'unspecified'` (ordinal 0), interpreted as OID4VP by current keepers. Choose `'oid4vp'` for wallet credentials or `'oauth'` for OAuth/OIDC. The separate administrative `'bls-bn254'` mode requires `'governance'` (ordinal 3); this type cannot authorize customer key modes or wallet grants. Update fleet readers to support ordinal 3 before creating authority slots.
- **` tags `**: Committee-draw filter tags; default `["keykeeper"]`.
- **` slotId `**: Explicit 32-byte slot identifier, generated when omitted.
- **` salt `**: 32-byte committee-selection salt, generated when omitted.
- **` rulePolicy `**: Install amendment authority in the creation transaction. Omission makes the rule immutable. A later policy transaction can lose the race with key generation.
- **` exportable `**: Allow raw share export, permitting a holder with enough shares to retain the reconstructed key permanently. Revocation cannot remove an exported key. Disabled by default and incompatible with rulePolicy.
- **` rule `**: Clear rule. OAuth and wallet policies share the DCQL grammar.

### CreateSlotFromPolicyArgs

Slot creation from an authored Rego policy instead of a rule string. The SDK packs
`oauthPolicy` into the canonical `kk_oauth` envelope with the network's own engine, refuses
it when a keeper would not store it, and commits the envelope. Requires `authType: 'oauth'`.
The packed envelope is returned as `rule`: provision exactly that string.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L329)

```ts
export type CreateSlotFromPolicyArgs = Omit<CreateSlotArgs, 'rule'> & {
    rule?: undefined;
    oauthPolicy: OauthPolicyInput;
};
```

Fields:

- **` tags `**: Committee-draw filter tags; default `["keykeeper"]`.
- **` n `**: Total keeper shares assigned to the slot.
- **` slotId `**: Explicit 32-byte slot identifier, generated when omitted.
- **` k `**: Minimum participating keeper shares required for an operation.
- **` mode `**: Key algorithm and threshold operation family.
- **` salt `**: 32-byte committee-selection salt, generated when omitted.
- **` rulePolicy `**: Install amendment authority in the creation transaction. Omission makes the rule immutable. A later policy transaction can lose the race with key generation.
- **` ruleSalt `**: Private 32-byte authorization-rule salt, generated when omitted. Distinct from the committee-selection salt.
- **` authType `**: `KeyRegistry.AuthType` for this slot - how a holder authorises against the rule. Defaults to `'unspecified'` (ordinal 0), interpreted as OID4VP by current keepers. Choose `'oid4vp'` for wallet credentials or `'oauth'` for OAuth/OIDC. The separate administrative `'bls-bn254'` mode requires `'governance'` (ordinal 3); this type cannot authorize customer key modes or wallet grants. Update fleet readers to support ordinal 3 before creating authority slots.
- **` exportable `**: Allow raw share export, permitting a holder with enough shares to retain the reconstructed key permanently. Revocation cannot remove an exported key. Disabled by default and incompatible with rulePolicy.
- **` rule `**: Must be omitted: the rule is the packed envelope.
- **` oauthPolicy `**: Rego policy source, token specifications and optional entrypoint.

### CreatorAuditPage

A keeper-signed page of audit rows whose signature verified.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L226)

```ts
export interface CreatorAuditPage {
    chainId: number;
    keeper: Address;
    slotId: Hex;
    requestDigest: Hex;
    resource: CreatorAuditResource;
    from: number;
    to: number;
    rows: CreatorAuditRow[];
    nextCursor: number | null;
    servedAt: number;
    signature: Hex;
}
```

Fields:

- **` chainId `**: Chain the keeper serves.
- **` keeper `**: Operator address of the keeper that signed the page (checksummed).
- **` slotId `**: Slot the page is about.
- **` requestDigest `**: Digest of the request this page answers.
- **` resource `**: Kind of operation the rows record.
- **` from `**: Requested range start, Unix seconds (inclusive).
- **` to `**: Requested range end, Unix seconds (exclusive).
- **` rows `**: Rows, newest first.
- **` nextCursor `**: Cursor for the next (older) page, or `null` when this page was not full.
- **` servedAt `**: Unix seconds the keeper served the page.
- **` signature `**: The keeper's ed25519 page signature.

### CreatorAuditResource

The audit resources: one per kind of operation the keeper records.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L83)

```ts
export type CreatorAuditResource = Exclude<CreatorReadResource, 'metering-statements'>;
```

### CreatorAuditRow

One operation as the keeper recorded it, in the creator's view.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L206)

```ts
export interface CreatorAuditRow {
    id: number;
    createdAtMs: number;
    subject: string;
    outcome: string;
    contentSha256: Hex | null;
    identityRef: Hex | null;
    epoch: number | null;
    requestId: string | null;
}
```

Fields:

- **` id `**: Keeper-local row id.
- **` createdAtMs `**: Creation time, Unix milliseconds.
- **` subject `**: The presentation's `vp_hash`; never a stable holder identity.
- **` outcome `**: Outcome, such as `success`.
- **` contentSha256 `**: SHA-256 of the signed message (sign) or ciphertext (decrypt); `null` for IBE extraction.
- **` identityRef `**: Per-slot pseudonym of the identity hash (decrypt and IBE extraction); see [creatorIdentityRef](#creatoridentityref).
- **` epoch `**: Key epoch, when recorded.
- **` requestId `**: The caller's request id, when one was sent.

### CreatorReadErrorCode

Stable refusal categories of a creator read; branch on `code`, never on the message.
`not-registered`: NodeRegistry holds no 32-byte identity key or URL for the keeper.
`not-assigned`: the keeper is not assigned to the slot, so its signature cannot speak for it.
`unreachable`: the keeper could not be reached or its reply could not be read (retryable).
`unsupported`: the keeper predates these routes (404 or 405 without a refusal code).
`refused`: the keeper refused the request; `status` and `keeperCode` say why.
`malformed`: the reply is not a well-formed page. `mismatch`: it is about another chain,
keeper, slot, request, range or resource. `bad-signature`: a page or statement signature, or a
statement digest, does not verify.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L130)

```ts
export type CreatorReadErrorCode = 'not-registered' | 'not-assigned' | 'unreachable' | 'unsupported' | 'refused' | 'malformed' | 'mismatch' | 'bad-signature';
```

### CreatorReadOptions

Who reads, from which keeper, and how.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L637)

```ts
export interface CreatorReadOptions {
    slotId: Hex;
    keeper: Address;
    signer: TypedDataSigner;
    delegation?: PresentationDelegation;
    from: number;
    to: number;
    limit?: number;
    description?: string;
    ttlSecs?: number;
    nowSecs?: number;
    chainId?: number;
    fetchImpl?: typeof fetch;
    route?: (url: string) => string;
    allowLocalHttp?: boolean;
    signal?: AbortSignal;
}
```

Fields:

- **` slotId `**: Slot to read.
- **` keeper `**: Operator address of the keeper to read from; it must be assigned to the slot.
- **` signer `**: The slot's current creator, or a delegate named by `delegation`. Signs one request per page.
- **` delegation `**: A creator-signed delegation naming the slot and the action (`read-metering` or `read-audit`).
- **` from `**: Range start, Unix seconds.
- **` to `**: Range end, Unix seconds.
- **` limit `**: Page size; defaults to the largest the keeper serves (64 statements, 500 audit rows).
- **` description `**: Text the signer's wallet shows; at most 512 UTF-8 bytes.
- **` ttlSecs `**: Authorization lifetime in seconds, 1 to 300 (default 300).
- **` nowSecs `**: Issue time in Unix seconds; defaults to the local clock.
- **` chainId `**: Expected chain; defaults to the chain the client's RPC answers.
- **` fetchImpl `**: Fetch used for the keeper request; defaults to the global fetch.
- **` route `**: Map the registered keeper URL to the address to request, for an application with mapped keeper routes.
- **` allowLocalHttp `**: Allow loopback HTTP on the disposable local chain 43112 only. Default false.
- **` signal `**: Cancel the read. Chain reads and the keeper request are each bounded to 15 seconds.

### CreatorReadRequest

One creator read request: exactly one page at one keeper. Every field is signed.
Statements take `from`/`to` as inclusive window starts and no cursor; audit reads take
`[from, to)` on row creation time and an optional cursor (the previous page's `nextCursor`).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L96)

```ts
export interface CreatorReadRequest {
    chainId: number;
    slotId: Hex;
    audience: Address;
    resource: CreatorReadResource;
    from: number;
    to: number;
    cursor: number | null;
    limit: number;
    issuedAt: number;
    nonce: Hex;
}
```

Fields:

- **` chainId `**: Chain the keeper serves.
- **` slotId `**: 32-byte slot id.
- **` audience `**: Operator address of the keeper that may serve it, or the zero address for any assigned keeper.
- **` resource `**: What is read.
- **` from `**: Range start, Unix seconds.
- **` to `**: Range end, Unix seconds.
- **` cursor `**: Audit only: exclusive upper bound on row id, or `null` for the newest rows. Statements: `null`.
- **` limit `**: Page size: 1 to 64 statements, or 1 to 500 audit rows.
- **` issuedAt `**: Unix seconds the request was issued; a keeper accepts it for 300 s.
- **` nonce `**: 16 random bytes; a keeper serves one request digest once.

### CreatorReadResource

What a creator reads. The name and its one-byte code are both part of the signed request.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L81)

```ts
export type CreatorReadResource = 'metering-statements' | 'audit-sign' | 'audit-decrypt' | 'audit-ibe-extract';
```

### CreatorStatementPage

A keeper-signed page of window statements whose page and statement signatures verified.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L182)

```ts
export interface CreatorStatementPage {
    chainId: number;
    keeper: Address;
    slotId: Hex;
    requestDigest: Hex;
    from: number;
    to: number;
    statements: VerifiedMeteringStatement[];
    nextFrom: number | null;
    servedAt: number;
    signature: Hex;
}
```

Fields:

- **` chainId `**: Chain the keeper serves.
- **` keeper `**: Operator address of the keeper that signed the page (checksummed).
- **` slotId `**: Slot the page is about.
- **` requestDigest `**: Digest of the request this page answers.
- **` from `**: Requested first window start.
- **` to `**: Requested last window start.
- **` statements `**: Statements held for windows in `[from, to]`, ascending by window start.
- **` nextFrom `**: `from` of the next page, or `null` when the range is exhausted.
- **` servedAt `**: Unix seconds the keeper served the page.
- **` signature `**: The keeper's ed25519 page signature.

### CustodyFailure

The last threshold-ECDSA reshare the keeper failed for the slot, as it signed it.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L47)

```ts
export interface CustodyFailure {
    committeeVersion: number;
    blamedOperatorId: number | null;
    reason: string;
}
```

Fields:

- **` committeeVersion `**: Committee version the failed reshare targeted.
- **` blamedOperatorId `**: On-chain operator id of the party the refusal named, or `null` when it named none.
- **` reason `**: The keeper's reason text; diagnostic, never parse it.

### CustodyHealthErrorCode

Stable refusal categories of a custody-health reply; branch on `code`, never on the message.
`unreachable` and `stale` may pass on a later poll; the others need a different keeper or reply.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L88)

```ts
export type CustodyHealthErrorCode = 'unsigned' | 'malformed' | 'bad-signature' | 'stale' | 'mismatch' | 'not-registered' | 'unreachable' | 'no-slot';
```

### CustodyHealthLevel

How a committee fares against its threshold: the keepers' own classification.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L321)

```ts
export type CustodyHealthLevel = 'ok' | 'at_risk' | 'frozen';
```

### CustodyHealthReport

A slot's custody health: chain state read by the SDK, and the keepers' verified statements.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L355)

```ts
export interface CustodyHealthReport {
    slotId: Hex;
    chainId: number;
    chain: {
        mode: number;
        publicKey: Hex;
        epoch: number;
        committeeVersion: number;
        k: number;
        n: number;
        cancelled: boolean;
        rotationLocked: boolean | null;
    };
    committee: {
        members: number;
        liveMembers: number;
        margin: number;
        notLive: Address[];
    };
    health: CustodyHealthLevel;
    current: Address[];
    proven: boolean;
    pending: Address[];
    reports: VerifiedCustodyReport[];
    refused: {
        operator: Address;
        error: CustodyHealthError;
    }[];
}
```

Fields:

- **` slotId `**: Slot that was polled.
- **` chainId `**: Chain the statements were checked against.
- **` chain `**: The slot as the chain records it.
- **` committee `**: The committee's liveness, from NodeRegistry: a live member is an active, keeper-tagged operator.
- **` health `**: Classification from `liveMembers`, `k` and `n`.
- **` current `**: Members whose verified statement proves a share of the chain's current generation.
- **` proven `**: Whether at least `k` members proved it, so the current generation can sign without any older one.
- **` pending `**: Members whose verified statement reports a reshare they have not finished.
- **` reports `**: Every verified statement, one per member that answered.
- **` refused `**: Members whose reply was refused or not received; none of these is counted.

### CustodyReshareState

The reshare states a keeper reports for its own share.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L43)

```ts
export type CustodyReshareState = 'current' | 'pending' | 'not_member' | 'no_key' | 'unknown';
```

### CustodyStatement

What one keeper signed about one slot. Hex fields are lowercase.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L57)

```ts
export interface CustodyStatement {
    chainId: number;
    slot: Hex;
    operator: Address;
    epoch: number;
    committeeVersion: number;
    publicKey: Hex;
    reshare: CustodyReshareState;
    shareCommitteeVersion: number | null;
    shareMatchesChainKey: boolean | null;
    retainedGenerations: number | null;
    lastFailure: CustodyFailure | null;
    observedAt: number;
}
```

Fields:

- **` chainId `**: Chain the keeper read.
- **` slot `**: Slot the statement is about.
- **` operator `**: Operator address of the signing keeper.
- **` epoch `**: The chain's key epoch as the keeper read it.
- **` committeeVersion `**: The chain's committee version as the keeper read it.
- **` publicKey `**: The chain's anchored public key as the keeper read it; `0x` before a key exists.
- **` reshare `**: Whether the keeper's share is at the chain's generation; `pending` means a reshare it has not finished.
- **` shareCommitteeVersion `**: Committee version of the share the keeper holds, or `null` when it holds none or cannot tell.
- **` shareMatchesChainKey `**: Whether the keeper's share belongs to the chain's key, or `null` when it cannot tell.
- **` retainedGenerations `**: Older share generations the keeper still holds, or `null` when it cannot tell.
- **` lastFailure `**: The keeper's last failed reshare of this slot, or `null`.
- **` observedAt `**: Unix seconds at which the keeper made the statement.

### DecodedEvent

A normalized, storage-ready decoded log.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/events.ts#L90)

```ts
export interface DecodedEvent {
    category: EventCategory;
    contract: ContractName;
    address: Address;
    eventName: string;
    args: Record<string, unknown>;
    blockNumber: bigint;
    blockHash: string | null;
    txHash: string;
    txIndex: number | null;
    logIndex: number;
}
```

Fields:

- **` category `**: Display category derived from the contract and event name.
- **` contract `**: Contract ABI used to decode this event.
- **` address `**: Contract address that emitted the log.
- **` eventName `**: Decoded event name from the contract ABI.
- **` args `**: Decoded args (bigints preserved; use `jsonSafe` before persisting).
- **` blockNumber `**: Block containing the log.
- **` blockHash `**: Block hash reported by the RPC, or null when unavailable.
- **` txHash `**: Hash of the transaction that emitted the log.
- **` txIndex `**: Transaction position within the block, or null when unavailable.
- **` logIndex `**: Log position within the block.

### EventCategory

Display category assigned to decoded contract events.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/events.ts#L13)

```ts
export type EventCategory = 'node' | 'slot' | 'slashing' | 'tasra' | 'settlement' | 'beacon' | 'governance';
```

### ExpectedCreatorPage

What a page must answer, and the key it must be signed with.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L509)

```ts
export interface ExpectedCreatorPage {
    request: CreatorReadRequest;
    keyRegistry: Address;
    keeper: Address;
    keeperPublicKey: Uint8Array | Hex;
    windowSecs?: number;
}
```

Fields:

- **` request `**: The request that was signed and sent.
- **` keyRegistry `**: The deployment's KeyRegistry the request digest is bound to.
- **` keeper `**: Operator address of the keeper that was asked.
- **` keeperPublicKey `**: That keeper's identity key as NodeRegistry holds it (32 bytes, or its hex).
- **` windowSecs `**: Statements only: the window length every statement must have, when known.

### ExpectedCustodyReply

What a reply must be about, and the key it must be signed with.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L215)

```ts
export interface ExpectedCustodyReply {
    chainId: number;
    slotId: Hex;
    operator: Address;
    registeredPublicKey: Uint8Array | Hex;
    nowSecs?: number;
    maxAgeSecs?: number;
}
```

Fields:

- **` chainId `**: Chain the statement must name.
- **` slotId `**: Slot that was polled.
- **` operator `**: Operator whose keeper was polled.
- **` registeredPublicKey `**: The operator's identity key as NodeRegistry holds it (32 bytes, or its hex).
- **` nowSecs `**: Current Unix seconds; defaults to the local clock.
- **` maxAgeSecs `**: Maximum statement age in either direction, in seconds; defaults to ` CUSTODY_STATEMENT_MAX_AGE_SECS `.

### FetchOpts

Timeout and optional bearer authorization for direct service reads.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L12)

```ts
export interface FetchOpts {
    timeoutMs?: number;
    jwt?: string;
}
```

Fields:

- **` timeoutMs `**: Per-request timeout in ms (default 4000).
- **` jwt `**: Bearer JWT for the authenticated keeper reads. `nodeApi.keys` and `nodeApi.keySlot` require one (a keeper answers 401 without it); a user token comes from a verifier JWT route that current networks no longer serve, so on those networks these reads need an operator's admin token. `nodeApi.metering` additionally needs the keeper to keep `metering_bearer_route` on: by default it is off, the route is unrouted (404, raised as `RouteRetiredError`), and meter reads use `GET /v1/metering/:id/signed`.

### FollowedHead

A followed header.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/headFollower.ts#L30)

```ts
export interface FollowedHead extends PinnedBlock {
    parentHash: Hex;
}
```

Fields:

- **` parentHash `**: Hash of the parent block.
- **` blockNumber `**: Block number.
- **` blockHash `**: Block hash.
- **` blockTimestamp `**: Block timestamp, Unix seconds.

### GetLogsWindowedOpts

Inclusive block range, contract filter and progress callback for event scanning.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/client.ts#L157)

```ts
export interface GetLogsWindowedOpts {
    fromBlock: bigint;
    toBlock: bigint;
    contracts?: ContractName[];
    windowSize?: number;
    onWindow?: (toBlock: bigint, events: DecodedEvent[]) => void;
}
```

Fields:

- **` fromBlock `**: First block to scan, inclusive.
- **` toBlock `**: Last block to scan, inclusive.
- **` contracts `**: Restrict to these contracts (default: all present in the AddressBook).
- **` windowSize `**: Number of blocks per query; defaults to the client logWindow setting.
- **` onWindow `**: Called after each window with the last block scanned (progress).

### HeadFollower

A started (or startable) head follower for one client.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/headFollower.ts#L52)

```ts
export interface HeadFollower {
    readonly finality: 'instant' | 'probabilistic';
    tip(): FollowedHead | undefined;
    isCanonical(at: PinnedBlock): boolean | undefined;
    live(): boolean;
    ingest(header: unknown): Promise<void>;
    ingestFinalized(header: unknown): Promise<void>;
    onHead(listener: (tip: FollowedHead) => void): () => void;
    noteMinedBlock(blockNumber: bigint): void;
    gaps(): number;
    start(): void;
    stop(): void;
}
```

Fields:

- **` finality `**: The finality the deployment was declared with.
- **` tip `**: The newest header while live, otherwise undefined.
- **` isCanonical `**: True only when `at` is provably canonical (see module comment); false or undefined means: recheck by RPC.
- **` live `**: Whether a head or poll confirmed the tip within `liveAfterMs` (and, when opted in, its block is at most `maxTipAgeMs` old).
- **` ingest `**: Feed one header (the poller, a newHeads subscription or tests). Serialized; never throws.
- **` ingestFinalized `**: Feed the RPC's current `finalized` header (read beside `latest`). Serialized; never throws.
- **` onHead `**: Run `listener` after every new tip; returns the unsubscribe function.
- **` noteMinedBlock `**: A block this process saw one of its own transactions mined in. Until the followed tip reaches it, `tip()` answers undefined (callers read the RPC head): an older tip cannot show that transaction's effects, so a read at it would contradict what the caller just observed.
- **` gaps `**: Number of gaps (unlinkable headers) seen; diagnostics only.
- **` start `**: Start polling (HTTP) or subscribing (WebSocket). Idempotent.
- **` stop `**: Stop and forget every header.

### HeadFollowerOptions

Head follower options.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/headFollower.ts#L36)

```ts
export interface HeadFollowerOptions {
    finality?: 'instant' | 'probabilistic';
    window?: number;
    liveAfterMs?: number;
    maxTipAgeMs?: number;
    pollMs?: number;
    now?: () => number;
}
```

Fields:

- **` finality `**: `instant` (an accepted block never reorganizes: Avalanche C-Chain) lets `isCanonical` answer; default `probabilistic` (it never does).
- **` window `**: Headers held, 2..1024 (default 64); also the deepest reorg or gap it links back.
- **` liveAfterMs `**: A follower whose tip no head or poll confirmed for this long is not live (default and maximum 2000 ms).
- **` maxTipAgeMs `**: Opt-in: also refuse a tip whose block timestamp is older than this (1..2000 ms; default off).
- **` pollMs `**: Poll interval on HTTP transports, below `liveAfterMs` (default min(1000, liveAfterMs / 2) ms). WebSocket transports subscribe instead.
- **` now `**: Clock in ms (tests).

### KeeperProvisionResult

One keeper's answer. `pending` marks a rule stored against a PENDING amendment.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/provisionRule.ts#L90)

```ts
export interface KeeperProvisionResult {
    url: string;
    ok: boolean;
    provisioned?: boolean;
    pending?: boolean;
    pendingVersion?: number;
    status?: number;
    error?: string;
    authorizedBy?: 'creator' | 'delegate' | 'rule_admin';
}
```

Fields:

- **` url `**: Keeper endpoint contacted by this attempt.
- **` ok `**: Whether the keeper accepted the HTTP request.
- **` provisioned `**: The active rule was filled in by THIS call (false when it was already present).
- **` pending `**: Whether the keeper stored the rule for a pending amendment.
- **` pendingVersion `**: Pending amendment version reported by the keeper.
- **` status `**: HTTP status when a response was received.
- **` error `**: Bounded response text or transport error for a failed delivery.
- **` authorizedBy `**: Which authority the keeper accepted the signature as, when it says.

### KeyListReply

Slot summaries returned by a keeper key-list endpoint.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L109)

```ts
export interface KeyListReply {
    slots: KeySlotSummary[];
    [k: string]: unknown;
}
```

Fields:

- **` slots `**: Slot summaries included in the keeper response.

### KeyRotationLockedEvent

One `KeyRotationLocked` event.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L208)

```ts
export interface KeyRotationLockedEvent {
    slotId: Hex;
    address: Address;
    blockNumber: bigint | null;
    transactionHash: Hex | null;
}
```

Fields:

- **` slotId `**: Slot whose rotation was locked.
- **` address `**: Contract that emitted the event; compare it with the deployment's KeyRegistry.
- **` blockNumber `**: Block of the event, when the log carries it.
- **` transactionHash `**: Transaction of the event, when the log carries it.

### KeySlotSummary

Keeper-reported slot threshold, key epoch and optional rule or activity metadata.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L84)

```ts
export interface KeySlotSummary {
    key_slot_id: string;
    threshold_k: number;
    threshold_n: number;
    epoch: number;
    group_public_key?: string | null;
    dcql_rule?: string | null;
    mode?: string;
    created_at?: string;
    last_signed_at?: string | null;
    [k: string]: unknown;
}
```

Fields:

- **` key_slot_id `**: Slot identifier returned by the keeper.
- **` threshold_k `**: Required threshold shares reported for the slot.
- **` threshold_n `**: Total assigned participants reported for the slot.
- **` epoch `**: Slot key epoch reported by the keeper.
- **` group_public_key `**: Encoded group public key, or null when the service has no ready key.
- **` dcql_rule `**: Disclosed authorization rule text, when included by the service.
- **` mode `**: Slot key mode reported by the keeper.
- **` created_at `**: Creation timestamp string reported by the service.
- **` last_signed_at `**: Most recent signing timestamp reported by the service, or null when absent.

### MeteringReply

Keeper-reported operation counts for a slot and optional subject breakdown.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L133)

```ts
export interface MeteringReply {
    key_slot_id: string;
    since?: string;
    until?: string;
    total: number;
    by_subject?: Array<{
        subject: string;
        count: number;
    }>;
    attestation?: unknown;
    [k: string]: unknown;
}
```

Fields:

- **` key_slot_id `**: Slot identifier whose operation counts were requested.
- **` since `**: Start of the reporting interval, when supplied by the service.
- **` until `**: End of the reporting interval, when supplied by the service.
- **` total `**: Total operations counted by the service.
- **` by_subject `**: Optional operation counts grouped by subject.
- **` attestation `**: Optional service-provided attestation; this read helper does not verify it.

### MeteringStatement

A window statement as the keeper signed it. Hex fields are lowercase.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L150)

```ts
export interface MeteringStatement {
    chainId: number;
    slotId: Hex;
    keeper: Hex;
    windowStart: number;
    windowSecs: number;
    bySubject: {
        subject: string;
        ops: number;
    }[];
    signers: number[];
    verifierOperators: Hex[];
    verifierUnits: {
        operator: Hex;
        units: number;
    }[] | null;
}
```

Fields:

- **` chainId `**: Chain the keeper serves.
- **` slotId `**: 32-byte slot id.
- **` keeper `**: Operator address of the stating keeper.
- **` windowStart `**: Unix seconds; a multiple of `windowSecs`.
- **` windowSecs `**: Window length in seconds.
- **` bySubject `**: Successful metered operations per subject (a presentation's `vp_hash`), ascending by subject bytes.
- **` signers `**: FROST signer identifiers that signed in the window, ascending.
- **` verifierOperators `**: Verifier operators that authorized in the window, ascending.
- **` verifierUnits `**: Authorizations counted per verifier operator, or `null` for a statement that does not count them.

### NetworkManifest

Versioned network deployment record published in tasra-releases.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/manifest.ts#L43)

```ts
export interface NetworkManifest {
    schemaVersion: 1;
    network: NetworkName;
    chainId: number;
    deploymentId: string;
    revision: number;
    status: 'planned' | 'active' | 'retired';
    protocolVersion: string;
    verifiedAt: {
        blockNumber: string;
        blockHash: Hex;
        timestamp: string;
    } | null;
    contracts: ContractRecord[];
    services: {
        kind: string;
        url: string;
    }[];
}
```

Fields:

- **` schemaVersion `**: Network manifest schema version.
- **` network `**: Network profile associated with this deployment.
- **` chainId `**: EVM chain ID matching the selected network profile.
- **` deploymentId `**: Stable deployment identifier.
- **` revision `**: Positive revision number of this deployment record.
- **` status `**: Lifecycle state; only active records can configure live clients.
- **` protocolVersion `**: Network protocol compatibility version.
- **` verifiedAt `**: Canonical block and timestamp recorded when deployment evidence was collected.
- **` contracts `**: Contract addresses and deployment evidence.
- **` services `**: Public service endpoints advertised by this network.

### NetworkName

Supported network profile identifier.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/networks.ts#L7)

```ts
export type NetworkName = 'local' | 'testnet' | 'mainnet';
```

### NetworkPreset

Default network currency, RPC, governance and token configuration.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/networks.ts#L11)

```ts
export interface NetworkPreset {
    readonly chainId: number;
    readonly rpcUrl: string;
    readonly nativeCurrency: Readonly<{
        name: string;
        symbol: string;
        decimals: number;
    }>;
    readonly eurc: Readonly<{
        kind: 'mock' | 'circle';
        address: string | null;
        name: string;
        symbol: string;
        decimals: number;
        faucet: boolean;
    }>;
    readonly governance: Readonly<{
        delaySecs: number;
        floorSecs: number;
    }>;
    readonly productionPosture: boolean;
}
```

Fields:

- **` chainId `**: Default EVM chain identifier for this network profile.
- **` rpcUrl `**: Default JSON-RPC endpoint; deployed configuration may supply an explicit override.
- **` nativeCurrency `**: Native gas-token name, symbol and decimal precision.
- **` eurc `**: EURC token policy, metadata and faucet eligibility; address may require deployment resolution.
- **` governance `**: Configured governance delay and minimum delay, both in seconds.
- **` productionPosture `**: Deployment-policy flag carried by the profile; the SDK does not use it to establish network readiness.

### NodeInfo

Keeper-reported runtime and connectivity metadata; fields depend on the server response.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L59)

```ts
export interface NodeInfo {
    peer_id?: string;
    node_identifier?: number;
    version?: string;
    build_profile?: string;
    uptime_secs?: number;
    connected_peers?: number | null;
    rate_limit_enabled?: boolean;
    admin_scope_enabled?: boolean;
    admin_auth?: 'separate' | 'unconfigured';
    [k: string]: unknown;
}
```

Fields:

- **` peer_id `**: Keeper-reported network peer identifier.
- **` node_identifier `**: Keeper-reported node identifier.
- **` version `**: Keeper software version reported by the service.
- **` build_profile `**: Build profile reported by the keeper.
- **` uptime_secs `**: Keeper process uptime in seconds, as reported by the service.
- **` connected_peers `**: Reported connected-peer count, or null when unavailable.
- **` rate_limit_enabled `**: Whether the keeper reports rate limiting as enabled.
- **` admin_scope_enabled `**: Whether the keeper reports administrative scope checks as enabled.
- **` admin_auth `**: Separate admin-key verification, or administrative routes awaiting operator configuration. Missing on older keepers.

### PermitRelayCall

A raw relay call carrying a signed permit, ready for a raw relay submitter.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayPermit.ts#L133)

```ts
export interface PermitRelayCall extends RelayRawCall {
    permit: SignedPermit;
}
```

Fields:

- **` permit `**: The signed permit, for the application's own record.
- **` to `**: Target contract.
- **` data `**: Exact calldata; it carries its own authorisation.
- **` label `**: Label for the recovery record; defaults to the submitter's.
- **` outcome `**: Proof of the outcome, read from the trusted chain.
- **` replaySafe `**: Declare that the chain lets this exact calldata take effect at most once (an EIP-2612 permit spends its own nonce). Only then are the same signed bytes offered to a second provider or sent again after a restart. Unset, exactly one provider ever receives the request.
- **` deadlineSecs `**: Seconds the relayer may still send the call after signing, 30..3000 (default 300).

### PermitRelayParams

What to permit and under which token domain.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayPermit.ts#L113)

```ts
export interface PermitRelayParams {
    token: Address;
    spender: Address;
    value: bigint;
    deadline: number;
    domain?: {
        name: string;
        version: string;
    };
    label?: string;
    signer?: RelayAbortableSigner;
    signal?: AbortSignal;
}
```

Fields:

- **` token `**: EIP-2612 token.
- **` spender `**: Account to receive the allowance. The relayer sponsors a permit only for a spender it also sponsors.
- **` value `**: Exact allowance in base units.
- **` deadline `**: Exact Unix seconds after which the token refuses the permit; also when an unexecuted permit is proven void.
- **` domain `**: Token's EIP-712 domain name and version; `TasraToken`'s when omitted.
- **` label `**: Label for the relay recovery record.
- **` signer `**: Abortable replacement for the wallet's `signTypedData`.
- **` signal `**: Ends the signing step. Without an abortable `signer` the wallet may still produce a signature afterwards; it is never used.

### ProposeRuleArgs

A rule amendment: the new rule (a clear rule string, or an authored Rego policy the SDK packs
into a `kk_oauth` envelope) for an existing slot, committed with the slot's saved rule salt.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L431)

```ts
export type ProposeRuleArgs = ({
    rule: string;
} | {
    oauthPolicy: OauthPolicyInput;
}) & {
    slotId: Hex;
    ruleSalt: Hex;
};
```

Fields:

- **` slotId `**: 32-byte identifier of the slot whose rule changes.
- **` ruleSalt `**: The slot's rule salt (from creation). Amendments reuse it; it is never minted here.

### ProposeRuleResult

A confirmed `proposeRuleUpdate`, decoded from its `RuleUpdateProposed` event.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L487)

```ts
export interface ProposeRuleResult {
    slotId: Hex;
    txHash: Hex;
    version: number;
    notBefore: number;
    ruleCommitment: Hex;
    ruleSalt: Hex;
    rule: string;
    relay?: RelayReceipt;
}
```

Fields:

- **` slotId `**: Slot whose rule amendment was proposed.
- **` txHash `**: Transaction that carried the proposal.
- **` version `**: Amendment version the contract assigned.
- **` notBefore `**: Chain time (Unix seconds) from which the amendment may activate.
- **` ruleCommitment `**: Salted commitment of the proposed rule.
- **` ruleSalt `**: Rule salt the commitment was computed with.
- **` rule `**: Exact rule string committed; deliver exactly this to the keepers.
- **` relay `**: Relay receipt, when the proposal was gas-sponsored.

### ProvisionRuleArgs

Creator-signed rule delivery request with the private salt used at slot creation.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/provisionRule.ts#L41)

```ts
export interface ProvisionRuleArgs extends RuleInput {
    slotId: Hex;
    ruleSalt: Hex;
    signer: TypedDataSigner;
    ttlSecs?: number;
    nowSecs?: number;
    description?: string;
    signal?: AbortSignal;
    keeperUrls?: string[];
    fetchImpl?: typeof fetch;
    expect?: 'active' | 'pending';
    retryConflictMs?: number;
    delegation?: PresentationDelegation;
}
```

Fields:

- **` slotId `**: 32-byte identifier of the slot to provision.
- **` ruleSalt `**: The 32-byte rule salt `createSlot` returned. It exists NOWHERE else.
- **` signer `**: The slot's creator key (or a key it delegated to).
- **` ttlSecs `**: Seconds the authorisation stays valid (default 600; the keeper caps at 3600).
- **` nowSecs `**: Authorization issue time in Unix seconds; defaults to the current clock.
- **` description `**: Consent description included in the creator signature.
- **` signal `**: Cancel pending keeper HTTP requests.
- **` keeperUrls `**: Overrides the on-chain committee; for tests and for a topology chain cannot see.
- **` fetchImpl `**: HTTP implementation used for rule delivery.
- **` expect `**: Which rule the keepers must store. `'active'` (default) is the slot's current rule, delivered once per keeper exactly as before. `'pending'` is a proposed amendment: a keeper that has not yet ingested the proposal is retried, and a keeper that stores it as the ACTIVE rule is an error.
- **` retryConflictMs `**: Milliseconds to keep retrying a keeper that has not yet ingested the proposal, every 3 s (default 120000). Used only with `expect: 'pending'`, and must not exceed `ttlSecs`, because one signature serves every retry.
- **` delegation `**: A creator delegation authorizing `signer` to deliver for the creator. A rule admin delivering a pending amendment signs without one; keepers do not accept an admin delegation.
- **` rule `**: Clear rule. OAuth and wallet policies share the DCQL grammar.

### ProvisionRuleResult

Committed rule hash and per-keeper delivery outcomes.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/provisionRule.ts#L124)

```ts
export interface ProvisionRuleResult {
    slotId: Hex;
    ruleCommitment: Hex;
    results: KeeperProvisionResult[];
}
```

Fields:

- **` slotId `**: Slot whose authorization rule was delivered.
- **` ruleCommitment `**: Salted commitment computed from the submitted rule and saved salt.
- **` results `**: Delivery result for each selected keeper.

### RawRelayConfig

Approved relay providers, durable recovery callbacks and limits of a raw relay submitter.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L188)

```ts
export interface RawRelayConfig {
    approvals: readonly ServiceApproval[];
    transport: RelayTransport;
    label?: string;
    persistAttempt: (attempt: RelayRawAttempt) => Promise<void>;
    resumeAttempt?: (intent: RelayRawIntent) => Promise<RelayRawAttempt | undefined>;
    sponsorship?: RelayRawSponsorshipConfig;
    session?: RelaySession;
    pollMs?: number;
    timeoutMs?: number;
    maxAttempts?: number;
    attemptMs?: number;
    busyRetries?: number;
    signTimeoutMs?: number;
    signer?: RelayAbortableSigner;
    finality?: RelayFinality;
}
```

Fields:

- **` approvals `**: Application approvals, in preference order.
- **` transport `**: Guarded HTTP transport for service authentication and relay submission.
- **` label `**: Default label for recovery records.
- **` persistAttempt `**: Persist the signed request before any endpoint receives it. Required.
- **` resumeAttempt `**: Load this operation's previous attempt before signing, including after a restart.
- **` sponsorship `**: One presentation per request; excludes `session`.
- **` session `**: Relay session whose voucher sponsors every request; excludes `sponsorship`.
- **` pollMs `**: Status polling interval in milliseconds; defaults to 1500.
- **` timeoutMs `**: Deadline in milliseconds for one submission, at most 120000 (the default). Signing with `signTimeoutMs`, sponsorship approval and session presentation do not count.
- **` maxAttempts `**: Providers a replay-safe call may be offered to, 1..3; any other call is offered to one.
- **` attemptMs `**: Watching time per provider before a replay-safe call moves on, in milliseconds; defaults to 10000, at most 30000.
- **` busyRetries `**: Re-sends of the identical bytes to the same provider after a busy refusal, 0..5 (default 3).
- **` signTimeoutMs `**: Separate limit for the envelope signature, as `RegisteredRelayConfig.signTimeoutMs`.
- **` signer `**: Abortable replacement for the wallet's `signMessage`.
- **` finality `**: Block tag passed to every outcome proof; defaults to `latest`.

### ReadCustodyHealthOptions

Transport and policy for [readCustodyHealth](#readcustodyhealth).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L337)

```ts
export interface ReadCustodyHealthOptions {
    chainId?: number;
    fetchImpl?: typeof fetch;
    route?: (url: string) => string;
    allowLocalHttp?: boolean;
    signal?: AbortSignal;
    nowSecs?: number;
    maxAgeSecs?: number;
}
```

Fields:

- **` chainId `**: Expected chain; defaults to the chain the client's RPC answers.
- **` fetchImpl `**: Fetch used for the keeper requests; defaults to the global fetch.
- **` route `**: Map a registered keeper URL to the address to request, for an application with mapped keeper routes.
- **` allowLocalHttp `**: Allow loopback HTTP on the disposable local chain 43112 only. Default false.
- **` signal `**: Cancel the poll. The complete poll is bounded to 15 seconds.
- **` nowSecs `**: Current Unix seconds for the freshness check; defaults to the local clock.
- **` maxAgeSecs `**: Maximum statement age in seconds; defaults to ` CUSTODY_STATEMENT_MAX_AGE_SECS `.

### RegisteredAgentSession

Session pinned to its authenticated provider, with a closure for polling that provider.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredAgent.ts#L62)

```ts
export interface RegisteredAgentSession extends Readonly<CreateSessionResult> {
    readonly sessionGrantRequest?: SessionGrantRequestWire;
    readonly profile: Readonly<ApprovedAgentProfile>;
    readonly recovery: AgentSessionRecovery;
    poll(signal?: AbortSignal): Promise<SessionStatusResult>;
}
```

Fields:

- **` sessionGrantRequest `**: Session mode: the canonical session-grant request this session was opened with (its key thumbprint is in the wallet nonce).
- **` profile `**: Provider identity and endpoint pinned when the session was opened.
- **` recovery `**: Private JSON checkpoint of this session. Save it before wallet delivery to restore the session after a restart.
- **` poll `**: Poll only the original endpoint/profile. A provider change requires a fresh wallet session.
- **` sessionId `**: Opened authorization session identifier.
- **` pollSecret `**: Bearer token for polling - treat as a secret
- **` qrPayload `**: OpenID4VP deep link for a wallet or QR code.
- **` requestUri `**: URL from which the wallet retrieves the signed request.
- **` sessionGrantParams `**: Session mode: the granted (clamped) session parameters the agent answered at creation.

### RegisteredOauthAgentSession

An `oauth` session pinned to its authenticated provider: no QR and no Request Object;
the client delivers a DPoP-bound access token to `dpopHtu`. The values are as the agent answered
them; `dpopHtu` and `platformAudience` were checked against the approved endpoint and chain, the
nonce is checked against the chain-anchored draw by `assertAnchoredOauthSession`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredAgent.ts#L81)

```ts
export interface RegisteredOauthAgentSession extends Readonly<CreateOauthSessionResult> {
    readonly sessionGrantRequest?: SessionGrantRequestWire;
    readonly profile: Readonly<ApprovedAgentProfile>;
    poll(signal?: AbortSignal): Promise<SessionStatusResult>;
}
```

Fields:

- **` sessionGrantRequest `**: Session mode: the canonical session-grant request this session was opened with (its key thumbprint is in the nonce).
- **` profile `**: Provider identity and endpoint pinned when the session was opened.
- **` poll `**: Poll only the original endpoint/profile.
- **` sessionId `**: Opened authorization session identifier.
- **` pollSecret `**: Session secret used for polling and OAuth submission. Never expose it in logs.
- **` nonce `**: Initial DPoP challenge nonce for this session.
- **` dpopHtu `**: Canonical OAuth response URI to bind into the DPoP proof.
- **` platformAudience `**: Audience the identity provider must include in the access token for this platform.
- **` sessionGrantParams `**: Session mode: the granted (clamped) session parameters the agent answered at creation.

### RegisteredRelayConfig

Approved relay providers, pinned forwarder and the durable store of relayed operations.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L36)

```ts
export interface RegisteredRelayConfig {
    sponsorship?: RelaySponsorshipConfig;
    approvals: readonly ServiceApproval[];
    transport: RelayTransport;
    forwarder: Address;
    store: RelayStore;
    label?: string;
    pollMs?: number;
    timeoutMs?: number;
    maxAttempts?: number;
    attemptMs?: number;
    busyRetries?: number;
    session?: RelaySession;
    signTimeoutMs?: number;
    signer?: RelayAbortableSigner;
    finality?: RelayFinality;
}
```

Fields:

- **` sponsorship `**: Holder-bound voucher flow for user-class calls.
- **` approvals `**: Application approvals, in preference order. Registry membership alone never selects a service.
- **` transport `**: Guarded HTTP transport for service authentication and relay submission.
- **` forwarder `**: Independently pinned deployment forwarder; never supplied by a relayer manifest.
- **` store `**: Private durable store of relayed operations. A request is saved in it, and read back, before any relayer receives it.
- **` label `**: Default label shown to the relayer. It names the kind of call and identifies nothing.
- **` pollMs `**: Relay status polling interval in milliseconds; defaults to 1500.
- **` timeoutMs `**: Deadline in milliseconds after a submission leaves the serialization queue; defaults to 120000 and cannot exceed it. Sponsorship authorization does not count: the clock stops while it runs (bounded instead by the signed request's own deadline, less 60 s to forward it) and the full deadline restarts once the voucher is in.
- **` maxAttempts `**: At most three authenticated providers receive the identical signed request.
- **` attemptMs `**: Status polling budget per provider in milliseconds; defaults to 10000 and cannot exceed 30000.
- **` busyRetries `**: Re-sends of the identical signed request to one provider after a busy refusal, 0..5 (default 3). Waits honor `Retry-After`, at most 10 s in total per provider.
- **` session `**: Relay session whose voucher sponsors every request of this submitter (and of any other submitter sharing it), instead of one presentation per request. Excludes `sponsorship`. When the voucher lapses or a relayer refuses it, the session presents again and the SAME signed request is sent under the new voucher; a second voucher refusal of one request is a refusal, not another presentation.
- **` signTimeoutMs `**: Separate limit for the wallet signature in milliseconds, 1..900000. When set, the relay clock is stopped while the wallet signs, the full `timeoutMs` starts once the signature is in, and the signed deadline is extended by this limit so that a slow signature still leaves 300 s to relay. Unset, signing counts against `timeoutMs` as before. The SDK cannot cancel `wallet.signTypedData`: without an abortable `signer`, a signature may still be produced after `submit` has failed. Such a signature is never sent, and the forwarder nonce stays unused.
- **` signer `**: Abortable replacement for the wallet's own signing calls; it receives the signal that ends the signing step.
- **` finality `**: Block the outcome is read at: `latest` (default), `safe` or `finalized`. With `safe` or `finalized`, a request mined in a newer block is neither reported executed nor reported expired: `submit` keeps watching and ends in `RelayOutcomeUnknownError` when the block is not final within `timeoutMs`; `reconcile()` settles it later.

### RegisteredVerifierAgentOauthSession

An `oauth` provider session bound to one signed operation and request hash.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredOperation.ts#L246)

```ts
export interface RegisteredVerifierAgentOauthSession extends RegisteredOauthAgentSession {
    readonly operation: PresentationOperation;
    readonly requestHash: Uint8Array;
    readonly verifierAgentUrl: string;
}
```

Fields:

- **` operation `**: Signed operation associated with this session.
- **` requestHash `**: Defensive copy of the operation request hash.
- **` verifierAgentUrl `**: Authenticated provider endpoint retained for this session.
- **` sessionGrantRequest `**: Session mode: the canonical session-grant request this session was opened with (its key thumbprint is in the nonce).
- **` profile `**: Provider identity and endpoint pinned when the session was opened.
- **` poll `**: Poll only the original endpoint/profile.
- **` sessionId `**: Opened authorization session identifier.
- **` pollSecret `**: Session secret used for polling and OAuth submission. Never expose it in logs.
- **` nonce `**: Initial DPoP challenge nonce for this session.
- **` dpopHtu `**: Canonical OAuth response URI to bind into the DPoP proof.
- **` platformAudience `**: Audience the identity provider must include in the access token for this platform.
- **` sessionGrantParams `**: Session mode: the granted (clamped) session parameters the agent answered at creation.

### RegisteredVerifierAgentSession

Authenticated provider session bound to one signed operation and request hash.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredOperation.ts#L18)

```ts
export interface RegisteredVerifierAgentSession extends RegisteredAgentSession {
    readonly operation: PresentationOperation;
    readonly requestHash: Uint8Array;
    readonly verifierAgentUrl: string;
}
```

Fields:

- **` operation `**: Signed operation associated with this session.
- **` requestHash `**: Defensive copy of the operation request hash.
- **` verifierAgentUrl `**: Authenticated provider endpoint retained for this session.
- **` sessionGrantRequest `**: Session mode: the canonical session-grant request this session was opened with (its key thumbprint is in the wallet nonce).
- **` profile `**: Provider identity and endpoint pinned when the session was opened.
- **` recovery `**: Private JSON checkpoint of this session. Save it before wallet delivery to restore the session after a restart.
- **` poll `**: Poll only the original endpoint/profile. A provider change requires a fresh wallet session.
- **` sessionId `**: Opened authorization session identifier.
- **` pollSecret `**: Bearer token for polling - treat as a secret
- **` qrPayload `**: OpenID4VP deep link for a wallet or QR code.
- **` requestUri `**: URL from which the wallet retrieves the signed request.
- **` sessionGrantParams `**: Session mode: the granted (clamped) session parameters the agent answered at creation.

### RelayAbortableSigner

Signing calls that stop when their signal aborts, for wallets whose signer can be cancelled (a
remote signer, a hardware prompt). A signature must be by the submitter wallet's account.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L93)

```ts
export interface RelayAbortableSigner {
    signTypedData?(typedData: {
        domain: Record<string, unknown>;
        types: Record<string, readonly {
            name: string;
            type: string;
        }[]>;
        primaryType: string;
        message: Record<string, unknown>;
    }, signal: AbortSignal): Promise<Hex>;
    signMessage?(message: {
        raw: Hex;
    }, signal: AbortSignal): Promise<Hex>;
}
```

Fields:

- **` signTypedData `**: EIP-712 signature over the given typed data; reject once `signal` aborts.
- **` signMessage `**: EIP-191 personal signature over the 32 raw bytes; reject once `signal` aborts.

### RelayAttempt

JSON-safe reconciliation handle. Persist before POST to resume safely after a client restart.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L183)

```ts
export interface RelayAttempt {
    voucher?: RelayVoucher;
    chainId: number;
    forwarder: Address;
    fromBlock: string;
    id: Hex;
    request: {
        from: Address;
        to: Address;
        value: '0';
        gas: number;
        nonce: number;
        deadline: number;
        data: Hex;
        signature: Hex;
        label: string;
    };
}
```

Fields:

- **` voucher `**: Wallet voucher persisted before relay submission, bound to this exact signed request.
- **` chainId `**: Chain bound into the signed forward request.
- **` forwarder `**: Pinned forwarder contract expected to execute the request.
- **` fromBlock `**: Decimal block number from which reconciliation scans execution logs.
- **` id `**: EIP-712 hash identifying the exact signed forward request.
- **` request `**: Signed sender, target, calldata, gas, nonce and deadline used for submission and reconciliation.

### RelayCallStanding

Where a named call stands before anything is signed for it. `free`: nothing stands in its way
and `submit` would sign it. `executed`: the operation ran, and `submit` returns that receipt and
signs nothing. `resumes`: its signed request is undecided and `submit` sends the same signed
bytes again (with a relay session or a per-request sponsorship).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L531)

```ts
export type RelayCallStanding = {
    state: 'free';
} | {
    state: 'resumes';
    context?: Record<string, string>;
} | {
    state: 'executed';
    receipt: RelayReceipt;
    context?: Record<string, string>;
};
```

Fields:

- **` state `**: Nothing stands in the way of the call. Its signed request is undecided and goes out again. The operation already executed.

### RelayConfig

Approved relay configuration for gas-sponsored sender-bound contract calls. The creator signs the forward request; the relayer pays gas. Every relayed call names its `operation`, and `store` keeps what was signed under each name, so calling again under the same name never runs it twice. With `raw`, the TSRA allowances the write client needs are granted by signed permit through the relayer as well; without it they still require direct `approve` transactions.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L171)

```ts
export interface RelayConfig extends RegisteredRelayConfig {
    raw?: RelayRawPermitConfig;
}
```

Fields:

- **` raw `**: Grant TSRA allowances by signed permit through the relayer's raw route, in place of direct `approve` transactions. Its presence enables it: the creation deposit, `fundSlot` and `redeemTsra` then send no transaction from the wallet. The raw route shares this configuration's approvals, transport, relay session and limits. Once enabled, a permit that cannot be relayed fails the call; a direct `approve` is never sent in its place.
- **` sponsorship `**: Holder-bound voucher flow for user-class calls.
- **` approvals `**: Application approvals, in preference order. Registry membership alone never selects a service.
- **` transport `**: Guarded HTTP transport for service authentication and relay submission.
- **` forwarder `**: Independently pinned deployment forwarder; never supplied by a relayer manifest.
- **` store `**: Private durable store of relayed operations. A request is saved in it, and read back, before any relayer receives it.
- **` label `**: Default label shown to the relayer. It names the kind of call and identifies nothing.
- **` pollMs `**: Relay status polling interval in milliseconds; defaults to 1500.
- **` timeoutMs `**: Deadline in milliseconds after a submission leaves the serialization queue; defaults to 120000 and cannot exceed it. Sponsorship authorization does not count: the clock stops while it runs (bounded instead by the signed request's own deadline, less 60 s to forward it) and the full deadline restarts once the voucher is in.
- **` maxAttempts `**: At most three authenticated providers receive the identical signed request.
- **` attemptMs `**: Status polling budget per provider in milliseconds; defaults to 10000 and cannot exceed 30000.
- **` busyRetries `**: Re-sends of the identical signed request to one provider after a busy refusal, 0..5 (default 3). Waits honor `Retry-After`, at most 10 s in total per provider.
- **` session `**: Relay session whose voucher sponsors every request of this submitter (and of any other submitter sharing it), instead of one presentation per request. Excludes `sponsorship`. When the voucher lapses or a relayer refuses it, the session presents again and the SAME signed request is sent under the new voucher; a second voucher refusal of one request is a refusal, not another presentation.
- **` signTimeoutMs `**: Separate limit for the wallet signature in milliseconds, 1..900000. When set, the relay clock is stopped while the wallet signs, the full `timeoutMs` starts once the signature is in, and the signed deadline is extended by this limit so that a slow signature still leaves 300 s to relay. Unset, signing counts against `timeoutMs` as before. The SDK cannot cancel `wallet.signTypedData`: without an abortable `signer`, a signature may still be produced after `submit` has failed. Such a signature is never sent, and the forwarder nonce stays unused.
- **` signer `**: Abortable replacement for the wallet's own signing calls; it receives the signal that ends the signing step.
- **` finality `**: Block the outcome is read at: `latest` (default), `safe` or `finalized`. With `safe` or `finalized`, a request mined in a newer block is neither reported executed nor reported expired: `submit` keeps watching and ends in `RelayOutcomeUnknownError` when the block is not final within `timeoutMs`; `reconcile()` settles it later.

### RelayedWriteOptions

The name of a write that a relayer carries.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L189)

```ts
export interface RelayedWriteOptions {
    operation?: string;
}
```

Fields:

- **` operation `**: Your own id of this operation, 1 to 128 printable ASCII characters without spaces. Required with a relay, and refused without one: a transaction the wallet sends itself is not recorded under a name. Choose it before the first call, and use the same one for every retry: the operation then runs once, also after a restart. A new name is a new operation.

### RelayFinality

Block tag a relay outcome is read at.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L87)

```ts
export type RelayFinality = 'latest' | 'safe' | 'finalized';
```

### RelayHttpResponse

Bounded relayer reply with the wait it requested, if any.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L24)

```ts
export interface RelayHttpResponse {
    status: number;
    body: Uint8Array;
    retryAfterMs?: number;
}
```

Fields:

- **` status `**: HTTP status: 200/202 accepted or status, 422 a pre-acceptance refusal.
- **` body `**: Bounded JSON body.
- **` retryAfterMs `**: Parsed `Retry-After` in ms, when sent.

### RelayOperation

The application's name for one relayed operation.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayOperation.ts#L45)

```ts
export interface RelayOperation {
    operation: string;
    step?: string;
}
```

Fields:

- **` operation `**: Your own id of this operation, 1 to 128 printable ASCII characters without spaces; the id of the row that asks for it is a good one. Choose it before the first call and use it again for every retry: the same name is the same operation and runs once, and a new name is a new operation. It is private to your store: no relayer receives it.
- **` step `**: One call of an operation that makes several, such as the commit and the reveal of a slot creation.

### RelayPermitRecord

What is stored for one relayed permit, JSON-safe: the signed raw request and the permit in its
calldata. Together they settle the permit from the chain after a restart, with nothing else in
memory. One record is kept for one owner on one token and chain: the last permit signed.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayPermit.ts#L143)

```ts
export interface RelayPermitRecord {
    attempt: RelayRawAttempt;
    permit: SignedPermit;
}
```

Fields:

- **` attempt `**: The signed raw request, as the relayer received it.
- **` permit `**: The signed permit the request carries.

### RelayRawAttempt

JSON-safe record of one signed raw relay request. Persist it before the first POST; its own
shape, distinct from a forwarded `RelayAttempt`. It never holds a session key or a session proof.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L83)

```ts
export interface RelayRawAttempt {
    kind: 'raw';
    voucher?: RelayVoucher;
    chainId: number;
    fromBlock: string;
    id: Hex;
    digest: Hex;
    request: {
        to: Address;
        data: Hex;
        value: '0';
        deadline: number;
        nonce: number;
        signer: Address;
        signature: Hex;
        label: string;
    };
}
```

Fields:

- **` kind `**: Discriminates this record from a forwarded attempt.
- **` voucher `**: Wallet voucher bound to this request's envelope digest, when sponsored per request.
- **` chainId `**: Chain bound into the signed envelope.
- **` fromBlock `**: Decimal block number read before signing; an outcome proof may scan from it.
- **` id `**: Relay request id: `keccak256(signer ‖ digest)`.
- **` digest `**: Envelope digest the signer signed.
- **` request `**: Exactly the signed request the relayer receives.

### RelayRawCall

One raw call to relay.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L136)

```ts
export interface RelayRawCall {
    to: Address;
    data: Hex;
    label?: string;
    outcome: RelayRawOutcomeProof;
    replaySafe?: boolean;
    deadlineSecs?: number;
}
```

Fields:

- **` to `**: Target contract.
- **` data `**: Exact calldata; it carries its own authorisation.
- **` label `**: Label for the recovery record; defaults to the submitter's.
- **` outcome `**: Proof of the outcome, read from the trusted chain.
- **` replaySafe `**: Declare that the chain lets this exact calldata take effect at most once (an EIP-2612 permit spends its own nonce). Only then are the same signed bytes offered to a second provider or sent again after a restart. Unset, exactly one provider ever receives the request.
- **` deadlineSecs `**: Seconds the relayer may still send the call after signing, 30..3000 (default 300).

### RelayRawIntent

Chain, signer and exact calldata identifying a raw relay operation.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L101)

```ts
export interface RelayRawIntent {
    kind: 'raw';
    chainId: number;
    signer: Address;
    to: Address;
    data: Hex;
    label: string;
}
```

Fields:

- **` kind `**: Discriminates this intent from a forwarded one.
- **` chainId `**: Chain on which the call is intended to execute.
- **` signer `**: Account that signs the envelope.
- **` to `**: Target contract.
- **` data `**: Exact calldata.
- **` label `**: Application label used to locate the operation's recovery record.

### RelayRawOutcome

What the chain says about a raw call, and the block it was read at.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L117)

```ts
export interface RelayRawOutcome {
    state: 'executed' | 'void' | 'undecided';
    blockNumber: string;
    blockHash: Hex;
    detail?: string;
}
```

Fields:

- **` state `**: `executed`: the call took effect. `void`: it can no longer take effect (whether it ran earlier is the proof's to say; a permit proof does not). `undecided`: neither is proven.
- **` blockNumber `**: Decimal number of the block every value was read at.
- **` blockHash `**: Hash of that block.
- **` detail `**: Optional explanation of an `undecided` reading.

### RelayRawOutcomeProof

The caller's proof of a raw call's outcome: read the chain at ONE block of the given tag and
answer. It is asked repeatedly while the request is watched and again on recovery, so it must
not depend on anything but the attempt and the chain.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L133)

```ts
export type RelayRawOutcomeProof = (context: {
    attempt: RelayRawAttempt;
    finality: RelayFinality;
    signal: AbortSignal;
}) => Promise<RelayRawOutcome>;
```

### RelayRawPermitConfig

Relayed permits. The last permit signed by one owner on one token and chain is kept in the relay's
`store` and settled from the chain before another is signed, because a token accepts an owner's
permits one nonce at a time.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L183)

```ts
export interface RelayRawPermitConfig {
    sponsorship?: RelayRawSponsorshipConfig;
}
```

Fields:

- **` sponsorship `**: One presentation per permit. Required exactly when the relay configuration uses per-request `sponsorship`; a relay session sponsors permits itself.

### RelayRawReceipt

A raw call the chain shows as executed.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L156)

```ts
export interface RelayRawReceipt {
    id: Hex;
    digest: Hex;
    txHash?: Hex;
    blockNumber: string;
    blockHash: Hex;
    finality: RelayFinality;
}
```

Fields:

- **` id `**: Relay request id.
- **` digest `**: Envelope digest.
- **` txHash `**: The relayer's transaction, only when the chain shows it carrying exactly this call to its target and succeeding.
- **` blockNumber `**: Decimal number of the block the outcome was read at.
- **` blockHash `**: Hash of that block.
- **` finality `**: Block tag the outcome was read at.

### RelayRawSponsorshipConfig

Per-request voucher flow for a raw call: wallet consent and an independently approved slot.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L180)

```ts
export interface RelayRawSponsorshipConfig {
    slotId: Hex;
    authorize(context: {
        attempt: RelayRawAttempt;
        intent: RelayVoucherIntent;
        signal: AbortSignal;
    }): Promise<RelayVoucher>;
}
```

Fields:

- **` slotId `**: Expected slot, reviewed independently of the relayer's reply.
- **` authorize `**: As `RelaySponsorshipConfig.authorize`; the presented message is the attempt's envelope digest.

### RelayReceipt

Verified forwarded transaction result with optional gas and native-token cost.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L140)

```ts
export interface RelayReceipt {
    id: string;
    txHash: Hex;
    gasUsed?: number;
    costWei?: string;
    blockNumber?: string;
    blockHash?: Hex;
    finality?: RelayFinality;
}
```

Fields:

- **` id `**: Signed relay-request identifier.
- **` txHash `**: Verified forwarded transaction hash.
- **` gasUsed `**: Gas consumed by the forwarded transaction, when reported.
- **` costWei `**: Native-token transaction cost in base units, encoded as decimal text.
- **` blockNumber `**: Decimal number of the block that holds the transaction, as read from its receipt.
- **` blockHash `**: Hash of that block, as read.
- **` finality `**: Block tag the outcome was read at: the block above was at or below the chain's block of this tag, and on its chain.

### RelayReconciliation

Reconciled relay outcome. A receipt proves execution. Expired means the deadline passed with the nonce unused. Superseded means another request of the signer spent the nonce: this one never ran and never can. Unresolvable means the nonce is spent and the forwarder's log of it lies beyond the blocks that are searched; execution remains unknown and must not be retried as a new operation.

Every result that lets the call be signed again rests on something the chain shows: an unused
nonce at a block past the deadline, or the forwarder's own log of the nonce. A log that was not
found decides nothing: the outcome then stays unknown.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L479)

```ts
export interface RelayReconciliation {
    receipt?: RelayReceipt;
    expired: boolean;
    unresolvable?: boolean;
    reverted?: RelayReceipt;
    superseded?: {
        txHash: Hex;
    };
}
```

Fields:

- **` receipt `**: Verified successful execution receipt, when found.
- **` expired `**: Whether the deadline passed while the request nonce remained unused.
- **` unresolvable `**: Whether the nonce is spent and its log lies beyond the blocks that are searched, leaving execution unknown: the request's own lifetime holds more than 10000 blocks, or the blocks after its deadline were searched up to 10000 blocks past `fromBlock` without finding the log.
- **` reverted `**: Verified execution inside a forwarder batch whose call reverted: the nonce is spent and the call had no effect. A definitive failure, never to be reported as unknown.
- **` superseded `**: Another request of this signer spent the nonce, in the transaction named: this request never ran and never can. Either that transaction carries the other request, or the forwarder logged the nonce in a block whose time is past this request's deadline, where it refuses this request. A definitive result, distinct from `expired` (there the nonce is still unused) and from an unknown outcome (which throws or reads `unresolvable`).

### RelaySession

A relay session several submitters can share. One presentation is in flight at a time; requests
wait for it together and are then sent independently of each other.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L214)

```ts
export interface RelaySession {
    readonly chainId: number;
    readonly slotId: Hex;
    readonly sessionKey: SessionKeyJwk;
    current(renew?: {
        intent(body: Uint8Array, signal: AbortSignal): Promise<Uint8Array>;
    }): RelaySessionGrant | undefined;
    acquire(context: {
        intent(body: Uint8Array, signal: AbortSignal): Promise<Uint8Array>;
        signal: AbortSignal;
    }): Promise<RelaySessionGrant>;
    invalidate(grant: RelaySessionGrant): void;
    close(): void;
}
```

Fields:

- **` chainId `**: Chain the session relays on.
- **` slotId `**: Sponsorship slot the session's voucher is bound to.
- **` sessionKey `**: Public session key.
- **` current `**: The current grant when it can be sent now; never waits. With `renew`, a status refresh or a presentation that is due starts in the background through it, one at a time, while this grant keeps being returned until it can really no longer be sent.
- **` acquire `**: The current grant when it can be sent now; otherwise the grant of a status refresh or a new presentation, which this call waits for. `intent` posts the session-intent body to an authenticated relayer's `/v1/relay/voucher-session-intent`.
- **` invalidate `**: A relayer refused this grant's voucher: the next `acquire` presents again. A newer grant is kept.
- **` close `**: Drop the voucher and dispose a session key this session created.

### RelaySessionConfig

Presentation and status callbacks of a relay session, and its independently approved slot.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L178)

```ts
export interface RelaySessionConfig {
    chainId: number;
    slotId: Hex;
    key?: RelaySessionKey;
    authorize(context: {
        intent: RelayVoucherIntent;
        sessionKey: SessionKeyJwk;
        sessionDigest: Hex;
        signal: AbortSignal;
    }): Promise<RelayVoucher>;
    refreshStatus?(context: {
        voucher: RelayVoucher;
        tokenHash: Hex;
        signal: AbortSignal;
    }): Promise<{
        statusAttestations: StatusAttestationWire[];
        statusUntil?: number;
    }>;
    refreshMs?: number;
    maxAgeSecs?: number;
}
```

Fields:

- **` chainId `**: Chain the session relays on.
- **` slotId `**: Sponsorship slot, reviewed independently of any relayer's reply.
- **` key `**: Session key; a fresh in-memory Ed25519 key when omitted. One key serves one session only.
- **` authorize `**: Complete one credential presentation for this session intent through an approved verifier-agent and return the resulting wire voucher: the contract of `RelaySponsorshipConfig.authorize`, with the session digest as the message instead of one request. Authenticate the agent, its Request Object and creator authorisation before presenting; honour `signal`. Called once at a time, however many requests wait for it: while the promise this callback returned is open, it is not called again, even when the request that started it has given up (its `signal` is then aborted, and a voucher that still arrives is discarded). A later request waits for that promise to settle, within its own limit.
- **` refreshStatus `**: Refresh the current token's status attestations (the application owns the holder key and the agent session; see `refreshStatusViaAgentTransport`). Resolve with the merged attestations and, when known, their effective deadline. A rejection means the token can no longer be refreshed: the session presents again. Without this callback attestations are never refreshed and a lapsed voucher is replaced by a new presentation.
- **` refreshMs `**: Longest time between status refreshes while requests flow, in ms (default 30000, 10000..120000). Attestations about to lapse are refreshed sooner.
- **` maxAgeSecs `**: The relayer's `voucher_session_max_age_secs` (see [readRelaySessionMaxAge](#readrelaysessionmaxage)): the voucher is replaced this long after its `iat`.

### RelaySessionGrant

One presentation's voucher, usable for any number of requests until it lapses.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L164)

```ts
export interface RelaySessionGrant {
    readonly generation: number;
    readonly voucher: RelayVoucher;
    readonly tokenHash: Hex;
    readonly exp: number;
    prove(requestId: Hex): Promise<RelaySessionProof>;
}
```

Fields:

- **` generation `**: Counts presentations of this session; a refreshed voucher keeps its generation.
- **` voucher `**: Voucher in relayer wire format, with the newest status attestations.
- **` tokenHash `**: Hash of the voucher's compound token, which every proof names.
- **` exp `**: Unix seconds after which the voucher is not sent: the token's `exp`, or the relayer's session age limit.
- **` prove `**: Sign the proof for one relay request id.

### RelaySessionKey

A relay session key the client holds; only its public JWK ever leaves it.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L100)

```ts
export interface RelaySessionKey {
    readonly jwk: SessionKeyJwk;
    sign(hash: Uint8Array): Promise<Uint8Array>;
    dispose(): void;
}
```

Fields:

- **` jwk `**: Public JWK sent with the session intent and every proof (RFC 7638 members only).
- **` sign `**: 64-byte signature over a 32-byte proof hash (Ed25519, or ES256 `r ‖ s` with the hash as the message).
- **` dispose `**: Forget the private key.

### RelaySessionProof

The proof one relayed request carries beside the session's voucher.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L156)

```ts
export interface RelaySessionProof {
    session_key: SessionKeyJwk;
    signature: Hex;
}
```

Fields:

- **` session_key `**: Public session key the token's request hash binds by thumbprint.
- **` signature `**: `0x` + 128 hex: the session key's signature over [relaySessionProofHash](#relaysessionproofhash).

### RelaySponsorshipConfig

Wallet consent callback and an independently approved sponsorship slot.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayVoucher.ts#L36)

```ts
export interface RelaySponsorshipConfig {
    slotId: Hex;
    authorize(context: {
        attempt: RelayAttempt;
        intent: RelayVoucherIntent;
        signal: AbortSignal;
    }): Promise<RelayVoucher>;
}
```

Fields:

- **` slotId `**: Expected slot, reviewed independently of the relayer's reply.
- **` authorize `**: Complete an OID4VP session through an approved verifier-agent using this sponsor intent. Authenticate the agent, its Request Object and creator authorization before presenting credentials. Persist wallet-session recovery under attempt.id; honor signal cancellation. Return the resulting wire voucher, without a new forward signature or payment reservation. The relayer independently verifies committee signatures, membership and revocation status.

### RelayStore

The application's private durable store for relayed operations. An `ApplicationStore` is one.

The records are the SDK's: keep them as they are, JSON-safe, for as long as a name may be used
again. They hold signed requests and, for a slot creation, its secret `ruleSalt`: never publish
or log them. `save` must have made the record durable before it resolves, and `load` must return
the last one saved, from the copy that `save` writes to and not from a replica or a cache that may
be behind. The SDK reads each signed request back before it sends it, and sends nothing when the
store does not return it.

"Nothing" means that nothing was ever saved. A `load` that cannot read must reject: a record that
reads as nothing would make a retry a second payment. `claim` is what catches it: the SDK signs
for a name without a record only after the store has created one for it, and refuses when the store
says that the key exists.

Processes that sign for the same account must hold a lock of your own around every call. A call
ends only when its writes have ended, so `save` must come to an end: give it a time limit in your
store. A `save` that has failed must not take effect later, nor one whose process has ended.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayOperation.ts#L32)

```ts
export interface RelayStore {
    load(key: string): Promise<unknown>;
    claim(key: string): Promise<boolean>;
    save(key: string, record: unknown): Promise<void>;
}
```

Fields:

- **` load `**: Return the record last saved under this key, or nothing when there never was one. Reject when it cannot be read.
- **` claim `**: Atomically and durably create the record `{claimed: true}` under this key only if the key does not exist. Resolve `true` for the one call that created it, and `false` when the key exists.
- **` save `**: Durably save the record under this key, in place of an earlier one, before resolving.

### RelaySubmitOptions

How a forwarded call is named, shown and recorded.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L510)

```ts
export interface RelaySubmitOptions extends RelayOperation {
    label?: string;
    journal?: () => Promise<void>;
    context?: Record<string, string>;
}
```

Fields:

- **` label `**: Label shown to the relayer; the submitter's default when omitted.
- **` journal `**: Awaited once, before anything new is signed or sent and before an earlier result of this operation is returned, for an application that records the step. It is not called when the call is refused with nothing of its own signed (`RelaySignerBusyError`, or a chain or store that could not be read). Its failure ends the call with the journal's own error, and an earlier request of the operation stays as it was.
- **` context `**: Facts to keep in the record of a request signed now; `standing` gives them back.
- **` operation `**: Your own id of this operation, 1 to 128 printable ASCII characters without spaces; the id of the row that asks for it is a good one. Choose it before the first call and use it again for every retry: the same name is the same operation and runs once, and a new name is a new operation. It is private to your store: no relayer receives it.
- **` step `**: One call of an operation that makes several, such as the commit and the reveal of a slot creation.

### RelayTransport

Guarded discovery and transaction relay transport with bounded response bodies.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/registeredRelay.ts#L16)

```ts
export interface RelayTransport extends ServiceDiscoveryTransport {
    relayRequest(url: string, options: {
        body?: Uint8Array;
        maxBytes: number;
        signal: AbortSignal;
    }): Promise<Uint8Array>;
    relayExchange?(url: string, options: {
        body?: Uint8Array;
        maxBytes: number;
        signal: AbortSignal;
    }): Promise<RelayHttpResponse>;
}
```

Fields:

- **` relayRequest `**: Guard the socket just like discovery. Accept bounded JSON status bodies for 200/202/422.
- **` relayExchange `**: Optional: the same guarded request, also reporting status and `Retry-After` for busy refusals.
- **` request `**: Perform a bounded request using the required destination, TLS and cancellation policy; return response bytes.

### RelayVoucher

Holder-bound authorization for exactly one forwarded request, in relayer wire format.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayVoucher.ts#L24)

```ts
export interface RelayVoucher {
    compound_token: CompoundTokenWire;
    verifier_proofs: {
        verifier_index: number;
        operator: string;
        pubkey: string;
        proof: string[];
    }[];
    status_attestations?: StatusAttestationWire[];
    evidence_ct?: string;
}
```

Fields:

- **` compound_token `**: Unpaid committee token; relay sponsorship does not reserve slot credit.
- **` verifier_proofs `**: Snapshot membership proofs accompanying the token signatures.
- **` status_attestations `**: Freshness attestations, when supplied outside the token.
- **` evidence_ct `**: Sealed evidence carried unchanged when supplied by the agent.

### RelayVoucherBinding

What a sponsor intent or voucher is bound to: the digest the sponsor signed (a forwarded
request's EIP-712 digest, a raw request's envelope digest or a relay session's digest), its
chain, and the request deadline the operation may not outlive (a session has none).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayVoucher.ts#L69)

```ts
export interface RelayVoucherBinding {
    digest: Hex;
    chainId: number;
    deadline?: number;
}
```

Fields:

- **` digest `**: Digest presented as the session message and bound into the token's request hash.
- **` chainId `**: Chain the operation is for.
- **` deadline `**: Unix seconds the sponsor's operation may not outlive, when a single request is bound.

### RelayVoucherIntent

Sponsor-signed operation returned by an authenticated relayer, before wallet consent.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayVoucher.ts#L10)

```ts
export interface RelayVoucherIntent {
    operation: PresentationOperation;
    operation_sig: string;
    delegation: PresentationDelegation;
    message_hex: string;
    sponsorship_slot: string;
}
```

Fields:

- **` operation `**: Relay action binding the prepared request digest to the sponsorship slot.
- **` operation_sig `**: Sponsor delegate's EIP-712 operation signature.
- **` delegation `**: Slot creator's authorization of that sponsor delegate.
- **` message_hex `**: Original forward request's EIP-712 digest, presented as the session message.
- **` sponsorship_slot `**: Independently approved sponsorship slot.

### ReshareRosterErrorCode

Stable refusal categories of the reshare roster check; branch on `code`, never on the message.
None is retryable: each needs a different roster or threshold.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/reshareRoster.ts#L22)

```ts
export type ReshareRosterErrorCode = 'keeps-too-few' | 'invalid-roster' | 'no-slot';
```

### ResolvedNetworkProfile

Validated network profile with a concrete EURC contract address.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/networks.ts#L28)

```ts
export interface ResolvedNetworkProfile extends NetworkPreset {
    readonly environment: NetworkName;
    readonly eurc: NetworkPreset['eurc'] & {
        readonly address: Address;
    };
}
```

Fields:

- **` environment `**: Network profile selected when validating the chain and token address.
- **` eurc `**: Validated EURC policy with a concrete nonzero token contract address.
- **` chainId `**: Default EVM chain identifier for this network profile.
- **` rpcUrl `**: Default JSON-RPC endpoint; deployed configuration may supply an explicit override.
- **` nativeCurrency `**: Native gas-token name, symbol and decimal precision.
- **` governance `**: Configured governance delay and minimum delay, both in seconds.
- **` productionPosture `**: Deployment-policy flag carried by the profile; the SDK does not use it to establish network readiness.

### RotateKeyOptions

Options of ` TasraWriteClient.rotateKey `.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L523)

```ts
export interface RotateKeyOptions {
    expectedEpoch?: bigint | number;
}
```

Fields:

- **` expectedEpoch `**: Epoch the caller decided to rotate, as read from `getKeySlot(slotId).epoch`. When given, the call is `rotateKeyAtEpoch`: a retry after the rotation landed, or a rotation sent after someone else rotated the slot, is refused with a `StaleEpochError` instead of rotating the next epoch.

### RotationLockErrorCode

Stable refusal categories of the rotation lock API; branch on `code`, never on the message.
None is retryable: each needs a different slot, key or registry first.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L49)

```ts
export type RotationLockErrorCode = 'no-slot' | 'cancelled' | 'unsupported' | 'not-creator' | 'locked' | 'not-confirmed';
```

### RotationLockResult

Outcome of ` TasraWriteClient.lockKeyRotation `: the lock was sent and confirmed, or the
slot was already locked and nothing was sent.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L442)

```ts
export type RotationLockResult = {
    phase: 'locked';
    slotId: Hex;
    txHash: Hex;
    relay?: RelayReceipt;
} | {
    phase: 'already-locked';
    slotId: Hex;
    lockedByCreator: boolean;
    lockedByMode: boolean;
    txHash?: undefined;
};
```

Fields:

- **` phase `**: The lock transaction mined and the chain now shows the creator's lock. Nothing was sent: no rotation could change this slot's key already.
- **` slotId `**: Slot that was locked. Slot that was found locked.
- **` txHash `**: Transaction that carried the lock. No transaction.

### RotationLockRevert

A decoded rotation-lock revert: the rotation lock, or a tECDSA reshare roster that keeps too few members.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L173)

```ts
export type RotationLockRevert = {
    name: 'RotationLocked';
} | {
    name: 'TecdsaReshareKeepsTooFew';
    staying: number;
    k: number;
};
```

Fields:

- **` name `**: `RotationLocked()`: no rotation can change this slot's key. `TecdsaReshareKeepsTooFew(staying, k)`: the threshold-ECDSA reshare roster keeps too few current members.

### RotationLockStatus

A slot's rotation lock as the chain records it.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L66)

```ts
export interface RotationLockStatus {
    slotId: Hex;
    creator: Address;
    mode: number;
    cancelled: boolean;
    lastRotatedAt: bigint;
    lockedByCreator: boolean;
    lockedByMode: boolean;
    locked: boolean;
}
```

Fields:

- **` slotId `**: Slot that was read.
- **` creator `**: Slot creator, the only account that may call `lockKeyRotation`.
- **` mode `**: `KeyRegistry.Mode` ordinal: 0 FROST, 1 BLS, 2 secp256k1 tECDSA, 3 BLS-BN254, 4 P-256 tECDSA.
- **` cancelled `**: Whether the slot is cancelled; a cancelled slot cannot be locked.
- **` lastRotatedAt `**: Raw `lastRotatedAt`: 0 never rotated, a block timestamp, or the lock sentinel.
- **` lockedByCreator `**: The creator called `lockKeyRotation` (the sentinel is set).
- **` lockedByMode `**: The slot's mode is threshold ECDSA, which no rotation ever changes.
- **` locked `**: Effective lock: no rotation path can change this slot's key.

### RpcBatchOptions

Bounds of one JSON-RPC batch.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/client.ts#L86)

```ts
export interface RpcBatchOptions {
    batchSize?: number;
    wait?: number;
}
```

Fields:

- **` batchSize `**: Most requests in one HTTP request.
- **` wait `**: Milliseconds to collect requests before sending.

### RuleAmendmentErrorCode

Stable refusal categories of the rule-amendment API; branch on `code`, never on the message.
`timelock`, `below-threshold` and `timeout` may succeed later; every other code needs a change first.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/ruleAmendmentCore.ts#L21)

```ts
export type RuleAmendmentErrorCode =
    | 'no-slot'
    | 'immutable'
    | 'not-admin'
    | 'pending'
    | 'same-rule'
    | 'wrong-auth-type'
    | 'not-admissible'
    | 'no-pending'
    | 'timelock'
    | 'below-threshold'
    | 'not-guardian'
    | 'not-deliverer'
    | 'not-pending'
    | 'pending-changed'
    | 'timeout'
    | 'not-activated'
;
```

### RuleAmendmentStatus

A slot's rule and amendment state as the chain records it.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/ruleAmendment.ts#L42)

```ts
export interface RuleAmendmentStatus {
    ruleCommitment: Hex;
    ruleVersion: number;
    authType: SlotAuthType;
    policy: {
        admin: Address;
        guardian?: Address;
        timelockSecs: number;
    } | null;
    pending: {
        version: number;
        ruleCommitment: Hex;
        notBefore: number;
        adoptions: number;
        needed: number;
    } | null;
}
```

Fields:

- **` ruleCommitment `**: Salted commitment of the ACTIVE rule.
- **` ruleVersion `**: Version of the active rule.
- **` authType `**: Authorization family recorded at creation.
- **` policy `**: Who may amend the rule and how slowly; `null` means the rule is immutable.
- **` pending `**: The pending amendment with its keeper adoption votes, or `null` when none is pending.

### RuleInput

Clear authorization policy, not its salted on-chain commitment.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/ruleInput.ts#L2)

```ts
export interface RuleInput {
    rule: string;
}
```

Fields:

- **` rule `**: Clear rule. OAuth and wallet policies share the DCQL grammar.

### ServiceApproval

Pin the approved revision so an endpoint, key or provider change requires a new decision.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/services.ts#L82)

```ts
export interface ServiceApproval {
    chainId: number;
    registry: Address;
    serviceId: Hex;
    serviceType: ServiceType;
    owner: Address;
    revision: bigint;
    manifestHash: Hex;
}
```

Fields:

- **` chainId `**: Approved EVM chain ID.
- **` registry `**: Approved ServiceRegistry address.
- **` serviceId `**: Stable identifier of the approved service.
- **` serviceType `**: Expected service capability family.
- **` owner `**: Approved provider owner address.
- **` revision `**: Exact approved registry revision.
- **` manifestHash `**: Approved hash of the canonical service manifest.

### ServiceChallenge

JSON wire shape. Revision is decimal text to preserve all uint64 values in JavaScript.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L58)

```ts
export interface ServiceChallenge {
    version: 1;
    chainId: number;
    registry: Address;
    serviceId: Hex;
    revision: string;
    endpoint: string;
    manifestHash: Hex;
    nonce: Hex;
    expiresAt: number;
}
```

Fields:

- **` version `**: Service challenge format version; currently 1.
- **` chainId `**: Chain containing the approved service identity.
- **` registry `**: ServiceRegistry contract for the challenge.
- **` serviceId `**: Registered service identity that must answer the challenge.
- **` revision `**: Approved uint64 registry revision represented as decimal text.
- **` endpoint `**: Canonical HTTPS endpoint bound into the challenge.
- **` manifestHash `**: Approved hash of the canonical service manifest bytes.
- **` nonce `**: Fresh 32-byte challenge nonce encoded as lowercase hexadecimal.
- **` expiresAt `**: Challenge expiration time in Unix seconds.

### ServiceDiscoveryTransport

Trusted transport boundary. Implementations must enforce destination policy at connection time,
verified TLS, no redirects/proxies/credentials, body limits and cancellation. Use chain/node in Node.
Native browser fetch cannot enforce DNS policy; it is intentionally not a default implementation.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L234)

```ts
export interface ServiceDiscoveryTransport {
    request(url: string, options: {
        body?: Uint8Array;
        maxBytes: number;
        signal: AbortSignal;
    }): Promise<Uint8Array>;
}
```

Fields:

- **` request `**: Perform a bounded request using the required destination, TLS and cancellation policy; return response bytes.

### ServiceManifest

Canonical public metadata binding a service endpoint to its registry identity.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L38)

```ts
export interface ServiceManifest {
    schemaVersion: 1;
    chainId: number;
    registry: Address;
    serviceId: Hex;
    serviceType: ServiceType;
    endpoint: string;
    protocol: typeof SERVICE_IDENTITY_PROTOCOL;
    capabilities: string[];
}
```

Fields:

- **` schemaVersion `**: Service manifest encoding version; currently 1.
- **` chainId `**: Chain on which the service identity is registered.
- **` registry `**: ServiceRegistry contract holding the approved identity.
- **` serviceId `**: 32-byte registered service identifier.
- **` serviceType `**: Registered service category: relayer, verifier agent or vault service.
- **` endpoint `**: Canonical HTTPS service base URL pinned by the manifest.
- **` protocol `**: Required service identity protocol identifier.
- **` capabilities `**: Unique capability names committed in the service manifest.

### ServiceRecord

Provider claims, not authenticated endpoints or platform endorsements.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/services.ts#L46)

```ts
export interface ServiceRecord {
    owner: Address;
    pendingOwner: Address;
    authKey: Address;
    serviceType: ServiceType;
    status: ServiceStatus;
    revision: bigint;
    manifestHash: Hex;
    endpoint: string;
}
```

Fields:

- **` owner `**: Current provider account controlling the registration.
- **` pendingOwner `**: Account nominated for ownership transfer; zero when none is pending.
- **` authKey `**: Address whose key must sign endpoint identity challenges.
- **` serviceType `**: Registered capability family.
- **` status `**: Provider lifecycle state.
- **` revision `**: Registry revision used to detect changed provider metadata.
- **` manifestHash `**: Keccak-256 digest of the exact published manifest bytes.
- **` endpoint `**: Registered canonical HTTPS service base URL.

### ServiceStatus

Registry lifecycle status indicating whether a service accepts new work.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/services.ts#L43)

```ts
export type ServiceStatus = (typeof SERVICE_STATUSES)[keyof typeof SERVICE_STATUSES];
```

### ServiceType

Registry ordinal identifying a gas relay, verifier agent or vault service.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/services.ts#L39)

```ts
export type ServiceType = (typeof SERVICE_TYPES)[keyof typeof SERVICE_TYPES];
```

### SessionAgentTransport

One guarded transport for everything a client sends to an approved verifier-agent: discovery,
session creation and polling ([AgentTransport](#agenttransport)) and session-grant refresh and revoke
([SessionControlTransport](#sessioncontroltransport)). `createNodeAgentTransport` and `createBrowserAgentTransport`
return it.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionControlTransport.ts#L35)

```ts
export type SessionAgentTransport = AgentTransport & SessionControlTransport;
```

Fields:

- **` agentRequest `**: Same socket/TLS policy as discovery; bearer is allowed only on a session GET.
- **` agentExchange `**: Optional session-creation exchange that also returns a 503 with its status and Retry-After, so the agent's one retryable pre-creation refusal can be retried. Without it creation never retries.
- **` request `**: Perform a bounded request using the required destination, TLS and cancellation policy; return response bytes.
- **` sessionControlRequest `**: Require verified TLS, connection-time destination checks, no redirects and cancellation.

### SessionControlHttpResponse

Bounded response from the approved agent's session control routes; non-success is never a retry instruction.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionControlTransport.ts#L4)

```ts
export interface SessionControlHttpResponse {
    status: number;
    body: Uint8Array;
    retryAfterMs?: number;
}
```

Fields:

- **` status `**: Observed HTTP status (204 for an acknowledged revoke, a typed refusal otherwise).
- **` body `**: Exact bounded bytes.
- **` retryAfterMs `**: Parsed `Retry-After` in ms, when the service sent one. A wait hint, never a resend instruction.

### SessionControlTransport

Transport for a session grant's refresh and revoke (`POST /v1/sessions/refresh|revoke`). The
routes carry no bearer: the session-key signature in the body is their authorization.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionControlTransport.ts#L17)

```ts
export interface SessionControlTransport {
    sessionControlRequest(url: string, options: {
        body: Uint8Array;
        maxBytes: number;
        signal: AbortSignal;
    }): Promise<SessionControlHttpResponse>;
}
```

Fields:

- **` sessionControlRequest `**: Require verified TLS, connection-time destination checks, no redirects and cancellation.

### SessionDrawDeployment

[BeaconDeployment](#beacondeployment) plus the KeyRegistry that holds each slot's verifier policy.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L37)

```ts
export interface SessionDrawDeployment extends BeaconDeployment {
    keyRegistry: Address;
}
```

Fields:

- **` keyRegistry `**: KeyRegistry address.
- **` chainId `**: Deployment chain ID; the RPC's chain must equal it.
- **` beacon `**: ThresholdRandomBeacon address.
- **` verifierSet `**: VerifierSetRegistry address.

### SignedHeartbeat

Operator heartbeat carrying an epoch, public key and signature; reading it does not verify it.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L118)

```ts
export interface SignedHeartbeat {
    operator: string;
    epoch: number;
    pubkey: string;
    signature: string;
    [k: string]: unknown;
}
```

Fields:

- **` operator `**: Operator address claimed by the heartbeat.
- **` epoch `**: Heartbeat epoch reported by the operator; not a slot key epoch.
- **` pubkey `**: Encoded public key included with the heartbeat.
- **` signature `**: Encoded heartbeat signature; callers must verify it before trusting the heartbeat.

### SignedPermit

One signed permit, JSON-safe: enough to rebuild its outcome proof after a restart.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayPermit.ts#L91)

```ts
export interface SignedPermit {
    token: Address;
    owner: Address;
    spender: Address;
    value: string;
    nonce: string;
    deadline: number;
    v: number;
    r: Hex;
    s: Hex;
}
```

Fields:

- **` token `**: Token whose allowance the permit sets.
- **` owner `**: Account granting the allowance.
- **` spender `**: Account receiving the allowance.
- **` value `**: Exact allowance in base units, as decimal text.
- **` nonce `**: The owner's permit nonce the signature spends, as decimal text.
- **` deadline `**: Unix seconds after which the token refuses the permit.
- **` v `**: Recovery identifier, 27 or 28.
- **` r `**: Signature `r`.
- **` s `**: Signature `s`.

### SlotAuthType

Authorization family recorded at creation. The default unspecified value declares no family. This label is not included in the committee-selection commitment.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L139)

```ts
export type SlotAuthType = 'unspecified' | 'oid4vp' | 'oauth' | 'governance';
```

### SlotCommitteeDecryptOptions

Everything a committee-authorized threshold decrypt needs beyond the slot id.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/committeeClient.ts#L80)

```ts
export interface SlotCommitteeDecryptOptions extends Pick<SealedRequestOpts, 'recipient' | 'verifyingShares' | 'threshold' | 'signal' | 'fetchImpl' | 'requestId'> {
    binding: RequestBindingPreimage;
    ciphertext: Ciphertext;
    identity: Uint8Array;
    decryptingSet?: number[];
    blsPeers?: BlsPeer[];
    userSignature?: Uint8Array;
    ciphertextEpoch: number;
    targetKeykeeper?: string;
}
```

Fields:

- **` binding `**: Original authorization preimage binding the complete ciphertext, identity, recipient and epoch.
- **` ciphertext `**: Group ciphertext to decrypt through committee authorization.
- **` identity `**: Original associated data used when encrypting the group ciphertext.
- **` decryptingSet `**: Historical coordinator selection; ignored by client-sealed delivery.
- **` blsPeers `**: Historical coordinator peer map; ignored by client-sealed delivery.
- **` userSignature `**: Optional Ed25519 slot-owner signature required by the keeper policy.
- **` ciphertextEpoch `**: Expected slot key epoch for detecting ciphertext-key rotation.
- **` targetKeykeeper `**: Pin the keeper this request targets (anti-Sybil); an on-chain assigned operator.
- **` threshold `**: Required number of distinct authenticated and pairing-verified contributions.
- **` recipient `**: Original client-held recipient created before requesting authorization.
- **` signal `**: Cancel the complete fan-out, including approvals and response bodies.
- **` verifyingShares `**: Authenticate this package against the slot's published commitment before use. Keys are keeper identifiers, values are 144-byte G2 || G1 verifying shares.
- **` fetchImpl `**: Guarded HTTP transport; defaults to global fetch.
- **` requestId `**: Sent as `x-request-id`. Use the same id when producing the KEM owner signature.

### SlotCommitteeSignOptions

Per-call overrides for a committee-authorized FROST signature.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/committeeClient.ts#L69)

```ts
export interface SlotCommitteeSignOptions {
    signingSet?: number[];
    userSignature?: Uint8Array;
    targetKeykeeper?: string;
}
```

Fields:

- **` signingSet `**: Optional FROST participant identifiers selected for signing.
- **` userSignature `**: Optional Ed25519 slot-owner approval signature for the signing request.
- **` targetKeykeeper `**: Pin the keeper this request targets (anti-Sybil). Must be one of the slot's on-chain assigned operators; there is no way to point at an off-chain node.

### SlotDrawReaderConfig

Configuration of [createSlotDrawReader](#createslotdrawreader).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L212)

```ts
export interface SlotDrawReaderConfig extends SlotVerifierDrawOptions {
    client: PublicClient;
    deployment: SessionDrawDeployment;
    snapshotHosts: readonly string[];
    fetch?: typeof fetch;
    waitForPublicationMs?: number;
}
```

Fields:

- **` client `**: Trusted bounded Viem RPC client for the selected deployment.
- **` deployment `**: Independently approved chain and contract addresses.
- **` snapshotHosts `**: Independently approved accountant origins that serve the verifier-set snapshot artifacts (`GET /v1/verifier-set/{epoch}`), in preference order (e.g. `resolveAccountantUrls`). A host supplies only leaves: every artifact is verified against the root anchored on chain.
- **` fetch `**: Fetch implementation for the artifact reads (default global fetch).
- **` waitForPublicationMs `**: How long a freshly anchored epoch's artifact may take to be published, ms (default 15000, at most 150000).
- **` defaultVerificationPolicy `**: The deployment's default verifier committee policy, used when the slot names none on chain (`verifierPolicy(slot)` = 0/0). It must be the policy the deployment's verifier-agent and keepers are configured with; without it such a slot is refused.

### SlotDrawTrust

What a client needs to verify a slot's grant and to send it to keepers.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L194)

```ts
export interface SlotDrawTrust {
    draw: AnchoredVerifierDraw;
    set: VerifierSet;
    committee: number;
    quorum: number;
    seed: Uint8Array;
    witnesses: VerifierWitness[];
    verifierProofs: VerifierProofWire[];
}
```

Fields:

- **` draw `**: The anchored draw the material was built from.
- **` set `**: The epoch's whole verifier set (every key authenticated against the anchored root), by snapshot index, with its size.
- **` committee `**: The slot's committee size.
- **` quorum `**: Signatures required.
- **` seed `**: `beacon.seedAt(epoch)`.
- **` witnesses `**: The drawn verifiers with their anchored membership proofs.
- **` verifierProofs `**: The same witnesses in the keeper wire form.

### SlotGroupKey

The slot's on-chain group public key + epoch (and mode), for local envelope encrypt.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/discovery.ts#L108)

```ts
export interface SlotGroupKey {
    publicKey: `0x${string}`;
    epoch: number;
    mode: number;
}
```

Fields:

- **` publicKey `**: 0x-prefixed group public key (96-byte compressed G2 for a BLS slot).
- **` epoch `**: Slot key epoch associated with the returned group public key.
- **` mode `**: 0 = frost, 1 = bls (KeyRegistry.Mode). Encrypt applies to BLS slots.

### SlotHandoffErrorCode

Stable refusal categories of the hand-off API; branch on `code`, never on the message.
None is retryable: each needs a change of key, offer or slot first.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotHandoff.ts#L21)

```ts
export type SlotHandoffErrorCode =
    | 'no-slot'
    | 'cancelled'
    | 'unsupported'
    | 'not-creator'
    | 'not-admin'
    | 'immutable'
    | 'same-holder'
    | 'already-offered'
    | 'guardian'
    | 'nothing-pending'
    | 'not-offered'
    | 'not-confirmed'
    | 'self-custody'
    | 'contract-holder'
;
```

### SlotHandoffStatus

A slot's roles and pending hand-offs as the chain records them; `null` means none.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotHandoff.ts#L54)

```ts
export interface SlotHandoffStatus {
    creator: Address;
    pendingCreator: Address | null;
    ruleAdmin: Address | null;
    guardian: Address | null;
    pendingRuleAdmin: Address | null;
    slotAccount: Address | null;
}
```

Fields:

- **` creator `**: Slot creator.
- **` pendingCreator `**: Wallet offered the creator role, not yet accepted.
- **` ruleAdmin `**: Rule admin; `null` means the rule is immutable.
- **` guardian `**: Rule guardian.
- **` pendingRuleAdmin `**: Wallet offered the rule admin role, not yet accepted.
- **` slotAccount `**: The slot's own Ethereum account (a ready secp256k1 threshold slot), or `null`.

### SlotMode

The slot's key type, mirroring `KeyRegistry.Mode` on-chain:
`frost` Ed25519 threshold signatures, `bls` BLS12-381 encryption/decryption,
`tecdsa` secp256k1 threshold ECDSA (an EVM account - what `committeeSignEoaDigest` and `tasra.slots.ecdsa` need),
`bls-bn254`, and `tecdsa-p256` (ES256). A deployment need not run keepers for
every mode; creating a slot the network cannot key leaves it without a group key.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L126)

```ts
export type SlotMode = 'frost' | 'bls' | 'tecdsa' | 'bls-bn254' | 'tecdsa-p256';
```

### SlotSeed

What an accountant returns from `POST /v1/slot-seed`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSeed.ts#L26)

```ts
export interface SlotSeed {
    commitment: Hex;
    digest: Hex;
    signature: Hex;
}
```

Fields:

- **` commitment `**: Creation commitment for which the seed was requested.
- **` digest `**: `KeyRegistry.commitSeedDigest(commitment)` - what the signature is over.
- **` signature `**: The 64-byte BN254 G1 threshold signature; pass as `seedSig` to `revealKeySlotWithSeed`.

### SlotSeedAnswer

One accountant's answer to one ask, when it was not a usable seed.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSeed.ts#L57)

```ts
export interface SlotSeedAnswer {
    url: string;
    status?: number;
    reason: string;
}
```

Fields:

- **` url `**: The accountant base URL that was asked.
- **` status `**: HTTP status, when a response arrived.
- **` reason `**: Why the answer was not usable: the response reason, a transport error, or a shape/digest fault.

### SlotSeedFailure

Why no seed was obtained: every answer of the LAST round of asks, and how many rounds ran.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSeed.ts#L67)

```ts
export interface SlotSeedFailure {
    rounds: number;
    answers: SlotSeedAnswer[];
    reason: string;
}
```

Fields:

- **` rounds `**: Rounds of asks made (one round asks every accountant once).
- **` answers `**: Each accountant's answer in the last round. Empty when no accountant is registered.
- **` reason `**: One line naming the dominant cause, for logs and bench records.

### SlotSeedOptions

Accountant endpoint overrides, per-request timeout and the bounded retry window for committee
seed discovery.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSeed.ts#L188)

```ts
export interface SlotSeedOptions {
    urls?: string[];
    timeoutMs?: number;
    retryForMs?: number;
    hedgeMs?: number;
    signal?: AbortSignal;
    onFailure?: (failure: SlotSeedFailure) => void;
}
```

Fields:

- **` urls `**: Accountant base URLs. Resolved from `NodeRegistry` when omitted.
- **` timeoutMs `**: Per-accountant HTTP timeout (default 20 s). Within a retry window it is also capped by what is left of the window.
- **` retryForMs `**: Keep asking for up to this long while some refusal is a "not yet" (404 before the accountant's view reaches the commit, 503 while another creation's round holds it, 429, a timeout). Rounds back off with jitter and honour `Retry-After`; a `Retry-After` that lands past the window ends it at once. Default 0: one round. `createSlotCommitReveal` passes ` DEFAULT_SLOT_SEED_RETRY_MS `.
- **` hedgeMs `**: Stagger between the concurrent asks of one round (default ` DEFAULT_SLOT_SEED_HEDGE_MS `; 0 asks all at once).
- **` signal `**: Cancels the asks and the waits between rounds.
- **` onFailure `**: Called once with every answer of the last round when no seed was obtained.

### SlotSharing

A BLS slot's canonical sharing and the keepers that proved their part of it.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSharing.ts#L23)

```ts
export interface SlotSharing extends BlsSharing {
    chainId: number;
    epoch: number;
    committeeVersion: number;
    threshold: number;
    nodeUrls: string[];
}
```

Fields:

- **` chainId `**: Chain the slot lives on, as the RPC reports it.
- **` epoch `**: The slot's current key epoch.
- **` committeeVersion `**: The slot's sharing version (a reshare changes it without changing the epoch).
- **` threshold `**: Contributions needed for one operation.
- **` nodeUrls `**: The verified keepers' endpoints, in registry order.
- **` verifyingShares `**: Public 144-byte G2 || G1 shares indexed by distinct participant identifier.
- **` keepers `**: Assigned endpoints whose signed reports verified for the exact sharing.
- **` failures `**: Metadata refusals, retained without counting them toward the threshold.

### SlotSharingOptions

Options of [readSlotSharing](#readslotsharing).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSharing.ts#L11)

```ts
export interface SlotSharingOptions {
    keeperUrl?(registeredUrl: string): string;
    fetchImpl?: typeof fetch;
    allowLocalHttp?: boolean;
    signal?: AbortSignal;
}
```

Fields:

- **` keeperUrl `**: Caller-approved routing of a registered keeper URL (e.g. local Docker hostnames to published loopback ports).
- **` fetchImpl `**: Guarded HTTP transport for the share reports; defaults to global fetch.
- **` allowLocalHttp `**: Allow loopback HTTP for a disposable local chain 43112 only. Default false.
- **` signal `**: Cancel the reads.

### SlotTransferProposal

Outcome of ` TasraWriteClient.proposeSlotTransfer `.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L467)

```ts
export interface SlotTransferProposal {
    slotId: Hex;
    txHash: Hex;
    to: Address;
    ruleAdmin: Address | null;
    guardian: Address | null;
    callerIsRuleAdmin: boolean;
    settlementBalance?: bigint;
    relay?: RelayReceipt;
}
```

Fields:

- **` slotId `**: Slot offered.
- **` txHash `**: Transaction that carried the offer.
- **` to `**: Wallet that may accept.
- **` ruleAdmin `**: Rule admin, which does not move with the slot; `null` when the rule is immutable.
- **` guardian `**: Guardian, which does not move with the slot.
- **` callerIsRuleAdmin `**: True when this account is also the rule admin and so needs the second hand-off.
- **` settlementBalance `**: TSRA base units the slot holds at the Settlement (its metered funding), which go with it; set when a Settlement address is configured.
- **` relay `**: Relay receipt, when the offer was gas-sponsored.

### SlotVerifierDrawOptions

Options of [readSlotVerifierDraw](#readslotverifierdraw).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L132)

```ts
export interface SlotVerifierDrawOptions {
    defaultVerificationPolicy?: {
        committee: number;
        quorum: number;
    };
}
```

Fields:

- **` defaultVerificationPolicy `**: The deployment's default verifier committee policy, used when the slot names none on chain (`verifierPolicy(slot)` = 0/0). It must be the policy the deployment's verifier-agent and keepers are configured with; without it such a slot is refused.

### TasraChainClient

A read client for a deployment: a configured viem client, log helpers and typed readers.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/client.ts#L298)

```ts
export interface TasraChainClient {
    client: PublicClient;
    addresses: AddressBook;
    deployedContracts(): ContractName[];
    logSources(contracts?: ContractName[]): Array<{
        address: Address;
        contract: ContractName;
    }>;
    readMany<T>(contract: ContractName, functionName: string, argsList: readonly unknown[][], opts?: ReadManyOpts & {
        allowFailure?: true;
    }): Promise<Array<T | null>>;
    readMany<T>(contract: ContractName, functionName: string, argsList: readonly unknown[][], opts: ReadManyOpts & {
        allowFailure: false;
    }): Promise<T[]>;
    multicallAddress(): Promise<Address | null>;
    getBlockNumber(): Promise<bigint>;
    getLogsWindowed(opts: GetLogsWindowedOpts): Promise<DecodedEvent[]>;
    getBlockTimestamps(blockNumbers: Iterable<bigint>): Promise<Map<string, number>>;
    read<C extends ContractName>(contract: C, functionName: string, args?: readonly unknown[]): Promise<unknown>;
    readers: TasraChainReaders;
}
```

Fields:

- **` client `**: The configured viem public client. No wallet, no signing. not multicall-batched: batching is applied explicitly in ` readMany `, so a chain without Multicall3 keeps working. Firing many reads concurrently through this client costs one request each - go through `readMany` for a per-item fan-out.
- **` addresses `**: The deployment's resolved contract addresses.
- **` deployedContracts `**: Return known contract names with configured addresses; this does not probe their deployed code.
- **` logSources `**: Return distinct configured event-source addresses and their ABIs, including vesting tranches.
- **` readMany `**: Read one view function across many argument lists. Batched via Multicall3 when available; a failing item is `null` unless `allowFailure: false`.
- **` multicallAddress `**: The Multicall3 address `readMany` will batch through, or `null` when it will read items individually. Resolved once per client and cached; exposed so a caller can see which mode it is in rather than inferring it from request counts.
- **` getBlockNumber `**: Read the current chain block number from the configured RPC.
- **` getLogsWindowed `**: Scan an inclusive block range in windows and return decoded events.
- **` getBlockTimestamps `**: Read Unix timestamps in seconds, keyed by decimal block-number strings.
- **` read `**: Call a named read function through the configured address and known contract ABI.
- **` readers `**: Contract-specific read methods bound to the configured deployment.

### TasraWriteClient

Account-bound operations for slot creation, lifecycle management, settlement funding and token transactions.
With a relay, every write that takes `operation` requires it: the same name is the same operation and
runs once, a new name is a new one.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L2079)

<details>
<summary>Full declaration</summary>

```ts
export interface TasraWriteClient {
    account: Account;
    address: Address;
    wallet: WalletClient<Transport, Chain, Account>;
    pub: PublicClient;
    createSlot(args: (CreateSlotArgs | CreateSlotFromPolicyArgs) & RelayedWriteOptions): Promise<{
        slotId: Hex;
        txHash: Hex;
        ruleSalt: Hex;
        rule: string;
        relay?: RelayReceipt;
    }>;
    createSlotCommitReveal(args: (CreateSlotArgs | CreateSlotFromPolicyArgs) & CommitRevealOptions & RelayedWriteOptions): Promise<{
        slotId: Hex;
        commitTx: Hex;
        revealTx: Hex;
        targetEpoch: number;
        ruleSalt: Hex;
        rule: string;
        seeded: boolean;
        depositApproveTx?: Hex;
    }>;
    slotCreationDeposit(): Promise<bigint>;
    fundSlot(slotId: Hex, amount: bigint, options?: RelayedWriteOptions): Promise<{
        approveTx: Hex;
        fundTx: Hex;
        relay?: RelayReceipt;
    }>;
    sendEth(to: Address, wei: bigint): Promise<Hex>;
    transferTsra(to: Address, amount: bigint): Promise<Hex>;
    rotateKey(slotId: Hex, reason?: string, options?: RotateKeyOptions): Promise<Hex>;
    reshareKey(slotId: Hex, newOperators: Address[], k: number, n: number, reason?: string): Promise<Hex>;
    cancelSlot(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>;
    renewSlot(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>;
    setVerifierPolicy(slotId: Hex, committee: number, quorum: number, onTransaction?: (event: {
        phase: 'submitting' | 'submitted' | 'confirmed';
        hash?: Hex;
    }) => Promise<void>, options?: RelayedWriteOptions): Promise<Hex>;
    setRulePolicy(slotId: Hex, policy: RulePolicyArgs, options?: RelayedWriteOptions): Promise<Hex>;
    proposeRuleUpdate(a: ProposeRuleArgs, options?: RelayedWriteOptions): Promise<ProposeRuleResult>;
    endorseRuleUpdate(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>;
    vetoRuleUpdate(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>;
    activateRuleUpdate(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>;
    proposeSlotTransfer(slotId: Hex, to: Address, options?: RelayedWriteOptions): Promise<SlotTransferProposal>;
    withdrawSlotTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>;
    acceptSlotTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>;
    proposeRuleAdminTransfer(slotId: Hex, to: Address, options?: RelayedWriteOptions): Promise<Hex>;
    withdrawRuleAdminTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>;
    acceptRuleAdminTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>;
    lockKeyRotation(slotId: Hex, options?: RelayedWriteOptions): Promise<RotationLockResult>;
    buyTsra(eurcAmount: bigint, minTsraOut: bigint, options?: RelayedWriteOptions): Promise<Hex>;
    approveEurcForCurve(amount: bigint): Promise<Hex>;
    mintMockEurc(to: Address, amount: bigint): Promise<Hex>;
    eurcBalance(a: Address): Promise<bigint>;
    redeemTsra(tsraAmount: bigint, minEurcOut?: bigint, options?: RelayedWriteOptions): Promise<{
        approveTx: Hex;
        redeemTx: Hex;
    }>;
    burnTsra(amount: bigint): Promise<Hex>;
    spotPrice(): Promise<bigint>;
    priceAt(sold: bigint): Promise<bigint>;
    treasuryWithdraw(to: Address, amount: bigint): Promise<Hex>;
    treasuryRefund(to: Address, amount: bigint): Promise<Hex>;
    vaultRelease(tranche: VaultTranche): Promise<Hex>;
    tsraBalance(of?: Address): Promise<bigint>;
    ethBalance(of?: Address): Promise<bigint>;
    settlementBalance(slotId: Hex): Promise<bigint>;
    relayEnabled: boolean;
    lastRelay(): RelayReceipt | undefined;
    pendingRelayAttempt(): RelayAttempt | undefined;
    reconcileRelay(): Promise<RelayReconciliation | undefined>;
    pendingRawRelayAttempt(): RelayRawAttempt | undefined;
    reconcileRawRelay(): Promise<RelayRawOutcome | undefined>;
}
```

</details>

Fields:

- **` account `**: The account every write is signed with.
- **` address `**: Convenience alias for `account.address`.
- **` wallet `**: The underlying wallet client.
- **` pub `**: A read client on the same RPC, used for receipts and balance reads.
- **` createSlot `**: Create a slot directly. Persist the generated slot ID and rule salt; provisioning requires the saved salt. Use prepared creation to persist the intent before submission. A `kk_oauth` policy envelope (as `rule`, or authored as `oauthPolicy`) requires `authType: 'oauth'` and must pass the network's gate; both are checked before any chain call. `rule` in the result is the exact string committed.
- **` createSlotCommitReveal `**: Create a slot using commit-reveal with an accountant seed; never waits for a beacon epoch (throws `SlotSeedUnavailableError` without a seed). Persist the slot ID and rule salt; prepared creation preserves them before submission. Policy envelopes are checked as for `createSlot`; `rule` in the result is the exact string committed. When the registry charges a slot creation deposit, the creator's TSRA allowance to KeyRegistry is raised to cover it before the commit: by a direct `approve` under the creator's own key, or, when the relay configuration has `raw`, by a signed permit the relayer carries. `depositApproveTx` is the transaction that set the allowance, when one was needed. The deposit is credited to the slot's Settlement balance on reveal and forfeited if the commitment expires. Throws `SlotCreationDepositError`, before anything is sent, when the creator holds too little TSRA.
- **` slotCreationDeposit `**: The slot creation deposit a commit-reveal creation pays now, in TSRA base units: 0 when the registry charges none, including a registry from before deposits. It is credited to the new slot's Settlement balance on reveal.
- **` fundSlot `**: Approve TSRA and fund the slot settlement balance in token base units. When the relay configuration has `raw`, the allowance is granted by a signed permit the relayer carries and `approveTx` is the transaction that carried it; the wallet sends nothing.
- **` sendEth `**: Send native currency in base units and wait for a successful receipt.
- **` transferTsra `**: Transfer TSRA in token base units and wait for confirmation.
- **` rotateKey `**: Request a new distributed key generation epoch for the slot. A slot whose rotation is locked (by its creator, or a threshold-ECDSA slot by its mode) is refused before signing as a `RotationLockError` with code `locked`; the chain would revert `RotationLocked()`, which is final. Without `expectedEpoch` the call is not idempotent: a retry after it landed rotates the next epoch too. With `options.expectedEpoch` it sends `rotateKeyAtEpoch`, so retrying is safe: once the slot has left that epoch the call is refused as a `StaleEpochError` (never retryable) naming the expected and current epoch, before signing when the read shows it.
- **` reshareKey `**: Redistribute the slot key among the supplied operators using the new threshold. On a threshold-ECDSA slot the roster must keep at least the current `k` members (only staying members re-deal the key) and `k` must be at least 2; otherwise it is refused before signing as a `ReshareRosterError`.
- **` cancelSlot `**: Cancel the slot using the configured account authority.
- **` renewSlot `**: Renew the slot lease; the configured account must be its creator.
- **` setVerifierPolicy `**: Set the verifier committee size and quorum, optionally persisting transaction progress.
- **` setRulePolicy `**: Pin amendment authority while the slot is fresh. Prefer passing rulePolicy at creation so key generation cannot win the race. The guardian must differ from the administrator, and omitting a guardian requires the contract minimum timelock.
- **` proposeRuleUpdate `**: Propose a new rule for the slot, signed by its rule admin (relayed calls are still signed by this account). The slot's saved `ruleSalt` is reused. Refused before signing, as a `RuleAmendmentError`: a missing slot, an immutable slot, a signer that is not the rule admin, an amendment already pending, a policy envelope on a slot not created with `authType: 'oauth'`, an envelope keepers would not store, and the current rule. An amendable rule means whoever holds the admin key can change who may sign with this key, without changing the key: keep the admin key as safe as the slot itself. The guardian can veto during the delay; without a guardian nobody can. A slot created without a rule admin can never become amendable. Deliver the returned `rule` with `provisionRule({expect: 'pending'})`; the amendment activates only once enough keepers hold it.
- **` endorseRuleUpdate `**: Waive the remaining delay of the pending amendment, signed by the slot's guardian. Refuses `not-guardian` and `no-pending` before signing.
- **` vetoRuleUpdate `**: Discard the pending amendment, signed by the slot's guardian. Refuses `not-guardian` and `no-pending` before signing.
- **` activateRuleUpdate `**: Activate the pending amendment; anyone may send it. Refuses `no-pending`, `timelock` (judged on the latest block timestamp, not the local clock) and `below-threshold` before signing.
- **` proposeSlotTransfer `**: Offer the slot to `to` as its next creator, signed by the current creator. It moves only when `to` accepts with acceptSlotTransfer; a new offer replaces an earlier one. Only the creator moves: the rule admin and the guardian stay, and the result names them. When this account is also the rule admin, hand that role over separately with proposeRuleAdminTransfer. At acceptance every delegation this account signed for the slot stops working. The slot's Settlement balance goes with the slot and nothing is refunded; the result carries the balance when a Settlement address is configured. Refused before signing, as a `SlotHandoffError`: `no-slot`, `cancelled`, `unsupported` (a KeyRegistry without the hand-off), `not-creator`, `same-holder`, `already-offered`, `self-custody` (the slot's own threshold account, which could never authorize an operation of itself again) and `contract-holder` (keepers accept creator signatures from an externally owned account only).
- **` withdrawSlotTransfer `**: Withdraw the pending creator offer, signed by the creator. Refuses `not-creator` and `nothing-pending` before signing.
- **` acceptSlotTransfer `**: Become the slot's creator, signed by the offered wallet. Refuses `nothing-pending`, `not-offered` and `self-custody` before signing. Afterwards sign fresh delegations for the apps that use the slot and update their configuration: the previous creator's delegations no longer verify.
- **` proposeRuleAdminTransfer `**: Offer the slot's rule admin role to `to`, signed by the rule admin. It moves only when `to` accepts. It can never go to the guardian, and the guardian is not asked. Refuses `immutable`, `not-admin`, `same-holder`, `guardian` and `already-offered` before signing.
- **` withdrawRuleAdminTransfer `**: Withdraw the pending rule admin offer, signed by the rule admin. Refuses `not-admin` and `nothing-pending` before signing.
- **` acceptRuleAdminTransfer `**: Become the slot's rule admin, signed by the offered wallet. Refuses `nothing-pending`, `not-offered` and `guardian` before signing.
- **` lockKeyRotation `**: Lock the slot's key against every rotation, for good, signed by its creator (`KeyRegistry.lockKeyRotation`, relayed when a relay is configured). After it, every rotation path reverts `RotationLocked()` for everyone, the creator included; resharing still works, because it moves the shares and keeps the key. Set-once: a slot that is already locked resolves `already-locked` without sending. That includes every threshold-ECDSA slot (`tecdsa`, `tecdsa-p256`), which the network locks by its mode, so such a slot never emits `KeyRotationLocked`; read the state with `isRotationLocked`. Refused before signing, as a `RotationLockError`: `no-slot`, `cancelled`, `unsupported` (a KeyRegistry without the lock) and `not-creator`; `not-confirmed` when the transaction mined but the chain does not show the lock.
- **` buyTsra `**: Buy TSRA with approved EURC while enforcing the minimum output amount.
- **` approveEurcForCurve `**: Approve the bonding curve to spend the specified EURC base units.
- **` mintMockEurc `**: Mint test EURC only after verifying the network and mock-token faucet policy.
- **` eurcBalance `**: Read an account EURC balance in base units.
- **` redeemTsra `**: Approve and redeem TSRA for EURC, enforcing any minimum output. When the relay configuration has `raw`, the allowance is granted by a signed permit and the redeem is forwarded, both carried by the relayer; `approveTx` is then the transaction that carried the permit.
- **` burnTsra `**: Permanently burn TSRA from the configured account.
- **` spotPrice `**: Read the current bonding-curve spot price.
- **` priceAt `**: Read the bonding-curve price at the supplied sold-token amount.
- **` treasuryWithdraw `**: Request an authorized treasury withdrawal to the recipient.
- **` treasuryRefund `**: Request an authorized treasury refund to the recipient.
- **` vaultRelease `**: Release currently vested tokens for the named allocation.
- **` tsraBalance `**: Read TSRA base units for the supplied account or the configured signer.
- **` ethBalance `**: Read native-token base units for the supplied account or configured signer.
- **` settlementBalance `**: Read the TSRA balance a slot holds at the Settlement (its metered funding).
- **` relayEnabled `**: Whether writes are submitted through a registered relay rather than directly.
- **` lastRelay `**: Return the last verified relay receipt, if any.
- **` pendingRelayAttempt `**: Return the signed relay attempt whose outcome this client has not reported, if any. Calling the write again under its `operation` settles it.
- **` reconcileRelay `**: Inspect the pending attempt against the chain without signing a replacement.
- **` pendingRawRelayAttempt `**: Return the signed permit request whose outcome is not yet proven, if any: the one this write client sent, or the one it found in the store and still undecided when it was last asked for a permit. While one is pending no further permit is signed.
- **` reconcileRawRelay `**: Read that permit's outcome from the chain without signing or sending anything. `executed` and `void` release the signer; `undecided` keeps it held. Every call that may need a permit does the same read first, from the stored record. Without a write client, `reconcileRelayedPermit` reads a stored record the same way.

### TecdsaReshareRosterInput

A threshold-ECDSA reshare proposal: the slot's current committee and the roster to vote for.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/reshareRoster.ts#L42)

```ts
export interface TecdsaReshareRosterInput {
    current: readonly Address[];
    currentK: number;
    next: readonly Address[];
    k: number;
    n: number;
}
```

Fields:

- **` current `**: The slot's current roster (`KeyRegistry.assignedNodes`).
- **` currentK `**: The slot's current threshold `k`.
- **` next `**: The proposed roster, in the order the vote will carry it.
- **` k `**: The proposed threshold.
- **` n `**: The proposed committee size; must equal the roster length.

### TecdsaReshareRosterPlan

How a valid proposal moves the committee. Addresses are checksummed.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/reshareRoster.ts#L56)

```ts
export interface TecdsaReshareRosterPlan {
    staying: Address[];
    joining: Address[];
    leaving: Address[];
}
```

Fields:

- **` staying `**: Current members that stay; these are the dealers, at least the current `k` of them.
- **` joining `**: New members that receive a share without dealing.
- **` leaving `**: Current members that leave the committee.

### VaultTranche

Named vesting allocation used to resolve its deployed vault.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L71)

```ts
export type VaultTranche = (typeof VAULT_TRANCHES)[number];
```

### VerifiedCustodyReport

A keeper's custody statement whose signature verified under the operator's registered key.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L231)

```ts
export interface VerifiedCustodyReport {
    operator: Address;
    statement: CustodyStatement;
}
```

Fields:

- **` operator `**: Operator that signed it (checksummed).
- **` statement `**: The signed statement; nothing outside it is returned.

### VerifiedMeteringStatement

A window statement whose digest and keeper signature verified.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L172)

```ts
export interface VerifiedMeteringStatement {
    statement: MeteringStatement;
    digest: Hex;
    signature: Hex;
}
```

Fields:

- **` statement `**: The signed statement; nothing outside it is returned.
- **` digest `**: keccak256 of the statement's canonical bytes.
- **` signature `**: The keeper's 64-byte ed25519 signature.

### VerifierInfo

Verifier-reported runtime settings and token lifetime.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L181)

```ts
export interface VerifierInfo {
    version?: string;
    uptime_secs?: number;
    jwt_ttl_secs?: number;
    rate_limit_enabled?: boolean;
    [k: string]: unknown;
}
```

Fields:

- **` version `**: Verifier software version reported by the service.
- **` uptime_secs `**: Verifier process uptime in seconds.
- **` jwt_ttl_secs `**: Reported bearer-token lifetime in seconds.
- **` rate_limit_enabled `**: Whether the verifier reports rate limiting as enabled.

### VerifierProofWire

A drawn verifier's membership proof on the wire, as keepers take it (`verifier_proofs`).

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/sessionDraw.ts#L182)

```ts
export interface VerifierProofWire {
    verifier_index: number;
    operator: string;
    pubkey: string;
    proof: string[];
}
```

Fields:

- **` verifier_index `**: Index in the epoch's snapshot.
- **` operator `**: Operator address, bare hex.
- **` pubkey `**: Ed25519 committee key, bare hex.
- **` proof `**: Sibling hashes, bare hex.

### VerifierWitness

One drawn verifier with its Merkle membership proof in the epoch's anchored snapshot.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/verifierSnapshot.ts#L38)

```ts
export interface VerifierWitness {
    index: number;
    operator: Hex;
    publicKey: Hex;
    proof: Hex[];
}
```

Fields:

- **` index `**: Index in the epoch's snapshot.
- **` operator `**: Operator address.
- **` publicKey `**: Ed25519 committee key.
- **` proof `**: Sibling hashes up to the anchored root.

### WriteClientConfig

Either a private-key signer or an account-bound wallet with network write configuration.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L236)

```ts
export type WriteClientConfig = WriteClientKeyConfig | WriteClientWalletConfig;
```

Fields:

- **` wallet `**: Account-bound and chain-bound wallet used for writes; mutually exclusive with a raw private key. Must be omitted when supplying a raw private key.
- **` privateKey `**: Must be omitted when supplying a wallet signer. The client's own 0x-prefixed 32-byte private key (it signs + pays gas).
- **` rpcUrl `**: JSON-RPC endpoint for the deployment selected from the network manifest.
- **` addresses `**: Deployed contract address book from the selected network manifest.
- **` relay `**: When set, sender-bound calls are gas-sponsored through the platform relayer.
- **` chainId `**: EVM chain ID from the network manifest. Defaults to the bound wallet chain, or DEFAULT_CHAIN_ID for a loopback RPC when no chain is supplied.

### WriteClientKeyConfig

Sovereign-key variant: the SDK owns the account and signs with `privateKey`.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L216)

```ts
export interface WriteClientKeyConfig extends WriteClientConfigBase {
    privateKey: Hex;
    wallet?: undefined;
}
```

Fields:

- **` privateKey `**: The client's own 0x-prefixed 32-byte private key (it signs + pays gas).
- **` wallet `**: Must be omitted when supplying a raw private key.
- **` rpcUrl `**: JSON-RPC endpoint for the deployment selected from the network manifest.
- **` addresses `**: Deployed contract address book from the selected network manifest.
- **` relay `**: When set, sender-bound calls are gas-sponsored through the platform relayer.
- **` chainId `**: EVM chain ID from the network manifest. Defaults to the bound wallet chain, or DEFAULT_CHAIN_ID for a loopback RPC when no chain is supplied.

### WriteClientWalletConfig

Account-bound and chain-bound viem wallet used for signing without exposing its private key. Reads and receipt polling use the separately configured RPC.

[Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/write.ts#L226)

```ts
export interface WriteClientWalletConfig extends WriteClientConfigBase {
    wallet: WalletClient<Transport, Chain, Account>;
    privateKey?: undefined;
}
```

Fields:

- **` wallet `**: Account-bound and chain-bound wallet used for writes; mutually exclusive with a raw private key.
- **` privateKey `**: Must be omitted when supplying a wallet signer.
- **` rpcUrl `**: JSON-RPC endpoint for the deployment selected from the network manifest.
- **` addresses `**: Deployed contract address book from the selected network manifest.
- **` relay `**: When set, sender-bound calls are gas-sponsored through the platform relayer.
- **` chainId `**: EVM chain ID from the network manifest. Defaults to the bound wallet chain, or DEFAULT_CHAIN_ID for a loopback RPC when no chain is supplied.

## Constants and ABI values

Shared values and contract definitions.

| Export | Description | Definition |
|---|---|---|
| `ACCOUNTANT_TAG` | The on-chain role tag accountant operators register under: `keccak256("accountant")`. The same tag the accountants themselves resolve their set with. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/discovery.ts#L140) |
| `accountantSetRegistryAbi` | AccountantSetRegistry contract interface for accountant-set snapshots and membership evidence. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/accountantSetRegistry.ts#L5) |
| `accountantSlashingAbi` | AccountantSlashing contract interface for accountant penalties and related evidence. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/accountantSlashing.ts#L5) |
| `bondingCurveAbi` | BondingCurve contract interface for TSRA purchases, redemptions and pricing. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/bondingCurve.ts#L5) |
| `CONTRACT_ABIS` | Contract name to ABI. Keys match Foundry artifact names. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/index.ts#L44) |
| `CONTRACT_CATEGORY` | Default category per contract (the global event feed groups by this). | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/events.ts#L23) |
| `CREATOR_AUDIT_PAGE_DOMAIN` | Domain tag of a keeper-signed page of audit rows. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L50) |
| `CREATOR_IDENTITY_REF_DOMAIN` | Domain tag of the per-slot identity pseudonym in decrypt and IBE audit rows. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L56) |
| `CREATOR_READ_DOMAIN` | Domain tag of the canonical read request whose keccak256 the creator signs. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L46) |
| `CREATOR_STATEMENT_PAGE_DOMAIN` | Domain tag of a keeper-signed page of metering statements. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L48) |
| `CUSTODY_HEALTH_DOMAIN` | Domain tag of [custodyStatementHash](#custodystatementhash); a changed preimage gets a new name on the network. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L31) |
| `CUSTODY_STATEMENT_MAX_AGE_SECS` | Default maximum age of a statement, in seconds; the keepers count a peer's statement for 900 s. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/custodyHealth.ts#L34) |
| `DEFAULT_CHAIN_ID` | Fallback chain ID retained for explicitly configured loopback connections. Set the chain ID from the downloaded tasra-releases network manifest for deployment access. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L64) |
| `DEFAULT_SLOT_SEED_HEDGE_MS` | Default stagger between launching the asks of one round. The asks run CONCURRENTLY and the first valid seed wins; the stagger only keeps a healthy set from leading n threshold rounds for one commitment (each accountant leads at most one round at a time and sheds the rest with a 503). An ask that fails launches the next one at once, without waiting for the stagger. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSeed.ts#L98) |
| `DEFAULT_SLOT_SEED_RETRY_MS` | Default time the creation path keeps re-asking while the set answers "not yet". | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/slotSeed.ts#L91) |
| `equivocationSlasherAbi` | EquivocationSlasher contract interface for submitting conflicting-signature evidence. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/equivocationSlasher.ts#L5) |
| `erc20PermitAbi` | The EIP-2612 surface a permit relay reads and calls. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayPermit.ts#L18) |
| `fixedTasraPriceOracleAbi` | FixedTasraPriceOracle contract interface for converting TSRA amounts using the configured fixed exchange rate. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/fixedTasraPriceOracle.ts#L5) |
| `IMPLEMENTATION_SLOT` | EIP-1967 storage slot containing a proxy implementation address. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/manifest.ts#L168) |
| `keeperShareRegistryAbi` | KeeperShareRegistry contract interface for anchored keeper verifying-share commitments. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/keeperShareRegistry.ts#L5) |
| `keyRegistryAbi` | KeyRegistry contract interface for slot creation, key epochs and authorization policies. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/keyRegistry.ts#L5) |
| `livenessRegistryAbi` | LivenessRegistry contract interface for registered operator liveness observations. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/livenessRegistry.ts#L5) |
| `MAX_RESHARE_PARTIES` | Largest committee the network deals a key to (`KeyRegistry.MAX_N`). | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/reshareRoster.ts#L16) |
| `METERING_STATEMENT_DOMAIN` | Domain tag of a window statement without verifier units. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L52) |
| `mockEurcAbi` | MockEurc contract interface for test-token balances, transfers, approvals and minting. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/mockEurc.ts#L5) |
| `NETWORKS` | Built-in network defaults; use a tasra-releases manifest for deployed contract addresses. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/networks.ts#L39) |
| `nodeApi` | Direct keeper HTTP reads for status, keys, public keys, heartbeats and metering. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L152) |
| `nodeRegistryAbi` | NodeRegistry contract interface for operator registration, role tags, stake and activity. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/nodeRegistry.ts#L5) |
| `platformExecutorAbi` | PlatformExecutor contract interface for platform-authorized contract execution. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/platformExecutor.ts#L5) |
| `prevrandaoSaltBeaconAbi` | PrevrandaoSaltBeacon contract interface for chain-randomness-derived committee seeds. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/prevrandaoSaltBeacon.ts#L5) |
| `PROVISION_RULE_ACTION` | Action identifier accepted by the creator-authorized rule provisioning endpoint. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/provisionRule.ts#L36) |
| `READ_AUDIT_ACTION` | Operation action that authorizes an audit read; name it in a delegation to allow one. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L60) |
| `READ_METERING_ACTION` | Operation action that authorizes a metering-statement read; name it in a delegation to allow one. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L58) |
| `RELAY_ENVELOPE_DOMAIN` | Domain of the envelope a raw relay request is signed under. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayRaw.ts#L21) |
| `RELAY_SESSION_DOMAIN` | Domain of the digest a relay-session token binds. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L31) |
| `RELAY_SESSION_PROOF_DOMAIN` | Domain of the per-request proof a session key signs. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relaySession.ts#L33) |
| `ROTATION_LOCK_SELECTORS` | Selectors and the event topic of the rotation-lock additions to `KeyRegistry`, each the keccak256 of the Solidity signature in its comment. A stale signature is a different selector, so a test pins each value against its signature and against the vendored ABI. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L29) |
| `ROTATION_LOCK_SENTINEL` | `lastRotatedAt` value the contract writes to lock a slot: 2^64 - 1, never a real timestamp. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/rotationLock.ts#L22) |
| `SERVICE_CHALLENGE_LIFETIME_SECONDS` | Challenge lifetime in seconds, leaving room for clock differences. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L29) |
| `SERVICE_CHALLENGE_SECONDS` | Maximum accepted identity challenge validity window in seconds. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L24) |
| `SERVICE_IDENTITY_MAX_BYTES` | Maximum accepted identity challenge response size in bytes. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L20) |
| `SERVICE_IDENTITY_PATH` | HTTPS endpoint that signs a registered-service identity challenge. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L12) |
| `SERVICE_IDENTITY_PROTOCOL` | Protocol identifier required in registered-service manifests. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L33) |
| `SERVICE_MANIFEST_MAX_BYTES` | Maximum accepted service manifest size in bytes. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L16) |
| `SERVICE_MANIFEST_PATH` | HTTPS path where a registered service publishes its canonical manifest. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/serviceIdentity.ts#L8) |
| `SERVICE_STATUSES` | Registry lifecycle ordinals for active, draining and retired services. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/services.ts#L35) |
| `SERVICE_TYPES` | Permanent ServiceRegistry ABI ordinals. Registration grants no operator privileges. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/services.ts#L31) |
| `serviceRegistryAbi` | ServiceRegistry contract interface for provider-owned service records and lifecycle updates. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/serviceRegistry.ts#L5) |
| `settlementAbi` | Settlement contract interface: metered slot balances, cumulative batches (v8) and committee batches with challenges (v9). The last entries are DECODE-ONLY history: the events Settlement 0.5.0 emitted that v8/v9 no longer does (per-slot bundles, accrual roots, v7 consolidated batches, windows and operation counts). A network that upgraded in place (Fuji) keeps those logs, and an indexer must still decode them. No function of that history is kept: nothing can call it any more. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/settlement.ts#L11) |
| `TASRA_TOKEN_PERMIT_DOMAIN` | EIP-712 domain name and version of `TasraToken`'s permit. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/relayPermit.ts#L15) |
| `tasraTokenAbi` | TasraToken contract interface for TSRA balances, transfers, approvals and supply. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/tasraToken.ts#L5) |
| `tasraVestingVaultAbi` | TasraVestingVault contract interface for allocation vesting and token release. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/tasraVestingVault.ts#L5) |
| `thresholdRandomBeaconAbi` | ThresholdRandomBeacon contract interface for threshold-signed randomness epochs. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/thresholdRandomBeacon.ts#L5) |
| `treasuryAbi` | Treasury contract interface for treasury balances, authorized withdrawals and refunds. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/treasury.ts#L5) |
| `VAULT_TRANCHES` | The vesting tranches Deploy.s.sol creates, in the order it creates them. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/deployments.ts#L67) |
| `VERIFIER_TAG` | The on-chain role tag verifier operators register under: `keccak256("verifier")`. The same tag the accountants use to build the settlement split, and the CLI to resolve a tagged operator set. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/discovery.ts#L28) |
| `verifierApi` | Direct verifier HTTP reads for status and Prometheus metrics. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/offchain.ts#L196) |
| `verifierSetRegistryAbi` | VerifierSetRegistry contract interface for verifier-set snapshots and membership roots. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/abis/verifierSetRegistry.ts#L5) |
| `WINDOW_STATEMENT_DOMAIN` | Domain tag of a window statement that counts each verifier's authorizations. | [Source](https://github.com/t3foundry/tasra-sdk/blob/develop/src/chain/creatorReads.ts#L54) |
