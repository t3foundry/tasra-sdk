// The application layer with a relay configuration: every transaction it would send from the
// creator's wallet is carried by the relayer instead. Without one, nothing changes.
//
// The write client and the forwarded submitter are replaced at their module boundary: this file
// pins what the application layer hands them and what it keeps in the application store.
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {createWalletClient, decodeFunctionData, defineChain, http, keccak256, toHex, type Address, type Hex} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import {relayedTransfer} from '../../src/app/relayed-transfer.js'
import {setApprovalPolicy} from '../../src/app/approvals.js'
import {lockKeyRotation} from '../../src/app/rotation-lock.js'
import {createPreparedSlot, prepareSlot} from '../../src/app/creation.js'
import {createApplicationSlot, type CreateApplicationSlot, type ReadySlotJournal} from '../../src/app/ready-slot.js'
import {createMemoryStore} from '../../src/app/memory-store.js'
import {createIdentity} from '../../src/app/identity.js'
import {identityApprover} from '../../src/app/approvals.js'
import {createTasra, type TasraApplication} from '../../src/app/client.js'
import type {TasraWallet, WalletTransactionJournal} from '../../src/app/wallet.js'
import type {TasraChainClient} from '../../src/chain/client.js'
import {ruleCommitment, type RelayConfig} from '../../src/chain/write.js'
import type {RegisteredRelayConfig, RelayAttempt, RelayIntent} from '../../src/chain/registeredRelay.js'
import type {RelaySession} from '../../src/chain/relaySession.js'
import {keyRegistryAbi} from '../../src/chain/abis/index.js'
import {ROTATION_LOCK_SENTINEL} from '../../src/chain/rotationLock.js'
import {TasraError} from '../../src/errors.js'

const mocks = vi.hoisted(() => ({
  submit: vi.fn(), made: [] as {chain: unknown; config: unknown; wallet: unknown}[],
  writers: [] as Record<string, unknown>[], create: vi.fn(), policy: vi.fn(), provision: vi.fn(),
}))
vi.mock('../../src/chain/registeredRelay.js', async original => ({...await original<typeof import('../../src/chain/registeredRelay.js')>(),
  createRegisteredRelaySubmitter: (chain: unknown, config: unknown, wallet: unknown) => { mocks.made.push({chain, config, wallet}); return {submit: mocks.submit} }}))
vi.mock('../../src/chain/write.js', async original => ({...await original<typeof import('../../src/chain/write.js')>(),
  createTasraWriteClient: (config: Record<string, unknown>) => { mocks.writers.push(config); return {pub: {getChainId: async () => 43112}, createSlotCommitReveal: mocks.create, setVerifierPolicy: mocks.policy} }}))
vi.mock('../../src/chain/provisionRule.js', () => ({provisionRule: mocks.provision}))
vi.mock('../../src/chain/discovery.js', () => ({resolveSlotKeeperUrls: async () => ['http://keeper:8080']}))

const hash = (v: string) => `0x${v.repeat(32)}` as Hex
const at = (v: string) => `0x${v.repeat(20)}` as Address
const REGISTRY = at('11'), FORWARDER = at('66'), SLOT = hash('a0'), TX = hash('b1'), ZERO = hash('00')
const account = privateKeyToAccount(hash('01'))
const chainDef = defineChain({id: 43112, name: 'test', nativeCurrency: {name: 'AVAX', symbol: 'AVAX', decimals: 18}, rpcUrls: {default: {http: ['http://localhost:1']}}})
const viemWallet = createWalletClient({account, transport: http('http://localhost:1'), chain: chainDef})
const session = {chainId: 43112} as unknown as RelaySession
const relay: RelayConfig = {forwarder: FORWARDER, transport: {request: vi.fn(), relayRequest: vi.fn()}, session,
  approvals: [{chainId: 43112, registry: REGISTRY, serviceId: hash('02'), owner: REGISTRY, serviceType: 0, revision: 1n, manifestHash: hash('03')}],
  // The application's own callbacks, for its other relayed calls: a named call keeps its record in the store instead.
  persistAttempt: vi.fn(), resumeAttempt: vi.fn()}
const attempt = (to: Address, data: Hex): RelayAttempt => ({chainId: 43112, forwarder: FORWARDER, fromBlock: '10', id: hash('c1'),
  request: {from: account.address, to, value: '0', gas: 100_000, nonce: 0, deadline: 2_000_000_000, data, signature: `0x${'ab'.repeat(65)}`, label: 'x'}})
const keyFor = (name: string) => keccak256(toHex(JSON.stringify([43112, account.address.toLowerCase(), name]))).slice(2)
const receipt = {status: 'success', blockNumber: 12n, transactionHash: TX}

function fixture() {
  const store = createMemoryStore()
  const locks: string[] = []
  const withLock = store.withLock.bind(store)
  store.withLock = (key, run) => { locks.push(key); return withLock(key, run) }
  const transfer = vi.fn(async () => { throw new Error('The wallet was asked to SEND a transaction') })
  const waitForTransaction = vi.fn(async (journal: WalletTransactionJournal, _options?: {persist: (journal: WalletTransactionJournal) => Promise<void>}) => ({...journal, phase: 'confirmed' as const}))
  const wallet = {address: account.address, wallet: viemWallet, transfer, waitForTransaction} as unknown as TasraWallet
  const getTransactionReceipt = vi.fn(async () => receipt)
  const readContract = vi.fn()
  const app = {deployment: {chainId: 43112, addresses: {KeyRegistry: REGISTRY}}, chain: {client: {getTransactionReceipt, readContract}}} as unknown as TasraApplication
  return {store, locks, wallet, transfer, waitForTransaction, app, getTransactionReceipt, readContract}
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.made.length = 0
  mocks.writers.length = 0
  mocks.submit.mockResolvedValue({id: hash('c1'), txHash: TX, blockNumber: '12'})
})

describe('a named call carried by the relayer', () => {
  const call = {to: REGISTRY, data: '0x12345678' as Hex, label: 'setDualControlPolicy'}

  it('forwards the call for the wallet account and journals it as a transfer of that name', async () => {
    const f = fixture()
    const journal = await relayedTransfer(f.app, f.wallet, relay, 'policy-1', call, f.store)
    expect(mocks.submit).toHaveBeenCalledExactlyOnceWith(REGISTRY, '0x12345678', 'setDualControlPolicy')
    expect(journal).toEqual({schemaVersion: 1, chainId: 43112, from: account.address, request: {to: REGISTRY, data: '0x12345678'}, phase: 'confirmed', hash: TX, receipt,
      relay: {id: hash('c1'), txHash: TX, blockNumber: '12'}})
    expect(f.getTransactionReceipt).toHaveBeenCalledExactlyOnceWith({hash: TX})
    // The same key and the same account lock `wallet.transfer` uses: one name, one transaction, whichever way it went.
    expect(await f.store.load(`transfer-${keyFor('policy-1')}`)).toEqual(journal)
    expect(f.locks).toEqual([`wallet-43112-${account.address}`])
    expect(f.transfer).not.toHaveBeenCalled()
    // The submitter signs with the wallet's own client, over the application's chain reader.
    expect(mocks.made[0]!.chain).toBe(f.app.chain)
    expect(mocks.made[0]!.wallet).toBe(viemWallet)
  })

  it('keeps the signed request in the store under the name, in place of the configuration\'s own callbacks', async () => {
    const f = fixture()
    await relayedTransfer(f.app, f.wallet, relay, 'policy-1', call, f.store)
    const config = mocks.made[0]!.config as RegisteredRelayConfig
    // Everything else of the application's relay configuration is used as it is.
    expect({...config, persistAttempt: undefined, resumeAttempt: undefined}).toEqual({...relay, persistAttempt: undefined, resumeAttempt: undefined})
    expect(config.session).toBe(session)
    expect(config.persistAttempt).not.toBe(relay.persistAttempt)
    const signed = attempt(REGISTRY, '0x12345678')
    expect(await config.resumeAttempt!({} as RelayIntent)).toBeUndefined()
    await config.persistAttempt!(signed)
    expect(await f.store.load(`relay-attempt-${keyFor('policy-1')}`)).toEqual(signed)
    expect(await config.resumeAttempt!({} as RelayIntent)).toEqual(signed)
    expect(relay.persistAttempt).not.toHaveBeenCalled()
    expect(relay.resumeAttempt).not.toHaveBeenCalled()
  })

  it('only observes a transaction already journalled under the name: nothing is signed or sent again', async () => {
    const f = fixture()
    const first = await relayedTransfer(f.app, f.wallet, relay, 'policy-1', call, f.store)
    const again = await relayedTransfer(f.app, f.wallet, relay, 'policy-1', {...call, to: REGISTRY.toUpperCase().replace('0X', '0x') as Address}, f.store)
    expect(again).toEqual(first)
    expect(mocks.submit).toHaveBeenCalledTimes(1)
    expect(mocks.made).toHaveLength(1)
    expect(f.waitForTransaction).toHaveBeenCalledExactlyOnceWith(first, {persist: expect.any(Function) as unknown})
    // A journal the wallet's own transfer wrote under the name is observed the same way.
    const direct: WalletTransactionJournal = {schemaVersion: 1, chainId: 43112, from: account.address, request: {to: REGISTRY, data: '0x12345678'}, phase: 'submitted', hash: hash('d1')}
    await f.store.save(`transfer-${keyFor('sent-directly')}`, direct)
    await expect(relayedTransfer(f.app, f.wallet, relay, 'sent-directly', call, f.store)).resolves.toMatchObject({hash: hash('d1'), phase: 'confirmed'})
    expect(mocks.submit).toHaveBeenCalledTimes(1)
    // What the observation learns is saved under the same key.
    await f.waitForTransaction.mock.calls[1]![1]!.persist({...direct, phase: 'confirmed'})
    expect(await f.store.load(`transfer-${keyFor('sent-directly')}`)).toMatchObject({phase: 'confirmed'})
  })

  it('refuses a name that already identifies another request, journalled or only signed', async () => {
    const f = fixture()
    const save = (name: string, request: WalletTransactionJournal['request']) => f.store.save(`transfer-${keyFor(name)}`, {schemaVersion: 1, chainId: 43112, from: account.address, request, phase: 'submitted', hash: hash('d1')})
    await save('other-target', {to: at('99'), data: '0x12345678'})
    await save('other-data', {to: REGISTRY, data: '0x12345679'})
    await save('no-data', {to: REGISTRY})
    await save('with-value', {to: REGISTRY, data: '0x12345678', value: 1n})
    for (const name of ['other-target', 'other-data', 'no-data', 'with-value']) {
      await expect(relayedTransfer(f.app, f.wallet, relay, name, call, f.store), name).rejects.toThrow('Transaction name already identifies a different request')
    }
    await f.store.save(`relay-attempt-${keyFor('signed-other-target')}`, attempt(at('99'), '0x12345678'))
    await f.store.save(`relay-attempt-${keyFor('signed-other-data')}`, attempt(REGISTRY, '0x12345679'))
    for (const name of ['signed-other-target', 'signed-other-data']) {
      await expect(relayedTransfer(f.app, f.wallet, relay, name, call, f.store), name).rejects.toThrow('Transaction name already identifies a different request')
    }
    expect(mocks.made).toHaveLength(0)
    expect(f.waitForTransaction).not.toHaveBeenCalled()
    // The same request under its name goes on: the submitter resumes it from the store.
    await f.store.save(`relay-attempt-${keyFor('signed-same')}`, attempt(REGISTRY, '0x12345678'))
    await expect(relayedTransfer(f.app, f.wallet, relay, 'signed-same', call, f.store)).resolves.toMatchObject({hash: TX})
  })

  it('journals nothing when the relayed call fails, and leaves the wallet alone', async () => {
    const f = fixture()
    mocks.submit.mockRejectedValue(new Error('No approved relayer authenticated'))
    await expect(relayedTransfer(f.app, f.wallet, relay, 'policy-1', call, f.store)).rejects.toThrow('No approved relayer authenticated')
    expect(await f.store.load(`transfer-${keyFor('policy-1')}`)).toBeUndefined()
    expect(f.transfer).not.toHaveBeenCalled()
  })

  it.each(['', '-leading', 'has space', 'a/b', 'x'.repeat(102)])('refuses the transaction name %j before the store is touched', async name => {
    const f = fixture()
    const error = await relayedTransfer(f.app, f.wallet, relay, name, call, f.store).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TasraError)
    expect((error as Error).message).toBe('Invalid transaction name')
    expect(f.locks).toEqual([])
    expect(mocks.made).toHaveLength(0)
  })
})

describe('the approval policy with a relay', () => {
  function setup() {
    const f = fixture()
    let installed = false
    const approvers = [createIdentity(), createIdentity()].map(identity => identityApprover(identity).publicKey)
    f.readContract.mockImplementation(async ({functionName}: {functionName: string}) => !installed
      ? (functionName === 'dualControlApprovers' ? [] : [0, ZERO])
      : functionName === 'dualControlApprovers' ? approvers.map(key => toHex(key)) : [2, ZERO])
    mocks.submit.mockImplementation(async () => { installed = true; return {id: hash('c1'), txHash: TX} })
    const frost = vi.fn(async () => ({slotId: SLOT, mode: 0, epoch: 1, threshold: {k: 2, n: 3}, publicKey: '0x01', ready: true}))
    const app = {...f.app, slots: {frost, get: frost}} as unknown as TasraApplication
    return {...f, app, approvers}
  }

  it('forwards setDualControlPolicy through the relayer and never asks the wallet to send', async () => {
    const s = setup()
    const result = await setApprovalPolicy(s.app, SLOT, {quorum: 2, approvers: s.approvers}, {wallet: s.wallet, store: s.store, relay})
    expect(result).toMatchObject({phase: 'confirmed', hash: TX, relay: {txHash: TX}})
    const [to, data, label] = mocks.submit.mock.calls[0]! as [Address, Hex, string]
    expect(to).toBe(REGISTRY)
    expect(label).toBe('setDualControlPolicy')
    const decoded = decodeFunctionData({abi: keyRegistryAbi, data})
    expect(decoded.functionName).toBe('setDualControlPolicy')
    expect(decoded.args).toEqual([SLOT, 2, ZERO, s.approvers.map(key => toHex(key))])
    expect(s.transfer).not.toHaveBeenCalled()
    // Journalled under the same name the direct transaction would have had.
    expect(await s.store.load(`transfer-${keyFor(`approval-${SLOT.slice(2)}`)}`)).toMatchObject({hash: TX})
  })

  it('still judges the policy on chain after a relayed call', async () => {
    const s = setup()
    // The relayer reports success, the chain shows no policy: not confirmed.
    mocks.submit.mockImplementation(async () => ({id: hash('c1'), txHash: TX}))
    await expect(setApprovalPolicy(s.app, SLOT, {quorum: 2, approvers: s.approvers}, {wallet: s.wallet, store: s.store, relay})).rejects.toThrow('On-chain approval policy differs from the requested policy')
  })

  it('sends from the wallet, as before, without a relay', async () => {
    const s = setup()
    s.transfer.mockImplementation((async () => ({hash: SLOT, phase: 'confirmed'})) as never)
    s.readContract.mockImplementation(async ({functionName}: {functionName: string}) => s.transfer.mock.calls.length
      ? (functionName === 'dualControlApprovers' ? s.approvers.map(key => toHex(key)) : [2, ZERO]) : (functionName === 'dualControlApprovers' ? [] : [0, ZERO]))
    await setApprovalPolicy(s.app, SLOT, {quorum: 2, approvers: s.approvers}, {wallet: s.wallet, store: s.store})
    expect(s.transfer).toHaveBeenCalledTimes(1)
    expect(mocks.made).toHaveLength(0)
  })
})

describe('the rotation lock with a relay', () => {
  function setup() {
    const f = fixture()
    let locked = false
    f.readContract.mockImplementation(async ({functionName}: {functionName: string}) => {
      if (functionName === 'getKeySlot') return {creator: account.address, ruleCommitment: hash('aa'), threshold: {k: 2, n: 3}, mode: 0, publicKey: '0x02', epoch: 1n, committeeVersion: 1n, exists: true, cancelled: false, expiry: 0n, ruleVersion: 1n, auth: 1}
      if (functionName === 'lastRotatedAt') return locked ? ROTATION_LOCK_SENTINEL : 0n
      throw new Error(`Unexpected read ${functionName}`)
    })
    mocks.submit.mockImplementation(async () => { locked = true; return {id: hash('c1'), txHash: TX} })
    return f
  }

  it('forwards lockKeyRotation through the relayer and never asks the wallet to send', async () => {
    const s = setup()
    const result = await lockKeyRotation(s.app, SLOT, {wallet: s.wallet, store: s.store, relay})
    expect(result).toMatchObject({phase: 'confirmed', hash: TX, relay: {txHash: TX}})
    const [to, data, label] = mocks.submit.mock.calls[0]! as [Address, Hex, string]
    expect(to).toBe(REGISTRY)
    expect(label).toBe('lockKeyRotation')
    expect(decodeFunctionData({abi: keyRegistryAbi, data})).toMatchObject({functionName: 'lockKeyRotation', args: [SLOT]})
    expect(s.transfer).not.toHaveBeenCalled()
    expect(await s.store.load(`transfer-${keyFor(`rotation-lock-${SLOT.slice(2)}`)}`)).toMatchObject({hash: TX})
  })

  it('sends from the wallet, as before, without a relay', async () => {
    const s = setup()
    let locked = false
    s.transfer.mockImplementation((async () => { locked = true; return {hash: SLOT, phase: 'confirmed'} }) as never)
    s.readContract.mockImplementation(async ({functionName}: {functionName: string}) => functionName === 'lastRotatedAt' ? (locked ? ROTATION_LOCK_SENTINEL : 0n)
      : {creator: account.address, ruleCommitment: hash('aa'), threshold: {k: 2, n: 3}, mode: 0, publicKey: '0x02', epoch: 1n, committeeVersion: 1n, exists: true, cancelled: false, expiry: 0n, ruleVersion: 1n, auth: 1})
    await lockKeyRotation(s.app, SLOT, {wallet: s.wallet, store: s.store})
    expect(s.transfer).toHaveBeenCalledTimes(1)
    expect(mocks.made).toHaveLength(0)
  })
})

describe('slot creation with a relay', () => {
  const deployment = {schemaVersion: 1 as const, name: 'local', rpcUrl: 'http://localhost:1', chainId: 43112, coordinator: 'lowest-operator-id' as const, addresses: {KeyRegistry: REGISTRY, NodeRegistry: at('22')}}

  it('gives the write client of a prepared creation the caller\'s relay configuration, and none when there is none', async () => {
    const journal = prepareSlot(deployment, account.address, {rule: 'verify:demo', mode: 'frost', k: 2, n: 3})
    mocks.create.mockImplementation(async (args: {slotId: Hex; ruleSalt: Hex}) => ({slotId: args.slotId, ruleSalt: args.ruleSalt}))
    await createPreparedSlot(journal, {wallet: viemWallet, persist: vi.fn(), relay})
    expect(mocks.writers).toHaveLength(1)
    expect(mocks.writers[0]!.relay).toBe(relay)
    expect(mocks.writers[0]).toMatchObject({rpcUrl: deployment.rpcUrl, chainId: 43112, wallet: viemWallet})
    await createPreparedSlot(prepareSlot(deployment, account.address, {rule: 'verify:demo', mode: 'frost', k: 2, n: 3}), {wallet: viemWallet, persist: vi.fn()})
    expect(mocks.writers[1]).not.toHaveProperty('relay')
  })

  it('gives both write clients of an application slot the caller\'s relay configuration, and none when there is none', async () => {
    const request: CreateApplicationSlot = {name: 'notes', mode: 'bls', threshold: {k: 2, n: 3}, verifiers: {committee: 3, quorum: 2},
      policy: JSON.stringify({credentials: [{id: 'employee', format: 'dc+sd-jwt', meta: {vct_values: ['Employee']}, claims: [{path: ['iss'], values: ['did:example:issuer']}]}]})}
    mocks.create.mockImplementation(async (args: {slotId: Hex; ruleSalt: Hex; recovery: {onTransaction(event: unknown): Promise<void>}}) => {
      await args.recovery.onTransaction({step: 'commit', phase: 'confirmed', hash: hash('02')})
      await args.recovery.onTransaction({step: 'reveal', phase: 'confirmed', hash: hash('03')})
      return {slotId: args.slotId, ruleSalt: args.ruleSalt}
    })
    mocks.provision.mockResolvedValue({})
    mocks.policy.mockImplementation(async (_id: Hex, _committee: number, _quorum: number, persist: (event: unknown) => Promise<void>) => {
      await persist({phase: 'submitting'})
      await persist({phase: 'confirmed', hash: hash('04')})
      return hash('04')
    })
    for (const [name, configured] of [['notes', relay], ['plain', undefined]] as const) {
      mocks.writers.length = 0
      const store = createMemoryStore()
      const metadata = {auth: 1, exists: true, cancelled: false, mode: 1, epoch: 1, threshold: {k: 2, n: 3}, publicKey: '0x1234'}
      const chain = {addresses: deployment.addresses, client: {getChainId: async () => 43112, getCode: async () => '0x01', waitForTransactionReceipt: vi.fn(async () => ({status: 'success'}))},
        readers: {keyRegistry: {getKeySlot: vi.fn(async () => { const saved = (await store.load<ReadySlotJournal>(`slot-${name}`))!; return {...metadata, creator: account.address, ruleCommitment: ruleCommitment(saved.creation.intent.ruleSalt, saved.request.policy)} }),
          verifierPolicy: vi.fn(async () => [3, 2])}}}
      const app = createTasra({deployment, chain: chain as unknown as TasraChainClient})
      await createApplicationSlot(app, {...request, name}, {wallet: viemWallet, signer: account, store, keeperUrl: () => 'http://localhost:8091', ...(configured ? {relay: configured} : {})})
      // One write client for the creation, one for the verifier policy.
      expect(mocks.writers, name).toHaveLength(2)
      for (const made of mocks.writers) {
        if (configured) expect(made.relay, name).toBe(relay)
        else expect(made, name).not.toHaveProperty('relay')
      }
    }
  })
})
