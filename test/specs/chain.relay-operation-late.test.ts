// What a named operation does when its store answers late: a read that is overtaken by another call of
// the name in this process, and a write that is still running when its call gives up. Between processes
// the application holds one lock from before a call until it has ended, as the guide says.
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {encodeFunctionData} from 'viem'
import {createRegisteredRelaySubmitter} from '../../src/chain/registeredRelay.js'
import {RelayOperationConflictError, relayOperationKey, type RelayStore} from '../../src/chain/relayOperation.js'
import {settlementAbi} from '../../src/chain/abis/index.js'
import {forgetRelayLanes} from '../../src/internal/relayLanes.js'
import {CHAIN_ID, createRelayWorld, hash, owner, SETTLEMENT, SLOT, TOKEN, type RelayWorld} from '../support/relayWorld.js'

const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))
let w: RelayWorld
beforeEach(() => { vi.restoreAllMocks(); w = createRelayWorld(holder); forgetRelayLanes(); w.chain.registry = () => {} })
const X = {operation: 'x'}, KEY = relayOperationKey(CHAIN_ID, owner.address, X)
const failed = async (call: Promise<unknown>): Promise<Error> => call.then(value => { throw new Error(`did not fail: ${String(value)}`) }, (e: unknown) => e as Error)
const gate = () => { let open = () => {}; const opened = new Promise<void>(resolve => { open = resolve }); return {opened, open: () => { open() }} }
const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms) })

describe('a read of the name that answers late', () => {
  /** A store whose n-th read of the name answers what it held when it was asked, when the gate opens. */
  const lateRead = (nth: number) => {
    const answer = gate(), asked = gate()
    let reads = 0
    const store: RelayStore = {save: w.store.save, claim: w.store.claim, load: async key => { const held = await w.store.load(key); if (key === KEY && ++reads === nth) { asked.open(); await answer.opened } return held }}
    return {store, asked, answer}
  }
  // The third read is the one after which the name is given to the call.
  it('another call of the name waits, and is refused: the first one keeps it', async () => {
    const late = lateRead(3)
    const funds = w.client({timeoutMs: 3000, store: late.store}).writer.fundSlot(SLOT, 100n, X)
    await late.asked.opened
    const other = w.client({timeoutMs: 3000}), cancels = failed(other.writer.cancelSlot(SLOT, X))
    await pause(30)
    late.answer.open()
    expect(await cancels).toBeInstanceOf(RelayOperationConflictError)
    expect(other.signTypedData).not.toHaveBeenCalled()
    await funds
    expect({credit: w.chain.credit, ran: w.chain.executions.length}).toEqual({credit: 100n, ran: 1})
  })
  it('the same payment through a submitter and through the write client is paid once', async () => {
    const late = lateRead(3), c = w.client({timeoutMs: 3000})
    w.chain.allowance.set(SETTLEMENT.toLowerCase(), 1000n)
    w.chain.approvals.push({address: TOKEN, transactionHash: hash('ee'), blockNumber: 100n, data: '0x', topics: [], args: {owner: owner.address, spender: SETTLEMENT, value: 1000n}})
    const slow = w.client({timeoutMs: 3000, store: late.store}).writer.fundSlot(SLOT, 100n, X)
    await late.asked.opened
    const first = createRegisteredRelaySubmitter({client: holder.client} as never, c.relay, c.wallet as never)
      .submit(SETTLEMENT, encodeFunctionData({abi: settlementAbi, functionName: 'fund', args: [SLOT, 100n]}), X)
    await pause(30)
    late.answer.open()
    const [a, b] = await Promise.allSettled([first, slow])
    expect([a.status, b.status]).toContain('fulfilled')
    expect(w.chain.credit).toBe(100n)
  })
})

describe('a write that is still running when its call gives up', () => {
  /** A store whose first write of this kind lands when the test says so, as a statement that waits for a connection does. */
  const lateWrite = (kind: string) => {
    const landing = gate(), asked = gate()
    let slow = true
    const store: RelayStore = {load: w.store.load, claim: w.store.claim, save: async (key, record) => {
      const is = (record as {kind?: string}).kind ?? 'permit'
      if (slow && is === kind) { slow = false; asked.open(); await landing.opened }
      await w.store.save(key, record)
    }}
    return {store, landing, asked}
  }
  it.each(['intent', 'permit', 'request', 'call'])('%s: the call ends after it, so the next process to hold the lock finds what it wrote and the payment is made once', async kind => {
    const late = lateWrite(kind)
    let ended = false
    const first = failed(w.client({timeoutMs: 200, store: late.store}).writer.fundSlot(SLOT, 100n, X)).finally(() => { ended = true })
    await late.asked.opened
    await pause(500)
    // The lock of the application would be free from here on.
    expect(ended).toBe(false)
    late.landing.open()
    await first
    // Another process: it remembers nothing, and nothing of the first one lands after this.
    forgetRelayLanes()
    const before = structuredClone(w.stored.records.get(KEY))
    await pause(30)
    expect(w.stored.records.get(KEY)).toEqual(before)
    const clock = Date.now
    let ahead = 0
    vi.spyOn(Date, 'now').mockImplementation(() => clock() + ahead)
    for (let tries = 0; w.chain.credit === 0n && tries < 5; tries++) {
      // A request that was saved and never sent is over when its deadline has passed.
      await w.client({timeoutMs: 1000}).writer.fundSlot(SLOT, 100n, X).catch(() => { ahead += 400_000 })
    }
    forgetRelayLanes()
    await w.client({timeoutMs: 1000}).writer.fundSlot(SLOT, 100n, X)
    expect(w.chain.credit).toBe(100n)
  })
  it('calls of the name that gave up meanwhile write nothing later', async () => {
    const landing = gate(), saved: unknown[] = []
    const store: RelayStore = {load: w.store.load, claim: w.store.claim, save: async (key, record) => { if (key === KEY) { saved.push((record as {kind: string}).kind); await landing.opened } await w.store.save(key, record) }}
    const calls = [1, 2, 3].map(() => failed(w.client({timeoutMs: 200, store}).writer.fundSlot(SLOT, 100n, X)))
    await pause(900)
    landing.open()
    await Promise.all(calls)
    await pause(30)
    expect(saved).toEqual(['intent'])
  })
  it('a result that is still being saved holds up nothing, also not a call that its name refuses', async () => {
    const store: RelayStore = {load: w.store.load, claim: w.store.claim, save: async (key, record) => { if ((record as {receipt?: unknown}).receipt) await new Promise(() => {}); await w.store.save(key, record) }}
    const {writer} = w.client({timeoutMs: 200, store})
    await writer.cancelSlot(SLOT, X)
    const ended = await Promise.race([failed(writer.cancelSlot(hash('b1'), X)), pause(2_000).then(() => 'still running')])
    expect(ended).toBeInstanceOf(RelayOperationConflictError)
  })
  it.each([
    ['a read that fails', async c => { (holder.client as {readContract: unknown}).readContract = async () => { throw new Error('node away') }; await c.writer.tsraBalance() }],
    ['a call without a name', async c => { await c.writer.cancelSlot(SLOT) }],
    ['a call under a name of its own that reverts', async c => { (holder.client as {estimateGas: unknown}).estimateGas = async () => { throw new Error('execution reverted') }; await c.writer.cancelSlot(SLOT, {operation: 'z'}) }],
    ['a transfer the wallet refuses', async c => { await c.writer.sendEth(owner.address, 1n) }],
  ] as [string, (c: ReturnType<RelayWorld['client']>) => Promise<void>][])('%s on the same write client does not wait for the write of another operation', async (_, call) => {
    const late = lateWrite('intent'), c = w.client({timeoutMs: 200, store: late.store})
    const first = c.writer.fundSlot(SLOT, 100n, X).catch(() => {})
    await late.asked.opened
    expect(await Promise.race([failed(call(c)).then(() => 'ended'), pause(1_500).then(() => 'still running')])).toBe('ended')
    late.landing.open()
    await first
  })
  it('the same holds for the journal of a step: the call ends after what it still writes', async () => {
    const landing = gate(), events: string[] = []
    const first = failed(w.client({timeoutMs: 200}).writer.setVerifierPolicy(SLOT, 3, 2, async event => { await landing.opened; events.push(event.phase) }, X)).then(() => { events.push('ended') })
    await pause(500)
    expect(events).toEqual([])
    landing.open()
    await first
    expect(events.at(-1)).toBe('ended')
    expect(events).toHaveLength(2)
  })
  it('only the name waits: the owner\'s other payments and calls go on', async () => {
    const late = lateWrite('intent')
    const first = failed(w.client({timeoutMs: 200, store: late.store}).writer.fundSlot(SLOT, 100n, X))
    await late.asked.opened
    const {writer} = w.client({timeoutMs: 1000})
    await writer.fundSlot(SLOT, 40n, {operation: 'y'})
    await writer.cancelSlot(SLOT, {operation: 'z'})
    expect(w.chain.credit).toBe(40n)
    late.landing.open()
    await first
  })
})

it('the chain entry can be loaded where random values may not be drawn at load', async () => {
  const draws = vi.spyOn(crypto, 'getRandomValues').mockImplementation(() => { throw new Error('not allowed in global scope') })
  vi.resetModules()
  await expect(import('../../src/chain/index.js')).resolves.toBeDefined()
  draws.mockRestore()
})
