// Relay sessions: one credential presentation authorises many relayed requests.
//
// The holder presents once for a session key instead of once per request. The committee token binds
// the chain, the sponsorship slot and the session key's thumbprint; every request then carries a
// signature by that key over the token hash and the request's own identity. The relayer keeps no
// session state: the session ends at the token's `exp`, or earlier when the token's beacon epoch
// leaves the accepted window or a status refresh is refused. The submitters apply one rule for all
// of these: present again and send the SAME signed request under the new voucher.
//
// A voucher is renewed AHEAD of its end. A status refresh or a new presentation that is due runs
// once, in the background, while the voucher in hand keeps being handed out until it can really no
// longer be sent. The relayer keeps no state per session key or token, so the old and the new
// voucher of one session key are valid side by side. A request waits only when no usable voucher
// exists.

import {keccak_256} from '@noble/hashes/sha3'
import {sha256} from '@noble/hashes/sha256'
import {concatBytes, randomBytes} from '@noble/hashes/utils'
import {ed25519} from '@noble/curves/ed25519'
import {p256} from '@noble/curves/p256'
import type {Hex} from 'viem'
import {bytesToHex, hexToBytes} from '../crypto/hex.js'
import {parseSessionKeyJwk, sessionKeyThumbprint, toBase64Url, type SessionKeyJwk} from '../committee/session-grant.js'
import {assertStatusAttestationsWire, compoundTokenHash, decodeCompoundToken, type CompoundTokenWire, type StatusAttestationWire} from '../committee/token.js'
import {assertCompoundTokenWire} from '../verifier-agent/index.js'
import type {ServiceDiscoveryTransport} from './serviceIdentity.js'
import {assertVoucherBinding, assertVoucherIntentBinding, type RelayVoucher, type RelayVoucherIntent} from './relayVoucher.js'
import {anySignal} from '../internal/anySignal.js'

/** Domain of the digest a relay-session token binds. */
export const RELAY_SESSION_DOMAIN = 'keykeeper-committee/relay-session/v1'
/** Domain of the per-request proof a session key signs. */
export const RELAY_SESSION_PROOF_DOMAIN = 'keykeeper-committee/relay-session-proof/v1'
/** Status refreshes the verifiers accept for one token. */
const MAX_STATUS_REFRESHES = 16
/** Shortest time the verifiers accept between two refreshes of one token. */
const MIN_REFRESH_GAP_MS = 10_000
/** A status refresh is due once the attestations have less than this left. */
const STATUS_MARGIN_MS = 8_000
/** A voucher is not sent in the last moments before its status attestations lapse: the request still has to reach the relayer. */
const STATUS_SEND_MARGIN_MS = 2_000
/** A voucher is not sent in the last seconds before its token expires. */
const EXP_MARGIN_SECS = 5
/** A presentation starts at least this long before the voucher in hand ends. */
const LEAD_FLOOR_MS = 10_000
/** A presentation never starts earlier than this share of the voucher's life before its end. */
const LEAD_SHARE = 0.5
/** Longest time a background renewal may run. */
const AHEAD_LIMIT_MS = 300_000
/** What every request of a closed session ends with. */
const CLOSED = 'Relay session closed'
/** What a request is told when it could not wait any longer for a presentation that an earlier request left with the holder. */
export const RELAY_SESSION_PROMPT_OPEN = 'An earlier presentation of this relay session is still open with the holder; no second one is started while it is'
// Sessions made here, and whether a request of theirs is being held back by an earlier presentation right now.
const heldBack = new WeakMap<object, () => boolean>()
/**
 * Whether a request of this session is waiting for a presentation that an earlier request left
 * open with the holder. For the submitters, which bound that wait with their own limit and say why
 * it ended.
 * @param session A relay session.
 */
export const relaySessionHeldBack = (session: RelaySession): boolean => heldBack.get(session)?.() ?? false
/**
 * Longest a submitter waits for a presentation before it asks the wallet to sign a request: as long
 * as a presentation had while it ran after the signature.
 */
export const RELAY_SESSION_PRESENT_LIMIT_MS = 240_000
const U64_MAX = (1n << 64n) - 1n
const utf8 = (text: string) => new TextEncoder().encode(text)

/**
 * `keccak256("keykeeper-committee/relay-session/v1" ‖ chain_id u64 BE ‖ slot_id ‖ session key
 * thumbprint)`: the message a relay-session presentation is bound to. Its SHA-256 is the payload
 * digest of the token's `relay` request hash.
 * @param chainId Chain the session relays on.
 * @param slotId 32-byte sponsorship slot.
 * @param thumbprint 32-byte RFC 7638 thumbprint of the session key.
 */
export function relaySessionDigest(chainId: number | bigint, slotId: Uint8Array, thumbprint: Uint8Array): Uint8Array {
  const chain = BigInt(chainId)
  if (chain < 0n || chain > U64_MAX || slotId.length !== 32 || thumbprint.length !== 32) throw new Error('Invalid relay session digest input')
  const word = new Uint8Array(8)
  new DataView(word.buffer).setBigUint64(0, chain)
  return keccak_256(concatBytes(utf8(RELAY_SESSION_DOMAIN), word, slotId, thumbprint))
}

/**
 * `keccak256("keykeeper-committee/relay-session-proof/v1" ‖ token_hash ‖ request id)`: what the
 * session key signs for one request. The request id is the forwarded request's EIP-712 digest, or a
 * raw request's `keccak256(signer ‖ envelope digest)`.
 * @param tokenHash 32-byte hash of the session's compound token.
 * @param requestId 32-byte relay request id.
 */
export function relaySessionProofHash(tokenHash: Uint8Array, requestId: Uint8Array): Uint8Array {
  if (tokenHash.length !== 32 || requestId.length !== 32) throw new Error('Invalid relay session proof input')
  return keccak_256(concatBytes(utf8(RELAY_SESSION_PROOF_DOMAIN), tokenHash, requestId))
}

/** A relay session key the client holds; only its public JWK ever leaves it. */
export interface RelaySessionKey {
  /** Public JWK sent with the session intent and every proof (RFC 7638 members only). */
  readonly jwk: SessionKeyJwk
  /** 64-byte signature over a 32-byte proof hash (Ed25519, or ES256 `r ‖ s` with the hash as the message). */
  sign(hash: Uint8Array): Promise<Uint8Array>
  /** Forget the private key. */
  dispose(): void
}

/**
 * Create a fresh relay session key: Ed25519 by default, held in memory only. `ES256` asks for a
 * NON-EXTRACTABLE WebCrypto P-256 key and falls back to an in-memory one where WebCrypto ECDSA is
 * missing. The private key is reachable through `sign` alone: it is not a property of the handle
 * and never appears in a persisted attempt, an error or a request.
 * @param opts Key algorithm.
 */
export async function createRelaySessionKey(opts: {alg?: 'Ed25519' | 'ES256'} = {}): Promise<RelaySessionKey> {
  const alg = opts.alg ?? 'Ed25519'
  if (alg !== 'Ed25519' && alg !== 'ES256') throw new Error('Unsupported relay session key algorithm')
  const subtle = globalThis.crypto?.subtle
  if (alg === 'ES256' && subtle) {
    try {
      const pair = await subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign', 'verify'])
      const pub = await subtle.exportKey('jwk', pair.publicKey)
      const jwk = Object.freeze(parseSessionKeyJwk({kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y}))
      let key: CryptoKey | undefined = pair.privateKey
      // WebCrypto ECDSA signs SHA-256(data) and returns IEEE P1363 r ‖ s: exactly ES256 over the hash as message.
      return Object.freeze({jwk, dispose: () => { key = undefined },
        sign: signer(() => key !== undefined, async hash => new Uint8Array(await subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, key!, hash.slice().buffer)))})
    } catch { /* no WebCrypto P-256 here: an in-memory key below */ }
  }
  if (alg === 'ES256') {
    const secret = p256.utils.randomPrivateKey()
    let live = true
    const point = p256.getPublicKey(secret, false)
    const jwk = Object.freeze(parseSessionKeyJwk({kty: 'EC', crv: 'P-256', x: toBase64Url(point.slice(1, 33)), y: toBase64Url(point.slice(33, 65))}))
    return Object.freeze({jwk, dispose: () => { secret.fill(0); live = false },
      sign: signer(() => live, hash => p256.sign(sha256(hash), secret, {lowS: true, prehash: false}).toCompactRawBytes())})
  }
  return ed25519Key(randomBytes(32))
}

/** A key's `sign`: 32-byte hashes only, nothing once disposed, every refusal a rejection. */
const signer = (live: () => boolean, sign: (hash: Uint8Array) => Uint8Array | Promise<Uint8Array>) => async (hash: Uint8Array): Promise<Uint8Array> => {
  if (!live()) throw new Error('Relay session key disposed')
  if (!(hash instanceof Uint8Array) || hash.length !== 32) throw new Error('Relay session key signs 32-byte hashes only')
  return await sign(hash)
}

function ed25519Key(secret: Uint8Array): RelaySessionKey {
  let live = true
  const jwk = Object.freeze(parseSessionKeyJwk({kty: 'OKP', crv: 'Ed25519', x: toBase64Url(ed25519.getPublicKey(secret))}))
  return Object.freeze({jwk, dispose: () => { secret.fill(0); live = false }, sign: signer(() => live, hash => ed25519.sign(hash, secret))})
}

/** The proof one relayed request carries beside the session's voucher. */
export interface RelaySessionProof {
  /** Public session key the token's request hash binds by thumbprint. */
  session_key: SessionKeyJwk
  /** `0x` + 128 hex: the session key's signature over {@link relaySessionProofHash}. */
  signature: Hex
}

/** One presentation's voucher, usable for any number of requests until it lapses. */
export interface RelaySessionGrant {
  /** Counts presentations of this session; a refreshed voucher keeps its generation. */
  readonly generation: number
  /** Voucher in relayer wire format, with the newest status attestations. */
  readonly voucher: RelayVoucher
  /** Hash of the voucher's compound token, which every proof names. */
  readonly tokenHash: Hex
  /** Unix seconds after which the voucher is not sent: the token's `exp`, or the relayer's session age limit. */
  readonly exp: number
  /** Sign the proof for one relay request id. */
  prove(requestId: Hex): Promise<RelaySessionProof>
}

/** Presentation and status callbacks of a relay session, and its independently approved slot. */
export interface RelaySessionConfig {
  /** Chain the session relays on. */
  chainId: number
  /** Sponsorship slot, reviewed independently of any relayer's reply. */
  slotId: Hex
  /** Session key; a fresh in-memory Ed25519 key when omitted. One key serves one session only. */
  key?: RelaySessionKey
  /**
   * Complete one credential presentation for this session intent through an approved
   * verifier-agent and return the resulting wire voucher: the contract of
   * `RelaySponsorshipConfig.authorize`, with the session digest as the message instead of one
   * request. Authenticate the agent, its Request Object and creator authorisation before
   * presenting; honour `signal`. Called once at a time, however many requests wait for it: while
   * the promise this callback returned is open, it is not called again, even when the request that
   * started it has given up (its `signal` is then aborted, and a voucher that still arrives is
   * discarded). A later request waits for that promise to settle, within its own limit.
   */
  authorize(context: {intent: RelayVoucherIntent; sessionKey: SessionKeyJwk; sessionDigest: Hex; signal: AbortSignal}): Promise<RelayVoucher>
  /**
   * Refresh the current token's status attestations (the application owns the holder key and the
   * agent session; see `refreshStatusViaAgentTransport`). Resolve with the merged attestations and,
   * when known, their effective deadline. A rejection means the token can no longer be refreshed:
   * the session presents again. Without this callback attestations are never refreshed and a
   * lapsed voucher is replaced by a new presentation.
   */
  refreshStatus?(context: {voucher: RelayVoucher; tokenHash: Hex; signal: AbortSignal}): Promise<{statusAttestations: StatusAttestationWire[]; statusUntil?: number}>
  /** Longest time between status refreshes while requests flow, in ms (default 30000, 10000..120000). Attestations about to lapse are refreshed sooner. */
  refreshMs?: number
  /** The relayer's `voucher_session_max_age_secs` (see {@link readRelaySessionMaxAge}): the voucher is replaced this long after its `iat`. */
  maxAgeSecs?: number
}

/**
 * A relay session several submitters can share. One presentation is in flight at a time; requests
 * wait for it together and are then sent independently of each other.
 */
export interface RelaySession {
  /** Chain the session relays on. */
  readonly chainId: number
  /** Sponsorship slot the session's voucher is bound to. */
  readonly slotId: Hex
  /** Public session key. */
  readonly sessionKey: SessionKeyJwk
  /**
   * The current grant when it can be sent now; never waits. With `renew`, a status refresh or a
   * presentation that is due starts in the background through it, one at a time, while this grant
   * keeps being returned until it can really no longer be sent.
   */
  current(renew?: {intent(body: Uint8Array, signal: AbortSignal): Promise<Uint8Array>}): RelaySessionGrant | undefined
  /**
   * The current grant when it can be sent now; otherwise the grant of a status refresh or a new
   * presentation, which this call waits for. `intent` posts the session-intent body to an
   * authenticated relayer's `/v1/relay/voucher-session-intent`.
   */
  acquire(context: {intent(body: Uint8Array, signal: AbortSignal): Promise<Uint8Array>; signal: AbortSignal}): Promise<RelaySessionGrant>
  /** A relayer refused this grant's voucher: the next `acquire` presents again. A newer grant is kept. */
  invalidate(grant: RelaySessionGrant): void
  /** Drop the voucher and dispose a session key this session created. */
  close(): void
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Race `work` against `signal`, so a callback that ignores cancellation still ends with it. */
async function bounded<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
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
 * Open a relay session. Nothing is sent until the first submitter needs a voucher.
 * @param config Chain, sponsorship slot, session key and the application's presentation callbacks.
 */
export function createRelaySession(config: RelaySessionConfig): RelaySession {
  const refreshMs = config.refreshMs ?? 30_000
  if (!Number.isSafeInteger(config.chainId) || config.chainId < 1 || !/^0x[0-9a-fA-F]{64}$/.test(config.slotId) || /^0x0{64}$/.test(config.slotId) ||
      typeof config.authorize !== 'function' || config.refreshStatus !== undefined && typeof config.refreshStatus !== 'function' ||
      !Number.isSafeInteger(refreshMs) || refreshMs < MIN_REFRESH_GAP_MS || refreshMs > 120_000 ||
      config.maxAgeSecs !== undefined && (!Number.isSafeInteger(config.maxAgeSecs) || config.maxAgeSecs < 1 || config.maxAgeSecs > 3_600)) throw new Error('Invalid relay session configuration')
  const chainId = config.chainId, slotId = config.slotId.toLowerCase() as Hex
  const authorize = config.authorize.bind(config), refreshStatus = config.refreshStatus?.bind(config), maxAgeSecs = config.maxAgeSecs
  const key: RelaySessionKey = config.key ?? ed25519Key(randomBytes(32))
  if (typeof key.sign !== 'function') throw new Error('Invalid relay session key')
  const jwk: SessionKeyJwk = Object.freeze(parseSessionKeyJwk(key.jwk))
  let closed = false, generation = 0
  /** One voucher: when it was presented (`since`), its newest status and the refreshes it has used. */
  type State = {grant: RelaySessionGrant; since: number; statusAt: number; lastRefresh: number; statusUntil?: number; refreshes: number}
  type Intent = (body: Uint8Array, signal: AbortSignal) => Promise<Uint8Array>
  let state: State | undefined
  // ONE renewal in flight, whether a request waits for it or it runs ahead in the background.
  let flight: Promise<RelaySessionGrant> | undefined
  // The application's own promise of the presentation that is with the holder, settled or not by the request that
  // started it; and whether a request is waiting for it to end before it may ask the holder itself.
  let prompt: Promise<void> | undefined
  let waiting = false
  // Measured duration of the last presentation, and the earliest time of the next background renewal after a failed one.
  let presentMs = 0, aheadNotBefore = 0
  const lifetime = new AbortController()

  const expEnd = (s: State) => (s.grant.exp - EXP_MARGIN_SECS) * 1000
  /** When the voucher can no longer be sent: its token's end (or the session age), or its status attestations' lapse. */
  const usableUntil = (s: State) => s.statusUntil === undefined ? expEnd(s) : Math.min(expEnd(s), s.statusUntil * 1000 - STATUS_SEND_MARGIN_MS)
  const refreshable = (s: State) => refreshStatus !== undefined && s.statusUntil !== undefined && s.refreshes < MAX_STATUS_REFRESHES
  /** The end no refresh can move: only a new presentation continues the session past it. */
  const lastEnd = (s: State) => refreshable(s) ? expEnd(s) : usableUntil(s)
  /**
   * How long before that end a presentation starts: twice the measured duration of the last
   * presentation, at least the floor, and never more than a share of the voucher's own life.
   */
  const lead = (s: State) => Math.min(Math.max(2 * presentMs, LEAD_FLOOR_MS), (lastEnd(s) - s.since) * LEAD_SHARE)
  /** A refresh may run now: the token has refreshes left and the verifiers' gap since the last one has passed. */
  const mayRefresh = (s: State, now: number) => refreshable(s) && now >= s.lastRefresh + MIN_REFRESH_GAP_MS
  /** The renewal to start in the background while the voucher is usable. A refresh goes first: it is quick and keeps the voucher alive while a presentation runs. */
  const due = (s: State, now: number): 'none' | 'refresh' | 'present' => {
    if (mayRefresh(s, now) && now >= Math.min(s.statusAt + refreshMs, s.statusUntil! * 1000 - STATUS_MARGIN_MS)) return 'refresh'
    return now >= lastEnd(s) - lead(s) ? 'present' : 'none'
  }
  const earliest = (list: readonly StatusAttestationWire[] | undefined) => list?.length ? Math.min(...list.map(a => a.status_until)) : undefined
  const freeze = (value: object): void => { for (const child of Object.values(value) as unknown[]) if (child && typeof child === 'object') freeze(child); Object.freeze(value) }

  function grantOf(voucher: RelayVoucher, tokenHash: Uint8Array, exp: number, id: number): RelaySessionGrant {
    const hash = bytesToHex(tokenHash) as Hex
    return Object.freeze({generation: id, voucher, tokenHash: hash, exp,
      async prove(requestId: Hex): Promise<RelaySessionProof> {
        if (typeof requestId !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(requestId)) throw new Error('Invalid relay request id')
        const signature = await key.sign(relaySessionProofHash(tokenHash, hexToBytes(requestId)))
        if (!(signature instanceof Uint8Array) || signature.length !== 64) throw new Error('Relay session key returned a malformed signature')
        return {session_key: jwk, signature: bytesToHex(signature) as Hex}
      }})
  }

  /**
   * One presentation. Every `context.signal` ends with the session, and `bounded` asks it before each
   * request: after close() no intent is requested and the holder is not asked.
   */
  async function present(context: {intent: Intent; signal: AbortSignal}): Promise<RelaySessionGrant> {
    // The holder is asked once at a time. A request that gave up does not end the application's
    // prompt: until the application settles it no other is opened, and a request that cannot wait
    // any longer ends here. One renewal runs at a time, so nothing opens a prompt between this wait
    // and the one below.
    while (prompt) {
      const open = prompt
      waiting = true
      try { await bounded(context.signal, () => open) } catch (e) { throw closed ? e : new Error(RELAY_SESSION_PROMPT_OPEN, {cause: e}) } finally { waiting = false }
    }
    const sessionKey = jwk, began = Date.now()
    const digest = bytesToHex(relaySessionDigest(chainId, hexToBytes(slotId), sessionKeyThumbprint(sessionKey))) as Hex
    const bytes = await bounded(context.signal, () => context.intent(utf8(JSON.stringify({session_key: sessionKey})), context.signal))
    if (!(bytes instanceof Uint8Array) || bytes.length > 65_536) throw new Error('Relay session intent too large')
    const intent: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
    // The sponsor must have signed exactly this chain, slot and session key: recomputed here, never read from the reply.
    assertVoucherIntentBinding(intent, {digest, chainId}, slotId)
    const voucher = JSON.parse(JSON.stringify(await bounded(context.signal, () => {
      const asked = authorize({intent, sessionKey, sessionDigest: digest, signal: context.signal})
      // No other is opened while this one is, so the one that settles is the one that is open.
      prompt = Promise.resolve(asked).then(() => {}, () => {}).then(() => { prompt = undefined })
      return asked
    }))) as unknown
    assertVoucherBinding(voucher, {digest, chainId}, slotId)
    freeze(voucher)
    // Optional members a service serialises as null are absent to the decoder.
    const token = decodeCompoundToken(assertCompoundTokenWire(voucher.compound_token, digest) as unknown as CompoundTokenWire)
    const iat = Number(token.iat), now = Date.now()
    const exp = Math.min(Number(token.exp), maxAgeSecs === undefined ? Number.POSITIVE_INFINITY : iat + maxAgeSecs)
    if (closed) throw new Error(CLOSED)
    presentMs = now - began
    // One renewal runs at a time, so this is the newest voucher: it replaces the one in hand.
    state = {grant: grantOf(voucher, compoundTokenHash(token), exp, ++generation), since: now, statusAt: now, lastRefresh: now, refreshes: 0,
      statusUntil: earliest(voucher.status_attestations ?? voucher.compound_token.status_attestations)}
    return state.grant
  }

  async function refresh(held: State, signal: AbortSignal): Promise<RelaySessionGrant> {
    const reply: unknown = await bounded(signal, () => refreshStatus!({voucher: held.grant.voucher, tokenHash: held.grant.tokenHash, signal}))
    if (!object(reply)) throw new Error('Invalid relay session status refresh')
    const attestations = assertStatusAttestationsWire(JSON.parse(JSON.stringify(reply.statusAttestations ?? null)), held.grant.voucher.verifier_proofs.length)
    const until = reply.statusUntil === undefined ? earliest(attestations) : reply.statusUntil
    const now = Date.now()
    // A refresh that leaves nothing fresh is no refresh: the caller presents again.
    if (!attestations.length || typeof until !== 'number' || !Number.isSafeInteger(until) || until * 1000 <= now) throw new Error('Relay session status refresh returned no fresh attestation')
    const voucher: RelayVoucher = {...held.grant.voucher, status_attestations: attestations}
    freeze(voucher)
    const next: State = {grant: grantOf(voucher, hexToBytes(held.grant.tokenHash), held.grant.exp, held.grant.generation), since: held.since, statusAt: now, lastRefresh: now,
      statusUntil: until, refreshes: held.refreshes}
    // A grant invalidated or replaced while the refresh ran is not brought back.
    if (state !== held) throw new Error('Relay session voucher was replaced during its status refresh')
    state = next
    return next.grant
  }

  /** One renewal: the refresh that may run (`ahead`: only when it is due), else a presentation. A refused refresh leads to a presentation. */
  async function renew(context: {intent: Intent; signal: AbortSignal}, ahead: boolean): Promise<RelaySessionGrant> {
    const held = state, now = Date.now()
    if (held && (ahead ? due(held, now) === 'refresh' : now < expEnd(held) && mayRefresh(held, now))) {
      // The refresh spends one of the token's sixteen whether or not it succeeds.
      held.lastRefresh = now; held.refreshes++
      try { return await refresh(held, context.signal) } catch {
        // The verifiers count their gap from when the request reached them: at the latest now, not when it was started.
        held.lastRefresh = Date.now()
        // A closed session, like a caller that gave up, ends here: a refresh that failed for that reason is not followed by a presentation.
        context.signal.throwIfAborted()
        // Refused (the token's epoch left the window, its status changed, its budget is spent): this
        // token is refreshed no more. It stays in hand for as long as it can still be sent.
        held.refreshes = MAX_STATUS_REFRESHES
      }
    }
    return present(context)
  }

  /** Start the renewal that is due, in the background, bounded by its own limit and the session's life. */
  function renewAhead(intent: Intent): void {
    const controller = new AbortController()
    const stop = () => controller.abort(new Error(CLOSED))
    lifetime.signal.addEventListener('abort', stop, {once: true})
    const timer = setTimeout(() => controller.abort(new Error('Relay session renewal exceeded its limit')), AHEAD_LIMIT_MS)
    // A renewal nobody waits for must not keep a process alive.
    ;(timer as {unref?: () => void}).unref?.()
    const own = flight = renew({intent, signal: controller.signal}, true).finally(() => {
      clearTimeout(timer)
      lifetime.signal.removeEventListener('abort', stop)
      if (flight === own) flight = undefined
    })
    // A failed renewal ahead changes nothing for the requests: the voucher in hand stays, and the next try waits.
    own.catch(() => { aheadNotBefore = Date.now() + MIN_REFRESH_GAP_MS })
  }

  const session: RelaySession = {chainId, slotId, sessionKey: jwk,
    current(renew) {
      const held = state, now = Date.now()
      // close() drops the voucher, and nothing brings one back afterwards.
      if (!held || now >= usableUntil(held)) return undefined
      if (typeof renew?.intent === 'function' && !flight && now >= aheadNotBefore && due(held, now) !== 'none') renewAhead((body, signal) => renew.intent(body, signal))
      return held.grant
    },
    async acquire(context) {
      if (typeof context?.intent !== 'function' || !(context.signal instanceof AbortSignal)) throw new Error('Invalid relay session request')
      for (;;) {
        context.signal.throwIfAborted()
        if (closed) throw new Error(CLOSED)
        const usable = session.current(context)
        if (usable) return usable
        if (!flight) {
          // No usable voucher: this request runs the renewal and every other request waits for this one.
          // The renewal ends with the request that runs it, and with the session.
          const own = flight = renew({intent: context.intent, signal: anySignal([context.signal, lifetime.signal])}, false).finally(() => { if (flight === own) flight = undefined })
          return await own
        }
        const shared = flight
        // A renewal already runs (another request's, or one started ahead): wait for it. What it left is
        // handed out above if it can be sent; this request runs its own renewal only if it cannot.
        try { await bounded(context.signal, () => shared) } catch { context.signal.throwIfAborted() }
      }
    },
    invalidate(grant) { if (state && state.grant.generation === grant?.generation) state = undefined },
    close() { closed = true; state = undefined; lifetime.abort(new Error(CLOSED)); if (!config.key) key.dispose() },
  }
  heldBack.set(session, () => waiting)
  return Object.freeze(session)
}

/**
 * Whether a relayer `rejected` reason refuses the voucher itself (the relayer's exact prefix
 * `voucher invalid: `), as opposed to policy, budget or load. Only this refusal starts a new
 * presentation.
 * @param reason The `reason` text of a relayer `rejected` status.
 */
export function isRelayVoucherRefusal(reason: unknown): boolean {
  return typeof reason === 'string' && reason.length <= 512 && reason.startsWith('voucher invalid: ')
}

/**
 * Read `voucher_session_max_age_secs` from an authenticated relayer's public policy
 * (`GET /v1/relay/policy`) through a guarded status transport. Undefined when the relayer runs no
 * relay sessions or the reply does not carry a usable value.
 * @param transport Guarded service status transport.
 * @param endpoint Authenticated relayer endpoint.
 * @param signal Cancellation.
 */
export async function readRelaySessionMaxAge(transport: ServiceDiscoveryTransport, endpoint: string, signal: AbortSignal): Promise<number | undefined> {
  const bytes = await transport.request(endpoint + '/v1/relay/policy', {maxBytes: 16_384, signal})
  if (bytes.length > 16_384) throw new Error('Relay policy too large')
  const policy: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
  const age = object(policy) ? policy.voucher_session_max_age_secs : undefined
  return typeof age === 'number' && Number.isSafeInteger(age) && age >= 1 && age <= 3_600 ? age : undefined
}
