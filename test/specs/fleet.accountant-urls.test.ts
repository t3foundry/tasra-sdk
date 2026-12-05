// Live acceptance on an instance fleet (KK_FLEET_INSTANCE, host ports shifted by an offset) could not create
// a slot: createSlotCommitReveal without `accountantUrls` falls back to on-chain discovery, which returns the
// accountants' IN-CLUSTER URLs, unreachable from the host ("No accountant seed ... 3x unreachable"). The wallet
// configuration already derives and approves the reachable loopback origins (KK_WALLET_ACCOUNTANT_URLS); every
// live slot creation must use them when they are set.
import {readFileSync} from 'node:fs'
import {expect, it} from 'vitest'
import {approvedAccountantUrls} from '../fleet/_wallet-settings.ts'

it('uses discovery when no accountant URLs are approved', () => {
  expect(approvedAccountantUrls({})).toBeUndefined()
  expect(approvedAccountantUrls({KK_WALLET_ACCOUNTANT_URLS: ''})).toBeUndefined()
})

it('returns the approved loopback accountant origins in order', () => {
  expect(approvedAccountantUrls({KK_WALLET_ACCOUNTANT_URLS: 'http://127.0.0.1:32383,http://127.0.0.1:32382,http://localhost:32381/'}))
    .toEqual(['http://127.0.0.1:32383', 'http://127.0.0.1:32382', 'http://localhost:32381/'])
})

it.each([
  ['a non-loopback host', 'http://keykeeper-accountant-1:8080'],
  ['a duplicate origin', 'http://127.0.0.1:1,http://127.0.0.1:1'],
  ['a path', 'http://127.0.0.1:1/v1'],
  ['credentials', 'http://u:p@127.0.0.1:1'],
  ['a query', 'http://127.0.0.1:1/?x=1'],
  ['a non-http scheme', 'ftp://127.0.0.1:1'],
])('refuses %s', (_label, value) => {
  expect(() => approvedAccountantUrls({KK_WALLET_ACCOUNTANT_URLS: value})).toThrow()
})

// A guard, not a mock: each LIVE slot creation passes the approved accountant URLs, so an instance fleet
// (or any deployment whose registered accountant URLs are not reachable from the runner) can seed it.
it.each([
  'test/verify/bootstrap.ts',
  'test/fleet/_wallet.ts',
  'test/e2e/rego-slot.ts',
  'test/e2e/slot-lifecycle.ts',
  'test/stress/create-slots-onchain-parallel.ts',
])('%s passes approved accountant URLs to every createSlotCommitReveal', file => {
  const source = readFileSync(file, 'utf8')
  // Each call's argument text, up to its balanced closing parenthesis.
  const calls = source.split('createSlotCommitReveal(').slice(1).map(rest => {
    let depth = 1, i = 0
    for (; i < rest.length && depth > 0; i++) depth += rest[i] === '(' ? 1 : rest[i] === ')' ? -1 : 0
    return rest.slice(0, i - 1)
  })
  expect(calls.length).toBeGreaterThan(0)
  for (const call of calls) expect(call).toMatch(/accountantUrls:\s*approvedAccountantUrls\(cfg\.raw\)/)
})
