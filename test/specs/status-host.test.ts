// The hosted status-list service (services/status-host) over real HTTP on loopback.
import {afterEach, describe, expect, it} from 'vitest'
import {mkdtempSync, readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {AddressInfo} from 'node:net'
import {gzipSync} from 'node:zlib'
import {spawn} from 'node:child_process'
import {createIdentity, type TasraIdentity} from '../../src/app/identity.js'
import {openStatusList} from '../../src/app/status-lists.js'
import {hostedStatusListUrl, signStatusListCredential, statusListCredentialClaims} from '../../src/oid4vp/status-list.js'
import {signCompactJws} from '../../src/oid4vp/jose.js'
import {loadConfig, type StatusHostConfig} from '../../services/status-host/src/config.ts'
import {createStatusHost} from '../../services/status-host/src/server.ts'

const PUBLIC = 'https://status.example'
const stops: (() => Promise<void>)[] = []
afterEach(async () => { for (const stop of stops.splice(0)) await stop() })

async function start(overrides: Partial<StatusHostConfig> = {}, clock = {ms: Date.now()}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'sdk-status-host-'))
  const config = {...loadConfig({STATUS_HOST_PUBLIC_URL: PUBLIC, STATUS_HOST_DATA_DIR: dataDir}), ...overrides}
  const host = await createStatusHost(config, {now: () => clock.ms})
  await new Promise<void>(resolve => host.server.listen(0, '127.0.0.1', resolve))
  stops.push(() => new Promise(resolve => host.server.close(() => resolve())))
  const base = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`
  const path = (issuer: TasraIdentity, name: string) => hostedStatusListUrl(PUBLIC, issuer.did, name).slice(PUBLIC.length)
  const put = (p: string, body: string, headers: Record<string, string> = {'content-type': 'application/jwt'}) => fetch(base + p, {method: 'PUT', body, headers})
  const get = (p: string, headers: Record<string, string> = {}) => fetch(base + p, {headers})
  return {base, dataDir, config, path, put, get, clock}
}

async function list(issuer: TasraIdentity, name: string, capacity = 64) {
  return openStatusList({issuer, url: hostedStatusListUrl(PUBLIC, issuer.did, name), capacity})
}

describe('status host', () => {
  it('accepts a valid list and serves exactly what was stored', async () => {
    const h = await start(), issuer = createIdentity(), l = await list(issuer, 'staff')
    await l.allocate(); await l.revoke(0)
    const jwt = await l.sign()
    const created = await h.put(h.path(issuer, 'staff'), jwt + '\n')
    expect(created.status).toBe(201)
    expect(await created.json()).toMatchObject({url: hostedStatusListUrl(PUBLIC, issuer.did, 'staff')})
    const served = await h.get(h.path(issuer, 'staff'))
    expect(served.status).toBe(200)
    expect(served.headers.get('content-type')).toBe('application/jwt')
    expect(served.headers.get('cache-control')).toBe('public, max-age=10')
    expect(await served.text()).toBe(jwt)
    expect((await h.put(h.path(issuer, 'staff'), jwt)).status).toBe(200) // identical bytes: idempotent
    const newer = await l.sign()
    expect((await h.put(h.path(issuer, 'staff'), newer)).status).toBe(200)
    expect(await (await h.get(h.path(issuer, 'staff'))).text()).toBe(newer)
    expect((await h.get('/healthz')).status).toBe(200)
  })
  it('refuses an equal or older iat (no rollback of a revocation)', async () => {
    const h = await start(), issuer = createIdentity(), url = hostedStatusListUrl(PUBLIC, issuer.did, 'staff')
    const now = Math.floor(Date.now() / 1000)
    const at = (iat: number, revoked: number) => signStatusListCredential({issuer: issuer.issuer, url, bits: Uint8Array.of(revoked), issuedAt: iat})
    expect((await h.put(h.path(issuer, 'staff'), await at(now, 0x80))).status).toBe(201)
    const equal = await h.put(h.path(issuer, 'staff'), await at(now, 0x00))
    expect(equal.status).toBe(409)
    expect((await h.put(h.path(issuer, 'staff'), await at(now - 5, 0x00))).status).toBe(409)
    expect((await h.put(h.path(issuer, 'staff'), await at(now + 1, 0x00))).status).toBe(200)
  })
  it('refuses forged, misdirected and malformed lists', async () => {
    const h = await start(), issuer = createIdentity(), other = createIdentity(), now = Math.floor(Date.now() / 1000)
    const url = hostedStatusListUrl(PUBLIC, issuer.did, 'staff'), p = h.path(issuer, 'staff')
    const claims = (patch: (c: Record<string, any>) => void = () => {}) => {
      const c = statusListCredentialClaims({issuer: issuer.did, url, encodedList: gzipSync(Buffer.alloc(8)).toString('base64url'), issuedAt: now, expiresAt: now + 3600}) as Record<string, any>
      patch(c)
      return c
    }
    const signed = (c: Record<string, unknown>, signer = issuer.issuer.signer) => signCompactJws({typ: 'JWT', kid: `${issuer.did}#0`}, c, signer)
    const expectRefused = async (body: string, status: number, path = p) => {
      const response = await h.put(path, body)
      expect(response.status, await response.clone().text()).toBe(status)
      expect(await response.json()).toHaveProperty('error')
    }
    await expectRefused(signed(claims(), other.issuer.signer), 400) // wrong signature
    // Signed by its own issuer, but uploaded under another issuer's path: the URL names that path.
    const otherUrl = hostedStatusListUrl(PUBLIC, other.did, 'staff')
    await expectRefused(signed(claims(c => { c.sub = c.jti = c.vc.id = otherUrl; c.vc.credentialSubject.id = otherUrl + '#list' })), 403, h.path(other, 'staff'))
    await expectRefused(signed(claims(c => { c.vc.id = url + 'x' })), 400) // id != URL
    await expectRefused(signed(claims()), 400, h.path(issuer, 'other')) // URL of another list name
    await expectRefused(signed(claims(c => { c.exp = now - 1 })), 400)
    await expectRefused(signed(claims(c => { c.exp = now + 8 * 86400 })), 400)
    await expectRefused(signed(claims(c => { delete c.iat })), 400)
    await expectRefused(signed(claims(c => { c.vc.credentialSubject.encodedList = 'bm90IGd6aXA' })), 400)
    await expectRefused('x'.repeat(300 * 1024), 413)
    const wrongType = await h.put(p, signed(claims()), {'content-type': 'text/plain'})
    expect(wrongType.status).toBe(415)
    expect((await h.get(p)).status).toBe(404)
    expect(readdirSync(join(h.dataDir, 'lists'))).toEqual([])
  })
  it('refuses bad names, traversal, queries and other methods', async () => {
    const h = await start(), issuer = createIdentity(), p = h.path(issuer, 'staff')
    const dir = p.slice(0, p.lastIndexOf('/') + 1)
    for (const bad of [dir + 'Staff', dir + '-staff', p + '/x', p + '?a=1', dir + '%2e%2e',
      '/v1/lists/../../etc/passwd', '/v1/lists/' + 'g'.repeat(32) + '/staff', dir + 'a'.repeat(65), '/']) {
      expect((await h.get(bad)).status, bad).toBe(404)
    }
    expect((await fetch(h.base + p, {method: 'DELETE'})).status).toBe(405)
    expect((await fetch(h.base + '/healthz', {method: 'POST'})).status).toBe(405)
  })
  it('enforces the per-IP rate, new-issuer, per-issuer and global caps', async () => {
    const h = await start({putsPerMinute: 3, newIssuersPerIpPerDay: 2, maxLists: 4, maxListsPerIssuer: 2, getsPerMinute: 5})
    const a = createIdentity(), b = createIdentity(), c = createIdentity()
    expect((await h.put(h.path(a, 'one'), await (await list(a, 'one')).sign())).status).toBe(201)
    expect((await h.put(h.path(b, 'one'), await (await list(b, 'one')).sign())).status).toBe(201)
    expect((await h.put(h.path(c, 'one'), await (await list(c, 'one')).sign())).status).toBe(429) // third new issuer today
    expect((await h.put(h.path(a, 'two'), await (await list(a, 'two')).sign())).status).toBe(429) // fourth PUT this minute
    h.clock.ms += 61_000
    expect((await h.put(h.path(a, 'two'), await (await list(a, 'two')).sign())).status).toBe(201)
    expect((await h.put(h.path(a, 'three'), await (await list(a, 'three')).sign())).status).toBe(403) // per-issuer cap
    expect((await h.put(h.path(b, 'two'), await (await list(b, 'two')).sign())).status).toBe(201)
    h.clock.ms += 61_000
    expect((await h.put(h.path(b, 'six'), await (await list(b, 'six')).sign())).status).toBe(507) // global cap
    for (let i = 0; i < 5; i++) expect((await h.get(h.path(a, 'one'))).status).toBe(200)
    expect((await h.get(h.path(a, 'one'))).status).toBe(429)
  })
  it('counts the client by X-Real-IP only when the proxy is trusted, and survives a restart', async () => {
    const h = await start({putsPerMinute: 1, trustProxy: true}), a = createIdentity()
    const one = await (await list(a, 'one')).sign()
    expect((await h.put(h.path(a, 'one'), one, {'content-type': 'application/jwt', 'x-real-ip': '203.0.113.1'})).status).toBe(201)
    const l2 = await list(a, 'two')
    expect((await h.put(h.path(a, 'two'), await l2.sign(), {'content-type': 'application/jwt', 'x-real-ip': '203.0.113.2'})).status).toBe(201)
    const again = await createStatusHost({...h.config}, {now: () => h.clock.ms})
    await new Promise<void>(resolve => again.server.listen(0, '127.0.0.1', resolve))
    stops.push(() => new Promise(resolve => again.server.close(() => resolve())))
    const served = await fetch(`http://127.0.0.1:${(again.server.address() as AddressInfo).port}${h.path(a, 'one')}`)
    expect(await served.text()).toBe(one)
  })
  it('starts as shipped: Node runs main.ts directly (strip-only TypeScript, package self-reference)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sdk-status-main-')), port = 20_000 + Math.floor(Math.random() * 20_000)
    // The image ships Node 24, which strips types by default; the SDK's floor (22.12) needs the flag.
    const strip = (process.features as {typescript?: unknown}).typescript ? [] : ['--experimental-strip-types']
    const child = spawn(process.execPath, [...strip, join(import.meta.dirname, '../../services/status-host/src/main.ts')],
      {env: {...process.env, STATUS_HOST_PUBLIC_URL: PUBLIC, STATUS_HOST_DATA_DIR: dataDir, STATUS_HOST_PORT: String(port)}, stdio: ['ignore', 'pipe', 'pipe']})
    try {
      const output = await new Promise<string>((resolve, reject) => {
        let text = ''
        child.stdout.on('data', (chunk: Buffer) => { text += chunk.toString(); if (text.includes('serving')) resolve(text) })
        child.stderr.on('data', (chunk: Buffer) => { text += chunk.toString() })
        child.once('exit', code => reject(new Error(`exited ${code}: ${text}`)))
      })
      expect(output).toContain(`${PUBLIC}/v1/lists/`)
      expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200)
    } finally { child.kill('SIGTERM') }
  })
  it('validates its configuration', () => {
    expect(() => loadConfig({})).toThrow(/PUBLIC_URL/)
    expect(() => loadConfig({STATUS_HOST_PUBLIC_URL: 'http://status.example'})).toThrow(/HTTPS/)
    expect(() => loadConfig({STATUS_HOST_PUBLIC_URL: 'https://status.example/sub'})).toThrow(/without a path/)
    expect(() => loadConfig({STATUS_HOST_PUBLIC_URL: PUBLIC, STATUS_HOST_MAX_BODY_BYTES: '9999999'})).toThrow(/MAX_BODY/)
    expect(() => loadConfig({STATUS_HOST_PUBLIC_URL: PUBLIC, STATUS_HOST_TRUST_PROXY: 'yes'})).toThrow(/TRUST_PROXY/)
    expect(loadConfig({STATUS_HOST_PUBLIC_URL: PUBLIC + '/'})).toMatchObject({publicUrl: PUBLIC, port: 8080, maxBodyBytes: 262144, maxValiditySecs: 604800})
  })
})
