// Random failures at every edge, restarts and time jumps, many equal calls at once.
import {beforeEach, expect, it, vi} from 'vitest'
import {forgetRelayLanes} from '../../src/internal/relayLanes.js'
import {decodeFunctionData, encodeAbiParameters, keccak256, type Hex} from 'viem'
import {keyRegistryAbi} from '../../src/chain/abis/index.js'
import {address, createRelayWorld, hash, owner, REGISTRY, SLOT, TOKEN, type RelayWorld} from '../support/relayWorld.js'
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
  const commits: Hex[] = [], used = new Set<string>(), created: string[] = [], salts = new Map<string, string>(), reg = REGISTRY.toLowerCase(), D = 500n, tsra0 = w.chain.tsra
  const commitOf = (a: readonly unknown[]) => keccak256(encodeAbiParameters([{type: 'bytes32'}, {type: 'bytes32'}, {type: 'bytes32'}], [a[0] as Hex, a[1] as Hex, a[2] as Hex]))
  w.chain.registry = (_f, data) => {
    const c = decodeFunctionData({abi: keyRegistryAbi, data}) as {functionName: string; args: readonly Hex[]}
    if (c.functionName.startsWith('reveal')) {
      const k = commitOf([c.args[0], c.args[1], c.args[6]])
      if (!commits.includes(k) || used.has(k)) throw new Error('bad reveal')
      used.add(k); created.push(`${c.args[0]} ${c.args[1]}`); return
    }
    if (commits.includes(c.args[0]!)) throw new Error('CommitAlreadyExists')
    const a = w.chain.allowance.get(reg) ?? 0n
    if (a < D) throw new Error('ERC20InsufficientAllowance')
    w.chain.allowance.set(reg, a - D); w.chain.tsra -= D; commits.push(c.args[0]!)
  }
  w.chain.reads = ({functionName, args: a}) => functionName === 'slotCreationDeposit' ? D : functionName === 'nodeRegistry' ? address('99') : functionName === 'token' ? TOKEN : functionName === 'randomBeacon' ? address('98')
    : functionName === 'epoch' ? 2n : functionName === 'commitSeedDigest' ? hash('aa') : functionName === 'computeCommitment' ? commitOf([a![0], a![1], a![5]])
    : functionName === 'slotCommits' ? (commits.includes(a![0] as Hex) ? [2n, 5n, owner.address, used.has(a![0] as string), 100, 2] : [0n, 0n, address('00'), false, 0, 0]) : undefined
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) => { if (faults && r() < 0.3) throw new Error('accountant away'); return new Response(JSON.stringify({commitment: (JSON.parse(init!.body as string) as {commitment: Hex}).commitment, digest: hash('aa'), signature: `0x${'cd'.repeat(64)}`}), {status: 200, headers: {'content-type': 'application/json'}}) })
  const make1 = (c: {writer: ReturnType<RelayWorld['client']>['writer']}, name: string) => name < 'd'
    ? c.writer.createSlotCommitReveal({rule: 'verify:demo', k: 2, n: 3, mode: 'frost', accountantUrls: ['http://localhost:1'], slotSeedRetryMs: 1, operation: name}).then(v => { const s = `${v.slotId} ${v.ruleSalt}`; if ((salts.get(name) ?? s) !== s) throw new Error('OTHER IDS'); salts.set(name, s); return {fundTx: v.revealTx, approveTx: v.commitTx + v.slotId} })
    : c.writer.fundSlot(SLOT, 100n, {operation: name})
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
      const store = {load: (k: string) => edge(p, () => w.store.load(k)), claim: (k: string) => edge(p, () => w.store.claim(k), 0.03, 0.03), save: (k: string, v: unknown) => edge(p, () => w.store.save(k, v), 0.03, 0.03)}
      const c = w.client({timeoutMs: 250, store})
      // Rebuild with a faulty transport.
      return c
    }
    return {p, make}
  }
  const t = w.transport as {relayExchange: (u: string, o: never) => Promise<unknown>}
  const exchange = t.relayExchange
  let current: Proc = {dead: false}
  t.relayExchange = (u, o) => edge(current, () => exchange(u, o), 0.08, 0.08)
  const names = ['a', 'b', 'c', 'd', 'e'], results = new Map<string, Set<string>>(), all: Promise<unknown>[] = []
  let proc = boot(); current = proc.p
  for (let step = 0; step < 14; step++) {
    const x = r()
    if (x < 0.15) { proc.p.dead = true; await Promise.allSettled(all); forgetRelayLanes(); proc = boot(); current = proc.p }
    else if (x < 0.25) { ahead += 400_000 }
    else if (x < 0.35) { ahead += 700_000 }
    w.relayer.holdForward = r() < 0.3; w.relayer.holdRaw = r() < 0.15
    if (r() < 0.5 && w.relayer.held.forward.length + w.relayer.held.raw.length) await w.release()
    const clients = [proc.make(), proc.make()]
    for (let i = 0; i < 3; i++) {
      const name = names[Math.floor(r() * names.length)]!, c = clients[i % 2]!
      all.push(make1(c, name).then(v => { (results.get(name) ?? results.set(name, new Set()).get(name)!).add(`${v.fundTx} ${v.approveTx}`) }, () => {}))
    }
    if (r() < 0.6) await Promise.allSettled(all)
  }
  await Promise.allSettled(all)
  faults = false; w.relayer.holdForward = w.relayer.holdRaw = false
  await w.release()
  // Every name is finished by calling again under it; a person waits past deadlines.
  const errors: string[] = []
  for (const name of names) for (let i = 0; i < 12; i++) {
    const v = await make1(proc.make(), name).catch((e: unknown) => e as Error)
    if (!(v instanceof Error)) { (results.get(name) ?? results.set(name, new Set()).get(name)!).add(`${v.fundTx} ${v.approveTx}`); break }
    errors.push(`${name}: ${v.message.slice(0, 150)}`); if (i > 1) ahead += 400_000
    if (i === 11) throw new Error('stuck: ' + errors.slice(-3).join(' | '))
  }
  expect(w.chain.credit, `credit; executions ${w.chain.executions.length}`).toBe(200n)
  expect(commits).toHaveLength(3); expect(created).toHaveLength(3); expect(tsra0 - w.chain.tsra).toBe(1700n)
  for (const [name, set] of results) expect([...set], `results of ${name}`).toHaveLength(1)
  expect([...salts.values()].map(s => s.split(' ')[0]).sort()).toEqual(created.map(s => s.split(' ')[0]).sort())
  expect(new Set([...results.values()].map(s => [...s][0]!.split(' ')[0])).size).toBe(5)
  expect(w.stored.order.filter(o => o.includes('BEFORE'))).toEqual([])
}, 60_000)
