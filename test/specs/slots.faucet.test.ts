// httpFaucet: the wire shape of a top-up request and how a refusal is reported.
import {afterEach, expect, it, vi} from 'vitest'
import {httpFaucet} from '../../src/index.js'

afterEach(() => vi.unstubAllGlobals())

it('POSTs the address to {base}/faucet, normalising a trailing slash, and returns the grant', async () => {
  const grant = {address: '0xabc', ethWei: '1000', tsra: '5', txHashes: ['0x01']}
  const fetcher = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(Response.json(grant)))
  vi.stubGlobal('fetch', fetcher)
  expect(await httpFaucet('https://faucet.example/').fund('0xabc')).toEqual(grant)
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, init] = fetcher.mock.calls[0]!
  expect(url).toBe('https://faucet.example/faucet')
  expect(init?.method).toBe('POST')
  expect(init?.headers).toEqual({'Content-Type': 'application/json'})
  expect(JSON.parse(String(init?.body))).toEqual({address: '0xabc'})
})

it('reports a refusal with its status and at most 200 characters of the body', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('x'.repeat(500), {status: 429}))))
  const error = await httpFaucet('https://faucet.example').fund('0xabc').then(() => null, (e: unknown) => e)
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe(`faucet: HTTP 429: ${'x'.repeat(200)}`)
})

it('reports a refusal without a body as the status alone', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, {status: 503}))))
  await expect(httpFaucet('https://faucet.example').fund('0xabc')).rejects.toThrow(/^faucet: HTTP 503$/)
})
