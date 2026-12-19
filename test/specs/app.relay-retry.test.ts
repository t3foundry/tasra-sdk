// The application layer after a relayed step whose outcome was not known: what the next call does,
// with the REAL write client, both relay submitters, the relay session, the permit helper and the
// application store behind it.
//
// Only the edges are the test's (test/support/relayWorld.ts): a chain that keeps a token, a
// forwarder and a key registry faithfully enough to refuse what the contracts refuse, a relayer
// that verifies what it is given before it executes, and an accountant that answers the slot seed.
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {concat, decodeFunctionData, encodeFunctionData, keccak256, zeroAddress, type Address, type Hex} from 'viem'
import {createPreparedSlot, prepareSlot, CreationReconciliationRequiredError, type SlotCreationJournal} from '../../src/app/creation.js'
import {relayedTransfer} from '../../src/app/relayed-transfer.js'
import {createLocalWallet} from '../../src/app/wallet.js'
import {createMemoryStore} from '../../src/app/memory-store.js'
import type {TasraApplication} from '../../src/app/client.js'
import type {TasraChainClient} from '../../src/chain/client.js'
import {forgetRelayLanes} from '../../src/internal/relayLanes.js'
import {reconcileRelayAttempt, RelayOutcomeUnknownError, type RelayAttempt} from '../../src/chain/registeredRelay.js'
import {RelayRawOutcomeUnknownError} from '../../src/chain/relayRaw.js'
import {reconcileRelayedPermit} from '../../src/chain/relayPermit.js'
import {keyRegistryAbi} from '../../src/chain/abis/keyRegistry.js'
import {TasraError} from '../../src/errors.js'
import {settlementAbi} from '../../src/chain/abis/settlement.js'
import {address, CHAIN_ID, createRelayWorld, CURVE, FORWARDER, hash, lower, owner, REGISTRY, SETTLEMENT, SLOT, TOKEN, type RelayWorld} from '../support/relayWorld.js'

const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))

const NODE_REGISTRY = address('33'), SEED_DIGEST = hash('aa'), SEED_SIGNATURE = `0x${'5c'.repeat(64)}` as Hex
const deployment = {schemaVersion: 1 as const, name: 'fixture', rpcUrl: 'http://localhost:1', chainId: CHAIN_ID, coordinator: 'lowest-operator-id' as const,
  addresses: {KeyRegistry: REGISTRY, NodeRegistry: NODE_REGISTRY, ThresholdRandomBeacon: REGISTRY, ServiceRegistry: REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN, BondingCurve: CURVE}}
const failure = (work: Promise<unknown>) => work.then(() => { throw new Error('expected a failure') }, (e: unknown) => e as Error)

let w: RelayWorld
let reader: TasraChainClient
beforeEach(() => {
  w = createRelayWorld(holder)
  reader = {client: holder.client, addresses: deployment.addresses} as unknown as TasraChainClient
})

/**
 * A key registry that charges `deposit` for a commitment: the commit pulls it from the creator's
 * allowance and reverts without it, and a reveal needs its own commitment, once.
 */
function registry(deposit: bigint) {
  const state = {commits: new Map<string, {used: boolean}>(), pulled: 0n, calls: [] as string[], commitment: hash('00')}
  const commitmentOf = (slotId: Hex, salt: Hex) => keccak256(concat([slotId, salt]))
  w.chain.reads = ({address: at, functionName, args}) => {
    if (lower(at) === lower(NODE_REGISTRY)) return functionName === 'token' ? TOKEN : undefined
    if (lower(at) !== lower(REGISTRY)) return undefined
    if (functionName === 'slotCreationDeposit') return deposit
    if (functionName === 'nodeRegistry') return NODE_REGISTRY
    if (functionName === 'computeCommitment') { state.commitment = commitmentOf(args![0] as Hex, args![5] as Hex); return state.commitment }
    if (functionName === 'slotCommits') { const commit = state.commits.get(args![0] as string); return commit ? [2n, 5n, owner.address, commit.used, 100, 2] : [0n, 0n, zeroAddress, false, 0, 0] }
    if (functionName === 'epoch') return 2n
    if (functionName === 'commitSeedDigest') return SEED_DIGEST
    return undefined
  }
  w.chain.registry = (from: Address, data: Hex) => {
    const call = decodeFunctionData({abi: keyRegistryAbi, data})
    if (call.functionName === 'commitKeySlotSeeded') {
      const allowance = w.chain.allowance.get(lower(REGISTRY)) ?? 0n
      if (allowance < deposit) throw new Error('ERC20InsufficientAllowance')
      w.chain.allowance.set(lower(REGISTRY), allowance - deposit)
      w.chain.tsra -= deposit
      state.pulled += deposit
      state.commits.set(call.args[0], {used: false})
    } else if (call.functionName === 'revealKeySlotWithSeed') {
      const commit = state.commits.get(commitmentOf(call.args[0], call.args[6]))
      if (!commit || commit.used || lower(from) !== lower(owner.address)) throw new Error('CommitNotFound')
      commit.used = true
    } else throw new Error(`unexpected registry call ${call.functionName}`)
    state.calls.push(call.functionName)
  }
  // The accountant set signs the commitment it is asked about.
  vi.stubGlobal('fetch', async () => ({ok: true, status: 200, headers: new Headers(), json: async () => ({commitment: state.commitment, digest: SEED_DIGEST, signature: SEED_SIGNATURE}), text: async () => ''}) as unknown as Response)
  return state
}
/** Another request of the same wallet for the forwarder nonce it currently holds, executed as another process would have had it executed. */
async function rival(): Promise<Hex> {
  const deadline = Math.floor(Date.now() / 1000) + 300, nonce = w.chain.forwarderNonce
  // Its own call does nothing here (a fund of nothing): only the nonce it spends matters.
  const data = encodeFunctionData({abi: settlementAbi, functionName: 'fund', args: [SLOT, 0n]})
  const signature = await owner.signTypedData({domain: {name: 'KeykeeperForwarder', version: '1', chainId: CHAIN_ID, verifyingContract: FORWARDER},
    types: {ForwardRequest: [{name: 'from', type: 'address'}, {name: 'to', type: 'address'}, {name: 'value', type: 'uint256'}, {name: 'gas', type: 'uint256'}, {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint48'}, {name: 'data', type: 'bytes'}]},
    primaryType: 'ForwardRequest', message: {from: owner.address, to: SETTLEMENT, value: 0n, gas: 50_000n, nonce, deadline, data}})
  return w.execute({from: owner.address, to: SETTLEMENT, value: '0', gas: 50_000, nonce: Number(nonce), deadline, data, signature, label: 'other'})
}

describe('a slot creation whose deposit permit was left undecided', () => {
  it('signs no second permit when it is called again, and completes by itself once the chain shows the first one executed', async () => {
    const chain = registry(100n)
    const c = w.client({timeoutMs: 700})
    const saved: SlotCreationJournal[] = []
    const config = {wallet: c.wallet, relay: c.relay, persist: async (journal: SlotCreationJournal) => { saved.push(structuredClone(journal)) }, options: {accountantUrls: ['http://accountant.example']}}
    const journal = prepareSlot(deployment, owner.address, {rule: 'verify:demo', mode: 'frost', k: 2, n: 3})
    // The relayer takes the permit and does not execute it: nothing is known when the relay budget ends.
    w.relayer.holdRaw = true
    const first = await failure(createPreparedSlot(journal, config))
    expect(first).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(w.posted('/v1/relay/raw')).toHaveLength(1)
    // No step was started: the commit comes after the permit, so the journal needs no reconciliation.
    expect(saved.at(-1)).not.toHaveProperty('commit')
    const signatures = () => c.signTypedData.mock.calls.length + c.signMessage.mock.calls.length
    const signed = signatures()
    // Called again (a new write client, as every application call makes): the stored permit is read from the chain first.
    const again = await failure(createPreparedSlot(saved.at(-1)!, config)) as RelayRawOutcomeUnknownError
    expect({signatures: signatures() - signed, permits: w.posted('/v1/relay/raw').length, commits: chain.calls.length}).toEqual({signatures: 0, permits: 1, commits: 0})
    expect(again).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(again.attempt.id).toBe(w.stored.permits[0]!.attempt.id)
    // An application without a write client in hand reads the same record with `reconcileRelayedPermit`.
    expect(await reconcileRelayedPermit(reader, w.stored.permits[0]!)).toMatchObject({state: 'undecided'})
    await w.release()
    expect(await reconcileRelayedPermit(reader, w.stored.permits[0]!)).toMatchObject({state: 'executed'})
    // Called once more: the stored permit reads executed, its allowance covers the deposit, and the creation goes through.
    const done = await createPreparedSlot(saved.at(-1)!, config)
    expect(done.result).toMatchObject({slotId: journal.intent.slotId, seeded: true})
    expect(done.commit?.phase).toBe('confirmed')
    expect(done.reveal?.phase).toBe('confirmed')
    expect({permits: w.posted('/v1/relay/raw').length, pulled: chain.pulled, calls: chain.calls, permitNonce: w.chain.permitNonce}).toEqual({permits: 1, pulled: 100n, calls: ['commitKeySlotSeeded', 'revealKeySlotWithSeed'], permitNonce: 8n})
    expect(c.writeContract).not.toHaveBeenCalled()
    expect(c.sendTransaction).not.toHaveBeenCalled()
  })
})

describe('a creation step left at submitting with no hash, whose forwarder nonce another request spent', () => {
  it('is settled by calling again: the step never ran, so the commit is signed anew and the creation goes on', async () => {
    const chain = registry(0n)
    const c = w.client({timeoutMs: 700})
    const saved: SlotCreationJournal[] = []
    const config = {wallet: c.wallet, relay: c.relay, persist: async (journal: SlotCreationJournal) => { saved.push(structuredClone(journal)) }, options: {accountantUrls: ['http://accountant.example']}}
    // The commit is signed, stored and sent; the relayer holds it and the relay budget ends.
    w.relayer.holdForward = true
    const first = await failure(createPreparedSlot(prepareSlot(deployment, owner.address, {rule: 'verify:demo', mode: 'frost', k: 2, n: 3}), config))
    expect(first).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(saved.at(-1)!.commit).toEqual({phase: 'submitting', relayed: true})
    // Another process of the same wallet had signed the same forwarder nonce, and its request runs. The held one is dropped.
    w.relayer.held.forward.length = 0
    w.relayer.holdForward = false
    const spent = await rival()
    expect(w.chain.forwarderNonce).toBe(1n)
    // The same step of a wallet that sends its own transactions stays refused: nothing records what it sent.
    await expect(createPreparedSlot({...saved.at(-1)!, commit: {phase: 'submitting'}}, config)).rejects.toBeInstanceOf(CreationReconciliationRequiredError)
    // The operation's record can say it: its nonce was spent by another request, so it never ran and never can.
    const attempt: RelayAttempt = w.stored.forward.at(-1)!
    expect(await reconcileRelayAttempt(reader, attempt)).toEqual({expired: false, superseded: {txHash: spent}})
    expect(chain.calls).toEqual([])
    // The application only calls again, after a restart too: the commit is signed anew, at the next nonce.
    forgetRelayLanes()
    const done = await createPreparedSlot(saved.at(-1)!, config)
    expect(done.result).toMatchObject({seeded: true})
    expect(chain.calls).toEqual(['commitKeySlotSeeded', 'revealKeySlotWithSeed'])
    expect(w.posted('/v1/relay/forward').map(request => request.nonce)).toEqual([0, 1, 2])
  })
})

describe('a named relayed call of unknown outcome, and the wallet\'s own transfer under the same name', () => {
  it('is not sent a second time by the wallet: transfer refuses the name, signs nothing and sends nothing, until the relayed call has its journal', async () => {
    const calls: Hex[] = []
    w.chain.registry = (_from, data) => { calls.push(data) }
    const c = w.client({timeoutMs: 700})
    const store = createMemoryStore(), wallet = createLocalWallet(deployment, {privateKey: hash('01')})
    vi.spyOn(wallet.wallet, 'getChainId').mockResolvedValue(CHAIN_ID)
    const node = holder.client as {getTransactionReceipt(query: {hash: Hex}): Promise<unknown>}
    Object.assign(node, {waitForTransactionReceipt: (query: {hash: Hex}) => node.getTransactionReceipt(query)})
    const sent = [vi.spyOn(wallet.wallet, 'sendTransaction'), vi.spyOn(wallet.wallet, 'signTransaction'), vi.spyOn(wallet.wallet, 'sendRawTransaction')]
    const app = {deployment, chain: reader} as unknown as TasraApplication
    const call = {to: REGISTRY, data: '0x12345678' as Hex, label: 'setDualControlPolicy'}
    w.relayer.holdForward = true
    expect(await failure(relayedTransfer(app, wallet, c.relay, 'policy-1', call, store))).toBeInstanceOf(RelayOutcomeUnknownError)
    // The relayed call can still run. The wallet's own transfer under the same name would send the same call a second time.
    const refused = await failure(wallet.transfer('policy-1', {to: REGISTRY, value: 0n, data: '0x12345678'}, store))
    expect(refused).toBeInstanceOf(TasraError)
    expect(refused.message).toBe('Transaction name identifies a relayed call whose outcome is not recorded; nothing was signed or sent. Make the relayed call again under this name to complete it')
    for (const spy of sent) expect(spy).not.toHaveBeenCalled()
    // Completed the way it was started, the name is that one transaction: transfer observes it and sends nothing.
    await w.release()
    const journal = await relayedTransfer(app, wallet, c.relay, 'policy-1', call, store)
    expect((await wallet.transfer('policy-1', {to: REGISTRY, value: 0n, data: '0x12345678'}, store)).hash).toBe(journal.hash)
    for (const spy of sent) expect(spy).not.toHaveBeenCalled()
    expect(calls).toEqual(['0x12345678'])
  })
})

describe('a named relayed call whose forwarder nonce another request spent', () => {
  it('is completed by calling the same name again: the lost request is decided, and one new request runs the call once', async () => {
    const calls: Hex[] = []
    w.chain.registry = (_from, data) => { calls.push(data) }
    const c = w.client({timeoutMs: 700})
    const store = createMemoryStore(), wallet = createLocalWallet(deployment, {privateKey: hash('01')})
    // The application wallet's own node, for when it observes a saved transaction: the same chain.
    vi.spyOn(wallet.wallet, 'getChainId').mockResolvedValue(CHAIN_ID)
    const node = holder.client as {getTransactionReceipt(query: {hash: Hex}): Promise<unknown>}
    Object.assign(node, {waitForTransactionReceipt: (query: {hash: Hex}) => node.getTransactionReceipt(query)})
    const app = {deployment, chain: reader} as unknown as TasraApplication
    const call = {to: REGISTRY, data: '0x12345678' as Hex, label: 'setDualControlPolicy'}
    w.relayer.holdForward = true
    expect(await failure(relayedTransfer(app, wallet, c.relay, 'policy-1', call, store))).toBeInstanceOf(RelayOutcomeUnknownError)
    w.relayer.held.forward.length = 0
    w.relayer.holdForward = false
    await rival()
    // The same name again: nothing is asked of the application. The stored request is read as superseded and the call is signed once more.
    const journal = await relayedTransfer(app, wallet, c.relay, 'policy-1', call, store)
    expect(journal).toMatchObject({phase: 'confirmed', from: owner.address, request: {to: REGISTRY, data: '0x12345678'}})
    expect(calls).toEqual(['0x12345678'])
    expect(w.posted('/v1/relay/forward').map(request => request.nonce)).toEqual([0, 1])
    // And once more: the saved transaction is observed, nothing is signed or sent.
    const posts = w.relayer.posts.length
    expect((await relayedTransfer(app, wallet, c.relay, 'policy-1', call, store)).hash).toBe(journal.hash)
    expect(w.relayer.posts).toHaveLength(posts)
    expect(calls).toHaveLength(1)
  })
})
