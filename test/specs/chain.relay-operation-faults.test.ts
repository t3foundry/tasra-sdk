// One fault at a time, at the places where a named operation is not yet, or no longer, in its store,
// and where the slot, the node or the deployment has changed between two calls of one name.
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {decodeFunctionData, encodeAbiParameters, keccak256, type Hex} from 'viem'
import {RelayOutcomeUnknownError} from '../../src/chain/registeredRelay.js'
import {RelayOperationConflictError, relayOperationKey} from '../../src/chain/relayOperation.js'
import {SlotCommitmentExpiredError} from '../../src/chain/commitmentRecovery.js'
import {createTasraWriteClient} from '../../src/chain/write.js'
import {lockKeyRotation} from '../../src/app/rotation-lock.js'
import {ROTATION_LOCK_SENTINEL} from '../../src/chain/rotationLock.js'
import {forgetRelayLanes} from '../../src/internal/relayLanes.js'
import {keyRegistryAbi} from '../../src/chain/abis/index.js'
import {address, createRelayWorld, hash, owner, NEXT_FORWARDER, REGISTRY, SETTLEMENT, SLOT, TOKEN, CHAIN_ID, type RelayWorld} from '../support/relayWorld.js'

const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))
let w: RelayWorld
beforeEach(() => { vi.restoreAllMocks(); w = createRelayWorld(holder); forgetRelayLanes() })
afterEach(() => { vi.useRealTimers() })
const failed = async (p: Promise<unknown>): Promise<Error> => p.then(v => { throw new Error('did not fail: ' + JSON.stringify(v, (_, x: unknown) => typeof x === 'bigint' ? String(x) : x)) }, e => e as Error)
const one = {operation: 'one'}, two = {operation: 'two'}
const lapse = () => { w.relayer.held.forward.length = 0; w.relayer.holdForward = false; const now = Date.now; vi.spyOn(Date, 'now').mockImplementation(() => now() + 1_000_000) }

describe('creation', () => {
  const DEPOSIT = 500n, args = {rule: 'verify:demo', k: 2, n: 3, mode: 'frost' as const}, seeds = {accountantUrls: ['http://localhost:1'], slotSeedRetryMs: 1}
  let commits: Hex[], created: {fn: string; args: readonly unknown[]}[], pool: bigint, stale: number
  beforeEach(() => {
    commits = []; created = []; pool = 5n; stale = 0
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network'))
    const key = REGISTRY.toLowerCase()
    w.chain.registry = (_f, data) => {
      const c = decodeFunctionData({abi: keyRegistryAbi, data}) as {functionName: string; args: readonly Hex[]}
      if (/^(createKeySlot|revealKeySlot)/.test(c.functionName)) {
        if (pool < BigInt(c.args[3] as unknown as number)) throw new Error('InsufficientFilteredPool')
        created.push({fn: c.functionName, args: c.args}); return
      }
      if (commits.includes(c.args[0]!)) throw new Error('CommitAlreadyExists')
      const allowance = w.chain.allowance.get(key) ?? 0n
      if (allowance < DEPOSIT) throw new Error('ERC20InsufficientAllowance')
      w.chain.allowance.set(key, allowance - DEPOSIT); w.chain.tsra -= DEPOSIT
      commits.push(c.args[0]!)
    }
    w.chain.reads = ({functionName, args: a}) => {
      if (functionName === 'slotCreationDeposit') return DEPOSIT
      if (functionName === 'nodeRegistry') return address('99')
      if (functionName === 'token') return TOKEN
      if (functionName === 'randomBeacon') return address('98')
      if (functionName === 'epoch') return 2n
      if (functionName === 'MIN_RULE_TIMELOCK') return 1
      if (functionName === 'drawActive') return [[], pool]
      if (functionName === 'commitSeedDigest') return hash('aa')
      if (functionName === 'computeCommitment') return keccak256(encodeAbiParameters([{type: 'bytes32'}, {type: 'bytes32'}, {type: 'bytes32'}], [a![0] as Hex, a![1] as Hex, a![5] as Hex]))
      if (functionName === 'slotCommits') {
        if (commits.includes(a![0] as Hex) && stale-- > 0) return [0n, 0n, address('00'), false, 0, 0]
        return commits.includes(a![0] as Hex) ? [2n, 5n, owner.address, created.length > 0, 100, 2] : [0n, 0n, address('00'), false, 0, 0]
      }
      return undefined
    }
  })
  const seeded = () => vi.mocked(globalThis.fetch).mockImplementation(async (_u, init) => new Response(JSON.stringify({commitment: (JSON.parse(init!.body as string) as {commitment: Hex}).commitment, digest: hash('aa'), signature: `0x${'cd'.repeat(64)}`}), {status: 200, headers: {'content-type': 'application/json'}}))
  const creator = () => w.client({timeoutMs: 1000}).writer

  it('is refused with another rule policy or authorization family once its commit is paid, before any reveal was signed', async () => {
    const admin = address('a1'), attacker = address('b2')
    const first = await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one, authType: 'oid4vp', rulePolicy: {admin, timelockSecs: 100}}))
    expect(first.name).toBe('SlotSeedUnavailableError')
    expect(commits).toHaveLength(1)
    seeded()
    const second = await creator().createSlotCommitReveal({...args, ...seeds, ...one, authType: 'oauth', rulePolicy: {admin: attacker, timelockSecs: 100}}).catch((e: unknown) => e as Error)
    expect(second).toBeInstanceOf(RelayOperationConflictError)
  })
  it('is refused when the retry leaves out its rule policy', async () => {
    await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one, rulePolicy: {admin: address('a1'), timelockSecs: 100}}))
    seeded()
    const second = await creator().createSlotCommitReveal({...args, ...seeds, ...one}).catch((e: unknown) => e as Error)
    expect(second).toBeInstanceOf(RelayOperationConflictError)
  })
  it('judges the keeper pool again before it pays for a commit that never ran', async () => {
    const tsra = w.chain.tsra
    w.relayer.holdForward = true
    expect(await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))).toBeInstanceOf(RelayOutcomeUnknownError)
    lapse(); forgetRelayLanes()
    pool = 1n; seeded()
    const asks = w.client({timeoutMs: 1000})
    expect((await failed(asks.writer.createSlotCommitReveal({...args, ...seeds, ...one}))).message).toContain('the filtered draw cannot be seated')
    expect(asks.signTypedData).not.toHaveBeenCalled()
    expect(w.chain.tsra).toBe(tsra)
  })
  it('does the same for a one-shot creation', async () => {
    w.relayer.holdForward = true
    expect(await failed(creator().createSlot({...args, ...one}))).toBeInstanceOf(RelayOutcomeUnknownError)
    lapse(); forgetRelayLanes()
    pool = 1n
    const asks = w.client({timeoutMs: 1000})
    expect((await failed(asks.writer.createSlot({...args, ...one}))).message).toContain('the filtered draw cannot be seated')
    expect(asks.signTypedData).not.toHaveBeenCalled()
    pool = 5n
    await creator().createSlot({...args, ...one})
    expect(created).toHaveLength(1)
  })
  it.each(['createSlot', 'createSlotCommitReveal'] as const)('%s returns a creation that ran, whatever the keeper pool is now', async method => {
    seeded()
    const first = await creator()[method]({...args, ...seeds, ...one})
    pool = 1n
    expect(await creator()[method]({...args, ...seeds, ...one})).toMatchObject({slotId: first.slotId, ruleSalt: first.ruleSalt})
    expect(created).toHaveLength(1)
  })
  it('looks for an accountant again before it pays for a commit that never ran', async () => {
    const tsra = w.chain.tsra
    w.relayer.holdForward = true
    await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))
    lapse(); forgetRelayLanes()
    const asks = w.client({timeoutMs: 1000})
    expect(await failed(asks.writer.createSlotCommitReveal({...args, ...seeds, accountantUrls: [], ...one}))).toMatchObject({name: 'SlotSeedUnavailableError', detail: {committed: false}})
    expect(asks.signTypedData).not.toHaveBeenCalled()
    expect(w.chain.tsra).toBe(tsra)
  })
  it('does not take a paid commitment for expired when the node is a block behind: the next call goes on', async () => {
    w.relayer.holdForward = true
    await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))
    await w.release(); seeded(); stale = 1
    const behind = await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))
    expect(behind).toMatchObject({name: 'TasraError', retryable: true})
    await creator().createSlotCommitReveal({...args, ...seeds, ...one})
    expect({commits: commits.length, created: created.length}).toEqual({commits: 1, created: 1})
  })
  const prepared = (extra: object = {}) => ({recovery: {onTransaction: async () => {}, ...extra}})
  it.each(['the first call', 'a retry'])('a prepared creation says that a node is a block behind, not that it is another creation: %s', async when => {
    if (when === 'a retry') {
      w.relayer.holdForward = true
      await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one, ...prepared()}))
      await w.release()
    }
    seeded(); stale = 1
    const behind = await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one, ...prepared()}))
    expect(behind).toMatchObject({name: 'TasraError', retryable: true})
    expect(behind.message).toContain('does not show it yet')
    expect((await creator().createSlotCommitReveal({...args, ...seeds, ...one, ...prepared()})).targetEpoch).toBe(2)
    expect({commits: commits.length, created: created.length}).toEqual({commits: 1, created: 1})
  })
  it('a first call never reports an epoch that the node did not show', async () => {
    seeded(); stale = 1
    expect(await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))).toMatchObject({retryable: true})
    expect((await creator().createSlotCommitReveal({...args, ...seeds, ...one})).targetEpoch).toBe(2)
    expect(commits).toHaveLength(1)
  })
  it.each([true, false])('a paid commit that the caller saved is revealed while the keeper pool is short today (relay: %s)', async relayed => {
    const ids = {slotId: hash('a1'), salt: hash('a2'), ruleSalt: hash('a3')}
    await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one, ...ids}))
    const commitTx = w.chain.executions[0]!.transactionHash
    seeded(); pool = 1n; w.stored.records.clear(); forgetRelayLanes()
    const {writer} = relayed ? w.client({timeoutMs: 1000}) : w.client({relay: false})
    const e = await failed(writer.createSlotCommitReveal({...args, ...seeds, ...(relayed ? one : {}), ...ids, ...prepared({commitTx})}))
    // The pool of the contract decides: here it is the short one, and the reveal is what it refuses.
    expect(e.message).not.toContain('cannot be seated')
    expect(w.chain.executions).toHaveLength(1)
  })
  it('ends for good when its commitment expired: no retry pays again, and another name makes another slot', async () => {
    const tsra = w.chain.tsra
    await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))
    const reads = w.chain.reads!
    w.chain.reads = q => q.functionName === 'epoch' ? 6n : reads(q)
    seeded()
    for (let i = 0; i < 3; i++) {
      forgetRelayLanes()
      const e = await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))
      expect(e).toBeInstanceOf(SlotCommitmentExpiredError)
      expect(e.message).toContain('under another `operation`')
    }
    expect(await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one, salt: hash('0f')}))).toBeInstanceOf(RelayOperationConflictError)
    expect({paid: tsra - w.chain.tsra, created: created.length}).toEqual({paid: DEPOSIT, created: 0})
    w.chain.reads = reads
    await creator().createSlotCommitReveal({...args, ...seeds, ...two})
    expect({paid: tsra - w.chain.tsra, created: created.length}).toEqual({paid: 2n * DEPOSIT, created: 1})
  })
  it('concurrent creations under one name all return the one slot', async () => {
    seeded()
    const rs = await Promise.all([1, 2, 3, 4].map(() => creator().createSlotCommitReveal({...args, ...seeds, ...one}).catch((e: unknown) => e as Error)))
    expect(commits).toHaveLength(1); expect(created).toHaveLength(1)
    expect(new Set(rs.map(r => JSON.stringify(r))).size).toBe(1)
  })
})

describe('hand-off', () => {
  it('a hand-off that ran returns its result after the slot was cancelled', async () => {
    const other = address('77'), ZERO = address('00')
    const slot = {pending: ZERO as string, cancelled: false}
    w.chain.registry = (_f, data) => { const c = decodeFunctionData({abi: keyRegistryAbi, data}); if (c.functionName === 'proposeCreator') slot.pending = c.args[1]; if (c.functionName === 'cancelSlot') slot.cancelled = true }
    w.chain.reads = ({functionName}) => functionName === 'getKeySlot' ? {exists: true, cancelled: slot.cancelled, creator: owner.address, publicKey: '0x', mode: 0}
      : functionName === 'pendingCreator' ? slot.pending : functionName === 'pendingRuleAdmin' ? ZERO : functionName === 'rulePolicy' ? [owner.address, ZERO, 0] : functionName === 'balanceOf' ? 5n : undefined
    ;(holder.client as Record<string, unknown>).getCode = async () => '0x'
    const {writer} = w.client()
    const first = await writer.proposeSlotTransfer(SLOT, other, one)
    expect(first).toMatchObject({ruleAdmin: owner.address, callerIsRuleAdmin: true})
    await writer.cancelSlot(SLOT, two)
    const again = await writer.proposeSlotTransfer(SLOT, other, one).catch((e: unknown) => e as Error)
    expect(again).toMatchObject({txHash: first.txHash, ruleAdmin: first.ruleAdmin, guardian: first.guardian, callerIsRuleAdmin: true})
  })
})

// Two processes: every module of the SDK is loaded twice, as two workers or a restarted one load it.
describe('two processes, two names, one calldata', () => {
  // The gas a process adds to keep its requests apart starts at a random mark.
  const marks = (...values: number[]) => { const real = crypto.getRandomValues.bind(crypto); vi.spyOn(crypto, 'getRandomValues').mockImplementation((into => into instanceof Uint16Array ? into.fill(values.shift() ?? 0) : real(into as never)) as typeof crypto.getRandomValues) }
  it.each(['both at once', 'a crash after the record was saved, then another operation'])('%s', async how => {
    // At once, only the marks keep the two apart. After a crash the store does, with equal marks too.
    marks(0, how.startsWith('a crash') ? 0 : 5000)
    const start = async () => {
      vi.resetModules()
      const {createTasraWriteClient} = await import('../../src/chain/write.js')
      const ident = await import('../../src/chain/serviceIdentity.js')
      vi.mocked(ident.authenticateApprovedService).mockImplementation(async (_: unknown, a: {serviceId: Hex}) => ({record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-forward', 'relay-raw']}}) as never)
      const c = w.client({timeoutMs: 1500})
      return createTasraWriteClient({rpcUrl: 'http://localhost:1', wallet: c.wallet as never, chainId: 31337, addresses: c.writer && {KeyRegistry: REGISTRY, ServiceRegistry: REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN}, relay: c.relay})
    }
    // An allowance that covers both top-ups stands, so each call is one forwarded request.
    w.chain.allowance.set(SETTLEMENT.toLowerCase(), 1000n)
    w.chain.approvals.push({address: TOKEN, transactionHash: hash('ee'), blockNumber: 100n, data: '0x', topics: [], args: {owner: owner.address, spender: SETTLEMENT, value: 1000n}})
    const t = Math.floor(Date.now() / 1000) * 1000; vi.spyOn(Date, 'now').mockImplementation(() => t)
    const p1 = await start(), p2 = await start()
    w.relayer.holdForward = true
    const a = p1.fundSlot(SLOT, 100n, {operation: 'invoice-1'}).catch((e: unknown) => e as Error)
    if (how.startsWith('a crash')) await vi.waitFor(() => { expect([...w.stored.records.values()].some(r => (r as {kind: string}).kind === 'call')).toBe(true) })
    const b = p2.fundSlot(SLOT, 100n, {operation: 'invoice-2'}).catch((e: unknown) => e as Error)
    await vi.waitFor(() => { expect([...w.stored.records.values()].filter(r => (r as {kind?: string}).kind === 'call')).toHaveLength(2) })
    await new Promise(r => setTimeout(r, 100))
    await w.release()
    const [x, y] = await Promise.all([a, b])
    const p3 = await start()
    const x2 = await p3.fundSlot(SLOT, 100n, {operation: 'invoice-1'}), y2 = await p3.fundSlot(SLOT, 100n, {operation: 'invoice-2'})
    expect(w.chain.credit).toBe(200n)
  })

  it('the real clock and a real crash: the first process saves its request and dies; the next one runs another operation within the same second', async () => {
    w.chain.allowance.set(SETTLEMENT.toLowerCase(), 1000n)
    w.chain.approvals.push({address: TOKEN, transactionHash: hash('ee'), blockNumber: 100n, data: '0x', topics: [], args: {owner: owner.address, spender: SETTLEMENT, value: 1000n}})
    let dead = false
    marks()
    const start = async (dies: boolean) => {
      vi.resetModules()
      const {createTasraWriteClient} = await import('../../src/chain/write.js')
      const ident = await import('../../src/chain/serviceIdentity.js')
      vi.mocked(ident.authenticateApprovedService).mockImplementation(async (_: unknown, a: {serviceId: Hex}) => ({record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-forward', 'relay-raw']}}) as never)
      const c = w.client({timeoutMs: 1500})
      const store = dies ? {load: w.store.load, claim: w.store.claim, save: async (k: string, r: unknown) => { await w.store.save(k, r); dead = true; await new Promise(() => {}) }} : w.store
      return createTasraWriteClient({rpcUrl: 'http://localhost:1', wallet: c.wallet as never, chainId: 31337, addresses: {KeyRegistry: REGISTRY, ServiceRegistry: REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN}, relay: {...c.relay, store}})
    }
    const p1 = await start(true), p2 = await start(false)
    await new Promise(r => setTimeout(r, 1000 - Date.now() % 1000))
    void p1.fundSlot(SLOT, 100n, {operation: 'invoice-1'}).catch(() => {})
    await vi.waitFor(() => { expect(dead).toBe(true) }, {interval: 5})
    const second = await p2.fundSlot(SLOT, 100n, {operation: 'invoice-2'})
    const p3 = await start(false), first = await p3.fundSlot(SLOT, 100n, {operation: 'invoice-1'})
    expect(w.chain.credit).toBe(200n)
  })
})

it('a store that does not answer the save of the result ends with the relay limit', async () => {
  w.chain.registry = () => {}
  const store = {load: w.store.load, claim: w.store.claim, save: async (k: string, r: unknown) => { if ((r as {receipt?: unknown}).receipt) await new Promise(() => {}); await w.store.save(k, r) }}
  const {writer} = w.client({timeoutMs: 500, store}), t = Date.now()
  await writer.cancelSlot(SLOT, {operation: 'x'})
  const took = Date.now() - t
  expect(took).toBeLessThan(5000)
}, 60_000)
it('... and the same name returns the result in this process meanwhile', async () => {
  w.chain.registry = () => {}
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
  const store = {load: w.store.load, claim: w.store.claim, save: async (k: string, r: unknown) => { if ((r as {receipt?: unknown}).receipt) await new Promise(() => {}); await w.store.save(k, r) }}
  const {writer} = w.client({timeoutMs: 500, store})
  const p = writer.cancelSlot(SLOT, {operation: 'x'}); await vi.advanceTimersByTimeAsync(31_000); const tx = await p
  const q = writer.cancelSlot(SLOT, {operation: 'x'}).catch((x: unknown) => x as Error); await vi.advanceTimersByTimeAsync(31_000); const again = await q
  vi.useRealTimers()
  expect(again).toBe(tx)
})
it('the app-level lock that ran returns its result after the slot was cancelled', async () => {
  const s = {cancelled: false, lastRotatedAt: 0n}
  w.chain.registry = () => { s.lastRotatedAt = ROTATION_LOCK_SENTINEL }
  w.chain.reads = ({functionName}) => functionName === 'getKeySlot' ? {exists: true, cancelled: s.cancelled, creator: owner.address, publicKey: '0x', mode: 0, lastRotatedAt: s.lastRotatedAt} : functionName === 'lastRotatedAt' ? s.lastRotatedAt : undefined
  const c = w.client()
  const app = {deployment: {chainId: 31337, addresses: {KeyRegistry: REGISTRY}}, chain: {client: holder.client, addresses: {KeyRegistry: REGISTRY}}} as never
  const kept = new Map<string, unknown>()
  const store = {load: async (k: string) => structuredClone(kept.get(k)), claim: async (k: string) => !kept.has(k) && !!kept.set(k, {claimed: true}), save: async (k: string, v: unknown) => { kept.set(k, structuredClone(v)) }, withLock: async (_: string, f: () => Promise<unknown>) => f()} as never
  const opts = {wallet: {wallet: c.wallet, address: owner.address, waitForTransaction: async (j: unknown) => j} as never, store, relay: c.relay as never}
  const first = await lockKeyRotation(app, SLOT as Hex, opts).catch((x: unknown) => x as Error)
  const locked = await lockKeyRotation(app, SLOT as Hex, opts).catch((x: unknown) => x as Error)
  s.cancelled = true
  const again = await lockKeyRotation(app, SLOT as Hex, opts).catch((x: unknown) => x as Error)
  expect(again).not.toBeInstanceOf(Error)
})

it('a name whose call ran returns its result after the deployment changed its forwarder', async () => {
  w.chain.registry = () => {}
  const c = w.client()
  const tx = await c.writer.cancelSlot(SLOT, {operation: 'x'})
  const {createTasraWriteClient} = await import('../../src/chain/write.js')
  const next = createTasraWriteClient({rpcUrl: 'http://localhost:1', wallet: c.wallet as never, chainId: 31337, addresses: {KeyRegistry: REGISTRY}, relay: {...c.relay, forwarder: NEXT_FORWARDER}})
  const again = await next.cancelSlot(SLOT, {operation: 'x'}).catch((e: unknown) => e as Error)
  expect(again).toBe(tx)
})
it('another amount under a name whose permit was already signed is refused', async () => {
  const c = w.client({timeoutMs: 800}), real = (holder.client as Record<string, unknown>).estimateGas
  ;(holder.client as Record<string, unknown>).estimateGas = async () => { throw new Error('socket hang up') }
  await c.writer.fundSlot(SLOT, 100n, {operation: 'x'}).catch(() => {})
  ;(holder.client as Record<string, unknown>).estimateGas = real
  const permits = w.stored.permits.length
  expect(permits).toBe(1)
  expect(await failed(c.writer.fundSlot(SLOT, 250n, {operation: 'x'}))).toBeInstanceOf(RelayOperationConflictError)
  expect(w.stored.permits).toHaveLength(1)
  expect(w.chain.credit).toBe(0n)
})

describe('a deployment that changed its forwarder', () => {
  const next = () => w.client({timeoutMs: 400, forwarder: NEXT_FORWARDER})
  beforeEach(() => { w.chain.registry = () => {} })
  it('reads a request of the earlier forwarder there, and signs the call for the new one only when that request is over', async () => {
    w.relayer.holdForward = true
    expect(await failed(w.client({timeoutMs: 400}).writer.cancelSlot(SLOT, one))).toBeInstanceOf(RelayOutcomeUnknownError)
    const asks = next()
    // It can still run at the earlier forwarder: nothing may be signed beside it.
    expect(await failed(asks.writer.cancelSlot(SLOT, one))).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(asks.signTypedData).not.toHaveBeenCalled()
    await w.release()
    expect(await asks.writer.cancelSlot(SLOT, one)).toBe(w.chain.executions[0]!.transactionHash)
    expect(asks.signTypedData).not.toHaveBeenCalled()
  })
  it('signs the call for the new forwarder once the request of the earlier one has expired', async () => {
    w.relayer.holdForward = true
    await failed(w.client({timeoutMs: 400}).writer.cancelSlot(SLOT, one))
    lapse()
    const asks = next()
    const tx = await asks.writer.cancelSlot(SLOT, one)
    expect(asks.signTypedData).toHaveBeenCalledTimes(1)
    expect(w.chain.executions.map(log => [log.address, log.transactionHash])).toEqual([[NEXT_FORWARDER, tx]])
    const saved = w.stored.records.get(relayOperationKey(CHAIN_ID, owner.address, one)) as {attempt: {forwarder: string}}
    expect(saved.attempt.forwarder).toBe(NEXT_FORWARDER)
  })
  it('one name at once through both forwarders runs once, also while the first waits for its wallet', async () => {
    const earlier = w.client({timeoutMs: 800}), later = w.client({timeoutMs: 800, forwarder: NEXT_FORWARDER})
    let sign = () => {}
    const signs = earlier.wallet.signTypedData.bind(earlier.wallet), asked = vi.fn()
    earlier.wallet.signTypedData = (async (request: never) => { asked(); await new Promise<void>(resolve => { sign = resolve }); return signs(request) }) as never
    const first = earlier.writer.cancelSlot(SLOT, one)
    await vi.waitFor(() => { expect(asked).toHaveBeenCalled() })
    const second = later.writer.cancelSlot(SLOT, one)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(w.chain.executions).toHaveLength(0)
    sign()
    expect(await second).toBe(await first)
    expect(w.chain.executions).toHaveLength(1)
  })
})
