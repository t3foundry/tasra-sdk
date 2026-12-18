// The fence of a signer against random histories: several submitters of one wallet, several
// operations, a relayer that holds or loses requests, a node whose logs are behind, time that runs
// past deadlines. Each operation is retried until its caller is told a result, as an application
// does. Whatever the order, no operation runs twice and no answer is false.
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Hex} from 'viem'
import {createRegisteredRelaySubmitter, RelayOutcomeUnknownError, RelaySignerBusyError, type RegisteredRelayConfig} from '../../src/chain/registeredRelay.js'
import {createTasraChainClient} from '../../src/chain/client.js'
import {forgetRelayLanes, relayLaneCount} from '../../src/internal/relayLanes.js'
import {CHAIN_ID, createRelayWorld, REGISTRY, SETTLEMENT, TOKEN, CURVE, type RelayWorld} from '../support/relayWorld.js'

const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))

let w: RelayWorld
beforeEach(() => { vi.useFakeTimers({toFake: ['Date']}) })
afterEach(() => { vi.useRealTimers() })

/** Deterministic random numbers, so a failure names its seed. */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return {int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p}
}

const tally = {told: 0, busy: 0, unknown: 0, lapsed: 0, passed: 0}

async function history(seed: number): Promise<string[]> {
  vi.setSystemTime(1_800_000_000_000)
  forgetRelayLanes()
  w = createRelayWorld(holder)
  const r = rng(seed), wrong: string[] = [], runs = new Map<Hex, number>(), told = new Set<Hex>()
  w.chain.registry = (_from, data) => { runs.set(data, (runs.get(data) ?? 0) + 1) }
  const submitters = Array.from({length: 3}, () => {
    const c = w.client({timeoutMs: 40, relay: 'forward'})
    return createRegisteredRelaySubmitter(createTasraChainClient({rpcUrl: 'http://localhost:1', chainId: CHAIN_ID, addresses: {KeyRegistry: REGISTRY, ServiceRegistry: REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN, BondingCurve: CURVE}}),
      {...c.relay, pollMs: 10} as RegisteredRelayConfig, c.wallet as never)
  })
  const operations = Array.from({length: 4}, (_, i) => `0xaaaa000${i + 1}` as Hex)
  const live = (data: Hex) => w.relayer.held.forward.some(f => f.data === data && f.deadline >= Math.floor(Date.now() / 1000) && BigInt(f.nonce) === w.chain.forwarderNonce)
  const step = async (name: string, data: Hex): Promise<void> => {
    const before = runs.get(data) ?? 0
    let result: unknown
    try { result = await submitters[r.int(3)]!.submit(REGISTRY, data, {operation: data}) } catch (e) { result = e }
    const ran = runs.get(data) ?? 0
    if (ran > 1) wrong.push(`${name}: ran ${ran} times`)
    if (result instanceof RelaySignerBusyError) {
      tally.busy++
      if (ran > 0 || live(data)) wrong.push(`${name}: told that nothing of it was signed, while it ran ${ran} times or can still run`)
    } else if (result instanceof RelayOutcomeUnknownError) tally.unknown++
    else if (result instanceof Error) {
      if (ran > 0 || live(data)) wrong.push(`${name}: a plain error (${result.message}), while it ran ${ran} times or can still run`)
    } else {
      tally.told++
      if (before === 1 && operations.some(o => o !== data && runs.has(o))) tally.passed++
      if (ran !== 1) wrong.push(`${name}: told a receipt, and it ran ${ran} times`)
      told.add(data)
    }
  }
  for (let i = 0; i < 14; i++) {
    w.relayer.holdForward = r.chance(0.5)
    w.chain.logsLost = r.chance(0.15)
    if (r.chance(0.35)) { const hold = w.relayer.holdForward; await w.release(); w.relayer.holdForward = hold }
    else if (r.chance(0.1)) { w.relayer.held.forward.length = 0; vi.setSystemTime(Date.now() + 400_000); tally.lapsed++ }
    const open = operations.filter(o => !told.has(o))
    if (!open.length) break
    await step(`seed ${seed} step ${i}`, open[r.int(open.length)]!)
  }
  // Everything that stood in the way ends: every operation is told its result, and nothing is kept.
  await w.release()
  w.chain.logsLost = false
  for (const s of submitters) for (let i = 0; i < 9 && await s.reconcile().then(x => { if (x?.receipt) { const ran = w.chain.executions.length; if (!ran) wrong.push(`seed ${seed}: a receipt of nothing`) } return x }); i++);
  for (const s of submitters) if (s.pendingAttempt()) wrong.push(`seed ${seed}: a decided request is still named`)
  if (relayLaneCount() !== 0) wrong.push(`seed ${seed}: the lane is kept`)
  for (const [data, n] of runs) if (n > 1) wrong.push(`seed ${seed}: ${data} ran ${n} times`)
  return wrong
}

describe('the fence of a signer against random histories', () => {
  it('runs no operation twice and gives no false answer', async () => {
    const first = Number(process.env.RELAY_LANE_SEED ?? 1), count = Number(process.env.RELAY_LANE_COUNT ?? 60), wrong: string[] = []
    for (let seed = first; seed < first + count; seed++) wrong.push(...await history(seed))
    expect(wrong.slice(0, 10)).toEqual([])
    // The search is not empty: each kind of answer was given, requests lapsed, and a result was told after other operations ran.
    expect(Object.entries(tally).filter(([, n]) => n === 0)).toEqual([])
  }, 600_000)
})
