// AR-15: a registry that charges a slot creation deposit pulls it from the creator INSIDE the
// commit (`KeyRegistry._commitKeySlot`: `token.transferFrom(_msgSender(), registry, deposit)`), so
// the creator's TSRA allowance to KeyRegistry must cover it before the commit is sent. The deposit
// comes back as the slot's Settlement credit on the reveal; a commitment left to expire forfeits it.
//
// The fixture below models the registry faithfully enough to fail the old client: a relayed commit
// REVERTS unless the creator's allowance covers the deposit, and it CONSUMES that allowance - so two
// creations racing one owner's allowance are caught as well.
//
// ⚠ The approve must go out under the creator's own key, never through the relay: TasraToken is
//   not ERC-2771-aware, so a relayed approve would set the FORWARDER's allowance, and the commit
//   (whose `_msgSender()` is the creator) would still revert. The network CLI's twin is
//   `ensure_commit_deposit` in crates/tools/tasra-cli/src/slot.rs.
import {beforeEach, expect, it, vi} from 'vitest'
import {ContractFunctionExecutionError, ContractFunctionRevertedError, createWalletClient, decodeFunctionData, defineChain, http, type Hex} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import {createNamedWriteClient} from '../support/namedWrites.js'
import {keyRegistryAbi} from '../../src/chain/abis/keyRegistry.js'
import {SlotCreationDepositError} from '../../src/chain/index.js'

const mocks = vi.hoisted(() => ({submit: vi.fn(), read: vi.fn(), receipt: vi.fn()}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => ({readContract: mocks.read, getTransactionReceipt: mocks.receipt})}))
vi.mock('../../src/chain/registeredRelay.js', async original => ({...await original<typeof import('../../src/chain/registeredRelay.js')>(), createRegisteredRelaySubmitter: () => ({submit: mocks.submit, standing: async () => ({state: 'free'})})}))

const hash = (v: string) => `0x${v.repeat(32)}` as Hex
const at = (v: string) => `0x${v.repeat(20)}` as const
const KEY_REGISTRY = at('11'), NODE_REGISTRY = at('33'), TOKEN = at('44'), BOOK_TOKEN = at('55'), RELAY = at('66')
const chain = defineChain({id: 31337, name: 'fixture', nativeCurrency: {name: 'ETH', symbol: 'ETH', decimals: 18}, rpcUrls: {default: {http: ['http://localhost:1']}}})
const creator = privateKeyToAccount(hash('01'))
const SEED_SIG = `0x${'5c'.repeat(64)}` as Hex, SEED_DIGEST = `0x${'aa'.repeat(32)}` as Hex
const seedFetch = async () => ({ok: true, status: 200, headers: new Headers(), json: async () => ({commitment: hash('07'), digest: SEED_DIGEST, signature: SEED_SIG}), text: async () => ''}) as unknown as Response

/** On-chain state the fixture registry and token keep. `deposit: 'absent'` is a registry from before AR-15. */
let state: {deposit: bigint | 'absent' | Error; balance: bigint; allowance: bigint; approves: {to: string; spender: string; amount: bigint}[]; order: string[]}

/** What a read of a selector the contract does not have looks like through viem: a revert with no data. */
const missingSelector = (functionName: string) => new ContractFunctionExecutionError(
  new ContractFunctionRevertedError({abi: keyRegistryAbi, functionName}),
  {abi: keyRegistryAbi, functionName, contractAddress: KEY_REGISTRY},
)

function writer() {
  const wallet = createWalletClient({account: creator, chain, transport: http()})
  // Only the TSRA approve may go out under the creator's own key; everything else is relayed.
  vi.spyOn(wallet, 'writeContract').mockImplementation((async (call: {address: string; functionName: string; args: readonly unknown[]}) => {
    if (call.functionName !== 'approve') throw new Error(`Unexpected direct transaction ${call.functionName}`)
    const [spender, amount] = call.args as [string, bigint]
    state.approves.push({to: call.address, spender, amount})
    state.order.push('approve')
    // ERC-20 approve SETS the allowance; it does not add to it.
    if (call.address === TOKEN && spender === KEY_REGISTRY) state.allowance = amount
    return hash('a1')
  }) as never)
  vi.spyOn(wallet, 'sendTransaction').mockRejectedValue(new Error('Unexpected direct gas payment'))
  return createNamedWriteClient({
    rpcUrl: 'http://localhost:1',
    wallet,
    // The address book names a DIFFERENT token: the registry pulls `NodeRegistry.token()`, so that is the one to approve.
    addresses: {KeyRegistry: KEY_REGISTRY, ThresholdRandomBeacon: KEY_REGISTRY, ServiceRegistry: KEY_REGISTRY, TasraToken: BOOK_TOKEN},
    relay: {
      forwarder: RELAY,
      approvals: [{chainId: 31337, registry: KEY_REGISTRY, serviceId: hash('02'), owner: KEY_REGISTRY, serviceType: 0, revision: 1n, manifestHash: hash('03')}],
      transport: {request: vi.fn(), relayRequest: vi.fn()},
    },
  })
}

/** Every contract read the client made, by function name. */
const readNames = () => mocks.read.mock.calls.map(call => (call[0] as {functionName: string}).functionName)

const args = (slot = '04') => ({slotId: hash(slot), salt: hash('05'), ruleSalt: hash('06'), rule: 'verify:demo', k: 2, n: 3, mode: 'frost' as const, accountantUrls: ['http://a']})

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.stubGlobal('fetch', seedFetch)
  state = {deposit: 0n, balance: 0n, allowance: 0n, approves: [], order: []}
  mocks.read.mockImplementation(async ({address, functionName, args: a}: {address: string; functionName: string; args?: readonly unknown[]}) => {
    if (functionName === 'slotCreationDeposit') {
      if (state.deposit === 'absent') throw missingSelector(functionName)
      if (state.deposit instanceof Error) throw state.deposit
      return state.deposit
    }
    if (functionName === 'nodeRegistry') return NODE_REGISTRY
    if (functionName === 'token' && address === NODE_REGISTRY) return TOKEN
    if (functionName === 'balanceOf' && address === TOKEN) return state.balance
    if (functionName === 'allowance' && address === TOKEN) {
      expect(a).toEqual([creator.address, KEY_REGISTRY])
      return state.allowance
    }
    // computeCommitment(slotId, ruleCommitment, k, n, mode, salt, tags, creator): only this creation's
    // salt has a commitment on record, so a resumed creation finds no older SDK's fallback commitment.
    if (functionName === 'computeCommitment') return a?.[5] === hash('05') ? hash('07') : hash('0d')
    // A current (path-recording) registry answers six words; deposits exist only on such a registry.
    if (functionName === 'slotCommits') return a?.[0] === hash('07') ? [2n, 5n, creator.address, false, 100, 2] : [0n, 0n, `0x${'00'.repeat(20)}`, false, 0, 0]
    if (functionName === 'epoch') return 2n
    if (functionName === 'randomBeacon') return KEY_REGISTRY
    if (functionName === 'commitSeedDigest') return SEED_DIGEST
    throw new Error(`Unexpected read ${functionName} at ${address}`)
  })
  mocks.receipt.mockResolvedValue({status: 'success'})
  // The relayed KeyRegistry calls. A commit pulls the deposit from the creator's allowance, or reverts.
  mocks.submit.mockImplementation(async (_to: unknown, data: Hex) => {
    const call = decodeFunctionData({abi: keyRegistryAbi, data})
    state.order.push(call.functionName)
    if (call.functionName === 'commitKeySlotSeeded' || call.functionName === 'commitKeySlot') {
      const deposit = typeof state.deposit === 'bigint' ? state.deposit : 0n
      if (deposit > 0n) {
        if (state.allowance < deposit) throw new Error('ERC20InsufficientAllowance: commit reverted')
        state.allowance -= deposit
        state.balance -= deposit
      }
    }
    return {id: hash('08'), txHash: hash('09')}
  })
})

it('approves the deposit from the creator to KeyRegistry before a commit that pulls it', async () => {
  state.deposit = 10n ** 18n
  state.balance = 5n * 10n ** 18n
  const result = await writer().createSlotCommitReveal(args())
  expect(state.approves).toEqual([{to: TOKEN, spender: KEY_REGISTRY, amount: 10n ** 18n}])
  expect(state.order).toEqual(['approve', 'commitKeySlotSeeded', 'revealKeySlotWithSeed'])
  expect(result.depositApproveTx).toBe(hash('a1'))
  // The approve went out under the creator's key; the relay carried only KeyRegistry calls.
  for (const [to] of mocks.submit.mock.calls) expect(to).toBe(KEY_REGISTRY)
})

it('sends no approve when the existing allowance already covers the deposit', async () => {
  state.deposit = 100n
  state.balance = 1000n
  state.allowance = 250n
  const result = await writer().createSlotCommitReveal(args())
  expect(state.approves).toEqual([])
  expect(result.depositApproveTx).toBeUndefined()
  expect(state.allowance).toBe(150n)
})

it('reads no token state and sends no approve when the deposit is zero', async () => {
  const result = await writer().createSlotCommitReveal(args())
  expect(state.approves).toEqual([])
  expect(result.depositApproveTx).toBeUndefined()
  const reads = readNames()
  expect(reads).not.toContain('allowance')
  expect(reads).not.toContain('balanceOf')
})

it('treats a registry from before deposits (no slotCreationDeposit selector) as charging none', async () => {
  state.deposit = 'absent'
  await expect(writer().createSlotCommitReveal(args())).resolves.toMatchObject({seeded: true})
  expect(state.approves).toEqual([])
})

it('does not swallow a failed deposit read: nothing is approved or committed', async () => {
  state.deposit = new Error('rpc down')
  await expect(writer().createSlotCommitReveal(args())).rejects.toThrow('rpc down')
  expect(state.order).toEqual([])
})

it('refuses before approving or committing when the creator holds less TSRA than the deposit', async () => {
  state.deposit = 100n
  state.balance = 99n
  const err = await writer().createSlotCommitReveal(args()).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(SlotCreationDepositError)
  expect(err).toMatchObject({deposit: 100n, balance: 99n, creator: creator.address, token: TOKEN, retryable: false})
  expect(state.order).toEqual([])
})

it('serializes concurrent creations by one owner so neither commit finds its allowance consumed', async () => {
  state.deposit = 100n
  state.balance = 1000n
  const w = writer()
  const results = await Promise.allSettled([w.createSlotCommitReveal(args('04')), w.createSlotCommitReveal(args('0a'))])
  expect(results.map(r => r.status)).toEqual(['fulfilled', 'fulfilled'])
  expect(state.approves).toHaveLength(2)
  expect(state.balance).toBe(800n)
})

it('a resumed creation with a saved commit reads and pays no deposit again', async () => {
  state.deposit = 100n
  state.balance = 0n
  const onTransaction = vi.fn(async () => undefined)
  await writer().createSlotCommitReveal({...args(), recovery: {commitTx: hash('0c'), onTransaction}})
  expect(state.order).toEqual(['revealKeySlotWithSeed'])
  const reads = readNames()
  expect(reads).not.toContain('slotCreationDeposit')
})

it('reads the deposit a creation will charge, and zero on a registry from before deposits', async () => {
  state.deposit = 42n
  expect(await writer().slotCreationDeposit()).toBe(42n)
  state.deposit = 'absent'
  expect(await writer().slotCreationDeposit()).toBe(0n)
})
