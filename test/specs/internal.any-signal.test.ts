// A deadline must fire also after the garbage collector ran while the call was waiting. On Node
// 22.12 `AbortSignal.any` lets go of a timeout nothing else holds, so these fail there without
// `anySignal`; later versions pass either way.
import {createServer, type Server} from 'node:http'
import type {AddressInfo} from 'node:net'
import {afterEach, describe, expect, it} from 'vitest'
import {anySignal} from '../../src/internal/anySignal.js'
import {collectGarbage} from '../support/collectGarbage.js'

const servers: Server[] = []
afterEach(() => { for (const server of servers.splice(0)) { server.closeAllConnections(); server.close() } })

/** How the wait ends when memory is collected before the 60 ms deadline. */
async function afterCollecting<T>(wait: Promise<T>): Promise<T | 'never ended'> {
  let late: ReturnType<typeof setTimeout> | undefined
  const sweep = setTimeout(collectGarbage, 10)
  try { return await Promise.race([wait, new Promise<'never ended'>(resolve => { late = setTimeout(() => resolve('never ended'), 3_000) })]) }
  finally { clearTimeout(sweep); clearTimeout(late) }
}
/** Waits for the signal and holds it only through the listener. */
const ended = (make: () => AbortSignal) => new Promise<string>(resolve => {
  const signal = make()
  signal.addEventListener('abort', () => resolve((signal.reason as Error).name), {once: true})
})

describe('a combined signal', () => {
  it('fires its timeout after a collection, with the reason of the timeout', async () => {
    const caller = new AbortController()
    expect(await afterCollecting(ended(() => anySignal([caller.signal, AbortSignal.timeout(60)])))).toBe('TimeoutError')
  })

  it('fires a timeout of a combined signal it was given', async () => {
    const caller = new AbortController()
    expect(await afterCollecting(ended(() => anySignal([caller.signal, anySignal([AbortSignal.timeout(60)])])))).toBe('TimeoutError')
  })

  it('ends a request that a server never answers', async () => {
    const server = createServer(() => {})
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, caller = new AbortController()
    const request = fetch(url, {signal: anySignal([caller.signal, AbortSignal.timeout(60)])}).then(() => 'answered', (error: Error) => error.name)
    expect(await afterCollecting(request)).toBe('TimeoutError')
  })

  it('ends with the first source that aborts, also one that had aborted before', async () => {
    const one = new AbortController(), two = new AbortController(), reason = new Error('the caller left')
    const signal = anySignal([one.signal, two.signal])
    expect(signal.aborted).toBe(false)
    two.abort(reason)
    one.abort(new Error('later'))
    expect(signal.reason).toBe(reason)
    expect(anySignal([new AbortController().signal, two.signal]).reason).toBe(reason)
  })

  it('is collected with its sources once nobody uses it', async () => {
    const caller = new AbortController()
    let collected = 0
    const registry = new FinalizationRegistry(() => { collected++ })
    for (let i = 0; i < 50; i++) registry.register(anySignal([caller.signal, new AbortController().signal]), i)
    for (let i = 0; i < 50 && collected < 40; i++) { collectGarbage(); await new Promise(resolve => setTimeout(resolve, 10)) }
    expect(collected).toBeGreaterThanOrEqual(40)
  })
})
