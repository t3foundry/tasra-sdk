// `rotateKey(slot, reason, {expectedEpoch})` binds a rotation to the epoch the caller decided at
// (`KeyRegistry.rotateKeyAtEpoch`), so a retried or late rotation cannot rotate the NEXT epoch.
// Without `expectedEpoch` the call is the unbound `rotateKey(slot, reason)`, as before.
//
// rotateKey is a local-key call (wallet.writeContract), so the fixture captures the call object
// the wallet would sign, encodes it and decodes the calldata against the vendored ABI: the shape
// is re-derived from the ABI, not restated. The relay submitter is poisoned: nothing may go there.
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {
  BaseError,
  ContractFunctionRevertedError,
  createWalletClient,
  decodeFunctionData,
  defineChain,
  encodeErrorResult,
  encodeFunctionData,
  http,
  toFunctionSelector,
  type Address,
  type Hex,
} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import {createTasraWriteClient} from '../../src/chain/write.js'
import {keyRegistryAbi} from '../../src/chain/abis/keyRegistry.js'
import {StaleEpochError} from '../../src/chain/index.js'

const mocks = vi.hoisted(() => ({submit: vi.fn(), read: vi.fn(), receipt: vi.fn()}))
vi.mock('viem', async original => ({
  ...await original<typeof import('viem')>(),
  createPublicClient: () => ({readContract: mocks.read, getTransactionReceipt: mocks.receipt}),
}))
vi.mock('../../src/chain/registeredRelay.js', async original => ({
  ...await original<typeof import('../../src/chain/registeredRelay.js')>(),
  createRegisteredRelaySubmitter: () => ({submit: mocks.submit}),
}))

const hash = (v: string): Hex => `0x${v.repeat(32)}`
const REGISTRY: Address = `0x${'11'.repeat(20)}`
const ME = privateKeyToAccount(hash('01')).address
const SLOT = hash('04')
const TX = hash('09')
const chain = defineChain({id: 31337, name: 'fixture', nativeCurrency: {name: 'ETH', symbol: 'ETH', decimals: 18}, rpcUrls: {default: {http: ['http://localhost:1']}}})

/** The slot's on-chain epoch; a successful rotation bumps it, as the contract does. */
let epoch: bigint
let wallet: ReturnType<typeof createWalletClient>

function fixture() {
  wallet = createWalletClient({account: privateKeyToAccount(hash('01')), chain, transport: http()})
  vi.spyOn(wallet, 'sendTransaction').mockRejectedValue(new Error('Unexpected direct gas payment'))
  vi.spyOn(wallet, 'writeContract').mockImplementation(async () => {
    epoch += 1n
    return TX
  })
  return createTasraWriteClient({rpcUrl: 'http://localhost:1', wallet: wallet as never, addresses: {KeyRegistry: REGISTRY}})
}

/** Every call the wallet was asked to sign, as calldata decoded with the vendored ABI. */
function signed() {
  return vi.mocked(wallet.writeContract).mock.calls.map(([call]) => {
    const c = call as unknown as {address: Address; abi: typeof keyRegistryAbi; functionName: string; args: readonly unknown[]}
    const data = encodeFunctionData({abi: c.abi, functionName: c.functionName, args: c.args} as never)
    return {to: c.address, selector: data.slice(0, 10), ...decodeFunctionData({abi: keyRegistryAbi, data})}
  })
}

/** The revert viem raises when `rotateKeyAtEpoch` fails estimation with `StaleEpoch(submitted, current)`. */
function staleRevert(submitted: bigint, current: bigint): BaseError {
  const data = encodeErrorResult({abi: keyRegistryAbi, errorName: 'StaleEpoch', args: [submitted, current]})
  return new BaseError('execution reverted', {cause: new ContractFunctionRevertedError({abi: keyRegistryAbi, data, functionName: 'rotateKeyAtEpoch'})})
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  epoch = 7n
  mocks.read.mockImplementation(async ({functionName}: {functionName: string}) => {
    switch (functionName) {
      case 'getKeySlot':
        return {
          creator: ME, ruleCommitment: hash('aa'), threshold: {k: 2, n: 3}, mode: 0, publicKey: '0x02',
          epoch, committeeVersion: 1n, exists: true, cancelled: false, expiry: 0n, ruleVersion: 1n, auth: 1,
        }
      case 'lastRotatedAt':
        return 0n
      default:
        throw new Error(`Unexpected read ${functionName}`)
    }
  })
  mocks.receipt.mockResolvedValue({status: 'success', logs: []})
  mocks.submit.mockRejectedValue(new Error('Unexpected relayed call'))
})

describe('rotateKey with expectedEpoch sends rotateKeyAtEpoch', () => {
  it('encodes rotateKeyAtEpoch(slot, expectedEpoch, reason) at the rotateKeyAtEpoch selector', async () => {
    expect(await fixture().rotateKey(SLOT, 'compromised', {expectedEpoch: 7n})).toBe(TX)
    expect(signed()).toEqual([{
      to: REGISTRY,
      selector: toFunctionSelector('rotateKeyAtEpoch(bytes32,uint64,string)'),
      functionName: 'rotateKeyAtEpoch',
      args: [SLOT, 7n, 'compromised'],
    }])
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('accepts a safe-integer number and defaults the reason to empty', async () => {
    await fixture().rotateKey(SLOT, undefined, {expectedEpoch: 7})
    expect(signed()).toMatchObject([{functionName: 'rotateKeyAtEpoch', args: [SLOT, 7n, '']}])
  })

  it('without expectedEpoch is the unbound rotateKey(slot, reason), as before', async () => {
    const client = fixture()
    await client.rotateKey(SLOT, 'why')
    await client.rotateKey(SLOT, 'why', {})
    expect(signed()).toEqual([
      {to: REGISTRY, selector: toFunctionSelector('rotateKey(bytes32,string)'), functionName: 'rotateKey', args: [SLOT, 'why']},
      {to: REGISTRY, selector: toFunctionSelector('rotateKey(bytes32,string)'), functionName: 'rotateKey', args: [SLOT, 'why']},
    ])
  })

  it.each([-1n, 1n << 64n, 1.5, Number.NaN, '7'])('refuses expectedEpoch %s before reading or signing', async bad => {
    const client = fixture()
    await expect(client.rotateKey(SLOT, '', {expectedEpoch: bad as never})).rejects.toThrow(/expectedEpoch/)
    expect(wallet.writeContract).not.toHaveBeenCalled()
  })
})

describe('StaleEpoch is a typed, non-retryable refusal', () => {
  async function stale(run: () => Promise<unknown>): Promise<StaleEpochError> {
    const e = await run().catch((err: unknown) => err)
    expect(e).toBeInstanceOf(StaleEpochError)
    expect((e as StaleEpochError).retryable).toBe(false)
    return e as StaleEpochError
  }

  it('a retry after the rotation landed is refused before signing, naming both epochs', async () => {
    const client = fixture()
    await client.rotateKey(SLOT, 'r', {expectedEpoch: 7n})
    const e = await stale(() => client.rotateKey(SLOT, 'r', {expectedEpoch: 7n}))
    expect(e).toMatchObject({code: 'stale-epoch', slotId: SLOT, expectedEpoch: 7n, currentEpoch: 8n, txHash: undefined})
    expect(e.message).toMatch(/expected epoch 7.*epoch 8/)
    expect(wallet.writeContract).toHaveBeenCalledTimes(1)
  })

  it('decodes StaleEpoch(expected, current) when the chain refuses the write', async () => {
    const client = fixture()
    vi.mocked(wallet.writeContract).mockRejectedValue(staleRevert(7n, 9n))
    const e = await stale(() => client.rotateKey(SLOT, 'r', {expectedEpoch: 7n}))
    expect(e).toMatchObject({slotId: SLOT, expectedEpoch: 7n, currentEpoch: 9n})
    expect(e.cause).toBeInstanceOf(BaseError)
  })

  it('decodes it from raw RPC revert data too', async () => {
    const client = fixture()
    const data = encodeErrorResult({abi: keyRegistryAbi, errorName: 'StaleEpoch', args: [7n, 8n]})
    vi.mocked(wallet.writeContract).mockRejectedValue(new BaseError('execution reverted', {cause: Object.assign(new Error('rpc'), {data})}))
    expect(await stale(() => client.rotateKey(SLOT, 'r', {expectedEpoch: 7n}))).toMatchObject({expectedEpoch: 7n, currentEpoch: 8n})
  })

  it('a write mined but reverted after another rotation is StaleEpoch with the tx hash', async () => {
    const client = fixture()
    vi.mocked(wallet.writeContract).mockImplementation(async () => {
      epoch = 8n // someone else's rotation landed first
      return TX
    })
    mocks.receipt.mockResolvedValue({status: 'reverted', logs: []})
    const e = await stale(() => client.rotateKey(SLOT, 'r', {expectedEpoch: 7n}))
    expect(e).toMatchObject({expectedEpoch: 7n, currentEpoch: 8n, txHash: TX})
  })

  it('a mined revert at the same epoch is not called stale', async () => {
    const client = fixture()
    vi.mocked(wallet.writeContract).mockResolvedValue(TX)
    mocks.receipt.mockResolvedValue({status: 'reverted', logs: []})
    const e = await client.rotateKey(SLOT, 'r', {expectedEpoch: 7n}).catch((err: unknown) => err)
    expect(e).not.toBeInstanceOf(StaleEpochError)
    expect((e as Error).message).toMatch(/rotateKeyAtEpoch REVERTED/)
  })

  it('other write errors pass through unchanged', async () => {
    const client = fixture()
    const boom = new Error('user rejected')
    vi.mocked(wallet.writeContract).mockRejectedValue(boom)
    await expect(client.rotateKey(SLOT, 'r', {expectedEpoch: 7n})).rejects.toBe(boom)
  })
})
