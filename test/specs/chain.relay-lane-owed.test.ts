import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Hex} from 'viem'
import {createRegisteredRelaySubmitter, RelayOutcomeUnknownError, RelaySignerBusyError, type RegisteredRelayConfig} from '../../src/chain/registeredRelay.js'
import {authenticateApprovedService} from '../../src/chain/serviceIdentity.js'
import {relayOperationKey, type RelayStore} from '../../src/chain/relayOperation.js'
import {createRelaySession, createRelaySessionKey} from '../../src/chain/relaySession.js'
import {createTasraChainClient} from '../../src/chain/client.js'
import {forgetRelayLanes, relayLaneCount} from '../../src/internal/relayLanes.js'
import {CHAIN_ID, createRelayWorld, REGISTRY, SETTLEMENT, SLOT, SPONSOR_SLOT, TOKEN, CURVE, hash, owner, type RelayWorld} from '../support/relayWorld.js'

const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))

// What a call is owed, whatever the other calls of its signer do: its own result, the truth about a
// signed request of its own, and an end.
let w: RelayWorld
beforeEach(() => { w = createRelayWorld(holder) })
afterEach(() => { vi.mocked(authenticateApprovedService).mockReset() })
const failed = async (p: Promise<unknown>): Promise<Error> => p.then(() => { throw new Error('did not fail') }, e => e as Error)
const reader = () => createTasraChainClient({rpcUrl: 'http://localhost:1', chainId: CHAIN_ID, addresses: {KeyRegistry: REGISTRY, ServiceRegistry: REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN, BondingCurve: CURVE}})
const A = '0xaaaa0001' as Hex, B = '0xbbbb0002' as Hex
const a = {operation: 'a'}, b = {operation: 'b'}
const submitter = (over: Partial<RegisteredRelayConfig> = {}, timeoutMs = 300) => {
  const c = w.client({timeoutMs, relay: 'forward'})
  return createRegisteredRelaySubmitter(reader(), {...c.relay, ...over} as RegisteredRelayConfig, c.wallet as never)
}

const unknownA = async (over: Partial<RegisteredRelayConfig> = {}) => {
  const relay = submitter(over)
  w.relayer.holdForward = true
  const error = await failed(relay.submit(REGISTRY, A, a)) as RelayOutcomeUnknownError
  expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
  return {relay, attempt: error.attempt}
}

describe('a request that ran while another call was being made', () => {
  const funded = async () => {
    const one = w.client({timeoutMs: 400, relay: 'forward'})
    w.relayer.holdForward = true
    expect(await failed(one.writer.fundSlot(SLOT, 100n, {operation: 'top-up'}))).toBeInstanceOf(RelayOutcomeUnknownError)
    await w.release()
    expect(w.chain.credit).toBe(100n)
    return one
  }
  it('is reported by reconcileRelay until another call is made, once', async () => {
    const one = await funded()
    expect((await one.writer.reconcileRelay())?.receipt).toBeDefined()
    expect(await one.writer.reconcileRelay()).toBeUndefined()
    expect(relayLaneCount()).toBe(0)
  })
  it.each([false, true])('is returned under its name, and is not paid twice (other write client: %s)', async other => {
    const one = await funded()
    await one.writer.cancelSlot(hash('b1'), {operation: 'cancel'})
    const asked = (other ? w.client({timeoutMs: 400, relay: 'forward'}) : one).writer
    const first = await asked.fundSlot(SLOT, 100n, {operation: 'top-up'})
    expect((await one.writer.fundSlot(SLOT, 100n, {operation: 'top-up'})).fundTx).toBe(first.fundTx)
    expect(w.chain.credit).toBe(100n)
    expect(relayLaneCount()).toBe(0)
    await one.writer.fundSlot(SLOT, 100n, {operation: 'next-top-up'})
    expect(w.chain.credit).toBe(200n)
  })
  it('outlives an undecided request that the same submitter signs later: each name has its own result', async () => {
    const {relay, attempt} = await unknownA()
    await w.release()
    w.relayer.holdForward = true
    const second = await failed(relay.submit(REGISTRY, B, b)) as RelayOutcomeUnknownError
    expect(second.attempt.id).not.toBe(attempt.id)
    // The submitter names the last one it signed.
    expect(relay.pendingAttempt()?.id).toBe(second.attempt.id)
    await w.release()
    expect([(await relay.submit(REGISTRY, B, b)).id, (await relay.submit(REGISTRY, A, a)).id]).toEqual([second.attempt.id, attempt.id])
    expect(w.chain.executions).toHaveLength(2)
    expect(relayLaneCount()).toBe(0)
  })
})

describe('a session key that does not answer', () => {
  it('ends its own call and lets the next submitter of the signer go on', async () => {
    const key = await createRelaySessionKey(), c = w.client({relay: 'forward'})
    const stuck = createRelaySession({chainId: CHAIN_ID, slotId: SPONSOR_SLOT, key: {...key, sign: () => new Promise(() => {})}, authorize: c.authorize as never})
    const one = submitter({session: stuck}, 200), two = submitter()
    const first = failed(one.submit(REGISTRY, A, a)), second = two.submit(REGISTRY, B, b)
    // It was never sent, so it is a plain failure and holds nobody.
    expect(await first).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect((await second).txHash).toBeDefined()
  })
})

describe('a call with a signed request of its own', () => {
  it('is never told that nothing of it was signed, while another request holds the signer', async () => {
    const {attempt} = await unknownA()
    await w.release()
    w.chain.logsLost = true
    w.relayer.holdForward = true
    expect(await failed(submitter().submit(REGISTRY, B, b))).toBeInstanceOf(RelayOutcomeUnknownError)
    const error = await failed(submitter().submit(REGISTRY, A, a)) as RelayOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.attempt.id).toBe(attempt.id)
  })
  it('is told its own unknown outcome when only the store knows the request', async () => {
    const {attempt} = await unknownA()
    forgetRelayLanes()
    const other = await failed(submitter().submit(REGISTRY, B, b)) as RelayOutcomeUnknownError
    const sends = w.relayer.held.forward.length
    const error = await failed(submitter().submit(REGISTRY, A, a)) as RelayOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.attempt.id).toBe(attempt.id)
    expect(error.message).toContain(other.attempt.id)
    expect(w.relayer.held.forward.length).toBe(sends)
  })
  it('fails as unknown when its retry cannot reach a relayer', async () => {
    const {relay, attempt} = await unknownA()
    vi.mocked(authenticateApprovedService).mockRejectedValue(new Error('down'))
    const error = await failed(relay.submit(REGISTRY, A, a)) as RelayOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.attempt.id).toBe(attempt.id)
  })
  it('asking about a spent request that nothing accounts for does not stop the asker', async () => {
    await unknownA()
    await w.release()
    w.chain.logsLost = true
    const asker = submitter()
    expect(await failed(asker.standing(REGISTRY, A, a))).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(asker.pendingAttempt()).toBeUndefined()
    w.relayer.holdForward = true
    // The other call is signed and sent: its own outcome is what is unknown, not the first request's.
    const error = await failed(asker.submit(REGISTRY, B, b)) as RelayOutcomeUnknownError
    expect(error.attempt.request.data).toBe(B)
  })
})

describe('a forwarder nonce that moved back', () => {
  it('frees the signer once the deadline has passed, and not before', async () => {
    w.chain.forwarderNonce = 5n
    await unknownA()
    w.relayer.held.forward.length = 0
    w.relayer.holdForward = false
    w.chain.forwarderNonce = 4n
    const two = submitter({}, 1000)
    expect(await failed(two.submit(REGISTRY, B, b))).toBeInstanceOf(RelaySignerBusyError)
    w.chain.ahead += 4000
    expect(await two.standing(REGISTRY, B, b)).toEqual({state: 'free'})
    w.chain.ahead -= 4000
    expect((await two.submit(REGISTRY, B, b)).txHash).toBeDefined()
  })
})

describe('a store write that outlives its call', () => {
  it('ends before the same call reads the store again, so it never replaces a later record', async () => {
    const order: string[] = [], call = relayOperationKey(CHAIN_ID, owner.address, a)
    let finish = () => {}, slow = true
    const store: RelayStore = {
      load: async key => { if (key === call) order.push('read'); return w.store.load(key) },
      claim: w.store.claim,
      save: async (key, record) => {
        if (key !== call) return w.store.save(key, record)
        if (slow) { slow = false; await new Promise<void>(resolve => { finish = resolve }) }
        await w.store.save(key, record)
        order.push('saved')
      },
    }
    const relay = submitter({store}, 1000)
    const first = failed(relay.submit(REGISTRY, A, a))
    await new Promise(resolve => setTimeout(resolve, 1_200))
    expect(order).toEqual(['read'])
    // It was never sent, so it holds nobody.
    expect(relayLaneCount()).toBe(0)
    const again = relay.submit(REGISTRY, A, a)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(order).toEqual(['read'])
    finish()
    expect(await first).not.toBeInstanceOf(RelayOutcomeUnknownError)
    const receipt = await again
    // The late record is the one that is found and that the result belongs to, or it was replaced by the one that was sent.
    expect(order.slice(0, 3)).toEqual(['read', 'saved', 'read'])
    expect([...w.stored.records.values()].filter(r => (r as {kind: string}).kind === 'call')).toMatchObject([{attempt: {id: receipt.id}, receipt: {id: receipt.id}}])
    expect(w.chain.executions).toHaveLength(1)
  })
})

describe('the journal of a step', () => {
  const policy = async (hold: boolean) => {
    const one = w.client({timeoutMs: 400, relay: 'forward'}), two = w.client({timeoutMs: 400, relay: 'forward'})
    if (hold) { w.relayer.holdForward = true; await failed(one.writer.cancelSlot(hash('b1'), {operation: 'cancel'})) }
    const events: string[] = []
    const error = await two.writer.setVerifierPolicy(SLOT, 3, 2, async event => { events.push(event.phase) }, {operation: 'policy'}).then(() => undefined, (e: Error) => e)
    return {events, error: error?.name}
  }
  it('records nothing for a step that is refused because another request holds the signer', async () => {
    expect(await policy(true)).toEqual({events: [], error: 'RelaySignerBusyError'})
  })
  it('records a step before it is signed when the signer is free', async () => {
    expect(await policy(false)).toEqual({events: ['submitting', 'submitted', 'confirmed'], error: undefined})
  })
  it('records a step before the wallet sends it when there is no relay, and sends nothing when the record fails', async () => {
    const one = w.client({relay: false}), order: string[] = []
    one.writeContract.mockImplementation((async () => { order.push('sent'); throw new Error('the wallet declined') }) as never)
    await expect(one.writer.setVerifierPolicy(SLOT, 3, 2, async event => { order.push(event.phase) })).rejects.toThrow('the wallet declined')
    expect(order).toEqual(['submitting', 'sent'])
    await expect(one.writer.setVerifierPolicy(SLOT, 3, 2, async () => { throw new Error('disk full') })).rejects.toThrow('disk full')
    expect(order).toEqual(['submitting', 'sent'])
  })
  it('records a step whose earlier request has an unknown outcome', async () => {
    const {relay} = await unknownA(), journal = vi.fn(async () => {})
    w.chain.logsLost = true
    await w.release()
    expect(await failed(relay.submit(REGISTRY, A, {...a, journal}))).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(journal).toHaveBeenCalledTimes(1)
  })
  it('signs nothing when it fails, and keeps an earlier result to be asked for again', async () => {
    const {relay, attempt} = await unknownA()
    await w.release()
    const sends = w.relayer.posts.length
    expect((await failed(relay.submit(REGISTRY, A, {...a, journal: async () => { throw new Error('disk full') }}))).message).toBe('disk full')
    expect((await relay.submit(REGISTRY, A, a)).id).toBe(attempt.id)
    expect((await failed(relay.submit(REGISTRY, B, {...b, journal: async () => { throw new Error('disk full') }}))).message).toBe('disk full')
    expect(w.relayer.posts.length).toBe(sends)
  })
})
