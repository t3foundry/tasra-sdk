// Random histories of named payments: failures at every edge, slow reads, writes that outlast their
// call, crashes, another process that takes the lock over, time jumps, a deployment with an earlier and
// a later forwarder, and several calls at once, also with another amount under a taken name. Whatever
// happened, each name is paid once, with one amount and one result, and can always be finished.
// SEEDS and FROM choose the histories.
import {beforeEach, expect, it, vi} from 'vitest'
import {forgetRelayLanes} from '../../src/internal/relayLanes.js'
import {createRelayWorld, NEXT_FORWARDER, SLOT, type RelayWorld} from '../support/relayWorld.js'
const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))
let world: RelayWorld
beforeEach(() => { vi.restoreAllMocks(); world = createRelayWorld(holder); forgetRelayLanes() })
const rng = (seed: number) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const SEEDS = Number(process.env.SEEDS ?? 25), FROM = Number(process.env.FROM ?? 1)
it.each(Array.from({length: SEEDS}, (_, i) => i + FROM))('seed %i', async seed => {
  // Its own: a write that this history left running must not land in the world of the next one.
  const w = world
  const r = rng(seed), real = Date.now.bind(Date); let ahead = 0
  vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead)
  const base = holder.client as Record<string, (q: unknown) => Promise<unknown>>
  let faults = true
  const sleep = () => new Promise(res => setTimeout(res, r() * 3))
  type Proc = {dead: boolean}
  const edge = async <T>(p: Proc, f: () => Promise<T>, pre = 0.02, post = 0.02): Promise<T> => {
    if (p.dead) throw new Error('process is dead')
    await sleep()
    if (p.dead) throw new Error('process is dead')
    if (faults && r() < pre) throw new Error('fault before')
    const v = await f()
    if (p.dead) throw new Error('process is dead')
    if (faults && r() < post) throw new Error('fault after')
    return v
  }
  const boot = () => {
    const p: Proc = {dead: false}
    holder.client = Object.fromEntries(Object.entries(base).map(([k, f]) => [k, (q: unknown) => edge(p, () => f(q), 0.01, 0)]))
    const make = () => {
      // A store object made anew for every client, as a wrapper around one database.
      const store = {load: (k: string) => edge(p, async () => { const v = await w.store.load(k); if (faults && r() < 0.04) await new Promise(res => setTimeout(res, r() * 300)); return v }), claim: (k: string) => edge(p, () => w.store.claim(k), 0.03, 0.03), save: (k: string, v: unknown) => edge(p, async () => { if (faults && r() < 0.05) await new Promise(res => setTimeout(res, 200 + r() * 400)); if (p.dead) throw new Error('dead'); await w.store.save(k, v) }, 0.03, 0.03)}
      const c = w.client({timeoutMs: 250, store, ...(r() < 0.3 ? {forwarder: NEXT_FORWARDER} : {})})
      // Rebuild with a faulty transport.
      return c
    }
    return {p, make}
  }
  const t = w.transport as {relayExchange: (u: string, o: never) => Promise<unknown>}
  const exchange = t.relayExchange
  let current: Proc = {dead: false}
  t.relayExchange = (u, o) => edge(current, () => exchange(u, o), 0.08, 0.08)
  const names = ['a', 'b', 'c', 'd', 'e'], results = new Map<string, Set<string>>(), paid = new Map<string, Set<bigint>>(), all: Promise<unknown>[] = []
  let proc = boot(); current = proc.p
  for (let step = 0; step < 14; step++) {
    const x = r()
    // A crash, or another process that takes the lock over once every call of this one has ended. The second still lives: what it left running can land.
    if (x < 0.15) { if (r() < 0.5) proc.p.dead = true; await Promise.allSettled(all); forgetRelayLanes(); proc = boot(); current = proc.p }
    else if (x < 0.25) { ahead += 400_000 }
    else if (x < 0.35) { ahead += 700_000 }
    w.relayer.holdForward = r() < 0.3; w.relayer.holdRaw = r() < 0.15
    if (r() < 0.5 && w.relayer.held.forward.length + w.relayer.held.raw.length) await w.release()
    const clients = [proc.make(), proc.make()]
    for (let i = 0; i < 3; i++) {
      const name = names[Math.floor(r() * names.length)]!, c = clients[i % 2]!
      const amount = r() < 0.5 ? 100n : 250n
      all.push(c.writer.fundSlot(SLOT, amount, {operation: name}).then(v => { (results.get(name) ?? results.set(name, new Set()).get(name)!).add(`${v.fundTx} ${v.approveTx}`); (paid.get(name) ?? paid.set(name, new Set()).get(name)!).add(amount) }, () => {}))
    }
    if (r() < 0.6) await Promise.allSettled(all)
  }
  await Promise.allSettled(all)
  faults = false; w.relayer.holdForward = w.relayer.holdRaw = false
  await w.release()
  // Every name is finished by calling again under it; a person waits past deadlines.
  const errors: string[] = []; const want = new Map<string, bigint>()
  for (const name of names) for (let i = 0; i < 14; i++) {
    const amount = want.get(name) ?? 100n; want.set(name, amount)
    const v = await proc.make().writer.fundSlot(SLOT, amount, {operation: name}).catch((e: unknown) => e as Error)
    if (v instanceof Error && v.name === 'RelayOperationConflictError') { if (amount === 250n) throw new Error('conflict with both'); want.set(name, 250n); continue }
    if (!(v instanceof Error)) (paid.get(name) ?? paid.set(name, new Set()).get(name)!).add(amount)
    if (!(v instanceof Error)) { (results.get(name) ?? results.set(name, new Set()).get(name)!).add(`${v.fundTx} ${v.approveTx}`); break }
    errors.push(`${name}: ${v.message.slice(0, 150)}`); if (i > 1) ahead += 400_000
    if (i === 13) throw new Error('stuck: ' + errors.slice(-3).join(' | '))
  }
  expect(w.chain.credit, `credit; executions ${w.chain.executions.length}`).toBe([...want.values()].reduce((a, b) => a + b, 0n))
  for (const [name, set] of paid) expect([...set], `amounts of ${name}`).toEqual([want.get(name)])
  for (const [name, set] of results) expect([...set], `results of ${name}`).toHaveLength(1)
  expect(new Set([...results.values()].map(s => [...s][0]!.split(' ')[0])).size).toBe(5)
  expect(w.stored.order.filter(o => o.includes('BEFORE'))).toEqual([])
}, 60_000)
