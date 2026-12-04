// The hosted StatusList2021 service. The issuer's signature IS the authentication: there are no
// accounts. A list is stored at /v1/lists/<issuerKey>/<name> only when it verifies under the
// issuer DID (did:jwk / did:key, resolved offline), names exactly that public URL, passes every
// rule the network verifier applies, and is strictly newer (`iat`) than the stored version - so
// the host can never serve what verifiers would refuse, nor roll a revocation back.
import {createServer, type IncomingMessage, type Server, type ServerResponse} from 'node:http'
import {isIP} from 'node:net'
import {decodeJson, decodeStatusList, statusListIssuerKey, verifyStatusListCredential, STATUS_LIST_MEDIA_TYPE} from '@t3foundry/tasra-sdk/oid4vp'
import type {StatusHostConfig} from './config.ts'
import {ListStore} from './store.ts'

const ROUTE = /^\/v1\/lists\/([0-9a-f]{32})\/([a-z0-9][a-z0-9-]{0,63})$/
const MAX_TRACKED_CLIENTS = 50_000
const MAX_DECODED_LIST_BYTES = 1024 * 1024

class Refusal extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

/** Fixed-window counters per client, bounded in memory. */
class Counter {
  readonly #entries = new Map<string, {window: number; count: number}>()
  readonly limit: number
  readonly windowMs: number
  constructor(limit: number, windowMs: number) { this.limit = limit; this.windowMs = windowMs }
  /** Whether `key` may spend one more unit now. Does not spend it. */
  allows(key: string, nowMs: number): boolean {
    const entry = this.#entries.get(key), window = Math.floor(nowMs / this.windowMs)
    return !entry || entry.window !== window || entry.count < this.limit
  }
  /** Spend one unit for `key`. */
  spend(key: string, nowMs: number): void {
    const window = Math.floor(nowMs / this.windowMs), entry = this.#entries.get(key)
    if (entry && entry.window === window) { entry.count++; return }
    if (this.#entries.size >= MAX_TRACKED_CLIENTS) {
      for (const [k, v] of this.#entries) if (v.window !== window) this.#entries.delete(k)
      // Still full of current-window clients: refuse to grow; the oldest entry makes room.
      if (this.#entries.size >= MAX_TRACKED_CLIENTS) this.#entries.delete(this.#entries.keys().next().value!)
    }
    this.#entries.set(key, {window, count: 1})
  }
  /** Spend one unit, or refuse with 429. */
  take(key: string, nowMs: number, what: string): void {
    if (!this.allows(key, nowMs)) throw new Refusal(429, `Too many ${what}; retry later`)
    this.spend(key, nowMs)
  }
}

/** A running status host. */
export interface StatusHost {
  /** The Node HTTP server (not yet listening). */
  server: Server
  /** The request handler, for tests. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>
}

function send(res: ServerResponse, status: number, body: string, type = 'application/json', cache = 'no-store') {
  res.writeHead(status, {'content-type': type, 'cache-control': cache, 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(body)})
  res.end(body)
}

async function readBody(req: IncomingMessage, max: number): Promise<string> {
  const declared = req.headers['content-length']
  if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > max)) throw new Refusal(413, `Body exceeds ${max} bytes`)
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    length += chunk.length
    if (length > max) throw new Refusal(413, `Body exceeds ${max} bytes`)
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes) } catch { throw new Refusal(400, 'Body must be UTF-8') }
}

/**
 * Create the status host.
 * @param config Validated configuration.
 * @param options Clock override for tests.
 * @returns Server and handler; call `server.listen` to serve.
 */
export async function createStatusHost(config: StatusHostConfig, options: {now?: () => number} = {}): Promise<StatusHost> {
  const store = new ListStore(config.dataDir)
  await store.init()
  const now = options.now ?? Date.now
  const puts = new Counter(config.putsPerMinute, 60_000), gets = new Counter(config.getsPerMinute, 60_000)
  const newIssuers = new Counter(config.newIssuersPerIpPerDay, 86_400_000)
  // Every write is serialized: the stored-version comparison and the list caps are then exact.
  let writes: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const run = writes.then(work, work)
    writes = run.catch(() => undefined)
    return run
  }

  const client = (req: IncomingMessage) => {
    if (config.trustProxy) {
      const real = req.headers['x-real-ip']
      if (typeof real === 'string' && isIP(real.trim())) return real.trim()
    }
    return req.socket.remoteAddress ?? 'unknown'
  }

  async function put(req: IncomingMessage, res: ServerResponse, issuerKey: string, name: string, ip: string) {
    puts.take(ip, now(), 'uploads')
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
    if (type !== STATUS_LIST_MEDIA_TYPE) throw new Refusal(415, `Content-Type must be ${STATUS_LIST_MEDIA_TYPE}`)
    const jwt = (await readBody(req, config.maxBodyBytes)).replace(/\n$/, '')
    const url = `${config.publicUrl}/v1/lists/${issuerKey}/${name}`
    const nowSecs = Math.floor(now() / 1000)
    let verified
    try { verified = verifyStatusListCredential(jwt, {url, nowSecs, maxValiditySecs: config.maxValiditySecs}) }
    catch (error) { throw new Refusal(400, (error as Error).message) }
    if (statusListIssuerKey(verified.issuer) !== issuerKey) throw new Refusal(403, 'The list is signed by a different issuer than this path names')
    try { await decodeStatusList(verified.encodedList, MAX_DECODED_LIST_BYTES) }
    catch (error) { throw new Refusal(400, (error as Error).message) }
    const {status, body} = await exclusive(async () => {
      const stored = await store.get(issuerKey, name)
      if (stored?.jwt === jwt) return {status: 200, body: {url, issuedAt: verified.issuedAt, expiresAt: verified.expiresAt, unchanged: true}}
      if (stored) {
        const previous = decodeJson<{iss?: unknown; iat?: unknown}>(stored.jwt.split('.')[1]!)
        if (previous.iss !== verified.issuer) throw new Refusal(409, 'A different issuer owns this list')
        if (typeof previous.iat !== 'number' || verified.issuedAt <= previous.iat) {
          throw new Refusal(409, `iat must be later than the stored list's (${String(previous.iat)})`)
        }
      } else {
        if (store.count >= config.maxLists) throw new Refusal(507, 'The status host is full')
        const held = store.listsOf(issuerKey)
        if (held >= config.maxListsPerIssuer) throw new Refusal(403, `An issuer may store at most ${config.maxListsPerIssuer} lists`)
        if (held === 0 && !newIssuers.allows(ip, now())) throw new Refusal(429, 'Too many new issuers from this address today')
        if (held === 0) newIssuers.spend(ip, now())
      }
      await store.put(issuerKey, name, jwt, {issuer: verified.issuer, url, issuedAt: verified.issuedAt, expiresAt: verified.expiresAt, storedAt: nowSecs}, !stored)
      return {status: stored ? 200 : 201, body: {url, issuedAt: verified.issuedAt, expiresAt: verified.expiresAt}}
    })
    send(res, status, JSON.stringify(body))
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    try {
      const path = req.url ?? ''
      if (path === '/healthz') {
        if (req.method !== 'GET') throw new Refusal(405, 'Method not allowed')
        return send(res, 200, JSON.stringify({ok: true, lists: store.count}))
      }
      const match = ROUTE.exec(path)
      if (!match) throw new Refusal(404, 'Not found')
      const [, issuerKey, name] = match as unknown as [string, string, string]
      const ip = client(req)
      if (req.method === 'GET') {
        gets.take(ip, now(), 'requests')
        const stored = await store.get(issuerKey, name)
        if (!stored) throw new Refusal(404, 'No such list')
        return send(res, 200, stored.jwt, STATUS_LIST_MEDIA_TYPE, 'public, max-age=10')
      }
      if (req.method === 'PUT') return await put(req, res, issuerKey, name, ip)
      res.setHeader('allow', 'GET, PUT')
      throw new Refusal(405, 'Method not allowed')
    } catch (error) {
      const refusal = error instanceof Refusal ? error : new Refusal(500, 'Internal error')
      if (!(error instanceof Refusal)) console.error('status-host: request failed', error instanceof Error ? error.message : String(error))
      if (!res.headersSent) send(res, refusal.status, JSON.stringify({error: refusal.message}))
      else res.destroy()
      // A refused upload is not read further; close rather than drain an oversized body.
      if (refusal.status === 413) req.destroy()
    }
  }

  const server = createServer((req, res) => { void handle(req, res) })
  server.requestTimeout = 15_000
  server.headersTimeout = 10_000
  return {server, handle}
}
