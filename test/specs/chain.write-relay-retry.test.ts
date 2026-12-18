// An unknown outcome followed by a retry, with the real parts behind the write client: what a second
// write client (a restart, a second tab, the application layer's next call) does about a permit or a
// forwarded request the first one left undecided.
//
// The chain and the relayer are the test's (test/support/relayWorld.ts); the write clients, both
// relay submitters, the relay sessions and the permit helper are the real ones.
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Hex} from 'viem'
import {authenticateApprovedService} from '../../src/chain/serviceIdentity.js'
import {createTasraChainClient} from '../../src/chain/client.js'
import {reconcileRelayedPermit, type RelayPermitRecord} from '../../src/chain/relayPermit.js'
import {RelayOutcomeUnknownError, RelaySignerBusyError, RelaySupersededError} from '../../src/chain/registeredRelay.js'
import {relayPermitKey, type RelayStore} from '../../src/chain/relayOperation.js'
import type {TasraApplication} from '../../src/app/client.js'
import {createMemoryStore} from '../../src/app/memory-store.js'
import {relayedTransfer} from '../../src/app/relayed-transfer.js'
import {createLocalWallet} from '../../src/app/wallet.js'
import {TasraError} from '../../src/errors.js'
import {forgetRelayLanes} from '../../src/internal/relayLanes.js'
import {address, CHAIN_ID, createRelayWorld, CURVE, FORWARDER, hash, lower, owner, REGISTRY, SETTLEMENT, SLOT, TOKEN, type RelayWorld} from '../support/relayWorld.js'

const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))

/** Where the store keeps the owner's last permit on the token. */
const PERMIT = relayPermitKey(CHAIN_ID, TOKEN, owner.address)
let w: RelayWorld
beforeEach(() => { w = createRelayWorld(holder) })
afterEach(() => { vi.useRealTimers() })

const failure = (settled: Promise<unknown>) => settled.then(() => { throw new Error('the call went through') }, (e: unknown) => e as Error)
const permitNonces = async () => (await Promise.all(w.posted('/v1/relay/raw').map(r => w.permitNonceOf(r.data as Hex)))).map(String)
const reader = () => createTasraChainClient({rpcUrl: 'http://localhost:1', addresses: {}, chainId: CHAIN_ID})
const within = <T>(ms: number, work: Promise<T>): Promise<T | 'still waiting'> => Promise.race([work, new Promise<'still waiting'>(resolve => { setTimeout(() => { resolve('still waiting') }, ms) })])
/** What the wallet was asked to sign and what reached the relayer, for the whole world. */
const asked = (c: {signTypedData: {mock: {calls: unknown[]}}; signMessage: {mock: {calls: unknown[]}}}) => ({rawPosts: w.posted('/v1/relay/raw').length, forwardNonces: w.posted('/v1/relay/forward').map(f => f.nonce),
  permitNonce: w.chain.permitNonce, typed: c.signTypedData.mock.calls.length, messages: c.signMessage.mock.calls.length})
/** A forward request of the owner for `nonce` that did not pass through this process: another process, another device signed it. */
async function signedElsewhere(nonce: bigint, deadline: number) {
  const message = {from: owner.address, to: REGISTRY, value: 0n, gas: 50_000n, nonce, deadline, data: '0xfeedbeef' as Hex}
  const signature = await owner.signTypedData({domain: {name: 'KeykeeperForwarder', version: '1', chainId: CHAIN_ID, verifyingContract: FORWARDER},
    types: {ForwardRequest: [{name: 'from', type: 'address'}, {name: 'to', type: 'address'}, {name: 'value', type: 'uint256'}, {name: 'gas', type: 'uint256'}, {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint48'}, {name: 'data', type: 'bytes'}]},
    primaryType: 'ForwardRequest', message})
  return {from: owner.address, to: REGISTRY, value: '0' as const, gas: 50_000, nonce: Number(nonce), deadline, data: message.data, signature, label: 'other'}
}

describe('a relayed permit left undecided, and the next call', () => {
  it('signs no second permit from the same write client while the first is undecided', async () => {
    const c = w.retrying({timeoutMs: 700})
    w.relayer.holdRaw = true
    expect((await failure(c.writer.fundSlot(SLOT, 700n))).name).toBe('RelayRawOutcomeUnknownError')
    expect((await failure(c.writer.fundSlot(SLOT, 700n))).name).toBe('RelayRawOutcomeUnknownError')
    expect(w.posted('/v1/relay/raw')).toHaveLength(1)
    expect(c.signTypedData).toHaveBeenCalledTimes(1)
  })

  it('signs no second permit from a new write client while the stored one is undecided: the wallet is not asked and nothing is sent', async () => {
    const one = w.retrying({timeoutMs: 700})
    w.relayer.holdRaw = true
    expect((await failure(one.writer.fundSlot(SLOT, 700n))).name).toBe('RelayRawOutcomeUnknownError')
    // The signed permit is durable, with the permit it carries, and still undecided on chain: its deadline is minutes away.
    expect(w.stored.permits).toHaveLength(1)
    expect(w.stored.permits[0]).toMatchObject({attempt: {kind: 'raw', request: {to: TOKEN, signer: owner.address}}, permit: {token: TOKEN, owner: owner.address, spender: SETTLEMENT, value: '700', nonce: '7'}})
    expect(w.chain.permitNonce).toBe(7n)
    // What a restart makes, and what the application layer makes on every call: a new write client.
    const two = w.retrying({timeoutMs: 700})
    const second = await failure(two.writer.fundSlot(SLOT, 700n)) as Error & {attempt?: {id: Hex}}
    expect({error: second.name, about: second.attempt?.id, rawPosts: w.posted('/v1/relay/raw').length, permitNonces: await permitNonces(),
      typedSignatures: two.signTypedData.mock.calls.length, messageSignatures: two.signMessage.mock.calls.length, presentations: two.authorize.mock.calls.length})
      .toEqual({error: 'RelayRawOutcomeUnknownError', about: w.stored.permits[0]!.attempt.id, rawPosts: 1, permitNonces: ['7'], typedSignatures: 0, messageSignatures: 0, presentations: 0})
    // The new write client shows the stored request as pending and reads its outcome without sending anything.
    expect(two.writer.pendingRawRelayAttempt()?.id).toBe(w.stored.permits[0]!.attempt.id)
    expect(await two.writer.reconcileRawRelay()).toMatchObject({state: 'undecided'})
    expect(w.posted('/v1/relay/raw')).toHaveLength(1)
  })

  it('goes on from a new write client once the chain shows the stored permit executed: the allowance it set is used and no second permit is signed', async () => {
    const one = w.retrying({timeoutMs: 700})
    w.relayer.holdRaw = true
    await failure(one.writer.fundSlot(SLOT, 700n))
    const two = w.retrying()
    await failure(two.writer.fundSlot(SLOT, 700n))
    await w.release()
    expect(w.chain.permitNonce).toBe(8n)
    expect(await two.writer.reconcileRawRelay()).toMatchObject({state: 'executed'})
    expect(two.writer.pendingRawRelayAttempt()).toBeUndefined()
    // A third write client finds the same record, reads it executed and funds from the allowance that permit set.
    const three = w.retrying()
    const funded = await three.writer.fundSlot(SLOT, 700n)
    expect(await permitNonces()).toEqual(['7'])
    expect(w.chain.permitNonce).toBe(8n)
    expect(funded.approveTx).toBe(w.chain.approvals[0]!.transactionHash)
    expect(three.signMessage).not.toHaveBeenCalled()
    expect(w.chain.credit).toBe(700n)
    expect(three.writeContract).not.toHaveBeenCalled()
  })

  it('goes on from a new write client once the stored permit can no longer run: its deadline passed with the nonce unused', async () => {
    const t0 = Date.now()
    vi.useFakeTimers({now: t0, toFake: ['Date']})
    const one = w.retrying({timeoutMs: 700})
    w.relayer.holdRaw = true
    await failure(one.writer.fundSlot(SLOT, 700n))
    w.relayer.holdRaw = false
    w.relayer.held.raw.length = 0
    // Ten minutes and a second later the token refuses the stored permit in every block.
    vi.setSystemTime(t0 + 601_000)
    const two = w.retrying()
    await two.writer.fundSlot(SLOT, 700n)
    // The owner's nonce never moved, so the new permit is signed for the same one; only one of the two can ever run.
    expect(await permitNonces()).toEqual(['7', '7'])
    expect(w.chain.permitNonce).toBe(8n)
    expect(w.chain.credit).toBe(700n)
  })

  it('refuses a stored record for another owner, token or chain, one whose calldata is not its permit and one whose nonce its signature does not cover', async () => {
    const one = w.retrying({timeoutMs: 700})
    w.relayer.holdRaw = true
    await failure(one.writer.fundSlot(SLOT, 700n))
    const good = structuredClone(w.stored.permits[0]!)
    // Each record is refused for its own reason: what the store was asked for first, then the request, then the permit's signature.
    const elsewhere = 'The stored permit record is for another owner, token or chain'
    const foreign = 'The stored permit record does not carry its own permit in a request signed by its owner'
    const unsigned = 'The stored permit record is not signed by its owner for its nonce'
    const shapeless = 'Invalid stored permit record'
    const tampered: [string, string, (record: RelayPermitRecord) => unknown][] = [
      ['another owner', elsewhere, r => { r.permit.owner = address('ee') }],
      ['another token', elsewhere, r => { r.permit.token = address('ee') }],
      ['another chain', elsewhere, r => { r.attempt.chainId = 1 }],
      ['another token in the request', foreign, r => { r.attempt.request.to = address('ee') }],
      ['another signer of the request', foreign, r => { r.attempt.request.signer = address('ee') }],
      ['another amount than the calldata carries', foreign, r => { r.permit.value = '701' }],
      ['another spender than the calldata carries', foreign, r => { r.permit.spender = address('ee') }],
      ['a forwarded attempt in place of a raw one', foreign, r => { (r.attempt as {kind: string}).kind = 'forward' }],
      ['a nonce the signature does not cover', unsigned, r => { r.permit.nonce = '6' }],
      ['no permit', shapeless, r => { delete (r as Partial<RelayPermitRecord>).permit }],
      ['no request', shapeless, r => { delete (r as Partial<RelayPermitRecord>).attempt }],
      ['a request that is null', shapeless, r => { (r as {attempt: unknown}).attempt = null }],
      ['a request that is not an object', shapeless, r => { (r as {attempt: unknown}).attempt = 'request' }],
    ]
    for (const [what, reason, change] of tampered) {
      const record = structuredClone(good)
      change(record)
      // A record that names another owner, token or chain is not what the store was asked for: this store returns it all the same.
      w.stored.records.set(PERMIT, record)
      const c = w.retrying({timeoutMs: 700})
      const refused = await failure(c.writer.fundSlot(SLOT, 700n))
      expect({what, typed: refused instanceof TasraError, message: refused.message, signatures: c.signTypedData.mock.calls.length + c.signMessage.mock.calls.length, rawPosts: w.posted('/v1/relay/raw').length})
        .toEqual({what, typed: true, message: `fundSlot: the stored permit record could not be settled (${reason}); nothing was signed or sent`, signatures: 0, rawPosts: 1})
    }
    // A store that answers with something that is no record at all is refused the same way.
    for (const nothing of ['record', 7, []] as unknown[]) {
      w.stored.records.set(PERMIT, nothing)
      expect((await failure(w.retrying({timeoutMs: 700}).writer.fundSlot(SLOT, 700n))).message).toBe(`fundSlot: the stored permit record could not be settled (${shapeless}); nothing was signed or sent`)
    }
    // The untouched record is accepted and fences.
    w.stored.records.set(PERMIT, good)
    expect((await failure(w.retrying({timeoutMs: 700}).writer.fundSlot(SLOT, 700n))).name).toBe('RelayRawOutcomeUnknownError')
  })

  it('settles a stored record without a write client: reconcileRelayedPermit reads undecided, then executed, and refuses a record that is not a permit of its own request', async () => {
    const one = w.retrying({timeoutMs: 700})
    w.relayer.holdRaw = true
    await failure(one.writer.fundSlot(SLOT, 700n))
    const record = w.stored.permits[0]!
    expect(await reconcileRelayedPermit(reader(), record)).toMatchObject({state: 'undecided'})
    await w.release()
    expect(await reconcileRelayedPermit(reader(), record)).toMatchObject({state: 'executed'})
    const other = structuredClone(record)
    other.permit.value = '701'
    await expect(reconcileRelayedPermit(reader(), other)).rejects.toThrow(/stored permit record/)
    for (const limit of [0, 1.5, Number.NaN, 120_001]) await expect(reconcileRelayedPermit(reader(), record, limit), String(limit)).rejects.toThrow(/Invalid reconciliation timeout/)
    expect(await reconcileRelayedPermit(reader(), record, 120_000)).toMatchObject({state: 'executed'})
    await expect(reconcileRelayedPermit(reader(), record, 30_000, {finality: 'soon' as never})).rejects.toThrow(/Invalid relay finality/)
  })
})

describe('permits of one owner across write clients in one process', () => {
  it('signs them one at a time, each at the token\'s next nonce, although their spenders differ', async () => {
    const one = w.retrying(), two = w.retrying()
    const [funded, redeemed] = await Promise.allSettled([one.writer.fundSlot(SLOT, 700n), two.writer.redeemTsra(300n, 0n)])
    expect({funded: funded.status, redeemed: redeemed.status, nonces: (await permitNonces()).sort(), credit: w.chain.credit, back: w.chain.redeemed})
      .toEqual({funded: 'fulfilled', redeemed: 'fulfilled', nonces: ['7', '8'], credit: 700n, back: 300n})
  })

  it('keeps a relayed permit and the call that spends it together: a second permit for the same spender waits for both', async () => {
    const one = w.retrying(), two = w.retrying()
    const settled = await Promise.allSettled([one.writer.redeemTsra(300n, 0n), two.writer.redeemTsra(200n, 0n)])
    expect({outcomes: settled.map(s => s.status), back: w.chain.redeemed, left: w.chain.allowance.get(lower(CURVE))}).toEqual({outcomes: ['fulfilled', 'fulfilled'], back: 500n, left: 0n})
  })

  it('keeps a direct approve and the redeem it serves together, with a relay that forwards only and with none', async () => {
    for (const relay of ['forward', false] as const) {
      w = createRelayWorld(holder)
      const one = w.retrying({relay}), two = w.retrying({relay})
      const settled = await Promise.allSettled([one.writer.redeemTsra(300n, 0n), two.writer.redeemTsra(200n, 0n)])
      expect({relay, outcomes: settled.map(s => s.status), back: w.chain.redeemed, left: w.chain.allowance.get(lower(CURVE))}).toEqual({relay, outcomes: ['fulfilled', 'fulfilled'], back: 500n, left: 0n})
    }
  })
})

describe('a permit that took effect through another contract', () => {
  it('goes on with the fund: the allowance is the permitted amount, and approveTx is the transaction of the token\'s own approval log', async () => {
    // Anyone who sees a signed permit can submit it through a contract of their own. The token accepts it: nonce spent, allowance set, approval logged.
    w.chain.permitVia = address('99')
    const c = w.retrying()
    const result = await c.writer.fundSlot(SLOT, 700n)
    expect(w.chain.txs.get(result.approveTx)).toMatchObject({to: address('99')})
    expect(w.chain.approvals.map(log => log.transactionHash)).toEqual([result.approveTx])
    expect({credit: w.chain.credit, permitNonce: w.chain.permitNonce, forwards: w.posted('/v1/relay/forward').length}).toEqual({credit: 700n, permitNonce: 8n, forwards: 1})
  })

  it('stops, retryable and before the fund is forwarded, only when the token\'s log of that approval is not found in the blocks since the permit was signed', async () => {
    // The allowance was the wanted amount before, and something else spent the owner's nonce while the relayer held the permit.
    w.chain.allowance.set(lower(SETTLEMENT), 700n)
    w.relayer.holdRaw = true
    const c = w.retrying()
    const pending = failure(c.writer.fundSlot(SLOT, 700n))
    await vi.waitFor(() => { expect(w.posted('/v1/relay/raw')).toHaveLength(1) })
    w.chain.permitNonce += 1n
    const stopped = await pending
    expect(stopped).toBeInstanceOf(TasraError)
    expect(stopped).toMatchObject({retryable: true})
    expect(stopped.message).toBe(`fundSlot: the allowance for ${SETTLEMENT} is the permitted amount, but the token's log of its approval was not found in the blocks since the permit was signed; call again`)
    expect(w.posted('/v1/relay/forward')).toHaveLength(0)
    expect(w.chain.credit).toBe(0n)
  })
})

describe('a failure between the permit signature and its request', () => {
  it('costs no signature when the relayer stops authenticating: the request goes to the one authenticated before the wallet was asked', async () => {
    const c = w.retrying()
    const authenticated = vi.mocked(authenticateApprovedService).getMockImplementation()!
    // From the permit signature until the raw request has left, no relayer authenticates.
    vi.mocked(authenticateApprovedService).mockImplementation(async (...args) => {
      if (c.signTypedData.mock.calls.length > 0 && w.posted('/v1/relay/raw').length === 0) throw new Error('registry read failed')
      return authenticated(...args)
    })
    await c.writer.fundSlot(SLOT, 700n)
    expect(w.chain.credit).toBe(700n)
    expect(c.signTypedData).toHaveBeenCalledTimes(2)
  })
})

describe('forwarded requests of one wallet across write clients', () => {
  it('signs them one at a time in one process: two write clients take distinct forwarder nonces and both calls execute', async () => {
    const a = w.retrying(), b = w.retrying()
    const settled = await Promise.allSettled([a.writer.cancelSlot(hash('a1')), b.writer.cancelSlot(hash('a2'))])
    expect({outcomes: settled.map(s => s.status), nonces: w.posted('/v1/relay/forward').map(f => f.nonce), forwarderNonce: w.chain.forwarderNonce})
      .toEqual({outcomes: ['fulfilled', 'fulfilled'], nonces: [0, 1], forwarderNonce: 2n})
  })

  it('signs no second forward request at a nonce whose first request can still run: another call from a second write client is refused by type, with nothing signed', async () => {
    const a = w.retrying({timeoutMs: 700})
    w.relayer.holdForward = true
    // The relayer accepted the request and has not mined it: it is signed, valid for minutes and can still run.
    const unknown = await failure(a.writer.cancelSlot(hash('a1'))) as RelayOutcomeUnknownError
    expect(unknown.name).toBe('RelayOutcomeUnknownError')
    expect(w.chain.forwarderNonce).toBe(0n)
    // A second write client of the same wallet in the same process: what the application layer makes on every call.
    const b = w.retrying({timeoutMs: 700})
    const second = await failure(b.writer.cancelSlot(hash('a2'))) as RelaySignerBusyError
    const nonces = w.posted('/v1/relay/forward').map(f => f.nonce)
    expect({second: second.name, signedByB: b.signTypedData.mock.calls.length, presentedByB: b.authorize.mock.calls.length, nonces}).toEqual({second: 'RelaySignerBusyError', signedByB: 0, presentedByB: 0, nonces: [0]})
    expect(second).toBeInstanceOf(RelaySignerBusyError)
    // The refusal names the request that holds the signer and the time by which it is decided at the latest.
    expect(second.blocking).toEqual({id: unknown.attempt.id, deadline: unknown.attempt.request.deadline})
    expect(b.writer.pendingRelayAttempt()).toBeUndefined()
    expect(a.writer.pendingRelayAttempt()).toEqual(unknown.attempt)
    // Once the first request ran, the second call is signed at the next nonce; the first write client still owes its result, and tells it once.
    await w.release()
    await b.writer.cancelSlot(hash('a2'))
    expect(w.posted('/v1/relay/forward').map(f => f.nonce)).toEqual([0, 1])
    expect(w.chain.forwarderNonce).toBe(2n)
    expect(a.writer.pendingRelayAttempt()).toEqual(unknown.attempt)
    expect((await a.writer.reconcileRelay())?.receipt?.id).toBe(unknown.attempt.id)
    expect(a.writer.pendingRelayAttempt()).toBeUndefined()
    expect(await a.writer.reconcileRelay()).toBeUndefined()
  })

  it('decides a request that lost its nonce to one signed outside this process: it never ran and never can, the signer is free and the same call is signed again', async () => {
    const a = w.retrying({timeoutMs: 700})
    w.relayer.holdForward = true
    const unknown = await failure(a.writer.cancelSlot(hash('a1'))) as RelayOutcomeUnknownError
    expect(unknown.name).toBe('RelayOutcomeUnknownError')
    // Another process of the same wallet signed the same forwarder nonce, and its request runs. Nothing in this process could have held it back.
    const other = await w.execute(await signedElsewhere(0n, unknown.attempt.request.deadline))
    expect(w.chain.forwarderNonce).toBe(1n)
    // The first request is decided from the transaction that spent its nonce.
    expect(await a.writer.reconcileRelay()).toEqual({expired: false, superseded: {txHash: other}})
    expect(a.writer.pendingRelayAttempt()).toBeUndefined()
    expect(await a.writer.reconcileRelay()).toBeUndefined()
    // The relayer still holds the request that can no longer run; the same call is signed anew, at the next nonce.
    w.relayer.held.forward.splice(0)
    w.relayer.holdForward = false
    await a.writer.cancelSlot(hash('a1'))
    expect(w.posted('/v1/relay/forward').map(f => f.nonce)).toEqual([0, 1])
    expect(w.chain.forwarderNonce).toBe(2n)
  })

  it('decides it the same way for a second write client that makes another call: the fence goes with the reading, and the call is signed at the next nonce', async () => {
    const a = w.retrying({timeoutMs: 700})
    w.relayer.holdForward = true
    await failure(a.writer.cancelSlot(hash('a1')))
    await w.execute(await signedElsewhere(0n, a.writer.pendingRelayAttempt()!.request.deadline))
    w.relayer.held.forward.splice(0)
    w.relayer.holdForward = false
    await w.retrying().writer.cancelSlot(hash('a2'))
    expect(w.posted('/v1/relay/forward').map(f => f.nonce)).toEqual([0, 1])
    // It holds nobody up any more; the write client that signed it can still say what became of it.
    expect((await a.writer.reconcileRelay())?.superseded).toBeDefined()
    expect(a.writer.pendingRelayAttempt()).toBeUndefined()
  })

  it('signs no second forward request at that nonce through the application layer either: two named calls of one wallet, one store, one process', async () => {
    const calls: Hex[] = []
    w.chain.registry = (_from, data) => { calls.push(data) }
    const c = w.retrying({timeoutMs: 700})
    const deployment = {schemaVersion: 1 as const, name: 'fixture', rpcUrl: 'http://localhost:1', chainId: CHAIN_ID, coordinator: 'lowest-operator-id' as const,
      addresses: {KeyRegistry: REGISTRY, NodeRegistry: address('33'), ThresholdRandomBeacon: REGISTRY, ServiceRegistry: REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN, BondingCurve: CURVE}}
    const store = createMemoryStore(), wallet = createLocalWallet(deployment, {privateKey: hash('01')})
    const app = {deployment, chain: {client: holder.client}} as unknown as TasraApplication
    w.relayer.holdForward = true
    // The first named call is signed, stored and accepted; its outcome is not known and it can still run.
    const first = await failure(relayedTransfer(app, wallet, c.relay, 'policy-1', {to: REGISTRY, data: '0x11111111', label: 'setDualControlPolicy'}, store)) as RelayOutcomeUnknownError
    expect(first.name).toBe('RelayOutcomeUnknownError')
    // Another named call of the same wallet, under the same store and its wallet lock.
    const second = await failure(relayedTransfer(app, wallet, c.relay, 'lock-1', {to: REGISTRY, data: '0x22222222', label: 'lockKeyRotation'}, store)) as RelaySignerBusyError
    expect({second: second.name, blocking: second.blocking?.id, nonces: w.posted('/v1/relay/forward').map(f => f.nonce)}).toEqual({second: 'RelaySignerBusyError', blocking: first.attempt.id, nonces: [0]})
    // Both complete under their names once the first one ran, in the order the chain saw them.
    await w.release()
    expect((await relayedTransfer(app, wallet, c.relay, 'lock-1', {to: REGISTRY, data: '0x22222222', label: 'lockKeyRotation'}, store)).phase).toBe('confirmed')
    expect((await relayedTransfer(app, wallet, c.relay, 'policy-1', {to: REGISTRY, data: '0x11111111', label: 'setDualControlPolicy'}, store)).phase).toBe('confirmed')
    expect({calls, nonces: w.posted('/v1/relay/forward').map(f => f.nonce)}).toEqual({calls: ['0x11111111', '0x22222222'], nonces: [0, 1]})
  })

  it('tells the caller of the losing request so, by type, when both were sent before either was decided', async () => {
    const a = w.retrying({timeoutMs: 2_000})
    w.relayer.holdForward = true
    const losing = failure(a.writer.cancelSlot(hash('a1')))
    await vi.waitFor(() => { expect(w.relayer.held.forward).toHaveLength(1) })
    // A request the first write client knows nothing of takes the nonce while the first is still watched.
    const held = w.relayer.held.forward.splice(0)
    w.relayer.holdForward = false
    const signed = await owner.signTypedData({domain: {name: 'KeykeeperForwarder', version: '1', chainId: CHAIN_ID, verifyingContract: FORWARDER},
      types: {ForwardRequest: [{name: 'from', type: 'address'}, {name: 'to', type: 'address'}, {name: 'value', type: 'uint256'}, {name: 'gas', type: 'uint256'}, {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint48'}, {name: 'data', type: 'bytes'}]},
      primaryType: 'ForwardRequest', message: {from: owner.address, to: REGISTRY, value: 0n, gas: 50_000n, nonce: 0n, deadline: held[0]!.deadline, data: '0xfeedbeef'}})
    const winner = await w.execute({from: owner.address, to: REGISTRY, value: '0', gas: 50_000, nonce: 0, deadline: held[0]!.deadline, data: '0xfeedbeef', signature: signed, label: 'other'})
    const lost = await losing as RelaySupersededError
    expect(lost).toBeInstanceOf(RelaySupersededError)
    expect({name: lost.name, txHash: lost.txHash, attempt: lost.attempt.request.nonce}).toEqual({name: 'RelaySupersededError', txHash: winner, attempt: 0})
    expect(a.writer.pendingRelayAttempt()).toBeUndefined()
  })
})

describe('a spending call and the forwarded request it has to follow', () => {
  it('asks the wallet for nothing and relays no permit when the same call is made again while its forwarded request is undecided', async () => {
    const c = w.retrying({timeoutMs: 700})
    w.relayer.holdForward = true
    expect((await failure(c.writer.fundSlot(SLOT, 700n))).name).toBe('RelayOutcomeUnknownError')
    const before = asked(c)
    expect(before).toEqual({rawPosts: 1, forwardNonces: [0], permitNonce: 8n, typed: 2, messages: 1})
    // The forwarded fund is still undecided: nothing the wallet signs now could be followed by another fund.
    const again = await failure(c.writer.fundSlot(SLOT, 700n))
    expect(again.name).toBe('RelayOutcomeUnknownError')
    // The same signed request went to the relayer once more, and that is all.
    expect(asked(c)).toEqual({...before, forwardNonces: [0, 0]})
    expect(new Set(w.posted('/v1/relay/forward').map(f => f.signature)).size).toBe(1)
  })

  it('does not let a second permit overwrite the allowance a forwarded call of unknown outcome still has to spend', async () => {
    const c = w.retrying({timeoutMs: 700})
    w.relayer.holdForward = true
    // The permit for 700 ran; the fund that spends it is accepted by the relayer and not mined yet.
    const first = await failure(c.writer.fundSlot(SLOT, 700n)) as RelayOutcomeUnknownError
    expect(first.name).toBe('RelayOutcomeUnknownError')
    expect(w.chain.allowance.get(lower(SETTLEMENT))).toBe(700n)
    // The same owner funds another amount for the same spender, from this and from another write client of the process.
    for (const client of [c, w.retrying({timeoutMs: 700})]) {
      const refused = await failure(client.writer.fundSlot(SLOT, 100n)) as RelaySignerBusyError
      expect(refused).toBeInstanceOf(RelaySignerBusyError)
      expect(refused.blocking.id).toBe(first.attempt.id)
    }
    expect({allowance: w.chain.allowance.get(lower(SETTLEMENT)), rawPosts: w.posted('/v1/relay/raw').length, permitNonce: w.chain.permitNonce}).toEqual({allowance: 700n, rawPosts: 1, permitNonce: 8n})
    // The held fund then finds the allowance it was signed for.
    await w.release()
    expect({credit: w.chain.credit, allowance: w.chain.allowance.get(lower(SETTLEMENT))}).toEqual({credit: 700n, allowance: 0n})
  })

  it('funds a slot once when fundSlot is called again from new write clients, while the first fund is undecided and after it ran', async () => {
    // Call 1: the permit runs, the forwarded fund is accepted and not mined yet.
    const one = w.retrying({timeoutMs: 700})
    w.relayer.holdForward = true
    const first = await failure(one.writer.fundSlot(SLOT, 700n)) as RelayOutcomeUnknownError
    expect(first.name).toBe('RelayOutcomeUnknownError')
    // Call 2, a new write client (the application layer makes one for each call): the same call is the request that holds the signer.
    const two = w.retrying({timeoutMs: 700})
    const second = await failure(two.writer.fundSlot(SLOT, 700n)) as RelayOutcomeUnknownError
    expect({name: second.name, about: second.attempt.id, typed: two.signTypedData.mock.calls.length, messages: two.signMessage.mock.calls.length, rawPosts: w.posted('/v1/relay/raw').length})
      .toEqual({name: 'RelayOutcomeUnknownError', about: first.attempt.id, typed: 0, messages: 0, rawPosts: 1})
    expect(new Set(w.posted('/v1/relay/forward').map(f => f.signature)).size).toBe(1)
    // The relayer mines what it holds: the fund runs once.
    await w.release()
    expect(w.chain.credit).toBe(700n)
    // Call 3, again a new write client: it is given the result of that fund, with the transaction of its allowance, and signs nothing.
    const three = w.retrying()
    const funded = await three.writer.fundSlot(SLOT, 700n)
    expect(funded).toMatchObject({approveTx: w.chain.approvals[0]!.transactionHash, fundTx: w.chain.executions[0]!.transactionHash, relay: {id: first.attempt.id}})
    expect({typed: three.signTypedData.mock.calls.length, messages: three.signMessage.mock.calls.length, rawPosts: w.posted('/v1/relay/raw').length, credit: w.chain.credit, permitNonce: w.chain.permitNonce})
      .toEqual({typed: 0, messages: 0, rawPosts: 1, credit: 700n, permitNonce: 8n})
    // Three calls, one fund: each write client that named the request as its own reads the same result, once.
    for (const client of [one, two]) expect((await client.writer.reconcileRelay())?.receipt?.id).toBe(first.attempt.id)
    for (const client of [one, two, three]) expect(client.writer.pendingRelayAttempt()).toBeUndefined()
  })

  it('uses an allowance that already covers the amount and signs no permit: fundSlot and redeemTsra, as the creation deposit does', async () => {
    const authenticated = vi.mocked(authenticateApprovedService).getMockImplementation()!
    /** A call whose permit runs and whose forwarded call then finds no relayer: nothing of the call is signed, and its allowance stands. */
    const stranded = async (run: () => Promise<unknown>) => {
      const raws = w.posted('/v1/relay/raw').length
      vi.mocked(authenticateApprovedService).mockImplementation(async (...args) => {
        if (w.posted('/v1/relay/raw').length > raws) throw new Error('registry read failed')
        return authenticated(...args)
      })
      expect((await failure(run())).message).toContain('No approved relayer authenticated')
      vi.mocked(authenticateApprovedService).mockImplementation(authenticated)
    }
    await stranded(() => w.retrying().writer.fundSlot(SLOT, 1_000n))
    await stranded(() => w.retrying().writer.redeemTsra(300n, 0n))
    expect({settlement: w.chain.allowance.get(lower(SETTLEMENT)), curve: w.chain.allowance.get(lower(CURVE)), permitNonce: w.chain.permitNonce, rawPosts: w.posted('/v1/relay/raw').length})
      .toEqual({settlement: 1_000n, curve: 300n, permitNonce: 9n, rawPosts: 2})
    // The next calls find allowances that cover their amounts: no permit is signed, and each names the transaction that set its allowance.
    const c = w.retrying()
    const funded = await c.writer.fundSlot(SLOT, 700n)
    const redeemed = await c.writer.redeemTsra(300n, 0n)
    expect({approveTx: funded.approveTx, redeemApproveTx: redeemed.approveTx}).toEqual({approveTx: w.chain.approvals[0]!.transactionHash, redeemApproveTx: w.chain.approvals[1]!.transactionHash})
    expect({credit: w.chain.credit, redeemed: w.chain.redeemed, settlement: w.chain.allowance.get(lower(SETTLEMENT)), curve: w.chain.allowance.get(lower(CURVE)),
      permitNonce: w.chain.permitNonce, rawPosts: w.posted('/v1/relay/raw').length, messages: c.signMessage.mock.calls.length})
      .toEqual({credit: 700n, redeemed: 300n, settlement: 300n, curve: 0n, permitNonce: 9n, rawPosts: 2, messages: 0})
    // An allowance that does not cover the amount is set by a permit, as before.
    await c.writer.fundSlot(SLOT, 700n, {operation: 'another-fund'})
    expect({credit: w.chain.credit, permitNonce: w.chain.permitNonce, rawPosts: w.posted('/v1/relay/raw').length}).toEqual({credit: 1_400n, permitNonce: 10n, rawPosts: 3})
  })
})

describe('a stored forwarded attempt is one operation', () => {
  it('returns the first result to a retry after an unknown outcome and signs nothing: after a restart, and still 10001 blocks later', async () => {
    const one = w.retrying({timeoutMs: 700})
    w.relayer.holdForward = true
    expect((await failure(one.writer.fundSlot(SLOT, 700n))).name).toBe('RelayOutcomeUnknownError')
    await w.release()
    const result = {approveTx: w.chain.approvals[0]!.transactionHash, fundTx: w.chain.executions[0]!.transactionHash}
    // A restart: the process remembers nothing; the application's store offers the record of the operation.
    forgetRelayLanes()
    const two = w.retrying()
    expect(await two.writer.fundSlot(SLOT, 700n)).toMatchObject(result)
    expect(asked(two)).toEqual({rawPosts: 1, forwardNonces: [0], permitNonce: 8n, typed: 0, messages: 0})
    // Hours later the record is still that operation: its request ran in a block of its own lifetime, and that is where it is found.
    forgetRelayLanes()
    w.chain.head += 10_001n
    w.chain.ahead = 3_600
    const three = w.retrying()
    expect(await three.writer.fundSlot(SLOT, 700n)).toMatchObject(result)
    expect(asked(three)).toEqual({rawPosts: 1, forwardNonces: [0], permitNonce: 8n, typed: 0, messages: 0})
    expect(w.chain.credit).toBe(700n)
  })

  it('runs the same call again under another name, beside the first', async () => {
    const c = w.retrying()
    const first = await c.writer.fundSlot(SLOT, 700n)
    // Under its name the call is that operation.
    expect(await w.retrying().writer.fundSlot(SLOT, 700n)).toMatchObject({approveTx: first.approveTx, fundTx: first.fundTx})
    expect({credit: w.chain.credit, forwards: w.posted('/v1/relay/forward').length, rawPosts: w.posted('/v1/relay/raw').length}).toEqual({credit: 700n, forwards: 1, rawPosts: 1})
    // A second fund of the same amount (a monthly top-up, say) has a name of its own.
    const second = await w.retrying().writer.fundSlot(SLOT, 700n, {operation: 'top-up-of-the-next-month'})
    expect({credit: w.chain.credit, sameFundTx: second.fundTx === first.fundTx, forwards: w.posted('/v1/relay/forward').length, allowanceLeft: w.chain.allowance.get(lower(SETTLEMENT))})
      .toEqual({credit: 1_400n, sameFundTx: false, forwards: 2, allowanceLeft: 0n})
  })
})

describe('a node that returns no logs for blocks that hold the execution', () => {
  it('leaves the request undecided and signs nothing for the same call; the reading decides it once the node answers', async () => {
    const one = w.retrying({timeoutMs: 700})
    w.relayer.holdForward = true
    const unknown = await failure(one.writer.cancelSlot(hash('a1'))) as RelayOutcomeUnknownError
    await w.release()
    expect(w.chain.forwarderNonce).toBe(1n)
    // A backend that is behind, or one that answers a range with an empty list.
    w.chain.logsLost = true
    const two = w.retrying({timeoutMs: 700})
    const second = await failure(two.writer.cancelSlot(hash('a1'))) as RelayOutcomeUnknownError
    expect({name: second.name, about: second.attempt?.id, signed: two.signTypedData.mock.calls.length, nonces: w.posted('/v1/relay/forward').map(f => f.nonce)})
      .toEqual({name: 'RelayOutcomeUnknownError', about: unknown.attempt.id, signed: 0, nonces: [0]})
    expect(await one.writer.reconcileRelay().catch((e: Error) => e.name)).toBe('RelayOutcomeUnknownError')
    expect(one.writer.pendingRelayAttempt()).toEqual(unknown.attempt)
    // The node answers again: the same call is given the transaction in which it ran, and nothing was signed twice.
    w.chain.logsLost = false
    expect(await two.writer.cancelSlot(hash('a1'))).toBe(w.chain.executions[0]!.transactionHash)
    expect({signed: two.signTypedData.mock.calls.length, nonces: w.posted('/v1/relay/forward').map(f => f.nonce), forwarderNonce: w.chain.forwarderNonce}).toEqual({signed: 0, nonces: [0], forwarderNonce: 1n})
  })

  it('remembers such a request for the same call when another call has fenced the signer since: no write client signs it a second time', async () => {
    const cancelled: string[] = []
    w.chain.registry = (_from, data) => { cancelled.push(data) }
    const one = w.retrying({timeoutMs: 700})
    w.relayer.holdForward = true
    const unknown = await failure(one.writer.cancelSlot(hash('a1'))) as RelayOutcomeUnknownError
    await w.release()
    w.relayer.holdForward = false
    // Its nonce is spent, so it cannot run again: another call of another write client goes on and is left undecided in its turn.
    w.chain.logsLost = true
    w.relayer.holdForward = true
    expect((await failure(w.retrying({timeoutMs: 700}).writer.cancelSlot(hash('a2')))).name).toBe('RelayOutcomeUnknownError')
    await w.release()
    w.relayer.holdForward = false
    // A third write client makes the first call again, with no store to ask: whether it ran is still unknown here.
    const three = w.retrying({timeoutMs: 700})
    const again = await failure(three.writer.cancelSlot(hash('a1'))) as RelayOutcomeUnknownError
    expect({name: again.name, about: again.attempt?.id, signed: three.signTypedData.mock.calls.length}).toEqual({name: 'RelayOutcomeUnknownError', about: unknown.attempt.id, signed: 0})
    // The node answers again: the call ran once, and is given the transaction in which it did.
    w.chain.logsLost = false
    expect(await three.writer.cancelSlot(hash('a1'))).toBe(w.chain.executions[0]!.transactionHash)
    expect({calls: cancelled.length, nonces: w.posted('/v1/relay/forward').map(f => f.nonce)}).toEqual({calls: 2, nonces: [0, 1]})
  })
})

describe('a store that does not answer', () => {
  const never = () => new Promise<never>(() => {})
  /** A save that gives no answer until the test lets it fail. */
  const unanswered = () => { let end = () => {}; const save = new Promise<void>((_, reject) => { end = () => { reject(new Error('connection closed')) } }); return {save: () => save, end: () => { end() }} }
  /** The world's store, where one operation on the permits' record or on the forwarded calls' records behaves differently. */
  const changed = (which: 'permits' | 'calls', over: Partial<RelayStore>): RelayStore => ({
    load: key => (key === PERMIT) === (which === 'permits') && over.load ? over.load(key) : w.store.load(key),
    claim: key => w.store.claim(key),
    save: (key, record) => (key === PERMIT) === (which === 'permits') && over.save ? over.save(key, record) : w.store.save(key, record),
  })
  /** A write client of the same owner with a store of its own. */
  const clientWith = (store: RelayStore) => {
    const base = w.retrying({timeoutMs: 400, store})
    return {base, writer: base.writer}
  }

  it('releases the owner\'s permit queue when one write client\'s permit store never returns its record: the call ends with nothing signed, and another write client still redeems', async () => {
    // Control: with stores that answer, the same redeem completes well inside the limit used below.
    expect(await within(3_000, w.retrying().writer.redeemTsra(300n, 0n).then(() => 'redeemed' as const, (e: Error) => e.name))).toBe('redeemed')
    // One write client whose store read never returns (a blocked database transaction, a remote store that hangs).
    const hung = clientWith(changed('permits', {load: never}))
    const stuck = within(3_000, hung.writer.fundSlot(SLOT, 700n).then(() => 'funded' as const, (e: Error) => `${e.name}: ${e.message}`))
    // Another write client of the same owner, with a store that answers, waits for no longer than the first one's relay limit.
    const other = await within(3_000, w.retrying().writer.redeemTsra(300n, 0n, {operation: 'another-redeem'}).then(() => 'redeemed' as const, (e: Error) => e.name))
    expect({other, stuck: await stuck}).toEqual({other: 'redeemed',
      stuck: 'TasraError: fundSlot: the stored permit record could not be settled (the relay store did not answer within the relay limit); nothing was signed or sent'})
    expect({signed: hung.base.signTypedData.mock.calls.length, messages: hung.base.signMessage.mock.calls.length, credit: w.chain.credit, redeemed: w.chain.redeemed}).toEqual({signed: 0, messages: 0, credit: 0n, redeemed: 600n})
  })

  it('passes on a permit store read that fails, and releases the queue', async () => {
    const failing = clientWith(changed('permits', {load: async () => { throw new Error('store offline') }}))
    expect((await failure(failing.writer.fundSlot(SLOT, 700n))).message).toBe('fundSlot: the stored permit record could not be settled (store offline); nothing was signed or sent')
    await w.retrying().writer.fundSlot(SLOT, 700n)
    expect(w.chain.credit).toBe(700n)
  })

  it('releases the owner\'s permit queue when the permit store never confirms a record: no relayer receives the permit, and another write client still funds', async () => {
    const {save, end} = unanswered(), hung = clientWith(changed('permits', {save}))
    const call = hung.writer.fundSlot(SLOT, 700n).then(() => 'funded' as const, (e: Error) => e.name), stuck = within(3_000, call)
    const other = await within(3_000, w.retrying().writer.redeemTsra(300n, 0n).then(() => 'redeemed' as const, (e: Error) => e.name))
    // Its own write can still land, so the call has not ended: what it holds between processes must stay held.
    expect({other, stuck: await stuck}).toEqual({other: 'redeemed', stuck: 'still waiting'})
    end()
    expect(await call).toBe('TasraError')
    // The permit that was signed never left: one raw request, the redeem's.
    expect({rawPosts: w.posted('/v1/relay/raw').length, credit: w.chain.credit, redeemed: w.chain.redeemed}).toEqual({rawPosts: 1, credit: 0n, redeemed: 300n})
  })

  it('releases the signer\'s lane when the store never returns a forwarded record: nothing is signed, and another write client\'s call goes through', async () => {
    const hung = clientWith(changed('calls', {load: never}))
    const stuck = within(3_000, hung.writer.cancelSlot(hash('a1')).then(() => 'cancelled' as const, (e: Error) => `${e.name}: ${e.message}`))
    const other = await within(3_000, w.retrying().writer.cancelSlot(hash('a2')).then(() => 'cancelled' as const, (e: Error) => e.name))
    expect({other, stuck: await stuck}).toEqual({other: 'cancelled', stuck: 'Error: Relay deadline exceeded'})
    expect({signed: hung.base.signTypedData.mock.calls.length, nonces: w.posted('/v1/relay/forward').map(f => f.nonce), pending: hung.writer.pendingRelayAttempt()}).toEqual({signed: 0, nonces: [0], pending: undefined})
  })

  it('releases the signer\'s lane when the store never confirms a forwarded record: no relayer receives the request, nothing is fenced, and another write client signs the same nonce', async () => {
    const {save, end} = unanswered(), hung = clientWith(changed('calls', {save: (key, record) => (record as {kind?: string}).kind === 'call' ? save() : w.store.save(key, record)}))
    const call = hung.writer.cancelSlot(hash('a1')).then(() => 'cancelled' as const, (e: Error) => `${e.name}: ${e.message}`), stuck = within(3_000, call)
    const other = await within(3_000, w.retrying().writer.cancelSlot(hash('a2')).then(() => 'cancelled' as const, (e: Error) => e.name))
    expect({other, stuck: await stuck}).toEqual({other: 'cancelled', stuck: 'still waiting'})
    end()
    expect(await call).toBe('Error: Relay deadline exceeded')
    // The first request was signed and never sent: the second one takes its nonce.
    expect({signed: hung.base.signTypedData.mock.calls.length, nonces: w.posted('/v1/relay/forward').map(f => f.nonce), pending: hung.writer.pendingRelayAttempt()}).toEqual({signed: 1, nonces: [0], pending: undefined})
  })
})
