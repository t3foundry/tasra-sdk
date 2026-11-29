// openOauthDecryptSession against a stub registered verifier-agent: one OAuth (DPoP) presentation
// in session mode, checked against the chain-anchored draw and a locally derived nonce BEFORE the
// credential source is asked for a token, then decrypts under the grant.
// Real here: the registered agent client (creation reply checks, pinned poll), the OAuth session
// check, the token delivery (headers, pinned nonce, no redirects), the session key, the grant
// verification and journal, and the session lifecycle. Stand-ins (own suites): service discovery
// (chain.registered-agent), the chain draw reads (chain.session-draw), the slot sharing, the
// keeper fan-out (decryption.session) and the result poll loop (chain.registered-agent).
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {ed25519} from '@noble/curves/ed25519'
import {hexToBytes, bytesToHex} from '../../src/crypto/hex.js'
import {requestHash, vpNonceBound} from '../../src/oid4vp/binding.js'
import {BINDING_HOLDER_KEY, selectVerifierCommittee} from '../../src/committee/token.js'
import {encodeSessionGrant, sessionGrantHash, sessionGrantPayload, sessionKeyThumbprint, type SessionGrantRequestWire} from '../../src/committee/session-grant.js'
import {dpopHtu, platformAudience} from '../../src/committee/oauth.js'
import {createMemoryStore} from '../../src/app/memory-store.js'
import type {SlotDrawTrust} from '../../src/chain/sessionDraw.js'
import type {TasraApplication} from '../../src/app/client.js'
import type {SessionAgentTransport} from '../../src/chain/sessionControlTransport.js'
import type {SessionKeyHandle} from '../../src/app/session-grants.js'
import {VerifierAgentSessionError} from '../../src/verifier-agent/index.js'

vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))
const awaitRegisteredVerifierAgentResult = vi.fn()
vi.mock('../../src/chain/registeredOperation.js', async original => ({...await original<typeof import('../../src/chain/registeredOperation.js')>(),
  awaitRegisteredVerifierAgentResult: (...a: unknown[]) => awaitRegisteredVerifierAgentResult(...a)}))
const drawReader = vi.fn(), readCurrentBeaconEpoch = vi.fn(), readBeaconDrawState = vi.fn()
vi.mock('../../src/chain/sessionDraw.js', () => ({createSlotDrawReader: vi.fn(() => drawReader), readCurrentBeaconEpoch: (...a: unknown[]) => readCurrentBeaconEpoch(...a),
  readBeaconDrawState: (...a: unknown[]) => readBeaconDrawState(...a)}))
const readSlotSharing = vi.fn()
vi.mock('../../src/chain/slotSharing.js', () => ({readSlotSharing: (...a: unknown[]) => readSlotSharing(...a)}))
vi.mock('../../src/chain/discovery.js', async original => ({...await original<typeof import('../../src/chain/discovery.js')>(), resolveAccountantUrls: vi.fn(async () => ['https://accountant.test'])}))
const decryptWithSessionGrant = vi.fn()
vi.mock('../../src/decryption/session.js', () => ({decryptWithSessionGrant: (...a: unknown[]) => decryptWithSessionGrant(...a)}))
// Every session key the opener creates, with its dispose observed.
const keys: (SessionKeyHandle & {dispose: ReturnType<typeof vi.fn>})[] = []
vi.mock('../../src/app/session-grants.js', async original => {
  const real = await original<typeof import('../../src/app/session-grants.js')>()
  return {...real, createSessionKey: async (...a: Parameters<typeof real.createSessionKey>) => {
    const key = await real.createSessionKey(...a)
    const observed = Object.freeze({jwk: key.jwk, sign: key.sign, dispose: vi.fn(() => key.dispose())})
    keys.push(observed)
    return observed
  }}
})
const {authenticateApprovedService} = await import('../../src/chain/serviceIdentity.js')
const {openOauthDecryptSession, SessionGrantUnavailableError} = await import('../../src/app/session-open.js')

const h = (n: number, len = 32) => `0x${n.toString(16).padStart(2, '0').repeat(len)}` as `0x${string}`
const slotA = h(1), slotB = h(2), CHAIN = 43112, EPOCH = 42
const seeds = Array.from({length: 7}, (_, i) => new Uint8Array(32).fill(0x10 + i))
const beaconSeed = new Uint8Array(32).fill(0x5e), root = h(0x77)
const endpoint = 'https://agent.test', clientId = 'decentralized_identifier:did:web:agent.test'
const profile = {endpoint, clientId, approval: {chainId: CHAIN, registry: h(4, 20), serviceId: h(5), serviceType: 1 as const, owner: h(6, 20), revision: 1n, manifestHash: h(7)}}
const record = {owner: profile.approval.owner, pendingOwner: h(0, 20), authKey: h(8, 20), serviceType: 1, status: 0, revision: 1n, manifestHash: profile.approval.manifestHash, endpoint}
const pin = {chainId: CHAIN, registry: profile.approval.registry, serviceId: profile.approval.serviceId, serviceType: 1, owner: profile.approval.owner, revision: '1',
  manifestHash: profile.approval.manifestHash, authKey: record.authKey, endpoint, clientId}

function trustFor(slot: `0x${string}`, epoch = EPOCH): SlotDrawTrust {
  const drawn = selectVerifierCommittee(hexToBytes(slot), epoch, beaconSeed, 7, 3)
  const witnesses = drawn.map(index => ({index, operator: h(0x30 + index, 20), publicKey: bytesToHex(ed25519.getPublicKey(seeds[index]!)) as `0x${string}`, proof: []}))
  return {draw: {chain_id: CHAIN, slot, verification_epoch: epoch, verification_seed: bytesToHex(beaconSeed) as `0x${string}`, verification_root: root,
    verification_registry_size: 7, verification_committee: 3, verification_quorum: 2},
  set: {registrySize: 7, pubkeys: new Map(seeds.map((seed, index) => [index, ed25519.getPublicKey(seed)]))}, committee: 3, quorum: 2, seed: beaconSeed, witnesses,
  verifierProofs: witnesses.map(w => ({verifier_index: w.index, operator: w.operator.slice(2), pubkey: w.publicKey.slice(2), proof: []}))}
}

let grants = 0
function grantFor(request: SessionGrantRequestWire) {
  const now = Math.floor(Date.now() / 1000)
  const payload = sessionGrantPayload({chainId: BigInt(CHAIN), sessionId: new Uint8Array(32).fill(0x50 + (grants++ % 100)), holderHash: new Uint8Array(32).fill(0x48),
    sessionKeyThumbprint: sessionKeyThumbprint(request.session_key), binding: BINDING_HOLDER_KEY, action: 'decrypt', seed: beaconSeed, epoch: BigInt(EPOCH),
    slots: request.slots.map(s => ({slotId: hexToBytes(s), ruleHash: new Uint8Array(32).fill(0xfe)})), iat: now, exp: now + 30, idleTimeoutSecs: 600, absoluteExp: now + 3600})
  const hash = sessionGrantHash(payload)
  return encodeSessionGrant({payload, signatures: seeds.map((s, i) => ({verifierIndex: i, signature: ed25519.sign(hash, s)}))})
}

/** How the stub agent misbehaves for one test. */
interface AgentChange {
  /** Derive the nonce (reply and preimage) for this thumbprint instead of the requested key's; null = no key. */
  nonceKey?: Uint8Array | null
  /** Answer this nonce at creation, while the preimage keeps the derived one. */
  replyNonce?: string
  /** Report this beacon seed in the preimage. */
  seed?: Uint8Array
  /** Rewrite the creation reply. */
  reply?(reply: Record<string, unknown>): Record<string, unknown>
}
let change: AgentChange
let sessions = 0
/** The agent's view of every session created, newest last. */
const created: {id: string; body: Record<string, unknown>; nonce: string; grant: SessionGrantRequestWire}[] = []

/** A stub registered verifier-agent: creation and the pinned status poll, as the v0.5.0 agent answers them for `kind: "oauth"`. */
function agentTransport(): SessionAgentTransport {
  const agentRequest = vi.fn(async (url: string, opts: {body?: Uint8Array; bearer?: string}) => {
    if (opts.body) {
      expect(url).toBe(`${endpoint}/v1/sessions`)
      const body = JSON.parse(new TextDecoder().decode(opts.body)) as Record<string, unknown> & {operation: Record<string, unknown> & {exp: number; payload_digest: string; slot_id: string}; session_grant: SessionGrantRequestWire}
      const id = (++sessions).toString(16).padStart(2, '0').repeat(32), grant = body.session_grant
      const rh = requestHash(CHAIN, hexToBytes(body.operation.slot_id), 'decrypt', hexToBytes(body.operation.payload_digest))
      const thumbprint = sessionKeyThumbprint(grant.session_key), random = new Uint8Array(32).fill(9)
      const nonce = vpNonceBound(rh, random, {epoch: EPOCH, snapshotRoot: hexToBytes(root), registrySize: 7, committee: 3, quorum: 2, operationExp: body.operation.exp},
        change.nonceKey === null ? undefined : change.nonceKey ?? thumbprint)
      const drawn = selectVerifierCommittee(hexToBytes(body.operation.slot_id), EPOCH, beaconSeed, 7, 3)
      const binding = {operation: body.operation, random: bytesToHex(random), epoch: EPOCH, seed: bytesToHex(change.seed ?? beaconSeed), snapshot_root: root, registry_size: 7,
        committee_count: 3, quorum: 2, drawn, jar_signer_index: drawn[beaconSeed[0]! % drawn.length]!, nonce, session_key_thumbprint: bytesToHex(thumbprint), client_id: clientId, service_profile: pin}
      created.push({id, body, nonce, grant})
      bindings.set(id, binding)
      const lifetimes = {access_ttl_secs: grant.access_ttl_secs, idle_timeout_secs: grant.idle_timeout_secs, absolute_ttl_secs: grant.absolute_ttl_secs}
      const reply: Record<string, unknown> = {session_id: id, poll_secret: 'cd'.repeat(32), nonce: change.replyNonce ?? nonce, dpop_htu: dpopHtu(endpoint, id),
        platform_audience: platformAudience(endpoint, CHAIN), service_profile: pin,
        session_grant_params: {session_id: h(0x61), slots: grant.slots, requested: lifetimes, granted: lifetimes}}
      return new TextEncoder().encode(JSON.stringify(change.reply ? change.reply(reply) : reply))
    }
    const id = url.slice(`${endpoint}/v1/sessions/`.length)
    expect(opts.bearer).toBe('cd'.repeat(32))
    return new TextEncoder().encode(JSON.stringify({status: 'pending', phase: 'awaiting_wallet', binding_preimage: bindings.get(id)}))
  })
  return {request: vi.fn(), agentRequest, sessionControlRequest: vi.fn()} as unknown as SessionAgentTransport
}
const bindings = new Map<string, unknown>()

const ct = (n: number) => ({ciphertext: {u: new Uint8Array(96).fill(n), nonce: new Uint8Array(12), aeadCt: new Uint8Array([n])}, identity: new TextEncoder().encode('room')})
let pollResult: (request: SessionGrantRequestWire) => unknown
let delivery: (url: string, init: RequestInit) => Response

function config(over: Record<string, unknown> = {}) {
  const app = {deployment: {chainId: CHAIN, addresses: {KeyRegistry: h(0x21, 20), ThresholdRandomBeacon: h(0x22, 20), VerifierSetRegistry: h(0x23, 20)}},
    chain: {addresses: {ServiceRegistry: profile.approval.registry}, client: {getChainId: vi.fn(async () => CHAIN)},
      readers: {keyRegistry: {getKeySlot: vi.fn(async () => ({epoch: 3n, committeeVersion: 1n}))}, serviceRegistry: {getService: vi.fn(async () => ({...record}))}}}} as unknown as Pick<TasraApplication, 'deployment' | 'chain'>
  let tokens = 0
  const proof = vi.fn(async (args: {htm: string; htu: string; nonce?: string; accessToken?: string}) => `proof-${args.nonce}`)
  const credential = vi.fn(async () => ({accessToken: `token-${++tokens}`, signer: {proof}}))
  const oauthFetch = vi.fn(async (url: string, init: RequestInit) => delivery(url, init))
  const signer = {address: h(0x99, 20), signTypedData: vi.fn(async () => h(0x11, 65))}
  const transport = agentTransport()
  return {credential, proof, oauthFetch, transport, config: {app, agent: {profile, transport}, store: createMemoryStore(), signer: signer as never, credential,
    oauthFetch: () => oauthFetch as unknown as typeof fetch, ...over}}
}

const request = (over: Record<string, unknown> = {}) => ({slots: [slotB, slotA], first: {slot: slotA, ...ct(1)}, ...over})

beforeEach(() => {
  vi.clearAllMocks()
  keys.length = 0; created.length = 0; bindings.clear()
  change = {}
  vi.mocked(authenticateApprovedService).mockResolvedValue({record: {...record}, manifest: {capabilities: ['oid4vp']}} as never)
  pollResult = request => ({token: {}, sessionGrant: {grant: {session_grant: grantFor(request), refresh_seq: 0}}})
  delivery = () => new Response(JSON.stringify({status: 'accepted'}), {status: 200, headers: {'content-type': 'application/json'}})
  drawReader.mockImplementation(async (slot: `0x${string}`, epoch: bigint) => trustFor(slot, Number(epoch)))
  readCurrentBeaconEpoch.mockResolvedValue(BigInt(EPOCH)); readBeaconDrawState.mockResolvedValue({latest: BigInt(EPOCH), draw: BigInt(EPOCH)})
  readSlotSharing.mockResolvedValue({chainId: CHAIN, epoch: 3, committeeVersion: 1, threshold: 2, nodeUrls: ['https://k1.test', 'https://k2.test', 'https://k3.test'],
    verifyingShares: new Map([[1, new Uint8Array(144)]]), keepers: [], failures: []})
  awaitRegisteredVerifierAgentResult.mockImplementation(async (session: {sessionGrantRequest: SessionGrantRequestWire}) => pollResult(session.sessionGrantRequest))
  decryptWithSessionGrant.mockImplementation(async (_o: unknown, items: unknown[]) => items.map((_, i) => ({ok: true, plaintext: new Uint8Array([i + 1])})))
})

/** Nothing of the holder's left the client: no token asked for, no proof minted, nothing delivered or awaited. */
function expectNothingPresented(f: ReturnType<typeof config>) {
  expect(f.credential).not.toHaveBeenCalled()
  expect(f.proof).not.toHaveBeenCalled()
  expect(f.oauthFetch).not.toHaveBeenCalled()
  expect(awaitRegisteredVerifierAgentResult).not.toHaveBeenCalled()
}

describe('openOauthDecryptSession: one OAuth presentation, then decrypts under the grant', () => {
  it('opens an oauth session in session mode, checks it before asking for a token, delivers the DPoP proof with the verified nonce, and decrypts', async () => {
    const f = config()
    const session = await openOauthDecryptSession(f.config, request())
    try {
      const {id, body, nonce, grant} = created[0]!
      expect(body).toMatchObject({kind: 'oauth', operation: {chain_id: CHAIN, slot_id: slotA, action: 'decrypt'}})
      expect(grant.slots).toEqual([slotA, slotB])
      // The credential source learns the session's target, audience and the verified nonce, and is asked after the session was checked.
      expect(f.credential).toHaveBeenCalledTimes(1)
      expect((f.credential.mock.calls[0] as unknown[])[0]).toEqual({platformAudience: `${endpoint}/authz/${CHAIN}`, dpopHtu: `${endpoint}/v1/sessions/${id}/oauth-response`, nonce})
      expect(drawReader).toHaveBeenCalledWith(slotA, BigInt(EPOCH), undefined)
      expect(drawReader.mock.invocationCallOrder[0]!).toBeLessThan(f.credential.mock.invocationCallOrder[0]!)
      // The proof: over the session's own route, with that nonce, for that token.
      expect(f.proof).toHaveBeenCalledTimes(1)
      expect(f.proof).toHaveBeenCalledWith({htm: 'POST', htu: `${endpoint}/v1/sessions/${id}/oauth-response`, nonce, accessToken: 'token-1'})
      const [url, init] = f.oauthFetch.mock.calls[0]! as [string, RequestInit]
      expect(url).toBe(`${endpoint}/v1/sessions/${id}/oauth-response`)
      expect(init).toMatchObject({method: 'POST', redirect: 'error', credentials: 'omit',
        headers: {Authorization: 'DPoP token-1', DPoP: `proof-${nonce}`, 'X-Poll-Secret': 'cd'.repeat(32)}})
      expect(awaitRegisteredVerifierAgentResult.mock.invocationCallOrder[0]!).toBeGreaterThan(f.oauthFetch.mock.invocationCallOrder[0]!)
      expect(session.session.current().epoch).toBe(EPOCH)

      expect(await session.decrypt(slotB, ct(2))).toEqual(new Uint8Array([1]))
      expect(decryptWithSessionGrant.mock.calls[0]![0]).toMatchObject({slotId: slotB, chainId: CHAIN, threshold: 2})
      expect(await session.decryptMany(slotA, Array.from({length: 70}, (_, i) => ct(i)))).toHaveLength(70)
      // One presentation served all of it; the key survived.
      expect(f.credential).toHaveBeenCalledTimes(1)
      expect(created).toHaveLength(1)
      expect(keys[0]!.dispose).not.toHaveBeenCalled()
    } finally { session.stop() }
  })

  it.each([
    ['a nonce derived for another session key', {nonceKey: new Uint8Array(32).fill(5)}, /nonce does not bind/],
    ['a nonce that names no session key', {nonceKey: null}, /nonce does not bind/],
    ['a creation nonce other than the one derived for the session', {replyNonce: 'A'.repeat(43)}, /OAuth session nonce does not bind/],
    ['a draw seed that is not the beacon\'s', {seed: new Uint8Array(32).fill(0x66)}, /differs from the draw anchored on chain/],
  ] as const)('refuses %s before any credential is requested or any DPoP proof is sent, and disposes the key', async (_name, agentChange, message) => {
    change = agentChange
    const f = config()
    await expect(openOauthDecryptSession(f.config, request())).rejects.toThrow(message)
    expectNothingPresented(f)
    expect(keys).toHaveLength(1)
    expect(keys[0]!.dispose).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['granted lifetimes above the request', (r: Record<string, unknown>) => {
      const g = r.session_grant_params as {granted: Record<string, number>}
      return {...r, session_grant_params: {...g, granted: {...g.granted, absolute_ttl_secs: g.granted.absolute_ttl_secs! + 1}}}
    }, /changed the requested session grant/],
    ['other slots', (r: Record<string, unknown>) => ({...r, session_grant_params: {...r.session_grant_params as object, slots: [slotA]}}), /changed the requested session grant/],
    ['no grant parameters', (r: Record<string, unknown>) => ({...r, session_grant_params: undefined}), /changed the requested session grant/],
    ['a DPoP target of another origin', (r: Record<string, unknown>) => ({...r, dpop_htu: dpopHtu('https://evil.test', r.session_id as string)}), /target or audience/],
    ['an audience of another chain', (r: Record<string, unknown>) => ({...r, platform_audience: platformAudience(endpoint, 1)}), /target or audience/],
    ['a wallet session', (r: Record<string, unknown>) => ({...r, qr_payload: 'openid4vp://?x'}), /wallet session/],
  ] as const)('refuses a creation reply with %s before any credential is requested', async (_name, rewrite, message) => {
    change = {reply: rewrite}
    const f = config()
    await expect(openOauthDecryptSession(f.config, request())).rejects.toThrow(message)
    expectNothingPresented(f)
    expect(keys[0]!.dispose).toHaveBeenCalledTimes(1)
  })

  it('refuses an agent that challenges for another DPoP nonce instead of minting a second proof', async () => {
    delivery = () => new Response('{}', {status: 401, headers: {'dpop-nonce': 'other', 'www-authenticate': 'DPoP error="use_dpop_nonce"'}})
    const f = config()
    const error = await openOauthDecryptSession(f.config, request()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VerifierAgentSessionError)
    expect(error).toMatchObject({kind: 'protocol'})
    expect(f.proof).toHaveBeenCalledTimes(1)
    expect(f.oauthFetch).toHaveBeenCalledTimes(1)
    expect(awaitRegisteredVerifierAgentResult).not.toHaveBeenCalled()
    expect(keys[0]!.dispose).toHaveBeenCalledTimes(1)
  })

  it('a committee refusal of the delivery is a refused VerifierAgentSessionError and disposes the key', async () => {
    delivery = () => new Response(JSON.stringify({status: 'failed', error: 'access token audience mismatch'}), {status: 403, headers: {'content-type': 'application/json'}})
    const f = config()
    await expect(openOauthDecryptSession(f.config, request())).rejects.toMatchObject({kind: 'refused'})
    expect(keys[0]!.dispose).toHaveBeenCalledTimes(1)
  })

  it('refuses a credential source that returns no token or signer', async () => {
    const f = config({credential: vi.fn(async () => ({accessToken: ''}))})
    await expect(openOauthDecryptSession(f.config, request())).rejects.toThrow(/no access token/)
    expect(f.oauthFetch).not.toHaveBeenCalled()
    expect(keys[0]!.dispose).toHaveBeenCalledTimes(1)
  })

  it.each([['session_unavailable', false], ['session_context_changed', true]] as const)('a completed presentation without a grant is a typed %s refusal', async (code, retryable) => {
    pollResult = () => ({token: {}, sessionGrant: {error: code}})
    const f = config()
    const error = await openOauthDecryptSession(f.config, request()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SessionGrantUnavailableError)
    expect(error).toMatchObject({code, retryable})
    expect(keys[0]!.dispose).toHaveBeenCalledTimes(1)
    pollResult = () => ({token: {}})
    await expect(openOauthDecryptSession(config().config, request())).rejects.toMatchObject({code: 'session_grant_missing'})
  })

  it('refuses a grant for another session key (acceptSessionGrant verifies it)', async () => {
    pollResult = request => ({token: {}, sessionGrant: {grant: {session_grant: grantFor({...request, session_key: {kty: 'OKP', crv: 'Ed25519', x: 'A'.repeat(43)}} as SessionGrantRequestWire), refresh_seq: 0}}})
    await expect(openOauthDecryptSession(config().config, request())).rejects.toMatchObject({code: 'wrong-key'})
  })

  it('with presentAgainOnEnd an ended session asks the credential source for a FRESH token and opens a new session', async () => {
    const ended: string[] = []
    const f = config()
    const session = await openOauthDecryptSession(f.config, request({presentAgainOnEnd: true, onEnded: (e: {code: string}) => ended.push(e.code)}))
    const first = session.session
    vi.mocked(f.transport).sessionControlRequest = vi.fn(async () => ({status: 409, body: new TextEncoder().encode('{"code":"session_expired"}')})) as never
    await expect(first.refresh()).rejects.toMatchObject({code: 'session_expired'})
    expect(ended).toEqual(['session_expired'])
    expect(await session.decrypt(slotA, ct(2))).toEqual(new Uint8Array([1]))
    expect(f.credential).toHaveBeenCalledTimes(2)
    expect(created).toHaveLength(2)
    // A new session key, a new nonce, the second token.
    expect(keys).toHaveLength(2)
    expect((f.credential.mock.calls[1] as unknown[])[0]).toMatchObject({nonce: created[1]!.nonce})
    expect(created[1]!.nonce).not.toBe(created[0]!.nonce)
    expect((f.oauthFetch.mock.calls[1]![1] as {headers: Record<string, string>}).headers.Authorization).toBe('DPoP token-2')
    expect(session.session).not.toBe(first)
    session.stop()
  })
})
