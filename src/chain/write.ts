import {requireRule, type RuleInput} from './ruleInput.js'
import {networkNameForChain, resolveNetworkProfile, assertEurcFaucetAllowed} from './networks.js'
import {SlotCommitmentExpiredError, SlotCreationDepositError, SlotRevealNotYetError, SlotSeedUnavailableError} from './commitmentRecovery.js'
import {DEFAULT_SLOT_SEED_HEDGE_MS, DEFAULT_SLOT_SEED_RETRY_MS, requestSlotSeed, type SlotSeed, type SlotSeedFailure} from './slotSeed.js'
import {resolveAccountantUrls} from './discovery.js'
// Client-side ON-CHAIN WRITE path: the client is a sovereign actor with its own
// EVM account that signs its own transactions - no relayer/provisioner.
//
// Slot creation is permissionless (KeyRegistry.createKeySlot* has no owner gate;
// the creator is just msg.sender) and fee-less (only gas), so a fresh
// funded account can create and own a slot. This client signs:
//   - createKeySlot(Filtered) - create + own a slot (committee drawn on-chain,
//     nodes auto-DKG),
//   - TSRA approve + Settlement.fund - prepay the slot's metered usage,
// and exposes plain ETH/TSRA transfers (so a funded key can also back a faucet).
//
// Lives in the `@t3foundry/tasra-sdk/chain` subpath (viem). Browser + Node (uses
// globalThis.crypto for slot/salt randomness; no Node-only APIs).

import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  concat,
  decodeFunctionData,
  encodeFunctionData,
  isAddress,
  keccak256,
  parseEventLogs,
  toHex,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem'
import type {TransactionReceipt} from 'viem'
import {generatePrivateKey, privateKeyToAccount} from 'viem/accounts'
import {headFollowerOf} from './headFollower.js'
import {createTasraChainClient} from './client.js'
import {createRegisteredRelaySubmitter, RelayOutcomeUnknownError, RelaySignerBusyError, scope, type RegisteredRelayConfig, type RelayCallStanding, type RelayReceipt, type RelayAttempt, type RelayReconciliation} from './registeredRelay.js'
import {createRawRelaySubmitter, RelayRawOutcomeUnknownError, type RelayRawAttempt, type RelayRawOutcome, type RelayRawSponsorshipConfig} from './relayRaw.js'
import {allowanceTransaction, permitOutcomeProof, permitTransaction, settlePermitRecord, signPermitRelayCall, type RelayPermitRecord, type SignedPermit} from './relayPermit.js'
import {inRelayName} from '../internal/relayLanes.js'
import {assertRecordedCall, assertRelayOperation, assertRelayStore, claimRelayName, isRelayNameFree, keepRelayRecord, readRelayRecord, relayCallRecord, relayCreationRecord, RelayOperationConflictError, relayOperationKey, relayPermitKey, saveRelayRecord, SettlingRelayStore, type RelayCallRecord, type RelayOperation} from './relayOperation.js'
import {describeRevert} from './revertReason.js'
export type {RelayReceipt} from './registeredRelay.js'
import {canonicalize, isOid4vpRule} from '../auth/oid4vp.js'
import {isOauthEnvelope, loadRego, type OauthPolicyInput} from '../auth/rego.js'
import {TasraError} from '../errors.js'
import {viemErrorChainHas} from '../internal/viemErrors.js'
import {keyRegistryAbi} from './abis/keyRegistry.js'
import {
  RuleAmendmentError,
  immutableError,
  pendingError,
  readAmendmentOnChain,
  sameAddress,
  type AmendmentOnChain,
} from './ruleAmendmentCore.js'
import {
  SlotHandoffError,
  adminAcceptVerdict,
  adminOfferVerdict,
  creatorAcceptVerdict,
  creatorOfferVerdict,
  readHandoffOnChain,
  type SlotHandoffStatus,
} from './slotHandoff.js'
import {nodeRegistryAbi} from './abis/nodeRegistry.js'
import {RotationLockError, StaleEpochError, assertRotationAllowed, readRotationLockOnChain, staleEpochRevert} from './rotationLock.js'
import {checkReshareOnChain} from './reshareRoster.js'

/**
 * Return whether active operators include both tagged keepers and other roles, making an unfiltered draw include non-keepers.
 * @param active Total active operator count.
 * @param tagged Active operator count carrying the keeper tag.
 */
export function untaggedDrawSeatsNonKeepers(active: bigint, tagged: bigint): boolean {
  return tagged > 0n && tagged < active
}

/**
 * Return whether a FILTERED draw cannot be seated: fewer tagged-ACTIVE candidates than the
 * committee size the slot asks for. This is the shortfall `KeyRegistry` reverts
 * `InsufficientFilteredPool(have, need)` on, judged on the tag filter alone.
 * @param candidates Active operators carrying EVERY required tag (KeyRegistry takes the smallest
 *   tagged count when a slot requires several).
 * @param n Committee size the slot asks for.
 */
export function filteredDrawCannotSeat(candidates: bigint, n: number): boolean {
  // A malformed threshold is not a pool shortfall. n = 0, a fraction or a non-number is the
  // contract's `InvalidThreshold` to report; claiming a pool problem would send the caller to
  // look at the operator set for a mistake that is in the arguments.
  if (!Number.isSafeInteger(n) || n <= 0) return false
  return candidates < BigInt(n)
}
import {settlementAbi} from './abis/settlement.js'
import {slotCommitsAbi, slotCommitsWithPathAbi} from './slotCommitsAbi.js'
import {tasraTokenAbi} from './abis/tasraToken.js'
import {thresholdRandomBeaconAbi} from './abis/thresholdRandomBeacon.js'
import {bondingCurveAbi} from './abis/bondingCurve.js'
import {mockEurcAbi} from './abis/mockEurc.js'
import {treasuryAbi} from './abis/treasury.js'
import {tasraVestingVaultAbi} from './abis/tasraVestingVault.js'
import {
  DEFAULT_CHAIN_ID,
  requireAddress,
  requireVaultAddress,
  type AddressBook,
  type VaultTranche,
} from './deployments.js'
import {pollTransactionReceipt, WRITE_POLL_INTERVAL_MS} from './receipt.js'
import {anySignal} from '../internal/anySignal.js'

/**
 * The slot's key type, mirroring `KeyRegistry.Mode` on-chain:
 * `frost` Ed25519 threshold signatures, `bls` BLS12-381 encryption/decryption,
 * `tecdsa` secp256k1 threshold ECDSA (an EVM account - what `committeeSignEoaDigest` and `tasra.slots.ecdsa` need),
 * `bls-bn254`, and `tecdsa-p256` (ES256). A deployment need not run keepers for
 * every mode; creating a slot the network cannot key leaves it without a group key.
 */
export type SlotMode = 'frost' | 'bls' | 'tecdsa' | 'bls-bn254' | 'tecdsa-p256'

/** `KeyRegistry.Mode` enum order. */
const SLOT_MODES: readonly SlotMode[] = ['frost', 'bls', 'tecdsa', 'bls-bn254', 'tecdsa-p256']
function modeIndex(mode: SlotMode): number {
  const i = SLOT_MODES.indexOf(mode)
  if (i < 0) throw new TasraError(`createSlot: unknown mode ${JSON.stringify(mode)} (expected ${SLOT_MODES.join(' | ')})`)
  return i
}

/**
 * Authorization family recorded at creation. The default unspecified value declares no family. This label is not included in the committee-selection commitment.
 */
export type SlotAuthType = 'unspecified' | 'oid4vp' | 'oauth' | 'governance'

/** `KeyRegistry.AuthType` enum order - APPEND-only on-chain, so never reorder. */
const SLOT_AUTH_TYPES: readonly SlotAuthType[] = ['unspecified', 'oid4vp', 'oauth', 'governance']
function authTypeIndex(auth: SlotAuthType | undefined, mode: SlotMode): number {
  const i = SLOT_AUTH_TYPES.indexOf(auth ?? 'unspecified')
  if (i < 0) {
    throw new TasraError(
      `createSlot: unknown authType ${JSON.stringify(auth)} (expected ${SLOT_AUTH_TYPES.join(' | ')})`,
    )
  }
  if ((auth === 'governance') !== (mode === 'bls-bn254')) {
    throw new TasraError('createSlot: governance authorization is required only for bls-bn254 authority slots')
  }
  return i
}

/**
 * Map a `KeyRegistry.AuthType` ordinal read from chain back to its label.
 * @param ordinal The `auth` field of `KeyRegistry.getKeySlot`.
 */
export function slotAuthTypeOf(ordinal: number): SlotAuthType {
  const auth = SLOT_AUTH_TYPES[ordinal]
  if (auth === undefined) {
    throw new TasraError(`unknown KeyRegistry.AuthType ordinal ${ordinal} (this SDK knows ${SLOT_AUTH_TYPES.join(' | ')}); upgrade @t3foundry/tasra-sdk`)
  }
  return auth
}

/**
 * Approved relay configuration for gas-sponsored sender-bound contract calls. The creator signs the forward request; the relayer pays gas. Every relayed call names its `operation`, and `store` keeps what was signed under each name, so calling again under the same name never runs it twice. With `raw`, the TSRA allowances the write client needs are granted by signed permit through the relayer as well; without it they still require direct `approve` transactions.
 */
export interface RelayConfig extends RegisteredRelayConfig {
  /**
   * Grant TSRA allowances by signed permit through the relayer's raw route, in place of direct `approve` transactions. Its presence enables it: the creation deposit, `fundSlot` and `redeemTsra` then send no transaction from the wallet. The raw route shares this configuration's approvals, transport, relay session and limits. Once enabled, a permit that cannot be relayed fails the call; a direct `approve` is never sent in its place.
   */
  raw?: RelayRawPermitConfig
}

/**
 * Relayed permits. The last permit signed by one owner on one token and chain is kept in the relay's
 * `store` and settled from the chain before another is signed, because a token accepts an owner's
 * permits one nonce at a time.
 */
export interface RelayRawPermitConfig {
  /** One presentation per permit. Required exactly when the relay configuration uses per-request `sponsorship`; a relay session sponsors permits itself. */
  sponsorship?: RelayRawSponsorshipConfig
}

/** The name of a write that a relayer carries. */
export interface RelayedWriteOptions {
  /**
   * Your own id of this operation, 1 to 128 printable ASCII characters without spaces. Required with
   * a relay, and refused without one: a transaction the wallet sends itself is not recorded under a
   * name. Choose it before the first call, and use the same one for every retry: the operation then
   * runs once, also after a restart. A new name is a new operation.
   */
  operation?: string
}

/** Seconds a relayed permit stays valid on chain: the raw request's own five minutes and the time to sign it, twice over. */
const PERMIT_LIFETIME_SECS = 600

interface WriteClientConfigBase {
  /** JSON-RPC endpoint for the deployment selected from the network manifest. */
  rpcUrl: string
  /** Deployed contract address book from the selected network manifest. */
  addresses: AddressBook
  /** When set, sender-bound calls are gas-sponsored through the platform relayer. */
  relay?: RelayConfig
  /**
   * EVM chain ID from the network manifest. Defaults to the bound wallet chain, or DEFAULT_CHAIN_ID for a loopback RPC when no chain is supplied.
   */
  chainId?: number
}

/** Sovereign-key variant: the SDK owns the account and signs with `privateKey`. */
export interface WriteClientKeyConfig extends WriteClientConfigBase {
  /** The client's own 0x-prefixed 32-byte private key (it signs + pays gas). */
  privateKey: Hex
  /** Must be omitted when supplying a raw private key. */
  wallet?: undefined
}

/**
 * Account-bound and chain-bound viem wallet used for signing without exposing its private key. Reads and receipt polling use the separately configured RPC.
 */
export interface WriteClientWalletConfig extends WriteClientConfigBase {
  /** Account-bound and chain-bound wallet used for writes; mutually exclusive with a raw private key. */
  wallet: WalletClient<Transport, Chain, Account>
  /** Must be omitted when supplying a wallet signer. */
  privateKey?: undefined
}

/**
 * Either a private-key signer or an account-bound wallet with network write configuration.
 */
export type WriteClientConfig = WriteClientKeyConfig | WriteClientWalletConfig

/**
 * Recovery and timing controls for commit-reveal creation. Creation uses only the accountant-seeded path: the seed is asked for concurrently, retried within a bounded window, and its absence is a typed error ({@link SlotSeedUnavailableError}); there is no beacon-epoch wait.
 */
export interface CommitRevealOptions {
  /** Durable creation flow. Awaited before submission and after receiving each hash.
   * Enabling recovery disables automatic transaction resubmission.
   * Only supply hashes from the same persisted intent; never reconstruct lost salts.
   * Resuming a beacon-epoch commitment made by an older SDK checks its target epoch ONCE and throws
   * {@link SlotRevealNotYetError} until it is reached; it never waits.
   */
  recovery?: {
    commitTx?: Hex
    revealTx?: Hex
    seeded?: boolean
    onTransaction: (event: {step: 'commit' | 'reveal'; phase: 'submitting' | 'submitted' | 'confirmed'; hash?: Hex; seeded?: boolean}) => Promise<void>
  }
  /** Cancel cooperative creation waits; already submitted transactions remain on chain. */
  signal?: AbortSignal
  /** Accountant base URLs for the seed request. Resolved from `NodeRegistry` when omitted. */
  accountantUrls?: string[]
  /** Per-accountant HTTP timeout for the seed request (default 20 s, capped by the retry window). */
  slotSeedTimeoutMs?: number
  /**
   * Total time to keep re-asking the accountant set while it answers "not yet" (404 before its
   * view reaches the commit receipt, 503 while it leads another creation's round, 429, a timeout).
   * Backs off with jitter and honours `Retry-After`. Default {@link DEFAULT_SLOT_SEED_RETRY_MS} (90 s).
   */
  slotSeedRetryMs?: number
  /** Stagger between the concurrent asks of one round (default {@link DEFAULT_SLOT_SEED_HEDGE_MS}; 0 asks every accountant at once). */
  slotSeedHedgeMs?: number
  /** The seed that was obtained, before the reveal is sent. */
  onSeed?: (seed: SlotSeed) => void
  /** Why no seed was obtained (each accountant's last answer), just before {@link SlotSeedUnavailableError} is thrown. */
  onSeedError?: (failure: SlotSeedFailure) => void
}

/**
 * Slot key mode, keeper threshold, private authorization rule and creation policies.
 */
export interface CreateSlotArgs extends RuleInput {
  /**
   * Private 32-byte authorization-rule salt, generated when omitted. Distinct from the committee-selection salt.
   */
  ruleSalt?: Hex
  /**
   * Minimum participating keeper shares required for an operation.
   */
  k: number
  /**
   * Total keeper shares assigned to the slot.
   */
  n: number
  /**
   * Key algorithm and threshold operation family.
   */
  mode: SlotMode
  /**
   * `KeyRegistry.AuthType` for this slot - how a holder authorises against the rule.
   * Defaults to `'unspecified'` (ordinal 0), interpreted as OID4VP by current
   * keepers. Choose `'oid4vp'` for wallet credentials or `'oauth'` for OAuth/OIDC.
   * The separate administrative `'bls-bn254'` mode requires `'governance'`
   * (ordinal 3); this type cannot authorize customer key modes or wallet grants.
   * Update fleet readers to support ordinal 3 before creating authority slots.
   */
  authType?: SlotAuthType
  /** Committee-draw filter tags; default `["keykeeper"]`. */
  tags?: string[]
  /**
   * Explicit 32-byte slot identifier, generated when omitted.
   */
  slotId?: Hex
  /**
   * 32-byte committee-selection salt, generated when omitted.
   */
  salt?: Hex
  /**
   * Install amendment authority in the creation transaction. Omission makes the rule immutable. A later policy transaction can lose the race with key generation.
   */
  rulePolicy?: RulePolicyArgs
  /**
   * Allow raw share export, permitting a holder with enough shares to retain the reconstructed key permanently. Revocation cannot remove an exported key. Disabled by default and incompatible with rulePolicy.
   */
  exportable?: boolean
}

/**
 * Slot creation from an authored Rego policy instead of a rule string. The SDK packs
 * `oauthPolicy` into the canonical `kk_oauth` envelope with the network's own engine, refuses
 * it when a keeper would not store it, and commits the envelope. Requires `authType: 'oauth'`.
 * The packed envelope is returned as `rule`: provision exactly that string.
 */
export type CreateSlotFromPolicyArgs = Omit<CreateSlotArgs, 'rule'> & {
  /** Must be omitted: the rule is the packed envelope. */
  rule?: undefined
  /** Rego policy source, token specifications and optional entrypoint. */
  oauthPolicy: OauthPolicyInput
}

/**
 * Resolve the rule a creation commits to, and refuse - before any chain call - an envelope the
 * network would strand: one on a slot not declared `authType: 'oauth'`, or one no keeper would
 * store. An OID4VP rule on an `oauth` slot stays allowed (the restriction is one-directional).
 */
async function creationRule(args: CreateSlotArgs | CreateSlotFromPolicyArgs, what: string): Promise<string> {
  let rule: string
  const policy = (args as {oauthPolicy?: OauthPolicyInput}).oauthPolicy
  if (policy !== undefined) {
    if ((args as {rule?: unknown}).rule !== undefined) throw new TasraError(`${what}: pass either \`rule\` or \`oauthPolicy\`, not both`)
    if (args.authType !== 'oauth') throw new TasraError(`${what}: an \`oauthPolicy\` slot requires authType: 'oauth'`)
    rule = (await loadRego()).pack(policy)
  } else {
    rule = requireRule(args as CreateSlotArgs)
  }
  if (!isOauthEnvelope(rule)) return rule
  if (args.authType !== 'oauth') {
    throw new TasraError(
      `${what}: a kk_oauth policy envelope requires authType: 'oauth' — keepers refuse an envelope on any other slot`,
    )
  }
  const lint = (await loadRego()).lint(rule)
  if (!lint.admissible) throw new TasraError(`${what}: keepers would not store this envelope: ${lint.admissionError ?? 'not admissible'}`)
  return rule
}

/** Who may amend a slot's authorization rule, and how slowly. */
export interface RulePolicyArgs {
  /**
   * Account authorized to propose rule amendments.
   */
  admin: Address
  /** May veto or endorse. Omitted means none - which then requires a real timelock. */
  guardian?: Address
  /**
   * Required amendment delay in seconds. Without a guardian, the contract minimum delay applies.
   */
  timelockSecs: number
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address

/** Which reveal a commitment admits: `legacy` = a registry from before reveal paths (both). */
type CommitPath = 'legacy' | 'unbound' | 'epoch' | 'seeded'

/**
 * The reveal path `commitment` is bound to, or - for one not committed yet - `unbound` on a
 * path-recording registry and `legacy` on an older one.
 *
 * ⚠⚠ ONLY A SHORT DECODE reads as `legacy` (an older registry's four-word `slotCommits`). Any other
 *   failure - an RPC hiccup, a missing contract - PROPAGATES. It used to read as `legacy` too, which
 *   commits through `commitKeySlot`: on a path-recording registry that is a BEACON-EPOCH commitment,
 *   which no accountant will seed and which can only be revealed one to two epochs later.
 */
async function readCommitPath(pub: PublicClient, keyRegistry: Address, commitment: Hex): Promise<CommitPath> {
  let r: unknown
  try {
    r = await pub.readContract({address: keyRegistry, abi: slotCommitsWithPathAbi, functionName: 'slotCommits', args: [commitment]})
  } catch (e) {
    if (isShortDecode(e)) return 'legacy'
    throw e
  }
  if (!Array.isArray(r) || r.length < 6) return 'legacy'
  const path = Number(r[5])
  return path === 1 ? 'epoch' : path === 2 ? 'seeded' : 'unbound'
}

/**
 * AR-15: the deposit a slot commit pulls from its creator, in TSRA base units. 0 when the registry
 * charges none, including a registry from before deposits, whose missing selector reverts with no
 * data. Any other failure is thrown: an unknown deposit must not be read as none.
 */
async function readSlotCreationDeposit(pub: PublicClient, keyRegistry: Address): Promise<bigint> {
  try {
    return await pub.readContract({address: keyRegistry, abi: keyRegistryAbi, functionName: 'slotCreationDeposit'})
  } catch (e) {
    // By name: the read comes through the caller's client, whose viem copy may not be this package's.
    if (viemErrorChainHas(e, ['ContractFunctionRevertedError', 'ContractFunctionZeroDataError'])) return 0n
    throw e
  }
}

/** A return too short for the six-word ABI: what a pre-reveal-path registry's four words decode as. */
function isShortDecode(e: unknown): boolean {
  for (let c: unknown = e, depth = 0; c && depth < 8; c = (c as {cause?: unknown}).cause, depth++) {
    const name = (c as {name?: unknown}).name
    if (name === 'AbiDecodingDataSizeTooSmallError' || name === 'PositionOutOfBoundsError') return true
  }
  return false
}

/**
 * A rule amendment: the new rule (a clear rule string, or an authored Rego policy the SDK packs
 * into a `kk_oauth` envelope) for an existing slot, committed with the slot's saved rule salt.
 */
export type ProposeRuleArgs = ({rule: string} | {oauthPolicy: OauthPolicyInput}) & {
  /** 32-byte identifier of the slot whose rule changes. */
  slotId: Hex
  /** The slot's rule salt (from creation). Amendments reuse it; it is never minted here. */
  ruleSalt: Hex
}

/**
 * Outcome of {@link TasraWriteClient.lockKeyRotation}: the lock was sent and confirmed, or the
 * slot was already locked and nothing was sent.
 */
export type RotationLockResult =
  | {
    /** The lock transaction mined and the chain now shows the creator's lock. */
    phase: 'locked'
    /** Slot that was locked. */
    slotId: Hex
    /** Transaction that carried the lock. */
    txHash: Hex
    /** Relay receipt when the call was relayed. */
    relay?: RelayReceipt
  }
  | {
    /** Nothing was sent: no rotation could change this slot's key already. */
    phase: 'already-locked'
    /** Slot that was found locked. */
    slotId: Hex
    /** The creator locked it earlier. */
    lockedByCreator: boolean
    /** It is a threshold-ECDSA slot, locked by its mode. */
    lockedByMode: boolean
    /** No transaction. */
    txHash?: undefined
  }

/** Outcome of {@link TasraWriteClient.proposeSlotTransfer}. */
export interface SlotTransferProposal {
  /** Slot offered. */
  slotId: Hex
  /** Transaction that carried the offer. */
  txHash: Hex
  /** Wallet that may accept. */
  to: Address
  /** Rule admin, which does not move with the slot; `null` when the rule is immutable. */
  ruleAdmin: Address | null
  /** Guardian, which does not move with the slot. */
  guardian: Address | null
  /** True when this account is also the rule admin and so needs the second hand-off. */
  callerIsRuleAdmin: boolean
  /** TSRA base units the slot holds at the Settlement (its metered funding), which go with it; set when a Settlement address is configured. */
  settlementBalance?: bigint
  /** Relay receipt, when the offer was gas-sponsored. */
  relay?: RelayReceipt
}

/** A confirmed `proposeRuleUpdate`, decoded from its `RuleUpdateProposed` event. */
export interface ProposeRuleResult {
  /** Slot whose rule amendment was proposed. */
  slotId: Hex
  /** Transaction that carried the proposal. */
  txHash: Hex
  /** Amendment version the contract assigned. */
  version: number
  /** Chain time (Unix seconds) from which the amendment may activate. */
  notBefore: number
  /** Salted commitment of the proposed rule. */
  ruleCommitment: Hex
  /** Rule salt the commitment was computed with. */
  ruleSalt: Hex
  /** Exact rule string committed; deliver exactly this to the keepers. */
  rule: string
  /** Relay receipt, when the proposal was gas-sponsored. */
  relay?: RelayReceipt
}

/** Refuse a value that is not 0x-prefixed 32-byte hex, before any chain call. */
function requireBytes32(value: unknown, field: string, what: string): void {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new TasraError(`${what}: ${field} must be 0x-prefixed 32-byte hex`)
  }
}

/** A `uint64` as a bigint, from a bigint or a non-negative safe integer; refused before any chain call. */
function requireUint64(value: unknown, field: string, what: string): bigint {
  const n = typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : value
  if (typeof n !== 'bigint' || n < 0n || n >= 1n << 64n) {
    throw new TasraError(`${what}: ${field} must be a uint64 (a bigint or a non-negative safe integer)`)
  }
  return n
}

/** Options of {@link TasraWriteClient.rotateKey}. */
export interface RotateKeyOptions {
  /**
   * Epoch the caller decided to rotate, as read from `getKeySlot(slotId).epoch`. When given, the
   * call is `rotateKeyAtEpoch`: a retry after the rotation landed, or a rotation sent after someone
   * else rotated the slot, is refused with a `StaleEpochError` instead of rotating the next epoch.
   */
  expectedEpoch?: bigint | number
}

/**
 * Resolve the rule string an amendment commits to: an `oauthPolicy` is packed into the canonical
 * `kk_oauth` envelope, a `rule` is taken as given. No chain call; the auth-type check needs the
 * slot and runs in {@link amendmentPreflight}.
 * @param a Amendment arguments carrying exactly one of `rule` and `oauthPolicy`.
 * @param what Caller name used in error messages.
 */
export async function resolveAmendmentRule(a: ProposeRuleArgs, what: string): Promise<string> {
  const policy = (a as {oauthPolicy?: OauthPolicyInput}).oauthPolicy
  const hasRule = (a as {rule?: unknown}).rule !== undefined
  if (policy !== undefined) {
    if (hasRule) throw new TasraError(`${what}: pass either \`rule\` or \`oauthPolicy\`, not both`)
    try {
      return (await loadRego()).pack(policy)
    } catch (e) {
      throw new RuleAmendmentError(
        'not-admissible',
        a.slotId,
        `${what}: the oauthPolicy cannot be packed into a kk_oauth envelope: ${e instanceof Error ? e.message : String(e)}`,
        {cause: e},
      )
    }
  }
  if (!hasRule && !('dcqlRule' in a)) throw new TasraError(`${what}: pass either \`rule\` or \`oauthPolicy\``)
  return requireRule(a as RuleInput)
}

/**
 * Refuse, before signing, an amendment rule the slot's keepers would never store: a `kk_oauth`
 * envelope on a slot not created with `authType: 'oauth'` (`wrong-auth-type`), or an envelope
 * that fails the network's gate (`not-admissible`). An OID4VP rule on an `oauth` slot stays allowed.
 * @param rule Resolved amendment rule.
 * @param state The slot's amendment state read from chain.
 * @param slotId Slot being amended.
 * @param what Caller name used in error messages.
 */
export async function amendmentPreflight(rule: string, state: AmendmentOnChain, slotId: Hex, what: string): Promise<void> {
  if (!isOauthEnvelope(rule)) return
  if (state.authOrdinal !== SLOT_AUTH_TYPES.indexOf('oauth')) {
    const label = SLOT_AUTH_TYPES[state.authOrdinal] ?? `ordinal ${state.authOrdinal}`
    throw new RuleAmendmentError(
      'wrong-auth-type',
      slotId,
      `${what}: a kk_oauth policy envelope requires authType: 'oauth' — keepers refuse an envelope on any other slot, ` +
        `and slot ${slotId} was created with authType '${label}'`,
    )
  }
  let lint: {admissible: boolean; admissionError?: string}
  try {
    lint = (await loadRego()).lint(rule)
  } catch (e) {
    throw new RuleAmendmentError('not-admissible', slotId, `${what}: keepers would not store this envelope: ${e instanceof Error ? e.message : String(e)}`, {cause: e})
  }
  if (!lint.admissible) {
    throw new RuleAmendmentError('not-admissible', slotId, `${what}: keepers would not store this envelope: ${lint.admissionError ?? 'not admissible'}`)
  }
}

/**
 * salted DCQL rule commitment: `keccak256(DOMAIN || salt || rule)`.
 *
 * Must byte-for-byte match the reference rule-commitment function - the keeper
 * re-derives this to verify-fill the rule and the verifier re-derives it to
 * authenticate a fetched one, so a mismatch here means every keeper refuses the
 * rule and the slot stays fail-closed. Cross-checked vector: salt 0x11*32 over
 * "EmployeeOf:dept=Engineering" =
 * 0x176e8b17e8e6b587e649754fe682f7ad6eb12f97461a295d2cfa9c92c287dfde.
 *
 * not the `salt` passed to createKeySlot - that is the committee-selection
 * salt and never touches the rule.
 */

// One allowance-then-spend at a time per key in this process, across write clients (those made per
// slot or per application call share no other state). An `approve` and a permit both SET the
// allowance, so two concurrent calls of one owner for one spender could mine approve, approve,
// spend, spend: the second spend then finds the allowance the first consumed and reverts. The
// receipt wait's 1 s grid used to space them by chance.
const allowanceQueues = new Map<string, Promise<unknown>>()
function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = allowanceQueues.get(key) ?? Promise.resolve()
  const run = previous.then(work, work)
  const tail = run.then(() => undefined, () => undefined)
  allowanceQueues.set(key, tail)
  void tail.then(() => { if (allowanceQueues.get(key) === tail) allowanceQueues.delete(key) })
  return run
}
/** Where the record of a spending call keeps the transaction of its allowance. */
const APPROVAL = 'approveTx'
/** How long a stored permit's outcome may take to read from the chain. */
const PERMIT_SETTLE_MS = 30_000
/** How long the application's store may take to answer when the relay sets no limit of its own: the relay's default limit. */
const STORE_READ_MS = 120_000

/** How long a write step waits for its receipt: viem's waitForTransactionReceipt default, unchanged. */
export const WRITE_RECEIPT_TIMEOUT_MS = 180_000

/**
 * Wait for a receipt and reject reverted transactions. Receipt availability alone does not prove execution succeeded.
 * The receipt of exactly `hash` is asked for 250 ms after the call, then less and less often (at
 * most every 1 s; pollTransactionReceipt), instead of on viem's fixed 1 s grid: one confirmation,
 * the same 180 s deadline (viem's WaitForTransactionReceiptTimeoutError), a reverted one refused.
 */
async function receiptOf(
  pub: PublicClient,
  hash: Hex,
  what: string,
) {
  const receipt = await pollTransactionReceipt(pub, hash, {confirmations: 1, timeoutMs: WRITE_RECEIPT_TIMEOUT_MS})
  if (receipt.status !== 'success') {
    throw new Error(`${what} REVERTED on chain (tx ${hash}) — the call did not take effect`)
  }
  return receipt
}

/**
 * Compute the salted rule commitment. OID4VP queries and `kk_oauth` policy envelopes use canonical JSON; other rule formats retain their exact bytes.
 * @param ruleSalt Private 32-byte salt saved with the slot creation intent.
 * @param rule Clear authorization rule; OID4VP queries and policy envelopes are canonicalized before hashing.
 */
export function ruleCommitment(ruleSalt: Hex, rule: string): Hex {
  // Envelope test first, like the network's grammar dispatch; both JSON grammars commit their
  // RFC 8785 form, anything else its exact bytes.
  const body = isOauthEnvelope(rule) || isOid4vpRule(rule) ? canonicalize(rule) : rule
  return keccak256(concat([toHex('keykeeper/rule-commitment/v1'), ruleSalt, toHex(body)]))
}

/**
 * Return whether the disclosed rule and salt reproduce the on-chain commitment. Invalid inputs and mismatches return false.
 * @param rule Clear rule received for the slot.
 * @param ruleSalt Private salt associated with that rule commitment.
 * @param onChainRuleCommitment Commitment read from the on-chain slot.
 */
export function verifyRuleCommitment(
  rule: string,
  ruleSalt: Hex,
  onChainRuleCommitment: Hex,
): boolean {
  try {
    return ruleCommitment(ruleSalt, rule) === onChainRuleCommitment
  } catch {
    return false
  }
}

/** Fresh 0x-prefixed 32-byte private key for a new sovereign client account. */
export function generateClientKey(): Hex {
  return generatePrivateKey()
}

/**
 * Check whether the RPC host permits the legacy loopback chain-ID fallback.
 */
function isLoopbackRpc(rpcUrl: string): boolean {
  try {
    const host = new URL(rpcUrl).hostname
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '[::1]' ||
      host === '::1'
    )
  } catch {
    return false
  }
}

function random32(): Hex {
  const b = new Uint8Array(32)
  ;(globalThis.crypto).getRandomValues(b)
  return `0x${Array.from(b, x => x.toString(16).padStart(2, '0')).join('')}`
}

/**
 * Create an account-bound client for slot lifecycle, settlement and token transactions. Use deployed addresses and the chain ID from a tasra-releases network manifest.
 * @param cfg RPC, manifest contract addresses, chain ID and an explicit signing account.
 */
export function createTasraWriteClient(cfg: WriteClientConfig): TasraWriteClient {
  const chainId = cfg.chainId ?? cfg.wallet?.chain?.id
  if (chainId === undefined && !isLoopbackRpc(cfg.rpcUrl)) {
    throw new TasraError(
      `createTasraWriteClient: chainId is required for ${cfg.rpcUrl}. ` +
        'Use the chain ID from the tasra-releases manifest or a chain-bound wallet.',
    )
  }
  const chain = defineChain({
    id: chainId ?? DEFAULT_CHAIN_ID,
    name: 'keykeeper',
    nativeCurrency: {name: 'Ether', symbol: 'ETH', decimals: 18},
    rpcUrls: {default: {http: [cfg.rpcUrl]}},
  })
  // Reads and receipt-waiting always go through OUR PublicClient, never the
  // supplied wallet's transport - an injected provider is rate-limited, may be on
  // a different node, and can be unavailable while the user's tab is backgrounded.
  // viem receipt waits (none in confirmed(), which polls 250 ms growing) poll every second; the
  // block-number cache keeps viem's 4 s default so nothing else reads the head more often.
  const pub = createPublicClient({chain, transport: http(cfg.rpcUrl), pollingInterval: WRITE_POLL_INTERVAL_MS, cacheTime: 4_000}) as PublicClient
  const addr = cfg.addresses
  if (cfg.relay !== undefined) assertRelayStore(cfg.relay.store)
  const settling = cfg.relay && new SettlingRelayStore(cfg.relay.store)
  const relay = cfg.relay && settling && {...cfg.relay, store: settling}
  const raw = relay?.raw
  if (raw !== undefined) {
    if (raw === null || typeof raw !== 'object') throw new TasraError('createTasraWriteClient: relay.raw must be an object')
    if ((relay?.sponsorship !== undefined) !== (raw.sponsorship !== undefined)) {
      throw new TasraError('createTasraWriteClient: relay.raw.sponsorship is required exactly when relay.sponsorship is set; with a relay session neither is')
    }
  }
  let lastRelay: RelayReceipt | undefined
  let registeredRelay: ReturnType<typeof createRegisteredRelaySubmitter> | undefined
  /** The one forward submitter of this write client, made when a forwarded call first needs it. */
  const forwardSubmitter = (config: RelayConfig) => registeredRelay ??= createRegisteredRelaySubmitter(
    createTasraChainClient({rpcUrl: cfg.rpcUrl, addresses: cfg.addresses, chainId: chain.id}), config, wallet,
  )
  // The receipts of relayed steps, until the step that made the call takes its own.
  const relayed = new Map<Hex, RelayReceipt>()
  /** One part of a named operation; nothing without a relay. */
  type Named = RelayOperation | undefined
  /** The name of a write, checked before anything else is done for it. */
  function named(what: string, options: RelayedWriteOptions | undefined): Named {
    if (relay) {
      assertRelayOperation({operation: options?.operation}, what)
      return {operation: options!.operation!}
    }
    if (options?.operation !== undefined) {
      throw new TasraError(`${what}: \`operation\` names a relayed call, and this write client has no relay. A transaction its wallet sends is not recorded under a name, so a repeated call would send it again. Nothing was signed or sent`)
    }
    return undefined
  }
  const stepOf = (of: Named, step: string): Named => of && {...of, step}
  async function relayForward(to: Address, data: Hex, label: string, of: Named, more: {journal?: () => Promise<void>; context?: Record<string, string>} = {}): Promise<RelayReceipt> {
    if (!relay || !of) throw new Error('relayForward: no relay configured')
    lastRelay = await forwardSubmitter(relay).submit(to, data, {...of, label, ...more})
    relayed.set(lastRelay.txHash, lastRelay)
    return lastRelay
  }
  /** Where a named call stands; a call without a relay has nothing to ask. */
  async function standingOf(to: Address, data: Hex, of: Named): Promise<RelayCallStanding> {
    return relay && of ? forwardSubmitter(relay).standing(to, data, of) : {state: 'free'}
  }
  /** What the store holds for one part of a named operation, without asking the chain. */
  async function callRecord(of: Named): Promise<RelayCallRecord | undefined> {
    return relay && of ? inStoreTime(async run => relayCallRecord(await readRelayRecord(relay.store, relayOperationKey(chain.id, account.address, of), run), of)) : undefined
  }
  /** Save which call a name stands for, before anything is signed for it. */
  async function bindName(of: Named, to: Address, data: Hex): Promise<void> {
    if (!relay || !of) return
    const key = relayOperationKey(chain.id, account.address, of)
    await inRelayName(key, () => inStoreTime(async run => {
      const read = await readRelayRecord(relay.store, key, run)
      assertRecordedCall(read, of, {to, data})
      if (!isRelayNameFree(read)) return
      await claimRelayName(relay.store, key, read, of, run)
      await keepRelayRecord(relay.store, key, {schemaVersion: 1, kind: 'intent', ...of, to, data}, run)
    }))
  }
  /** The store is the application's: one that never answers must not hold a call, or the owner's queue, for good. */
  async function inStoreTime<T>(work: (run: <R>(step: () => Promise<R>) => Promise<R>) => Promise<T>): Promise<T> {
    const limit = scope(relay?.timeoutMs ?? STORE_READ_MS)
    return work(step => limit.run(step))
      .catch((e: unknown) => { throw limit.signal.aborted ? new Error('the relay store did not answer within the relay limit') : e })
      .finally(() => limit.close())
  }
  /**
   * Wait for a step. A relayed one was verified on the chain before its receipt was returned, and
   * is not read again: the result of a named operation does not depend on the node still having it.
   */
  async function confirmed(client: PublicClient, hash: Hex, what: string): Promise<void> {
    const verified = relayed.get(hash)
    relayed.delete(hash)
    if (verified?.blockNumber === undefined) await receiptOf(client, hash, what)
    // Reads after this must not use a followed tip from before the transaction.
    else headFollowerOf(client)?.noteMinedBlock(BigInt(verified.blockNumber))
  }
  let rawRelay: ReturnType<typeof createRawRelaySubmitter> | undefined
  let rawChain: ReturnType<typeof createTasraChainClient> | undefined
  const permitReader = () => rawChain ??= createTasraChainClient({rpcUrl: cfg.rpcUrl, addresses: cfg.addresses, chainId: chain.id})
  // The permits being relayed, by the calldata that carries them, each stored with its request; the
  // last record this write client stored; a record found stored and still undecided; and the id of
  // the last record read as decided.
  const signing = new Map<string, {permit: SignedPermit; operation?: string}>()
  let lastStored: RelayPermitRecord | undefined
  let found: RelayPermitRecord | undefined
  let decided: Hex | undefined
  /**
   * Settle the stored record of this owner's last permit on `token` from the chain, before anything
   * is read for a new one and before the wallet is asked. Executed or void: go on. Undecided: the
   * call ends in `RelayRawOutcomeUnknownError` with nothing signed. The record is checked first; one
   * for another owner, token or chain, or one that does not carry its own permit, is refused.
   */
  async function settleStoredPermit(what: string, token: Address): Promise<void> {
    if (!relay || !raw) return
    try {
      const stored = await inStoreTime(run => readRelayRecord(relay.store, relayPermitKey(chain.id, token, account.address), run, cfg.relay!.store))
      const record = stored as RelayPermitRecord | undefined
      if (record === undefined) return
      // Decided once is decided: a spent nonce and a passed deadline do not come back.
      if (decided !== undefined && record.attempt?.id === decided) return
      const read = await settlePermitRecord(permitReader(), record, {token, owner: account.address}, PERMIT_SETTLE_MS, relay.finality ?? 'latest')
      if (read.state === 'undecided') {
        found = record
        throw new RelayRawOutcomeUnknownError(record.attempt, 'A stored permit of this owner can still run')
      }
      decided = record.attempt.id
      if (found?.attempt.id === decided) found = undefined
    } catch (e) {
      // A typed error says what it is; anything else that was thrown is passed on as it came.
      if (!(e instanceof Error && e.name === 'Error')) throw e
      throw new TasraError(`${what}: the stored permit record could not be settled (${e.message}); nothing was signed or sent`, {cause: e})
    }
  }
  /**
   * One allowance-then-spend at a time for this owner and `spender` on `token`, across the write
   * clients of this process: the approve or permit and the call that spends it never interleave
   * with another approve or permit for the same spender. With relayed permits the section also
   * holds the owner's own queue (every spender shares the owner's permit nonce), and the stored
   * record of the last permit is settled before anything else.
   */
  function spending<T>(what: string, token: Address, spender: Address, work: () => Promise<T>): Promise<T> {
    const ownerKey = `${chain.id}|${token}|${account.address}`.toLowerCase()
    return oneAtATime(`${ownerKey}|${spender.toLowerCase()}`, () => raw
      ? oneAtATime(ownerKey, async () => { await settleStoredPermit(what, token); return work() })
      : work())
  }
  /**
   * The allowance one spending call needs, and the transaction that gave it. Call it inside
   * `spending`, with the named forwarded call that will spend the allowance.
   *
   * With a relay the call is first asked where it stands, with nothing signed. A call that cannot go
   * on (its own signed request is undecided, or another request of the signer can still run) ends
   * there with that error: no permit is signed and no approve is sent for a call that cannot follow
   * it, and none can overwrite an allowance an undecided call still has to spend. A call that already
   * executed, or whose signed request goes out again, has its allowance: nothing is signed, and its
   * record names the transaction.
   *
   * A call that is free gets its allowance: with relayed permits an allowance that already covers
   * the amount is used and no permit is signed; otherwise a permit is relayed, or without
   * `relay.raw` the wallet approves. `mustName` says that the caller returns the transaction: an
   * allowance whose transaction the token's log does not show is then set again.
   */
  async function allowanceFor(what: string, token: Address, spender: Address, amount: bigint,
    options: {mustName: boolean; call: {to: Address; data: Hex; of: Named}; signal?: AbortSignal; free?: () => Promise<void>}): Promise<Hex | undefined> {
    const {call, mustName} = options, standing = await standingOf(call.to, call.data, call.of)
    if (standing.state !== 'free') return approvalOf(what, standing, mustName)
    // What only a call that is still to run must satisfy.
    await options.free?.()
    if (raw || !mustName) {
      const allowance = await pub.readContract({address: token, abi: tasraTokenAbi, functionName: 'allowance', args: [account.address, spender]})
      if (allowance >= amount) {
        const tx = mustName ? await allowanceTransaction(permitReader(), {token, owner: account.address, spender}, amount, await pub.getBlockNumber({cacheTime: 0})) : undefined
        if (tx !== undefined || !mustName) return tx
      }
    }
    options.signal?.throwIfAborted()
    if (raw) return relayPermit(what, token, spender, amount, call.of?.operation, options.signal)
    const approveTx = await wallet.writeContract({address: token, abi: tasraTokenAbi, functionName: 'approve', args: [spender, amount]})
    await confirmed(pub, approveTx, 'approve')
    return approveTx
  }
  /** The transaction that gave the allowance of a request already signed, as its record names it. */
  function approvalOf(what: string, standing: Exclude<RelayCallStanding, {state: 'free'}>, mustName: boolean): Hex | undefined {
    const tx = standing.context?.[APPROVAL]
    if (tx === undefined && mustName) throw new TasraError(`${what}: this operation was signed outside this write client, so the transaction of its allowance is not recorded${standing.state === 'executed' ? `; it already executed in ${standing.receipt.txHash}` : ''}. Nothing was signed or sent`)
    return tx as Hex | undefined
  }
  const approvedIn = (tx: Hex | undefined): Record<string, string> | undefined => tx === undefined ? undefined : {[APPROVAL]: tx}
  /**
   * Give `spender` an allowance of exactly `value` by a signed permit sent through the relayer's raw
   * route, and return the transaction in which the token logged it. The wallet sends nothing. Any
   * failure fails the caller: a direct approve is never sent in its place. Call it inside
   * `spending`: the owner's queue and the settled record are what keep two permits apart.
   */
  async function relayPermit(what: string, token: Address, spender: Address, value: bigint, operation?: string, signal?: AbortSignal): Promise<Hex> {
    if (!relay || !raw) throw new Error('relayPermit: no raw relay configured')
    const reader = permitReader()
    rawRelay ??= createRawRelaySubmitter(reader, {
      approvals: relay.approvals, transport: relay.transport,
      // The record: the signed request with the permit it carries, durable before any relayer receives it.
      persistAttempt: async attempt => {
        const {permit, operation} = signing.get(attempt.request.data.toLowerCase()) ?? {}
        if (!permit) throw new Error('relayPermit: the request carries no permit that is being relayed')
        const record = {attempt, permit}
        await inStoreTime(run => keepRelayRecord({load: key => relay.store.load(key), save: (key, kept) => relay.store.saveFor(operation, key, kept)}, relayPermitKey(chain.id, permit.token, account.address), record, run, cfg.relay!.store))
        lastStored = record
      },
      ...(raw.sponsorship !== undefined ? {sponsorship: raw.sponsorship} : {}), ...(relay.session !== undefined ? {session: relay.session} : {}),
      ...(relay.pollMs !== undefined ? {pollMs: relay.pollMs} : {}), ...(relay.timeoutMs !== undefined ? {timeoutMs: relay.timeoutMs} : {}),
      ...(relay.maxAttempts !== undefined ? {maxAttempts: relay.maxAttempts} : {}), ...(relay.attemptMs !== undefined ? {attemptMs: relay.attemptMs} : {}),
      ...(relay.busyRetries !== undefined ? {busyRetries: relay.busyRetries} : {}), ...(relay.signTimeoutMs !== undefined ? {signTimeoutMs: relay.signTimeoutMs} : {}),
      ...(relay.signer !== undefined ? {signer: relay.signer} : {}), ...(relay.finality !== undefined ? {finality: relay.finality} : {}),
    }, wallet)
    const submitter = rawRelay
    try {
      signal?.throwIfAborted()
      // A permit this write client left undecided holds its submitter as well. The stored record was
      // settled a moment ago; when the store no longer has it, the chain is asked here.
      const held = submitter.pendingAttempt()
      if (held && lastStored?.attempt.id === held.id) await submitter.reconcile(permitOutcomeProof(reader, lastStored.permit))
      // Everything that can fail without sending comes before the wallet is asked for the permit.
      await submitter.ready()
      const head = await pub.getBlock({blockTag: 'latest'})
      // The token compares the deadline with block time; an idle chain's clock is behind and a test chain's can be ahead.
      const extension = relay.signTimeoutMs === undefined ? 0 : 2 * Math.ceil(relay.signTimeoutMs / 1000)
      const deadline = Math.max(Number(head.timestamp), Math.floor(Date.now() / 1000)) + PERMIT_LIFETIME_SECS + extension
      signal?.throwIfAborted()
      // The permit signature has a limit of its own: the signing limit when one is set, else the permit's
      // lifetime (signed after its deadline it could never run). A prompt nobody answers would otherwise
      // hold every later permit of this owner in this process.
      const lapse = new AbortController()
      const limit = setTimeout(() => lapse.abort(new Error('The wallet did not sign the permit within its limit')),
        Math.min(relay.signTimeoutMs ?? Math.max(1, deadline * 1000 - Date.now()), 2_147_483_647))
      ;(limit as {unref?: () => void}).unref?.()
      const call = await signPermitRelayCall(reader, wallet, {token, spender, value, deadline, label: 'permit',
        ...(relay.signer !== undefined ? {signer: relay.signer} : {}), signal: signal ? anySignal([signal, lapse.signal]) : lapse.signal})
        .finally(() => clearTimeout(limit))
      const carried = call.data.toLowerCase()
      signing.set(carried, {permit: call.permit, ...(operation !== undefined ? {operation} : {})})
      const receipt = await submitter.submit(call).finally(() => signing.delete(carried))
      decided = receipt.id
      // The relayer's transaction when the chain shows it carrying this permit to the token, else the one the
      // token's own log names: a signed permit takes effect whoever submits it, through whatever contract.
      const tx = receipt.txHash ?? await permitTransaction(reader, call.permit, head.number, BigInt(receipt.blockNumber))
      if (tx === undefined) {
        throw new TasraError(`${what}: the allowance for ${spender} is the permitted amount, but the token's log of its approval was not found in the blocks since the permit was signed; ` +
          'call again', {retryable: true})
      }
      return tx
    } catch (e) {
      // The caller's own cancellation and a typed error say what they are; a plain error is told apart from the call it interrupted.
      if (signal?.aborted || !(e instanceof Error) || e.name !== 'Error' || e instanceof RelayRawOutcomeUnknownError) throw e
      throw new TasraError(`${what}: the TSRA permit for ${spender} was not relayed (${e.message}); no approve transaction was sent in its place`, {cause: e})
    }
  }
  /** Read the outcome of the permit that is pending here, or of the one found stored and undecided; a decided one releases its holder. */
  async function reconcileRawRelay(): Promise<RelayRawOutcome | undefined> {
    const held = rawRelay?.pendingAttempt()
    const record = held && lastStored?.attempt.id === held.id ? lastStored : found
    if (!relay || !record) return undefined
    const read = await settlePermitRecord(permitReader(), record, {token: record.permit.token, owner: account.address}, PERMIT_SETTLE_MS, relay.finality ?? 'latest')
    if (read.state !== 'undecided') {
      decided = record.attempt.id
      if (found?.attempt.id === decided) found = undefined
      if (held?.id === decided) await rawRelay?.reconcile(() => Promise.resolve(read))
    }
    return read
  }
  /**
   * One door for every sender-bound write: the relayer when configured, else the local key. A
   * `journal` records the step before it is signed; with the relayer it runs once the signer is
   * known to be free, so a call refused for another request leaves no step behind.
   */
  async function sendCall(address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[], label: string, of: Named,
    more: {journal?: () => Promise<void>; context?: Record<string, string>} = {}): Promise<Hex> {
    const call = {abi, functionName, args} as unknown as Parameters<typeof encodeFunctionData>[0]
    if (relay) return (await relayForward(address, encodeFunctionData(call), label, of, more)).txHash
    await more.journal?.()
    return wallet.writeContract({address, ...call} as unknown as Parameters<typeof wallet.writeContract>[0])
  }

  const supplied = cfg.wallet
  let wallet: WalletClient<Transport, Chain, Account>
  let account: Account
  if (supplied) {
    if (!supplied.account) {
      throw new Error(
        'createTasraWriteClient: the supplied `wallet` has no account bound — ' +
          'pass a client from wagmi getWalletClient() or createWalletClient({account, chain, transport})',
      )
    }
    wallet = supplied
    account = supplied.account
  } else {
    if (!cfg.privateKey) {
      throw new Error('createTasraWriteClient: pass either `privateKey` or `wallet`')
    }
    account = privateKeyToAccount(cfg.privateKey)
    wallet = createWalletClient({account, chain, transport: http(cfg.rpcUrl)})
  }

  // A dev/test RPC (besu/anvil) under load can transiently return a STALE nonce for
  // getTransactionCount - e.g. 0 for an account already at 64 - and viem then builds
  // a tx with that nonce, which the node rejects with "nonce too low". This is safe
  // to retry: the tx was rejected BEFORE entering the mempool (no double-submit
  // risk), and since no nonceManager is attached, each retry re-derives the nonce
  // fresh, so a re-run a moment later clears the glitch. Bounded + backoff; only
  // nonce-too-low retries - every other error throws immediately.
  //
  // local-KEY PATH only. Two reasons a supplied wallet must not get this:
  //   1. A browser wallet manages its own nonce, so a retry would re-enter the
  //      signing flow and surface as a SECOND signature prompt for one action -
  //      which reads to the user as a double-spend attempt.
  //   2. It monkey-patches the client, and that client belongs to the caller.
  if (!supplied) {
    const NONCE_TOO_LOW = /nonce too low|nonce provided for the transaction is lower/i
    const withNonceRetry = async <T>(op: () => Promise<T>): Promise<T> => {
      let lastErr: unknown
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          return await op()
        } catch (e) {
          lastErr = e
          if (!NONCE_TOO_LOW.test(String((e as {message?: string})?.message ?? e))) throw e
          await new Promise(r => setTimeout(r, 250 * (attempt + 1)))
        }
      }
      throw lastErr
    }
    const _writeContract = wallet.writeContract.bind(wallet)
    wallet.writeContract = ((args: Parameters<typeof wallet.writeContract>[0]) =>
      withNonceRetry(() => _writeContract(args))) as typeof wallet.writeContract
    const _sendTransaction = wallet.sendTransaction.bind(wallet)
    wallet.sendTransaction = ((args: Parameters<typeof wallet.sendTransaction>[0]) =>
      withNonceRetry(() => _sendTransaction(args))) as typeof wallet.sendTransaction
  }


  /**
   * The contract's own policy preconditions, checked BEFORE signing.
   *
   * Shared by every path that writes a policy so they reject identically. Failing
   * here costs nothing; discovering it as a revert costs the creation on the
   * atomic paths, and on the legacy path costs the slot its amendability forever.
   */
  async function validateRulePolicy(policy: RulePolicyArgs): Promise<Address> {
    const guardian = policy.guardian ?? ZERO_ADDRESS
    if (guardian.toLowerCase() === policy.admin.toLowerCase()) {
      throw new Error('rule policy: guardian must differ from admin')
    }
    if (guardian === ZERO_ADDRESS) {
      // READ the floor from the contract; never hardcode it. `MIN_RULE_TIMELOCK` is a
      // public constant, so duplicating it here would be a second source of truth that
      // drifts silently the day the contract changes - and it would drift in the
      // dangerous direction, accepting a policy the chain then rejects.
      const min = (await pub.readContract({
        address: requireAddress(addr, 'KeyRegistry'),
        abi: keyRegistryAbi,
        functionName: 'MIN_RULE_TIMELOCK',
      })) as number | bigint
      if (BigInt(policy.timelockSecs) < BigInt(min)) {
        throw new Error(
          `rule policy: a slot with no guardian needs a timelock of at least ${String(min)}s ` +
            `(MIN_RULE_TIMELOCK), got ${policy.timelockSecs}s`,
        )
      }
    }
    return guardian
  }

  /** The `RulePolicy` tuple the contract expects; all-zero means "immutable". */
  async function policyTuple(
    policy: RulePolicyArgs | undefined,
  ): Promise<{admin: Address; guardian: Address; timelock: number}> {
    if (!policy) return {admin: ZERO_ADDRESS, guardian: ZERO_ADDRESS, timelock: 0}
    const guardian = await validateRulePolicy(policy)
    return {admin: policy.admin, guardian, timelock: policy.timelockSecs}
  }

  /**
   * A one-shot creation reverts `CommitRevealRequired()` when the registry has `requireCommitReveal`
   * set, which every production genesis does. The remedy is a different call rather than a different
   * argument, so name it here: the raw revert says nothing about `createSlotCommitReveal`.
   */
  function rethrowCommitRevealRequired(e: unknown): never {
    const named = describeRevert(e) ?? ''
    if (`${named} ${String((e as Error | undefined)?.message ?? '')}`.includes('CommitRevealRequired')) {
      throw new Error(
        'createSlot: this deployment requires commit-reveal creation (KeyRegistry.requireCommitReveal is set) — ' +
          'use createSlotCommitReveal(), which commits the parameters and reveals once the beacon has advanced',
        {cause: e},
      )
    }
    throw e
  }

  /**
   * Resolve keeper-selection tags, rejecting BOTH ways a draw can be unseatable: an unfiltered
   * draw on a deployment whose active set holds non-keeper roles, and a FILTERED draw asking for
   * more of a tag than the active set carries.
   */
  const drawTags = (tags: string[] | undefined): Hex[] => (tags ?? ['keykeeper']).map(t => keccak256(toHex(t)))
  async function assertDrawable(tags: string[] | undefined, n: number): Promise<void> {
    const chosen = tags ?? ['keykeeper']
    // The candidate count KeyRegistry judges a shortfall on: the candidate-array length for these
    // tags. ONE read, no per-operator loop - the same cost at 15 operators or 10,000 - and it does
    // not depend on the draw seed, so this never has to guess which committee the real draw picks.
    // ⚠ Returns null rather than trusting the decode: the caller compares it against n with a
    //   BigInt comparison, and `undefined < 5n` is a TypeError, not false — so a probe that comes
    //   back in any other shape would crash a create instead of quietly declining to judge it.
    const candidatesFor = async (tagHashes: Hex[]): Promise<bigint | null> => {
      const keyRegistry = requireAddress(addr, 'KeyRegistry')
      const nodeRegistry =
        addr.NodeRegistry ??
        await pub.readContract({address: keyRegistry, abi: keyRegistryAbi, functionName: 'nodeRegistry'})
      // Read back through `unknown`: the abi TYPES this as a 3-tuple, and that type is exactly what
      // must not be trusted here — the value arrives from an RPC (or, in the unit fixtures, a mock).
      const probe: unknown = await pub.readContract({
        address: nodeRegistry,
        abi: nodeRegistryAbi,
        functionName: 'drawActive',
        // minStake 0: this counts TAG MEMBERSHIP, not who could be drawn today. Folding stake
        // in would turn a funding problem into a message about tags.
        args: [tagHashes, 0n, 1, `0x${'00'.repeat(32)}`],
      })
      const candidates = Array.isArray(probe) ? (probe[1] as unknown) : undefined
      return typeof candidates === 'bigint' ? candidates : null
    }
    if (chosen.length > 0) {
      const hashes = chosen.map(t => keccak256(toHex(t)))
      // ⚠⚠ THE TAGGED PATH USED TO RETURN HERE WITHOUT LOOKING AT THE POOL AT ALL, and it is the
      //    DEFAULT path, so the commonest create had no pre-send check while the rare untagged one
      //    did. Measured 2026-09-29: a caller sized n from the keepers answering HTTP, one of the
      //    five was unbonding, and `revealKeySlot` reverted `InsufficientFilteredPool(4, 5)`.
      // ⚠ BEST EFFORT, DELIBERATELY: a guard that exists to improve a message must never become a
      //   new way to fail. If the pool cannot be read - no NodeRegistry in the book and a
      //   KeyRegistry that will not answer, an RPC hiccup - we send anyway and let the chain stay
      //   the authority. The untagged branch below keeps propagating, because there the read IS
      //   the safety judgement rather than a diagnostic.
      const candidates = await candidatesFor(hashes).catch(() => null)
      if (candidates !== null && filteredDrawCannotSeat(candidates, n)) {
        const named = chosen.map(t => `"${t}"`).join(' + ')
        throw new Error(
          `createSlot: this deployment has ${candidates} ACTIVE operator(s) carrying ${named}, ` +
            `but the slot asks for n=${n}, so the filtered draw cannot be seated and the chain ` +
            `would revert InsufficientFilteredPool(${candidates}, ${n}).\n` +
            'Refused before sending because the mistake is not recoverable: with commit-reveal the ' +
            'commit is already paid for and the shortfall surfaces only at the REVEAL.\n' +
            '⚠ A keeper answering HTTP is not necessarily ACTIVE here: unbonding, retired and ' +
            'slashed-to-deactivate operators keep serving while the registry excludes them from ' +
            'every draw. Size n from this count, not from how many endpoints respond.',
        )
      }
      return
    }
    const keyRegistry = requireAddress(addr, 'KeyRegistry')
    const nodeRegistry =
      addr.NodeRegistry ??
      (await pub.readContract({address: keyRegistry, abi: keyRegistryAbi, functionName: 'nodeRegistry'}))
    const active = (await pub.readContract({
      address: nodeRegistry, abi: nodeRegistryAbi, functionName: 'activeCount',
    }))
    const tagged = await candidatesFor([keccak256(toHex('keykeeper'))])
    // Unreadable here is NOT best-effort: on this branch the count IS the safety judgement, so
    // declining to judge means declining to send. (Before the shared helper existed this path
    // reached `undefined > 0n` and died as a TypeError naming nothing.)
    if (tagged === null) throw new Error('createSlot: cannot read the keeper-tagged operator count, so an untagged draw cannot be cleared as safe')
    if (untaggedDrawSeatsNonKeepers(active, tagged)) {
      throw new Error(
        `createSlot: this deployment has ${active} active operators but only ${tagged} carry the ` +
          '`keykeeper` tag, so a draw with no tags can seat an accountant or a verifier — neither ' +
          'of which serves a key slot. Drop `tags: []` (the default is ["keykeeper"]).\n' +
          'Refused before sending because the mistake is not recoverable: the slot would be ' +
          'created and paid for, and its DKG would never run.',
      )
    }
  }

  type CreationIds = {slotId: Hex; salt: Hex; ruleSalt: Hex}
  /**
   * The ids of a creation: the caller's own, and fresh random ones for the rest. A named creation
   * saves them before anything of it is signed, and gets the same ones back on every retry: with new
   * ones it would pay for a second slot, and the first one's `ruleSalt` would be lost.
   */
  async function creationIds(what: string, args: CreateSlotArgs | CreateSlotFromPolicyArgs, rule: string, of: Named): Promise<CreationIds> {
    const fresh = (): CreationIds => ({slotId: args.slotId ?? random32(), salt: args.salt ?? random32(), ruleSalt: args.ruleSalt ?? random32()})
    if (!relay || !of) return fresh()
    const key = relayOperationKey(chain.id, account.address, of), policy = args.rulePolicy
    const digest = keccak256(toHex(JSON.stringify([rule, args.k, args.n, modeIndex(args.mode), authTypeIndex(args.authType, args.mode), drawTags(args.tags), !!args.exportable,
      policy ? [policy.admin.toLowerCase(), (policy.guardian ?? ZERO_ADDRESS).toLowerCase(), Number(policy.timelockSecs)] : null])))
    return inRelayName(key, () => inStoreTime(async run => {
      const read = await readRelayRecord(relay.store, key, run), saved = relayCreationRecord(read, of, what, digest, args)
      if (saved) return {slotId: saved.slotId, salt: saved.salt, ruleSalt: saved.ruleSalt}
      await claimRelayName(relay.store, key, read, of, run)
      const ids = fresh()
      await keepRelayRecord(relay.store, key, {schemaVersion: 1, kind: 'creation', ...of, method: what, ...ids, args: digest}, run)
      return ids
    }))
  }
  /** Self-sign createKeySlotFiltered. Returns the slot id once the tx is mined. */
  async function createSlot(args: (CreateSlotArgs | CreateSlotFromPolicyArgs) & RelayedWriteOptions): Promise<{slotId: Hex; txHash: Hex; ruleSalt: Hex; rule: string; relay?: RelayReceipt}> {
    const of = named('createSlot', args)
    const rule = await creationRule(args, 'createSlot')
    const {slotId, salt, ruleSalt} = await creationIds('createSlot', args, rule, of), create = stepOf(of, 'create')
    // Named `…Hash` only because `ruleCommitment` is the function that derives it;
    // this is the SALTED value the contract stores as `KeySlot.ruleCommitment`.
    const ruleCommitmentHash = ruleCommitment(ruleSalt, rule)
    const mode = modeIndex(args.mode)
    const auth = authTypeIndex(args.authType, args.mode)
    const tags = drawTags(args.tags)
    // The `…WithPolicy` entry point is used only when there is a policy: a slot with
    // no amendment authority is created through the original function, so the common
    // path keeps its long-standing, widely-verified call shape.
    if (args.exportable && args.rulePolicy) {
      throw new Error(
        'createSlot: `exportable` and `rulePolicy` cannot be combined — there is no single ' +
          'entry point for both. Create an exportable slot without an amendment policy.',
      )
    }
    const keyRegistry = requireAddress(addr, 'KeyRegistry')
    const policy = args.rulePolicy ? await policyTuple(args.rulePolicy) : undefined
    const entry = args.exportable ? 'createKeySlotFilteredExportable' : policy ? 'createKeySlotFilteredWithPolicy' : 'createKeySlotFiltered'
    const values = [slotId, ruleCommitmentHash, args.k, args.n, mode, auth, salt, tags, ...(policy ? [policy] : [])]
    // The pool is judged whenever the call is still to be signed, also when an earlier request of it never ran.
    if (await isUnsigned(keyRegistry, encodeFunctionData({abi: keyRegistryAbi, functionName: entry, args: values} as unknown as Parameters<typeof encodeFunctionData>[0]), create)) await assertDrawable(args.tags, args.n)
    const txHash = await sendCall(keyRegistry, keyRegistryAbi, entry, values, entry, create).catch(rethrowCommitRevealRequired)
    await confirmed(pub, txHash, 'createKeySlotFiltered')
    // ruleSalt is returned because it exists NOWHERE else: without it the rule
    // can never be provisioned to a keeper.
    return {slotId, txHash, ruleSalt, rule, relay: lastRelay?.txHash === txHash ? lastRelay : undefined}
  }

  /**
   * Grinding-resistant slot creation - the production default:
   * commit the params, obtain an accountant seed for the commitment, then reveal+create in the
   * next transaction. There is NO beacon-epoch wait: without a seed it throws
   * {@link SlotSeedUnavailableError}, which says whether a commitment was sent and how to resume.
   * A beacon-epoch commitment made by an older SDK is reconciled by an explicit resume
   * (`recovery.commitTx`), which checks its target epoch once ({@link SlotRevealNotYetError}).
   */
  async function createSlotCommitReveal(
    args: (CreateSlotArgs | CreateSlotFromPolicyArgs) & CommitRevealOptions & RelayedWriteOptions,
  ): Promise<{slotId: Hex; commitTx: Hex; revealTx: Hex; targetEpoch: number; ruleSalt: Hex; rule: string; seeded: boolean; depositApproveTx?: Hex}> {
    const of = named('createSlotCommitReveal', args)
    args.signal?.throwIfAborted()
    // ⚠ The beacon-epoch path is gone. An untyped caller still passing `slotSeed: false` asked for
    //   the wait explicitly; refusing says so, where ignoring it would silently change the path.
    if ((args as {slotSeed?: unknown}).slotSeed === false) {
      throw new TasraError('createSlotCommitReveal: the beacon-epoch creation path was removed (it waited one to two beacon epochs); slots are created only with an accountant seed')
    }
    const seedRetryMs = args.slotSeedRetryMs ?? DEFAULT_SLOT_SEED_RETRY_MS
    const seedHedgeMs = args.slotSeedHedgeMs ?? DEFAULT_SLOT_SEED_HEDGE_MS
    if (args.exportable) throw new Error('Commit-reveal does not support raw-export slots')
    const rule = await creationRule(args, 'createSlotCommitReveal')
    const {slotId, salt, ruleSalt} = await creationIds('createSlotCommitReveal', args, rule, of)
    // What an earlier call of this name signed: its commit, and its reveal.
    const committing = stepOf(of, 'commit'), revealing = stepOf(of, 'reveal')
    const begun = await callRecord(committing), revealed = await callRecord(revealing)
    const ruleCommitmentHash = ruleCommitment(ruleSalt, rule)
    const mode = modeIndex(args.mode)
    // `auth` is not an input to `computeCommitment` - the commitment deliberately
    // does not cover it, so it is passed at the REVEAL only.
    const auth = authTypeIndex(args.authType, args.mode)
    const tags = drawTags(args.tags)
    // Application descriptors already pin KeyRegistry. Its configured beacon is
    // authoritative when the caller has no separate beacon address in its book.
    const beacon = addr.ThresholdRandomBeacon ?? await pub.readContract({
      address: requireAddress(addr, 'KeyRegistry'), abi: keyRegistryAbi, functionName: 'randomBeacon',
    })
    if (!beacon || beacon === '0x0000000000000000000000000000000000000000') throw new Error('KeyRegistry has no random beacon')
    // Validated UP FRONT, before the commit is signed. A policy the chain would
    // reject must not be discovered at the reveal, when the commit has already been paid for.
    const policy = args.rulePolicy ? await policyTuple(args.rulePolicy) : null

    const keyReg = requireAddress(addr, 'KeyRegistry')
    const commitmentFor = (s: Hex) => pub.readContract({
      address: keyReg,
      abi: keyRegistryAbi,
      functionName: 'computeCommitment',
      args: [slotId, ruleCommitmentHash, args.k, args.n, mode, s, tags, account.address],
    })
    const commitment = await commitmentFor(salt)
    // Where the commit of this name stands. One that never ran pays its deposit in this call, so everything that
    // protects the deposit is judged again for it; the pool of today does not decide one that ran or still can.
    const commitCall = (name: string): Hex => encodeFunctionData({abi: keyRegistryAbi, functionName: name, args: [commitment]} as unknown as Parameters<typeof encodeFunctionData>[0])
    // Signed by an earlier call of this name: the request says which entry point it went to.
    const signedCommit = begun && (decodeFunctionData({abi: keyRegistryAbi, data: begun.attempt.request.data}).functionName === 'commitKeySlotSeeded' ? 'commitKeySlotSeeded' : 'commitKeySlot')
    const committed: RelayCallStanding = signedCommit ? await standingOf(keyReg, commitCall(signedCommit), committing) : {state: 'free'}
    if (committed.state === 'free' && !args.recovery?.commitTx) await assertDrawable(args.tags, args.n)
    // Four words: `slotCommitsAbi` decodes both registry generations (see slotCommitsAbi.ts).
    const readCommit = async (c: Hex): Promise<readonly [bigint, bigint, string, boolean]> => await pub.readContract({address: keyReg, abi: slotCommitsAbi, functionName: 'slotCommits', args: [c]})
    const seedChain = () => createTasraChainClient({rpcUrl: cfg.rpcUrl, addresses: cfg.addresses, chainId: chain.id})

    const transact = async (step: 'commit' | 'reveal', name: string, values: readonly unknown[], seeded?: boolean, context?: Record<string, string>): Promise<Hex> => {
      args.signal?.throwIfAborted()
      const hash = await sendCall(keyReg, keyRegistryAbi, name, values, name, step === 'commit' ? committing : revealing, {...(context ? {context} : {}), journal: async () => {
        args.signal?.throwIfAborted()
        await args.recovery?.onTransaction({step, phase: 'submitting', seeded})
        args.signal?.throwIfAborted()
      }})
      await args.recovery?.onTransaction({step, phase: 'submitted', hash, seeded})
      return hash
    }

    // ⚠⚠ WHICH REVEAL THE COMMIT ADMITS IS FIXED AT COMMIT (ADR-0080: one commitment, one draw).
    //   Only `commitKeySlotSeeded` admits the accountant-seeded reveal; `commitKeySlot` binds the
    //   BEACON-EPOCH one, which this SDK no longer sends: its reveal waits one to two beacon epochs
    //   (`COMMIT_GAP = 2`; one to two HOURS at the production cadence) and its seed comes from the
    //   same accountant set, so it adds a wait and no liveness.
    // A registry from before reveal paths (four-word `slotCommits`) admits both reveals from
    //   `commitKeySlot` and has no `commitKeySlotSeeded`; it keeps that call and is seeded too.
    let accountantUrls = args.accountantUrls
    let commitPath: CommitPath
    if (args.recovery?.commitTx) {
      // The saved commit decides; the creation it belongs to is checked against slotCommits below.
      commitPath = await readCommitPath(pub, keyReg, commitment)
    } else if (signedCommit && committed.state !== 'free') {
      commitPath = signedCommit === 'commitKeySlotSeeded' ? 'seeded' : 'legacy'
    } else {
      let discovery: string | undefined
      const [urls, registry] = await Promise.all([
        accountantUrls ?? resolveAccountantUrls(seedChain()).catch((e: unknown) => {
          discovery = `accountant discovery failed: ${e instanceof Error ? e.message : String(e)}`
          return [] as string[]
        }),
        // Probed on this (not yet committed) commitment: a path-recording registry answers six
        // words for it, an older one four.
        readCommitPath(pub, keyReg, commitment),
      ])
      accountantUrls = urls
      // No accountant to ask means no seed, and no seed means no reveal: refuse BEFORE paying for
      // a commitment that could not be completed.
      if (!urls.length) {
        const failure: SlotSeedFailure = {rounds: 0, answers: [], reason: discovery ?? 'no accountant registered'}
        args.onSeedError?.(failure)
        throw new SlotSeedUnavailableError({slotId, committed: false, commitment, failure})
      }
      commitPath = registry === 'legacy' ? 'legacy' : 'seeded'
    }
    const seededCommit = commitPath === 'seeded'
    const commitName = seededCommit ? 'commitKeySlotSeeded' : 'commitKeySlot'
    const sendCommit = async (approveTx?: Hex): Promise<Hex> => {
      const tx = await transact('commit', commitName, [commitment], seededCommit, approvedIn(approveTx))
      await confirmed(pub, tx, commitName)
      return tx
    }
    let commitTx: Hex
    let depositApproveTx: Hex | undefined
    if (args.recovery?.commitTx) {
      // A saved commit already paid whatever deposit it owed: nothing is read or approved again.
      commitTx = args.recovery.commitTx
      await confirmed(pub, commitTx, commitName)
    } else {
      // AR-15: the commit pulls the deposit from the creator (`transferFrom(_msgSender(), ...)`), so
      // the creator's allowance to KeyRegistry must cover it first. The approve and the commit that
      // consumes it share one lock per (chain, token, owner, registry): `approve` SETS the allowance,
      // so two creations racing would otherwise both approve and the second commit would revert.
      // A commit that cannot go on now, because another request holds the signer, ends here.
      if (!signedCommit) await standingOf(keyReg, commitCall(commitName), committing)
      const deposit = committed.state === 'executed' ? 0n : await readSlotCreationDeposit(pub, keyReg)
      if (deposit === 0n) {
        // A commit that already executed has paid, and its record names the allowance it paid from.
        depositApproveTx = committed.state === 'free' ? undefined : approvalOf('createSlotCommitReveal', committed, false)
        commitTx = await sendCommit()
      } else {
        // The token the registry pulls, not the address book's: a stale book must not approve the wrong token.
        const nodes = await pub.readContract({address: keyReg, abi: keyRegistryAbi, functionName: 'nodeRegistry'})
        const token = await pub.readContract({address: nodes, abi: nodeRegistryAbi, functionName: 'token'})
        ;({commitTx, depositApproveTx} = await spending('createSlotCommitReveal', token, keyReg, async () => {
          const approveTx = await ensureCommitDeposit(token, keyReg, deposit, {to: keyReg, data: commitCall(commitName), of: committing}, args.signal)
          return {commitTx: await sendCommit(approveTx), depositApproveTx: approveTx}
        }))
      }
    }
    await args.recovery?.onTransaction({step: 'commit', phase: 'confirmed', hash: commitTx, seeded: seededCommit})

    // slotCommits -> (targetEpoch, expiryEpoch, creator, used).
    const commit = await readCommit(commitment)
    // Zeros are no commitment at all: this commit ran, so the node that answered has not seen its block yet. Calling
    // again is safe where the ids are kept. A commit the caller saved may also be another creation's: see below.
    if (commit[0] === 0n && (of || args.recovery) && !args.recovery?.commitTx) {
      throw new TasraError(`createSlotCommitReveal: the commitment of slot ${slotId} is paid, and this node does not show it yet; call again`, {retryable: true})
    }
    const targetEpoch = Number(commit[0])

    // An older SDK completed a seeded-path commitment it could not seed through a SECOND commitment
    // on the epoch path, with a salt DERIVED from the first. A resumed creation must find it rather
    // than leave it dangling; this SDK never makes one.
    const fallbackSalt = keccak256(concat([toHex('tasra/slot-create/epoch-fallback/v1'), salt]))
    let fallback: {commitment: Hex; commit: readonly [bigint, bigint, string, boolean]} | null = null
    if (seededCommit && args.recovery) {
      const c = await commitmentFor(fallbackSalt)
      const fc = await readCommit(c)
      if (fc[2].toLowerCase() === account.address.toLowerCase()) fallback = {commitment: c, commit: fc}
    }
    if (args.recovery) {
      if (commit[2].toLowerCase() !== account.address.toLowerCase() || commit[0] === 0n) throw new TasraError(`Saved creation does not match this creator and commitment${commit[0] === 0n ? ', or this node does not show its commit yet' : ''}`)
      const consumed = commit[3] || Boolean(fallback?.commit[3])
      if (args.recovery.revealTx) {
        await confirmed(pub, args.recovery.revealTx, 'revealKeySlot')
        const done = (await readCommit(commitment))[3] || (fallback ? (await readCommit(fallback.commitment))[3] : false)
        if (!done) throw new TasraError('Saved reveal did not consume this commitment')
        await args.recovery.onTransaction({step: 'reveal', phase: 'confirmed', hash: args.recovery.revealTx, seeded: args.recovery.seeded})
        return {slotId, commitTx, revealTx: args.recovery.revealTx, targetEpoch: Number((fallback?.commit ?? commit)[0]), ruleSalt, rule, seeded: args.recovery.seeded ?? false}
      }
      // A relayed reveal of this name consumed it: its record has the result.
      if (consumed && !revealed) throw new TasraError('Commitment already consumed; reconcile the reveal hash before continuing')
    }

    // RECOVERY OF AN EXISTING BEACON-EPOCH COMMITMENT (an older SDK's): one check, never a wait.
    //   Revealable now -> reveal once. Not yet -> SlotRevealNotYetError naming the epoch. Past its
    //   expiry -> SlotCommitmentExpiredError, as before.
    const epochCommit = fallback
      ? {commitment: fallback.commitment, commit: fallback.commit, salt: fallbackSalt}
      : commitPath === 'epoch' ? {commitment, commit, salt} : null
    if (epochCommit) {
      const target = Number(epochCommit.commit[0])
      const cur = Number(await pub.readContract({address: beacon, abi: thresholdRandomBeaconAbi, functionName: 'epoch'}))
      if (BigInt(cur) > epochCommit.commit[1]) throw new SlotCommitmentExpiredError(chain.id, keyReg, slotId, epochCommit.commitment, account.address, epochCommit.salt)
      if (cur < target) throw new SlotRevealNotYetError(slotId, epochCommit.commitment, target, cur, Number(epochCommit.commit[1]))
      // With a policy, the reveal PINS IT in the same transaction: as a follow-up call it is
      // unwinnable from a wallet that prompts, because the DKG starts the instant this lands.
      const revealTx = policy
        ? await transact('reveal', 'revealKeySlotWithPolicy', [slotId, ruleCommitmentHash, args.k, args.n, mode, auth, epochCommit.salt, tags, policy], false)
        : await transact('reveal', 'revealKeySlot', [slotId, ruleCommitmentHash, args.k, args.n, mode, auth, epochCommit.salt, tags], false)
      await confirmed(pub, revealTx, 'revealKeySlot')
      await args.recovery?.onTransaction({step: 'reveal', phase: 'confirmed', hash: revealTx, seeded: false})
      return {slotId, commitTx, revealTx, targetEpoch: target, ruleSalt, rule, seeded: false, ...(depositApproveTx ? {depositApproveTx} : {})}
    }

    // The reveal exactly as an earlier call of this name signed it. Its seed is in it, and an accountant is not asked
    // again for a commitment that may be used by now. The commitment does not cover the policy and the
    // authorization family, so they are compared here.
    const revealArgs = (signature: Hex): readonly unknown[] => [slotId, ruleCommitmentHash, args.k, args.n, mode, auth, salt, tags, signature, ...(policy ? [policy] : [])]
    const revealName = policy ? 'revealKeySlotWithSeedAndPolicy' : 'revealKeySlotWithSeed'
    let signature: Hex | undefined
    if (revealed) {
      const data = revealed.attempt.request.data, call = decodeFunctionData({abi: keyRegistryAbi, data})
      signature = (call.args as readonly unknown[] | undefined)?.[8] as Hex
      if (call.functionName !== revealName || encodeFunctionData({abi: keyRegistryAbi, functionName: revealName, args: revealArgs(signature)} as unknown as Parameters<typeof encodeFunctionData>[0]).toLowerCase() !== data.toLowerCase()) {
        throw new RelayOperationConflictError(of!.operation, 'already names a creation with another policy or authorization family')
      }
      if ((await standingOf(keyReg, data, revealing)).state !== 'free') {
        const revealTx = await transact('reveal', revealName, revealArgs(signature), true)
        await confirmed(pub, revealTx, revealName)
        await args.recovery?.onTransaction({step: 'reveal', phase: 'confirmed', hash: revealTx, seeded: true})
        return {slotId, commitTx, revealTx, targetEpoch, ruleSalt, rule, seeded: true, ...(depositApproveTx ? {depositApproveTx} : {})}
      }
    }

    // A RESUMED commitment may have outlived its reveal window (a fresh one was committed a moment
    // ago and cannot have): say so before asking for a seed the reveal could not use.
    if (args.recovery || committed.state !== 'free') {
      const cur = await pub.readContract({address: beacon, abi: thresholdRandomBeaconAbi, functionName: 'epoch'})
      if (BigInt(cur) > commit[1]) throw new SlotCommitmentExpiredError(chain.id, keyReg, slotId, commitment, account.address, salt)
    }

    // THE CREATION PATH: ask the accountant set to threshold-sign this commitment, and reveal at once.
    // The seed is deterministic (one commitment, one BLS signature, one committee), so asking several
    // accountants concurrently or again later can never yield a different draw.
    if (signature === undefined) {
      let seed: SlotSeed | null = null
      let failure: SlotSeedFailure | undefined
      try {
        seed = await requestSlotSeed(seedChain(), keyReg, commitment, {
          urls: accountantUrls,
          timeoutMs: args.slotSeedTimeoutMs,
          // The commit receipt is in; an accountant whose view is a block behind answers 404, and
          // one already leading another creator's round answers 503. Both clear in well under a
          // second; the window bounds the rest.
          retryForMs: seedRetryMs,
          hedgeMs: seedHedgeMs,
          signal: args.signal,
          onFailure: f => { failure = f },
        })
      } catch (e) {
        if (args.signal?.aborted) throw e
        failure = {rounds: 0, answers: [], reason: `seed request failed: ${e instanceof Error ? e.message : String(e)}`}
      }
      if (!seed) {
        const f = failure ?? {rounds: 0, answers: [], reason: 'no seed'}
        args.onSeedError?.(f)
        throw new SlotSeedUnavailableError({slotId, committed: true, commitment, commitTx, expiryEpoch: Number(commit[1]), failure: f})
      }
      args.onSeed?.(seed)
      signature = seed.signature
    }
    // A failed reveal is RETHROWN, never retried here: a relay submitter owns the retries of the one
    // request it signed, and a direct-wallet revert has left the commitment untouched, so resuming
    // the same creation (recovery.commitTx) asks for the same seed and reveals again.
    const seededTx = await transact('reveal', revealName, revealArgs(signature), true)
    await confirmed(pub, seededTx, 'revealKeySlotWithSeed')
    await args.recovery?.onTransaction({step: 'reveal', phase: 'confirmed', hash: seededTx, seeded: true})
    return {slotId, commitTx, revealTx: seededTx, targetEpoch, ruleSalt, rule, seeded: true, ...(depositApproveTx ? {depositApproveTx} : {})}
  }

  /**
   * AR-15: make the creator's allowance to KeyRegistry cover the commit deposit. Refuses, before
   * sending anything, when the balance cannot pay it. The allowance is never set by a forwarded
   * approve: TasraToken is not ERC-2771-aware, so that would set the FORWARDER's allowance. With
   * `relay.raw` it is set by a permit the creator signs and the relayer submits on its raw route,
   * and the wallet sends nothing; without it the approve goes out under the creator's own key.
   */
  async function ensureCommitDeposit(token: Address, keyReg: Address, deposit: bigint, call: {to: Address; data: Hex; of: Named}, signal?: AbortSignal): Promise<Hex | undefined> {
    // A commit whose signed request is undecided has its allowance: the balance is asked only of a commit that is still to run.
    return allowanceFor('createSlotCommitReveal', token, keyReg, deposit, {mustName: false, call, signal, free: async () => {
      const balance = await pub.readContract({address: token, abi: tasraTokenAbi, functionName: 'balanceOf', args: [account.address]})
      if (balance < deposit) throw new SlotCreationDepositError(deposit, balance, account.address, token)
    }})
  }

  /** Prepay a slot's metered usage: approve TSRA then Settlement.fund(slot, amount). */
  async function fundSlot(slotId: Hex, amount: bigint, options?: RelayedWriteOptions): Promise<{approveTx: Hex; fundTx: Hex; relay?: RelayReceipt}> {
    const of = named('fundSlot', options)
    const token = requireAddress(addr, 'TasraToken')
    const settlement = requireAddress(addr, 'Settlement')
    const {approveTx, tx, relay: receipt} = await spend('fundSlot', token, amount, {to: settlement, abi: settlementAbi, functionName: 'fund', args: [slotId, amount], of})
    return {approveTx, fundTx: tx, relay: receipt}
  }
  /** Give a contract the allowance one call of it needs, and make the call. An operation that already ran needs neither. */
  async function spend(what: string, token: Address, amount: bigint, call: {to: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[]; of: Named}): Promise<{approveTx: Hex; tx: Hex; relay?: RelayReceipt}> {
    const {to, functionName, args, of} = call
    const data = encodeFunctionData({abi: call.abi, functionName, args} as unknown as Parameters<typeof encodeFunctionData>[0])
    const made = async (approveTx: Hex) => {
      const receipt = relay ? await relayForward(to, data, functionName, of, {context: approvedIn(approveTx)}) : undefined
      const tx = receipt ? receipt.txHash : await sendCall(to, call.abi, functionName, args, functionName, undefined)
      await confirmed(pub, tx, functionName)
      return {approveTx, tx, ...(receipt ? {relay: receipt} : {})}
    }
    const standing = await standingOf(to, data, of)
    if (standing.state === 'executed') return made(approvalOf(what, standing, true)!)
    // From its allowance on, the name stands for this call: another amount under it must not find it free.
    const free = () => bindName(of, to, data)
    return spending(what, token, to, async () => made((await allowanceFor(what, token, to, amount, {mustName: true, call: {to, data, of}, free}))!))
  }

  /** Send native ETH (gas) - e.g. a funded key backing a faucet. */
  async function sendEth(to: Address, wei: bigint): Promise<Hex> {
    const h = await wallet.sendTransaction({to, value: wei})
    await confirmed(pub, h, 'sendEth')
    return h
  }

  /** Transfer TSRA - e.g. a faucet handing tokens to a fresh client. */
  async function transferTsra(to: Address, amount: bigint): Promise<Hex> {
    const h = await wallet.writeContract({address: requireAddress(addr, 'TasraToken'), abi: tasraTokenAbi, functionName: 'transfer', args: [to, amount]})
    await confirmed(pub, h, 'transfer')
    return h
  }

  /** EURC the curve prices in (the real Circle token, or the demo mock on a dev/test chain). */
  async function eurcBalance(a: Address): Promise<bigint> {
    return (await pub.readContract({address: requireAddress(addr, 'MockEurc'), abi: mockEurcAbi, functionName: 'balanceOf', args: [a]}))
  }
  /** Approve EURC to the bonding curve - an ERC-20 approve, always from the local key. */
  async function approveEurcForCurve(amount: bigint): Promise<Hex> {
    const h = await wallet.writeContract({address: requireAddress(addr, 'MockEurc'), abi: mockEurcAbi, functionName: 'approve', args: [requireAddress(addr, 'BondingCurve'), amount]})
    await confirmed(pub, h, 'approve')
    return h
  }
  /** DEV/TEST only: mint the demo MockEurc (permissionless faucet). Fails against real EURC. */
  async function mintMockEurc(to: Address, amount: bigint): Promise<Hex> {
    const actualChainId = await pub.getChainId()
    const token = requireAddress(addr, 'MockEurc')
    const profile = resolveNetworkProfile(networkNameForChain(actualChainId), {chainId: actualChainId, eurcAddress: token})
    assertEurcFaucetAllowed(profile, actualChainId, token)
    const h = await wallet.writeContract({address: requireAddress(addr, 'MockEurc'), abi: mockEurcAbi, functionName: 'mint', args: [to, amount]})
    await confirmed(pub, h, 'mint')
    return h
  }
  //  slot lifecycle (KeyRegistry; gated to the slot's creator/owner)
  /** Rotate a slot's key - re-DKG under a new epoch. A locked slot is refused before signing. */
  async function rotateKey(slotId: Hex, reason = '', opts: RotateKeyOptions = {}): Promise<Hex> {
    if (opts.expectedEpoch !== undefined) return rotateKeyAtEpoch(slotId, reason, opts.expectedEpoch)
    requireBytes32(slotId, 'slotId', 'rotateKey')
    await assertRotationAllowed(pub.readContract, requireAddress(addr, 'KeyRegistry'), slotId, 'rotateKey')
    const h = await wallet.writeContract({address: requireAddress(addr, 'KeyRegistry'), abi: keyRegistryAbi, functionName: 'rotateKey', args: [slotId, reason]})
    await confirmed(pub, h, 'rotateKey')
    return h
  }
  /**
   * `rotateKeyAtEpoch`: the rotation counts only while the slot is still at `expectedEpoch`. A
   * stale epoch is refused before signing when the read already shows it, and decoded from the
   * revert (estimation or receipt) when another rotation lands in between.
   */
  async function rotateKeyAtEpoch(slotId: Hex, reason: string, expectedEpoch: unknown): Promise<Hex> {
    const what = 'rotateKeyAtEpoch'
    requireBytes32(slotId, 'slotId', what)
    const expected = requireUint64(expectedEpoch, 'expectedEpoch', what)
    const keyRegistry = requireAddress(addr, 'KeyRegistry')
    await assertRotationAllowed(pub.readContract, keyRegistry, slotId, what)
    const slotEpoch = async () => (await pub.readContract({address: keyRegistry, abi: keyRegistryAbi, functionName: 'getKeySlot', args: [slotId]})).epoch
    const before = await slotEpoch()
    if (before !== expected) throw new StaleEpochError(slotId, expected, before)
    let h: Hex
    try {
      h = await wallet.writeContract({address: keyRegistry, abi: keyRegistryAbi, functionName: what, args: [slotId, expected, reason]})
    } catch (e) {
      const stale = staleEpochRevert(e)
      if (stale) throw new StaleEpochError(slotId, stale.submitted, stale.current, {cause: e})
      throw e
    }
    // Only a mined REVERT is classified by re-reading: on a receipt timeout the outcome is unknown,
    // and an epoch past `expected` could be this very rotation. Retry with the same expectedEpoch.
    const receipt = await pollTransactionReceipt(pub, h, {confirmations: 1, timeoutMs: WRITE_RECEIPT_TIMEOUT_MS})
    if (receipt.status !== 'success') {
      const reverted = new Error(`${what} REVERTED on chain (tx ${h}) — the call did not take effect`)
      const now = await slotEpoch()
      if (now !== expected) throw new StaleEpochError(slotId, expected, now, {txHash: h, cause: reverted})
      throw reverted
    }
    return h
  }
  /** Reshare a slot to a new operator set / threshold; a tECDSA roster is checked before signing. */
  async function reshareKey(slotId: Hex, newOperators: Address[], k: number, n: number, reason = ''): Promise<Hex> {
    requireBytes32(slotId, 'slotId', 'reshareKey')
    await checkReshareOnChain(pub.readContract, requireAddress(addr, 'KeyRegistry'), slotId, newOperators, k, n)
    const h = await wallet.writeContract({address: requireAddress(addr, 'KeyRegistry'), abi: keyRegistryAbi, functionName: 'reshareKey', args: [slotId, newOperators, k, n, reason]})
    await confirmed(pub, h, 'reshareKey')
    return h
  }
  /** Cancel a slot. Creator-only: forwarded when a relay is configured, like `renewSlot`. */
  async function cancelSlot(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex> {
    const of = named('cancelSlot', options)
    const h = await sendCall(requireAddress(addr, 'KeyRegistry'), keyRegistryAbi, 'cancelSlot', [slotId], 'cancelSlot', of)
    await confirmed(pub, h, 'cancelSlot')
    return h
  }
  /** Renew a slot's lease. `renew` is creator-only, so this must be signed by the slot's creator -
   *  routed through `sendCall` so it relays (ERC-2771 forward) when a relay is configured, exactly
   *  like `createSlot`. A direct `writeContract` here would sign with the local key, which is not
   *  the creator when the slot was created under a forwarded (`_msgSender()`) identity. */
  async function renewSlot(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex> {
    const of = named('renewSlot', options)
    const h = await sendCall(requireAddress(addr, 'KeyRegistry'), keyRegistryAbi, 'renew', [slotId], 'renew', of)
    await confirmed(pub, h, 'renew')
    return h
  }
  /** Set the slot's per-request verifier-committee policy: committee
   *  draw size + signing quorum. */
  async function setVerifierPolicy(slotId: Hex, committee: number, quorum: number, onTransaction?: (event: {phase: 'submitting' | 'submitted' | 'confirmed'; hash?: Hex}) => Promise<void>, options?: RelayedWriteOptions): Promise<Hex> {
    const of = named('setVerifierPolicy', options)
    const h = await sendCall(requireAddress(addr, 'KeyRegistry'), keyRegistryAbi, 'setVerifierPolicy', [slotId, committee, quorum], 'setVerifierPolicy', of,
      {journal: async () => { await onTransaction?.({phase: 'submitting'}) }})
    await onTransaction?.({phase: 'submitted', hash: h})
    await confirmed(pub, h, 'setVerifierPolicy')
    await onTransaction?.({phase: 'confirmed', hash: h})
    return h
  }

  /**
   * Pin amendment authority while the slot is fresh. Prefer passing rulePolicy at creation so key generation cannot win the race. The guardian must differ from the administrator, and omitting a guardian requires the contract minimum timelock.
   */
  async function setRulePolicy(slotId: Hex, policy: RulePolicyArgs, options?: RelayedWriteOptions): Promise<Hex> {
    const of = named('setRulePolicy', options)
    const keyReg = requireAddress(addr, 'KeyRegistry')
    const guardian = await validateRulePolicy(policy)
    const h = await sendCall(keyReg, keyRegistryAbi, 'setRulePolicy', [slotId, policy.admin, guardian, policy.timelockSecs], 'setRulePolicy', of)
    await confirmed(pub, h, 'setRulePolicy')
    return h
  }

  //  rule amendment (KeyRegistry.proposeRuleUpdate / endorse / veto / activate)
  // Every refusal below is raised BEFORE `sendCall`: a proposal no keeper will store never
  // activates, and on a slot without a guardian nobody can clear it.
  /** Propose a new rule as the slot's rule admin; checks every contract precondition first. */
  async function proposeRuleUpdate(a: ProposeRuleArgs, options?: RelayedWriteOptions): Promise<ProposeRuleResult> {
    const what = 'proposeRuleUpdate', of = named(what, options)
    requireBytes32(a.slotId, 'slotId', what)
    requireBytes32(a.ruleSalt, 'ruleSalt', what)
    const rule = await resolveAmendmentRule(a, what)
    const keyRegistry = requireAddress(addr, 'KeyRegistry')
    const commitment = ruleCommitment(a.ruleSalt, rule)
    const data = encodeFunctionData({abi: keyRegistryAbi, functionName: 'proposeRuleUpdate', args: [a.slotId, commitment]})
    if (await isUnsigned(keyRegistry, data, of)) {
      const state = await readAmendmentOnChain(pub.readContract, keyRegistry, a.slotId)
      if (sameAddress(state.admin, ZERO_ADDRESS)) throw immutableError(a.slotId)
      if (!sameAddress(account.address, state.admin)) {
        throw new RuleAmendmentError(
          'not-admin',
          a.slotId,
          `${what}: slot ${a.slotId} has rule admin ${state.admin}, but this client signs as ${account.address} ` +
            '(a relayed call is still signed by this account). Use a write client for the rule admin key',
        )
      }
      if (state.pending) throw pendingError(a.slotId, state)
      await amendmentPreflight(rule, state, a.slotId, what)
      if (commitment.toLowerCase() === state.ruleCommitment.toLowerCase()) {
        throw new RuleAmendmentError(
          'same-rule',
          a.slotId,
          `${what}: slot ${a.slotId} already enforces this rule (same salted commitment ${commitment}); nothing to amend`,
        )
      }
    }
    const txHash = await sendCall(keyRegistry, keyRegistryAbi, 'proposeRuleUpdate', [a.slotId, commitment], what, of)
    relayed.delete(txHash)
    const receipt = await receiptOf(pub, txHash, what)
    const proposed = parseEventLogs({abi: keyRegistryAbi, eventName: 'RuleUpdateProposed', logs: receipt.logs})
      .find(l => sameAddress(l.address, keyRegistry) && l.args.slotId.toLowerCase() === a.slotId.toLowerCase())
    if (!proposed) {
      throw new TasraError(`${what}: tx ${txHash} confirmed but carries no RuleUpdateProposed event for slot ${a.slotId}`)
    }
    return {
      slotId: a.slotId,
      txHash,
      version: Number(proposed.args.version),
      notBefore: Number(proposed.args.notBefore),
      ruleCommitment: commitment,
      ruleSalt: a.ruleSalt,
      rule,
      relay: lastRelay?.txHash === txHash ? lastRelay : undefined,
    }
  }

  /**
   * Whether a named call has no signed request yet. What the chain must show BEFORE a call is judged
   * only then: for a retry of one that ran, the chain shows its effect.
   */
  async function isUnsigned(to: Address, data: Hex, of: Named): Promise<boolean> { return (await standingOf(to, data, of)).state === 'free' }
  /** Endorse or veto the pending amendment as the slot's guardian. */
  async function guardianCall(slotId: Hex, functionName: 'endorseRuleUpdate' | 'vetoRuleUpdate', options?: RelayedWriteOptions): Promise<Hex> {
    const of = named(functionName, options)
    requireBytes32(slotId, 'slotId', functionName)
    const keyRegistry = requireAddress(addr, 'KeyRegistry')
    if (await isUnsigned(keyRegistry, encodeFunctionData({abi: keyRegistryAbi, functionName, args: [slotId]}), of)) {
      const state = await readAmendmentOnChain(pub.readContract, keyRegistry, slotId)
      if (sameAddress(state.guardian, ZERO_ADDRESS)) {
        throw new RuleAmendmentError('not-guardian', slotId, `${functionName}: slot ${slotId} has no rule guardian, so nobody can call it`, {hasGuardian: false})
      }
      if (!sameAddress(account.address, state.guardian)) {
        throw new RuleAmendmentError(
          'not-guardian',
          slotId,
          `${functionName}: slot ${slotId} has rule guardian ${state.guardian}, but this client signs as ${account.address}. ` +
            'Use a write client for the guardian key',
          {hasGuardian: true},
        )
      }
      if (!state.pending) {
        throw new RuleAmendmentError('no-pending', slotId, `${functionName}: slot ${slotId} has no pending rule amendment`)
      }
    }
    const h = await sendCall(keyRegistry, keyRegistryAbi, functionName, [slotId], functionName, of)
    await confirmed(pub, h, functionName)
    return h
  }
  const endorseRuleUpdate = (slotId: Hex, options?: RelayedWriteOptions) => guardianCall(slotId, 'endorseRuleUpdate', options)
  const vetoRuleUpdate = (slotId: Hex, options?: RelayedWriteOptions) => guardianCall(slotId, 'vetoRuleUpdate', options)

  /** Activate the pending amendment once chain time and keeper adoption allow it. */
  async function activateRuleUpdate(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex> {
    const what = 'activateRuleUpdate', of = named(what, options)
    requireBytes32(slotId, 'slotId', what)
    const keyRegistry = requireAddress(addr, 'KeyRegistry')
    if (await isUnsigned(keyRegistry, encodeFunctionData({abi: keyRegistryAbi, functionName: what, args: [slotId]}), of)) {
      const state = await readAmendmentOnChain(pub.readContract, keyRegistry, slotId, {withVotes: true})
      const pending = state.pending
      if (!pending) throw new RuleAmendmentError('no-pending', slotId, `${what}: slot ${slotId} has no pending rule amendment`)
      // The contract compares `block.timestamp`, so the check must too: the local clock can be far
      // ahead of an idle chain.
      const block = await pub.getBlock({blockTag: 'latest'})
      const chainTime = Number(block.timestamp)
      if (chainTime < pending.notBefore) {
        throw new RuleAmendmentError(
          'timelock',
          slotId,
          `${what}: amendment version ${pending.version} of slot ${slotId} may activate from chain time ${pending.notBefore}; ` +
            `the latest block is at ${chainTime} (${pending.notBefore - chainTime}s to go)`,
          {notBefore: pending.notBefore, chainTime, pendingVersion: pending.version},
        )
      }
      const have = pending.adoptions ?? 0
      const need = pending.needed ?? 0
      if (have < need) {
        throw new RuleAmendmentError(
          'below-threshold',
          slotId,
          `${what}: amendment version ${pending.version} of slot ${slotId} has ${have} of ${need} keeper adoptions; ` +
            'keepers adopt it once they hold the rule - deliver it with provisionRule({expect: \'pending\'})',
          {have, need, pendingVersion: pending.version},
        )
      }
    }
    const h = await sendCall(keyRegistry, keyRegistryAbi, what, [slotId], what, of)
    await confirmed(pub, h, what)
    return h
  }

  //  slot hand-offs (KeyRegistry.proposeCreator / acceptCreator / proposeRuleAdmin / acceptRuleAdmin)
  // Each step judges from one read, refuses before signing, and reads the slot again to confirm.
  /**
   * Send one hand-off step, then return the slot's state read back, and the roles it had before.
   * `after` is left out when an earlier call of this name had already done the step: the slot may
   * have changed since, or be gone, and neither is this step's failure.
   */
  async function handoffStep(
    slotId: Hex,
    what: string,
    functionName: 'proposeCreator' | 'acceptCreator' | 'proposeRuleAdmin' | 'acceptRuleAdmin',
    args: readonly unknown[],
    of: Named,
    verdict: (s: SlotHandoffStatus) => void,
    alsoRequire?: () => Promise<void>,
  ): Promise<{txHash: Hex; roles: {ruleAdmin: Address | null; guardian: Address | null}; after?: SlotHandoffStatus}> {
    requireBytes32(slotId, 'slotId', what)
    const keyRegistry = requireAddress(addr, 'KeyRegistry')
    const standing = await standingOf(keyRegistry, encodeFunctionData({abi: keyRegistryAbi, functionName, args} as unknown as Parameters<typeof encodeFunctionData>[0]), of)
    let roles: {ruleAdmin: Address | null; guardian: Address | null}
    if (standing.state === 'free') {
      const before = await readHandoffOnChain(pub.readContract, keyRegistry, slotId)
      verdict(before)
      await alsoRequire?.()
      roles = {ruleAdmin: before.ruleAdmin, guardian: before.guardian}
    } else roles = {ruleAdmin: (standing.context?.ruleAdmin as Address | undefined) ?? null, guardian: (standing.context?.guardian as Address | undefined) ?? null}
    // Kept with the request, so that a retry returns what the first call would have.
    const context = {...(roles.ruleAdmin ? {ruleAdmin: roles.ruleAdmin} : {}), ...(roles.guardian ? {guardian: roles.guardian} : {})}
    const txHash = await sendCall(keyRegistry, keyRegistryAbi, functionName, args, what, of, {context})
    await confirmed(pub, txHash, what)
    if (standing.state === 'executed') return {txHash, roles}
    const after = await readHandoffOnChain(pub.readContract, keyRegistry, slotId).catch((cause: unknown) => {
      throw new SlotHandoffError('not-confirmed', slotId, `${what}: tx ${txHash} is confirmed, and slot ${slotId} could not be read afterwards; read its hand-off state before calling again`, {cause})
    })
    return {txHash, roles, after}
  }
  const notConfirmed = (slotId: Hex, what: string, txHash: Hex, seen: string) =>
    new SlotHandoffError('not-confirmed', slotId, `${what}: tx ${txHash} confirmed but slot ${slotId} shows ${seen}`)
  const requireRecipient = (to: Address, what: string, withdraw: string) => {
    if (typeof to !== 'string' || !isAddress(to, {strict: false}) || sameAddress(to, ZERO_ADDRESS)) {
      throw new TasraError(`${what}: to must be a non-zero address; withdraw with ${withdraw}`)
    }
  }
  // Keepers and verifiers recover every creator signature (an operation, a delegation, a rule
  // provisioning) with ecrecover; there is no contract-signature path, so a contract creator could
  // never sign for the slot. An EIP-7702 delegated account still signs with its own key.
  const requireAccountRecipient = async (slotId: Hex, to: Address, what: string) => {
    const code = await pub.getCode({address: to})
    if (code && code !== '0x' && !/^0xef0100[0-9a-f]{40}$/i.test(code)) {
      throw new SlotHandoffError('contract-holder', slotId, `${what}: ${to} is a contract; keepers accept creator signatures from an externally owned account only, ` +
        'so a contract creator could not sign any creator authorization of this slot')
    }
  }

  /** Offer the slot to `to` as its creator; see {@link TasraWriteClient.proposeSlotTransfer}. */
  async function proposeSlotTransfer(slotId: Hex, to: Address, options?: RelayedWriteOptions): Promise<SlotTransferProposal> {
    const what = 'proposeSlotTransfer', of = named(what, options)
    requireRecipient(to, what, 'withdrawSlotTransfer')
    const {txHash, roles, after} = await handoffStep(slotId, what, 'proposeCreator', [slotId, to], of, s =>
      creatorOfferVerdict(s, slotId, account.address, to), () => requireAccountRecipient(slotId, to, what),
    )
    if (after && (!after.pendingCreator || !sameAddress(after.pendingCreator, to))) {
      throw notConfirmed(slotId, what, txHash, `pending creator ${after.pendingCreator ?? 'none'}`)
    }
    let settlementBalance: bigint | undefined
    if (addr.Settlement) {
      settlementBalance = await pub.readContract({address: addr.Settlement, abi: settlementAbi, functionName: 'balanceOf', args: [slotId]})
    }
    return {
      slotId,
      txHash,
      to,
      ruleAdmin: roles.ruleAdmin,
      guardian: roles.guardian,
      callerIsRuleAdmin: !!roles.ruleAdmin && sameAddress(roles.ruleAdmin, account.address),
      ...(settlementBalance !== undefined ? {settlementBalance} : {}),
      relay: lastRelay?.txHash === txHash ? lastRelay : undefined,
    }
  }
  /** Withdraw the pending creator offer; creator only. */
  async function withdrawSlotTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex> {
    const what = 'withdrawSlotTransfer', of = named(what, options)
    const {txHash, after} = await handoffStep(slotId, what, 'proposeCreator', [slotId, ZERO_ADDRESS], of, s =>
      creatorOfferVerdict(s, slotId, account.address, ZERO_ADDRESS),
    )
    if (after && after.pendingCreator) throw notConfirmed(slotId, what, txHash, `pending creator ${after.pendingCreator}`)
    return txHash
  }
  /** Become the slot's creator; the offered wallet only. */
  async function acceptSlotTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex> {
    const what = 'acceptSlotTransfer', of = named(what, options)
    const {txHash, after} = await handoffStep(slotId, what, 'acceptCreator', [slotId], of, s => creatorAcceptVerdict(s, slotId, account.address))
    if (after && (!sameAddress(after.creator, account.address) || after.pendingCreator)) throw notConfirmed(slotId, what, txHash, `creator ${after.creator}`)
    return txHash
  }
  /** Offer the slot's rule admin role to `to`; rule admin only, never to the guardian. */
  async function proposeRuleAdminTransfer(slotId: Hex, to: Address, options?: RelayedWriteOptions): Promise<Hex> {
    const what = 'proposeRuleAdminTransfer', of = named(what, options)
    requireRecipient(to, what, 'withdrawRuleAdminTransfer')
    const {txHash, after} = await handoffStep(slotId, what, 'proposeRuleAdmin', [slotId, to], of, s =>
      adminOfferVerdict(s, slotId, account.address, to),
    )
    if (after && (!after.pendingRuleAdmin || !sameAddress(after.pendingRuleAdmin, to))) {
      throw notConfirmed(slotId, what, txHash, `pending rule admin ${after.pendingRuleAdmin ?? 'none'}`)
    }
    return txHash
  }
  /** Withdraw the pending rule admin offer; rule admin only. */
  async function withdrawRuleAdminTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex> {
    const what = 'withdrawRuleAdminTransfer', of = named(what, options)
    const {txHash, after} = await handoffStep(slotId, what, 'proposeRuleAdmin', [slotId, ZERO_ADDRESS], of, s =>
      adminOfferVerdict(s, slotId, account.address, ZERO_ADDRESS),
    )
    if (after && after.pendingRuleAdmin) throw notConfirmed(slotId, what, txHash, `pending rule admin ${after.pendingRuleAdmin}`)
    return txHash
  }
  /** Become the slot's rule admin; the offered wallet only. */
  async function acceptRuleAdminTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex> {
    const what = 'acceptRuleAdminTransfer', of = named(what, options)
    const {txHash, after} = await handoffStep(slotId, what, 'acceptRuleAdmin', [slotId], of, s => adminAcceptVerdict(s, slotId, account.address))
    if (after && (!after.ruleAdmin || !sameAddress(after.ruleAdmin, account.address) || after.pendingRuleAdmin)) {
      throw notConfirmed(slotId, what, txHash, `rule admin ${after.ruleAdmin ?? 'none'}`)
    }
    return txHash
  }

  //  rotation lock (KeyRegistry.lockKeyRotation, ADR-0099)
  /** Lock the slot's key against every rotation; creator only, set-once. */
  async function lockKeyRotation(slotId: Hex, options?: RelayedWriteOptions): Promise<RotationLockResult> {
    const what = 'lockKeyRotation', of = named(what, options)
    requireBytes32(slotId, 'slotId', what)
    const keyRegistry = requireAddress(addr, 'KeyRegistry')
    const {state} = await standingOf(keyRegistry, encodeFunctionData({abi: keyRegistryAbi, functionName: what, args: [slotId]}), of)
    if (state === 'free') {
      const before = await readRotationLockOnChain(pub.readContract, keyRegistry, slotId)
      if (before.cancelled) throw new RotationLockError('cancelled', slotId, `${what}: slot ${slotId} is cancelled; a cancelled slot cannot be locked`)
      if (before.locked) return {phase: 'already-locked', slotId, lockedByCreator: before.lockedByCreator, lockedByMode: before.lockedByMode}
      if (!sameAddress(before.creator, account.address)) {
        throw new RotationLockError('not-creator', slotId, `${what}: slot ${slotId} has creator ${before.creator}, but this client signs as ${account.address}`)
      }
    }
    const txHash = await sendCall(keyRegistry, keyRegistryAbi, what, [slotId], what, of)
    await confirmed(pub, txHash, what)
    const locked = {phase: 'locked' as const, slotId, txHash, relay: lastRelay?.txHash === txHash ? lastRelay : undefined}
    // Set once: an operation that had already run left the lock for good.
    if (state === 'executed') return locked
    const after = await readRotationLockOnChain(pub.readContract, keyRegistry, slotId).catch((cause: unknown) => {
      throw new RotationLockError('not-confirmed', slotId, `${what}: tx ${txHash} is confirmed, and slot ${slotId} could not be read afterwards; calling again reports the lock`, {cause})
    })
    if (!after.lockedByCreator) {
      throw new RotationLockError('not-confirmed', slotId, `${what}: tx ${txHash} confirmed but slot ${slotId} shows lastRotatedAt ${after.lastRotatedAt}, not the lock`)
    }
    return locked
  }

  //  TASRA tokenomics (BondingCurve / TasraToken)
  /** Buy TSRA from the bonding curve. Approve `eurcAmount` of EURC to the
   *  BondingCurve first; read balances for the fill. */
  async function buyTsra(eurcAmount: bigint, minTsraOut: bigint, options?: RelayedWriteOptions): Promise<Hex> {
    const of = named('buyTsra', options)
    const h = await sendCall(requireAddress(addr, 'BondingCurve'), bondingCurveAbi, 'buy', [eurcAmount, minTsraOut], 'buy', of)
    await confirmed(pub, h, 'buy')
    return h
  }
  /** Redeem TSRA back to the bonding curve (approves TSRA to the curve first).
   *  `minEurcOut` is the slippage floor the pre-audit hardening added to `redeem` (the
   *  VWAP can move between the read and the inclusion); `0n` accepts any fill. */
  async function redeemTsra(tsraAmount: bigint, minEurcOut: bigint = 0n, options?: RelayedWriteOptions): Promise<{approveTx: Hex; redeemTx: Hex}> {
    const of = named('redeemTsra', options)
    const curve = requireAddress(addr, 'BondingCurve'), token = requireAddress(addr, 'TasraToken')
    // With `raw` the permit and the redeem it serves are both carried by the relayer: the wallet sends nothing.
    const {approveTx, tx} = await spend('redeemTsra', token, tsraAmount, {to: curve, abi: bondingCurveAbi, functionName: 'redeem', args: [tsraAmount, minEurcOut], of})
    return {approveTx, redeemTx: tx}
  }
  /** Burn TSRA from the caller's balance (deflationary). */
  async function burnTsra(amount: bigint): Promise<Hex> {
    const h = await wallet.writeContract({address: requireAddress(addr, 'TasraToken'), abi: tasraTokenAbi, functionName: 'burn', args: [amount]})
    await confirmed(pub, h, 'burn')
    return h
  }
  const spotPrice = () =>
    pub.readContract({address: requireAddress(addr, 'BondingCurve'), abi: bondingCurveAbi, functionName: 'spotPrice'})
  const priceAt = (sold: bigint) =>
    pub.readContract({address: requireAddress(addr, 'BondingCurve'), abi: bondingCurveAbi, functionName: 'priceAt', args: [sold]})

  //  treasury / vault (owner / refunder gated)
  async function treasuryWithdraw(to: Address, amount: bigint): Promise<Hex> {
    const h = await wallet.writeContract({address: requireAddress(addr, 'Treasury'), abi: treasuryAbi, functionName: 'withdraw', args: [to, amount]})
    await confirmed(pub, h, 'withdraw')
    return h
  }
  async function treasuryRefund(to: Address, amount: bigint): Promise<Hex> {
    const h = await wallet.writeContract({address: requireAddress(addr, 'Treasury'), abi: treasuryAbi, functionName: 'refund', args: [to, amount]})
    await confirmed(pub, h, 'refund')
    return h
  }
  /** Release vested TSRA from one tranche's vault to its beneficiary. */
  async function vaultRelease(tranche: VaultTranche): Promise<Hex> {
    const h = await wallet.writeContract({address: requireVaultAddress(addr, tranche), abi: tasraVestingVaultAbi, functionName: 'release', args: []})
    await confirmed(pub, h, 'release')
    return h
  }

  const tsraBalance = (of?: Address) =>
    pub.readContract({address: requireAddress(addr, 'TasraToken'), abi: tasraTokenAbi, functionName: 'balanceOf', args: [of ?? account.address]})
  const ethBalance = (of?: Address) => pub.getBalance({address: of ?? account.address})
  const settlementBalance = (slotId: Hex) =>
    pub.readContract({address: requireAddress(addr, 'Settlement'), abi: settlementAbi, functionName: 'balanceOf', args: [slotId]})

  const client = {
    account,
    address: account.address,
    createSlot,
    createSlotCommitReveal,
    slotCreationDeposit: () => readSlotCreationDeposit(pub, requireAddress(addr, 'KeyRegistry')),
    fundSlot,
    sendEth,
    transferTsra,
    // slot lifecycle
    rotateKey,
    reshareKey,
    cancelSlot,
    renewSlot,
    setVerifierPolicy,
    setRulePolicy,
    // rule amendment
    proposeRuleUpdate,
    endorseRuleUpdate,
    vetoRuleUpdate,
    activateRuleUpdate,
    // slot hand-offs
    proposeSlotTransfer,
    withdrawSlotTransfer,
    acceptSlotTransfer,
    proposeRuleAdminTransfer,
    withdrawRuleAdminTransfer,
    acceptRuleAdminTransfer,
    // rotation lock
    lockKeyRotation,
    // tokenomics
    buyTsra,
    approveEurcForCurve,
    mintMockEurc,
    eurcBalance,
    /** True when sender-bound calls are relayed. */
    relayEnabled: !!relay,
    /** Receipt of the most recent relayed call (id, tx, gas the relayer paid). */
    lastRelay: () => lastRelay,
    pendingRelayAttempt: () => registeredRelay?.pendingAttempt(),
    pendingRawRelayAttempt: () => rawRelay?.pendingAttempt() ?? found?.attempt,
    reconcileRawRelay,
    reconcileRelay: async () => {
      const result = await registeredRelay?.reconcile()
      if (result?.receipt) lastRelay = result.receipt
      return result
    },
    redeemTsra,
    burnTsra,
    spotPrice,
    priceAt,
    // treasury / vault
    treasuryWithdraw,
    treasuryRefund,
    vaultRelease,
    // reads
    tsraBalance,
    ethBalance,
    settlementBalance,
    wallet,
    pub,
  }
  return settling ? settling.aroundAll(client) : client
}

/**
 * Account-bound operations for slot creation, lifecycle management, settlement funding and token transactions.
 * With a relay, every write that takes `operation` requires it: the same name is the same operation and
 * runs once, a new name is a new one.
 */
export interface TasraWriteClient {
  /** The account every write is signed with. */
  account: Account
  /** Convenience alias for `account.address`. */
  address: Address
  /** The underlying wallet client. */
  wallet: WalletClient<Transport, Chain, Account>
  /** A read client on the same RPC, used for receipts and balance reads. */
  pub: PublicClient

  /**
   * Create a slot directly. Persist the generated slot ID and rule salt; provisioning requires the saved salt. Use prepared creation to persist the intent before submission.
   * A `kk_oauth` policy envelope (as `rule`, or authored as `oauthPolicy`) requires `authType: 'oauth'` and must pass the network's gate; both are checked before any chain call. `rule` in the result is the exact string committed.
   */
  createSlot(args: (CreateSlotArgs | CreateSlotFromPolicyArgs) & RelayedWriteOptions): Promise<{slotId: Hex; txHash: Hex; ruleSalt: Hex; rule: string; relay?: RelayReceipt}>
  /**
   * Create a slot using commit-reveal with an accountant seed; never waits for a beacon epoch (throws `SlotSeedUnavailableError` without a seed). Persist the slot ID and rule salt; prepared creation preserves them before submission.
   * Policy envelopes are checked as for `createSlot`; `rule` in the result is the exact string committed.
   * When the registry charges a slot creation deposit, the creator's TSRA allowance to KeyRegistry is raised to cover it
   * before the commit: by a direct `approve` under the creator's own key, or, when the relay configuration has `raw`, by a signed permit the relayer carries.
   * `depositApproveTx` is the transaction that set the allowance, when one was needed.
   * The deposit is credited to the slot's Settlement balance on reveal and forfeited if the commitment expires.
   * Throws `SlotCreationDepositError`, before anything is sent, when the creator holds too little TSRA.
   */
  createSlotCommitReveal(
    args: (CreateSlotArgs | CreateSlotFromPolicyArgs) & CommitRevealOptions & RelayedWriteOptions,
  ): Promise<{slotId: Hex; commitTx: Hex; revealTx: Hex; targetEpoch: number; ruleSalt: Hex; rule: string; seeded: boolean; depositApproveTx?: Hex}>
  /**
   * The slot creation deposit a commit-reveal creation pays now, in TSRA base units: 0 when the registry charges none,
   * including a registry from before deposits. It is credited to the new slot's Settlement balance on reveal.
   */
  slotCreationDeposit(): Promise<bigint>
  /**
   * Approve TSRA and fund the slot settlement balance in token base units. When the relay configuration has `raw`, the allowance is granted by a signed permit the relayer carries and `approveTx` is the transaction that carried it; the wallet sends nothing.
   */
  fundSlot(slotId: Hex, amount: bigint, options?: RelayedWriteOptions): Promise<{approveTx: Hex; fundTx: Hex; relay?: RelayReceipt}>
  /**
   * Send native currency in base units and wait for a successful receipt.
   */
  sendEth(to: Address, wei: bigint): Promise<Hex>
  /**
   * Transfer TSRA in token base units and wait for confirmation.
   */
  transferTsra(to: Address, amount: bigint): Promise<Hex>
  /**
   * Request a new distributed key generation epoch for the slot.
   * A slot whose rotation is locked (by its creator, or a threshold-ECDSA slot by its mode) is refused before signing as a `RotationLockError` with code `locked`; the chain would revert `RotationLocked()`, which is final.
   * Without `expectedEpoch` the call is not idempotent: a retry after it landed rotates the next epoch too.
   * With `options.expectedEpoch` it sends `rotateKeyAtEpoch`, so retrying is safe: once the slot has left that epoch the call is refused as a `StaleEpochError` (never retryable) naming the expected and current epoch, before signing when the read shows it.
   */
  rotateKey(slotId: Hex, reason?: string, options?: RotateKeyOptions): Promise<Hex>
  /**
   * Redistribute the slot key among the supplied operators using the new threshold.
   * On a threshold-ECDSA slot the roster must keep at least the current `k` members (only staying members re-deal the key) and `k` must be at least 2; otherwise it is refused before signing as a `ReshareRosterError`.
   */
  reshareKey(slotId: Hex, newOperators: Address[], k: number, n: number, reason?: string): Promise<Hex>
  /**
   * Cancel the slot using the configured account authority.
   */
  cancelSlot(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Renew the slot lease; the configured account must be its creator.
   */
  renewSlot(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Set the verifier committee size and quorum, optionally persisting transaction progress.
   */
  setVerifierPolicy(slotId: Hex, committee: number, quorum: number, onTransaction?: (event: {phase: 'submitting' | 'submitted' | 'confirmed'; hash?: Hex}) => Promise<void>, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Pin amendment authority while the slot is fresh. Prefer passing rulePolicy at creation so key generation cannot win the race. The guardian must differ from the administrator, and omitting a guardian requires the contract minimum timelock.
   */
  setRulePolicy(slotId: Hex, policy: RulePolicyArgs, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Propose a new rule for the slot, signed by its rule admin (relayed calls are still signed by this account). The slot's saved `ruleSalt` is reused.
   * Refused before signing, as a `RuleAmendmentError`: a missing slot, an immutable slot, a signer that is not the rule admin, an amendment already pending, a policy envelope on a slot not created with `authType: 'oauth'`, an envelope keepers would not store, and the current rule.
   * An amendable rule means whoever holds the admin key can change who may sign with this key, without changing the key: keep the admin key as safe as the slot itself. The guardian can veto during the delay; without a guardian nobody can. A slot created without a rule admin can never become amendable.
   * Deliver the returned `rule` with `provisionRule({expect: 'pending'})`; the amendment activates only once enough keepers hold it.
   */
  proposeRuleUpdate(a: ProposeRuleArgs, options?: RelayedWriteOptions): Promise<ProposeRuleResult>
  /**
   * Waive the remaining delay of the pending amendment, signed by the slot's guardian. Refuses `not-guardian` and `no-pending` before signing.
   */
  endorseRuleUpdate(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Discard the pending amendment, signed by the slot's guardian. Refuses `not-guardian` and `no-pending` before signing.
   */
  vetoRuleUpdate(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Activate the pending amendment; anyone may send it. Refuses `no-pending`, `timelock` (judged on the latest block timestamp, not the local clock) and `below-threshold` before signing.
   */
  activateRuleUpdate(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>

  /**
   * Offer the slot to `to` as its next creator, signed by the current creator. It moves only when `to` accepts with acceptSlotTransfer; a new offer replaces an earlier one.
   * Only the creator moves: the rule admin and the guardian stay, and the result names them. When this account is also the rule admin, hand that role over separately with proposeRuleAdminTransfer.
   * At acceptance every delegation this account signed for the slot stops working. The slot's Settlement balance goes with the slot and nothing is refunded; the result carries the balance when a Settlement address is configured.
   * Refused before signing, as a `SlotHandoffError`: `no-slot`, `cancelled`, `unsupported` (a KeyRegistry without the hand-off), `not-creator`, `same-holder`, `already-offered`, `self-custody` (the slot's own threshold account, which could never authorize an operation of itself again) and `contract-holder` (keepers accept creator signatures from an externally owned account only).
   */
  proposeSlotTransfer(slotId: Hex, to: Address, options?: RelayedWriteOptions): Promise<SlotTransferProposal>
  /**
   * Withdraw the pending creator offer, signed by the creator. Refuses `not-creator` and `nothing-pending` before signing.
   */
  withdrawSlotTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Become the slot's creator, signed by the offered wallet. Refuses `nothing-pending`, `not-offered` and `self-custody` before signing.
   * Afterwards sign fresh delegations for the apps that use the slot and update their configuration: the previous creator's delegations no longer verify.
   */
  acceptSlotTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Offer the slot's rule admin role to `to`, signed by the rule admin. It moves only when `to` accepts. It can never go to the guardian, and the guardian is not asked.
   * Refuses `immutable`, `not-admin`, `same-holder`, `guardian` and `already-offered` before signing.
   */
  proposeRuleAdminTransfer(slotId: Hex, to: Address, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Withdraw the pending rule admin offer, signed by the rule admin. Refuses `not-admin` and `nothing-pending` before signing.
   */
  withdrawRuleAdminTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Become the slot's rule admin, signed by the offered wallet. Refuses `nothing-pending`, `not-offered` and `guardian` before signing.
   */
  acceptRuleAdminTransfer(slotId: Hex, options?: RelayedWriteOptions): Promise<Hex>

  /**
   * Lock the slot's key against every rotation, for good, signed by its creator (`KeyRegistry.lockKeyRotation`, relayed when a relay is configured).
   * After it, every rotation path reverts `RotationLocked()` for everyone, the creator included; resharing still works, because it moves the shares and keeps the key.
   * Set-once: a slot that is already locked resolves `already-locked` without sending. That includes every threshold-ECDSA slot (`tecdsa`, `tecdsa-p256`), which the network locks by its mode, so such a slot never emits `KeyRotationLocked`; read the state with `isRotationLocked`.
   * Refused before signing, as a `RotationLockError`: `no-slot`, `cancelled`, `unsupported` (a KeyRegistry without the lock) and `not-creator`; `not-confirmed` when the transaction mined but the chain does not show the lock.
   */
  lockKeyRotation(slotId: Hex, options?: RelayedWriteOptions): Promise<RotationLockResult>

  /**
   * Buy TSRA with approved EURC while enforcing the minimum output amount.
   */
  buyTsra(eurcAmount: bigint, minTsraOut: bigint, options?: RelayedWriteOptions): Promise<Hex>
  /**
   * Approve the bonding curve to spend the specified EURC base units.
   */
  approveEurcForCurve(amount: bigint): Promise<Hex>
  /**
   * Mint test EURC only after verifying the network and mock-token faucet policy.
   */
  mintMockEurc(to: Address, amount: bigint): Promise<Hex>
  /**
   * Read an account EURC balance in base units.
   */
  eurcBalance(a: Address): Promise<bigint>
  /**
   * Approve and redeem TSRA for EURC, enforcing any minimum output. When the relay configuration has `raw`, the allowance is granted by a signed permit and the redeem is forwarded, both carried by the relayer; `approveTx` is then the transaction that carried the permit.
   */
  redeemTsra(tsraAmount: bigint, minEurcOut?: bigint, options?: RelayedWriteOptions): Promise<{approveTx: Hex; redeemTx: Hex}>
  /**
   * Permanently burn TSRA from the configured account.
   */
  burnTsra(amount: bigint): Promise<Hex>
  /**
   * Read the current bonding-curve spot price.
   */
  spotPrice(): Promise<bigint>
  /**
   * Read the bonding-curve price at the supplied sold-token amount.
   */
  priceAt(sold: bigint): Promise<bigint>

  /**
   * Request an authorized treasury withdrawal to the recipient.
   */
  treasuryWithdraw(to: Address, amount: bigint): Promise<Hex>
  /**
   * Request an authorized treasury refund to the recipient.
   */
  treasuryRefund(to: Address, amount: bigint): Promise<Hex>
  /**
   * Release currently vested tokens for the named allocation.
   */
  vaultRelease(tranche: VaultTranche): Promise<Hex>

  /**
   * Read TSRA base units for the supplied account or the configured signer.
   */
  tsraBalance(of?: Address): Promise<bigint>
  /**
   * Read native-token base units for the supplied account or configured signer.
   */
  ethBalance(of?: Address): Promise<bigint>
  /**
   * Read the TSRA balance a slot holds at the Settlement (its metered funding).
   */
  settlementBalance(slotId: Hex): Promise<bigint>

  /** Whether writes are submitted through a registered relay rather than directly. */
  relayEnabled: boolean
  /**
   * Return the last verified relay receipt, if any.
   */
  lastRelay(): RelayReceipt | undefined
  /**
   * Return the signed relay attempt whose outcome this client has not reported, if any. Calling the write again under its `operation` settles it.
   */
  pendingRelayAttempt(): RelayAttempt | undefined
  /**
   * Inspect the pending attempt against the chain without signing a replacement.
   */
  reconcileRelay(): Promise<RelayReconciliation | undefined>
  /**
   * Return the signed permit request whose outcome is not yet proven, if any: the one this write client sent, or the one it found in the store and still undecided when it was last asked for a permit. While one is pending no further permit is signed.
   */
  pendingRawRelayAttempt(): RelayRawAttempt | undefined
  /**
   * Read that permit's outcome from the chain without signing or sending anything. `executed` and `void` release the signer; `undecided` keeps it held. Every call that may need a permit does the same read first, from the stored record. Without a write client, `reconcileRelayedPermit` reads a stored record the same way.
   */
  reconcileRawRelay(): Promise<RelayRawOutcome | undefined>
}
