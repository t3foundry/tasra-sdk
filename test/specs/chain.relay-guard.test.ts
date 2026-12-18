// The guarded transports admit exactly three more requests: the relayer's raw route and its
// session-intent route, and the verifier-agent's status-refresh relay (poll secret as bearer, with
// a body). Everything else stays refused, in the shared policy and in both transports. The
// refresh that uses the third route is in chain.agent-status-refresh.test.ts.
import {readFileSync} from 'node:fs'
import {createServer, type Server} from 'node:https'
import {afterEach, describe, expect, it, vi} from 'vitest'
import {acceptsServiceResponse, serviceRequestShape, type ServiceTransportMode} from '../../src/chain/serviceRequestPolicy.js'
import {createNodeAgentTransport, createNodeRelayTransport} from '../../src/chain/node.js'
import {createBrowserAgentTransport, createBrowserRelayTransport} from '../../src/app/browser.js'

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url))
const ca = fixture('service-test-ca.pem')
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

const base = 'https://service.example', session = 'ab'.repeat(32), secret = 'cd'.repeat(32)
const body = new TextEncoder().encode('{"proof":{}}')
const refreshUrl = `${base}/v1/sessions/${session}/status-refresh`
const signal = () => new AbortController().signal
const modes: ServiceTransportMode[] = ['discovery', 'relay', 'agent', 'wallet', 'status', 'session-control', 'status-refresh']

describe('service request policy: the relayer raw and session-intent routes', () => {
  it('admits a raw POST and a session-intent POST in relay mode, with their bounds', () => {
    expect(serviceRequestShape('relay', base + '/v1/relay/raw', {body, maxBytes: 4_096})).toMatchObject({method: 'POST'})
    expect(serviceRequestShape('relay', base + '/v1/relay/voucher-session-intent', {body, maxBytes: 65_536})).toMatchObject({method: 'POST'})
    // A raw reply is a status, bounded like a forward reply; only an intent reply may be 64 KiB.
    expect(() => serviceRequestShape('relay', base + '/v1/relay/raw', {body, maxBytes: 4_097})).toThrow(/bounds/)
    expect(() => serviceRequestShape('relay', base + '/v1/relay/voucher-session-intent', {body, maxBytes: 65_537})).toThrow(/bounds/)
    expect(() => serviceRequestShape('relay', base + '/v1/relay/raw', {body: new Uint8Array(65_537), maxBytes: 4_096})).toThrow(/bounds/)
  })

  it('refuses a reply bound that is fractional, zero or negative, each on its own', () => {
    for (const maxBytes of [1.5, 0, -1]) {
      expect(() => serviceRequestShape('relay', base + '/v1/relay/raw', {body, maxBytes}), String(maxBytes)).toThrow('Invalid service HTTP bounds')
      expect(() => serviceRequestShape('relay', base + '/v1/relay/voucher-session-intent', {body, maxBytes}), String(maxBytes)).toThrow('Invalid service HTTP bounds')
    }
    expect(serviceRequestShape('relay', base + '/v1/relay/raw', {body, maxBytes: 1})).toMatchObject({method: 'POST'})
  })

  it('refuses both routes without a body, with a bearer, or under any other name', () => {
    expect(() => serviceRequestShape('relay', base + '/v1/relay/raw', {maxBytes: 4_096})).toThrow(/path or method/)
    expect(() => serviceRequestShape('relay', base + '/v1/relay/voucher-session-intent', {maxBytes: 4_096})).toThrow(/path or method/)
    expect(() => serviceRequestShape('relay', base + '/v1/relay/raw', {body, maxBytes: 4_096, bearer: secret})).toThrow(/Bearer/)
    for (const path of ['/v1/relay/RAW', '/v1/relay/raw/', '/v1/relay/raw/0x' + 'ab'.repeat(32), '/v1/relay/rawx', '/v1/relay/voucher-session', '/v1/relay/session-intent',
      '/v1/relay/voucher-session-intent/x', '/v1/relay/policy', '/v1/relay/batch', '/v2/relay/raw']) {
      expect(() => serviceRequestShape('relay', base + path, {body, maxBytes: 4_096}), path).toThrow()
      expect(() => serviceRequestShape('relay', base + path, {maxBytes: 4_096}), `GET ${path}`).toThrow()
    }
  })

  it('keeps every other route-checked mode closed to the relay routes', () => {
    // Discovery mode checks the destination and bounds, not the path (as before this change); it accepts a 200 only.
    for (const mode of modes.filter(m => m !== 'relay' && m !== 'discovery')) {
      for (const path of ['/v1/relay/raw', '/v1/relay/voucher-session-intent']) {
        expect(() => serviceRequestShape(mode, base + path, {body, maxBytes: 1_024, ...(mode === 'status-refresh' ? {bearer: secret} : {})}), `${mode} ${path}`).toThrow()
      }
    }
  })
})

describe('service request policy: the status-refresh relay', () => {
  it('admits a POST with the poll secret and a proof body to the session route only', () => {
    const shape = serviceRequestShape('status-refresh', refreshUrl, {body, maxBytes: 65_536, bearer: secret})
    expect(shape.method).toBe('POST')
    expect(shape.headers).toMatchObject({authorization: `Bearer ${secret}`, 'content-type': 'application/json', accept: 'application/json'})
  })

  it('refuses a missing or malformed secret, a missing, empty or oversized body, and any other path', () => {
    const ok = {body, maxBytes: 65_536, bearer: secret}
    expect(() => serviceRequestShape('status-refresh', refreshUrl, {...ok, bearer: undefined})).toThrow(/poll secret/)
    expect(() => serviceRequestShape('status-refresh', refreshUrl, {...ok, bearer: 'cd'.repeat(31)})).toThrow(/poll secret/)
    expect(() => serviceRequestShape('status-refresh', refreshUrl, {...ok, bearer: 'CD'.repeat(32)})).toThrow(/poll secret/)
    expect(() => serviceRequestShape('status-refresh', refreshUrl, {...ok, body: undefined})).toThrow(/body/)
    expect(() => serviceRequestShape('status-refresh', refreshUrl, {...ok, body: new Uint8Array()})).toThrow(/body/)
    expect(() => serviceRequestShape('status-refresh', refreshUrl, {...ok, body: new Uint8Array(4_097)})).toThrow(/bounds/)
    expect(() => serviceRequestShape('status-refresh', refreshUrl, {...ok, maxBytes: 65_537})).toThrow(/bounds/)
    for (const path of [`/v1/sessions/${session}`, `/v1/sessions/${session}/status-refresh/x`, `/v1/sessions/${session.slice(2)}/status-refresh`, `/v1/sessions/${'AB'.repeat(32)}/status-refresh`,
      '/v1/sessions', '/v1/sessions/refresh', '/v1/sessions/revoke', `/v1/sessions/${session}/revoke`, '/v1/committee/status-refresh', `/v1/sessions/${session}/status-refresh?x=1`]) {
      expect(() => serviceRequestShape('status-refresh', base + path, ok), path).toThrow()
    }
  })

  it('never lets another mode carry a bearer with a body, or reach the status-refresh route', () => {
    for (const mode of modes.filter(m => m !== 'status-refresh')) {
      // No other mode sends the secret with a body, to this route or anywhere.
      expect(() => serviceRequestShape(mode, refreshUrl, {body, maxBytes: 1_024, bearer: secret}), mode).toThrow()
      // Discovery mode checks the destination and bounds, not the path (as before this change).
      if (mode !== 'discovery') expect(() => serviceRequestShape(mode, refreshUrl, {body, maxBytes: 1_024}), mode).toThrow()
    }
    // An agent transport still sends the secret on a bodyless poll only.
    expect(() => serviceRequestShape('agent', `${base}/v1/sessions/${session}`, {body, maxBytes: 1_024, bearer: secret})).toThrow(/poll secret/)
    expect(serviceRequestShape('agent', `${base}/v1/sessions/${session}`, {maxBytes: 1_024, bearer: secret}).method).toBe('GET')
  })

  it('exposes exactly the statuses a typed refresh answer travels with', () => {
    const shape = serviceRequestShape('status-refresh', refreshUrl, {body, maxBytes: 65_536, bearer: secret})
    const accepted = [200, 401, 403, 404, 409, 410, 429, 503]
    for (let status = 100; status < 600; status++) {
      expect(acceptsServiceResponse('status-refresh', shape, true, status, 'application/json'), `HTTP ${status}`).toBe(accepted.includes(status))
    }
    // A limiter may answer "not now" as plain text; every other answer must be JSON.
    expect(acceptsServiceResponse('status-refresh', shape, true, 429, 'text/plain')).toBe(true)
    expect(acceptsServiceResponse('status-refresh', shape, true, 503, 'text/plain')).toBe(true)
    expect(acceptsServiceResponse('status-refresh', shape, true, 200, 'text/plain')).toBe(false)
    expect(acceptsServiceResponse('status-refresh', shape, true, 409, 'text/html')).toBe(false)
  })
})

describe('Node guarded transports', () => {
  it('sends the poll secret with the proof to the status-refresh route and reports typed refusals', async () => {
    const seen: {method?: string; url?: string; authorization?: string; body: string}[] = []
    const endpoint = await serve((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        seen.push({method: req.method, url: req.url, authorization: req.headers.authorization, body: Buffer.concat(chunks).toString()})
        res.writeHead(409, {'content-type': 'application/json', 'retry-after': '2'})
        res.end('{"error":"status_refresh_context_changed"}')
      })
    })
    const agent = createNodeAgentTransport({allowedPrivateHosts: ['localhost'], ca})
    const reply = await agent.statusRefreshRequest(`${endpoint}/v1/sessions/${session}/status-refresh`, {body, bearer: secret, maxBytes: 65_536, signal: signal()})
    expect(reply).toMatchObject({status: 409, retryAfterMs: 2000})
    expect(new TextDecoder().decode(reply.body as Uint8Array)).toBe('{"error":"status_refresh_context_changed"}')
    expect(seen).toEqual([{method: 'POST', url: `/v1/sessions/${session}/status-refresh`, authorization: `Bearer ${secret}`, body: '{"proof":{}}'}])
    // The same secret cannot be sent with a body anywhere else, and the route takes no other shape.
    expect(() => agent.statusRefreshRequest(`${endpoint}/v1/sessions/${session}`, {body, bearer: secret, maxBytes: 65_536, signal: signal()})).toThrow(/status refresh path/)
    expect(() => agent.agentRequest(`${endpoint}/v1/sessions/${session}/status-refresh`, {body, bearer: secret, maxBytes: 65_536, signal: signal()})).toThrow(/agent path/)
    expect(() => agent.statusRefreshRequest(`${endpoint}/v1/sessions/${session}/status-refresh`, {body, bearer: 'short', maxBytes: 65_536, signal: signal()})).toThrow(/poll secret/)
    expect(seen).toHaveLength(1)
  })

  it('refuses a status-refresh answer outside the typed statuses', async () => {
    const endpoint = await serve((req, res) => { req.resume(); res.writeHead(500, {'content-type': 'application/json'}); res.end('{"error":"stored grant unusable"}') })
    const agent = createNodeAgentTransport({allowedPrivateHosts: ['localhost'], ca})
    await expect(agent.statusRefreshRequest(`${endpoint}/v1/sessions/${session}/status-refresh`, {body, bearer: secret, maxBytes: 65_536, signal: signal()})).rejects.toThrow(/HTTP 500/)
  })

  it('posts to the raw and session-intent routes and to nothing beside them', async () => {
    const seen: string[] = []
    const endpoint = await serve((req, res) => { req.resume(); seen.push(`${req.method} ${req.url}`)
      res.writeHead(req.url === '/v1/relay/raw' ? 202 : 200, {'content-type': 'application/json'})
      res.end(req.url === '/v1/relay/raw' ? '{"id":"0x00","state":"queued"}' : JSON.stringify({padding: 'x'.repeat(20_000)})) })
    const relay = createNodeRelayTransport({allowedPrivateHosts: ['localhost'], ca})
    expect((await relay.relayExchange!(endpoint + '/v1/relay/raw', {body, maxBytes: 4_096, signal: signal()})).status).toBe(202)
    // A session intent is as large as a voucher intent; a raw reply is not.
    expect((await relay.relayRequest(endpoint + '/v1/relay/voucher-session-intent', {body, maxBytes: 65_536, signal: signal()})).length).toBeGreaterThan(20_000)
    expect(() => relay.relayRequest(endpoint + '/v1/relay/raw', {body, maxBytes: 65_536, signal: signal()})).toThrow(/bounds/)
    expect(() => relay.relayRequest(endpoint + '/v1/relay/raw', {maxBytes: 4_096, signal: signal()})).toThrow(/path or method/)
    expect(() => relay.relayRequest(endpoint + '/v1/relay/admin', {body, maxBytes: 4_096, signal: signal()})).toThrow(/path or method/)
    expect(seen).toEqual(['POST /v1/relay/raw', 'POST /v1/relay/voucher-session-intent'])
  })
})

describe('browser guarded transports', () => {
  it('sends the poll secret with the proof to the status-refresh route only', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"error":"status_refresh_rate_limited"}', {status: 429, headers: {'content-type': 'application/json', 'retry-after': '11'}}))
    const agent = createBrowserAgentTransport({fetch: fetch as unknown as typeof globalThis.fetch})
    const reply = await agent.statusRefreshRequest(refreshUrl, {body, bearer: secret, maxBytes: 65_536, signal: signal()})
    expect(reply).toMatchObject({status: 429, retryAfterMs: 11_000})
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe(refreshUrl)
    expect(init).toMatchObject({method: 'POST', redirect: 'error', credentials: 'omit'})
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${secret}`)
    expect(new TextDecoder().decode(init.body as Uint8Array)).toBe('{"proof":{}}')
    await expect(agent.statusRefreshRequest(`${base}/v1/sessions/${session}`, {body, bearer: secret, maxBytes: 65_536, signal: signal()})).rejects.toThrow(/status refresh path/)
    await expect(agent.agentRequest(refreshUrl, {body, bearer: secret, maxBytes: 65_536, signal: signal()})).rejects.toThrow(/agent path/)
    const refused = createBrowserAgentTransport({fetch: (async () => new Response('{}', {status: 422, headers: {'content-type': 'application/json'}})) as typeof globalThis.fetch})
    await expect(refused.statusRefreshRequest(refreshUrl, {body, bearer: secret, maxBytes: 65_536, signal: signal()})).rejects.toThrow(/HTTP 422/)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('posts to the raw and session-intent routes and to nothing beside them', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"state":"queued"}', {status: 202, headers: {'content-type': 'application/json'}}))
    const relay = createBrowserRelayTransport({fetch: fetch as unknown as typeof globalThis.fetch})
    expect((await relay.relayExchange!(base + '/v1/relay/raw', {body, maxBytes: 4_096, signal: signal()})).status).toBe(202)
    await expect(relay.relayRequest(base + '/v1/relay/voucher-session-intent', {body, maxBytes: 65_536, signal: signal()})).resolves.toBeInstanceOf(Uint8Array)
    await expect(relay.relayRequest(base + '/v1/relay/raw', {maxBytes: 4_096, signal: signal()})).rejects.toThrow(/path or method/)
    await expect(relay.relayRequest(base + '/v1/relay/voucher-session-intent', {body, maxBytes: 65_536, bearer: secret} as never)).rejects.toThrow()
    expect(fetch.mock.calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([`POST ${base}/v1/relay/raw`, `POST ${base}/v1/relay/voucher-session-intent`])
  })
})
