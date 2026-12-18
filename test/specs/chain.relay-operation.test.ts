// A named relayed operation runs once. Two equal calls cannot be told apart by anything but the name
// the application gives them, so everything here turns on it: the same name is the same operation,
// however often, in whatever order and after whatever failure it is called, and a new name is a new
// one. `forgetRelayLanes()` is a restart: the process forgets everything, the store keeps its records.
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, parseAbi, type Hex} from 'viem'
import {createRegisteredRelaySubmitter, reconcileRelayAttempt, RelayOutcomeUnknownError, RelaySignerBusyError, relayForwarderAbi, type RegisteredRelayConfig, type RelayAttempt} from '../../src/chain/registeredRelay.js'
import {RelayOperationConflictError, relayOperationKey, type RelayStore} from '../../src/chain/relayOperation.js'
import {createTasraChainClient} from '../../src/chain/client.js'
import {createTasraWriteClient, ruleCommitment} from '../../src/chain/write.js'
import {forgetRelayLanes, relayLaneCount} from '../../src/internal/relayLanes.js'
import {keyRegistryAbi} from '../../src/chain/abis/index.js'
import {address, CHAIN_ID, createRelayWorld, CURVE, FORWARDER, hash, owner, REGISTRY, SETTLEMENT, SLOT, TOKEN, type RelayWorld} from '../support/relayWorld.js'

const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))

let w: RelayWorld
beforeEach(() => { vi.restoreAllMocks(); w = createRelayWorld(holder) })
const node = () => holder.client as Record<string, (q: never) => Promise<unknown>>
const failed = async (p: Promise<unknown>): Promise<Error> => p.then(() => { throw new Error('did not fail') }, e => e as Error)
const reader = () => createTasraChainClient({rpcUrl: 'http://localhost:1', chainId: CHAIN_ID, addresses: {KeyRegistry: REGISTRY, ServiceRegistry: REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN, BondingCurve: CURVE}})
const A = '0xaaaa0001' as Hex, B = '0xbbbb0002' as Hex
const submitter = (over: Partial<RegisteredRelayConfig> = {}, timeoutMs = 1000) => {
  const c = w.client({timeoutMs, relay: 'forward'})
  return Object.assign(createRegisteredRelaySubmitter(reader(), {...c.relay, ...over} as RegisteredRelayConfig, c.wallet as never), {signed: c.signTypedData})
}
type Submitter = ReturnType<typeof submitter>
const one = {operation: 'one'}, two = {operation: 'two'}
/** A call the relayer accepts and does not execute, until its limit. */
const unknown = async (relay: Submitter, data: Hex, of = one): Promise<RelayAttempt> => {
  w.relayer.holdForward = true
  const e = await failed(relay.submit(REGISTRY, data, of)) as RelayOutcomeUnknownError
  expect(e).toBeInstanceOf(RelayOutcomeUnknownError)
  return e.attempt
}
/** How often each calldata ran. */
const runs = () => { const n = new Map<Hex, number>(); w.chain.registry = (_from, data) => { n.set(data, (n.get(data) ?? 0) + 1) }; return (data: Hex) => n.get(data) ?? 0 }
/** The relayer drops what it holds, and the deadline of every signed request passes. */
const lapse = () => { w.relayer.held.forward.length = 0; w.relayer.holdForward = false; const now = Date.now; vi.spyOn(Date, 'now').mockImplementation(() => now() + 1_000_000) }
const gate = () => { let open = () => {}; const p = new Promise<void>(r => { open = r }); return {p, open: () => open()} }
/** Make the first read of `name` wait. */
const hold = (name: string, when: (q: never) => boolean = () => true) => {
  const g = gate(), real = node()[name]!, state = {inside: false}
  node()[name] = async q => { if (!state.inside && when(q)) { state.inside = true; await g.p } return real(q) }
  return {open: g.open, reached: () => vi.waitFor(() => { expect(state.inside).toBe(true) })}
}
/** Run a held request in a batch whose call reverts. */
const revertHeld = () => {
  const r = w.relayer.held.forward.shift()!, at = w.chain.head + 1n, tx = keccak256(`0xee${at.toString(16).padStart(4, '0')}`)
  w.chain.head = at; w.chain.forwarderNonce += 1n
  const log = {address: FORWARDER, transactionHash: tx, blockNumber: at, data: encodeAbiParameters([{type: 'uint256'}, {type: 'bool'}], [BigInt(r.nonce), false]),
    topics: encodeEventTopics({abi: relayForwarderAbi, eventName: 'ExecutedForwardRequest', args: {signer: r.from}}) as Hex[], args: {signer: r.from, nonce: BigInt(r.nonce), success: false}}
  w.chain.txs.set(tx, {to: FORWARDER, value: 0n, input: encodeFunctionData({
    abi: parseAbi(['function executeBatch((address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature)[] requests, address refundReceiver) payable']),
    functionName: 'executeBatch', args: [[{from: r.from, to: r.to, value: 0n, gas: BigInt(r.gas), deadline: r.deadline, data: r.data, signature: r.signature}], r.from]})})
  w.chain.receipts.set(tx, {status: 'success', logs: [log], gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: at, blockHash: keccak256(`0x${at.toString(16).padStart(64, '0')}`)})
  w.chain.executions.push(log)
}

describe('the name', () => {
  it('runs one operation once, however often its call is made, and equal calls under other names each once', async () => {
    const ran = runs(), relay = submitter()
    const first = await relay.submit(REGISTRY, A, one)
    const again = await Promise.all([relay.submit(REGISTRY, A, one), submitter().submit(REGISTRY, A, one)])
    expect(again).toEqual([first, first])
    expect(ran(A)).toBe(1)
    const other = await relay.submit(REGISTRY, A, two)
    expect(other.id).not.toBe(first.id)
    expect(ran(A)).toBe(2)
    expect(relay.signed).toHaveBeenCalledTimes(2)
  })
  it('gives two equal operations made at the same time a result each, and two calls of one name the same result', async () => {
    const ran = runs(), relay = submitter()
    const [a, b, c] = await Promise.all([relay.submit(REGISTRY, A, one), relay.submit(REGISTRY, A, two), relay.submit(REGISTRY, A, one)])
    expect(a.id).toBe(c.id)
    expect(b.id).not.toBe(a.id)
    expect(ran(A)).toBe(2)
  })
  it('is taken for good: another target or calldata under it is refused, before and after a restart and once its result is saved', async () => {
    const ran = runs(), relay = submitter(), attempt = await unknown(relay, A)
    for (const when of ['undecided', 'after a restart', 'done']) {
      if (when === 'after a restart') forgetRelayLanes()
      if (when === 'done') { await w.release(); w.relayer.holdForward = false; await submitter().submit(REGISTRY, A, one) }
      const posts = w.relayer.posts.length, fresh = submitter()
      for (const call of [() => fresh.submit(REGISTRY, B, one), () => fresh.submit(SETTLEMENT, A, one), () => fresh.standing(REGISTRY, B, one)]) {
        const e = await failed(call())
        expect(e, when).toBeInstanceOf(RelayOperationConflictError)
        expect(e.message).toContain('"one"')
      }
      expect(fresh.signed).not.toHaveBeenCalled()
      expect(w.relayer.posts).toHaveLength(posts)
    }
    expect(ran(A)).toBe(1)
    expect(ran(B)).toBe(0)
    expect(attempt.request.data).toBe(A)
  })
  it('belongs to one account: another account uses the same name for its own operation', () => {
    expect(relayOperationKey(CHAIN_ID, owner.address, one)).not.toBe(relayOperationKey(CHAIN_ID, REGISTRY, one))
    expect(relayOperationKey(CHAIN_ID, owner.address, one)).not.toBe(relayOperationKey(1, owner.address, one))
    expect(relayOperationKey(CHAIN_ID, owner.address, {operation: 'a', step: 'b'})).not.toBe(relayOperationKey(CHAIN_ID, owner.address, {operation: 'ab'}))
    // The spelling of an address is not another account, and the key fits every store of the SDK.
    expect(relayOperationKey(CHAIN_ID, owner.address.toLowerCase() as Hex, one)).toBe(relayOperationKey(CHAIN_ID, owner.address, one))
    expect(relayOperationKey(CHAIN_ID, owner.address, one)).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/)
  })
  it('is required, and refused when it is not a name, before the store is read or anything is signed', async () => {
    const load = vi.spyOn(w.store, 'load'), relay = submitter()
    for (const bad of [undefined, 'fund', {}, {operation: ''}, {operation: 'a b'}, {operation: 'x'.repeat(129)}, {operation: 7}, {operation: 'a', step: ''}]) {
      expect((await failed(relay.submit(REGISTRY, A, bad as never))).message).toMatch(/Nothing was signed or sent/)
      expect((await failed(relay.standing(REGISTRY, A, bad as never))).message).toMatch(/Nothing was signed or sent/)
    }
    expect(load).not.toHaveBeenCalled()
    expect(relay.signed).not.toHaveBeenCalled()
  })
  it('never reaches a relayer', async () => {
    runs()
    await submitter().submit(REGISTRY, A, {operation: 'invoice-of-acme-4711', label: 'top-up'})
    expect(JSON.stringify(w.relayer.posts)).not.toContain('acme')
    expect(w.posted('/forward')[0]!.label).toBe('top-up')
  })
})

describe('a retry after an unknown outcome runs the operation once', () => {
  it.each(['in the same process', 'after a restart'])('when the request ran: it returns that result and signs nothing, %s', async when => {
    const ran = runs(), attempt = await unknown(submitter(), A)
    await w.release()
    if (when === 'after a restart') forgetRelayLanes()
    const relay = submitter(), results = await Promise.all([relay.submit(REGISTRY, A, one), relay.submit(REGISTRY, A, one)])
    expect(results.map(r => r.id)).toEqual([attempt.id, attempt.id])
    expect(relay.signed).not.toHaveBeenCalled()
    expect(ran(A)).toBe(1)
    expect(relayLaneCount()).toBe(0)
  })
  it.each(['in the same process', 'after a restart'])('when the request can never run: one of the retries signs a new one, %s', async when => {
    const ran = runs(), attempt = await unknown(submitter(), A)
    lapse()
    if (when === 'after a restart') forgetRelayLanes()
    const results = await Promise.all([1, 2, 3].map(() => submitter().submit(REGISTRY, A, one)))
    expect(new Set(results.map(r => r.id)).size).toBe(1)
    expect(results[0]!.id).not.toBe(attempt.id)
    expect(ran(A)).toBe(1)
  })
  it('when the request reverted in a batch: it had no effect, and one of the retries runs it', async () => {
    const ran = runs(), relay = submitter()
    await unknown(relay, A); revertHeld(); w.relayer.holdForward = false
    const results = await Promise.all([1, 2, 3].map(() => relay.submit(REGISTRY, A, one)))
    expect(new Set(results.map(r => r.id)).size).toBe(1)
    expect(ran(A)).toBe(1)
  })
  it('when something else reads first that the request never ran: another operation, standing(), reconcile() or reconcileRelayAttempt', async () => {
    for (const first of ['another operation', 'standing', 'reconcile', 'the record']) {
      w = createRelayWorld(holder); forgetRelayLanes(); vi.restoreAllMocks(); w = createRelayWorld(holder)
      const ran = runs(), relay = submitter(), attempt = await unknown(relay, A)
      lapse()
      const reads = {'another operation': () => relay.submit(REGISTRY, B, two), standing: () => relay.standing(REGISTRY, A, one), reconcile: () => relay.reconcile(), 'the record': () => reconcileRelayAttempt(reader(), attempt)}
      await Promise.all([reads[first as keyof typeof reads](), relay.submit(REGISTRY, A, one), submitter().submit(REGISTRY, A, one)])
      expect(ran(A), first).toBe(1)
    }
  })
  it('when the retry that replaces the request fails before it signs: the others run it once', async () => {
    const ran = runs(), relay = submitter(), estimate = node().estimateGas!
    await unknown(relay, A); lapse()
    let first = true
    node().estimateGas = async q => { if (first) { first = false; throw new Error('socket hang up') } return estimate(q) }
    const [down] = await Promise.all([failed(relay.submit(REGISTRY, A, one)), relay.submit(REGISTRY, A, one), relay.submit(REGISTRY, A, one)])
    expect(down.message).toContain('socket hang up')
    expect(ran(A)).toBe(1)
  })
  it('when the first call itself ended with the expiry of its request, or was refused because the signer was busy', async () => {
    const ran = runs(), relay = submitter({}, 3000)
    w.relayer.holdForward = true
    const first = failed(relay.submit(REGISTRY, A, one))
    await vi.waitFor(() => { expect(w.relayer.held.forward).toHaveLength(1) })
    lapse()
    expect((await first).message).toContain('expired')
    await Promise.all([relay.submit(REGISTRY, A, one), relay.submit(REGISTRY, A, one)])
    expect(ran(A)).toBe(1)
    const busy = submitter()
    await unknown(busy, B, {operation: 'blocking'})
    expect(await failed(busy.submit(REGISTRY, A, two))).toBeInstanceOf(RelaySignerBusyError)
    await w.release(); w.relayer.holdForward = false
    await Promise.all([busy.submit(REGISTRY, A, two), busy.submit(REGISTRY, A, two)])
    expect(ran(A)).toBe(2)
  })
  it('while the outcome stays unknown: no retry signs, and another operation of the signer says that nothing of it was signed', async () => {
    const ran = runs(), relay = submitter(), attempt = await unknown(relay, A)
    const again = await failed(relay.submit(REGISTRY, A, one)) as RelayOutcomeUnknownError
    expect(again.attempt.id).toBe(attempt.id)
    const other = await failed(relay.submit(REGISTRY, A, two)) as RelaySignerBusyError
    expect(other).toBeInstanceOf(RelaySignerBusyError)
    expect(other.blocking.id).toBe(attempt.id)
    expect(relay.signed).toHaveBeenCalledTimes(1)
    expect(ran(A)).toBe(0)
  })
  it('when a new operation with the same call is in flight meanwhile: neither is told the other\'s result', async () => {
    const ran = runs(), quick = submitter({}, 400), slow = submitter({}, 3000)
    w.relayer.holdForward = true
    const first = failed(quick.submit(REGISTRY, A, one))
    await vi.waitFor(() => { expect(w.relayer.held.forward).toHaveLength(1) })
    const second = slow.submit(REGISTRY, A, two).catch((e: unknown) => e as Error)
    const {attempt} = await first as RelayOutcomeUnknownError
    await w.release(); w.relayer.holdForward = false
    const other = await second
    const result = other instanceof Error ? await slow.submit(REGISTRY, A, two) : other
    expect(result.id).not.toBe(attempt.id)
    expect((await quick.submit(REGISTRY, A, one)).id).toBe(attempt.id)
    expect(ran(A)).toBe(2)
  })
  it('when another retry\'s journal fails after the result was told', async () => {
    const ran = runs(), relay = submitter(), attempt = await unknown(relay, A)
    await w.release(); w.relayer.holdForward = false
    const g = gate(), told = relay.submit(REGISTRY, A, one), broken = failed(submitter().submit(REGISTRY, A, {...one, journal: async () => { await g.p; throw new Error('disk full') }}))
    expect((await told).id).toBe(attempt.id)
    const next = relay.submit(REGISTRY, A, two)
    g.open()
    expect((await broken).message).toBe('disk full')
    expect((await next).id).not.toBe(attempt.id)
    expect((await relay.submit(REGISTRY, A, one)).id).toBe(attempt.id)
    expect(ran(A)).toBe(2)
  })
})

/** A store that reads a connection error as "no record", or a replica that is behind, until something is saved. */
const forgetful = (store: RelayStore): RelayStore => { let blind = true; return {load: async key => blind ? undefined : store.load(key), claim: key => store.claim(key), save: async (key, record) => { blind = false; await store.save(key, record) }} }

it('a changed minimum under the same name is refused without advice to pay under another one', async () => {
  w.relayer.holdForward = true
  await failed(w.client({timeoutMs: 400}).writer.redeemTsra(100n, 50n, one))
  const e = await failed(w.client({timeoutMs: 400}).writer.redeemTsra(100n, 49n, one))
  expect(e).toBeInstanceOf(RelayOperationConflictError)
  expect(e.message).toMatch(/may have run or may still run: repeat it with its original arguments/)
  expect(e.message).not.toMatch(/use a new name/)
})

describe('the store', () => {
  const failing = (over: Partial<RelayStore>): RelayStore => ({load: key => w.store.load(key), claim: key => w.store.claim(key), save: (key, record) => w.store.save(key, record), ...over})
  it('is required', () => {
    const c = w.client({relay: 'forward'})
    for (const store of [undefined, null, {}, {load: () => {}}, {load: () => {}, save: () => {}}]) {
      expect(() => createRegisteredRelaySubmitter(reader(), {...c.relay, store} as never, c.wallet as never)).toThrow(/needs `store`/)
      expect(() => createTasraWriteClient({rpcUrl: 'http://localhost:1', chainId: CHAIN_ID, addresses: {}, wallet: c.wallet as never, relay: {...c.relay, store} as never})).toThrow(/needs `store`/)
    }
  })
  it('that loses what it saved is found out before a relayer receives anything', async () => {
    const ran = runs()
    for (const store of [failing({save: async () => {}}), failing({load: async () => undefined}), failing({load: async key => { const r = await w.store.load(key) as {attempt: object} | undefined; return r && {...r, attempt: {...r.attempt, fromBlock: '1'}} }})]) {
      const e = await failed(submitter({store}).submit(REGISTRY, A, {operation: `lossy-${Math.random()}`}))
      expect(e.message).toContain('did not return the record it had just saved')
    }
    expect(w.posted('/forward')).toEqual([])
    expect(ran(A)).toBe(0)
  })
  it('that returns its fields in another order is a good store', async () => {
    const ran = runs(), turned = (v: unknown): unknown => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, turned(x)])) : v
    const relay = submitter({store: failing({load: async key => turned(await w.store.load(key))})})
    const first = await relay.submit(REGISTRY, A, one)
    expect(await relay.submit(REGISTRY, A, one)).toEqual(first)
    expect(ran(A)).toBe(1)
  })
  it('that fails to save or load ends the call with its own error, with nothing sent, and the next call goes on', async () => {
    const ran = runs(), down = () => Promise.reject(new Error('database is away'))
    for (const store of [failing({save: down}), failing({load: down})]) expect((await failed(submitter({store}).submit(REGISTRY, A, one))).message).toContain('database is away')
    expect(w.posted('/forward')).toEqual([])
    await submitter().submit(REGISTRY, A, one)
    expect(ran(A)).toBe(1)
  })
  describe('that returns nothing for a record it holds', () => {
    it('pays once: the retry signs nothing and says what is wrong with the store', async () => {
      await w.client().writer.fundSlot(SLOT, 100n, one)
      forgetRelayLanes()
      const c = w.client({store: forgetful(w.store)})
      expect((await failed(c.writer.fundSlot(SLOT, 100n, one))).message).toMatch(/returned no record of operation "one", but it holds one\. Nothing was signed or sent/)
      expect(c.signTypedData).not.toHaveBeenCalled()
      forgetRelayLanes()
      await w.client().writer.fundSlot(SLOT, 100n, one)
      expect(w.chain.credit).toBe(100n)
    })
    it('signs no second request in a submitter, whether the first one ran or not', async () => {
      const ran = runs()
      await submitter().submit(REGISTRY, A, one)
      forgetRelayLanes()
      const posts = w.posted('/forward').length
      expect((await failed(submitter({store: forgetful(w.store)}).submit(REGISTRY, A, one))).message).toContain('but it holds one')
      expect(w.posted('/forward')).toHaveLength(posts)
      expect(ran(A)).toBe(1)
    })
  })
  it('goes on with a name that was claimed by a process that ended before it saved anything', async () => {
    const ran = runs()
    expect(await w.store.claim(relayOperationKey(CHAIN_ID, owner.address, one))).toBe(true)
    await submitter().submit(REGISTRY, A, one)
    expect(await w.store.claim(relayOperationKey(CHAIN_ID, owner.address, two))).toBe(true)
    await w.client().writer.fundSlot(SLOT, 100n, two)
    expect(ran(A)).toBe(1)
    expect(w.chain.credit).toBe(100n)
  })
  it('that fails to save only the result: the caller still gets the receipt of what ran, and a retry after a restart the same', async () => {
    const ran = runs()
    const relay = submitter({store: failing({save: async (key, record) => { if ((record as {receipt?: unknown}).receipt) throw new Error('database is away'); await w.store.save(key, record) }})})
    const receipt = await relay.submit(REGISTRY, A, one)
    forgetRelayLanes()
    expect((await submitter().submit(REGISTRY, A, one)).id).toBe(receipt.id)
    expect(ran(A)).toBe(1)
  })
  it('that loses the record of a request this process sent: no other is signed in its place', async () => {
    const ran = runs(), relay = submitter(), attempt = await unknown(relay, A)
    w.stored.records.clear()
    const e = await failed(submitter().submit(REGISTRY, A, one)) as RelayOutcomeUnknownError
    expect(e).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(e.attempt.id).toBe(attempt.id)
    expect(e.message).toContain('no longer returns the record')
    expect(ran(A)).toBe(0)
  })
  it('that cannot be read on a retry: the request that is out is named, whatever failed', async () => {
    runs()
    const attempt = await unknown(submitter(), A)
    const e = await failed(submitter({store: failing({load: () => Promise.reject(new Error('database is away'))})}).submit(REGISTRY, A, one)) as RelayOutcomeUnknownError
    expect(e).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(e.attempt.id).toBe(attempt.id)
    expect(e.message).toContain('database is away')
  })
  it('that writes late cannot replace the record of a later request', async () => {
    const ran = runs(), g = gate()
    let slow = true
    const store = failing({save: async (key, record) => { if (slow) { slow = false; await g.p } await w.store.save(key, record) }})
    const first = failed(submitter({store}, 200).submit(REGISTRY, A, one))
    // Past its limit and not ended: an application that shares its lock between processes still holds it.
    expect(await Promise.race([first, new Promise(resolve => setTimeout(() => { resolve('still running') }, 400))])).toBe('still running')
    expect(w.posted('/forward')).toEqual([])
    const retry = submitter({store}, 3000).submit(REGISTRY, A, one)
    await new Promise(resolve => setTimeout(resolve, 30))
    g.open()
    expect((await first).message).toBe('Relay deadline exceeded')
    const receipt = await retry
    const record = w.stored.records.get(relayOperationKey(CHAIN_ID, owner.address, one)) as {attempt: {id: Hex}; receipt: {id: Hex}}
    expect(record.attempt.id).toBe(receipt.id)
    expect(record.receipt.id).toBe(receipt.id)
    expect(ran(A)).toBe(1)
  })
  it('that an application wraps anew for each call is still one store: a write of the first call that ends late replaces nothing', async () => {
    const ran = runs(), g = gate()
    const first = failed(submitter({store: failing({save: async (key, record) => { await g.p; await w.store.save(key, record) }})}, 200).submit(REGISTRY, A, one))
    await new Promise(resolve => setTimeout(resolve, 300))
    const retry = submitter({store: failing({})}, 3000).submit(REGISTRY, A, one)
    await new Promise(resolve => setTimeout(resolve, 30))
    g.open()
    expect(await first).not.toBeInstanceOf(RelayOutcomeUnknownError)
    const {id} = await retry
    await new Promise(resolve => setTimeout(resolve, 30))
    forgetRelayLanes()
    expect((await submitter({store: failing({})}).submit(REGISTRY, A, one)).id).toBe(id)
    expect(ran(A)).toBe(1)
  })
  it('that returns another record is refused: of another operation, damaged, or with a request nobody signed', async () => {
    runs()
    await submitter().submit(REGISTRY, A, one)
    const key = relayOperationKey(CHAIN_ID, owner.address, one), good = structuredClone(w.stored.records.get(key)) as {attempt: RelayAttempt; receipt?: {id: string}}
    const bad: unknown[] = [{...good, operation: 'two'}, {...good, schemaVersion: 2}, {...good, attempt: undefined}, {...good, receipt: {...good.receipt, id: '0x00'}}, 'text', 7,
      {...good, attempt: {...good.attempt, request: {...good.attempt.request, nonce: 9}}}, {...good, attempt: {...good.attempt, request: {...good.attempt.request, signature: `0x${'11'.repeat(65)}`}}}]
    for (const record of bad) {
      w.stored.records.set(key, record)
      const relay = submitter(), posts = w.posted('/forward').length
      expect(await failed(relay.submit(REGISTRY, A, one)), JSON.stringify(record).slice(0, 80)).toBeInstanceOf(Error)
      expect(relay.signed).not.toHaveBeenCalled()
      expect(w.posted('/forward')).toHaveLength(posts)
    }
  })
})

describe('the payments of a write client', () => {
  const held = () => { w.relayer.holdForward = true }
  it.each(['fundSlot', 'redeemTsra'] as const)('%s: a retry pays once and returns the same two transactions, before and after a restart', async method => {
    const pay = (of: {operation: string}) => { const {writer} = w.client({timeoutMs: 1000}); return method === 'fundSlot' ? writer.fundSlot(SLOT, 100n, of) : writer.redeemTsra(100n, 0n, of) }
    const paid = () => method === 'fundSlot' ? w.chain.credit : w.chain.redeemed
    held()
    expect(await failed(pay(one))).toBeInstanceOf(RelayOutcomeUnknownError)
    await w.release(); w.relayer.holdForward = false
    // The log of the allowance is not needed: the record names its transaction.
    w.chain.logQueries.length = 0
    const approvals = w.chain.approvals.splice(0)
    const [a, b] = await Promise.all([pay(one), pay(one)])
    forgetRelayLanes()
    const c = await pay(one)
    expect(b.approveTx).toBe(a.approveTx)
    expect(c.approveTx).toBe(a.approveTx)
    expect(a.approveTx).toBe(approvals[0]!.transactionHash)
    expect(paid()).toBe(100n)
    expect(w.posted('/raw')).toHaveLength(1)
    await pay(two)
    expect(paid()).toBe(200n)
  })
  it('fundSlot: retries of a request that never ran pay once, also behind another operation and after a restart', async () => {
    for (const restart of [false, true]) {
      vi.restoreAllMocks(); w = createRelayWorld(holder); forgetRelayLanes(); runs(); held()
      expect(await failed(w.client({timeoutMs: 1000}).writer.fundSlot(SLOT, 100n, one))).toBeInstanceOf(RelayOutcomeUnknownError)
      lapse()
      if (restart) forgetRelayLanes()
      const {writer} = w.client({timeoutMs: 1000})
      await Promise.all([submitter().submit(REGISTRY, B, two), writer.fundSlot(SLOT, 100n, one), writer.fundSlot(SLOT, 100n, one)])
      expect(w.chain.credit).toBe(100n)
    }
  })
  it('refuses a name that was used for another amount, slot or method', async () => {
    const {writer, signTypedData} = w.client()
    await writer.fundSlot(SLOT, 100n, one)
    signTypedData.mockClear()
    for (const call of [() => writer.fundSlot(SLOT, 101n, one), () => writer.fundSlot(hash('a1'), 100n, one), () => writer.redeemTsra(100n, 0n, one), () => writer.cancelSlot(SLOT, one),
      () => writer.createSlot({rule: 'verify:demo', k: 2, n: 3, mode: 'frost', ...one})]) expect(await failed(call())).toBeInstanceOf(RelayOperationConflictError)
    expect(signTypedData).not.toHaveBeenCalled()
    expect(w.chain.credit).toBe(100n)
  })
  it('needs a name for every relayed write, and refuses one without a relay', async () => {
    const methods = (writer: ReturnType<RelayWorld['client']>['writer']) => (of?: {operation: string}): Record<string, () => Promise<unknown>> => ({
      createSlot: () => writer.createSlot({rule: 'verify:demo', k: 2, n: 3, mode: 'frost', ...of}), createSlotCommitReveal: () => writer.createSlotCommitReveal({rule: 'verify:demo', k: 2, n: 3, mode: 'frost', ...of}),
      fundSlot: () => writer.fundSlot(SLOT, 1n, of), redeemTsra: () => writer.redeemTsra(1n, 0n, of), buyTsra: () => writer.buyTsra(1n, 1n, of), cancelSlot: () => writer.cancelSlot(SLOT, of), renewSlot: () => writer.renewSlot(SLOT, of),
      setVerifierPolicy: () => writer.setVerifierPolicy(SLOT, 3, 2, undefined, of), setRulePolicy: () => writer.setRulePolicy(SLOT, {admin: owner.address, timelockSecs: 1}, of), proposeRuleUpdate: () => writer.proposeRuleUpdate({slotId: SLOT, rule: 'verify:demo', ruleSalt: hash('06')}, of),
      endorseRuleUpdate: () => writer.endorseRuleUpdate(SLOT, of), vetoRuleUpdate: () => writer.vetoRuleUpdate(SLOT, of), activateRuleUpdate: () => writer.activateRuleUpdate(SLOT, of), proposeSlotTransfer: () => writer.proposeSlotTransfer(SLOT, REGISTRY, of),
      withdrawSlotTransfer: () => writer.withdrawSlotTransfer(SLOT, of), acceptSlotTransfer: () => writer.acceptSlotTransfer(SLOT, of), proposeRuleAdminTransfer: () => writer.proposeRuleAdminTransfer(SLOT, REGISTRY, of),
      withdrawRuleAdminTransfer: () => writer.withdrawRuleAdminTransfer(SLOT, of), acceptRuleAdminTransfer: () => writer.acceptRuleAdminTransfer(SLOT, of), lockKeyRotation: () => writer.lockKeyRotation(SLOT, of)})
    const relayed = w.client(), direct = w.client({relay: false})
    for (const [method, call] of Object.entries(methods(relayed.writer)())) expect((await failed(call())).message, method).toMatch(new RegExp(`^${method}: a relayed call needs .operation.`))
    for (const [method, call] of Object.entries(methods(direct.writer)(one))) expect((await failed(call())).message, method).toMatch(new RegExp(`^${method}: .operation. names a relayed call, and this write client has no relay`))
    for (const c of [relayed, direct]) for (const spy of [c.signTypedData, c.signMessage, c.writeContract, c.sendTransaction]) expect(spy).not.toHaveBeenCalled()
    expect(w.stored.records.size).toBe(0)
  })
})

describe('a step whose effect the chain shows', () => {
  // What must hold before a step no longer holds after it: a retry is not judged by it.
  it('returns the result of the hand-off, the amendment and the lock that ran, also when later steps changed the slot', async () => {
    const other = address('77'), ZERO = address('00')
    const slot = {creator: owner.address as string, pendingCreator: ZERO as string, ruleAdmin: owner.address as string, pendingRuleAdmin: ZERO as string}
    w.chain.registry = (_from, data) => {
      const c = decodeFunctionData({abi: keyRegistryAbi, data})
      if (c.functionName === 'proposeCreator') slot.pendingCreator = c.args[1]
      if (c.functionName === 'proposeRuleAdmin') slot.pendingRuleAdmin = c.args[1]
    }
    w.chain.reads = ({functionName}) => {
      if (functionName === 'getKeySlot') return {exists: true, cancelled: false, creator: slot.creator, publicKey: '0x', mode: 0}
      if (functionName === 'pendingCreator') return slot.pendingCreator
      if (functionName === 'pendingRuleAdmin') return slot.pendingRuleAdmin
      if (functionName === 'rulePolicies' || functionName === 'rulePolicy') return [slot.ruleAdmin, ZERO, 0]
      if (functionName === 'balanceOf') return 5n
      return undefined
    }
    node().getCode = async () => '0x'
    const {writer} = w.client()
    const first = await writer.proposeSlotTransfer(SLOT, other, one).catch((e: unknown) => e as Error)
    if (first instanceof Error) throw first
    expect((await writer.proposeSlotTransfer(SLOT, other, one)).txHash).toBe(first.txHash)
    // The offer was accepted since: it is still the result of this operation.
    slot.creator = other; slot.pendingCreator = ZERO
    expect((await w.client().writer.proposeSlotTransfer(SLOT, other, one)).txHash).toBe(first.txHash)
    expect(await failed(writer.proposeSlotTransfer(SLOT, other, two))).toMatchObject({code: 'not-creator'})
    expect(w.posted('/forward')).toHaveLength(1)
  })
})

describe('a slot creation', () => {
  const DEPOSIT = 500n, args = {rule: 'verify:demo', k: 2, n: 3, mode: 'frost' as const}, seeds = {accountantUrls: ['http://localhost:1'], slotSeedRetryMs: 1}
  let commits: Hex[], created: {slotId: Hex; ruleCommitment: Hex}[], accountant: number
  beforeEach(() => {
    commits = []; created = []; accountant = 0
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network'))
    const key = REGISTRY.toLowerCase()
    w.chain.registry = (_from, data) => {
      const c = decodeFunctionData({abi: keyRegistryAbi, data}) as {functionName: string; args: readonly Hex[]}
      if (/^(createKeySlot|revealKeySlot)/.test(c.functionName)) {
        if (created.some(s => s.slotId === c.args[0])) throw new Error('SlotAlreadyExists')
        created.push({slotId: c.args[0]!, ruleCommitment: c.args[1]!}); return
      }
      if (!c.functionName.startsWith('commitKeySlot')) throw new Error(`unexpected ${c.functionName}`)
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
      if (functionName === 'commitSeedDigest') return hash('aa')
      if (functionName === 'computeCommitment') return keccak256(encodeAbiParameters([{type: 'bytes32'}, {type: 'bytes32'}, {type: 'bytes32'}], [a![0] as Hex, a![1] as Hex, a![5] as Hex]))
      if (functionName === 'slotCommits') return commits.includes(a![0] as Hex) ? [2n, 5n, owner.address, created.length > 0, 100, 2] : [0n, 0n, address('00'), false, 0, 0]
      return undefined
    }
  })
  /** The accountant signs a seed for the commitment, and counts how often it was asked. */
  const seeded = () => vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => { accountant++; return new Response(JSON.stringify({commitment: (JSON.parse(init!.body as string) as {commitment: Hex}).commitment, digest: hash('aa'), signature: `0x${'cd'.repeat(64)}`}), {status: 200, headers: {'content-type': 'application/json'}}) })
  const creator = () => w.client({timeoutMs: 1000}).writer

  it('createSlot: retries made together or after a restart create one slot, with the ids and the secret salt of the first call', async () => {
    w.relayer.holdForward = true
    expect(await failed(creator().createSlot({...args, ...one}))).toBeInstanceOf(RelayOutcomeUnknownError)
    await w.release(); w.relayer.holdForward = false
    const [a, b] = await Promise.all([creator().createSlot({...args, ...one}), creator().createSlot({...args, ...one})])
    forgetRelayLanes()
    const c = await creator().createSlot({...args, ...one})
    expect(new Set([a, b, c].map(r => `${r.slotId} ${r.ruleSalt} ${r.txHash}`)).size).toBe(1)
    expect(created).toEqual([{slotId: a.slotId, ruleCommitment: ruleCommitment(a.ruleSalt, 'verify:demo')}])
    // The next order is a new slot.
    const next = await creator().createSlot({...args, ...two})
    expect(next.slotId).not.toBe(a.slotId)
    expect(created).toHaveLength(2)
  })
  it('createSlotCommitReveal: a retry after an unknown commit pays no second deposit, before and after a restart, and whoever reads the outcome first', async () => {
    const tsra = w.chain.tsra
    w.relayer.holdForward = true
    const {attempt} = await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one})) as RelayOutcomeUnknownError
    await w.release(); w.relayer.holdForward = false
    const h = hold('readContract', q => (q as {functionName: string}).functionName === 'randomBeacon')
    const retry = failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))
    await h.reached()
    expect((await reconcileRelayAttempt(reader(), attempt)).receipt).toBeDefined()
    h.open()
    expect(await retry).toMatchObject({name: 'SlotSeedUnavailableError', detail: {committed: true}})
    forgetRelayLanes()
    expect(await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))).toMatchObject({name: 'SlotSeedUnavailableError', detail: {committed: true}})
    expect(commits).toHaveLength(1)
    expect(w.chain.tsra).toBe(tsra - DEPOSIT)
    expect(w.posted('/raw')).toHaveLength(1)
  })
  it('createSlotCommitReveal: a retry after an unknown reveal returns the slot without asking the accountants again', async () => {
    seeded()
    const forward = creator()
    // The commit runs; the reveal is accepted and not executed.
    const real = w.chain.registry!
    w.chain.registry = (from, data) => { real(from, data); w.relayer.holdForward = true }
    const first = await failed(forward.createSlotCommitReveal({...args, ...seeds, ...one}))
    expect(first, first.stack).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(commits).toHaveLength(1)
    expect(created).toHaveLength(0)
    await w.release(); w.relayer.holdForward = false
    const asked = accountant
    forgetRelayLanes()
    const a = await creator().createSlotCommitReveal({...args, ...seeds, ...one}), b = await creator().createSlotCommitReveal({...args, ...seeds, accountantUrls: [], ...one})
    expect(b).toEqual(a)
    expect(a.depositApproveTx).toBe(w.chain.approvals[0]!.transactionHash)
    expect(created).toEqual([{slotId: a.slotId, ruleCommitment: ruleCommitment(a.ruleSalt, 'verify:demo')}])
    expect(accountant).toBe(asked)
    expect(commits).toHaveLength(1)
    // The commitment does not cover the authorization family: another one under the same name is refused, not ignored.
    expect(await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one, authType: 'oid4vp'}))).toBeInstanceOf(RelayOperationConflictError)
  })
  it('refuses a name with other ids, other parameters or the other way of creating, and saves the ids before anything is signed', async () => {
    const ids = {slotId: hash('04'), salt: hash('05'), ruleSalt: hash('06')}, c = w.client({timeoutMs: 1000})
    c.signTypedData.mockRejectedValue(new Error('declined'))
    expect((await failed(c.writer.createSlot({...args, ...ids, ...one}))).message).toContain('declined')
    expect([...w.stored.records.values()].filter(r => (r as {kind: string}).kind !== 'request')).toEqual([{schemaVersion: 1, kind: 'creation', operation: 'one', method: 'createSlot', ...ids, args: expect.stringMatching(/^0x[0-9a-f]{64}$/) as string},
      // The name of the one call of it, taken before the wallet was asked.
      {claimed: true}])
    for (const name of ['slotId', 'salt', 'ruleSalt'] as const) expect(await failed(creator().createSlot({...args, ...ids, [name]: hash('09'), ...one})), name).toBeInstanceOf(RelayOperationConflictError)
    expect(await failed(creator().createSlotCommitReveal({...args, ...seeds, ...one}))).toBeInstanceOf(RelayOperationConflictError)
    expect(await failed(creator().fundSlot(SLOT, 1n, one))).toBeInstanceOf(RelayOperationConflictError)
    // Without ids the retry gets the saved ones.
    expect((await creator().createSlot({...args, ...one})).slotId).toBe(ids.slotId)
    expect(await failed(creator().createSlot({...args, rule: 'verify:other', ...one}))).toBeInstanceOf(RelayOperationConflictError)
    expect(created).toHaveLength(1)
  })
  it('creates no second slot when the store returns nothing for the record it holds, and keeps the ids of the first', async () => {
    const created = await creator().createSlot({...args, ...one})
    forgetRelayLanes()
    const c = w.client({timeoutMs: 1000, store: forgetful(w.store)})
    expect((await failed(c.writer.createSlot({...args, ...one}))).message).toContain('but it holds one')
    expect(c.signTypedData).not.toHaveBeenCalled()
    forgetRelayLanes()
    expect((await creator().createSlot({...args, ...one})).slotId).toBe(created.slotId)
  })
  it('signs nothing when the store cannot keep the ids', async () => {
    const c = w.client({timeoutMs: 1000, store: {load: async () => undefined, claim: async () => true, save: async () => {}}})
    expect((await failed(c.writer.createSlotCommitReveal({...args, ...seeds, ...one}))).message).toContain('did not return the record it had just saved')
    expect(c.signTypedData).not.toHaveBeenCalled()
    expect(c.signMessage).not.toHaveBeenCalled()
  })
})
