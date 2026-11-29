// registeredOauthAuthorization: one operation authorized with an OAuth (DPoP) access token at a stub
// registered verifier-agent. The session is checked against the chain-anchored draw and a locally
// derived nonce BEFORE the credential source is asked for a token, so an agent cannot steer the
// token to another operation.
// Real here: the registered agent client (creation reply checks, pinned poll), the OAuth session
// check, the token delivery (pinned nonce, no redirects). Stand-ins: service discovery, the chain
// draw reader and the result poll loop (each has its own suite).
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {ed25519} from '@noble/curves/ed25519'
import {sha256} from '@noble/hashes/sha256'
import {hexToBytes, bytesToHex} from '../../src/crypto/hex.js'
import {requestHash, vpNonceBound} from '../../src/oid4vp/binding.js'
import {selectVerifierCommittee} from '../../src/committee/token.js'
import {dpopHtu, platformAudience} from '../../src/committee/oauth.js'
import {createRegisteredAgentClient} from '../../src/chain/registeredAgent.js'
import type {SlotDrawTrust} from '../../src/chain/sessionDraw.js'
import type {TasraChainClient} from '../../src/chain/client.js'
import type {SessionAgentTransport} from '../../src/chain/sessionControlTransport.js'
import {VerifierAgentSessionError} from '../../src/verifier-agent/index.js'

vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))
const awaitRegisteredVerifierAgentResult = vi.fn()
vi.mock('../../src/chain/registeredOperation.js', async original => ({...await original<typeof import('../../src/chain/registeredOperation.js')>(),
  awaitRegisteredVerifierAgentResult: (...a: unknown[]) => awaitRegisteredVerifierAgentResult(...a)}))
const {authenticateApprovedService} = await import('../../src/chain/serviceIdentity.js')
const {registeredOauthAuthorization} = await import('../../src/app/authorization.js')

const h = (n: number, len = 32) => `0x${n.toString(16).padStart(2, '0').repeat(len)}` as `0x${string}`
const slot = h(1), CHAIN = 43112, EPOCH = 42
const seeds = Array.from({length: 7}, (_, i) => new Uint8Array(32).fill(0x10 + i))
const beaconSeed = new Uint8Array(32).fill(0x5e), root = h(0x77)
const endpoint = 'https://agent.test', clientId = 'decentralized_identifier:did:web:agent.test'
const profile = {endpoint, clientId, approval: {chainId: CHAIN, registry: h(4, 20), serviceId: h(5), serviceType: 1 as const, owner: h(6, 20), revision: 1n, manifestHash: h(7)}}
const record = {owner: profile.approval.owner, pendingOwner: h(0, 20), authKey: h(8, 20), serviceType: 1, status: 0, revision: 1n, manifestHash: profile.approval.manifestHash, endpoint}
const pin = {chainId: CHAIN, registry: profile.approval.registry, serviceId: profile.approval.serviceId, serviceType: 1, owner: profile.approval.owner, revision: '1',
  manifestHash: profile.approval.manifestHash, authKey: record.authKey, endpoint, clientId}

function trustFor(s: `0x${string}`, epoch = EPOCH): SlotDrawTrust {
  const drawn = selectVerifierCommittee(hexToBytes(s), epoch, beaconSeed, 7, 3)
  const witnesses = drawn.map(index => ({index, operator: h(0x30 + index, 20), publicKey: bytesToHex(ed25519.getPublicKey(seeds[index]!)) as `0x${string}`, proof: []}))
  return {draw: {chain_id: CHAIN, slot: s, verification_epoch: epoch, verification_seed: bytesToHex(beaconSeed) as `0x${string}`, verification_root: root,
    verification_registry_size: 7, verification_committee: 3, verification_quorum: 2},
  set: {registrySize: 7, pubkeys: new Map(seeds.map((seed, index) => [index, ed25519.getPublicKey(seed)]))}, committee: 3, quorum: 2, seed: beaconSeed, witnesses,
  verifierProofs: witnesses.map(w => ({verifier_index: w.index, operator: w.operator.slice(2), pubkey: w.publicKey.slice(2), proof: []}))}
}

const message = new TextEncoder().encode('pay 42')
/** The operation another session of the agent's is for: same slot, another message. */
const otherRequestHash = requestHash(CHAIN, hexToBytes(slot), 'sign', sha256(new TextEncoder().encode('pay 4200 to mallory')))

interface AgentChange {
  /** Derive the nonce (reply and preimage) from this request hash instead of the forwarded operation's. */
  nonceRequestHash?: Uint8Array
  /** Report this operation in the preimage. */
  operation?(op: Record<string, unknown>): Record<string, unknown>
  /** Answer this nonce at creation, while the preimage keeps the derived one. */
  replyNonce?: string
  /** Report this nonce in the preimage, while the creation reply keeps the derived one. */
  bindingNonce?: string
  /** Report this beacon seed in the preimage. */
  seed?: Uint8Array
  /** Name a session key thumbprint in the preimage (a plain session names none). */
  thumbprint?: string
}
let change: AgentChange
const created: {id: string; body: Record<string, unknown>; nonce: string}[] = []
const bindings = new Map<string, unknown>()

function agentTransport(): SessionAgentTransport {
  const agentRequest = vi.fn(async (url: string, opts: {body?: Uint8Array; bearer?: string}) => {
    if (opts.body) {
      const body = JSON.parse(new TextDecoder().decode(opts.body)) as Record<string, unknown> & {operation: Record<string, unknown> & {exp: number; payload_digest: string; slot_id: string; action: string}}
      const id = (created.length + 1).toString(16).padStart(2, '0').repeat(32), random = new Uint8Array(32).fill(9)
      const rh = change.nonceRequestHash ?? requestHash(CHAIN, hexToBytes(body.operation.slot_id), 'sign', hexToBytes(body.operation.payload_digest))
      const nonce = vpNonceBound(rh, random, {epoch: EPOCH, snapshotRoot: hexToBytes(root), registrySize: 7, committee: 3, quorum: 2, operationExp: body.operation.exp})
      const drawn = selectVerifierCommittee(hexToBytes(body.operation.slot_id), EPOCH, beaconSeed, 7, 3)
      bindings.set(id, {operation: change.operation ? change.operation(body.operation) : body.operation, random: bytesToHex(random), epoch: EPOCH, seed: bytesToHex(change.seed ?? beaconSeed),
        snapshot_root: root, registry_size: 7, committee_count: 3, quorum: 2, drawn, jar_signer_index: drawn[beaconSeed[0]! % drawn.length]!, nonce: change.bindingNonce ?? nonce, client_id: clientId, service_profile: pin,
        ...(change.thumbprint ? {session_key_thumbprint: change.thumbprint} : {})})
      created.push({id, body, nonce})
      return new TextEncoder().encode(JSON.stringify({session_id: id, poll_secret: 'cd'.repeat(32), nonce: change.replyNonce ?? nonce, dpop_htu: dpopHtu(endpoint, id),
        platform_audience: platformAudience(endpoint, CHAIN), service_profile: pin}))
    }
    return new TextEncoder().encode(JSON.stringify({status: 'pending', phase: 'awaiting_wallet', binding_preimage: bindings.get(url.slice(`${endpoint}/v1/sessions/`.length))}))
  })
  return {request: vi.fn(), agentRequest, sessionControlRequest: vi.fn()} as unknown as SessionAgentTransport
}

let delivery: () => Response
const grant = {token: {request_hash: '0x'}, verifierProofs: [{verifier_index: 1, operator: 'aa', pubkey: 'bb', proof: []}], evidenceCt: 'sealed'}

function harness() {
  const chain = {addresses: {ServiceRegistry: profile.approval.registry}, client: {getChainId: vi.fn(async () => CHAIN)},
    readers: {serviceRegistry: {getService: vi.fn(async () => ({...record}))}}} as unknown as TasraChainClient
  const client = createRegisteredAgentClient(chain, {profiles: [profile], transport: agentTransport()})
  const proof = vi.fn(async (args: {nonce?: string}) => `proof-${args.nonce}`)
  const credential = vi.fn(async () => ({accessToken: 'token-1', signer: {proof}}))
  const oauthFetch = vi.fn(async () => delivery())
  const drawReader = vi.fn(async (s: `0x${string}`, epoch: bigint) => trustFor(s, Number(epoch)))
  const onRequestId = vi.fn()
  const signTypedData = vi.fn(async () => h(0x11, 65))
  const authorize = registeredOauthAuthorization({client, signer: {address: h(0x99, 20), signTypedData} as never, drawReader, credential, onRequestId,
    oauthFetch: () => oauthFetch as unknown as typeof fetch})
  const request = {chainId: CHAIN, keyRegistry: h(0x21, 20), slotId: slot, action: 'sign' as const, message, description: 'Treasury payout #42'}
  return {authorize, request, credential, proof, oauthFetch, drawReader, onRequestId, signTypedData}
}

beforeEach(() => {
  vi.clearAllMocks()
  created.length = 0; bindings.clear(); change = {}
  vi.mocked(authenticateApprovedService).mockResolvedValue({record: {...record}, manifest: {capabilities: ['oid4vp']}} as never)
  delivery = () => new Response(JSON.stringify({status: 'accepted'}), {status: 200, headers: {'content-type': 'application/json'}})
  awaitRegisteredVerifierAgentResult.mockResolvedValue(grant)
})

function expectNothingPresented(f: ReturnType<typeof harness>) {
  expect(f.credential).not.toHaveBeenCalled()
  expect(f.proof).not.toHaveBeenCalled()
  expect(f.oauthFetch).not.toHaveBeenCalled()
  expect(awaitRegisteredVerifierAgentResult).not.toHaveBeenCalled()
}

describe('registeredOauthAuthorization: a checked one-shot OAuth authorization', () => {
  it('returns the token wire after checking the session, presenting with the verified nonce only', async () => {
    const f = harness()
    expect(await f.authorize(f.request)).toEqual(grant)
    const {id, body, nonce} = created[0]!
    const expectedHash = requestHash(CHAIN, hexToBytes(slot), 'sign', sha256(message))
    expect(body).toMatchObject({kind: 'oauth', operation: {chain_id: CHAIN, slot_id: slot, action: 'sign', description: 'Treasury payout #42'}})
    expect(body).not.toHaveProperty('session_grant')
    // The request id is reported before the creator signs.
    expect(f.onRequestId).toHaveBeenCalledWith(bytesToHex(expectedHash))
    expect(f.onRequestId.mock.invocationCallOrder[0]!).toBeLessThan(f.signTypedData.mock.invocationCallOrder[0]!)
    expect(f.drawReader).toHaveBeenCalledWith(slot, BigInt(EPOCH), undefined)
    expect(f.drawReader.mock.invocationCallOrder[0]!).toBeLessThan(f.credential.mock.invocationCallOrder[0]!)
    expect((f.credential.mock.calls[0] as unknown[])[0]).toEqual({platformAudience: `${endpoint}/authz/${CHAIN}`, dpopHtu: `${endpoint}/v1/sessions/${id}/oauth-response`, nonce})
    expect(f.proof).toHaveBeenCalledWith({htm: 'POST', htu: `${endpoint}/v1/sessions/${id}/oauth-response`, nonce, accessToken: 'token-1'})
    expect((f.oauthFetch.mock.calls[0] as unknown[])[1]).toMatchObject({method: 'POST', redirect: 'error', credentials: 'omit'})
    const [session] = awaitRegisteredVerifierAgentResult.mock.calls[0] as [{requestHash: Uint8Array; sessionId: string}]
    expect(session.sessionId).toBe(id)
    expect(bytesToHex(session.requestHash)).toBe(bytesToHex(expectedHash))
  })

  it('REGRESSION (token redirect): refuses an agent whose nonce is derived for ANOTHER operation\'s request hash, before any credential, proof or POST', async () => {
    // The agent keeps this operation in the preimage but derives the nonce (reply and preimage)
    // from another session's request hash: a proof over that nonce would authorize the other operation.
    change = {nonceRequestHash: otherRequestHash}
    const f = harness()
    await expect(f.authorize(f.request)).rejects.toThrow(/nonce does not bind the opened operation/)
    expectNothingPresented(f)
    // The same redirect, with the preimage naming the other operation too.
    change = {nonceRequestHash: otherRequestHash, operation: op => ({...op, payload_digest: bytesToHex(sha256(new TextEncoder().encode('pay 4200 to mallory')))})}
    await expect(f.authorize(f.request)).rejects.toThrow(/operation differs from the creator authorization/)
    expectNothingPresented(f)
  })

  it.each([
    ['a creation nonce other than the one derived locally', {replyNonce: 'A'.repeat(43)}, /OAuth session nonce does not bind/],
    ['a preimage nonce derived for another operation (the creation nonce is this one\'s)', {bindingNonce: vpNonceBound(otherRequestHash, new Uint8Array(32).fill(9),
      {epoch: EPOCH, snapshotRoot: hexToBytes(root), registrySize: 7, committee: 3, quorum: 2, operationExp: Math.floor(Date.now() / 1000) + 600})}, /OAuth session nonce does not bind/],
    ['a draw seed that is not the beacon\'s', {seed: new Uint8Array(32).fill(0x66)}, /differs from the draw anchored on chain/],
    ['a session key the one-shot request never named', {thumbprint: h(0x44)}, /names another session key/],
  ] as const)('refuses %s before any credential, proof or POST', async (_name, agentChange, pattern) => {
    change = agentChange
    const f = harness()
    await expect(f.authorize(f.request)).rejects.toThrow(pattern)
    expectNothingPresented(f)
  })

  it('refuses a draw the chain does not admit before any credential', async () => {
    const f = harness()
    f.drawReader.mockRejectedValueOnce(new Error('draw epoch 42 is not the beacon\'s latest or previous epoch (50)'))
    await expect(f.authorize(f.request)).rejects.toThrow(/latest or previous/)
    expectNothingPresented(f)
  })

  it('refuses a nonce challenge instead of minting a second proof', async () => {
    delivery = () => new Response('{}', {status: 401, headers: {'dpop-nonce': 'other', 'www-authenticate': 'DPoP error="use_dpop_nonce"'}})
    const f = harness()
    const error = await f.authorize(f.request).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VerifierAgentSessionError)
    expect(error).toMatchObject({kind: 'protocol'})
    expect(f.proof).toHaveBeenCalledTimes(1)
    expect(f.oauthFetch).toHaveBeenCalledTimes(1)
    expect(awaitRegisteredVerifierAgentResult).not.toHaveBeenCalled()
  })

  it('refuses a result without verifier membership proofs', async () => {
    awaitRegisteredVerifierAgentResult.mockResolvedValue({...grant, verifierProofs: []})
    const f = harness()
    await expect(f.authorize(f.request)).rejects.toThrow(/membership proofs/)
  })
})
