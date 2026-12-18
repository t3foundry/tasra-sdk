import {decodeEventLog, decodeFunctionData, encodeFunctionData, hashTypedData, parseAbi, recoverAddress, type Account, type Address, type Chain, type Hex, type Transport, type WalletClient} from 'viem'
import type {TasraChainClient} from './client.js'
import {authenticateApprovedService, type ServiceDiscoveryTransport} from './serviceIdentity.js'
import {SERVICE_TYPES, type ServiceApproval} from './services.js'
import {revertError} from './revertReason.js'
import {retryDelayMs} from '../retry.js'
import {assertRelayVoucher, assertRelayVoucherIntent, type RelayVoucher, type RelaySponsorshipConfig} from './relayVoucher.js'
import {isRelayVoucherRefusal, relaySessionHeldBack, RELAY_SESSION_PRESENT_LIMIT_MS, RELAY_SESSION_PROMPT_OPEN, type RelaySession, type RelaySessionGrant} from './relaySession.js'
import {inRelayLane, inRelayLaneStore, liftRelayLaneFence, type RelayLane} from '../internal/relayLanes.js'

/**
 * Guarded discovery and transaction relay transport with bounded response bodies.
 */
export interface RelayTransport extends ServiceDiscoveryTransport {
  /** Guard the socket just like discovery. Accept bounded JSON status bodies for 200/202/422. */
  relayRequest(url: string, options: {body?: Uint8Array; maxBytes: number; signal: AbortSignal}): Promise<Uint8Array>
  /** Optional: the same guarded request, also reporting status and `Retry-After` for busy refusals. */
  relayExchange?(url: string, options: {body?: Uint8Array; maxBytes: number; signal: AbortSignal}): Promise<RelayHttpResponse>
}

/** Bounded relayer reply with the wait it requested, if any. */
export interface RelayHttpResponse {
  /** HTTP status: 200/202 accepted or status, 422 a pre-acceptance refusal. */
  status: number
  /** Bounded JSON body. */
  body: Uint8Array
  /** Parsed `Retry-After` in ms, when sent. */
  retryAfterMs?: number
}

/**
 * Chain, forwarder, signer and exact calldata identifying a relay operation.
 */
export interface RelayIntent {
  /** Chain on which the forwarded call is intended to execute. */
  chainId: number
  /** Independently pinned forwarding contract. */
  forwarder: Address
  /** Account authorizing the forwarded operation. */
  from: Address
  /** Target contract of the forwarded operation. */
  to: Address
  /** Exact encoded calldata to execute. */
  data: Hex
  /** Application label used to locate the operation recovery record. */
  label: string
}

/**
 * Approved relay providers, pinned forwarder and durable recovery callbacks.
 */
export interface RegisteredRelayConfig {
  /** Holder-bound voucher flow for user-class calls; requires durable persistAttempt. */
  sponsorship?: RelaySponsorshipConfig
  /** Application approvals, in preference order. Registry membership alone never selects a service. */
  approvals: readonly ServiceApproval[]
  /** Guarded HTTP transport for service authentication and relay submission. */
  transport: RelayTransport
  /** Independently pinned deployment forwarder; never supplied by a relayer manifest. */
  forwarder: Address
  /** Default operation label used when persisting or resuming relay attempts. */
  label?: string
  /** Persist the signed reconciliation handle before its first POST. The record is ONE operation of the application: keep it until the result the SDK returned for that operation is durably recorded, then drop it. */
  persistAttempt?: (attempt: RelayAttempt) => Promise<void>
  /**
   * Load this durable operation's previous attempt before signing, including after a restart. Unknown execution blocks replacement, including a consumed nonce whose log the chain does not show.
   *
   * A record is ONE operation. While this callback offers it, the same call (target, calldata) is
   * that operation: `submit` returns its result and signs nothing when it executed, and signs again
   * only once the chain shows that it can no longer run. The SDK cannot tell a retry from a new
   * operation with the same calldata; the application can. Drop the record once the result the SDK
   * returned is durably recorded, or key the store by the application's own operation id, so that a
   * later identical call is offered nothing and runs as a new operation.
   */
  resumeAttempt?: (intent: RelayIntent) => Promise<RelayAttempt | undefined>
  /** Relay status polling interval in milliseconds; defaults to 1500. */
  pollMs?: number
  /** Deadline in milliseconds after a submission leaves the serialization queue; defaults to 120000 and cannot exceed it. Sponsorship authorization does not count: the clock stops while it runs (bounded instead by the signed request's own deadline, less 60 s to forward it) and the full deadline restarts once the voucher is in. */
  timeoutMs?: number
  /** At most three authenticated providers receive the identical signed request. */
  maxAttempts?: number
  /** Status polling budget per provider in milliseconds; defaults to 10000 and cannot exceed 30000. */
  attemptMs?: number
  /** Re-sends of the identical signed request to one provider after a busy refusal, 0..5 (default 3). Waits honor `Retry-After`, at most 10 s in total per provider. */
  busyRetries?: number
  /**
   * Relay session whose voucher sponsors every request of this submitter (and of any other
   * submitter sharing it), instead of one presentation per request. Excludes `sponsorship`;
   * requires durable `persistAttempt`. When the voucher lapses or a relayer refuses it, the session
   * presents again and the SAME signed request is sent under the new voucher; a second voucher
   * refusal of one request is a refusal, not another presentation.
   */
  session?: RelaySession
  /**
   * Separate limit for the wallet signature in milliseconds, 1..900000. When set, the relay clock
   * is stopped while the wallet signs, the full `timeoutMs` starts once the signature is in, and
   * the signed deadline is extended by this limit so that a slow signature still leaves 300 s to
   * relay. Unset, signing counts against `timeoutMs` as before. The SDK cannot cancel
   * `wallet.signTypedData`: without an abortable `signer`, a signature may still be produced after
   * `submit` has failed. Such a signature is never sent, and the forwarder nonce stays unused.
   */
  signTimeoutMs?: number
  /** Abortable replacement for the wallet's own signing calls; it receives the signal that ends the signing step. */
  signer?: RelayAbortableSigner
  /**
   * Block the outcome is read at: `latest` (default), `safe` or `finalized`. With `safe` or
   * `finalized`, a request mined in a newer block is neither reported executed nor reported
   * expired: `submit` keeps watching and ends in `RelayOutcomeUnknownError` when the block is not
   * final within `timeoutMs`; `reconcile()` settles it later.
   */
  finality?: RelayFinality
}

/** Block tag a relay outcome is read at. */
export type RelayFinality = 'latest' | 'safe' | 'finalized'

/**
 * Signing calls that stop when their signal aborts, for wallets whose signer can be cancelled (a
 * remote signer, a hardware prompt). A signature must be by the submitter wallet's account.
 */
export interface RelayAbortableSigner {
  /** EIP-712 signature over the given typed data; reject once `signal` aborts. */
  signTypedData?(typedData: {domain: Record<string, unknown>; types: Record<string, readonly {name: string; type: string}[]>; primaryType: string; message: Record<string, unknown>}, signal: AbortSignal): Promise<Hex>
  /** EIP-191 personal signature over the 32 raw bytes; reject once `signal` aborts. */
  signMessage?(message: {raw: Hex}, signal: AbortSignal): Promise<Hex>
}

/**
 * True for a relayer refusal about its own load rather than the request: a full lane, a full
 * journal or an unavailable shared sponsorship budget. The relayer answers these 422 `rejected`
 * with `Retry-After` before journaling anything. "shared daily spend cap reached", quota and
 * policy refusals are not busy.
 * @param reason The `reason` text of a relayer `rejected` status.
 */
export function isRelayBusyReason(reason: unknown): boolean {
  return typeof reason === 'string' && reason.length <= 512 && reason.startsWith('relayer busy:')
}

/**
 * The reason of a definitive pre-acceptance refusal: a 422 `rejected` reply whose reason is not a
 * busy one (identity budget, policy, voucher). Accepted replies, busy refusals and anything that
 * does not parse are undefined. Certification run 42: an identity-budget refusal was otherwise
 * ignored and the last provider was watched for the whole relay budget.
 */
export function definitiveRefusal(reply: RelayHttpResponse): string | undefined {
  if (reply.status !== 422 || reply.body.length > 4_096) return undefined
  try {
    const status = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(reply.body)) as {state?: unknown; reason?: unknown}
    if (status?.state !== 'rejected' || typeof status.reason !== 'string' || status.reason.length > 512 || isRelayBusyReason(status.reason)) return undefined
    return status.reason
  } catch { return undefined }
}

/** Busy-refusal parse of a POST reply; anything else (accepted, other refusals, garbage) is undefined. */
export function busyRefusal(reply: RelayHttpResponse): {retryAfterMs?: number} | undefined {
  if (reply.status !== 422 || reply.body.length > 4_096) return undefined
  try {
    const status = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(reply.body)) as {state?: unknown; reason?: unknown}
    if (status?.state !== 'rejected' || !isRelayBusyReason(status.reason)) return undefined
  } catch { return undefined }
  const after = reply.retryAfterMs
  return after !== undefined && Number.isSafeInteger(after) && after >= 0 ? {retryAfterMs: after} : {}
}

/**
 * Verified forwarded transaction result with optional gas and native-token cost.
 */
export interface RelayReceipt {
  /**
   * Signed relay-request identifier.
   */
  id: string
  /**
   * Verified forwarded transaction hash.
   */
  txHash: Hex
  /**
   * Gas consumed by the forwarded transaction, when reported.
   */
  gasUsed?: number
  /**
   * Native-token transaction cost in base units, encoded as decimal text.
   */
  costWei?: string
  /** Decimal number of the block that holds the transaction, as read from its receipt. */
  blockNumber?: string
  /** Hash of that block, as read. */
  blockHash?: Hex
  /** Block tag the outcome was read at: the block above was at or below the chain's block of this tag, and on its chain. */
  finality?: RelayFinality
}

/**
 * Forwarder ABI used to submit requests, read nonces and verify execution events.
 */
export const relayForwarderAbi = parseAbi([
  'function nonces(address owner) view returns (uint256)',
  'function execute((address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature) request) payable',
  'event ExecutedForwardRequest(address indexed signer, uint256 nonce, bool success)',
])
/** The forwarder's batch entry point; a relayer with batching on sends `executeBatch`, never `execute`. */
const relayForwarderBatchAbi = parseAbi([
  'function executeBatch((address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature)[] requests, address refundReceiver) payable',
])
const types = {ForwardRequest: [
  {name: 'from', type: 'address'}, {name: 'to', type: 'address'}, {name: 'value', type: 'uint256'},
  {name: 'gas', type: 'uint256'}, {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint48'}, {name: 'data', type: 'bytes'},
]} as const

/** JSON-safe reconciliation handle. Persist before POST to resume safely after a client restart. */
export interface RelayAttempt {
  /** Wallet voucher persisted before relay submission, bound to this exact signed request. */
  voucher?: RelayVoucher
  /** Chain bound into the signed forward request. */
  chainId: number
  /** Pinned forwarder contract expected to execute the request. */
  forwarder: Address
  /** Decimal block number from which reconciliation scans execution logs. */
  fromBlock: string
  /** EIP-712 hash identifying the exact signed forward request. */
  id: Hex
  /** Signed sender, target, calldata, gas, nonce and deadline used for submission and reconciliation. */
  request: {from: Address; to: Address; value: '0'; gas: number; nonce: number; deadline: number; data: Hex; signature: Hex; label: string}
}

/**
 * A relay request has no verified terminal result and must be reconciled before replacement.
 */
export class RelayOutcomeUnknownError extends Error {
  constructor(/** Persisted signed relay attempt whose execution outcome remains unknown. */ readonly attempt: RelayAttempt, reason = 'No verified chain result before the relay deadline') {
    super(`${reason}; reconcile request ${attempt.id} before signing another operation`)
    this.name = 'RelayOutcomeUnknownError'
  }
}

/**
 * A relayed request executed inside a forwarder batch and its inner call reverted. This is a
 * definitive failure: the forwarder nonce is spent, the call had no effect and the signer is free
 * to sign another operation.
 */
export class RelayExecutionRevertedError extends Error {
  constructor(/** Signed relay attempt whose call reverted. */ readonly attempt: RelayAttempt, /** Verified batch transaction that executed and reverted the request. */ readonly receipt: RelayReceipt) {
    super(`Relayed request ${attempt.id} executed in ${receipt.txHash} and its call reverted`)
    this.name = 'RelayExecutionRevertedError'
  }
}

/**
 * Another request of the same signer spent this request's forwarder nonce. This request never ran
 * and never can: a definitive result, unlike an unknown outcome, and unlike an expiry the nonce is
 * gone. The signer is free; signing the same call again makes a new request at the next nonce.
 */
export class RelaySupersededError extends Error {
  constructor(/** Signed relay attempt that lost its nonce. */ readonly attempt: RelayAttempt, /** Transaction in which the other request spent the nonce. */ readonly txHash: Hex) {
    super(`Relayed request ${attempt.id} never ran: another request of its signer spent forwarder nonce ${attempt.request.nonce} in ${txHash}`)
    this.name = 'RelaySupersededError'
  }
}

/**
 * Nothing of this call was signed or sent. Another forwarded request of the same signer left this
 * process and is not decided yet, and a request signed now would take the forwarder nonce that one
 * can still use. Unlike `RelayOutcomeUnknownError`, this error is about a call that has no signed
 * request of its own: there is nothing to keep and nothing to reconcile for it. Call again once the
 * blocking request is decided; while it can still run, that is at the latest when a block's time
 * is past `blocking.deadline`.
 */
export class RelaySignerBusyError extends Error {
  constructor(/** The undecided request that holds the signer: its id and the Unix seconds of its deadline. */ readonly blocking: {readonly id: Hex; readonly deadline: number}, reason?: string) {
    super(`Nothing of this call was signed or sent: forwarded request ${blocking.id} of the same signer is not decided yet (${reason ?? `it can still run, at the latest until ${blocking.deadline} in Unix seconds`}); call again once it is`)
    this.name = 'RelaySignerBusyError'
  }
}

function typed(attempt: Pick<RelayAttempt, 'chainId' | 'forwarder' | 'request'>) {
  const r = attempt.request
  return {domain: {name: 'KeykeeperForwarder', version: '1', chainId: attempt.chainId, verifyingContract: attempt.forwarder},
    types, primaryType: 'ForwardRequest' as const,
    message: {from: r.from, to: r.to, value: 0n, gas: BigInt(r.gas), nonce: BigInt(r.nonce), deadline: r.deadline, data: r.data}}
}

function executeData(attempt: RelayAttempt): Hex {
  const r = attempt.request
  return encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [{...r, value: 0n, gas: BigInt(r.gas)}]})
}

type BatchEntry = {from: Address; to: Address; value: bigint; gas: bigint; deadline: number; data: Hex; signature: Hex}
type Execution = {signer: Address; nonce: bigint; success: boolean}
const lower = (value: string) => value.toLowerCase()

/** The requests a forwarder call carries: one for `execute`, the list for `executeBatch`; undefined for any other input. */
function carried(input: Hex): {requests: readonly BatchEntry[]; batch: boolean} | undefined {
  try {
    const single = decodeFunctionData({abi: relayForwarderAbi, data: input})
    if (single.functionName === 'execute') return {requests: [single.args[0]], batch: false}
  } catch { /* not `execute` */ }
  try { return {requests: decodeFunctionData({abi: relayForwarderBatchAbi, data: input}).args[0], batch: true} } catch { return undefined }
}

/** Half the secp256k1 group order: the forwarder's signature check refuses an `s` above it. */
const SECP256K1_HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n
/** A signature the forwarder itself accepts: 65 bytes, low `s`, recovery byte 27 or 28. Any other encoding is skipped on chain, whoever it recovers to here. */
function forwarderAccepts(signature: Hex): boolean {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return false
  const recovery = parseInt(signature.slice(130), 16)
  return BigInt(`0x${signature.slice(66, 130)}`) <= SECP256K1_HALF_N && (recovery === 27 || recovery === 28)
}

/** Whether the entry is a request of the log's signer whose signature the forwarder accepts at the log's nonce: the only request that log can be about. */
async function explains(attempt: RelayAttempt, q: BatchEntry, e: Pick<Execution, 'signer' | 'nonce'>): Promise<boolean> {
  if (lower(q.from) !== lower(e.signer) || !forwarderAccepts(q.signature)) return false
  try { return lower(await recoverAddress({hash: entryDigest(attempt, q, e.nonce), signature: q.signature})) === lower(q.from) } catch { return false }
}

/**
 * The EIP-712 digest of an entry at a nonce. It equals the attempt's id exactly when the entry is
 * this request, whatever its signature bytes: a wallet may sign one request twice.
 */
const entryDigest = (attempt: RelayAttempt, q: BatchEntry, nonce: bigint): Hex =>
  hashTypedData({...typed(attempt), message: {from: q.from, to: q.to, value: q.value, gas: q.gas, nonce, deadline: q.deadline, data: q.data}})

/**
 * The entry of a forwarder batch that the logs pair with this attempt's signer and nonce, the
 * log's own verdict on its call, and every entry of this signer the pairing relies on. Undefined
 * when the logs do not have one reading. The caller still has to show that the entries relied on
 * could run in that block: only then is the paired entry the request that spent the nonce.
 *
 * The forwarder logs only (signer, nonce, success). A batch passes over, without a word, an entry
 * that is expired, whose target does not trust the forwarder, or whose signature is not valid at
 * its signer's CURRENT nonce. An entry that runs spends its nonce, calls, and logs after the call
 * returns: a request executed from inside that call (by the forwarder again) logs BEFORE the
 * entry that hosts it. So an entry the batch names can be passed over while another request of
 * the same signer and nonce runs inside a later entry, and its log looks like the named entry's.
 *
 * Three rules together exclude that, for executed, reverted and superseded alike:
 *
 * (a) every execution log of the transaction is explained by exactly one entry (its signature is
 *     one the forwarder accepts for the log's signer at the log's nonce), in increasing entry
 *     order;
 * (b) every entry of this signer paired with one of its logs at a nonce up to and including this
 *     one could run in that block: not expired, and trusted by its target (the caller's check, on
 *     `relied`);
 * (c) no log of this signer at a lower nonce comes after the log of this nonce.
 *
 * Why: let E be the entry paired with this nonce N, and suppose E did not run. A second entry
 * that ran at N would explain the same log and break (a), so the log of N came from inside the
 * call of an entry H that ran. By (a) E stands between the entry that ran before H and H itself,
 * where nothing runs and the signer's nonce has one value n. E could run by (b), so it was passed
 * over for its nonce alone: n < N. Nonce n was then spent by H itself, whose log follows the log
 * of N and breaks (c); or from inside H's call, with a log that either follows the log of N and
 * breaks (c), or is paired by (a) with another entry of this signer between the same two
 * entries, which by (b) could run at n and would have: it was not passed over. So E ran, at N,
 * and its log is the log of N.
 *
 * What is left is an assumption about targets, not about the forwarder: a target answers
 * `isTrustedForwarder` from its state alone, the same to every caller, and that state does not
 * change inside the block. The answer is read at the end of the batch's block.
 */
async function batchSpender(attempt: RelayAttempt, requests: readonly BatchEntry[], executions: readonly Execution[]): Promise<{entry: BatchEntry; success: boolean; relied: readonly BatchEntry[]} | undefined> {
  const signer = lower(attempt.request.from), nonce = BigInt(attempt.request.nonce)
  const relied: BatchEntry[] = []
  let last = -1, result: {entry: BatchEntry; success: boolean} | undefined
  for (const execution of executions) {
    const entries: number[] = []
    for (const [index, q] of requests.entries()) if (await explains(attempt, q, execution)) entries.push(index)
    // (a)
    if (entries.length !== 1 || entries[0]! <= last) return undefined
    last = entries[0]!
    // Other signers, and this signer's later nonces, decide nothing about this nonce.
    if (lower(execution.signer) !== signer || execution.nonce > nonce) continue
    // (c): this nonce was logged already, so this is a lower one, logged by an entry that ran around it.
    if (result) return undefined
    relied.push(requests[last]!)
    if (execution.nonce === nonce) result = {entry: requests[last]!, success: execution.success}
  }
  return result && {...result, relied}
}

/** Raced against `signal`: a step that ignores cancellation still ends with it. */
export async function bounded<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let abort = () => {}
  try {
    return await Promise.race([work(), new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, {once: true})
    })])
  } finally { signal.removeEventListener('abort', abort) }
}

/**
 * Time a signed forward request keeps after sponsorship approval, for the forward POST, mining and
 * verification. Authorization may run until the request's own deadline minus this.
 */
const SPONSORSHIP_FORWARD_RESERVE_MS = 60_000

export function scope(timeoutMs: number) {
  const controller = new AbortController()
  const expire = () => controller.abort(new Error('Relay deadline exceeded'))
  let timer = setTimeout(expire, timeoutMs)
  let outside: AbortController | undefined
  return {signal: controller.signal, close: () => { clearTimeout(timer); outside?.abort(); controller.abort() },
    run<T>(work: () => Promise<T>): Promise<T> { return bounded(controller.signal, work) },
    /**
     * Run `work` with the relay clock STOPPED, bounded only by `limitMs`, then restart the full
     * relay budget. For the one step a person drives (sponsorship consent): before, it ran inside
     * the budget and a minute of reading the prompt left too little to watch the forwarded call,
     * which was then reported as unknown after it had mined.
     */
    async beyond<T>(limitMs: number, reason: string | (() => string), work: (signal: AbortSignal) => Promise<T>): Promise<T> {
      controller.signal.throwIfAborted()
      clearTimeout(timer)
      const own = outside = new AbortController()
      // The reason is read when the limit is reached: what the step was waiting for can change while it runs.
      const limit = setTimeout(() => own.abort(new Error(typeof reason === 'function' ? reason() : reason)), limitMs)
      try { return await bounded(own.signal, () => work(own.signal)) } finally {
        clearTimeout(limit)
        outside = undefined
        if (!controller.signal.aborted) timer = setTimeout(expire, timeoutMs)
      }
    },
  }
}
export type Scope = ReturnType<typeof scope>

/**
 * Why a wait for a relay session's presentation ended at its limit: an earlier presentation that
 * is still open with the holder, when that is what the request was waiting for; else `otherwise`.
 */
export const sessionLimit = (session: RelaySession, otherwise: string) => (): string => relaySessionHeldBack(session) ? RELAY_SESSION_PROMPT_OPEN : otherwise

/**
 * A transaction's verified verdict on this request: executed, executed and reverted inside a
 * batch, mined in a block newer than the required finality, or superseded (the transaction ran
 * ANOTHER request of this signer at this nonce, so this one never ran and never can). Undefined
 * when the transaction is not a call to the pinned forwarder itself, its input does not decode,
 * or it does not prove which request spent this signer's nonce.
 *
 * The request that spent the nonce is this one exactly when its EIP-712 digest at that nonce is
 * the attempt's id. The signature bytes are not compared: one request signed twice is one request.
 */
type Verdict = {receipt: RelayReceipt} | {reverted: RelayReceipt} | {notFinal: string} | {superseded: Hex}
const trustAbi = parseAbi(['function isTrustedForwarder(address forwarder) view returns (bool)'])

async function verifiedOutcome(chain: TasraChainClient, attempt: RelayAttempt, hash: Hex, budget: Scope, finality: RelayFinality): Promise<Verdict | undefined> {
  const tx = await budget.run(() => chain.client.getTransaction({hash}))
  if (tx.to?.toLowerCase() !== attempt.forwarder.toLowerCase() || tx.value !== 0n) return
  const exact = tx.input.toLowerCase() === executeData(attempt).toLowerCase()
  const inside = exact ? undefined : carried(tx.input)
  if (!exact && !inside) return
  const receipt = await budget.run(() => chain.client.getTransactionReceipt({hash}))
  if (receipt.status !== 'success') return
  const executions: Execution[] = []
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== attempt.forwarder.toLowerCase()) continue
    try { executions.push(decodeEventLog({abi: relayForwarderAbi, eventName: 'ExecutedForwardRequest', data: log.data, topics: log.topics}).args) } catch { /* another event of the forwarder */ }
  }
  const mine = {signer: attempt.request.from, nonce: BigInt(attempt.request.nonce)}
  // `execute` reverts as a whole when the call fails or the request is invalid, so its success log for this signer and nonce is its own request's.
  const logged = executions.some(e => lower(e.signer) === lower(mine.signer) && e.nonce === mine.nonce && e.success)
  let spender: {entry?: BatchEntry; success: boolean; relied?: readonly BatchEntry[]} | undefined
  if (exact) spender = logged ? {success: true} : undefined
  else if (inside!.batch) spender = await batchSpender(attempt, inside!.requests, executions)
  else if (logged && await explains(attempt, inside!.requests[0]!, mine)) spender = {entry: inside!.requests[0]!, success: true}
  if (!spender) return
  const batch = !!inside?.batch
  // Another request spent the nonce when the entry that did has another digest than this attempt.
  const other = spender.entry !== undefined && entryDigest(attempt, spender.entry, mine.nonce).toLowerCase() !== attempt.id.toLowerCase() ? spender.entry : undefined
  if (batch || finality !== 'latest') {
    if (receipt.blockNumber === undefined || receipt.blockHash === undefined) return
    if (finality !== 'latest') {
      // The block must be at or below the chain's block of the required tag.
      const final = await budget.run(() => chain.client.getBlock({blockTag: finality}))
      if (receipt.blockNumber > final.number) return {notFinal: receipt.blockNumber.toString()}
    }
    // The receipt's block must still be the chain's block at its height.
    const block = await budget.run(() => chain.client.getBlock({blockNumber: receipt.blockNumber}))
    if (block.hash?.toLowerCase() !== receipt.blockHash.toLowerCase()) return
    // Rule (b) of the batch reading, for this request's own entry as for any other: every entry of
    // this signer the pairing relies on could run in that block. A batch passes over an expired
    // entry and one whose target does not trust the forwarder, and neither leaves a trace.
    const blockNumber = receipt.blockNumber, asked = new Set<string>()
    for (const entry of spender.relied ?? []) {
      // The forwarder still runs a request in the block whose time is its deadline.
      if (block.timestamp > BigInt(entry.deadline)) return
      // One read for each target, at the block of the batch. Addresses decoded from the calldata have one spelling.
      if (asked.has(entry.to)) continue
      asked.add(entry.to)
      const trusts = await budget.run(() => chain.client.readContract({address: entry.to, abi: trustAbi, functionName: 'isTrustedForwarder', args: [attempt.forwarder], blockNumber}))
        .catch(() => { budget.signal.throwIfAborted(); return false })
      if (trusts !== true) return
    }
  }
  if (other) return {superseded: hash}
  const result: RelayReceipt = {id: attempt.id, txHash: hash, gasUsed: Number(receipt.gasUsed), costWei: (receipt.gasUsed * receipt.effectiveGasPrice).toString(),
    ...(receipt.blockNumber !== undefined ? {blockNumber: receipt.blockNumber.toString()} : {}), ...(receipt.blockHash ? {blockHash: receipt.blockHash} : {}), finality}
  return spender.success ? {receipt: result} : {reverted: result}
}

/**
 * Reconciled relay outcome. A receipt proves execution. Expired means the deadline passed with the nonce unused. Superseded means another request of the signer spent the nonce: this one never ran and never can. Unresolvable means the nonce is spent and the forwarder's log of it lies beyond the blocks that are searched; execution remains unknown and must not be retried as a new operation.
 *
 * Every result that lets the call be signed again rests on something the chain shows: an unused
 * nonce at a block past the deadline, or the forwarder's own log of the nonce. A log that was not
 * found decides nothing: the outcome then stays unknown.
 */
export interface RelayReconciliation {
  /**
   * Verified successful execution receipt, when found.
   */
  receipt?: RelayReceipt
  /**
   * Whether the deadline passed while the request nonce remained unused.
   */
  expired: boolean
  /**
   * Whether the nonce is spent and its log lies beyond the blocks that are searched, leaving
   * execution unknown: the request's own lifetime holds more than 10000 blocks, or the blocks after
   * its deadline were searched up to 10000 blocks past `fromBlock` without finding the log.
   */
  unresolvable?: boolean
  /**
   * Verified execution inside a forwarder batch whose call reverted: the nonce is spent and the
   * call had no effect. A definitive failure, never to be reported as unknown.
   */
  reverted?: RelayReceipt
  /**
   * Another request of this signer spent the nonce, in the transaction named: this request never
   * ran and never can. Either that transaction carries the other request, or the forwarder logged
   * the nonce in a block whose time is past this request's deadline, where it refuses this
   * request. A definitive result, distinct from `expired` (there the nonce is still unused) and
   * from an unknown outcome (which throws or reads `unresolvable`).
   */
  superseded?: {txHash: Hex}
}

/**
 * Where a forwarded call stands before anything is signed for it. `free`: nothing stands in its
 * way and `submit` would sign it. `executed`: this very call already executed, in the request the
 * signer's fence or the store holds; `submit` returns that receipt and signs nothing. `resumes`:
 * its signed request is undecided and `submit` sends the same signed bytes again (with a relay
 * session or a per-request sponsorship).
 */
export type RelayCallStanding =
  | {
    /** Nothing stands in the way of the call, or its signed request is undecided and goes out again. */
    state: 'free' | 'resumes'
  }
  | {
    /** This very call already executed. */
    state: 'executed'
    /** Verified receipt of the request in which it executed. */
    receipt: RelayReceipt
  }

/** Blocks searched for the forwarder's log of a spent nonce, counted from the attempt's `fromBlock`, and the size of one log request. */
const SCAN_WINDOW = 10_000n, SCAN_CHUNK = 2_000n
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
/** The block ranges of at most `SCAN_CHUNK` blocks that cover `from` to `to` (both inclusive), oldest first. */
function* chunks(from: bigint, to: bigint): Generator<{fromBlock: bigint; toBlock: bigint}> {
  for (let at = from; at <= to; at += SCAN_CHUNK) yield {fromBlock: at, toBlock: at + SCAN_CHUNK - 1n < to ? at + SCAN_CHUNK - 1n : to}
}

/**
 * Refuse a stored forwarded attempt that is not what it claims to be, before anything is decided
 * from it: a well-formed record for this chain, whose id is the EIP-712 digest of its own request
 * under its own forwarder, signed by its sender with a signature the forwarder accepts. A record
 * nobody signed fails here, and so does one whose request, forwarder or id was changed after it
 * was signed.
 */
async function assertForwardAttempt(attempt: RelayAttempt, chainId: number, call?: {forwarder: Address; from: Address; to: Address; data: Hex}): Promise<void> {
  const r = attempt?.request
  if (!attempt || typeof attempt !== 'object' || !r || typeof r !== 'object' || !Number.isSafeInteger(attempt.chainId) ||
      typeof attempt.forwarder !== 'string' || !ADDRESS.test(attempt.forwarder) || typeof attempt.fromBlock !== 'string' || !/^\d{1,30}$/.test(attempt.fromBlock) ||
      typeof attempt.id !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(attempt.id) || typeof r.from !== 'string' || !ADDRESS.test(r.from) || typeof r.to !== 'string' || !ADDRESS.test(r.to) ||
      !Number.isSafeInteger(r.gas) || r.gas < 0 || !Number.isSafeInteger(r.nonce) || r.nonce < 0 || !Number.isSafeInteger(r.deadline) || r.deadline < 0 || r.deadline > 0xffff_ffff_ffff ||
      typeof r.data !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(r.data) || typeof r.signature !== 'string') throw new Error('Invalid stored relay attempt')
  // Offered for a call: it must be that call, of this signer, through the pinned forwarder, on this chain.
  if (call && (attempt.chainId !== chainId || lower(attempt.forwarder) !== lower(call.forwarder) || lower(r.from) !== lower(call.from) ||
      lower(r.to) !== lower(call.to) || lower(r.data) !== lower(call.data))) throw new Error('Persisted relay operation does not match this request')
  let digest: Hex
  // An address in a spelling the typed data refuses is no request either.
  try { digest = hashTypedData(typed(attempt)) } catch { throw new Error('Invalid stored relay attempt') }
  if (attempt.chainId !== chainId || digest !== attempt.id) throw new Error('Relay reconciliation domain or request mismatch')
  const signer = forwarderAccepts(r.signature) ? await recoverAddress({hash: digest, signature: r.signature}).catch(() => undefined) : undefined
  if (signer === undefined || lower(signer) !== lower(r.from)) throw new Error('The stored relay attempt is not signed by its sender with a signature the forwarder accepts')
}

/** Contracts of a deployment that take forwarded calls, in the order they are asked for their forwarder. */
const FORWARDED_CONTRACTS = ['KeyRegistry', 'Settlement', 'NodeRegistry', 'BondingCurve'] as const

/**
 * The forwarder a stored record names must be the deployment's own: another contract answers
 * `nonces` and logs what it likes. The first contract of the deployment that the reader's address
 * book names is asked whether it trusts that forwarder. A reader that names none of them cannot
 * ask, and is refused.
 */
async function assertDeploymentForwarder(chain: TasraChainClient, forwarder: Address, budget: Scope): Promise<void> {
  const book = chain.addresses as Partial<Record<string, unknown>> | undefined
  const contract = FORWARDED_CONTRACTS.map(name => book?.[name]).find((address): address is Address => typeof address === 'string' && ADDRESS.test(address))
  if (contract === undefined) throw new Error('The chain reader names no contract of the deployment (KeyRegistry, Settlement, NodeRegistry or BondingCurve), so the forwarder of a stored relay attempt cannot be checked')
  const trusted: unknown = await budget.run(() => chain.client.readContract({address: contract, abi: trustAbi, functionName: 'isTrustedForwarder', args: [forwarder]}))
  if (trusted !== true) throw new Error('The stored relay attempt names a forwarder that the deployment does not trust')
}

/**
 * The last block from `from` to `to` (both inclusive) whose time is not past `deadline`, or
 * `from - 1n` when there is none. Block times never decrease along a chain, so the search halves
 * the range at every read: a signed request or permit can take effect only up to that block.
 * @param timeOf Reads a block's time from the trusted chain.
 * @param deadline Unix seconds of the deadline.
 * @param from First block of the range.
 * @param to Last block of the range.
 */
export async function lastBlockInLifetime(timeOf: (blockNumber: bigint) => Promise<bigint>, deadline: bigint, from: bigint, to: bigint): Promise<bigint> {
  // Every block up to `inside` is in the lifetime; every block after `upTo` is past it.
  let inside = from - 1n, upTo = to
  while (inside < upTo) {
    const middle = inside + (upTo - inside + 1n) / 2n
    if (await timeOf(middle) > deadline) upTo = middle - 1n
    else inside = middle
  }
  return inside
}

/**
 * Whether the chain shows this signer's nonce spent where this request could not run: the pinned
 * forwarder's own log of the signer and nonce, in a successful transaction, in a block of the
 * chain being read whose time is past the request's deadline. The forwarder refuses the request in
 * such a block, so whatever spent the nonce there was another request; which one does not matter.
 */
async function spentPastDeadline(chain: TasraChainClient, attempt: RelayAttempt, hash: Hex, budget: Scope, head: bigint): Promise<boolean> {
  const receipt = await budget.run(() => chain.client.getTransactionReceipt({hash}))
  if (receipt.status !== 'success' || receipt.blockNumber === undefined || receipt.blockHash === undefined || receipt.blockNumber > head) return false
  const signer = lower(attempt.request.from), nonce = BigInt(attempt.request.nonce)
  const logged = receipt.logs.some(log => {
    if (lower(log.address) !== lower(attempt.forwarder)) return false
    try {
      const execution = decodeEventLog({abi: relayForwarderAbi, eventName: 'ExecutedForwardRequest', data: log.data, topics: log.topics}).args
      return lower(execution.signer) === signer && execution.nonce === nonce
    } catch { return false }
  })
  if (!logged) return false
  // The receipt's block must still be the chain's block at its height, and its own time decides.
  const block = await budget.run(() => chain.client.getBlock({blockNumber: receipt.blockNumber}))
  return block.hash?.toLowerCase() === receipt.blockHash.toLowerCase() && block.timestamp > BigInt(attempt.request.deadline)
}

/** Errors of `reconcile` that say the nonce is spent and the chain did not show by what: the request cannot run again, and whether it ran is unknown. */
const spentUnproven = new WeakSet<object>()

/** The outcome of an attempt that was checked where it entered: its chain, its id and its signature are the caller's to establish. */
async function reconcile(chain: TasraChainClient, attempt: RelayAttempt, budget: Scope, finality: RelayFinality = 'latest'): Promise<RelayReconciliation> {
  // Every read below is at this one block: with `safe` or `finalized`, a nonce spent or a deadline
  // passed in a newer block is not yet seen, so nothing newer is reported executed or expired.
  const head = await budget.run(() => chain.client.getBlock({blockTag: finality}))
  const nonce = await budget.run(() => chain.client.readContract({address: attempt.forwarder, abi: relayForwarderAbi, functionName: 'nonces', args: [attempt.request.from], blockNumber: head.number}))
  const signed = BigInt(attempt.request.nonce), deadline = BigInt(attempt.request.deadline)
  // An older `safe` or `finalized` block may not yet hold the signer's earlier requests; at `latest` a lower nonce is an anomaly.
  // Past the deadline it no longer matters: at this block the nonce is unused, and no later block can run the request.
  if (nonce < signed && finality === 'latest' && head.timestamp <= deadline) throw new RelayOutcomeUnknownError(attempt, 'Forwarder nonce moved backwards')
  // The nonce is unused at this block: expired when the block's own time is past the deadline, both read at one block.
  if (nonce <= signed) return {expired: head.timestamp > deadline}
  // The nonce is spent. That prevents this exact request executing again, but does not prove
  // whether its inner call ran: only the forwarder's log of this signer and nonce does. A log that
  // is not found proves nothing (a node can answer a log query from a backend that is behind), so
  // nothing below reads "never ran" from an empty answer.
  const start = BigInt(attempt.fromBlock)
  const logged = (range: {fromBlock: bigint; toBlock: bigint}) => budget.run(() => chain.client.getLogs({address: attempt.forwarder,
    event: relayForwarderAbi[2], args: {signer: attempt.request.from}, ...range, strict: true}))
  // First the request's own lifetime, whatever its age: it can run only in a block whose time is
  // not past its deadline, so a log of its execution is there or nowhere.
  const end = head.timestamp > deadline
    ? await lastBlockInLifetime(async blockNumber => (await budget.run(() => chain.client.getBlock({blockNumber}))).timestamp, deadline, start, head.number - 1n) : head.number
  // A lifetime of more blocks than are searched: report the gap without scanning indefinitely;
  // callers must preserve the original and must not infer permission for a new operation.
  if (end - start > SCAN_WINDOW) return {expired: false, unresolvable: true}
  for (const range of chunks(start, end)) {
    for (const log of await logged(range)) {
      if (log.args.nonce !== signed) continue
      const verdict = await verifiedOutcome(chain, attempt, log.transactionHash, budget, finality)
      if (verdict && 'receipt' in verdict) return {receipt: verdict.receipt, expired: false}
      if (verdict && 'reverted' in verdict) return {reverted: verdict.reverted, expired: false}
      // The chain shows what spent the nonce, and it was another request.
      if (verdict && 'superseded' in verdict) return {superseded: {txHash: verdict.superseded}, expired: false}
    }
  }
  // Then the blocks after the deadline, up to the bound: a log of the nonce there is another request's.
  const bound = start + SCAN_WINDOW, last = head.number < bound ? head.number : bound
  for (const range of chunks(end + 1n, last)) {
    for (const log of await logged(range)) {
      if (log.args.nonce === signed && await spentPastDeadline(chain, attempt, log.transactionHash, budget, head.number)) return {superseded: {txHash: log.transactionHash}, expired: false}
    }
  }
  // Blocks beyond the bound were not read: the log may be there.
  if (head.number > bound) return {expired: false, unresolvable: true}
  const unproven = new RelayOutcomeUnknownError(attempt, 'Nonce consumed without a matching successful forward request')
  spentUnproven.add(unproven)
  throw unproven
}

/**
 * Recover from a lost HTTP response or process restart using the trusted RPC, without broadcasting.
 *
 * The record is checked before anything is decided from it: it must be a well-formed attempt for
 * the chain read, its `id` must be the EIP-712 digest of its own request under its own forwarder,
 * and its signature must be its sender's, in the encoding the forwarder accepts. The first
 * contract of the deployment that the reader's address book names (`KeyRegistry`, `Settlement`,
 * `NodeRegistry` or `BondingCurve`) must trust the record's forwarder; a reader that names none of
 * them is refused. A record that fails is refused with an error; nothing is read from the forwarder it names.
 * @param chain Trusted reader for the chain on which the forward request may have executed.
 * @param attempt Persisted signed request and original log-scan start block.
 * @param timeoutMs Maximum reconciliation duration in milliseconds; defaults to 30000.
 * @param options Block tag to read the outcome at; `latest` when omitted.
 */
export async function reconcileRelayAttempt(chain: TasraChainClient, attempt: RelayAttempt, timeoutMs = 30_000, options: {finality?: RelayFinality} = {}): Promise<RelayReconciliation> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw new Error('Invalid reconciliation timeout')
  const finality = options.finality ?? 'latest'
  if (!FINALITIES.includes(finality)) throw new Error('Invalid relay finality')
  const budget = scope(timeoutMs)
  try {
    const chainId = await budget.run(() => chain.client.getChainId())
    await assertForwardAttempt(attempt, chainId)
    await assertDeploymentForwarder(chain, attempt.forwarder, budget)
    return await reconcile(chain, attempt, budget, finality)
  } finally { budget.close() }
}
const FINALITIES: readonly RelayFinality[] = ['latest', 'safe', 'finalized']

/**
 * One signer per instance. Serializes nonces and blocks new signatures after an uncertain result.
 * Submitters of one signer on one forwarder and chain share one queue and one fence within a process.
 *
 * Contract for an uncertain outcome (a lost relayer answer, a status of `unknown`, a relay
 * deadline): `submit` throws `RelayOutcomeUnknownError` carrying the signed attempt and its id.
 * Nothing was signed twice, and from then on nothing is signed for this signer in this process
 * while that request can still run. Before that point the IDENTICAL signed bytes may have been
 * offered to up to three approved providers, by design: the forwarder spends the request's nonce
 * once, so the same request cannot execute twice whoever sends it.
 *
 * The fence. A signed request fences its signer, on its forwarder and chain and for the whole
 * process, from the moment before the first endpoint receives it (a relayer's forward route, or
 * its voucher-intent route with a per-request sponsorship) until the chain decides it. Every
 * `submit` of that signer, on any submitter in the process, first reads the fenced request from the
 * chain, once and inside its own time limit:
 * - the fenced request is this very call (same target, calldata and label): executed returns that
 *   receipt and signs nothing; reverted throws `RelayExecutionRevertedError`; expired or
 *   superseded lets the call be signed anew; undecided throws `RelayOutcomeUnknownError` for the
 *   fenced request, and with a session or a sponsorship the same signed bytes are sent again;
 * - the fenced request is another call: decided in any of those four ways, the call goes on, and a
 *   request that ran keeps its result for the same call and for `reconcile()`;
 *   while it can still run, the call ends in `RelaySignerBusyError`, which says that nothing of
 *   this call was signed or sent and names the blocking request and its deadline.
 * A fenced request whose nonce the chain shows spent, without showing by what, cannot run again:
 * other submitters go on with other calls, while the same call, and every call on the submitter
 * that signed it, ends in `RelayOutcomeUnknownError` until `reconcile()` reads a verified result.
 * The fence holds within one process. Across processes and after a restart the application keeps
 * the stored attempts: reconcile every stored undecided attempt of a signer before sending for it.
 *
 * A request is confirmed from its own `execute` transaction or from a forwarder batch
 * (`executeBatch`) that carries this request, to the pinned forwarder, with the forwarder's
 * log for its signer and nonce. A request that executed inside a batch and whose call reverted is
 * a definitive failure: `submit` throws `RelayExecutionRevertedError` and the signer is free.
 * So is a request whose nonce another request of the signer spent: `submit` throws
 * `RelaySupersededError`, and the same call can be signed again.
 * @param chain Trusted chain reader used for nonce and receipt verification.
 * @param config Approved relay providers, pinned forwarder and recovery controls.
 * @param wallet Account-bound and chain-bound wallet that signs forward requests.
 * @param options Optional durable callback invoked before submitting a signed request.
 */
export function createRegisteredRelaySubmitter(chain: TasraChainClient, config: RegisteredRelayConfig, wallet: WalletClient<Transport, Chain, Account>,
  options: {persistAttempt?: (attempt: RelayAttempt) => Promise<void>} = {}) {
  if (!Array.isArray(config.approvals) || typeof config.transport?.request !== 'function' || typeof config.transport?.relayRequest !== 'function') {
    throw new Error('Relay requires approved registry profiles and a guarded RelayTransport; a URL alone is insufficient')
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(config.forwarder) || /^0x0{40}$/.test(config.forwarder)) throw new Error('Invalid pinned relay forwarder')
  const cfg = {...config, sponsorship: config.sponsorship && Object.freeze({...config.sponsorship}), approvals: config.approvals.map(a => Object.freeze({...a}))}
  if (cfg.sponsorship && (!/^0x[0-9a-fA-F]{64}$/.test(cfg.sponsorship.slotId) || /^0x0{64}$/.test(cfg.sponsorship.slotId) ||
      typeof cfg.sponsorship.authorize !== 'function' || typeof (cfg.persistAttempt ?? options.persistAttempt) !== 'function')) throw new Error('Relay sponsorship requires an approved slot, wallet authorization and durable persistence')
  const session = cfg.session
  if (session !== undefined && (cfg.sponsorship !== undefined || typeof session.acquire !== 'function' || typeof session.current !== 'function' || typeof session.invalidate !== 'function' ||
      typeof (cfg.persistAttempt ?? options.persistAttempt) !== 'function')) throw new Error('A relay session excludes per-request sponsorship and requires durable persistence')
  const timeout = cfg.timeoutMs ?? 120_000, pollMs = cfg.pollMs ?? 1_500, attemptMs = cfg.attemptMs ?? 10_000, busyRetries = cfg.busyRetries ?? 3
  const attempts = cfg.maxAttempts ?? Math.min(3, cfg.approvals.length)
  const finality = cfg.finality ?? 'latest', signTimeout = cfg.signTimeoutMs
  if (!cfg.approvals.length || cfg.approvals.length > 16 || cfg.approvals.some(a => a.serviceType !== SERVICE_TYPES.gasRelayer) ||
    !Number.isInteger(attempts) || attempts < 1 || attempts > 3 || attempts > cfg.approvals.length ||
    !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000 || !Number.isSafeInteger(pollMs) || pollMs < 10 ||
    !Number.isSafeInteger(attemptMs) || attemptMs < 1 || attemptMs > 30_000 || !Number.isSafeInteger(busyRetries) || busyRetries < 0 || busyRetries > 5 ||
    !FINALITIES.includes(finality) || signTimeout !== undefined && (!Number.isSafeInteger(signTimeout) || signTimeout < 1 || signTimeout > 900_000) ||
    cfg.signer !== undefined && (cfg.signer === null || typeof cfg.signer !== 'object')) throw new Error('Invalid registered relayer policy')
  const exchange = (url: string, options: {body?: Uint8Array; maxBytes: number; signal: AbortSignal}): Promise<RelayHttpResponse> =>
    cfg.transport.relayExchange ? cfg.transport.relayExchange(url, options)
      // A transport without status reporting: a 422 body still names the refusal; assume the relayer's 1 s hint.
      : cfg.transport.relayRequest(url, options).then(bytes => ({status: 422, body: bytes, retryAfterMs: 1_000}))
  /** A request that left this process. `decided` once the chain showed its result; until then it is held by the submitter that signed it or took it over, and it is the lane's fence unless a newer request replaced it there. */
  type Fence = {attempt: RelayAttempt; decided: boolean}
  // One forwarded request at a time for each (chain, forwarder, signer) in this process, whichever
  // submitter asks: the forwarder nonce is read, signed and settled inside one turn of the lane, and
  // the lane's fence outlives the turn. Two submitters of one wallet would otherwise read the same
  // nonce and sign it twice, and only one of the two requests can ever run.
  const laneKey = `${wallet.chain.id}|${cfg.forwarder}|${wallet.account.address}`.toLowerCase()
  // The undecided request this submitter signed or took over.
  let held: Fence | undefined
  // Requests it held before that one, which ran while another call was being made: their result is still owed.
  const owed = new Set<Fence>()
  // Take the lane's fence. One that still stands there has its nonce spent, or no other request would be sent:
  // the lane remembers it for the same call.
  const take = (lane: RelayLane<Fence>, fence: Fence): void => {
    if (lane.fence && lane.fence !== fence) lane.untold.add(lane.fence)
    lane.untold.delete(fence)
    lane.fence = fence
    if (held && held !== fence && !held.decided) owed.add(held)
    held = fence
  }
  // Its nonce is spent: it stands in the way of the same call only, until that call or `reconcile()` is told its result.
  const remember = (lane: RelayLane<Fence>, fence: Fence): void => {
    if (lane.fence === fence) lane.fence = undefined
    lane.untold.add(fence)
  }
  // The caller knows the result, or the request never ran and there is none to tell.
  const decide = (fence: Fence): void => { fence.decided = true; liftRelayLaneFence(laneKey, fence); owed.delete(fence); if (held === fence) held = undefined }
  /** The request whose outcome this submitter still owes: the undecided one, else one that another call read in passing. */
  const outstanding = (): Fence | undefined => {
    if (held?.decided) held = undefined
    for (const fence of owed) if (fence.decided) owed.delete(fence)
    return held ?? owed.values().next().value
  }
  const sameCall = (of: RelayAttempt, to: Address, data: Hex, label: string): boolean =>
    lower(of.request.to) === lower(to) && lower(of.request.data) === lower(data) && (of.request.label ?? '') === label
  const onChain = async (budget: Scope): Promise<number> => {
    const chainId = await budget.run(() => chain.client.getChainId())
    if (chainId !== wallet.chain.id || cfg.approvals.some(a => a.chainId !== chainId) || session && session.chainId !== chainId) throw new Error('Relay chain mismatch')
    return chainId
  }

  /**
   * Where a call stands before anything is signed for it, read from the chain inside a turn of the
   * lane. First the requests of this very call: the ones the lane knows, then the one the store
   * offers. They answer for the call, whatever else is in its way: another request of the signer can
   * only hold it up, and a call with a signed request of its own is never reported as one that has none. Resolves to the receipt of this very call when it already
   * executed (and leaves it standing: whoever tells the caller lifts it), to the signed request to
   * send again when it is undecided and may be re-sent, and to nothing when the call is free to be
   * signed. Throws when the call may not go on.
   * With `look`, a request of this call that can no longer run and is not accounted for does not
   * become this submitter's: asking alone must not keep it from signing other calls.
   */
  async function stands(lane: RelayLane<Fence>, budget: Scope, chainId: number, to: Address, data: Hex, label: string, look: boolean): Promise<{receipt: RelayReceipt; fence?: Fence} | {again: Fence} | undefined> {
    outstanding()
    const unknown = (of: Fence, error: unknown): RelayOutcomeUnknownError => error instanceof RelayOutcomeUnknownError && error.attempt === of.attempt ? error
      : new RelayOutcomeUnknownError(of.attempt, error instanceof Error ? error.message : String(error))
    // This call has a request whose outcome is not known: it is the signer's, here and in every later call.
    const own = (fence: Fence): void => {
      if (!look) {
        if (held && held !== fence) owed.add(held)
        held = fence
      }
      if (lane.fence === undefined) lane.fence = fence
    }
    let again: Fence | undefined
    for (const fence of new Set([held, lane.fence, ...lane.untold])) {
      if (!fence || !sameCall(fence.attempt, to, data, label)) continue
      let result: RelayReconciliation
      try { result = await reconcile(chain, fence.attempt, budget, finality) } catch (error) { own(fence); throw unknown(fence, error) }
      if (result.receipt) return {receipt: result.receipt, fence}
      if (result.reverted) { decide(fence); throw new RelayExecutionRevertedError(fence.attempt, result.reverted) }
      if (result.expired || result.superseded) { decide(fence); continue }
      // The nonce is spent and its log is out of reach: unknown execution never authorizes a replacement of the same call.
      if (result.unresolvable) { own(fence); throw new RelayOutcomeUnknownError(fence.attempt) }
      again = fence
    }
    // The request of another call that can still run, or may: nothing is signed while it stands.
    let blocked: {by: {id: Hex; deadline: number}; reason?: string} | undefined
    for (const fence of new Set([held, lane.fence])) {
      if (!fence || fence === again || sameCall(fence.attempt, to, data, label)) continue
      const holder = held === fence, by = {id: fence.attempt.id, deadline: fence.attempt.request.deadline}
      let result: RelayReconciliation
      try { result = await reconcile(chain, fence.attempt, budget, finality) } catch (error) {
        // Not read, or read with the nonce spent and nothing to show by what.
        if (!spentUnproven.has(error as object)) blocked ??= {by, reason: `it could not be read from the chain: ${error instanceof Error ? error.message : String(error)}`}
        else if (holder) throw error
        continue
      }
      // It ran, and this call is not the one to tell: the same call and `reconcile()` still report it.
      if (result.receipt || result.reverted) remember(lane, fence)
      else if (result.expired || result.superseded) decide(fence)
      // The submitter that signed a request it cannot account for signs nothing more.
      else if (result.unresolvable) { if (holder) throw new RelayOutcomeUnknownError(fence.attempt) }
      else {
        // Undecided, with its nonce unused: it can still run.
        if (lane.fence === undefined) lane.fence = fence
        blocked ??= {by}
      }
    }
    // The store is asked even so: "nothing of this call was signed" is true only when it has no record either.
    if (!again) {
      // A record of this call that is still being written comes first: written later, it would replace the record of what is signed next.
      for (const write of lane.writes) if (sameCall(write.attempt as RelayAttempt, to, data, label)) await budget.run(() => write.ended)
      const from = wallet.account.address
      const previous = await budget.run(async () => cfg.resumeAttempt?.({chainId, forwarder: cfg.forwarder, from, to, data, label}))
      if (previous) {
        await assertForwardAttempt(previous, chainId, {forwarder: cfg.forwarder, from, to, data})
        const fence: Fence = {attempt: Object.freeze({...previous, request: Object.freeze({...previous.request})}), decided: false}
        let result: RelayReconciliation
        try { result = await reconcile(chain, fence.attempt, budget, finality) } catch (error) { own(fence); throw unknown(fence, error) }
        if (result.receipt) return {receipt: result.receipt}
        if (result.unresolvable) { own(fence); throw new RelayOutcomeUnknownError(fence.attempt) }
        // A request that reverted inside a batch spent its nonce and had no effect, and one that expired or lost its nonce to another request never ran: each may be replaced.
        if (!result.expired && !result.reverted && !result.superseded) again = fence
      }
    }
    if (blocked) throw again ? new RelayOutcomeUnknownError(again.attempt, `The signer is held by another undecided request (${blocked.by.id})`) : new RelaySignerBusyError(blocked.by, blocked.reason)
    if (!again) return undefined
    // Whoever sent it and whenever: from here on it fences the signer in this process.
    take(lane, again)
    if (!cfg.sponsorship && !session) throw new RelayOutcomeUnknownError(again.attempt)
    return {again}
  }

  /**
   * Where a call stands, without signing or sending anything: what `submit` would decide for it
   * from the fence and from the stored attempt, read under the same turn of the signer's lane.
   * Throws exactly what `submit` would throw before signing (`RelayOutcomeUnknownError`,
   * `RelaySignerBusyError`, `RelayExecutionRevertedError`). An executed request of this call is
   * left as it is, so that `submit` still returns its receipt.
   * @param to Target of the call.
   * @param data Calldata of the call.
   * @param label Operation label; the submitter's default when omitted.
   */
  const standing = (to: Address, data: Hex, label?: string): Promise<RelayCallStanding> => inRelayLane<Fence, RelayCallStanding>(laneKey, async lane => {
    const budget = scope(timeout)
    try {
      const found = await stands(lane, budget, await onChain(budget), to, data, label ?? cfg.label ?? '', true)
      return !found ? {state: 'free'} : 'receipt' in found ? {state: 'executed', receipt: found.receipt} : {state: 'resumes'}
    } finally { budget.close() }
  })

  /**
   * Forward one call.
   * @param to Target of the call.
   * @param data Calldata of the call.
   * @param label Operation label; the submitter's default when omitted.
   * @param journal Awaited once, before anything new is signed or sent and before an earlier result
   * of this call is returned, for an application that records the step. It is not called when the
   * call is refused with nothing of its own signed (`RelaySignerBusyError`, or a chain or store that
   * could not be read), so such a step is never recorded. It is called before
   * `RelayOutcomeUnknownError` for an earlier request of this very call. Its failure ends the call.
   */
  const submit = (to: Address, data: Hex, label?: string, journal?: () => Promise<void>): Promise<RelayReceipt> =>
    inRelayLane<Fence, RelayReceipt>(laneKey, lane => forward(lane, to, data, label ?? cfg.label ?? '', journal))

  async function forward(lane: RelayLane<Fence>, to: Address, data: Hex, label: string, journal?: () => Promise<void>): Promise<RelayReceipt> {
    const budget = scope(timeout)
    let attempt: RelayAttempt | undefined
    // The fence of the request this call sends, from the moment before an endpoint receives it.
    let fence: Fence | undefined
    // Whether the forward route was sent the request in this call: from then on a failure leaves its outcome unknown.
    let forwarded = false
    // Set when the request was seen mined in a block newer than the required finality.
    let notFinal: string | undefined
    const release = (): void => { forwarded = false; if (fence) decide(fence) }
    // A verified result releases the signer: executed, executed-and-reverted in a batch, expired unused, or its nonce spent by another request.
    const settled = (of: RelayAttempt, result: RelayReconciliation): RelayReceipt | undefined => {
      if (result.receipt) { release(); return result.receipt }
      if (result.reverted) { release(); throw new RelayExecutionRevertedError(of, result.reverted) }
      if (result.expired) { release(); throw new Error('Forward request expired without execution') }
      if (result.superseded) { release(); throw new RelaySupersededError(of, result.superseded.txHash) }
      return undefined
    }
    // The request is about to leave this process: it fences the signer until the chain decides it.
    const raise = (of: RelayAttempt): void => {
      if (fence) fence.attempt = of
      else fence = {attempt: of, decided: false}
      take(lane, fence)
    }
    try {
      const chainId = await onChain(budget)
      const from = wallet.account.address
      // The journal has a limit of its own: a chain that used up this call's time must not keep the step from being recorded.
      const step = async (): Promise<void> => {
        if (!journal) return
        const own = scope(timeout)
        try { await own.run(journal) } finally { own.close() }
      }
      const found = await stands(lane, budget, chainId, to, data, label, false).catch(async (error: unknown) => {
        // The step has a signed request: the application records it before it learns that its outcome is unknown.
        // A journal that fails here does not hide that outcome, which the error carries with the request.
        if (error instanceof RelayOutcomeUnknownError && sameCall(error.attempt, to, data, label)) await step().catch(() => {})
        throw error
      })
      // Recorded before the result is told: a journal that fails leaves the result to be asked for again.
      await step()
      if (found && 'receipt' in found) { if (found.fence) decide(found.fence); return found.receipt }
      // It left this process before: until the chain decides it, no failure below says that nothing was sent.
      if (found) { fence = found.again; attempt = fence.attempt; forwarded = true }
      const candidates = cfg.approvals.slice(0, attempts)
      // The endpoint of a provider that authenticates and advertises the forward route, or nothing.
      const authenticate = async (approval: ServiceApproval): Promise<string | undefined> => {
        try {
          const authenticated = await budget.run(() => authenticateApprovedService(chain, approval, {
            request: (url, opts) => cfg.transport.request(url, {...opts, signal: AbortSignal.any([opts.signal, budget.signal])}),
          }))
          if (!authenticated.manifest.capabilities.includes('relay-forward')) throw new Error('Service does not advertise relay-forward')
          return authenticated.record.endpoint
        } catch { budget.signal.throwIfAborted(); return undefined }
      }
      const sessionIntent = (endpoint: string) => (intentBody: Uint8Array, intentSignal: AbortSignal): Promise<Uint8Array> =>
        cfg.transport.relayRequest(endpoint + '/v1/relay/voucher-session-intent', {body: intentBody, maxBytes: 65_536, signal: intentSignal})
      // With a relay session, everything that can fail without sending happens BEFORE the wallet is
      // asked: the first usable provider is authenticated and a usable voucher is in hand. A failure
      // here has signed nothing, stored nothing and sent nothing, and is a plain error.
      let first: {index: number; endpoint: string} | undefined
      if (session) {
        for (const [index, approval] of candidates.entries()) {
          const endpoint = await authenticate(approval)
          if (endpoint !== undefined) { first = {index, endpoint}; break }
        }
        if (!first) throw new Error('No approved relayer authenticated')
        const intent = sessionIntent(first.endpoint)
        // Presenting is the holder's step: the relay clock stops for it, and the request is signed afterwards with its full lifetime.
        if (!session.current({intent})) await budget.beyond(RELAY_SESSION_PRESENT_LIMIT_MS, sessionLimit(session, 'The relay session did not present within its limit'), signal => session.acquire({signal, intent}))
      }
      if (!attempt) {
      const fromBlock = await budget.run(() => chain.client.getBlockNumber({cacheTime: 0}))
      const nonce = await budget.run(() => chain.client.readContract({address: cfg.forwarder, abi: relayForwarderAbi, functionName: 'nonces', args: [from]}))
      // The inner call is estimated without an ABI, so viem cannot name a custom error; decode it, or a
      // deployment that refuses the write (CommitRevealRequired(), say) reads as an unexplained revert.
      const estimate = await budget.run(() => chain.client.estimateGas({account: from, to, data}))
        .catch(e => {throw revertError(e, 'relay: the inner call reverts at estimation')})
      const gas = estimate + estimate / 4n + 10_000n
      if (nonce > BigInt(Number.MAX_SAFE_INTEGER) || gas > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Relay nonce or gas exceeds the exact JSON integer range')
      // A separate signing limit extends the signed deadline by that limit: however long the wallet takes, 300 s remain to relay.
      const request: RelayAttempt['request'] = {from, to, value: '0', gas: Number(gas), nonce: Number(nonce),
        deadline: Math.floor(Date.now() / 1000) + 300 + (signTimeout === undefined ? 0 : Math.ceil(signTimeout / 1000)), data, signature: '0x', label}
      const unsigned = {chainId, forwarder: cfg.forwarder, request}
      const abortable = cfg.signer?.signTypedData?.bind(cfg.signer)
      const sign = (signal: AbortSignal): Promise<Hex> => abortable ? abortable(typed(unsigned), signal) : wallet.signTypedData({account: wallet.account, ...typed(unsigned)})
      // With its own limit, signing runs with the relay clock stopped; the full relay budget starts once the signature is in.
      const signature = signTimeout === undefined ? await budget.run(() => sign(budget.signal))
        : await budget.beyond(signTimeout, 'The wallet did not sign the forward request within the signing limit', sign)
      if (abortable && (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature) ||
          (await recoverAddress({hash: hashTypedData(typed(unsigned)), signature})).toLowerCase() !== from.toLowerCase())) throw new Error('The abortable signer did not return a signature by the relay wallet account')
      request.signature = signature
      attempt = Object.freeze({...unsigned, request: Object.freeze(request), fromBlock: fromBlock.toString(), id: hashTypedData(typed(unsigned))})
      }
      let body: Uint8Array = new TextEncoder().encode(JSON.stringify(attempt.request))
      if (body.length > 65_536) throw new Error('Relay request too large')
      // The application can durably store this handle before any endpoint receives it.
      const persist = cfg.persistAttempt ?? options.persistAttempt
      const store = async (of: RelayAttempt): Promise<void> => { if (persist) await budget.run(() => inRelayLaneStore(laneKey, of, () => persist(of))) }
      await store(attempt)
      let contacted = false
      let refusal: string | undefined
      // One re-presentation per request: a second voucher refusal is a refusal, not a loop.
      let voucherRenewed = false
      for (const [index, approval] of candidates.entries()) {
        // A provider before the first usable one already refused to authenticate, before the signature.
        if (first && index < first.index) continue
        if (contacted) {
          const done = settled(attempt, await reconcile(chain, attempt, budget, finality))
          if (done) return done
        }
        // The provider authenticated before the signature receives the request at once; later ones are authenticated when their turn comes.
        const found = first?.index === index ? first.endpoint : await authenticate(approval)
        if (found === undefined) continue
        const endpoint = found
        if (cfg.sponsorship) {
          if (!attempt.voucher) {
            const intentBody = new TextEncoder().encode(JSON.stringify({kind: 'forward', ...attempt.request}))
            // The intent request carries the signed request: it has left this process once this is sent.
            raise(attempt)
            const bytes = await budget.run(() => cfg.transport.relayRequest(endpoint + '/v1/relay/voucher-intent', {body: intentBody, maxBytes: 65_536, signal: budget.signal}))
            if (bytes.length > 65_536) throw new Error('Relay voucher intent too large')
            const intent: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
            assertRelayVoucherIntent(intent, attempt, cfg.sponsorship.slotId)
            // The relay deadline does not run while the wallet asks the user and completes the voucher
            // session; the full budget starts after it. Consent is bounded by the signed request
            // itself, keeping time to forward it before it expires.
            const consentMs = attempt.request.deadline * 1000 - Date.now() - SPONSORSHIP_FORWARD_RESERVE_MS
            if (consentMs <= 0) throw new Error('The signed forward request expires before sponsorship could be approved; retry once it has expired')
            const voucher = JSON.parse(JSON.stringify(await budget.beyond(consentMs, 'Sponsorship was not approved before the signed forward request expires',
              signal => cfg.sponsorship!.authorize({attempt: attempt!, intent, signal})))) as unknown
            assertRelayVoucher(voucher, attempt, cfg.sponsorship.slotId)
            const freeze = (value: object): void => { for (const child of Object.values(value) as unknown[]) if (child && typeof child === 'object') freeze(child); Object.freeze(value) }
            freeze(voucher)
            attempt = Object.freeze({...attempt, voucher})
            raise(attempt)
          }
          assertRelayVoucher(attempt.voucher, attempt, cfg.sponsorship.slotId)
          body = new TextEncoder().encode(JSON.stringify({...attempt.request, voucher: attempt.voucher}))
          if (body.length > 65_536) throw new Error('Relay request too large')
          // The voucher and original forward signature are retained together before any gas can be spent.
          await store(attempt)
        }
        // With a relay session the body carries the session's current voucher and this request's
        // proof. The signed request itself never changes: the same signature goes out under every voucher.
        let sent: {grant: RelaySessionGrant; body: Uint8Array} | undefined
        const sessionBody = async (of: RelayAttempt): Promise<Uint8Array> => {
          const intent = sessionIntent(endpoint)
          // The voucher in hand is sent as long as it can be; a renewal that is due starts in the background.
          let grant = session!.current({intent})
          if (!grant) {
            // No usable voucher (a relayer refused it, or it lapsed while the wallet signed): presenting
            // is the holder's step. The relay clock stops for it, bounded by the signed request itself,
            // and the full budget starts once the voucher is in.
            const limit = of.request.deadline * 1000 - Date.now() - SPONSORSHIP_FORWARD_RESERVE_MS
            if (limit <= 0) throw new Error('The signed forward request expires before the relay session could present; retry once it has expired')
            grant = await budget.beyond(limit, sessionLimit(session!, 'The relay session did not present before the signed forward request expires'), signal => session!.acquire({signal, intent}))
          }
          if (sent?.grant !== grant) {
            const bytes = new TextEncoder().encode(JSON.stringify({...of.request, voucher: grant.voucher, voucher_session: await budget.run(() => grant!.prove(of.id))}))
            if (bytes.length > 65_536) throw new Error('Relay request too large')
            sent = {grant, body: bytes}
          }
          return sent.body
        }
        // The voucher is in hand before the signed request leaves: a presentation that fails here has sent nothing.
        if (session) body = await sessionBody(attempt)
        raise(attempt)
        forwarded = contacted = true
        // A busy refusal (full lane/journal, unavailable shared budget) is answered before anything
        // is journaled. Re-send the IDENTICAL signed bytes after the requested wait: the forwarder
        // spends this nonce once, so a repeat can never execute the call twice. Nothing is re-signed.
        let busySends = 0, busyWaited = 0
        // Returns the reason when this provider refused the request outright; undefined otherwise.
        const post = async (): Promise<string | undefined> => {
          for (;;) {
            let busy: {retryAfterMs?: number} | undefined
            if (session) body = await sessionBody(attempt!)
            try {
              const reply = await budget.run(() => exchange(endpoint + '/v1/relay/forward', {body, maxBytes: 4_096, signal: budget.signal}))
              const refused = definitiveRefusal(reply)
              if (refused !== undefined) {
                // The client rule: a voucher refusal reserved nothing, so present again and send the
                // same signed request under the new voucher. Its forwarder nonce lets it run once.
                if (session && sent && isRelayVoucherRefusal(refused) && !voucherRenewed) { voucherRenewed = true; session.invalidate(sent.grant); continue }
                return refused
              }
              busy = busyRefusal(reply)
            } catch { budget.signal.throwIfAborted() }
            if (!busy) return undefined
            const delay = retryDelayMs(busySends, busy.retryAfterMs ?? 1_000, {maxAttempts: busyRetries + 1, maxDelayMs: 10_000, maxTotalWaitMs: 10_000}, busyWaited)
            if (delay === undefined) return undefined
            busySends++; busyWaited += delay
            await budget.run(() => new Promise(resolve => setTimeout(resolve, delay)))
          }
        }
        const refused = await post()
        // A definitive refusal was answered before anything was journaled: nothing to watch here.
        // Fail over (reconciling first, as for any contacted provider), or stop with its reason.
        if (refused !== undefined) { refusal = refused; continue }
        // attemptMs is the failover window to the NEXT provider. The last provider has no successor, so its
        // accepted request is watched for the rest of the relay budget rather than declared unknown early
        // (a single approved relayer serialising several applications mined the call after 18 s).
        const until = index < candidates.length - 1 ? Date.now() + attemptMs : Number.POSITIVE_INFINITY
        do {
          let reverted: RelayReceipt | undefined
          // A lost POST response still has a deterministic status ID.
          try {
            const bytes = await budget.run(() => cfg.transport.relayRequest(endpoint + '/v1/relay/' + attempt!.id, {maxBytes: 4_096, signal: budget.signal}))
            if (bytes.length > 4_096) throw new Error('Relay status too large')
            const status = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)) as {id: string; tx_hash?: Hex; state: string}
            if (status.id !== attempt.id) throw new Error('Relay status request mismatch')
            if (status.state === 'mined' && /^0x[0-9a-fA-F]{64}$/.test(status.tx_hash ?? '')) {
              // The relayer's word is only a pointer: the transaction is read and matched on the trusted chain.
              const verdict = await verifiedOutcome(chain, attempt, status.tx_hash!, budget, finality)
              if (verdict && 'receipt' in verdict) { release(); return verdict.receipt }
              if (verdict && 'reverted' in verdict) reverted = verdict.reverted
              if (verdict && 'notFinal' in verdict) notFinal = verdict.notFinal
            }
            // A verified revert is definitive: it is thrown below, outside this catch. Its status is `mined`, which neither branch here matches.
            if (status.state === 'rejected' && isRelayBusyReason((status as {reason?: unknown}).reason) && busySends < busyRetries) {
              // Same identical bytes; counted against the same per-provider busy budget.
              busySends++
              await budget.run(() => new Promise(resolve => setTimeout(resolve, Math.min(1_000, Math.max(1, until - Date.now())))))
              await post()
            } else if (['failed', 'rejected', 'unknown'].includes(status.state)) break
          } catch {
            budget.signal.throwIfAborted()
            // A lost or unreadable status fails over to the next provider; the last one is reconciled on chain.
            if (index < candidates.length - 1) break
          }
          if (reverted) { release(); throw new RelayExecutionRevertedError(attempt, reverted) }
          const result = await reconcile(chain, attempt, budget, finality)
          const done = settled(attempt, result)
          if (done) return done
          // A nonce spent beyond the log window is a final verdict: stop watching, keep the original.
          if (result.unresolvable) break
          await budget.run(() => new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(1, until - Date.now())))))
        } while (Date.now() < until)
      }
      if (!contacted) throw new Error('No approved relayer authenticated')
      const done = settled(attempt, await reconcile(chain, attempt, budget, finality))
      if (done) return done
      throw new RelayOutcomeUnknownError(attempt, refusal === undefined ? undefined : `relayer refused: ${refusal}`)
    } catch (error) {
      // Mined, but in a block newer than the required finality: neither executed nor lost yet.
      if (forwarded && attempt) throw new RelayOutcomeUnknownError(attempt, notFinal !== undefined ? `Mined in block ${notFinal}, which is not yet ${finality}` : error instanceof Error ? error.message : undefined)
      throw error
    } finally {
      budget.close()
    }
  }
  return {submit, standing,
    /** The request this submitter signed or took over and whose outcome nobody was told: the undecided one, else one that ran while another call was being made. */
    pendingAttempt: (): RelayAttempt | undefined => outstanding()?.attempt,
    /** Read the outcome of the request that `pendingAttempt()` names from the chain; a verified result releases the signer for the whole process. Several requests can be owed: call it until it returns `undefined`. */
    async reconcile(): Promise<RelayReconciliation | undefined> {
      const current = outstanding()
      if (!current) return undefined
      const budget = scope(30_000)
      try {
        if (await budget.run(() => chain.client.getChainId()) !== current.attempt.chainId) throw new Error('Relay reconciliation domain or request mismatch')
        const result = await reconcile(chain, current.attempt, budget, finality)
        // Only verified execution, a verified revert inside a batch, a proven unused expired nonce or a nonce another request spent releases the signer.
        if (result.receipt || result.expired || result.reverted || result.superseded) decide(current)
        return result
      } finally { budget.close() }
    },
  }
}
