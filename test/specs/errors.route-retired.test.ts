// A legacy route a keeper may not serve: the bearer metering read.
//
// `GET /v1/metering/:id` is mounted only while the keeper's operator keeps `metering_bearer_route`
// on (keykeeper-node api/router.rs); otherwise the framework answers an empty-bodied 404. That
// answer must reach the caller as a typed RouteRetiredError naming the signed replacement, not as
// a generic HTTP failure. A handler 404 with a body, and every other answer, keeps its previous
// classification.
import {afterEach, describe, expect, it, vi} from 'vitest'
import {
  AuthDeniedError,
  RouteRetiredError,
  TasraHttpError,
  isAuthDenied,
  isRetryable,
  isRouteRetired,
} from '../../src/index.js'
import {nodeApi} from '../../src/chain/offchain.js'

const SLOT = '0x' + 'cd'.repeat(32)
const NODE = 'https://keeper.example'

afterEach(() => vi.unstubAllGlobals())

function answer(status: number, body: string | null) {
  const fetcher = vi.fn(() => Promise.resolve(new Response(body, {status})))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}
async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try { await run() } catch (e) { return e }
  throw new Error('expected a rejection')
}

describe('keeper: bearer metering read', () => {
  it('GET /v1/metering/:id unrouted (metering_bearer_route off) names the signed route', async () => {
    const fetcher = answer(404, null)
    const e = await thrown(() => nodeApi.metering(NODE, SLOT, {jwt: 'j'}))
    expect(e).toBeInstanceOf(RouteRetiredError)
    const r = e as RouteRetiredError
    expect(r.route).toBe('GET /v1/metering/:id')
    expect(r.replacement).toMatch(/\/v1\/metering\/:id\/signed/)
    expect(r.status).toBe(404)
    expect(r.code).toBe('route-retired')
    expect(r.url).toBe(`${NODE}/v1/metering/${SLOT}`)
    expect(r.message).toContain('GET /v1/metering/:id')
    expect(r.message).toContain('retired')
    expect(r.message).toMatch(/\/v1\/metering\/:id\/signed/)
    expect(isRouteRetired(e)).toBe(true)
    // Re-claiming a credential cannot bring a retired route back, and neither can a retry.
    expect(isAuthDenied(e)).toBe(false)
    expect(e).not.toBeInstanceOf(AuthDeniedError)
    expect(isRetryable(e)).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(1) // Not pre-empted client-side.
  })

  it('a handler 404 with a body (unknown slot) is not a retired route', async () => {
    answer(404, JSON.stringify({error: 'unknown key slot'}))
    const e = await thrown(() => nodeApi.metering(NODE, SLOT, {jwt: 'j'}))
    expect(e).toBeInstanceOf(TasraHttpError)
    expect(e).not.toBeInstanceOf(RouteRetiredError)
    expect(isRouteRetired(e)).toBe(false)
  })

  it('a 403 from the metering read stays an AuthDeniedError', async () => {
    answer(403, JSON.stringify({error: 'jwt expired'}))
    const e = await thrown(() => nodeApi.metering(NODE, SLOT, {jwt: 'j'}))
    expect(e).toBeInstanceOf(AuthDeniedError)
    expect(e).not.toBeInstanceOf(RouteRetiredError)
    expect(isAuthDenied(e)).toBe(true)
  })

  it('an empty 404 from a read with no retired route stays a plain TasraHttpError', async () => {
    answer(404, null)
    const e = await thrown(() => nodeApi.heartbeat(NODE))
    expect(e).toBeInstanceOf(TasraHttpError)
    expect(e).not.toBeInstanceOf(RouteRetiredError)
  })
})
