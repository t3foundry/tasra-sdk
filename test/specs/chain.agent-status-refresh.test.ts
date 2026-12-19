// A status refresh through the agent relay names no destination and no secret. It takes the
// authenticated agent session, and only the object the SDK itself opened or restored: the proof
// and the poll secret go to the provider that session was authenticated at, after the same check
// of the live registration a poll makes.
import {readFileSync} from 'node:fs'
import {createServer, type Server} from 'node:https'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {ed25519} from '@noble/curves/ed25519'
import type {Address, Hex} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import {createRegisteredAgentClient, type AgentTransport, type ApprovedAgentProfile} from '../../src/chain/registeredAgent.js'
import {openRegisteredOauthSession, openRegisteredVerifierAgentSession} from '../../src/chain/registeredOperation.js'
import {authenticateApprovedService} from '../../src/chain/serviceIdentity.js'
import {createNodeAgentTransport} from '../../src/chain/node.js'
import type {ServiceRecord} from '../../src/chain/services.js'
import type {TasraChainClient} from '../../src/chain/client.js'
import {dpopHtu, platformAudience} from '../../src/committee/oauth.js'
import {assembleCompoundToken, compoundTokenHash, statusAttestationHash, type CompoundTokenPayload} from '../../src/committee/token.js'
import {refreshStatusViaAgentTransport, type RefreshStatusViaAgentTransportOptions, type StatusRefreshProofWire, type StatusRefreshTransport} from '../../src/committee/status-refresh.js'
import {StatusRefreshError} from '../../src/errors.js'
import type {CreateSessionParams} from '../../src/verifier-agent/index.js'
import {collectGarbage} from '../support/collectGarbage.js'

vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url))
const servers: Server[] = []
async function serve(handler: Parameters<typeof createServer>[1]) {
  const server = createServer({key: fixture('service-test-key.pem'), cert: fixture('service-test-cert.pem')}, handler)
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `https://localhost:${(server.address() as {port: number}).port}`
}
afterEach(async () => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
})
beforeEach(() => { vi.mocked(authenticateApprovedService).mockReset() })

const address = (s: string) => `0x${s.repeat(20)}` as Address
const hash = (s: string) => `0x${s.repeat(32)}` as Hex
const encoded = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const bytes = (n: number, v: number) => new Uint8Array(n).fill(v)
const hex = (b: Uint8Array) => '0x' + Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('')
const key = (i: number) => bytes(32, 0x40 + i)
const now = () => Math.floor(Date.now() / 1000)
const params: CreateSessionParams = {operation: {chain_id: 31337, slot_id: hash('11'), action: 'sign', payload_digest: hash('22'), description: 'Sign', exp: 1900000000}, operationSig: 'signature', messageHex: 'aabb'}
const operation = () => ({chainId: 31337, keyRegistry: address('12'), slotId: hash('11'), action: 'sign' as const,
  message: new Uint8Array([1, 2, 3]), description: 'Approve this exact message', signer: privateKeyToAccount(hash('01'))})
const proof: StatusRefreshProofWire = {kind: 'holder_key', seq: 1, issued_at: 1_760_000_000, signature: 'aGVhZGVy.cGF5bG9hZA.c2lnbmF0dXJl'}
const REFUSED = 'Status refresh requires the authenticated agent session itself, as the SDK opened or restored it'

/** A 3-verifier grant signed by all three, quorum 2. */
function grant() {
  const t = now()
  const payload: CompoundTokenPayload = {tokenType: 'JWT', seed: bytes(32, 1), epoch: 9, slotId: bytes(32, 2), vpHash: bytes(32, 3), holderHash: bytes(32, 4),
    ruleHash: bytes(32, 5), binding: 1, verifierIndexes: [0, 1, 2], iat: t, exp: t + 600}
  const tokenHash = compoundTokenHash(payload)
  const token = assembleCompoundToken(payload, [0, 1, 2].map(i => ({verifierIndex: i, signature: ed25519.sign(tokenHash, key(i))})), [])
  return {token, tokenHash, set: {registrySize: 3, pubkeys: new Map([0, 1, 2].map(i => [i, ed25519.getPublicKey(key(i))] as const))}, quorum: 2}
}
const attestation = (tokenHash: Uint8Array, index: number, until: number, signer = index) =>
  ({verifier_index: index, status_until: until, signature: hex(ed25519.sign(statusAttestationHash(tokenHash, index, until), key(signer)))})

/** Two approved verifier-agents, their registrations, and an agent that opens wallet and oauth sessions and relays a refresh. */
function world(endpoints: string[] = ['https://one.example/api', 'https://two.example/api']) {
  const profiles: ApprovedAgentProfile[] = endpoints.map((endpoint, i) => ({endpoint, clientId: `decentralized_identifier:did:web:${new URL(endpoint).host.replaceAll(':', '%3A')}`,
    approval: {chainId: 31337, registry: address('11'), serviceId: hash(`3${i}`), serviceType: 1, owner: address(`5${i}`), revision: 1n, manifestHash: hash('66')}}))
  const records: ServiceRecord[] = profiles.map(p => ({owner: p.approval.owner, pendingOwner: address('00'), authKey: address('77'), serviceType: 1, status: 0, revision: 1n,
    manifestHash: p.approval.manifestHash, endpoint: p.endpoint}))
  const getService = vi.fn(async (id: Hex): Promise<ServiceRecord> => ({...records[profiles.findIndex(p => p.approval.serviceId === id)]!}))
  const getChainId = vi.fn(async () => 31337)
  const chain = {addresses: {ServiceRegistry: address('11')}, client: {getChainId, getBlockNumber: vi.fn(async () => 1n)}, readers: {serviceRegistry: {getService}}} as unknown as TasraChainClient
  vi.mocked(authenticateApprovedService).mockImplementation(async (_, approval) =>
    ({record: {...records[profiles.findIndex(p => p.approval.serviceId === approval.serviceId)]!}, manifest: {capabilities: ['oid4vp']}}) as Awaited<ReturnType<typeof authenticateApprovedService>>)
  const pinOf = (i: number) => { const p = profiles[i]!, a = p.approval; return {chainId: a.chainId, registry: a.registry, serviceId: a.serviceId, serviceType: 1, owner: a.owner, revision: '1',
    manifestHash: a.manifestHash, authKey: records[i]!.authKey, endpoint: p.endpoint, clientId: p.clientId} }
  let opened = 0
  const agentRequest = vi.fn<AgentTransport['agentRequest']>(async (url, options) => {
    const i = profiles.findIndex(p => url.startsWith(`${p.endpoint}/`)), p = profiles[i]!
    if (!options.body) return encoded({status: 'pending', phase: 'awaiting_wallet', binding_preimage: {service_profile: pinOf(i)}})
    // Every session has its own id and its own poll secret.
    const id = (++opened).toString(16).padStart(2, '0').repeat(32), secret = (0xa0 + opened).toString(16).repeat(32), request = `${p.endpoint}/v1/request/${id}`
    return encoded((JSON.parse(new TextDecoder().decode(options.body)) as {kind?: string}).kind === 'oauth'
      ? {session_id: id, poll_secret: secret, nonce: 'A'.repeat(43), dpop_htu: dpopHtu(p.endpoint, id), platform_audience: platformAudience(p.endpoint, 31337), service_profile: pinOf(i)}
      : {session_id: id, poll_secret: secret, request_uri: request, qr_payload: `openid4vp://?client_id=${encodeURIComponent(p.clientId)}&request_uri=${encodeURIComponent(request)}`, service_profile: pinOf(i)})
  })
  const agent: AgentTransport = {request: vi.fn(), agentRequest}
  const g = grant(), until = now() + 30
  const answer = () => JSON.stringify({token_hash: hex(g.tokenHash), status_attestations: [attestation(g.tokenHash, 0, until), attestation(g.tokenHash, 2, until)]})
  /** The guarded transport of the refresh: the relay answers two fresh attestations. */
  const statusRefreshRequest = vi.fn<StatusRefreshTransport['statusRefreshRequest']>(async () => ({status: 200, body: answer()}))
  const client = createRegisteredAgentClient(chain, {profiles, transport: agent})
  const refresh = (session: unknown, extra: Partial<RefreshStatusViaAgentTransportOptions> = {}) =>
    refreshStatusViaAgentTransport({...g, transport: {statusRefreshRequest}, session: session as RefreshStatusViaAgentTransportOptions['session'], proof, ...extra})
  return {profiles, records, chain, getService, getChainId, agent, agentRequest, client, g, until, answer, statusRefreshRequest, refresh}
}

describe('a status refresh for an authenticated agent session', () => {
  it('posts the proof to the session\'s own provider with its poll secret, after re-reading the registration, and verifies the answer under the original roster', async () => {
    const w = world(), session = await w.client.createSession(params)
    expect(w.getService).not.toHaveBeenCalled()
    const result = await w.refresh(session)
    expect(result.statusUntil).toBe(w.until)
    expect(result.refreshed).toEqual([0, 2])
    expect(w.statusRefreshRequest).toHaveBeenCalledTimes(1)
    const [url, options] = w.statusRefreshRequest.mock.calls[0]!
    expect(url).toBe(`https://one.example/api/v1/sessions/${session.sessionId}/status-refresh`)
    expect(options.bearer).toBe(session.pollSecret)
    expect(options.maxBytes).toBe(65_536)
    expect(JSON.parse(new TextDecoder().decode(options.body))).toEqual({proof})
    expect(options.signal).toBeInstanceOf(AbortSignal)
    // The registration was read once, for this session's provider, before the proof left.
    expect(w.getService.mock.calls).toEqual([[w.profiles[0]!.approval.serviceId]])
    expect(w.getService.mock.invocationCallOrder[0]!).toBeLessThan(w.statusRefreshRequest.mock.invocationCallOrder[0]!)
  })

  it('accepts every session the authenticated flow hands out, each at its own provider with its own secret', async () => {
    const w = world()
    const created = await w.client.createSession(params, {profileIndex: 1})
    const oauth = await w.client.createOauthSession(params)
    const restored = await w.client.restoreSession(created.recovery)
    const bound = await openRegisteredVerifierAgentSession(w.client, operation())
    const boundOauth = await openRegisteredOauthSession(w.client, {...operation(), profileIndex: 1})
    const sessions = [created, oauth, restored, bound, boundOauth]
    expect(new Set(sessions.map(s => s.pollSecret)).size).toBe(4) // the restored session is the created one
    for (const [index, session] of sessions.entries()) {
      w.statusRefreshRequest.mockClear()
      await expect(w.refresh(session), String(index)).resolves.toMatchObject({refreshed: [0, 2]})
      const [url, options] = w.statusRefreshRequest.mock.calls[0]!
      expect(url, String(index)).toBe(`${session.profile.endpoint}/v1/sessions/${session.sessionId}/status-refresh`)
      expect(options.bearer, String(index)).toBe(session.pollSecret)
    }
    expect([created, restored, boundOauth].every(s => s.profile.endpoint === 'https://two.example/api')).toBe(true)
    expect([oauth, bound].every(s => s.profile.endpoint === 'https://one.example/api')).toBe(true)
  })

  it('refuses everything that is not the session object itself, and reads and sends nothing for it', async () => {
    const w = world(), session = await w.client.createSession(params)
    const elsewhere = {...session, profile: {...session.profile, endpoint: 'https://attacker.example'}}
    const lookalikes: [string, unknown][] = [
      ['a copy', {...session}],
      ['a frozen copy with the session\'s own poll', Object.freeze({sessionId: session.sessionId, pollSecret: session.pollSecret, requestUri: session.requestUri, qrPayload: session.qrPayload,
        profile: session.profile, recovery: session.recovery, poll: session.poll})],
      ['the same fields with another endpoint', elsewhere],
      ['an object that inherits from the session', Object.create(session)],
      ['a proxy of the session', new Proxy(session, {})],
      ['the saved recovery', session.recovery],
      ['the session id', session.sessionId],
      ['nothing', undefined],
      ['null', null],
      ['a number', 1],
      // A session opened over a client that is not the SDK's stands for nothing either.
      ['an operation session over a look-alike', await openRegisteredVerifierAgentSession({createSession: async () => elsewhere}, operation())],
      ['an oauth operation session over a look-alike', await openRegisteredOauthSession({createOauthSession: async () => ({...await w.client.createOauthSession(params)})}, operation())],
    ]
    w.getService.mockClear()
    for (const [what, value] of lookalikes) await expect(w.refresh(value), what).rejects.toThrow(REFUSED)
    expect(w.statusRefreshRequest).not.toHaveBeenCalled()
    expect(w.getService).not.toHaveBeenCalled()
    // The object the SDK returned is accepted, also after its look-alikes were refused.
    await expect(w.refresh(session)).resolves.toMatchObject({refreshed: [0, 2]})
  })

  it.each(['owner', 'authKey', 'pendingOwner', 'manifestHash', 'endpoint', 'retired', 'role', 'revision', 'chain', 'registry'] as const)(
    'sends nothing once the provider\'s registration is no longer the one the session was opened under: %s', async change => {
      const w = world(), session = await w.client.createSession(params)
      await expect(w.refresh(session)).resolves.toMatchObject({refreshed: [0, 2]})
      w.statusRefreshRequest.mockClear()
      const record = w.records[0]!
      if (change === 'owner' || change === 'authKey' || change === 'pendingOwner') record[change] = address('99')
      else if (change === 'manifestHash') record.manifestHash = hash('99')
      else if (change === 'endpoint') record.endpoint = 'https://attacker.example'
      else if (change === 'retired') record.status = 2
      else if (change === 'role') record.serviceType = 0
      else if (change === 'revision') record.revision = 0n
      else if (change === 'registry') w.chain.addresses.ServiceRegistry = address('99')
      else w.getChainId.mockResolvedValue(999)
      // The same refusal a poll of the session gives, and no status-refresh error: nothing was asked of the relay.
      const refused = await w.refresh(session).then(() => undefined, (e: Error) => e)
      expect(refused?.message).toBe(change === 'chain' || change === 'registry' ? 'Agent session chain/registry changed' : 'Agent session profile changed; retain the original session for recovery')
      expect(refused).not.toBeInstanceOf(StatusRefreshError)
      await expect(session.poll()).rejects.toThrow(refused!.message)
      expect(w.statusRefreshRequest).not.toHaveBeenCalled()
    })

  it('keeps a draining provider and a later revision of the same registration: a poll accepts them too', async () => {
    const w = world(), session = await w.client.createSession(params)
    w.records[0]!.status = 1; w.records[0]!.revision = 2n
    await expect(w.refresh(session)).resolves.toMatchObject({refreshed: [0, 2]})
    await expect(session.poll()).resolves.toMatchObject({status: 'pending'})
  })

  it('reports a registry read that fails as itself and sends nothing', async () => {
    const w = world(), session = await w.client.createSession(params)
    w.getService.mockRejectedValueOnce(new Error('rpc is down'))
    const failed = await w.refresh(session).then(() => undefined, (e: Error) => e)
    expect(failed?.message).toBe('rpc is down')
    expect(failed).not.toBeInstanceOf(StatusRefreshError)
    expect(w.statusRefreshRequest).not.toHaveBeenCalled()
    // The next refresh reads again.
    await expect(w.refresh(session)).resolves.toMatchObject({refreshed: [0, 2]})
  })

  it('ends with its deadline while the registry read hangs, and does not send when the read answers afterwards', async () => {
    const w = world(), session = await w.client.createSession(params)
    let answer!: (record: ServiceRecord) => void
    w.getService.mockImplementationOnce(() => new Promise<ServiceRecord>(resolve => { answer = resolve }))
    const started = Date.now()
    // On Node 22.12 a collection during the wait used to take the deadline with it.
    setTimeout(collectGarbage, 10)
    await expect(w.refresh(session, {timeoutMs: 40})).rejects.toMatchObject({name: 'StatusRefreshError', code: 'status_refresh_unreachable', message: 'status refresh relay did not answer'})
    expect(Date.now() - started).toBeLessThan(2_000)
    answer({...w.records[0]!})
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(w.statusRefreshRequest).not.toHaveBeenCalled()
  })

  it('ends with its deadline while the relay does not answer: unreachable, with the proof sent once', async () => {
    const w = world(), session = await w.client.createSession(params)
    // A transport that ignores the signal it was given.
    w.statusRefreshRequest.mockImplementationOnce(() => new Promise(() => {}))
    const started = Date.now()
    setTimeout(collectGarbage, 10)
    await expect(w.refresh(session, {timeoutMs: 40})).rejects.toMatchObject({name: 'StatusRefreshError', code: 'status_refresh_unreachable'})
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(w.statusRefreshRequest).toHaveBeenCalledTimes(1)
  })

  it('ends with the caller\'s own reason when the caller gives up, before anything is read and while the registry read hangs', async () => {
    const w = world(), session = await w.client.createSession(params), reason = new Error('the caller left')
    const before = new AbortController()
    before.abort(reason)
    await expect(w.refresh(session, {signal: before.signal})).rejects.toBe(reason)
    expect(w.getChainId).not.toHaveBeenCalled()
    expect(w.getService).not.toHaveBeenCalled()
    const during = new AbortController()
    w.getService.mockImplementationOnce(() => new Promise<ServiceRecord>(() => {}))
    const pending = w.refresh(session, {signal: during.signal})
    setTimeout(() => during.abort(reason), 20)
    await expect(pending).rejects.toBe(reason)
    // And while the relay is asked: its failure is not reported in place of the caller's reason.
    const sending = new AbortController()
    w.statusRefreshRequest.mockImplementationOnce(async () => { sending.abort(reason); throw new Error('socket closed') })
    await expect(w.refresh(session, {signal: sending.signal})).rejects.toBe(reason)
    expect(w.statusRefreshRequest).toHaveBeenCalledTimes(1)
  })

  it('refuses an attestation the original roster did not sign', async () => {
    const w = world(), session = await w.client.createSession(params)
    // Index 0's attestation signed by index 1's key: the agent is not trusted.
    w.statusRefreshRequest.mockResolvedValueOnce({status: 200,
      body: JSON.stringify({token_hash: hex(w.g.tokenHash), status_attestations: [attestation(w.g.tokenHash, 0, w.until, 1), attestation(w.g.tokenHash, 2, w.until, 1)]})})
    await expect(w.refresh(session)).rejects.toBeInstanceOf(StatusRefreshError)
  })

  it('turns a typed refusal into its code and a refused transport request into unreachable', async () => {
    const w = world(), session = await w.client.createSession(params)
    w.statusRefreshRequest.mockResolvedValueOnce({status: 409, body: '{"error":"status_refresh_context_changed"}'})
    await expect(w.refresh(session)).rejects.toMatchObject({code: 'status_refresh_context_changed', httpStatus: 409})
    const lost = new Error('Service HTTP status, content type or encoding refused (HTTP 500, application/json)')
    w.statusRefreshRequest.mockRejectedValueOnce(lost)
    await expect(w.refresh(session)).rejects.toMatchObject({name: 'StatusRefreshError', code: 'status_refresh_unreachable', message: 'status refresh relay did not answer', cause: lost})
    // A transport that throws before it returns a promise ends the same way.
    w.statusRefreshRequest.mockImplementationOnce(() => { throw lost })
    await expect(w.refresh(session)).rejects.toMatchObject({name: 'StatusRefreshError', code: 'status_refresh_unreachable', cause: lost})
  })

  it('refuses a reply that is not a bounded HTTP answer, however valid its content', async () => {
    const w = world(), session = await w.client.createSession(params), answer = w.answer()
    const refresh = (reply: unknown) => { w.statusRefreshRequest.mockResolvedValueOnce(reply as never); return w.refresh(session) }
    // The answer itself is good, as text and as bytes, up to the bound of 65536.
    await expect(refresh({status: 200, body: answer})).resolves.toMatchObject({statusUntil: w.until})
    await expect(refresh({status: 200, body: answer + ' '.repeat(65_536 - answer.length)})).resolves.toMatchObject({statusUntil: w.until})
    await expect(refresh({status: 200, body: new TextEncoder().encode(answer + ' '.repeat(65_536 - answer.length))})).resolves.toMatchObject({statusUntil: w.until})
    // One byte more, from a transport that did not bound it: refused unread.
    const bad: unknown[] = [{status: 200, body: answer + ' '.repeat(65_537 - answer.length)}, {status: 200, body: new TextEncoder().encode(answer + ' '.repeat(65_537 - answer.length))},
      undefined, null, {status: '200', body: answer}, {status: 200.5, body: answer}, {body: answer}, {status: 200}, {status: 200, body: {length: 10}}, {status: 200, body: [answer]}]
    for (const [index, reply] of bad.entries()) {
      await expect(refresh(reply), `case ${index}`).rejects.toMatchObject({name: 'StatusRefreshError', code: 'status_refresh_invalid_response', message: 'status refresh relay reply is not a bounded HTTP answer'})
    }
  })

  it('refuses a missing transport, a limit outside its range and a malformed proof, each on its own, before anything is read or sent', async () => {
    const w = world(), session = await w.client.createSession(params)
    await expect(w.refresh(session, {transport: {} as StatusRefreshTransport})).rejects.toThrow('Status refresh requires a guarded agent transport')
    await expect(w.refresh(session, {transport: undefined as never})).rejects.toThrow('Status refresh requires a guarded agent transport')
    for (const timeoutMs of [1.5, 0, 120_001]) await expect(w.refresh(session, {timeoutMs}), String(timeoutMs)).rejects.toThrow('Invalid status refresh timeout')
    for (const bad of [{...proof, seq: 0}, {...proof, signature: ''}, {...proof, kind: 'other'}, null]) {
      await expect(w.refresh(session, {proof: bad as never}), JSON.stringify(bad)).rejects.toThrow('Invalid status refresh proof')
    }
    expect(w.getService).not.toHaveBeenCalled()
    expect(w.statusRefreshRequest).not.toHaveBeenCalled()
    // The limits themselves are accepted.
    await expect(w.refresh(session, {timeoutMs: 120_000})).resolves.toMatchObject({refreshed: [0, 2]})
  })

  it('reaches a real TLS agent through the Node transport end to end, at the endpoint the session was opened at', async () => {
    const g = grant(), until = now() + 30
    const seen: {method?: string; url?: string; authorization?: string}[] = []
    const endpoint = await serve((req, res) => { req.resume()
      seen.push({method: req.method, url: req.url, authorization: req.headers.authorization})
      res.writeHead(200, {'content-type': 'application/json'})
      res.end(JSON.stringify({token_hash: hex(g.tokenHash), status_attestations: [attestation(g.tokenHash, 1, until), attestation(g.tokenHash, 2, until)]})) })
    const w = world([endpoint]), session = await w.client.createSession(params)
    const transport = createNodeAgentTransport({allowedPrivateHosts: ['localhost'], ca: fixture('service-test-ca.pem')})
    const result = await refreshStatusViaAgentTransport({...g, transport, session, proof})
    expect(result.refreshed).toEqual([1, 2])
    expect(result.statusAttestations.map(a => a.status_until)).toEqual([until, until])
    expect(seen).toEqual([{method: 'POST', url: `/v1/sessions/${session.sessionId}/status-refresh`, authorization: `Bearer ${session.pollSecret}`}])
  })
})
