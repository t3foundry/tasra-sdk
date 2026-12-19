// Relay sessions: one credential presentation sponsors many relayed requests.
// The wire values are checked against `test/relay-session-vectors.json`, which the network's
// committee crate emits; the session rules (single-flight presentation, the proof on every request,
// status refresh, and "present again and send the SAME signed request") against a relayer and a
// chain under the test's control.
import {spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {p256} from '@noble/curves/p256'
import {sha256 as sha256Bytes} from '@noble/hashes/sha256'
import {createWalletClient, defineChain, encodeAbiParameters, encodeEventTopics, encodeFunctionData, http, sha256, type Address, type Hex} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import type {TasraChainClient} from '../../src/chain/client.js'
import {authenticateApprovedService} from '../../src/chain/serviceIdentity.js'
import {serviceRequestShape} from '../../src/chain/serviceRequestPolicy.js'
import {createRegisteredRelaySubmitter, relayForwarderAbi, RelayOutcomeUnknownError, RelaySignerBusyError,
  type RegisteredRelayConfig, type RelayAttempt, type RelayHttpResponse, type RelayTransport} from '../../src/chain/registeredRelay.js'
import {createRawRelaySubmitter, relayRawRequestId, RelayRawOutcomeUnknownError, type RelayRawAttempt, type RelayRawOutcome} from '../../src/chain/relayRaw.js'
import {createRelaySession, createRelaySessionKey, isRelayVoucherRefusal, readRelaySessionMaxAge, relaySessionDigest, relaySessionHeldBack, relaySessionProofHash,
  RELAY_SESSION_DOMAIN, RELAY_SESSION_PROMPT_OPEN, RELAY_SESSION_PROOF_DOMAIN, type RelaySession, type RelaySessionConfig, type RelaySessionKey} from '../../src/chain/relaySession.js'
import type {RelayVoucher, RelayVoucherIntent} from '../../src/chain/relayVoucher.js'
import type {ServiceApproval} from '../../src/chain/services.js'
import {sessionKeyThumbprint, verifySessionSignature, type SessionKeyJwk} from '../../src/committee/session-grant.js'
import {compoundTokenHash, decodeCompoundToken, type StatusAttestationWire} from '../../src/committee/token.js'
import {requestHash} from '../../src/oid4vp/binding.js'
import {bytesToHex, hexToBytes} from '../../src/crypto/hex.js'
import {onPausedClock, settledError, settledValue} from '../support/pausedClock.js'
import {createSelfNamedSubmitter, type SelfNamedConfig} from '../support/selfNamedRelay.js'

vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))
// The next session key's seed, when a test must know it (to compare with the vectors, or to look for it).
const rng = vi.hoisted(() => ({next: undefined as Uint8Array | undefined}))
vi.mock('@noble/hashes/utils', async original => {
  const real = await original<typeof import('@noble/hashes/utils')>()
  return {...real, randomBytes: (length?: number) => { const fixed = rng.next; rng.next = undefined; return fixed && fixed.length === (length ?? 32) ? fixed.slice() : real.randomBytes(length) }}
})

type Case = {chain_id: string; slot_id: Hex; relay_session_digest: Hex; payload_digest: Hex; request_hash: Hex; token_hash: Hex; request_digest: Hex
  relay_session_proof_hash: Hex; signature: Hex; session_key: SessionKeyJwk; session_key_thumbprint: Hex}
const V = JSON.parse(readFileSync(new URL('../relay-session-vectors.json', import.meta.url), 'utf8')) as {cases: Case[]; relay_session_domain: string; relay_session_proof_domain: string}

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const forwarder = address('11'), target = address('22'), slot = hash('77')
const accounts = ['01', '02', '03', '04'].map(k => privateKeyToAccount(hash(k)))
const chainDef = defineChain({id: 31337, name: 'fixture', nativeCurrency: {name: 'ETH', symbol: 'ETH', decimals: 18}, rpcUrls: {default: {http: ['http://localhost:1']}}})
const approval = (id: string): ServiceApproval => ({chainId: 31337, registry: address('44'), serviceId: hash(id), owner: address('55'), revision: 1n, manifestHash: hash('66'), serviceType: 0})
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
const json = (status: number, value: unknown, retryAfterMs?: number): RelayHttpResponse => ({status, body: encode(value), ...(retryAfterMs !== undefined ? {retryAfterMs} : {})})
const rejected = (reason: string, retryAfterMs?: number) => json(422, {id: '', state: 'rejected', reason}, retryAfterMs)
const seconds = () => Math.floor(Date.now() / 1000)
const signal = () => new AbortController().signal
const tick = () => new Promise<void>(resolve => { setImmediate(resolve) })
/** What a request ended with, or an error saying that it is still waiting after a few turns of the event loop. */
const ended = async <T>(request: Promise<T>): Promise<T | Error> => Promise.race([request, (async () => { for (let i = 0; i < 20; i++) await tick(); return new Error('still waiting') })()])

const digestFor = (key: SessionKeyJwk) => bytesToHex(relaySessionDigest(31337, hexToBytes(slot), sessionKeyThumbprint(key))) as Hex
/** The sponsor's signed operation for a session digest, as an honest relayer answers the intent. */
function intentFor(digest: Hex, overrides: {operation?: Record<string, unknown>; delegation?: Record<string, unknown>; top?: Record<string, unknown>} = {}): RelayVoucherIntent {
  const now = seconds()
  return {operation: {chain_id: 31337, slot_id: slot, action: 'relay', payload_digest: sha256(digest), description: 'Sponsor this relay session', exp: now + 300, ...overrides.operation},
    operation_sig: `0x${'aa'.repeat(65)}`, delegation: {chain_id: 31337, slot_ids: [slot], actions: ['relay'], delegate: accounts[0]!.address, nonce: 1, exp: now + 400, signature: `0x${'bb'.repeat(65)}`, ...overrides.delegation},
    message_hex: digest, sponsorship_slot: slot, ...overrides.top} as RelayVoucherIntent
}
/** A voucher whose token binds `digest`; `seed` tells one presentation's token from the next. */
function voucherFor(digest: Hex, {seed = '01', lifetime = 300, statusUntil}: {seed?: string; lifetime?: number; statusUntil?: number} = {}): RelayVoucher {
  const now = seconds()
  return {compound_token: {token_type: 'JWT', seed: hash(seed), epoch: 1, slot_id: slot, vp_hash: hash('02'), holder_hash: hash('03'), rule_hash: hash('04'),
    request_hash: bytesToHex(requestHash(31337, hexToBytes(slot), 'relay', hexToBytes(sha256(digest)))), binding: 'holder_key', verifier_indexes: [0], iat: now, exp: now + lifetime,
    signatures: [{verifier_index: 0, signature: `0x${'ab'.repeat(64)}`}]}, verifier_proofs: [{verifier_index: 0, operator: accounts[0]!.address, pubkey: hash('05'), proof: []}],
    ...(statusUntil !== undefined ? {status_attestations: [attestation(statusUntil)]} : {})}
}
const attestation = (until: number, mark = 'cd'): StatusAttestationWire => ({verifier_index: 0, status_until: until, signature: `0x${mark.repeat(64)}`})
const tokenHashOf = (voucher: RelayVoucher) => compoundTokenHash(decodeCompoundToken(voucher.compound_token))
/** An honest relayer's answer to the session-intent POST. */
const intent = vi.fn(async (body: Uint8Array) => encode(intentFor(digestFor(decode(body).session_key as SessionKeyJwk))))

beforeEach(() => {
  rng.next = undefined
  intent.mockClear()
  vi.mocked(authenticateApprovedService).mockReset()
  vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => ({record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-forward', 'relay-raw']}} as Awaited<ReturnType<typeof authenticateApprovedService>>))
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('relay session wire values against the network vectors', () => {
  it('has the network\'s domains', () => {
    expect(RELAY_SESSION_DOMAIN).toBe(V.relay_session_domain)
    expect(RELAY_SESSION_PROOF_DOMAIN).toBe(V.relay_session_proof_domain)
    expect(V.cases).toHaveLength(6)
  })

  it.each(V.cases.map(c => [`${c.session_key.kty} on chain ${c.chain_id}`, c] as const))('reproduces the session digest, request hash and proof hash: %s', (_name, c) => {
    const thumbprint = sessionKeyThumbprint(c.session_key)
    expect(bytesToHex(thumbprint)).toBe(c.session_key_thumbprint)
    const digest = relaySessionDigest(BigInt(c.chain_id), hexToBytes(c.slot_id), thumbprint)
    expect(bytesToHex(digest)).toBe(c.relay_session_digest)
    expect(bytesToHex(sha256Bytes(digest))).toBe(c.payload_digest)
    // What the committee token binds: the `relay` request hash over SHA-256 of the session digest.
    expect(bytesToHex(requestHash(BigInt(c.chain_id), hexToBytes(c.slot_id), 'relay', sha256Bytes(digest)))).toBe(c.request_hash)
    const proofHash = relaySessionProofHash(hexToBytes(c.token_hash), hexToBytes(c.request_digest))
    expect(bytesToHex(proofHash)).toBe(c.relay_session_proof_hash)
    expect(verifySessionSignature(c.session_key, proofHash, hexToBytes(c.signature))).toBe(true)
    // The signature is over this proof hash and no other.
    expect(verifySessionSignature(c.session_key, relaySessionProofHash(hexToBytes(c.token_hash), hexToBytes(hash('7e'))), hexToBytes(c.signature))).toBe(false)
    expect(verifySessionSignature(c.session_key, relaySessionProofHash(hexToBytes(hash('7b')), hexToBytes(c.request_digest)), hexToBytes(c.signature))).toBe(false)
  })

  it('signs byte for byte what the network signs with the same Ed25519 key', async () => {
    // The vectors' Ed25519 key is the seed 0x5a..5a; the SDK's own key object must produce their signatures.
    rng.next = new Uint8Array(32).fill(0x5a)
    const key = await createRelaySessionKey()
    for (const c of V.cases.filter(c => c.session_key.kty === 'OKP')) {
      expect(key.jwk).toEqual(c.session_key)
      expect(bytesToHex(await key.sign(hexToBytes(c.relay_session_proof_hash)))).toBe(c.signature)
    }
  })

  it('signs P-256 proofs as ES256 with the proof hash as the message', () => {
    // The vectors' P-256 key is the scalar 0x42..42. RFC 6979 makes the signature reproducible:
    // SHA-256 is applied to the 32-byte proof hash exactly once.
    for (const c of V.cases.filter(c => c.session_key.kty === 'EC')) {
      const signature = p256.sign(sha256Bytes(hexToBytes(c.relay_session_proof_hash)), new Uint8Array(32).fill(0x42), {lowS: false, prehash: false}).toCompactRawBytes()
      expect(bytesToHex(signature)).toBe(c.signature)
      expect(p256.sign(hexToBytes(c.relay_session_proof_hash), new Uint8Array(32).fill(0x42), {lowS: false, prehash: false}).toCompactRawBytes()).not.toEqual(signature)
    }
  })

  it('refuses malformed digest and proof inputs', () => {
    const word = new Uint8Array(32)
    expect(() => relaySessionDigest(-1, word, word)).toThrow(/Invalid relay session digest input/)
    expect(() => relaySessionDigest(1n << 64n, word, word)).toThrow(/Invalid relay session digest input/)
    expect(() => relaySessionDigest(1, new Uint8Array(31), word)).toThrow(/Invalid relay session digest input/)
    expect(() => relaySessionDigest(1, word, new Uint8Array(33))).toThrow(/Invalid relay session digest input/)
    expect(() => relaySessionProofHash(new Uint8Array(31), word)).toThrow(/Invalid relay session proof input/)
    expect(() => relaySessionProofHash(word, new Uint8Array(20))).toThrow(/Invalid relay session proof input/)
  })
})

describe('relay session keys', () => {
  const proofHash = hexToBytes(hash('9c'))

  it('creates an Ed25519 key by default and a P-256 key on request, each verifying as the relayer verifies', async () => {
    const ed = await createRelaySessionKey()
    expect(ed.jwk).toMatchObject({kty: 'OKP', crv: 'Ed25519'})
    expect(verifySessionSignature(ed.jwk, proofHash, await ed.sign(proofHash))).toBe(true)
    const generate = vi.spyOn(globalThis.crypto.subtle, 'generateKey')
    const ec = await createRelaySessionKey({alg: 'ES256'})
    // The platform key cannot be exported: the private half exists only inside WebCrypto.
    expect(generate).toHaveBeenCalledWith({name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign', 'verify'])
    generate.mockRestore()
    expect(ec.jwk).toMatchObject({kty: 'EC', crv: 'P-256'})
    expect(Object.keys(ec.jwk).sort()).toEqual(['crv', 'kty', 'x', 'y'])
    const signature = await ec.sign(proofHash)
    expect(signature).toHaveLength(64)
    expect(verifySessionSignature(ec.jwk, proofHash, signature)).toBe(true)
    expect(verifySessionSignature(ec.jwk, hexToBytes(hash('9d')), signature)).toBe(false)
    expect((await createRelaySessionKey()).jwk.x).not.toBe(ed.jwk.x)
  })

  it('falls back to an in-memory P-256 key where WebCrypto has none', async () => {
    for (const subtle of [undefined, {generateKey: async () => { throw new Error('NotSupportedError') }}]) {
      vi.stubGlobal('crypto', {getRandomValues: <T extends ArrayBufferView>(view: T) => view, subtle})
      const key = await createRelaySessionKey({alg: 'ES256'})
      vi.unstubAllGlobals()
      expect(key.jwk).toMatchObject({kty: 'EC', crv: 'P-256'})
      expect(verifySessionSignature(key.jwk, proofHash, await key.sign(proofHash))).toBe(true)
      key.dispose()
      await expect(key.sign(proofHash)).rejects.toThrow(/disposed/)
    }
  })

  it('signs 32-byte hashes only, and nothing once disposed', async () => {
    for (const alg of ['Ed25519', 'ES256'] as const) {
      const key = await createRelaySessionKey({alg})
      await expect(key.sign(new Uint8Array(31))).rejects.toThrow(/32-byte hashes only/)
      await expect(key.sign('00'.repeat(32) as never)).rejects.toThrow(/32-byte hashes only/)
      key.dispose()
      await expect(key.sign(proofHash)).rejects.toThrow(/disposed/)
    }
    await expect(createRelaySessionKey({alg: 'RS256' as never})).rejects.toThrow(/Unsupported relay session key algorithm/)
  })
})

/** Everything reachable from `value` through own properties, including hidden ones. */
function reachable(value: unknown, seen = new Set<unknown>()): unknown[] {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return [value]
  seen.add(value)
  if (ArrayBuffer.isView(value)) return [value]
  return [value, ...Reflect.ownKeys(value).flatMap(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!
    return 'value' in descriptor ? reachable(descriptor.value, seen) : []
  })]
}
/** Whether the secret bytes appear in anything reachable from `value`, raw or in a usual encoding. */
function reveals(value: unknown, secret: Uint8Array): boolean {
  const forms = [Buffer.from(secret).toString('hex'), Buffer.from(secret).toString('base64url'), Buffer.from(secret).toString('base64'), Array.from(secret).join(',')]
  return reachable(value).some(item => item instanceof Uint8Array ? Buffer.from(item).includes(Buffer.from(secret))
    : typeof item === 'string' && forms.some(form => item.includes(form) || item.replaceAll(' ', '').includes(form)))
}

describe('a relay session presents once at a time', () => {
  const open = (overrides: Partial<RelaySessionConfig> = {}) => {
    let presented = 0
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => voucherFor(sessionDigest, {seed: (++presented).toString().padStart(2, '0')}))
    return {authorize, session: createRelaySession({chainId: 31337, slotId: slot, authorize, ...overrides})}
  }

  it('sends nothing until a request needs a voucher, then posts its public key and presents under the recomputed digest', async () => {
    const {session, authorize} = open()
    expect(session.current()).toBeUndefined()
    expect(intent).not.toHaveBeenCalled()
    const grant = await session.acquire({intent, signal: signal()})
    expect(decode(intent.mock.calls[0]![0])).toEqual({session_key: session.sessionKey})
    const context = authorize.mock.calls[0]![0] as unknown as {intent: RelayVoucherIntent; sessionKey: SessionKeyJwk; sessionDigest: Hex; signal: AbortSignal}
    expect(context.sessionDigest).toBe(digestFor(session.sessionKey))
    expect(context.sessionKey).toEqual(session.sessionKey)
    expect(context.intent.message_hex).toBe(context.sessionDigest)
    expect(context.signal).toBeInstanceOf(AbortSignal)
    expect(grant).toMatchObject({generation: 1, tokenHash: bytesToHex(tokenHashOf(grant.voucher))})
    expect(session.current()).toBe(grant)
    // The voucher is the application's reply, frozen: a submitter cannot alter what was authorised.
    expect(Object.isFrozen(grant.voucher) && Object.isFrozen(grant.voucher.compound_token)).toBe(true)
    // A second request reuses it without another presentation.
    expect(await session.acquire({intent, signal: signal()})).toBe(grant)
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(intent).toHaveBeenCalledTimes(1)
  })

  it('runs ONE presentation for any number of requests that wait for it', async () => {
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => { await gate; return voucherFor(sessionDigest) })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const waiting = Array.from({length: 8}, () => session.acquire({intent, signal: signal()}))
    await tick()
    expect(intent).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledTimes(1)
    release()
    const grants = await Promise.all(waiting)
    expect(new Set(grants).size).toBe(1)
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(intent).toHaveBeenCalledTimes(1)
  })

  it('lets the waiting requests present again, still one at a time, when the shared presentation fails', async () => {
    let calls = 0, running = 0, most = 0
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => {
      most = Math.max(most, ++running)
      await tick()
      running--
      if (++calls === 1) throw new Error('the holder declined')
      return voucherFor(sessionDigest)
    })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const results = await Promise.allSettled(Array.from({length: 5}, () => session.acquire({intent, signal: signal()})))
    // The request that ran the failed presentation fails with it; the others share one retry.
    expect(results.map(r => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled'])
    expect((results[0] as PromiseRejectedResult).reason).toMatchObject({message: 'the holder declined'})
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(most).toBe(1)
  })

  it('ends a waiting request with its own cancellation and leaves the presentation running for the others', async () => {
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => { await gate; return voucherFor(sessionDigest) })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const first = session.acquire({intent, signal: signal()})
    const controller = new AbortController()
    const second = session.acquire({intent, signal: controller.signal})
    await tick()
    controller.abort(new Error('request deadline'))
    await expect(second).rejects.toThrow('request deadline')
    release()
    await expect(first).resolves.toMatchObject({generation: 1})
    expect(authorize).toHaveBeenCalledTimes(1)
    await expect(session.acquire({intent, signal: AbortSignal.abort(new Error('already over'))})).rejects.toThrow('already over')
    await expect(session.acquire({intent} as never)).rejects.toThrow(/Invalid relay session request/)
  })

  it.each([
    ['another session key', () => intentFor(digestFor({kty: 'OKP', crv: 'Ed25519', x: V.cases[0]!.session_key.x}))],
    ['a request digest instead of the session digest', () => intentFor(hash('ee'))],
    ['another slot in the operation', (d: Hex) => intentFor(d, {operation: {slot_id: hash('78')}})],
    ['another sponsorship slot', (d: Hex) => intentFor(d, {top: {sponsorship_slot: hash('78')}})],
    ['another chain', (d: Hex) => intentFor(d, {operation: {chain_id: 31338}})],
    ['another action', (d: Hex) => intentFor(d, {operation: {action: 'sign'}})],
    ['another payload digest', (d: Hex) => intentFor(d, {operation: {payload_digest: hash('ee')}})],
    ['an expired operation', (d: Hex) => intentFor(d, {operation: {exp: seconds() - 1}})],
    ['an operation beyond an hour', (d: Hex) => intentFor(d, {operation: {exp: seconds() + 3_601}, delegation: {exp: seconds() + 4_000}})],
    ['a delegation that ends before the operation', (d: Hex) => intentFor(d, {delegation: {exp: seconds() + 299}})],
    ['a delegation beyond thirty days', (d: Hex) => intentFor(d, {delegation: {exp: seconds() + 31 * 86_400}})],
    ['a delegation for another slot', (d: Hex) => intentFor(d, {delegation: {slot_ids: [hash('78')]}})],
    ['a delegation without the relay action', (d: Hex) => intentFor(d, {delegation: {actions: ['sign']}})],
    ['a delegation for another chain', (d: Hex) => intentFor(d, {delegation: {chain_id: 1}})],
    ['a malformed operation signature', (d: Hex) => intentFor(d, {top: {operation_sig: '0x00'}})],
  ])('refuses an intent that carries %s, before the holder is asked', async (_what, build) => {
    const {session, authorize} = open()
    const hostile = vi.fn(async () => encode(build(digestFor(session.sessionKey))))
    await expect(session.acquire({intent: hostile, signal: signal()})).rejects.toThrow(/Relay voucher intent does not bind this request and sponsorship slot/)
    expect(authorize).not.toHaveBeenCalled()
    expect(session.current()).toBeUndefined()
  })

  it('refuses an intent reply that is not a bounded JSON object', async () => {
    const {session, authorize} = open()
    await expect(session.acquire({intent: async () => new Uint8Array(65_537), signal: signal()})).rejects.toThrow(/too large/)
    await expect(session.acquire({intent: async () => 'text' as never, signal: signal()})).rejects.toThrow(/too large/)
    await expect(session.acquire({intent: async () => encode([1, 2]), signal: signal()})).rejects.toThrow(/Invalid relay voucher intent/)
    await expect(session.acquire({intent: async () => new Uint8Array([0xff, 0xfe]), signal: signal()})).rejects.toThrow()
    expect(authorize).not.toHaveBeenCalled()
  })

  it.each([
    ['another session key', (d: Hex) => { void d; return voucherFor(digestFor(V.cases[0]!.session_key)) }],
    ['one request', () => voucherFor(hash('ee'))],
    ['another slot', (d: Hex) => ({...voucherFor(d), compound_token: {...voucherFor(d).compound_token, slot_id: hash('78')}})],
    ['an expired token', (d: Hex) => voucherFor(d, {lifetime: 0})],
    ['a payment', (d: Hex) => ({...voucherFor(d), compound_token: {...voucherFor(d).compound_token, payment_hash: hash('09')}})],
    ['an unknown member', (d: Hex) => ({...voucherFor(d), session_secret: 'x'})],
    ['no membership proof', (d: Hex) => ({...voucherFor(d), verifier_proofs: []})],
  ])('refuses a voucher bound to %s', async (_what, build) => {
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize: async ({sessionDigest}) => build(sessionDigest) as RelayVoucher})
    await expect(session.acquire({intent, signal: signal()})).rejects.toThrow()
    expect(session.current()).toBeUndefined()
  })

  it('presents again shortly before the token expires and after the relayer\'s session age', async () => {
    vi.useFakeTimers({now: 1_800_000_000_000, toFake: ['Date']})
    const {session, authorize} = open()
    const first = await session.acquire({intent, signal: signal()})
    expect(first.exp).toBe(1_800_000_300)
    vi.setSystemTime(1_800_000_294_000)
    expect(session.current()).toBe(first)
    // Five seconds before `exp` the voucher is no longer sent.
    vi.setSystemTime(1_800_000_295_000)
    expect(session.current()).toBeUndefined()
    const second = await session.acquire({intent, signal: signal()})
    expect(second.generation).toBe(2)
    expect(second.tokenHash).not.toBe(first.tokenHash)
    expect(authorize).toHaveBeenCalledTimes(2)
    // A relayer that accepts a session token for 40 s ends the voucher 40 s after its `iat`.
    const short = open({maxAgeSecs: 40})
    const grant = await short.session.acquire({intent, signal: signal()})
    expect(grant.exp).toBe(seconds() + 40)
    vi.setSystemTime(Date.now() + 34_000)
    expect(short.session.current()).toBe(grant)
    vi.setSystemTime(Date.now() + 1_000)
    expect(short.session.current()).toBeUndefined()
  })

  it('keeps a newer voucher when an older one is reported refused', async () => {
    const {session, authorize} = open()
    const first = await session.acquire({intent, signal: signal()})
    session.invalidate(first)
    expect(session.current()).toBeUndefined()
    const second = await session.acquire({intent, signal: signal()})
    // A request still holding the first voucher reports it refused: the second one stays.
    session.invalidate(first)
    expect(session.current()).toBe(second)
    expect(authorize).toHaveBeenCalledTimes(2)
  })

  it('closes for good and disposes the key it created', async () => {
    const {session} = open()
    const grant = await session.acquire({intent, signal: signal()})
    session.close()
    expect(session.current()).toBeUndefined()
    await expect(session.acquire({intent, signal: signal()})).rejects.toThrow(/Relay session closed/)
    await expect(grant.prove(hash('0a'))).rejects.toThrow(/disposed/)
    // A key the application supplied is the application's to dispose.
    const key = await createRelaySessionKey()
    const own = open({key})
    own.session.close()
    await expect(key.sign(hexToBytes(hash('0a')))).resolves.toHaveLength(64)
    // A presentation that completes after the session closed leaves no voucher behind.
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const late = createRelaySession({chainId: 31337, slotId: slot, authorize: async ({sessionDigest}) => { await gate; return voucherFor(sessionDigest) }})
    const pending = late.acquire({intent, signal: signal()})
    await tick()
    late.close()
    release()
    await expect(pending).rejects.toThrow(/Relay session closed/)
    expect(late.current()).toBeUndefined()
  })

  it('refuses a malformed configuration', () => {
    const authorize = async () => voucherFor(hash('ee'))
    const bad: Partial<RelaySessionConfig>[] = [{chainId: 0}, {chainId: 1.5}, {slotId: '0x77' as Hex}, {slotId: hash('00')}, {authorize: undefined as never}, {refreshStatus: 'yes' as never},
      {refreshMs: 9_999}, {refreshMs: 120_001}, {maxAgeSecs: 0}, {maxAgeSecs: 3_601}]
    for (const overrides of bad) expect(() => createRelaySession({chainId: 31337, slotId: slot, authorize, ...overrides}), JSON.stringify(overrides)).toThrow(/Invalid relay session configuration/)
    expect(() => createRelaySession({chainId: 31337, slotId: slot, authorize, key: {jwk: V.cases[0]!.session_key} as RelaySessionKey})).toThrow(/Invalid relay session key/)
    expect(() => createRelaySession({chainId: 31337, slotId: slot, authorize, key: {jwk: {kty: 'OKP', crv: 'Ed25519', x: 'AA', d: 'AA'}, sign: async () => new Uint8Array(64), dispose() {}} as never})).toThrow(/private member/)
  })

  it('proves each request id under the token hash, and nothing else', async () => {
    const {session} = open()
    const grant = await session.acquire({intent, signal: signal()})
    const proof = await grant.prove(hash('7d'))
    expect(proof.session_key).toEqual(session.sessionKey)
    expect(verifySessionSignature(session.sessionKey, relaySessionProofHash(tokenHashOf(grant.voucher), hexToBytes(hash('7d'))), hexToBytes(proof.signature))).toBe(true)
    expect((await grant.prove(hash('7e'))).signature).not.toBe(proof.signature)
    await expect(grant.prove('0x7d' as Hex)).rejects.toThrow(/Invalid relay request id/)
    const short = createRelaySession({chainId: 31337, slotId: slot, authorize: async ({sessionDigest}) => voucherFor(sessionDigest),
      key: {jwk: V.cases[0]!.session_key, sign: async () => new Uint8Array(63), dispose() {}}})
    await expect((await short.acquire({intent, signal: signal()})).prove(hash('7d'))).rejects.toThrow(/malformed signature/)
  })
})

describe('a relay session renews its voucher ahead of its end', () => {
  const t0 = 1_800_000_000_000
  /** Presentations attest status for `status` seconds (not at all when null) on a token of `lifetime` seconds. */
  function open(refreshStatus: RelaySessionConfig['refreshStatus'], overrides: Partial<RelaySessionConfig> = {}, token: {status?: number | null; lifetime?: number} = {}) {
    let presented = 0
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex; signal: AbortSignal}) => voucherFor(sessionDigest, {seed: (++presented).toString().padStart(2, '0'), lifetime: token.lifetime,
      statusUntil: token.status === null ? undefined : seconds() + (token.status ?? 30)}))
    return {authorize, session: createRelaySession({chainId: 31337, slotId: slot, authorize, refreshStatus, ...overrides})}
  }
  /** Let a renewal that was started in the background run to its end. */
  const background = async () => { for (let i = 0; i < 8; i++) await tick() }
  const gated = () => { let release = () => {}, fail = (_error: Error) => {}; const gate = new Promise<void>((resolve, reject) => { release = resolve; fail = reject }); return {gate, release: () => release(), fail: (error: Error) => fail(error)} }

  it('refreshes in the background when the attestations are about to lapse, while the voucher in hand keeps being handed out', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const g = gated()
    const refreshStatus = vi.fn(async () => { await g.gate; return {statusAttestations: [attestation(seconds() + 30, 'ce')]} })
    const {session, authorize} = open(refreshStatus)
    const first = await session.acquire({intent, signal: signal()})
    // 30 s of status: a refresh is due 8 s before the lapse.
    vi.setSystemTime(t0 + 21_999)
    expect(session.current({intent})).toBe(first)
    expect(await session.acquire({intent, signal: signal()})).toBe(first)
    expect(refreshStatus).not.toHaveBeenCalled()
    vi.setSystemTime(t0 + 22_000)
    // Asking without a way to renew starts nothing.
    expect(session.current()).toBe(first)
    expect(session.current({} as never)).toBe(first)
    expect(refreshStatus).not.toHaveBeenCalled()
    // The request that finds the refresh due starts it, and is not held up by it.
    expect(session.current({intent})).toBe(first)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    expect(refreshStatus.mock.calls[0]![0 as never]).toMatchObject({voucher: first.voucher, tokenHash: first.tokenHash})
    // ONE refresh in flight, however many requests pass meanwhile.
    vi.setSystemTime(t0 + 25_000)
    expect(session.current({intent})).toBe(first)
    expect(await session.acquire({intent, signal: signal()})).toBe(first)
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    g.release()
    await background()
    const refreshed = session.current()!
    // The same presentation and token; only the attestations are new.
    expect(refreshed).not.toBe(first)
    expect(refreshed.generation).toBe(1)
    expect(refreshed.tokenHash).toBe(first.tokenHash)
    expect(refreshed.exp).toBe(first.exp)
    expect(refreshed.voucher.compound_token).toEqual(first.voucher.compound_token)
    expect(refreshed.voucher.status_attestations).toEqual([attestation(Math.floor(t0 / 1000) + 55, 'ce')])
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(intent).toHaveBeenCalledTimes(1)
  })

  it('hands the voucher out until its attestations really lapse, and only then waits for the refresh in flight', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const g = gated()
    const refreshStatus = vi.fn(async () => { await g.gate; return {statusAttestations: [attestation(seconds() + 30, 'ce')]} })
    const {session, authorize} = open(refreshStatus)
    const first = await session.acquire({intent, signal: signal()})
    vi.setSystemTime(t0 + 22_000)
    expect(session.current({intent})).toBe(first)
    // Two seconds before the lapse the voucher is no longer sent: the request still has to reach the relayer.
    vi.setSystemTime(t0 + 27_999)
    expect(session.current({intent})).toBe(first)
    vi.setSystemTime(t0 + 28_000)
    expect(session.current({intent})).toBeUndefined()
    let got: unknown
    const waiting = session.acquire({intent, signal: signal()}).then(grant => { got = grant; return grant })
    await background()
    // It waits for the refresh that is already running: no second one, no presentation.
    expect(got).toBeUndefined()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    g.release()
    const refreshed = await waiting
    expect(refreshed.generation).toBe(1)
    expect(refreshed).toBe(session.current())
    expect(refreshed.voucher.status_attestations).toEqual([attestation(Math.floor(t0 / 1000) + 58, 'ce')])
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
  })

  it('refreshes about every 30 s at the latest when the attestations would last longer', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const refreshStatus = vi.fn(async () => ({statusAttestations: [attestation(seconds() + 300, 'ce')]}))
    const {session} = open(refreshStatus)
    await session.acquire({intent, signal: signal()})
    vi.setSystemTime(t0 + 22_000)
    session.current({intent})
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    // Attested for 300 s now: the next refresh is due 30 s after this one, not at the lapse.
    vi.setSystemTime(t0 + 22_000 + 29_999)
    session.current({intent})
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    vi.setSystemTime(t0 + 22_000 + 30_000)
    session.current({intent})
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(2)
  })

  it('never refreshes within 10 s of the last refresh', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    // Each refresh attests for 14 s only: due again 6 s later, which the verifiers would refuse.
    const refreshStatus = vi.fn(async () => ({statusAttestations: [attestation(seconds() + 14, 'ce')]}))
    const {session, authorize} = open(refreshStatus)
    await session.acquire({intent, signal: signal()})
    vi.setSystemTime(t0 + 22_000)
    session.current({intent})
    await background()
    const refreshed = session.current()!
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    vi.setSystemTime(t0 + 22_000 + 9_999)
    expect(session.current({intent})).toBe(refreshed)
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    vi.setSystemTime(t0 + 22_000 + 10_000)
    expect(session.current({intent})).toBe(refreshed)
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(2)
    expect(authorize).toHaveBeenCalledTimes(1)
  })

  it('replaces a voucher whose attestations lapse within 10 s of its last refresh by a presentation, never by an early refresh', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const refreshStatus = vi.fn(async () => ({statusAttestations: [attestation(seconds() + 9, 'ce')]}))
    const {session, authorize} = open(refreshStatus)
    await session.acquire({intent, signal: signal()})
    vi.setSystemTime(t0 + 22_000)
    session.current({intent})
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    // Attested until 31 s, sent until 29 s; the verifiers accept the next refresh from 32 s.
    vi.setSystemTime(t0 + 29_000)
    expect(session.current({intent})).toBeUndefined()
    expect((await session.acquire({intent, signal: signal()})).generation).toBe(2)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledTimes(2)
  })

  it('refreshes a lapsed voucher for the request that waits, when the verifiers accept a refresh', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const refreshStatus = vi.fn(async () => ({statusAttestations: [attestation(seconds() + 30, 'ce')]}))
    const {session, authorize} = open(refreshStatus)
    const first = await session.acquire({intent, signal: signal()})
    // No request came while the refresh was due: the attestations have lapsed.
    vi.setSystemTime(t0 + 40_000)
    expect(session.current({intent})).toBeUndefined()
    expect(refreshStatus).not.toHaveBeenCalled()
    const refreshed = await session.acquire({intent, signal: signal()})
    expect(refreshed.generation).toBe(1)
    expect(refreshed.tokenHash).toBe(first.tokenHash)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledTimes(1)
    // Past the token's own end no refresh helps: present.
    vi.setSystemTime(t0 + 295_000)
    expect((await session.acquire({intent, signal: signal()})).generation).toBe(2)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
  })

  it('presents in the background when a refresh is refused, and hands the voucher in hand out meanwhile', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const refreshStatus = vi.fn(async () => { throw Object.assign(new Error('refused'), {code: 'status_refresh_context_changed'}) })
    const {session, authorize} = open(refreshStatus)
    const first = await session.acquire({intent, signal: signal()})
    const g = gated()
    authorize.mockImplementationOnce(async ({sessionDigest}) => { await g.gate; return voucherFor(sessionDigest, {seed: '02', statusUntil: seconds() + 30}) })
    vi.setSystemTime(t0 + 22_000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledTimes(2)
    // The presentation runs; the requests see no difference.
    expect(session.current({intent})).toBe(first)
    expect(await session.acquire({intent, signal: signal()})).toBe(first)
    g.release()
    await background()
    const second = session.current()!
    expect(second.generation).toBe(2)
    expect(second.tokenHash).not.toBe(first.tokenHash)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledTimes(2)
  })

  it('never refreshes a token again after a refused refresh', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const refreshStatus = vi.fn(async () => { throw new Error('refused') })
    const {session, authorize} = open(refreshStatus, {refreshMs: 10_000}, {status: 60})
    const first = await session.acquire({intent, signal: signal()})
    authorize.mockImplementationOnce(async () => { throw new Error('the holder is away') })
    // Refresh due after 10 s: refused, and the presentation that follows fails too.
    vi.setSystemTime(t0 + 10_000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledTimes(2)
    // The voucher in hand is good until its attestations lapse (58 s): it stays, without another refresh.
    for (const at of [20_000, 30_000, 47_999]) {
      vi.setSystemTime(t0 + at)
      expect(session.current({intent})).toBe(first)
      await background()
    }
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledTimes(2)
    // Ten seconds before that lapse a presentation starts.
    vi.setSystemTime(t0 + 48_000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(3)
    expect(session.current()!.generation).toBe(2)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no attestation', async () => ({statusAttestations: []})],
    ['no attestation under a deadline it only claims', async () => ({statusAttestations: [], statusUntil: seconds() + 30})],
    ['an attestation that has already lapsed', async () => ({statusAttestations: [attestation(seconds() - 1, 'ce')]})],
    ['an attestation that lapses this very moment', async () => ({statusAttestations: [attestation(seconds(), 'ce')]})],
    ['more attestations than the voucher has signers', async () => ({statusAttestations: [attestation(seconds() + 30, 'ce'), {...attestation(seconds() + 30, 'cf'), verifier_index: 1}]})],
    ['a malformed attestation', async () => ({statusAttestations: [{verifier_index: 0, status_until: seconds() + 30, signature: '0x00'}]})],
    ['an unusable deadline', async () => ({statusAttestations: [attestation(seconds() + 30, 'ce')], statusUntil: Number.NaN})],
    ['a deadline that is not a number', async () => ({statusAttestations: [attestation(seconds() + 30, 'ce')], statusUntil: `${seconds() + 30}` as never})],
    ['no object', async () => 'refreshed' as never],
    ['a list carrying the answer\'s members', async () => Object.assign([], {statusAttestations: [attestation(seconds() + 30, 'ce')]}) as never],
    ['no attestation list', async () => ({}) as never],
  ])('treats a refresh answer with %s as a refused refresh', async (_what, answer) => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const {session, authorize} = open(vi.fn(answer))
    const first = await session.acquire({intent, signal: signal()})
    vi.setSystemTime(t0 + 22_000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(session.current()!.generation).toBe(2)
    expect(authorize).toHaveBeenCalledTimes(2)
  })

  it('asks for at most sixteen refreshes of one token, then presents 10 s before its attestations lapse', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const refreshStatus = vi.fn(async () => ({statusAttestations: [attestation(seconds() + 30, 'ce')]}))
    // A token that outlives sixteen refreshes (the relayer's own limit ends a real one first).
    const {session, authorize} = open(refreshStatus, {maxAgeSecs: 3_600}, {lifetime: 900})
    await session.acquire({intent, signal: signal()})
    for (let i = 1; i <= 16; i++) {
      vi.setSystemTime(t0 + i * 22_000)
      expect(session.current({intent})!.generation).toBe(1)
      await background()
      expect(refreshStatus).toHaveBeenCalledTimes(i)
    }
    // The seventeenth would be refused by every verifier. The voucher is sent until 2 s before the lapse.
    const end = t0 + 16 * 22_000 + 28_000
    vi.setSystemTime(end - 10_001)
    expect(session.current({intent})!.generation).toBe(1)
    await background()
    expect(authorize).toHaveBeenCalledTimes(1)
    vi.setSystemTime(end - 10_000)
    expect(session.current({intent})!.generation).toBe(1)
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(refreshStatus).toHaveBeenCalledTimes(16)
    expect(session.current()!.generation).toBe(2)
  })

  it('keeps a long-attested voucher after the sixteenth refresh until its attestations lapse', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const refreshStatus = vi.fn(async () => ({statusAttestations: [attestation(seconds() + 300, 'ce')]}))
    const {session, authorize} = open(refreshStatus, {}, {lifetime: 1_800})
    await session.acquire({intent, signal: signal()})
    let now = t0 + 22_000
    for (let i = 1; i <= 16; i++, now += 30_000) { vi.setSystemTime(now); session.current({intent}); await background() }
    expect(refreshStatus).toHaveBeenCalledTimes(16)
    // Due for a refresh by the clock, but none is left: nothing starts, and the voucher stays while its attestations are good.
    const last = now - 30_000
    vi.setSystemTime(last + 60_000)
    expect(session.current({intent})?.generation).toBe(1)
    await background()
    expect(refreshStatus).toHaveBeenCalledTimes(16)
    expect(authorize).toHaveBeenCalledTimes(1)
    vi.setSystemTime(last + 297_999)
    expect(session.current()?.generation).toBe(1)
    vi.setSystemTime(last + 298_000)
    expect(session.current()).toBeUndefined()
    expect((await session.acquire({intent, signal: signal()})).generation).toBe(2)
    expect(refreshStatus).toHaveBeenCalledTimes(16)
  })

  it('never hands out again a voucher that was refused while its refresh ran, and does not bring it back', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const g = gated()
    const refreshStatus = vi.fn(async () => { await g.gate; return {statusAttestations: [attestation(seconds() + 30, 'ce')]} })
    const {session, authorize} = open(refreshStatus)
    const first = await session.acquire({intent, signal: signal()})
    vi.setSystemTime(t0 + 22_000)
    expect(session.current({intent})).toBe(first)
    await Promise.resolve()
    session.invalidate(first)
    // Refused: gone at once, whatever is in flight.
    expect(session.current({intent})).toBeUndefined()
    const waiting = session.acquire({intent, signal: signal()})
    g.release()
    expect((await waiting).generation).toBe(2)
    expect(session.current()!.generation).toBe(2)
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
  })

  it('keeps a newer voucher when the older one is refused after its replacement arrived', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const {session, authorize} = open(undefined)
    const first = await session.acquire({intent, signal: signal()})
    vi.setSystemTime(t0 + 18_000)
    expect(session.current({intent})).toBe(first)
    await background()
    const second = session.current()!
    expect(second.generation).toBe(2)
    // A request sent under the first voucher is refused by a relayer: the second one stays.
    session.invalidate(first)
    expect(session.current()).toBe(second)
    expect(authorize).toHaveBeenCalledTimes(2)
  })

  it('without a refresh callback, presents 10 s before the attestations lapse', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const {session, authorize} = open(undefined)
    const first = await session.acquire({intent, signal: signal()})
    // Sent for 28 s; the voucher's life is short, so half of it bounds the lead at 14 s and the floor of 10 s applies.
    vi.setSystemTime(t0 + 17_999)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(1)
    vi.setSystemTime(t0 + 18_000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(session.current()!.generation).toBe(2)
  })

  it('never refreshes a token without status attestations, and replaces it 10 s before it ends', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const refreshStatus = vi.fn(async () => ({statusAttestations: [attestation(seconds() + 30, 'ce')]}))
    const {session, authorize} = open(refreshStatus, {}, {status: null})
    const first = await session.acquire({intent, signal: signal()})
    for (const at of [22_000, 200_000, 284_999]) {
      vi.setSystemTime(t0 + at)
      expect(session.current({intent})).toBe(first)
      await background()
    }
    expect(authorize).toHaveBeenCalledTimes(1)
    // The token expires at 300 s and is sent until 295 s.
    vi.setSystemTime(t0 + 285_000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(session.current()!.generation).toBe(2)
    expect(refreshStatus).not.toHaveBeenCalled()
  })

  it.each([
    ['at least 10 s', 3, 10],
    ['twice the last presentation\'s duration', 20, 40],
    ['at most half the voucher\'s life', 100, 59],
  ])('starts the next presentation ahead by %s', async (_rule, took, lead) => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    let presented = 0
    // The first presentation takes `took` seconds; its voucher is attested for 120 s and sent for 118 s.
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => {
      if (presented === 0) vi.setSystemTime(Date.now() + took * 1000)
      return voucherFor(sessionDigest, {seed: (++presented).toString().padStart(2, '0'), statusUntil: seconds() + 120})
    })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const first = await session.acquire({intent, signal: signal()})
    const end = t0 + took * 1000 + 118_000
    vi.setSystemTime(end - lead * 1000 - 1)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(1)
    vi.setSystemTime(end - lead * 1000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(session.current()!.generation).toBe(2)
  })

  it('measures the lead from the LAST presentation, not the first', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    let presented = 0
    // The first presentation takes 20 s, the second one none: the third starts 10 s ahead, not 40 s.
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => {
      if (presented === 0) vi.setSystemTime(Date.now() + 20_000)
      return voucherFor(sessionDigest, {seed: (++presented).toString().padStart(2, '0'), statusUntil: seconds() + 120})
    })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    await session.acquire({intent, signal: signal()})
    const second = t0 + 20_000 + 118_000 - 40_000
    vi.setSystemTime(second)
    session.current({intent})
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    vi.setSystemTime(second + 118_000 - 10_001)
    session.current({intent})
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    vi.setSystemTime(second + 118_000 - 10_000)
    session.current({intent})
    await background()
    expect(authorize).toHaveBeenCalledTimes(3)
  })

  it('never makes a steady stream of requests wait across refresh and presentation cycles, with one renewal in flight at most', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    let running = 0, most = 0, presented = 0
    const jobs: {at: number; done: () => void}[] = []
    /** One renewal step that takes `ms` of the stream's clock. */
    const step = async <T>(ms: number, result: () => T): Promise<T> => {
      most = Math.max(most, ++running)
      try {
        if (ms > 0) await new Promise<void>(resolve => { jobs.push({at: Date.now() + ms, done: resolve}) })
        return result()
      } finally { running-- }
    }
    // Tokens of 120 s, status of 30 s; a refresh takes 1 s and a presentation 3 s (the very first one is there at once).
    const authorize = vi.fn(({sessionDigest}: {sessionDigest: Hex}) => step(presented === 0 ? 0 : 3_000, () => voucherFor(sessionDigest, {seed: (++presented).toString().padStart(2, '0'), lifetime: 120, statusUntil: seconds() + 30})))
    const refreshStatus = vi.fn(() => step(1_000, () => ({statusAttestations: [attestation(seconds() + 30, 'ce')]})))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize, refreshStatus})
    await session.acquire({intent, signal: signal()})
    const generations = new Set<number>()
    let waited = 0, served = 0
    for (let now = t0; now <= t0 + 400_000; now += 500) {
      vi.setSystemTime(now)
      for (const job of jobs.filter(j => j.at <= now)) { jobs.splice(jobs.indexOf(job), 1); job.done() }
      await tick()
      // One request: the voucher is there at once, or the request has waited.
      const grant = await Promise.race([session.acquire({intent, signal: signal()}), tick().then(() => undefined)])
      if (!grant) { waited++; continue }
      served++
      expect(session.current({intent})).toBe(grant)
      generations.add(grant.generation)
      // What it was handed can be sent now: the token is not about to expire and its attestations have not lapsed.
      expect((grant.exp - 5) * 1000).toBeGreaterThan(now)
      expect(Math.min(...grant.voucher.status_attestations!.map(a => a.status_until)) * 1000 - 2_000).toBeGreaterThan(now)
    }
    expect(waited).toBe(0)
    expect(served).toBe(801)
    expect(most).toBe(1)
    // Three presentation cycles after the first presentation, four refreshes in each token's life.
    expect(authorize).toHaveBeenCalledTimes(4)
    expect([...generations]).toEqual([1, 2, 3, 4])
    expect(refreshStatus.mock.calls.length).toBeGreaterThanOrEqual(12)
    expect(refreshStatus.mock.calls.length).toBeLessThanOrEqual(16)
  })

  it('changes nothing for the requests when a renewal ahead fails, and tries again 10 s later', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    let presented = 0
    // The first presentation takes 20 s: the next one starts 40 s before the voucher's end at 138 s.
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => {
      if (presented === 0) vi.setSystemTime(Date.now() + 20_000)
      if (++presented === 2) throw new Error('the agent is unreachable')
      return voucherFor(sessionDigest, {seed: presented.toString().padStart(2, '0'), statusUntil: seconds() + 120})
    })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const first = await session.acquire({intent, signal: signal()})
    vi.setSystemTime(t0 + 98_000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    // It failed. The voucher in hand is untouched and every request gets it at once.
    expect(session.current({intent})).toBe(first)
    expect(await session.acquire({intent, signal: signal()})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    vi.setSystemTime(t0 + 107_999)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    vi.setSystemTime(t0 + 108_000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(3)
    expect(session.current()!.generation).toBe(2)
  })

  it('waits for a renewal started ahead once the voucher has lapsed, and presents itself when that renewal fails', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const {session, authorize} = open(undefined)
    const first = await session.acquire({intent, signal: signal()})
    const g = gated()
    authorize.mockImplementationOnce(async () => { await g.gate; throw new Error('unreachable') })
    vi.setSystemTime(t0 + 18_000)
    expect(session.current({intent})).toBe(first)
    await background()
    expect(authorize).toHaveBeenCalledTimes(2)
    vi.setSystemTime(t0 + 28_000)
    expect(session.current({intent})).toBeUndefined()
    let got: unknown
    const waiting = session.acquire({intent, signal: signal()}).then(grant => { got = grant; return grant })
    await background()
    // No voucher can be sent: the request waits for the presentation in flight, and starts no second one.
    expect(got).toBeUndefined()
    expect(authorize).toHaveBeenCalledTimes(2)
    g.fail(new Error('unreachable'))
    expect((await waiting).generation).toBe(2)
    expect(authorize).toHaveBeenCalledTimes(3)
  })

  it('ends a renewal that runs ahead at its own limit, and with the session', async () => {
    vi.useFakeTimers({now: t0})
    const flush = () => vi.advanceTimersByTimeAsync(0)
    const {session, authorize} = open(undefined, {}, {status: null, lifetime: 3_600})
    const first = await session.acquire({intent, signal: signal()})
    authorize.mockImplementation(() => new Promise<RelayVoucher>(() => {}))
    // Ten seconds before the token is no longer sent, a presentation starts and never answers.
    vi.setSystemTime(t0 + 3_585_000)
    expect(session.current({intent})).toBe(first)
    await flush()
    expect(authorize).toHaveBeenCalledTimes(2)
    const ahead = authorize.mock.calls[1]![0].signal
    await vi.advanceTimersByTimeAsync(299_999)
    expect(ahead.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(ahead.aborted).toBe(true)
    expect((ahead.reason as Error).message).toBe('Relay session renewal exceeded its limit')
    // The application's own promise is still open: a request that needs a voucher starts no second presentation, and ends at its own limit saying so.
    const controller = new AbortController()
    const waiting = session.acquire({intent, signal: controller.signal})
    await flush()
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(relaySessionHeldBack(session)).toBe(true)
    controller.abort(new Error('request over'))
    await expect(waiting).rejects.toMatchObject({message: RELAY_SESSION_PROMPT_OPEN, cause: {message: 'request over'}})
    expect(relaySessionHeldBack(session)).toBe(false)
    expect(authorize).toHaveBeenCalledTimes(2)
    // Closing the session ends a renewal in the background at once.
    const other = open(undefined)
    const grant = await other.session.acquire({intent, signal: signal()})
    other.authorize.mockImplementation(() => new Promise<RelayVoucher>(() => {}))
    vi.setSystemTime(Date.now() + 18_000)
    expect(other.session.current({intent})).toBe(grant)
    await flush()
    const closing = other.authorize.mock.calls[1]![0].signal
    expect(closing.aborted).toBe(false)
    other.session.close()
    expect(closing.aborted).toBe(true)
    expect((closing.reason as Error).message).toBe('Relay session closed')
    await flush()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('relay policy for sessions', () => {
  it('reads the relayer\'s session age limit through a guarded status transport', async () => {
    const request = vi.fn(async (_url: string, _options: {maxBytes: number; signal: AbortSignal}) => encode({voucher_session_max_age_secs: 40, entries: []}))
    await expect(readRelaySessionMaxAge({request}, 'https://01.example.com', signal())).resolves.toBe(40)
    const [url, options] = request.mock.calls[0]!
    expect(url).toBe('https://01.example.com/v1/relay/policy')
    // The route and bound are ones the guarded status transport admits.
    expect(serviceRequestShape('status', url, {maxBytes: options.maxBytes}).method).toBe('GET')
    for (const policy of [{}, {voucher_session_max_age_secs: 0}, {voucher_session_max_age_secs: 3_601}, {voucher_session_max_age_secs: '40'}, {voucher_session_max_age_secs: 1.5}, [40], null]) {
      await expect(readRelaySessionMaxAge({request: async () => encode(policy)}, 'https://01.example.com', signal())).resolves.toBeUndefined()
    }
    await expect(readRelaySessionMaxAge({request: async () => new Uint8Array(16_385)}, 'https://01.example.com', signal())).rejects.toThrow(/too large/)
  })

  it('tells a voucher refusal from every other refusal by the relayer\'s exact prefix', () => {
    expect(isRelayVoucherRefusal('voucher invalid: epoch 7 is not current')).toBe(true)
    expect(isRelayVoucherRefusal('voucher invalid: status attestations are stale')).toBe(true)
    for (const reason of ['voucher invalid', 'voucher invalid:epoch', 'Voucher invalid: x', ' voucher invalid: x', 'voucher required: this target is sponsored for vouchers only',
      'identity budget: exhausted', 'target/selector not sponsored', 'relayer busy: voucher invalid: x', 'duplicate request', 'envelope invalid: voucher invalid: x', 'voucher invalid: ' + 'x'.repeat(512), 7, undefined, null]) {
      expect(isRelayVoucherRefusal(reason), String(reason)).toBe(false)
    }
  })
})

type Wire = RelayAttempt['request']
const entry = (r: Wire) => ({from: r.from, to: r.to, value: 0n, gas: BigInt(r.gas), deadline: r.deadline, data: r.data, signature: r.signature})
const executedLog = (signer: Address, nonce: bigint, tx: Hex) => ({address: forwarder, transactionHash: tx,
  data: encodeAbiParameters([{type: 'uint256'}, {type: 'bool'}], [nonce, true]),
  topics: encodeEventTopics({abi: relayForwarderAbi, eventName: 'ExecutedForwardRequest', args: {signer}}), args: {signer, nonce, success: true}})

/**
 * Several wallets, one relayer and a chain that executes a forwarded request the moment the relayer
 * accepts it. `onForward` decides what the relayer answers to each `/v1/relay/forward` POST.
 */
function fleet() {
  const done = new Map<Hex, Wire>(), nonces = new Map<string, bigint>()
  const posts: {url: string; body: Uint8Array; json: Record<string, unknown>}[] = [], persisted: RelayAttempt[] = []
  const idOf = (request: Wire) => persisted.find(a => a.request.signature === request.signature)!.id
  const client = {
    getChainId: vi.fn(async () => 31337), getBlockNumber: vi.fn(async () => 10n),
    getBlock: vi.fn(async () => ({number: 20n, timestamp: BigInt(seconds()), hash: hash('a0')})),
    readContract: vi.fn(async ({args}: {args: [Address]}) => nonces.get(args[0].toLowerCase()) ?? 0n), estimateGas: vi.fn(async () => 100_000n),
    getTransaction: vi.fn(async ({hash: id}: {hash: Hex}) => { const r = done.get(id); if (!r) throw new Error('transaction not found')
      return {to: forwarder, value: 0n, input: encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]})} }),
    getTransactionReceipt: vi.fn(async ({hash: id}: {hash: Hex}) => { const r = done.get(id); if (!r) throw new Error('receipt not found')
      return {status: 'success', logs: [executedLog(r.from, BigInt(r.nonce), id)], gasUsed: 125_000n, effectiveGasPrice: 2n} }),
    getLogs: vi.fn(async ({args}: {args: {signer: Address}}) => [...done].filter(([, r]) => r.from === args.signer).map(([id, r]) => executedLog(r.from, BigInt(r.nonce), id))),
  }
  const chain = {client} as unknown as TasraChainClient
  const f = {chain, client, posts, persisted,
    forwards: () => posts.filter(p => p.url.endsWith('/v1/relay/forward')),
    intents: () => posts.filter(p => p.url.endsWith('/v1/relay/voucher-session-intent')),
    /** The relayer's answer to a forward POST; the default accepts, which executes the request. */
    onForward: (_request: Record<string, unknown>, _count: number): RelayHttpResponse | 'accept' | Promise<RelayHttpResponse | 'accept'> => 'accept',
    transport: undefined as unknown as RelayTransport,
    wallet: (index: number) => { const w = createWalletClient({account: accounts[index]!, chain: chainDef, transport: http('http://localhost:1')}); return {wallet: w, sign: vi.spyOn(w, 'signTypedData')} },
    submitter: (wallet: ReturnType<typeof createWalletClient>, session: RelaySession, overrides: Partial<SelfNamedConfig> = {}) => createSelfNamedSubmitter(chain,
      {approvals: [approval('01')], forwarder, transport: f.transport, attemptMs: 1, pollMs: 10, timeoutMs: 2_000, session,
        persistAttempt: async a => { persisted.push(structuredClone(a)) }, ...overrides}, wallet as never),
  }
  const exchange = async (url: string, {body}: {body?: Uint8Array}): Promise<RelayHttpResponse> => {
    if (!body) { const id = url.slice(url.lastIndexOf('/') + 1) as Hex; return json(200, done.has(id) ? {id, state: 'mined', tx_hash: id} : {id, state: 'unknown'}) }
    const request = decode(body)
    posts.push({url, body, json: request})
    if (url.endsWith('/v1/relay/voucher-session-intent')) return json(200, JSON.parse(new TextDecoder().decode(await intent(body))))
    const answer = await f.onForward(request, f.forwards().length)
    if (answer !== 'accept') return answer
    const wire = request as unknown as Wire, id = idOf(wire)
    done.set(id, wire)
    nonces.set(wire.from.toLowerCase(), BigInt(wire.nonce) + 1n)
    return json(202, {id, state: 'queued'})
  }
  f.transport = {request: vi.fn(), relayExchange: vi.fn(exchange), relayRequest: vi.fn(async (url, options) => (await exchange(url, options)).body)}
  return f
}
function presenter(options: {lifetime?: number; statusUntil?: () => number} = {}) {
  let presented = 0
  return vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => voucherFor(sessionDigest, {seed: (++presented).toString().padStart(2, '0'), lifetime: options.lifetime, statusUntil: options.statusUntil?.()}))
}
/** The calls of several mocks in the order they happened, each named by `name` (left out when it returns nothing). */
function sequence(marks: Record<string, {mock: {invocationCallOrder: number[]; calls: unknown[][]}}>, name: (mark: string, call: unknown[]) => string | undefined = mark => mark): string[] {
  return Object.entries(marks).flatMap(([mark, m]) => m.mock.invocationCallOrder.map((n, i) => [n, name(mark, m.mock.calls[i]!)] as const))
    .filter((item): item is readonly [number, string] => item[1] !== undefined).sort((a, b) => a[0] - b[0]).map(([, label]) => label)
}
/** The signed forward request inside a POST body, without the voucher and the proof around it. */
const signed = ({voucher: _voucher, voucher_session: _proof, ...request}: Record<string, unknown>) => request

describe('forwarded requests under a relay session', () => {
  it('sponsors several submitters and many requests with one presentation, each request with its own proof', async () => {
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const a = f.wallet(0), b = f.wallet(1)
    const first = f.submitter(a.wallet, session), second = f.submitter(b.wallet, session)
    const receipts = await Promise.all([first.submit(target, '0x12345678'), second.submit(target, '0x12345679')])
    receipts.push(await first.submit(target, '0x1234567a'))
    expect(receipts.map(r => r.id)).toEqual(f.persisted.map(a => a.id))
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(f.intents()).toHaveLength(1)
    expect(f.intents()[0]!.json).toEqual({session_key: session.sessionKey})
    expect(f.forwards()).toHaveLength(3)
    const voucher = session.current()!.voucher, tokenHash = tokenHashOf(voucher)
    for (const post of f.forwards()) {
      const attempt = f.persisted.find(p => p.request.signature === post.json.signature)!
      // The wire request is the signed one, plus the session's voucher and this request's proof.
      expect(signed(post.json)).toEqual(attempt.request)
      expect(post.json.voucher).toEqual(voucher)
      const proof = post.json.voucher_session as {session_key: SessionKeyJwk; signature: Hex}
      expect(proof.session_key).toEqual(session.sessionKey)
      expect(verifySessionSignature(session.sessionKey, relaySessionProofHash(tokenHash, hexToBytes(attempt.id)), hexToBytes(proof.signature))).toBe(true)
    }
    expect(new Set(f.forwards().map(p => (p.json.voucher_session as {signature: Hex}).signature)).size).toBe(3)
  })

  it('does not serialise the requests of different submitters behind each other', async () => {
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    f.onForward = async () => { await gate; return 'accept' as const }
    const submitters = [0, 1, 2, 3].map(i => f.submitter(f.wallet(i).wallet, session))
    const running = Promise.all(submitters.map((s, i) => s.submit(target, `0x1234567${i}`)))
    for (let i = 0; i < 20 && f.forwards().length < 4; i++) await tick()
    // All four are with the relayer at once, none of them answered yet, after ONE presentation.
    expect(f.forwards()).toHaveLength(4)
    expect(authorize).toHaveBeenCalledTimes(1)
    release()
    expect(await running).toHaveLength(4)
  })

  it('presents again when the relayer refuses the voucher and sends the SAME signed request under the new one', async () => {
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    f.onForward = (_request, count) => count === 1 ? rejected('voucher invalid: epoch 7 is not current') : 'accept'
    const receipt = await f.submitter(wallet, session).submit(target, '0x12345678')
    expect(receipt.id).toBe(f.persisted[0]!.id)
    const [refused, accepted] = f.forwards()
    expect(f.forwards()).toHaveLength(2)
    // One wallet signature, byte-identical in both POSTs; a new voucher and a new proof around it.
    expect(sign).toHaveBeenCalledTimes(1)
    expect(accepted!.json.signature).toBe(refused!.json.signature)
    expect(signed(accepted!.json)).toEqual(signed(refused!.json))
    expect(JSON.stringify(signed(accepted!.json))).toBe(JSON.stringify(f.persisted[0]!.request))
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(accepted!.json.voucher).not.toEqual(refused!.json.voucher)
    expect(accepted!.json.voucher).toEqual(session.current()!.voucher)
    const proof = accepted!.json.voucher_session as {signature: Hex}
    expect(proof.signature).not.toBe((refused!.json.voucher_session as {signature: Hex}).signature)
    expect(verifySessionSignature(session.sessionKey, relaySessionProofHash(tokenHashOf(session.current()!.voucher), hexToBytes(receipt.id)), hexToBytes(proof.signature))).toBe(true)
    expect(f.persisted).toHaveLength(1)
  })

  it('takes a second voucher refusal for the same request as a refusal, not a loop', async () => {
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    f.onForward = () => rejected('voucher invalid: epoch 7 is not current')
    const relay = f.submitter(wallet, session, {timeoutMs: 300})
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e) as RelayOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toContain('relayer refused: voucher invalid: epoch 7 is not current')
    expect(error.attempt).toEqual(f.persisted[0])
    expect(f.forwards()).toHaveLength(2)
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(sign).toHaveBeenCalledTimes(1)
    // The same call again sends the same signed request once more: nothing is signed, and a second refusal of its voucher is again a refusal.
    await expect(relay.submit(target, '0x12345678')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt: error.attempt})
    expect(f.forwards()).toHaveLength(4)
    expect(new Set(f.forwards().map(p => p.json.signature)).size).toBe(1)
    expect(authorize).toHaveBeenCalledTimes(3)
    expect(sign).toHaveBeenCalledTimes(1)
    // Another call of the signer was never signed: it is refused as such, and nothing is presented or sent for it.
    const sent = f.posts.length
    await expect(relay.submit(target, '0x87654321')).rejects.toBeInstanceOf(RelaySignerBusyError)
    expect(f.posts).toHaveLength(sent)
    expect(authorize).toHaveBeenCalledTimes(3)
    expect(sign).toHaveBeenCalledTimes(1)
  })

  it.each(['identity budget: exhausted for this hour', 'target/selector not sponsored', 'voucher required: this entry is sponsored for vouchers only', 'envelope expired', 'duplicate request'])(
    'does not present again for a refusal that is not about the voucher: %s', async reason => {
      const f = fleet(), authorize = presenter()
      const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
      f.onForward = () => rejected(reason)
      const error = await f.submitter(f.wallet(0).wallet, session, {timeoutMs: 300}).submit(target, '0x12345678').catch((e: unknown) => e) as Error
      expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
      expect(error.message).toContain(`relayer refused: ${reason}`)
      expect(f.forwards()).toHaveLength(1)
      expect(authorize).toHaveBeenCalledTimes(1)
      // The voucher was not the problem: it stays for the next request.
      expect(session.current()).toBeDefined()
    })

  it('re-sends the identical bytes after a busy refusal, and the same signed request under a new voucher once the token has expired meanwhile', async () => {
    const f = fleet(), authorize = presenter({lifetime: 12})
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    // Busy twice: first for 1 s (the voucher is still good), then for 7 s (the token is within 5 s of its `exp`).
    f.onForward = (_request, count) => count === 1 ? rejected('relayer busy: the forward lane is full', 1_000) : count === 2 ? rejected('relayer busy: the forward lane is full', 7_000) : 'accept'
    const {result} = await onPausedClock(() => f.submitter(wallet, session, {timeoutMs: 60_000}).submit(target, '0x12345678'))
    expect(settledValue(result).id).toBe(f.persisted[0]!.id)
    const [first, second, third] = f.forwards()
    expect(f.forwards()).toHaveLength(3)
    expect(Buffer.from(second!.body).equals(Buffer.from(first!.body))).toBe(true)
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(sign).toHaveBeenCalledTimes(1)
    expect(signed(third!.json)).toEqual(signed(first!.json))
    expect(third!.json.voucher).not.toEqual(first!.json.voucher)
  })

  it('re-sends byte-identical bytes after a busy refusal under a P-256 session key, whose signatures are not deterministic', async () => {
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize, key: await createRelaySessionKey({alg: 'ES256'})})
    // WebCrypto signs off the event loop, so this test runs on the real clock with a 5 ms wait.
    f.onForward = (_request, count) => count < 3 ? rejected('relayer busy: the forward lane is full', 5) : 'accept'
    const receipt = await f.submitter(f.wallet(0).wallet, session, {timeoutMs: 60_000}).submit(target, '0x12345678')
    expect(receipt.id).toBe(f.persisted[0]!.id)
    const [first, second, third] = f.forwards()
    expect(f.forwards()).toHaveLength(3)
    // One proof per voucher: a busy repeat is the same request to the relayer, byte for byte.
    expect(Buffer.from(second!.body).equals(Buffer.from(first!.body)) && Buffer.from(third!.body).equals(Buffer.from(first!.body))).toBe(true)
    const proof = first!.json.voucher_session as {session_key: SessionKeyJwk; signature: Hex}
    expect(proof.session_key).toMatchObject({kty: 'EC', crv: 'P-256'})
    expect(verifySessionSignature(session.sessionKey, relaySessionProofHash(tokenHashOf(session.current()!.voucher), hexToBytes(f.persisted[0]!.id)), hexToBytes(proof.signature))).toBe(true)
  })

  it('does not hold a request up for a refused status refresh: the presentation runs in the background', async () => {
    const f = fleet(), t0 = Date.now()
    let presented = 0, release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => {
      const n = ++presented
      if (n === 2) await gate
      return voucherFor(sessionDigest, {seed: n.toString().padStart(2, '0'), statusUntil: seconds() + 30})
    })
    const refreshStatus = vi.fn(async () => { throw Object.assign(new Error('refused'), {code: 'status_refresh_context_changed'}) })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize, refreshStatus})
    const {wallet, sign} = f.wallet(0)
    const relay = f.submitter(wallet, session)
    settledValue((await onPausedClock(() => relay.submit(target, '0x12345678'), {now: t0})).result)
    // 23 s later the attestations are about to lapse and the refresh is refused (a 20 s beacon epoch has
    // passed). The voucher in hand is still good for 5 s: the request goes out under it, at once.
    settledValue((await onPausedClock(() => relay.submit(target, '0x12345679'), {now: t0 + 23_000})).result)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(f.forwards()).toHaveLength(2)
    expect(f.forwards()[1]!.json.voucher).toEqual(f.forwards()[0]!.json.voucher)
    expect(signed(f.forwards()[1]!.json)).toEqual(f.persisted[1]!.request)
    // The presentation that ran behind it has arrived: the next request carries the new voucher.
    settledValue((await onPausedClock(async () => { release(); await tick(); await tick(); return relay.submit(target, '0x1234567a') }, {now: t0 + 24_000})).result)
    expect(f.forwards()).toHaveLength(3)
    expect((f.forwards()[2]!.json.voucher as RelayVoucher).compound_token).not.toEqual((f.forwards()[0]!.json.voucher as RelayVoucher).compound_token)
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    expect(sign).toHaveBeenCalledTimes(3)
    expect(f.intents()).toHaveLength(2)
  })

  it('does not hold a request up for a status refresh, and carries the refreshed attestations in the next request', async () => {
    const f = fleet(), t0 = Date.now()
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const authorize = presenter({statusUntil: () => seconds() + 30})
    const refreshStatus = vi.fn(async () => { await gate; return {statusAttestations: [attestation(seconds() + 30, 'ce')]} })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize, refreshStatus})
    const relay = f.submitter(f.wallet(0).wallet, session)
    settledValue((await onPausedClock(() => relay.submit(target, '0x12345678'), {now: t0})).result)
    // The refresh is due and does not answer yet: the request is sent under the attestations in hand.
    settledValue((await onPausedClock(() => relay.submit(target, '0x12345679'), {now: t0 + 23_000})).result)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    settledValue((await onPausedClock(async () => { release(); await tick(); await tick(); return relay.submit(target, '0x1234567a') }, {now: t0 + 24_000})).result)
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    const [before, during, after] = f.forwards().map(p => p.json.voucher as RelayVoucher)
    expect(f.forwards()).toHaveLength(3)
    expect(during).toEqual(before)
    expect(after!.compound_token).toEqual(before!.compound_token)
    expect(before!.status_attestations).toEqual([attestation(Math.floor(t0 / 1000) + 30)])
    expect(after!.status_attestations).toEqual([attestation(Math.floor((t0 + 24_000) / 1000) + 30, 'ce')])
  })

  it('signs nothing, stores nothing and sends nothing when the first presentation fails', async () => {
    const f = fleet()
    const authorize = vi.fn(async (_context: {sessionDigest: Hex}): Promise<RelayVoucher> => { throw new Error('the holder declined') })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    const relay = f.submitter(wallet, session)
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e) as Error
    // A plain error: nothing was signed, so there is no outcome to reconcile.
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toBe('the holder declined')
    expect(sign).not.toHaveBeenCalled()
    expect(f.persisted).toHaveLength(0)
    expect(f.client.readContract).not.toHaveBeenCalled()
    expect(f.client.estimateGas).not.toHaveBeenCalled()
    // Only the session intent left, which names the public key alone.
    expect(f.forwards()).toHaveLength(0)
    expect(f.posts.map(p => p.json)).toEqual([{session_key: session.sessionKey}])
    expect(relay.pendingAttempt()).toBeUndefined()
    // The signer is free: the next request presents, signs and is relayed.
    authorize.mockImplementation(async ({sessionDigest}) => voucherFor(sessionDigest))
    await expect(relay.submit(target, '0x12345678')).resolves.toMatchObject({id: expect.any(String) as string})
    expect(sign).toHaveBeenCalledTimes(1)
  })

  it('signs nothing, stores nothing and sends nothing when no approved relayer authenticates', async () => {
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    vi.mocked(authenticateApprovedService).mockRejectedValue(new Error('registry record revoked'))
    const relay = f.submitter(wallet, session, {approvals: [approval('01'), approval('02')]})
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toBe('No approved relayer authenticated')
    expect(authenticateApprovedService).toHaveBeenCalledTimes(2)
    expect(authorize).not.toHaveBeenCalled()
    expect(sign).not.toHaveBeenCalled()
    expect(f.persisted).toHaveLength(0)
    expect(f.posts).toHaveLength(0)
    expect(f.client.readContract).not.toHaveBeenCalled()
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('authenticates and presents before the wallet is asked, then stores the signed request and posts it at once to that provider', async () => {
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    const persist = vi.fn(async (a: RelayAttempt) => { f.persisted.push(structuredClone(a)) })
    // The first approved provider cannot be authenticated; the second can.
    vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => {
      if (a.serviceId === hash('01')) throw new Error('unreachable')
      return {record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-forward']}} as Awaited<ReturnType<typeof authenticateApprovedService>>
    })
    const receipt = await f.submitter(wallet, session, {approvals: [approval('01'), approval('02')], persistAttempt: persist}).submit(target, '0x12345678')
    expect(receipt.id).toBe(f.persisted[0]!.id)
    const route = (url: string, options: {body?: Uint8Array}) => options.body ? `${url.split('/v1/relay/')[1]} at ${url.slice(8, 10)}` : undefined
    expect(sequence({authenticate: vi.mocked(authenticateApprovedService), present: authorize, nonce: f.client.readContract, sign, persist, exchange: vi.mocked(f.transport.relayExchange!), request: vi.mocked(f.transport.relayRequest)},
      (mark, call) => mark === 'authenticate' ? `authenticate ${(call[1] as ServiceApproval).serviceId.slice(2, 4)}` : mark === 'exchange' || mark === 'request' ? route(call[0] as string, call[1] as {body?: Uint8Array}) : mark))
      .toEqual(['authenticate 01', 'authenticate 02', 'voucher-session-intent at 02', 'present', 'nonce', 'sign', 'persist', 'forward at 02'])
    // The provider that refused authentication before the signature is not asked again after it.
    expect(authenticateApprovedService).toHaveBeenCalledTimes(2)
  })

  it('takes the signed deadline after the voucher is in hand', async () => {
    const t0 = 1_800_000_000_000
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const f = fleet()
    // The holder takes 100 s to present. The request is signed afterwards and keeps its full 300 s.
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => { vi.setSystemTime(t0 + 100_000); return voucherFor(sessionDigest) })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const receipt = await f.submitter(f.wallet(0).wallet, session).submit(target, '0x12345678')
    expect(receipt.id).toBe(f.persisted[0]!.id)
    expect(f.persisted[0]!.request.deadline).toBe(t0 / 1000 + 100 + 300)
  })

  it('bounds a presentation before the signature by its own limit, with the relay clock stopped', async () => {
    const f = fleet()
    const authorize = vi.fn((_context: {signal: AbortSignal}) => new Promise<RelayVoucher>(() => {}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    const relay = f.submitter(wallet, session, {timeoutMs: 5_000})
    const {result, elapsedMs} = await onPausedClock(() => relay.submit(target, '0x12345678'))
    const error = settledError(result) as Error
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toBe('The relay session did not present within its limit')
    // Four minutes for the holder, far beyond the 5 s relay budget.
    expect(elapsedMs).toBe(240_000)
    expect(authorize.mock.calls[0]![0].signal.aborted).toBe(true)
    expect(sign).not.toHaveBeenCalled()
    expect(f.persisted).toHaveLength(0)
    expect(f.forwards()).toHaveLength(0)
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('ends a request that waits for a presentation an earlier request left open at the same limit, saying so: the holder is not asked again and nothing is signed', async () => {
    const f = fleet()
    // The holder's step stays open whatever its signal says: a wallet prompt that cannot be withdrawn.
    const authorize = vi.fn((_context: {signal: AbortSignal}) => new Promise<RelayVoucher>(() => {}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    const relay = f.submitter(wallet, session, {timeoutMs: 5_000})
    expect((settledError((await onPausedClock(() => relay.submit(target, '0x12345678'))).result) as Error).message).toBe('The relay session did not present within its limit')
    const {result, elapsedMs} = await onPausedClock(() => relay.submit(target, '0x12345678'))
    const error = settledError(result) as Error
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toBe(RELAY_SESSION_PROMPT_OPEN)
    expect(elapsedMs).toBe(240_000)
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(sign).not.toHaveBeenCalled()
    expect(f.forwards()).toHaveLength(0)
  })

  it('ends a signed request that waits, after a voucher refusal, for a presentation another request left open with that reason: its outcome is unknown, and the holder is not asked again', async () => {
    const f = fleet()
    let presented = 0
    const authorize = vi.fn(({sessionDigest}: {sessionDigest: Hex; signal: AbortSignal}) => ++presented === 1 ? Promise.resolve(voucherFor(sessionDigest)) : new Promise<RelayVoucher>(() => {}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    await session.acquire({intent, signal: signal()})
    // Two signers under the one session: both requests are sent under the first voucher, and both are refused for it.
    let both = () => {}
    const posted = new Promise<void>(resolve => { both = resolve })
    f.onForward = async (_request, count) => { if (count === 2) both(); await posted; return rejected('voucher invalid: epoch 7 is not current') }
    const one = f.wallet(0), two = f.wallet(1)
    const first = f.submitter(one.wallet, session, {timeoutMs: 5_000}), second = f.submitter(two.wallet, session, {timeoutMs: 5_000})
    const {result} = await onPausedClock(() => Promise.all([first.submit(target, '0x12345678').catch((e: unknown) => e as Error), second.submit(target, '0x12345678').catch((e: unknown) => e as Error)]))
    const [ran, waited] = settledValue(result) as [RelayOutcomeUnknownError, RelayOutcomeUnknownError]
    // The first runs the new presentation and ends at its limit; the holder's step stays open.
    expect(ran).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(ran.message).toContain('The relay session did not present before the signed forward request expires')
    // The second may not open another: it ends at its own limit, and says why.
    expect(waited).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(waited.message).toContain(RELAY_SESSION_PROMPT_OPEN)
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(f.forwards()).toHaveLength(2)
  })

  it('bounds a new presentation after a voucher refusal by the signed request, with the relay clock stopped', async () => {
    const f = fleet()
    let presented = 0
    const authorize = vi.fn(({sessionDigest}: {sessionDigest: Hex; signal: AbortSignal}) => ++presented === 1 ? Promise.resolve(voucherFor(sessionDigest)) : new Promise<RelayVoucher>(() => {}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    f.onForward = () => rejected('voucher invalid: epoch 7 is not current')
    const relay = f.submitter(wallet, session, {timeoutMs: 5_000})
    const {result, elapsedMs} = await onPausedClock(() => relay.submit(target, '0x12345678'))
    const error = settledError(result) as RelayOutcomeUnknownError
    // The signed request was offered to the relayer: only the chain can say what became of it.
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toContain('The relay session did not present before the signed forward request expires')
    // The request lives 300 s and keeps 60 s to be relayed in.
    expect(elapsedMs).toBeGreaterThan(238_900)
    expect(elapsedMs).toBeLessThanOrEqual(240_000)
    expect(authorize.mock.calls[1]![0].signal.aborted).toBe(true)
    expect(sign).toHaveBeenCalledTimes(1)
    expect(f.forwards()).toHaveLength(1)
    expect(relay.pendingAttempt()).toEqual(f.persisted[0])
  })

  it('resumes a persisted request under a new voucher without signing again', async () => {
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet, sign} = f.wallet(0)
    f.onForward = () => json(202, {state: 'queued'})
    await expect(f.submitter(wallet, session, {timeoutMs: 200}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    const record = JSON.parse(JSON.stringify(f.persisted[0])) as RelayAttempt
    // A restart: a new session (the key is gone with the process), the same persisted request.
    const g = fleet(), again = presenter()
    const fresh = createRelaySession({chainId: 31337, slotId: slot, authorize: again})
    const resumed = g.wallet(0)
    g.persisted.push(record)
    const receipt = await g.submitter(resumed.wallet, fresh, {resumeAttempt: async () => record}).submit(target, '0x12345678')
    expect(receipt.id).toBe(record.id)
    expect(resumed.sign).not.toHaveBeenCalled()
    expect(sign).toHaveBeenCalledTimes(1)
    expect(signed(g.forwards()[0]!.json)).toEqual(record.request)
    expect((g.forwards()[0]!.json.voucher_session as {session_key: SessionKeyJwk}).session_key).toEqual(fresh.sessionKey)
  })

  it('refuses a session beside per-request sponsorship, without a store, or for another chain', async () => {
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const {wallet} = f.wallet(0)
    expect(() => f.submitter(wallet, session, {sponsorship: {slotId: slot, authorize: async () => voucherFor(hash('ee'))}})).toThrow(/excludes per-request sponsorship/)
    expect(() => createRegisteredRelaySubmitter(f.chain, {approvals: [approval('01')], forwarder, transport: f.transport, session} as never, wallet as never)).toThrow(/needs `store`/)
    expect(() => f.submitter(wallet, {} as RelaySession)).toThrow(/excludes per-request sponsorship/)
    const elsewhere = createRelaySession({chainId: 43113, slotId: slot, authorize})
    await expect(f.submitter(wallet, elsewhere).submit(target, '0x12345678')).rejects.toThrow('Relay chain mismatch')
    expect(f.posts).toHaveLength(0)
  })
})

describe('the session key stays in memory', () => {
  it('is in no handle, persisted attempt, request or error', async () => {
    const secret = new Uint8Array(32).fill(0x5a)
    rng.next = secret
    const f = fleet(), authorize = presenter()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    // The session's key is the one the test knows: the vectors' public key.
    expect(session.sessionKey).toEqual(V.cases[0]!.session_key)
    f.onForward = (_request, count) => count === 1 ? rejected('voucher invalid: epoch 7 is not current') : count === 2 ? 'accept' : rejected('identity budget: exhausted')
    const relay = f.submitter(f.wallet(0).wallet, session, {timeoutMs: 300})
    const receipt = await relay.submit(target, '0x12345678')
    const error = await relay.submit(target, '0x12345679').catch((e: unknown) => e) as RelayOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    const grant = session.current()!
    rng.next = secret
    const key = await createRelaySessionKey()
    const everything = {session, grant, key, receipt, persisted: f.persisted, posts: f.posts, error: {message: error.message, stack: error.stack, attempt: error.attempt},
      text: JSON.stringify([session, grant, key, receipt, f.persisted, f.posts.map(p => p.json), error.attempt]), contexts: authorize.mock.calls}
    expect(reveals(everything, secret)).toBe(false)
    // The check can see a secret when there is one.
    expect(reveals({nested: [{hidden: secret.slice()}]}, secret)).toBe(true)
    expect(reveals({text: `d=${Buffer.from(secret).toString('base64url')}`}, secret)).toBe(true)
    // A persisted attempt is the signed request alone: no voucher, no proof, no key.
    for (const attempt of f.persisted) {
      expect(Object.keys(attempt).sort()).toEqual(['chainId', 'forwarder', 'fromBlock', 'id', 'request'])
      expect(JSON.stringify(attempt)).not.toMatch(/voucher|session|"d"/)
    }
    // Only the public members of the key travel.
    for (const post of f.posts) {
      const jwk = (post.json.session_key ?? (post.json.voucher_session as {session_key: SessionKeyJwk}).session_key) as unknown as Record<string, unknown>
      expect(Object.keys(jwk).sort()).toEqual(['crv', 'kty', 'x'])
    }
    expect(Object.keys(key).sort()).toEqual(['dispose', 'jwk', 'sign'])
    expect(Object.keys(session).sort()).toEqual(['acquire', 'chainId', 'close', 'current', 'invalidate', 'sessionKey', 'slotId'])
    // Closing wipes the key: a proof can no longer be made.
    session.close()
    await expect(grant.prove(receipt.id as Hex)).rejects.toThrow(/disposed/)
  })
})

describe('raw requests under a relay session', () => {
  function rawFleet() {
    const posts: {url: string; json: Record<string, unknown>}[] = [], persisted: RelayRawAttempt[] = []
    const state = {executed: false}
    const client = {getChainId: vi.fn(async () => 31337), getBlockNumber: vi.fn(async () => 10n), getTransaction: vi.fn(), getTransactionReceipt: vi.fn()}
    const outcome = vi.fn(async (): Promise<RelayRawOutcome> => ({state: state.executed ? 'executed' : 'undecided', blockNumber: '42', blockHash: hash('b4')}))
    const r = {posts, persisted, outcome, state, chain: {client} as unknown as TasraChainClient,
      raws: () => posts.filter(p => p.url.endsWith('/v1/relay/raw')),
      onRaw: (_count: number): RelayHttpResponse | 'accept' | Promise<RelayHttpResponse | 'accept'> => 'accept', transport: undefined as unknown as RelayTransport}
    const exchange = async (url: string, {body}: {body?: Uint8Array}): Promise<RelayHttpResponse> => {
      if (!body) return json(200, {id: persisted.at(-1)?.id, state: 'unknown'})
      posts.push({url, json: decode(body)})
      if (url.endsWith('/v1/relay/voucher-session-intent')) return json(200, JSON.parse(new TextDecoder().decode(await intent(body))))
      const answer = await r.onRaw(r.raws().length)
      if (answer !== 'accept') return answer
      state.executed = true
      return json(202, {state: 'queued'})
    }
    r.transport = {request: vi.fn(), relayExchange: vi.fn(exchange), relayRequest: vi.fn(async (url, options) => (await exchange(url, options)).body)}
    return r
  }
  const wallet = () => { const w = createWalletClient({account: accounts[0]!, chain: chainDef, transport: http('http://localhost:1')}); return {wallet: w, sign: vi.spyOn(w, 'signMessage')} }

  it('carries the session voucher and a proof over the raw request id', async () => {
    const r = rawFleet(), authorize = presenter(), w = wallet()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const relay = createRawRelaySubmitter(r.chain, {approvals: [approval('01')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 2_000, session,
      persistAttempt: async a => { r.persisted.push(structuredClone(a)) }}, w.wallet)
    const receipt = await relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome})
    const attempt = r.persisted[0]!, post = r.raws()[0]!
    expect(receipt.id).toBe(attempt.id)
    expect(attempt.id).toBe(relayRawRequestId(accounts[0]!.address, attempt.digest))
    expect(signed(post.json)).toEqual(attempt.request)
    expect(post.json.voucher).toEqual(session.current()!.voucher)
    const proof = post.json.voucher_session as {session_key: SessionKeyJwk; signature: Hex}
    // The proof names the request id (signer and envelope digest), not the bare envelope digest.
    expect(verifySessionSignature(session.sessionKey, relaySessionProofHash(tokenHashOf(session.current()!.voucher), hexToBytes(attempt.id)), hexToBytes(proof.signature))).toBe(true)
    expect(verifySessionSignature(session.sessionKey, relaySessionProofHash(tokenHashOf(session.current()!.voucher), hexToBytes(attempt.digest)), hexToBytes(proof.signature))).toBe(false)
    expect(Object.keys(attempt).sort()).toEqual(['chainId', 'digest', 'fromBlock', 'id', 'kind', 'request'])
    expect(r.posts.map(p => p.url.split('/v1/relay/')[1])).toEqual(['voucher-session-intent', 'raw'])
  })

  it('applies the same rule to a voucher refusal: present again, same signature, once', async () => {
    const r = rawFleet(), authorize = presenter(), w = wallet()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const config = {approvals: [approval('01')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 300, session, persistAttempt: async (a: RelayRawAttempt) => { r.persisted.push(structuredClone(a)) }}
    r.onRaw = count => count === 1 ? rejected('voucher invalid: epoch 7 is not current') : 'accept'
    await createRawRelaySubmitter(r.chain, config, w.wallet).submit({to: target, data: '0xd505accf00', outcome: r.outcome})
    expect(r.raws()).toHaveLength(2)
    expect(signed(r.raws()[1]!.json)).toEqual(signed(r.raws()[0]!.json))
    expect(r.raws()[1]!.json.voucher).not.toEqual(r.raws()[0]!.json.voucher)
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(w.sign).toHaveBeenCalledTimes(1)
    // Refused twice: a refusal. Nothing more is presented or sent.
    const s = rawFleet(), again = presenter(), v = wallet()
    s.onRaw = () => rejected('voucher invalid: epoch 7 is not current')
    const stuck = createRawRelaySubmitter(s.chain, {...config, transport: s.transport, session: createRelaySession({chainId: 31337, slotId: slot, authorize: again}),
      persistAttempt: async a => { s.persisted.push(structuredClone(a)) }}, v.wallet)
    const error = await stuck.submit({to: target, data: '0xd505accf00', outcome: s.outcome}).catch((e: unknown) => e) as Error
    expect(error).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toContain('relayer refused: voucher invalid: epoch 7 is not current')
    expect(s.raws()).toHaveLength(2)
    expect(again).toHaveBeenCalledTimes(2)
    expect(v.sign).toHaveBeenCalledTimes(1)
  })

  it('re-sends the identical request, proof included, after a busy refusal under a P-256 session key', async () => {
    const r = rawFleet(), authorize = presenter(), w = wallet()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize, key: await createRelaySessionKey({alg: 'ES256'})})
    r.onRaw = count => count < 3 ? rejected('relayer busy: the raw lane is full', 5) : 'accept'
    const relay = createRawRelaySubmitter(r.chain, {approvals: [approval('01')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 2_000, session,
      persistAttempt: async a => { r.persisted.push(structuredClone(a)) }}, w.wallet)
    await relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome})
    expect(r.raws()).toHaveLength(3)
    // P-256 signatures differ on every signing, so equal bodies mean the proof was signed once and nothing was rebuilt.
    expect(r.raws()[1]!.json).toEqual(r.raws()[0]!.json)
    expect(r.raws()[2]!.json).toEqual(r.raws()[0]!.json)
    expect((r.raws()[0]!.json.voucher_session as {session_key: SessionKeyJwk}).session_key).toMatchObject({kty: 'EC', crv: 'P-256'})
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(w.sign).toHaveBeenCalledTimes(1)
  })

  it('signs nothing, stores nothing and sends nothing when the first presentation fails, and refuses a session beside per-request sponsorship', async () => {
    const r = rawFleet(), w = wallet()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize: async () => { throw new Error('the holder declined') }})
    const config = {approvals: [approval('01')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 300, session, persistAttempt: async (a: RelayRawAttempt) => { r.persisted.push(structuredClone(a)) }}
    const relay = createRawRelaySubmitter(r.chain, config, w.wallet)
    const error = await relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome}).catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('the holder declined')
    expect(w.sign).not.toHaveBeenCalled()
    expect(r.persisted).toHaveLength(0)
    expect(r.raws()).toHaveLength(0)
    expect(r.posts.map(p => p.json)).toEqual([{session_key: session.sessionKey}])
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(() => createRawRelaySubmitter(r.chain, {...config, sponsorship: {slotId: slot, authorize: async () => voucherFor(hash('ee'))}}, w.wallet)).toThrow(/Raw relay sponsorship requires/)
    expect(() => createRawRelaySubmitter(r.chain, {...config, session: {} as RelaySession}, w.wallet)).toThrow(/Invalid relay session/)
  })

  it('refuses a session for another chain before anything is authenticated, presented or signed', async () => {
    const r = rawFleet(), authorize = presenter(), w = wallet()
    const elsewhere = createRelaySession({chainId: 43113, slotId: slot, authorize})
    const relay = createRawRelaySubmitter(r.chain, {approvals: [approval('01')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 300, session: elsewhere,
      persistAttempt: async a => { r.persisted.push(structuredClone(a)) }}, w.wallet)
    await expect(relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome})).rejects.toThrow('Relay chain mismatch')
    expect(authenticateApprovedService).not.toHaveBeenCalled()
    expect(authorize).not.toHaveBeenCalled()
    expect(w.sign).not.toHaveBeenCalled()
    expect(r.posts).toHaveLength(0)
    expect(r.persisted).toHaveLength(0)
  })

  it('signs nothing, stores nothing and sends nothing when no approved relayer authenticates', async () => {
    const r = rawFleet(), authorize = presenter(), w = wallet()
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    vi.mocked(authenticateApprovedService).mockRejectedValue(new Error('registry record revoked'))
    const relay = createRawRelaySubmitter(r.chain, {approvals: [approval('01'), approval('02')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 300, session,
      persistAttempt: async a => { r.persisted.push(structuredClone(a)) }}, w.wallet)
    const error = await relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome, replaySafe: true}).catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('No approved relayer authenticated')
    expect(authenticateApprovedService).toHaveBeenCalledTimes(2)
    expect(authorize).not.toHaveBeenCalled()
    expect(w.sign).not.toHaveBeenCalled()
    expect(r.persisted).toHaveLength(0)
    expect(r.posts).toHaveLength(0)
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('authenticates and presents before the wallet is asked, takes the signed deadline afterwards and posts at once to that provider', async () => {
    const t0 = 1_800_000_000_000
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const r = rawFleet(), w = wallet()
    // The holder takes 100 s to present.
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => { vi.setSystemTime(t0 + 100_000); return voucherFor(sessionDigest) })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const persist = vi.fn(async (a: RelayRawAttempt) => { r.persisted.push(structuredClone(a)) })
    vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => {
      if (a.serviceId === hash('01')) throw new Error('unreachable')
      return {record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-raw']}} as Awaited<ReturnType<typeof authenticateApprovedService>>
    })
    const relay = createRawRelaySubmitter(r.chain, {approvals: [approval('01'), approval('02')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 2_000, session, persistAttempt: persist}, w.wallet)
    const receipt = await relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome, replaySafe: true})
    expect(receipt.id).toBe(r.persisted[0]!.id)
    const route = (url: string, options: {body?: Uint8Array}) => options.body ? `${url.split('/v1/relay/')[1]} at ${url.slice(8, 10)}` : undefined
    expect(sequence({authenticate: vi.mocked(authenticateApprovedService), present: authorize, block: vi.mocked(r.chain.client.getBlockNumber), sign: w.sign, persist,
      exchange: vi.mocked(r.transport.relayExchange!), request: vi.mocked(r.transport.relayRequest)},
      (mark, call) => mark === 'authenticate' ? `authenticate ${(call[1] as ServiceApproval).serviceId.slice(2, 4)}` : mark === 'exchange' || mark === 'request' ? route(call[0] as string, call[1] as {body?: Uint8Array}) : mark))
      .toEqual(['authenticate 01', 'authenticate 02', 'voucher-session-intent at 02', 'present', 'block', 'sign', 'persist', 'raw at 02'])
    expect(authenticateApprovedService).toHaveBeenCalledTimes(2)
    // Signed once the voucher was in hand: the full 300 s from then.
    expect(r.persisted[0]!.request.deadline).toBe(t0 / 1000 + 100 + 300)
  })

  it('bounds a presentation before the signature by its own limit, whatever the request\'s deadline', async () => {
    const r = rawFleet(), w = wallet()
    const authorize = vi.fn((_context: {signal: AbortSignal}) => new Promise<RelayVoucher>(() => {}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const relay = createRawRelaySubmitter(r.chain, {approvals: [approval('01')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 5_000, session,
      persistAttempt: async a => { r.persisted.push(structuredClone(a)) }}, w.wallet)
    // A request that will live 30 s only: the presentation happens before it is signed, so its lifetime does not bound it.
    const {result, elapsedMs} = await onPausedClock(() => relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome, deadlineSecs: 30}))
    const error = settledError(result) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('The relay session did not present within its limit')
    expect(elapsedMs).toBe(240_000)
    expect(authorize.mock.calls[0]![0].signal.aborted).toBe(true)
    expect(w.sign).not.toHaveBeenCalled()
    expect(r.persisted).toHaveLength(0)
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('ends a raw request that waits for a presentation an earlier request left open at the same limit, saying so', async () => {
    const r = rawFleet(), w = wallet()
    const authorize = vi.fn((_context: {signal: AbortSignal}) => new Promise<RelayVoucher>(() => {}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const relay = createRawRelaySubmitter(r.chain, {approvals: [approval('01')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 5_000, session,
      persistAttempt: async a => { r.persisted.push(structuredClone(a)) }}, w.wallet)
    expect((settledError((await onPausedClock(() => relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome}))).result) as Error).message).toBe('The relay session did not present within its limit')
    const {result, elapsedMs} = await onPausedClock(() => relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome}))
    const error = settledError(result) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe(RELAY_SESSION_PROMPT_OPEN)
    expect(elapsedMs).toBe(240_000)
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(w.sign).not.toHaveBeenCalled()
    expect(r.persisted).toHaveLength(0)
  })

  it('ends a signed raw request that waits, after a voucher refusal, for a presentation another request left open with that reason', async () => {
    const r = rawFleet()
    let presented = 0
    const authorize = vi.fn(({sessionDigest}: {sessionDigest: Hex; signal: AbortSignal}) => ++presented === 1 ? Promise.resolve(voucherFor(sessionDigest)) : new Promise<RelayVoucher>(() => {}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    await session.acquire({intent, signal: signal()})
    let both = () => {}
    const posted = new Promise<void>(resolve => { both = resolve })
    r.onRaw = async count => { if (count === 2) both(); await posted; return rejected('voucher invalid: epoch 7 is not current') }
    // Two signers under the one session.
    const submitters = [0, 1].map(index => createRawRelaySubmitter(r.chain, {approvals: [approval('01')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 5_000, session,
      persistAttempt: async a => { r.persisted.push(structuredClone(a)) }}, createWalletClient({account: accounts[index]!, chain: chainDef, transport: http('http://localhost:1')})))
    const {result} = await onPausedClock(() => Promise.all(submitters.map(relay => relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome}).catch((e: unknown) => e as Error))))
    const [ran, waited] = settledValue(result) as [RelayRawOutcomeUnknownError, RelayRawOutcomeUnknownError]
    expect(ran).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(ran.message).toContain('The relay session did not present before the signed raw request expires')
    expect(waited).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(waited.message).toContain(RELAY_SESSION_PROMPT_OPEN)
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(r.raws()).toHaveLength(2)
  })

  it('bounds a new presentation after a voucher refusal by the signed raw request', async () => {
    const r = rawFleet(), w = wallet()
    let presented = 0
    const authorize = vi.fn(({sessionDigest}: {sessionDigest: Hex; signal: AbortSignal}) => ++presented === 1 ? Promise.resolve(voucherFor(sessionDigest)) : new Promise<RelayVoucher>(() => {}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    r.onRaw = () => rejected('voucher invalid: epoch 7 is not current')
    const relay = createRawRelaySubmitter(r.chain, {approvals: [approval('01')], transport: r.transport, attemptMs: 1, pollMs: 10, timeoutMs: 5_000, session,
      persistAttempt: async a => { r.persisted.push(structuredClone(a)) }}, w.wallet)
    const {result, elapsedMs} = await onPausedClock(() => relay.submit({to: target, data: '0xd505accf00', outcome: r.outcome}))
    const error = settledError(result) as RelayRawOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toContain('The relay session did not present before the signed raw request expires')
    expect(elapsedMs).toBeGreaterThan(238_900)
    expect(elapsedMs).toBeLessThanOrEqual(240_000)
    expect(w.sign).toHaveBeenCalledTimes(1)
    expect(r.raws()).toHaveLength(1)
    // A request that lives less than the 60 s kept for relaying it cannot wait for a presentation at all.
    const s = rawFleet(), v = wallet()
    let again = 0
    const short = createRelaySession({chainId: 31337, slotId: slot, authorize: ({sessionDigest}) => ++again === 1 ? Promise.resolve(voucherFor(sessionDigest)) : new Promise<RelayVoucher>(() => {})})
    s.onRaw = () => rejected('voucher invalid: epoch 7 is not current')
    const brief = await createRawRelaySubmitter(s.chain, {approvals: [approval('01')], transport: s.transport, attemptMs: 1, pollMs: 10, timeoutMs: 2_000, session: short,
      persistAttempt: async a => { s.persisted.push(structuredClone(a)) }}, v.wallet).submit({to: target, data: '0xd505accf00', outcome: s.outcome, deadlineSecs: 30}).catch((e: unknown) => e) as Error
    expect(brief).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(brief.message).toContain('The signed raw request expires before the relay session could present')
    expect(again).toBe(1)
  })
})

// Every check below is driven alone: each case is refused by ONE condition, so a check that stops
// working cannot hide behind its neighbour.
describe('a relay session: each check on its own', () => {
  const proofHash = hexToBytes(hash('9c'))
  const open = (overrides: Partial<RelaySessionConfig> = {}) => {
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => voucherFor(sessionDigest))
    return {authorize, session: createRelaySession({chainId: 31337, slotId: slot, authorize, ...overrides})}
  }

  it('signs a hash only as 32 bytes, not as text or a list of that length', async () => {
    for (const alg of ['Ed25519', 'ES256'] as const) {
      const key = await createRelaySessionKey({alg})
      await expect(key.sign('0'.repeat(32) as never), alg).rejects.toThrow('Relay session key signs 32-byte hashes only')
      await expect(key.sign(Array.from(proofHash) as never), alg).rejects.toThrow('Relay session key signs 32-byte hashes only')
      await expect(key.sign(proofHash), alg).resolves.toHaveLength(64)
    }
  })

  it('refuses a fractional refresh interval', () => {
    expect(() => open({refreshMs: 30_000.5})).toThrow('Invalid relay session configuration')
    expect(() => open({refreshMs: 10_000})).not.toThrow()
    expect(() => open({refreshMs: 120_000})).not.toThrow()
  })

  it('proves a request id only as text, and returns only 64 bytes of signature', async () => {
    const {session} = open()
    const grant = await session.acquire({intent, signal: signal()})
    await expect(grant.prove([hash('7d')] as never)).rejects.toThrow('Invalid relay request id')
    // A key that answers with a list of 64 numbers has not returned a signature.
    const listed = open({key: {jwk: V.cases[0]!.session_key, sign: async () => Array.from(new Uint8Array(64)) as never, dispose() {}}})
    await expect((await listed.session.acquire({intent, signal: signal()})).prove(hash('7d'))).rejects.toThrow('Relay session key returned a malformed signature')
  })

  it('refuses a request without an intent route, even with a voucher in hand', async () => {
    const {session} = open()
    await session.acquire({intent, signal: signal()})
    expect(session.current()).toBeDefined()
    await expect(session.acquire({signal: signal()} as never)).rejects.toThrow('Invalid relay session request')
  })

  it('asks neither the relayer nor the holder once it is closed', async () => {
    const {session, authorize} = open()
    session.close()
    intent.mockClear()
    await expect(session.acquire({intent, signal: signal()})).rejects.toThrow('Relay session closed')
    expect(intent).not.toHaveBeenCalled()
    expect(authorize).not.toHaveBeenCalled()
  })
})

describe('a closed relay session', () => {
  const t0 = 1_800_000_000_000
  const gated = () => { let release = () => {}; const gate = new Promise<void>(resolve => { release = resolve }); return {gate, release} }

  it('presents nothing after close(), also when close() arrives while a request waits for a status refresh', async () => {
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const {gate, release} = gated()
    const refreshStatus = vi.fn(async () => { await gate; return {statusAttestations: [attestation(seconds() + 30, 'ce')]} })
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => voucherFor(sessionDigest, {statusUntil: seconds() + 30}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize, refreshStatus})
    await session.acquire({intent, signal: signal()})
    const intentsBefore = intent.mock.calls.length
    expect(authorize).toHaveBeenCalledTimes(1)
    // The attestations have lapsed for sending (2 s margin): the next request waits for a refresh in the foreground.
    vi.setSystemTime(t0 + 29_000)
    expect(session.current()).toBeUndefined()
    const waiting = session.acquire({intent, signal: signal()}).catch((e: unknown) => e as Error)
    for (let i = 0; i < 8; i++) await tick()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    session.close()
    const stopped = (refreshStatus.mock.calls[0] as unknown as [{signal: AbortSignal}])[0].signal.aborted
    // The verifiers answer all the same, late.
    release()
    const outcome = await ended(waiting) as Error
    for (let i = 0; i < 8; i++) await tick()
    // After close(): no further session intent is requested and the holder is not asked to present again.
    expect({intents: intent.mock.calls.length - intentsBefore, presentations: authorize.mock.calls.length, refreshes: refreshStatus.mock.calls.length}).toEqual({intents: 0, presentations: 1, refreshes: 1})
    expect(outcome.message).toBe('Relay session closed')
    // The refresh itself was told to stop when the session closed.
    expect(stopped).toBe(true)
    expect(session.current()).toBeUndefined()
  })

  it('does not ask the holder when close() arrives while the session intent is on its way', async () => {
    const {gate, release} = gated()
    const slow = vi.fn(async (body: Uint8Array) => { await gate; return intent(body) })
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => voucherFor(sessionDigest))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const waiting = session.acquire({intent: slow, signal: signal()}).catch((e: unknown) => e as Error)
    for (let i = 0; i < 4; i++) await tick()
    expect(slow).toHaveBeenCalledTimes(1)
    session.close()
    expect((await ended(waiting) as Error).message).toBe('Relay session closed')
    // The intent's own request was told to stop; its late answer leads to nothing.
    expect((slow.mock.calls[0] as unknown as [Uint8Array, AbortSignal])[1].aborted).toBe(true)
    release()
    for (let i = 0; i < 8; i++) await tick()
    expect(authorize).not.toHaveBeenCalled()
    expect(session.current()).toBeUndefined()
  })

  it('keeps nothing of a presentation the holder completes after close()', async () => {
    const {gate, release} = gated()
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex; signal: AbortSignal}) => { await gate; return voucherFor(sessionDigest) })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const waiting = session.acquire({intent, signal: signal()}).catch((e: unknown) => e as Error)
    for (let i = 0; i < 8; i++) await tick()
    expect(authorize).toHaveBeenCalledTimes(1)
    const intents = intent.mock.calls.length
    session.close()
    expect((await ended(waiting) as Error).message).toBe('Relay session closed')
    // The holder's step is told to stop, and a voucher it still returns is not kept.
    expect(authorize.mock.calls[0]![0].signal.aborted).toBe(true)
    release()
    for (let i = 0; i < 8; i++) await tick()
    expect(session.current()).toBeUndefined()
    await expect(session.acquire({intent, signal: signal()})).rejects.toThrow('Relay session closed')
    expect({intents: intent.mock.calls.length - intents, presentations: authorize.mock.calls.length}).toEqual({intents: 0, presentations: 1})
  })

  it('keeps nothing of a presentation the holder completes in the very turn in which the session is closed', async () => {
    let complete: (voucher: RelayVoucher) => void = () => {}, digest: Hex | undefined
    const authorize = vi.fn(({sessionDigest}: {sessionDigest: Hex; signal: AbortSignal}) => { digest = sessionDigest; return new Promise<RelayVoucher>(resolve => { complete = resolve }) })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const waiting = session.acquire({intent, signal: signal()}).then(() => 'a voucher', (e: Error) => e.message)
    for (let i = 0; i < 8; i++) await tick()
    // The presentation completes and the application closes the session before anything else runs: the completed presentation is first in line.
    complete(voucherFor(digest!))
    session.close()
    expect(await waiting).toBe('Relay session closed')
    // What a caller can see: a closed session hands out no voucher, to nobody.
    expect(session.current()).toBeUndefined()
    expect(session.current({intent})).toBeUndefined()
    await expect(session.acquire({intent, signal: signal()})).rejects.toThrow('Relay session closed')
    expect(authorize).toHaveBeenCalledTimes(1)
  })

  it('does not ask the holder a second time while the first presentation is still open, when the request that ran it gave up', async () => {
    let running = 0, most = 0
    const answer: (() => void)[] = []
    // The holder's step: a prompt that stays open until it is answered, whatever its signal says.
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => {
      most = Math.max(most, ++running)
      await new Promise<void>(resolve => { answer.push(resolve) })
      running--
      return voucherFor(sessionDigest)
    })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const gaveUp = new AbortController()
    const first = session.acquire({intent, signal: gaveUp.signal}).then(() => 'voucher', (e: Error) => e.message)
    const second = session.acquire({intent, signal: signal()}).then(() => 'voucher', (e: Error) => e.message)
    for (let i = 0; i < 8; i++) await tick()
    expect(authorize).toHaveBeenCalledTimes(1)
    // The request that runs the presentation gives up (its relay limit, a closed tab, a cancelled call).
    gaveUp.abort(new Error('the first request gave up'))
    for (let i = 0; i < 8; i++) await tick()
    expect(await first).toBe('the first request gave up')
    // The first prompt is still open at the holder: no second one is.
    expect({prompts: authorize.mock.calls.length, atOnce: most, heldBack: relaySessionHeldBack(session)}).toEqual({prompts: 1, atOnce: 1, heldBack: true})
    // Answered late, its voucher is discarded: the request that gave up was the one it was for.
    for (const done of answer.splice(0)) done()
    for (let i = 0; i < 8; i++) await tick()
    expect(session.current()).toBeUndefined()
    // Only now is the holder asked for the waiting request, and its voucher is the session's.
    expect({prompts: authorize.mock.calls.length, atOnce: most}).toEqual({prompts: 2, atOnce: 1})
    for (const done of answer.splice(0)) done()
    expect(await second).toBe('voucher')
    expect(session.current()?.generation).toBe(1)
    expect(relaySessionHeldBack(session)).toBe(false)
  })

  it('ends a request that waits for an open presentation at its own limit with an error that says so, lets the next one wait in turn, and ends them all with the session', async () => {
    const authorize = vi.fn((_context: {signal: AbortSignal}) => new Promise<RelayVoucher>(() => {}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const gaveUp = new AbortController()
    const first = session.acquire({intent, signal: gaveUp.signal}).catch((e: unknown) => e as Error)
    for (let i = 0; i < 8; i++) await tick()
    gaveUp.abort(new Error('the first request gave up'))
    expect((await first as Error).message).toBe('the first request gave up')
    expect(relaySessionHeldBack(session)).toBe(false)
    // A later request has a limit of its own, and ends at it.
    const limit = new AbortController()
    const later = session.acquire({intent, signal: limit.signal}).catch((e: unknown) => e as Error)
    for (let i = 0; i < 8; i++) await tick()
    expect(relaySessionHeldBack(session)).toBe(true)
    expect(await ended(later)).toMatchObject({message: 'still waiting'})
    limit.abort(new Error('its relay limit'))
    const error = await later as Error & {cause?: Error}
    expect(error.message).toBe(RELAY_SESSION_PROMPT_OPEN)
    expect(error.cause?.message).toBe('its relay limit')
    expect(relaySessionHeldBack(session)).toBe(false)
    // The next one waits in turn; close() ends it as it ends everything of the session.
    const last = session.acquire({intent, signal: signal()}).catch((e: unknown) => e as Error)
    for (let i = 0; i < 8; i++) await tick()
    session.close()
    expect((await last as Error).message).toBe('Relay session closed')
    expect(authorize).toHaveBeenCalledTimes(1)
    // Nothing was sent to the relayer for a request that could not ask the holder.
    expect(intent).toHaveBeenCalledTimes(1)
  })

  it('opens the next presentation once the application\'s own step has ended, however it ended', async () => {
    let fail: (error: Error) => void = () => {}, presented = 0
    const authorize = vi.fn(({sessionDigest}: {sessionDigest: Hex; signal: AbortSignal}) => ++presented === 1 ? new Promise<RelayVoucher>((_, reject) => { fail = reject }) : Promise.resolve(voucherFor(sessionDigest)))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const gaveUp = new AbortController()
    const first = session.acquire({intent, signal: gaveUp.signal}).catch((e: unknown) => e as Error)
    for (let i = 0; i < 8; i++) await tick()
    gaveUp.abort(new Error('the first request gave up'))
    await first
    const second = session.acquire({intent, signal: signal()})
    for (let i = 0; i < 8; i++) await tick()
    expect(authorize).toHaveBeenCalledTimes(1)
    // The holder dismisses the first prompt: that ends it, and the waiting request asks in its own right.
    fail(new Error('dismissed'))
    expect((await second).generation).toBe(1)
    expect(authorize).toHaveBeenCalledTimes(2)
  })

  it('ends every request that waits for the renewal of another, and none of them asks again', async () => {
    const {gate, release} = gated()
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => { await gate; return voucherFor(sessionDigest) })
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize})
    const waiting = [1, 2, 3].map(() => session.acquire({intent, signal: signal()}).then(() => new Error('a voucher'), (e: unknown) => e as Error))
    for (let i = 0; i < 8; i++) await tick()
    const intents = intent.mock.calls.length
    session.close()
    release()
    expect((await Promise.all(waiting)).map(e => e.message)).toEqual(['Relay session closed', 'Relay session closed', 'Relay session closed'])
    for (let i = 0; i < 8; i++) await tick()
    expect({intents: intent.mock.calls.length - intents, presentations: authorize.mock.calls.length}).toEqual({intents: 0, presentations: 1})
  })
})

describe('the gap between two status refreshes', () => {
  it('is counted from the end of a refresh that was given up, not from its start: the next request presents instead of refreshing too early', async () => {
    const t0 = 1_800_000_000_000
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const refreshStatus = vi.fn(({signal: stop}: {signal: AbortSignal}) => new Promise<{statusAttestations: StatusAttestationWire[]}>((_, reject) => {
      stop.addEventListener('abort', () => reject(stop.reason as Error), {once: true})
    }))
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => voucherFor(sessionDigest, {statusUntil: seconds() + 30, seed: authorize.mock.calls.length === 1 ? '01' : '09'}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize, refreshStatus})
    await session.acquire({intent, signal: signal()})
    // The attestations can no longer be sent: a request starts a refresh, and gives up nine seconds later.
    vi.setSystemTime(t0 + 29_000)
    const caller = new AbortController()
    const first = session.acquire({intent, signal: caller.signal}).then(() => new Error('a voucher'), (e: unknown) => e as Error)
    for (let i = 0; i < 8; i++) await tick()
    expect(refreshStatus).toHaveBeenCalledTimes(1)
    vi.setSystemTime(t0 + 38_000)
    caller.abort(new Error('the caller gave up'))
    expect((await first).message).toBe('the caller gave up')
    expect(authorize).toHaveBeenCalledTimes(1)
    // Three seconds after that refresh ended, twelve after it started: the verifiers' ten seconds have not passed since
    // the request may have reached them, so no second refresh is sent. The request presents.
    vi.setSystemTime(t0 + 41_000)
    const next = await ended(session.acquire({intent, signal: signal()}))
    expect({refreshes: refreshStatus.mock.calls.length, presentations: authorize.mock.calls.length}).toEqual({refreshes: 1, presentations: 2})
    expect(next).not.toBeInstanceOf(Error)
  })

  it('is open again ten seconds after the end of a refresh that was given up', async () => {
    const t0 = 1_800_000_000_000
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    let answer = false
    const refreshStatus = vi.fn(({signal: stop}: {signal: AbortSignal}) => answer ? Promise.resolve({statusAttestations: [attestation(seconds() + 30, 'ce')]})
      : new Promise<{statusAttestations: StatusAttestationWire[]}>((_, reject) => { stop.addEventListener('abort', () => reject(stop.reason as Error), {once: true}) }))
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => voucherFor(sessionDigest, {statusUntil: seconds() + 60}))
    const session = createRelaySession({chainId: 31337, slotId: slot, authorize, refreshStatus})
    await session.acquire({intent, signal: signal()})
    vi.setSystemTime(t0 + 59_000)
    const caller = new AbortController()
    const first = session.acquire({intent, signal: caller.signal}).catch((e: unknown) => e as Error)
    for (let i = 0; i < 8; i++) await tick()
    vi.setSystemTime(t0 + 68_000)
    caller.abort(new Error('the caller gave up'))
    await first
    answer = true
    // One millisecond short of ten seconds after the end: still a presentation's turn, were one asked for. Exactly ten: a refresh.
    vi.setSystemTime(t0 + 78_000)
    await session.acquire({intent, signal: signal()})
    expect({refreshes: refreshStatus.mock.calls.length, presentations: authorize.mock.calls.length}).toEqual({refreshes: 2, presentations: 1})
  })
})

describe('a renewal nobody waits for', () => {
  const CHILD = resolve(import.meta.dirname, '../support/relaySessionRenewalChild.ts')

  it('does not keep a process alive: the process ends while the renewal is still running', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', CHILD], {stdio: 'pipe'})
    let out = '', err = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
    // The renewal's own limit is five minutes: a process that is still there after thirty seconds is held by it.
    const ended = await new Promise<number | string | null>(done => {
      const limit = setTimeout(() => { child.kill('SIGKILL'); done('still running after 30 s') }, 30_000)
      child.on('exit', code => { clearTimeout(limit); done(code) })
    })
    expect({ended, out: out.trim()}, err).toEqual({ended: 0, out: 'renewal started'})
  }, 45_000)
})
