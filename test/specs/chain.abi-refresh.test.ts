// The vendored KeyRegistry ABI must track the network contract it decodes.
//
// KeyRegistry / committee-draw reverts such as `KeeperTagRequired()` reached callers as "unknown
// reason" because the 0.5.0 ABI lacked them. The fragments below are copied verbatim from the
// keykeeper-network build artifact (KeyRegistry.json `abi`). Settlement is refreshed separately
// (feat/settlement-v9), which also keeps the 0.5.0 events as decode-only history.
//
// Refreshing KeyRegistry also makes the generated `slotCommits` six words, which a registry from
// before reveal paths does not return. The SDK readers that only need the four historical words
// must keep decoding BOTH registry generations.
import {describe, expect, it} from 'vitest'
import {
  createPublicClient, custom, decodeFunctionData, encodeAbiParameters, encodeErrorResult,
  type Hex,
} from 'viem'
import {describeRevert} from '../../src/chain/revertReason.js'
import {SlotCommitmentExpiredError, assertExpiredSlotCommitment} from '../../src/chain/commitmentRecovery.js'
import {slotCommitsAbi, slotCommitsWithPathAbi} from '../../src/chain/slotCommitsAbi.js'
import {keyRegistryAbi} from '../../src/chain/abis/keyRegistry.js'
import type {TasraChainClient} from '../../src/chain/client.js'

const h = (byte: number, length = 32): Hex => `0x${byte.toString(16).padStart(2, '0').repeat(length)}`
// KeyRegistry.json (network origin/develop 6dd600d).
const keyRegistryErrors = [
  {"type":"error","name":"KeeperTagRequired","inputs":[]},
  {"type":"error","name":"DrawVetoed","inputs":[{"name":"have","type":"uint256","internalType":"uint256"},{"name":"need","type":"uint256","internalType":"uint256"},{"name":"changed","type":"uint256","internalType":"uint256"}]},
  {"type":"error","name":"IneligibleOperator","inputs":[{"name":"operator","type":"address","internalType":"address"},{"name":"reason","type":"uint8","internalType":"uint8"}]},
  {"type":"error","name":"StaleDrawFreeze","inputs":[{"name":"asOf","type":"uint256","internalType":"uint256"},{"name":"floor","type":"uint256","internalType":"uint256"}]},
  {"type":"error","name":"FutureDrawBlock","inputs":[{"name":"asOf","type":"uint256","internalType":"uint256"},{"name":"current","type":"uint256","internalType":"uint256"}]},
  {"type":"error","name":"CommitNotExpired","inputs":[{"name":"current","type":"uint64","internalType":"uint64"},{"name":"expiry","type":"uint64","internalType":"uint64"}]},
] as const

describe('KeyRegistry and committee-draw reverts', () => {
  const revert = (data: Hex) => Object.assign(new Error('Execution reverted for an unknown reason.'), {cause: Object.assign(new Error('rpc'), {data})})
  const operator = h(0x22, 20)
  it.each([
    ['KeeperTagRequired', [], 'KeeperTagRequired()'],
    ['DrawVetoed', [3n, 5n, 1n], 'DrawVetoed(3, 5, 1)'],
    ['IneligibleOperator', [operator, 2], `IneligibleOperator(${operator}, 2)`],
    ['StaleDrawFreeze', [90n, 100n], 'StaleDrawFreeze(90, 100)'],
    ['FutureDrawBlock', [120n, 110n], 'FutureDrawBlock(120, 110)'],
    ['CommitNotExpired', [4n, 6n], 'CommitNotExpired(4, 6)'],
  ] as const)('names %s from its selector data', (errorName, args, expected) => {
    const data = encodeErrorResult({abi: keyRegistryErrors, errorName, args: args})
    expect(describeRevert(revert(data))).toBe(expected)
  })
})

describe('slotCommits on both registry generations', () => {
  const creator = h(0x22, 20)
  const fourWords = encodeAbiParameters(
    [{type: 'uint64'}, {type: 'uint64'}, {type: 'address'}, {type: 'bool'}], [5n, 8n, creator, false])
  const sixWords = encodeAbiParameters(
    [{type: 'uint64'}, {type: 'uint64'}, {type: 'address'}, {type: 'bool'}, {type: 'uint48'}, {type: 'uint8'}], [5n, 8n, creator, false, 100, 2])

  /** A client whose eth_call answers `slotCommits` with `words`, decoded by viem through the caller's ABI. */
  function registryClient(words: Hex) {
    return createPublicClient({transport: custom({request: async ({method, params}: {method: string; params?: unknown}) => {
      if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
      const {data} = (params as [{data: Hex}])[0]
      expect(decodeFunctionData({abi: keyRegistryAbi, data}).functionName).toBe('slotCommits')
      return words
    }})})
  }

  it('the generated ABI is the six-word form, and the six-word fragment matches it', () => {
    const generated = keyRegistryAbi.find(i => i.type === 'function' && i.name === 'slotCommits')
    expect(generated?.outputs.map(o => o.type)).toEqual(['uint64', 'uint64', 'address', 'bool', 'uint48', 'uint8'])
    expect(slotCommitsWithPathAbi[0].outputs.map(o => o.type)).toEqual(generated?.outputs.map(o => o.type))
    expect(slotCommitsAbi[0].outputs.map(o => o.type)).toEqual(['uint64', 'uint64', 'address', 'bool'])
  })

  it.each([['four-word (pre-reveal-path)', fourWords], ['six-word (path-recording)', sixWords]] as const)(
    'the four-word reader decodes a %s registry', async (_, words) => {
      const commit = await registryClient(words).readContract({address: h(0x11, 20), abi: slotCommitsAbi, functionName: 'slotCommits', args: [h(0x33)]})
      expect(commit).toEqual([5n, 8n, creator, false])
    })

  it('the six-word reader still fails short on an older registry (the legacy signal)', async () => {
    await expect(registryClient(fourWords).readContract({address: h(0x11, 20), abi: slotCommitsWithPathAbi, functionName: 'slotCommits', args: [h(0x33)]}))
      .rejects.toThrow()
    expect(await registryClient(sixWords).readContract({address: h(0x11, 20), abi: slotCommitsWithPathAbi, functionName: 'slotCommits', args: [h(0x33)]}))
      .toEqual([5n, 8n, creator, false, 100, 2]) // viem decodes uint48 and smaller as number
  })

  it.each([['four-word', fourWords], ['six-word', sixWords]] as const)(
    'commitment recovery decodes a %s slotCommits answer at its call site', async (_, words) => {
      const registry = h(0x11, 20)
      const real = registryClient(words)
      const readContract = async (request: {functionName: string}) => {
        if (request.functionName === 'slotCommits') return real.readContract(request as Parameters<typeof real.readContract>[0])
        if (request.functionName === 'getKeySlot') return {exists: false}
        if (request.functionName === 'randomBeacon') return registry
        if (request.functionName === 'epoch') return 9n
        throw new Error(`unexpected read ${request.functionName}`)
      }
      const chain = {addresses: {KeyRegistry: registry}, client: {getChainId: async () => 31337, getBlockNumber: async () => 1n, readContract}} as unknown as TasraChainClient
      const expired = new SlotCommitmentExpiredError(31337, registry, h(0x44), h(0x33), creator, h(0x55))
      await expect(assertExpiredSlotCommitment(chain, expired)).resolves.toBeUndefined()
    })
})
