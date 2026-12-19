// The relayer's raw route: a call whose calldata carries its own authorisation (an EIP-2612
// `permit`, say), sent by the relayer's hot key as an ordinary transaction.
//
// A raw call is NOT a forwarded call. No forwarder executes it, so nothing on chain names the
// envelope: there is no forwarder nonce to read and no forwarder event to match. Two consequences
// shape this module. The caller supplies the proof of the outcome (a chain read that answers
// executed / can no longer execute / undecided), and the same signed bytes go to ONE provider
// unless the caller declares that the chain itself lets the call run once.

import {concat, hashMessage, keccak256, numberToHex, pad, recoverAddress, stringToHex, type Account, type Address, type Chain, type Hex, type Transport, type WalletClient} from 'viem'
import type {TasraChainClient} from './client.js'
import {authenticateApprovedService} from './serviceIdentity.js'
import {SERVICE_TYPES, type ServiceApproval} from './services.js'
import {retryDelayMs} from '../retry.js'
import {assertVoucherBinding, assertVoucherIntentBinding, type RelayVoucher, type RelayVoucherIntent} from './relayVoucher.js'
import {isRelayVoucherRefusal, RELAY_SESSION_PRESENT_LIMIT_MS, type RelaySession, type RelaySessionGrant} from './relaySession.js'
import {bounded, busyRefusal, definitiveRefusal, isRelayBusyReason, scope, sessionLimit, type RelayAbortableSigner, type RelayFinality, type RelayHttpResponse, type RelayTransport, type Scope} from './registeredRelay.js'
import {anySignal} from '../internal/anySignal.js'

/** Domain of the envelope a raw relay request is signed under. */
export const RELAY_ENVELOPE_DOMAIN = 'keykeeper/relay-envelope/v1'
/** Time a signed raw request keeps after sponsorship approval, for the POST, mining and the outcome read. */
const RAW_RELAY_RESERVE_MS = 60_000
/** What a `void` proof says about a request: nothing about whether its call ran earlier. */
const VOID = 'Raw relay request can no longer take effect'
/** How long what `ready()` prepared serves the submission that follows: the longest signing limit a submitter admits. */
const PREPARED_FRESH_MS = 900_000
const U64_MAX = (1n << 64n) - 1n
const ADDRESS = /^0x[0-9a-fA-F]{40}$/, HASH = /^0x[0-9a-fA-F]{64}$/, DATA = /^0x(?:[0-9a-fA-F]{2})*$/
const FINALITIES: readonly RelayFinality[] = ['latest', 'safe', 'finalized']
const word = (value: number | bigint, name: string, max = U64_MAX): Hex => {
  const n = BigInt(value)
  if (n < 0n || n > max) throw new Error(`Relay envelope ${name} is out of range`)
  return numberToHex(n, {size: 32})
}

/**
 * The 32-byte hash a raw relay request's signer signs as an EIP-191 personal message:
 * `keccak256(keccak256("keykeeper/relay-envelope/v1") ‖ chain id ‖ to ‖ keccak256(data) ‖ value ‖
 * deadline ‖ nonce)`, every scalar a 32-byte big-endian word and the address left-padded.
 * @param chainId Chain the call is for.
 * @param to Target contract.
 * @param data Exact calldata.
 * @param deadline Unix seconds after which the relayer no longer sends the call.
 * @param nonce Caller-chosen envelope nonce.
 * @param value Native value; the relayer sponsors zero only.
 */
export function relayEnvelopeHash(chainId: number | bigint, to: Address, data: Hex, deadline: number | bigint, nonce: number | bigint, value: bigint = 0n): Hex {
  if (!ADDRESS.test(to) || !DATA.test(data)) throw new Error('Invalid relay envelope target or calldata')
  return keccak256(concat([keccak256(stringToHex(RELAY_ENVELOPE_DOMAIN)), word(chainId, 'chain id'), pad(to, {size: 32}), keccak256(data),
    word(value, 'value', (1n << 128n) - 1n), word(deadline, 'deadline'), word(nonce, 'nonce')]))
}

/**
 * The envelope digest the relayer recovers the signer from: the EIP-191 digest of
 * {@link relayEnvelopeHash}. A per-request voucher is bound to this digest.
 * @param chainId Chain the call is for.
 * @param to Target contract.
 * @param data Exact calldata.
 * @param deadline Unix seconds after which the relayer no longer sends the call.
 * @param nonce Caller-chosen envelope nonce.
 * @param value Native value; the relayer sponsors zero only.
 */
export function relayEnvelopeDigest(chainId: number | bigint, to: Address, data: Hex, deadline: number | bigint, nonce: number | bigint, value: bigint = 0n): Hex {
  return hashMessage({raw: relayEnvelopeHash(chainId, to, data, deadline, nonce, value)})
}

/**
 * The id of a raw relay request: `keccak256(signer ‖ envelope digest)`. The envelope digest names
 * no signer, so the id is what the relayer journals and what a relay-session proof covers.
 * @param signer Account that signed the envelope.
 * @param digest Envelope digest from {@link relayEnvelopeDigest}.
 */
export function relayRawRequestId(signer: Address, digest: Hex): Hex {
  if (!ADDRESS.test(signer) || !HASH.test(digest)) throw new Error('Invalid raw relay request identity')
  return keccak256(concat([signer, digest]))
}

/**
 * JSON-safe record of one signed raw relay request. Persist it before the first POST; its own
 * shape, distinct from a forwarded `RelayAttempt`. It never holds a session key or a session proof.
 */
export interface RelayRawAttempt {
  /** Discriminates this record from a forwarded attempt. */
  kind: 'raw'
  /** Wallet voucher bound to this request's envelope digest, when sponsored per request. */
  voucher?: RelayVoucher
  /** Chain bound into the signed envelope. */
  chainId: number
  /** Decimal block number read before signing; an outcome proof may scan from it. */
  fromBlock: string
  /** Relay request id: `keccak256(signer ‖ digest)`. */
  id: Hex
  /** Envelope digest the signer signed. */
  digest: Hex
  /** Exactly the signed request the relayer receives. */
  request: {to: Address; data: Hex; value: '0'; deadline: number; nonce: number; signer: Address; signature: Hex; label: string}
}

/** Chain, signer and exact calldata identifying a raw relay operation. */
export interface RelayRawIntent {
  /** Discriminates this intent from a forwarded one. */
  kind: 'raw'
  /** Chain on which the call is intended to execute. */
  chainId: number
  /** Account that signs the envelope. */
  signer: Address
  /** Target contract. */
  to: Address
  /** Exact calldata. */
  data: Hex
  /** Application label used to locate the operation's recovery record. */
  label: string
}

/** What the chain says about a raw call, and the block it was read at. */
export interface RelayRawOutcome {
  /** `executed`: the call took effect. `void`: it can no longer take effect (whether it ran earlier is the proof's to say; a permit proof does not). `undecided`: neither is proven. */
  state: 'executed' | 'void' | 'undecided'
  /** Decimal number of the block every value was read at. */
  blockNumber: string
  /** Hash of that block. */
  blockHash: Hex
  /** Optional explanation of an `undecided` reading. */
  detail?: string
}

/**
 * The caller's proof of a raw call's outcome: read the chain at ONE block of the given tag and
 * answer. It is asked repeatedly while the request is watched and again on recovery, so it must
 * not depend on anything but the attempt and the chain.
 */
export type RelayRawOutcomeProof = (context: {attempt: RelayRawAttempt; finality: RelayFinality; signal: AbortSignal}) => Promise<RelayRawOutcome>

/** One raw call to relay. */
export interface RelayRawCall {
  /** Target contract. */
  to: Address
  /** Exact calldata; it carries its own authorisation. */
  data: Hex
  /** Label for the recovery record; defaults to the submitter's. */
  label?: string
  /** Proof of the outcome, read from the trusted chain. */
  outcome: RelayRawOutcomeProof
  /**
   * Declare that the chain lets this exact calldata take effect at most once (an EIP-2612 permit
   * spends its own nonce). Only then are the same signed bytes offered to a second provider or sent
   * again after a restart. Unset, exactly one provider ever receives the request.
   */
  replaySafe?: boolean
  /** Seconds the relayer may still send the call after signing, 30..3000 (default 300). */
  deadlineSecs?: number
}

/** A raw call the chain shows as executed. */
export interface RelayRawReceipt {
  /** Relay request id. */
  id: Hex
  /** Envelope digest. */
  digest: Hex
  /** The relayer's transaction, only when the chain shows it carrying exactly this call to its target and succeeding. */
  txHash?: Hex
  /** Decimal number of the block the outcome was read at. */
  blockNumber: string
  /** Hash of that block. */
  blockHash: Hex
  /** Block tag the outcome was read at. */
  finality: RelayFinality
}

/** A raw relay request has no proven outcome: reconcile it before signing another operation. */
export class RelayRawOutcomeUnknownError extends Error {
  constructor(/** Signed raw attempt (id, envelope digest and request) whose outcome remains unknown. */ readonly attempt: RelayRawAttempt, reason = 'No proven chain outcome before the relay deadline') {
    super(`${reason}; reconcile raw request ${attempt.id} before signing another operation`)
    this.name = 'RelayRawOutcomeUnknownError'
  }
}

/** Per-request voucher flow for a raw call: wallet consent and an independently approved slot. */
export interface RelayRawSponsorshipConfig {
  /** Expected slot, reviewed independently of the relayer's reply. */
  slotId: Hex
  /** As `RelaySponsorshipConfig.authorize`; the presented message is the attempt's envelope digest. */
  authorize(context: {attempt: RelayRawAttempt; intent: RelayVoucherIntent; signal: AbortSignal}): Promise<RelayVoucher>
}

/** Approved relay providers, durable recovery callbacks and limits of a raw relay submitter. */
export interface RawRelayConfig {
  /** Application approvals, in preference order. */
  approvals: readonly ServiceApproval[]
  /** Guarded HTTP transport for service authentication and relay submission. */
  transport: RelayTransport
  /** Default label for recovery records. */
  label?: string
  /** Persist the signed request before any endpoint receives it. Required. */
  persistAttempt: (attempt: RelayRawAttempt) => Promise<void>
  /** Load this operation's previous attempt before signing, including after a restart. */
  resumeAttempt?: (intent: RelayRawIntent) => Promise<RelayRawAttempt | undefined>
  /** One presentation per request; excludes `session`. */
  sponsorship?: RelayRawSponsorshipConfig
  /** Relay session whose voucher sponsors every request; excludes `sponsorship`. */
  session?: RelaySession
  /** Status polling interval in milliseconds; defaults to 1500. */
  pollMs?: number
  /** Deadline in milliseconds for one submission, at most 120000 (the default). Signing with `signTimeoutMs`, sponsorship approval and session presentation do not count. */
  timeoutMs?: number
  /** Providers a replay-safe call may be offered to, 1..3; any other call is offered to one. */
  maxAttempts?: number
  /** Watching time per provider before a replay-safe call moves on, in milliseconds; defaults to 10000, at most 30000. */
  attemptMs?: number
  /** Re-sends of the identical bytes to the same provider after a busy refusal, 0..5 (default 3). */
  busyRetries?: number
  /** Separate limit for the envelope signature, as `RegisteredRelayConfig.signTimeoutMs`. */
  signTimeoutMs?: number
  /** Abortable replacement for the wallet's `signMessage`. */
  signer?: RelayAbortableSigner
  /** Block tag passed to every outcome proof; defaults to `latest`. */
  finality?: RelayFinality
}

const text = (bytes: Uint8Array) => new TextDecoder('utf-8', {fatal: true}).decode(bytes)
const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value))
const lower = (value: string) => value.toLowerCase()

/** Refuse a stored raw attempt that is not a well-formed, self-consistent signed request for this intent. */
export async function assertRawAttempt(raw: RelayRawAttempt, intent: RelayRawIntent): Promise<void> {
  const r = raw?.request
  if (raw?.kind !== 'raw' || !r || raw.chainId !== intent.chainId || !/^\d{1,30}$/.test(raw.fromBlock) || !ADDRESS.test(r.to) || !ADDRESS.test(r.signer) || !DATA.test(r.data) ||
      r.value !== '0' || !Number.isSafeInteger(r.deadline) || !Number.isSafeInteger(r.nonce) || r.nonce < 0 || typeof r.label !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(r.signature) ||
      lower(r.signer) !== lower(intent.signer) || lower(r.to) !== lower(intent.to) || lower(r.data) !== lower(intent.data)) throw new Error('Persisted raw relay operation does not match this request')
  const digest = relayEnvelopeDigest(raw.chainId, r.to, r.data, r.deadline, r.nonce)
  if (lower(raw.digest ?? '') !== digest || lower(raw.id ?? '') !== relayRawRequestId(r.signer, digest) ||
      lower(await recoverAddress({hash: digest, signature: r.signature})) !== lower(r.signer)) throw new Error('Persisted raw relay operation does not match this request')
}

function checkedOutcome(raw: unknown): RelayRawOutcome {
  const o = raw as RelayRawOutcome
  if (!o || typeof o !== 'object' || !['executed', 'void', 'undecided'].includes(o.state) || typeof o.blockNumber !== 'string' || !/^\d{1,30}$/.test(o.blockNumber) ||
      typeof o.blockHash !== 'string' || !HASH.test(o.blockHash) || o.detail !== undefined && typeof o.detail !== 'string') throw new Error('Invalid raw relay outcome proof')
  return {state: o.state, blockNumber: o.blockNumber, blockHash: o.blockHash, ...(o.detail !== undefined ? {detail: o.detail.slice(0, 512)} : {})}
}

/**
 * One envelope signer per instance. Submissions are serialised and a request whose outcome is not
 * proven blocks every further signature until `reconcile` settles it.
 *
 * Contract: the signed request is persisted before any endpoint receives it. The identical bytes
 * are re-sent to the same provider after a busy refusal; another provider is contacted only for a
 * call declared `replaySafe`. `submit` resolves when the caller's proof reads `executed`, throws a
 * plain error when it reads `void`, and otherwise throws {@link RelayRawOutcomeUnknownError}
 * carrying the attempt, after which nothing more is sent.
 * @param chain Trusted chain reader.
 * @param config Approved providers, durable persistence and limits.
 * @param wallet Account-bound and chain-bound wallet that signs the envelope.
 */
export function createRawRelaySubmitter(chain: TasraChainClient, config: RawRelayConfig, wallet: WalletClient<Transport, Chain, Account>) {
  if (!Array.isArray(config.approvals) || typeof config.transport?.request !== 'function' || typeof config.transport?.relayRequest !== 'function') {
    throw new Error('Relay requires approved registry profiles and a guarded RelayTransport; a URL alone is insufficient')
  }
  if (typeof config.persistAttempt !== 'function') throw new Error('A raw relay submitter requires durable persistence')
  const cfg = {...config, sponsorship: config.sponsorship && Object.freeze({...config.sponsorship}), approvals: config.approvals.map((a: ServiceApproval) => Object.freeze({...a}))}
  const session = cfg.session, sponsorship = cfg.sponsorship, persist = cfg.persistAttempt
  if (sponsorship && (session !== undefined || !HASH.test(sponsorship.slotId) || /^0x0{64}$/.test(sponsorship.slotId) || typeof sponsorship.authorize !== 'function')) throw new Error('Raw relay sponsorship requires an approved slot and wallet authorisation, and excludes a relay session')
  if (session !== undefined && (typeof session.acquire !== 'function' || typeof session.current !== 'function' || typeof session.invalidate !== 'function')) throw new Error('Invalid relay session')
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
      : cfg.transport.relayRequest(url, options).then(bytes => ({status: 422, body: bytes, retryAfterMs: 1_000}))
  let serial = Promise.resolve()
  let pending: RelayRawAttempt | undefined
  // What `ready()` established, for the one submission that follows it.
  let prepared: {chainId: number; first: {index: number; endpoint: string}; fromBlock: bigint; at: number} | undefined
  const candidates = cfg.approvals.slice(0, attempts)
  /** The chain the wallet, every approval and the session are for. */
  const relayChainId = async (budget: Scope): Promise<number> => {
    const chainId = await budget.run(() => chain.client.getChainId())
    if (chainId !== wallet.chain.id || cfg.approvals.some(a => a.chainId !== chainId) || session && session.chainId !== chainId) throw new Error('Relay chain mismatch')
    return chainId
  }
  /** The endpoint of a provider that authenticates and advertises the raw route, or nothing. */
  const authenticate = async (budget: Scope, approval: ServiceApproval): Promise<string | undefined> => {
    try {
      const authenticated = await budget.run(() => authenticateApprovedService(chain, approval, {
        request: (url, opts) => cfg.transport.request(url, {...opts, signal: anySignal([opts.signal, budget.signal])}),
      }))
      if (!authenticated.manifest.capabilities.includes('relay-raw')) throw new Error('Service does not advertise relay-raw')
      return authenticated.record.endpoint
    } catch { budget.signal.throwIfAborted(); return undefined }
  }
  const sessionIntent = (endpoint: string) => (intentBody: Uint8Array, intentSignal: AbortSignal): Promise<Uint8Array> =>
    cfg.transport.relayRequest(endpoint + '/v1/relay/voucher-session-intent', {body: intentBody, maxBytes: 65_536, signal: intentSignal})
  /**
   * Everything that can fail without sending: the first usable provider is authenticated and, with
   * a relay session, a usable voucher is in hand. Nothing is signed, stored or sent to the raw route.
   */
  const prepare = async (budget: Scope): Promise<{index: number; endpoint: string}> => {
    for (const [index, approval] of candidates.entries()) {
      const endpoint = await authenticate(budget, approval)
      if (endpoint === undefined) continue
      await voucherInHand(budget, endpoint)
      return {index, endpoint}
    }
    throw new Error('No approved relayer authenticated')
  }
  /** With a relay session, hold a usable voucher: a local check while one is in hand, a presentation through `endpoint` otherwise. */
  const voucherInHand = async (budget: Scope, endpoint: string): Promise<void> => {
    if (!session) return
    const intent = sessionIntent(endpoint)
    // Presenting is the holder's step: the relay clock stops for it, and a request is signed afterwards with its full lifetime.
    if (!session.current({intent})) await budget.beyond(RELAY_SESSION_PRESENT_LIMIT_MS, sessionLimit(session, 'The relay session did not present within its limit'), signal => session.acquire({signal, intent}))
  }

  async function submit(call: RelayRawCall): Promise<RelayRawReceipt> {
    const deadlineSecs = call?.deadlineSecs ?? 300
    if (!call || !ADDRESS.test(call.to) || !DATA.test(call.data) || typeof call.outcome !== 'function' || call.replaySafe !== undefined && typeof call.replaySafe !== 'boolean' ||
        !Number.isSafeInteger(deadlineSecs) || deadlineSecs < 30 || deadlineSecs > 3_000) throw new Error('Invalid raw relay call')
    const {to, data} = call, replaySafe = call.replaySafe === true, label = call.label ?? cfg.label ?? ''
    const previous = serial
    let release = () => {}
    serial = new Promise<void>(resolve => { release = resolve })
    await previous
    const budget = scope(timeout)
    let attempt: RelayRawAttempt | undefined
    // The relayer's own words about the request; never a verdict, only the reason reported with an unknown outcome.
    let said: string | undefined, relayerTx: Hex | undefined
    const prove = async (of: RelayRawAttempt): Promise<RelayRawOutcome> => checkedOutcome(await budget.run(() => call.outcome({attempt: of, finality, signal: budget.signal})))
    // The relayer's transaction hash is a claim: reported only when the chain shows that transaction carrying exactly this call.
    const provenTx = async (of: RelayRawAttempt): Promise<Hex | undefined> => {
      if (!relayerTx) return undefined
      const hash = relayerTx
      try {
        const tx = await budget.run(() => chain.client.getTransaction({hash}))
        if (lower(tx.to ?? '') !== lower(of.request.to) || lower(tx.input) !== lower(of.request.data)) return undefined
        return (await budget.run(() => chain.client.getTransactionReceipt({hash}))).status === 'success' ? hash : undefined
      } catch { budget.signal.throwIfAborted(); return undefined }
    }
    // Only the caller's proof releases the signer: executed, or no longer able to execute.
    const settled = async (of: RelayRawAttempt, read: RelayRawOutcome): Promise<RelayRawReceipt | undefined> => {
      if (read.state === 'executed') {
        const txHash = await provenTx(of)
        pending = undefined
        return {id: of.id, digest: of.digest, ...(txHash ? {txHash} : {}), blockNumber: read.blockNumber, blockHash: read.blockHash, finality}
      }
      if (read.state === 'void') { pending = undefined; throw new Error(VOID) }
      return undefined
    }
    try {
      if (pending) throw new RelayRawOutcomeUnknownError(pending)
      // After `ready()` nothing it checked is checked again: a signature given in between (a permit's)
      // cannot be lost to a second chain read or a second authentication.
      const ready = prepared !== undefined && Date.now() - prepared.at <= PREPARED_FRESH_MS ? prepared : undefined
      prepared = undefined
      const chainId = ready?.chainId ?? await relayChainId(budget)
      const signer = wallet.account.address
      const intent: RelayRawIntent = {kind: 'raw', chainId, signer, to, data, label}
      const previousAttempt = await budget.run(async () => cfg.resumeAttempt?.(intent))
      // Set when a request that can no longer execute is replaced by a newly signed one for the same call.
      let replacing = false
      if (previousAttempt) {
        await assertRawAttempt(previousAttempt, intent)
        const read = await prove(previousAttempt)
        if (read.state === 'executed') return {id: previousAttempt.id, digest: previousAttempt.digest, blockNumber: read.blockNumber, blockHash: read.blockHash, finality}
        if (read.state === 'undecided') {
          // No forwarder nonce guards a raw call: its bytes go out again only when the chain itself lets it run once.
          if (!replaySafe) { pending = previousAttempt; throw new RelayRawOutcomeUnknownError(previousAttempt) }
          attempt = Object.freeze({...previousAttempt, request: Object.freeze({...previousAttempt.request})})
        } else replacing = true
      }
      // Everything that can fail without sending happens BEFORE the wallet is asked. A failure here
      // has signed nothing, stored nothing and sent nothing, and is a plain error. Per-request
      // sponsorship keeps its own order: its voucher binds the signed request.
      let first: {index: number; endpoint: string} | undefined
      if (ready) {
        // The provider `ready()` authenticated. Only a voucher that lapsed since then is presented again, before the request is signed or stored.
        first = ready.first
        await voucherInHand(budget, first.endpoint)
      } else if (!sponsorship) first = await prepare(budget)
      if (!attempt) {
        const extension = signTimeout === undefined ? 0 : Math.ceil(signTimeout / 1000)
        // The relayer refuses a deadline more than an hour ahead.
        if (deadlineSecs + extension > 3_500) throw new Error('Raw relay deadline and signing limit exceed the relayer bound')
        const fromBlock = ready?.fromBlock ?? await budget.run(() => chain.client.getBlockNumber({cacheTime: 0}))
        const random = globalThis.crypto.getRandomValues(new Uint8Array(8))
        // A fresh 53-bit envelope nonce: exact in JSON, and unique per signer and deadline.
        const nonce = Number(random.reduce((n, byte) => (n << 8n) | BigInt(byte), 0n) & ((1n << 53n) - 1n))
        const deadline = Math.floor(Date.now() / 1000) + deadlineSecs + extension
        const hash = relayEnvelopeHash(chainId, to, data, deadline, nonce), digest = hashMessage({raw: hash})
        const abortable = cfg.signer?.signMessage?.bind(cfg.signer)
        const sign = (signal: AbortSignal): Promise<Hex> => abortable ? abortable({raw: hash}, signal) : wallet.signMessage({account: wallet.account, message: {raw: hash}})
        const signature = signTimeout === undefined ? await budget.run(() => sign(budget.signal))
          : await budget.beyond(signTimeout, 'The wallet did not sign the raw relay request within the signing limit', sign)
        if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature) || lower(await recoverAddress({hash: digest, signature})) !== lower(signer)) throw new Error('The raw relay signature is not by the relay wallet account')
        attempt = Object.freeze({kind: 'raw' as const, chainId, fromBlock: fromBlock.toString(), id: relayRawRequestId(signer, digest), digest,
          request: Object.freeze({to, data, value: '0' as const, deadline, nonce, signer, signature, label})})
        // A replacement carries the same call as the request it replaces. When the CALL itself can no
        // longer run (a permit whose nonce is spent), the proof says so about the replacement too: it
        // is neither stored nor sent.
        if (replacing && (await prove(attempt)).state === 'void') throw new Error(VOID)
      }
      let body = encode(attempt.request)
      if (body.length > 65_536) throw new Error('Relay request too large')
      // The application can durably store this handle before any endpoint receives it.
      await budget.run(() => persist(attempt!))
      let contacted = false
      let refusal: string | undefined
      // One re-presentation per request: a second voucher refusal is a refusal, not a loop.
      let voucherRenewed = false
      for (const [index, approval] of candidates.entries()) {
        // A provider before the first usable one already refused to authenticate, before the signature.
        if (first && index < first.index) continue
        // Nothing on chain names this envelope, so a second provider could execute the call a second
        // time. Only a call the chain itself runs at most once is offered to another provider.
        if (contacted && !replaySafe) break
        if (contacted) {
          const done = await settled(attempt, await prove(attempt))
          if (done) return done
        }
        // The provider authenticated before the signature receives the request at once; later ones are authenticated when their turn comes.
        const found = first?.index === index ? first.endpoint : await authenticate(budget, approval)
        if (found === undefined) continue
        const endpoint = found
        if (sponsorship) {
          if (!attempt.voucher) {
            // The intent request already carries the signature: from here on only the chain can say what became of it.
            pending = attempt
            contacted = true
            const bytes = await budget.run(() => cfg.transport.relayRequest(endpoint + '/v1/relay/voucher-intent', {body: encode({kind: 'raw', ...attempt!.request}), maxBytes: 65_536, signal: budget.signal}))
            if (bytes.length > 65_536) throw new Error('Relay voucher intent too large')
            const sponsorIntent: unknown = JSON.parse(text(bytes))
            // A raw voucher binds the ENVELOPE DIGEST, not the request id.
            assertVoucherIntentBinding(sponsorIntent, {digest: attempt.digest, chainId, deadline: attempt.request.deadline}, sponsorship.slotId)
            const consentMs = attempt.request.deadline * 1000 - Date.now() - RAW_RELAY_RESERVE_MS
            if (consentMs <= 0) throw new Error('The signed raw request expires before sponsorship could be approved')
            const voucher = JSON.parse(JSON.stringify(await budget.beyond(consentMs, 'Sponsorship was not approved before the signed raw request expires',
              signal => sponsorship.authorize({attempt: attempt!, intent: sponsorIntent, signal})))) as unknown
            assertVoucherBinding(voucher, {digest: attempt.digest, chainId}, sponsorship.slotId)
            const freeze = (value: object): void => { for (const child of Object.values(value) as unknown[]) if (child && typeof child === 'object') freeze(child); Object.freeze(value) }
            freeze(voucher)
            attempt = Object.freeze({...attempt, voucher})
          }
          assertVoucherBinding(attempt.voucher, {digest: attempt.digest, chainId}, sponsorship.slotId)
          body = encode({...attempt.request, voucher: attempt.voucher})
          if (body.length > 65_536) throw new Error('Relay request too large')
          await budget.run(() => persist(attempt!))
        }
        // With a relay session the body carries the session's current voucher and this request's
        // proof over its id. The signed envelope never changes.
        let sent: {grant: RelaySessionGrant; body: Uint8Array} | undefined
        const sessionBody = async (of: RelayRawAttempt): Promise<Uint8Array> => {
          const intent = sessionIntent(endpoint)
          // The voucher in hand is sent as long as it can be; a renewal that is due starts in the background.
          let grant = session!.current({intent})
          if (!grant) {
            // No usable voucher (a relayer refused it, or it lapsed while the wallet signed): present, bounded by the signed request itself.
            const limit = of.request.deadline * 1000 - Date.now() - RAW_RELAY_RESERVE_MS
            if (limit <= 0) throw new Error('The signed raw request expires before the relay session could present')
            grant = await budget.beyond(limit, sessionLimit(session!, 'The relay session did not present before the signed raw request expires'), signal => session!.acquire({signal, intent}))
          }
          if (sent?.grant !== grant) {
            const bytes = encode({...of.request, voucher: grant.voucher, voucher_session: await budget.run(() => grant!.prove(of.id))})
            if (bytes.length > 65_536) throw new Error('Relay request too large')
            sent = {grant, body: bytes}
          }
          return sent.body
        }
        // The voucher is in hand before the signed request leaves: a presentation that fails here has sent nothing.
        if (session) body = await sessionBody(attempt)
        pending = attempt
        contacted = true
        // A busy refusal is answered before anything is journalled: the IDENTICAL bytes go to the
        // SAME provider again after the requested wait. The relayer answers a known id from its
        // journal, so a repeat is never a second request. Nothing is re-signed.
        let busySends = 0, busyWaited = 0
        const post = async (): Promise<string | undefined> => {
          for (;;) {
            let busy: {retryAfterMs?: number} | undefined
            if (session) body = await sessionBody(attempt!)
            try {
              const reply = await budget.run(() => exchange(endpoint + '/v1/relay/raw', {body, maxBytes: 4_096, signal: budget.signal}))
              const refused = definitiveRefusal(reply)
              if (refused !== undefined) {
                // The client rule: a voucher refusal reserved nothing, so present again and send the same signed request under the new voucher.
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
        if (refused !== undefined) { refusal = refused; continue }
        // Only a replay-safe call has a next provider to fail over to; any other is watched here for the rest of the budget.
        const successor = replaySafe && index < candidates.length - 1
        const until = successor ? Date.now() + attemptMs : Number.POSITIVE_INFINITY
        do {
          let stop = false
          try {
            const bytes = await budget.run(() => cfg.transport.relayRequest(endpoint + '/v1/relay/' + attempt!.id, {maxBytes: 4_096, signal: budget.signal}))
            if (bytes.length > 4_096) throw new Error('Relay status too large')
            const status = JSON.parse(text(bytes)) as {id?: unknown; tx_hash?: unknown; state?: unknown; reason?: unknown}
            if (status.id !== attempt.id) throw new Error('Relay status request mismatch')
            if (typeof status.tx_hash === 'string' && HASH.test(status.tx_hash)) relayerTx = status.tx_hash as Hex
            if (status.state === 'rejected' && isRelayBusyReason(status.reason) && busySends < busyRetries) {
              busySends++
              await budget.run(() => new Promise(resolve => setTimeout(resolve, Math.min(1_000, Math.max(1, until - Date.now())))))
              await post()
            } else if (typeof status.state === 'string' && ['failed', 'rejected', 'unknown'].includes(status.state)) {
              said = `relayer reported ${status.state}${typeof status.reason === 'string' ? `: ${status.reason.slice(0, 256)}` : ''}`
              stop = true
            }
          } catch {
            budget.signal.throwIfAborted()
            if (successor) break
          }
          const done = await settled(attempt, await prove(attempt))
          if (done) return done
          if (stop) break
          await budget.run(() => new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(1, until - Date.now())))))
        } while (Date.now() < until)
      }
      if (!contacted) throw new Error('No approved relayer authenticated')
      const done = await settled(attempt, await prove(attempt))
      if (done) return done
      throw new RelayRawOutcomeUnknownError(attempt, refusal !== undefined ? `relayer refused: ${refusal}` : said)
    } catch (error) {
      if (pending) throw error instanceof RelayRawOutcomeUnknownError && error.attempt === pending ? error : new RelayRawOutcomeUnknownError(pending, error instanceof Error ? error.message : undefined)
      throw error
    } finally { budget.close(); release() }
  }
  return {submit, pendingAttempt: () => pending,
    /**
     * Do what a submission can fail at without sending, and nothing else: authenticate the first
     * usable provider and, with a relay session, hold a usable voucher. Nothing is signed, stored
     * or sent to the raw route. Call it before asking the wallet for a signature that only a raw
     * call can carry (a permit), so that a failure here costs no signature.
     *
     * The submission that follows within fifteen minutes uses what was established here: the chain,
     * the authenticated provider and the block its outcome is read from. It reads and authenticates
     * nothing again before the request is signed, stored and sent, so between the permit's signature
     * and the request's only the wallet and the store can fail. The one exception is a voucher that
     * lapsed while the wallet signed: it is presented again before the request is signed or stored.
     */
    async ready(): Promise<void> {
      if (pending) throw new RelayRawOutcomeUnknownError(pending)
      const budget = scope(timeout)
      try {
        const chainId = await relayChainId(budget)
        const first = await prepare(budget)
        const fromBlock = await budget.run(() => chain.client.getBlockNumber({cacheTime: 0}))
        prepared = {chainId, first, fromBlock, at: Date.now()}
      } finally { budget.close() }
    },
    /**
     * Ask the caller's proof about the pending request, without sending anything. `executed` and
     * `void` release the signer; `undecided` keeps it blocked.
     */
    async reconcile(outcome: RelayRawOutcomeProof, timeoutMs = 30_000): Promise<RelayRawOutcome | undefined> {
      if (!pending) return undefined
      if (typeof outcome !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw new Error('Invalid raw relay reconciliation')
      const current = pending, budget = scope(timeoutMs)
      try {
        const read = checkedOutcome(await bounded(budget.signal, () => outcome({attempt: current, finality, signal: budget.signal})))
        if (pending === current && read.state !== 'undecided') pending = undefined
        return read
      } finally { budget.close() }
    },
  }
}
