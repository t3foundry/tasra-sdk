// Forwarded relay writes: what the submitter proves about an outcome and what it never does.
// - a request inside a forwarder batch (`executeBatch`) is confirmed, and one that executed and
//   reverted there is a definitive failure;
// - the receipt says which block and tag were read, and a required finality is honoured;
// - the wallet signature can have its own limit, with the relay clock stopped;
// - after an uncertain outcome nothing is re-signed and nothing more is sent (POSTs are counted);
// - a nonce another request spent is decided from the transaction that spent it, and the same
//   request under a second signature of its signer is never read as not executed.
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {createWalletClient, defineChain, encodeAbiParameters, encodeEventTopics, encodeFunctionData, hashTypedData, http, parseAbi, sha256, type Address, type Hex} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import {secp256k1} from '@noble/curves/secp256k1'
import type {TasraChainClient} from '../../src/chain/client.js'
import {authenticateApprovedService} from '../../src/chain/serviceIdentity.js'
import {reconcileRelayAttempt, relayForwarderAbi, RelayExecutionRevertedError, RelayOutcomeUnknownError, RelaySignerBusyError, RelaySupersededError,
  type RegisteredRelayConfig, type RelayAttempt, type RelayTransport} from '../../src/chain/registeredRelay.js'
import type {ServiceApproval} from '../../src/chain/services.js'
import {forgetRelayLanes, inRelayLane, liftRelayLaneFence, relayLaneCount, relayLaneFence} from '../../src/internal/relayLanes.js'
import {requestHash} from '../../src/oid4vp/binding.js'
import {bytesToHex, hexToBytes} from '../../src/crypto/hex.js'
import {onPausedClock, settledError, settledValue} from '../support/pausedClock.js'
import {RelayOperationConflictError} from '../../src/chain/relayOperation.js'
import {createSelfNamedSubmitter, forgetRecords, type SelfNamedConfig} from '../support/selfNamedRelay.js'

vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
/** The contract of the deployment that the reader asks whether it trusts the forwarder of a stored record. */
const deploymentRegistry = address('d0')
const forwarder = address('11'), target = address('22'), txHash = hash('33')
const account = privateKeyToAccount(hash('01')), other = privateKeyToAccount(hash('02'))
const chainDef = defineChain({id: 31337, name: 'fixture', nativeCurrency: {name: 'ETH', symbol: 'ETH', decimals: 18}, rpcUrls: {default: {http: ['http://localhost:1']}}})
const approval = (id: string): ServiceApproval => ({chainId: 31337, registry: address('44'), serviceId: hash(id), owner: address('55'), revision: 1n, manifestHash: hash('66'), serviceType: 0})
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const batchAbi = parseAbi(['function executeBatch((address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature)[] requests, address refundReceiver) payable'])
const forwardTypes = {ForwardRequest: [
  {name: 'from', type: 'address'}, {name: 'to', type: 'address'}, {name: 'value', type: 'uint256'},
  {name: 'gas', type: 'uint256'}, {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint48'}, {name: 'data', type: 'bytes'},
]} as const
type Wire = RelayAttempt['request']
const entry = (r: Wire) => ({from: r.from, to: r.to, value: 0n, gas: BigInt(r.gas), deadline: r.deadline, data: r.data, signature: r.signature})
const batchInput = (requests: ReturnType<typeof entry>[]) => encodeFunctionData({abi: batchAbi, functionName: 'executeBatch', args: [requests, address('99')]})
/** The same ECDSA signature in its other encoding (`s` → `n − s`, recovery flipped): it recovers to the same signer over the same request. */
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const otherEncoding = (signature: Hex): Hex => {
  const s = SECP256K1_N - BigInt(`0x${signature.slice(66, 130)}`), v = parseInt(signature.slice(130), 16)
  return `0x${signature.slice(2, 66)}${s.toString(16).padStart(64, '0')}${(v === 27 ? 28 : 27).toString(16)}`
}
const executed = (signer: Address, nonce: bigint, success: boolean, tx: Hex = txHash) => ({address: forwarder, transactionHash: tx,
  data: encodeAbiParameters([{type: 'uint256'}, {type: 'bool'}], [nonce, success]),
  topics: encodeEventTopics({abi: relayForwarderAbi, eventName: 'ExecutedForwardRequest', args: {signer}}), args: {signer, nonce, success}})

beforeEach(() => {
  vi.mocked(authenticateApprovedService).mockReset()
  vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => ({record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-forward']}} as Awaited<ReturnType<typeof authenticateApprovedService>>))
})

/** A chain and one relayer under the test's control. Nothing executes unless the test says so. A new harness is a new process: nothing fenced under an earlier one holds its signer. */
function harness() {
  // A world of its own, with a store of its own.
  forgetRecords()
  forgetRelayLanes()
  const wallet = createWalletClient({account, chain: chainDef, transport: http('http://localhost:1')})
  const sign = vi.spyOn(wallet, 'signTypedData')
  const state = {
    nonce: 0n,
    latest: {number: 20n, timestamp: BigInt(Math.floor(Date.now() / 1000)), hash: hash('a0')},
    tagged: {} as Record<string, {number: bigint; timestamp: bigint; hash: Hex}>,
    canonical: new Map<bigint, Hex>(),
    /** Timestamp of a block read by number; the head's when unset. */
    blockTime: undefined as bigint | undefined,
    /** The same, block by block, where the blocks of one test differ. */
    timeOf: undefined as ((block: bigint) => bigint | undefined) | undefined,
    /** What the reader's address book names: the deployment's key registry, unless a test says otherwise. */
    addresses: {KeyRegistry: deploymentRegistry} as Record<string, Address>,
    tx: undefined as {to: Address; value: bigint; input: Hex} | undefined,
    receipt: undefined as {status: string; logs: ReturnType<typeof executed>[]; gasUsed: bigint; effectiveGasPrice: bigint; blockNumber?: bigint; blockHash?: Hex} | undefined,
    logs: [] as ReturnType<typeof executed>[],
    status: {state: 'queued'} as Record<string, unknown>,
    request: undefined as Wire | undefined,
    /** The forwarder nonce at a block read by number, where it differs from `nonce`. */
    nonceAt: undefined as ((block: bigint | undefined) => bigint | undefined) | undefined,
    /** What a target answers to `isTrustedForwarder`; an Error is a read that fails. The deployment's own registry always trusts it. */
    trusts: true as boolean | Error,
    /** The same, target by target, where the targets of one batch differ. */
    trustOf: undefined as ((target: Address) => unknown) | undefined,
  }
  const client = {
    getChainId: vi.fn(async () => 31337), getBlockNumber: vi.fn(async () => 10n),
    getBlock: vi.fn(async (query: {blockTag?: string; blockNumber?: bigint}) => query.blockNumber !== undefined
      ? {number: query.blockNumber, timestamp: state.timeOf?.(query.blockNumber) ?? state.blockTime ?? state.latest.timestamp, hash: state.canonical.get(query.blockNumber) ?? hash('a0')}
      : state.tagged[query.blockTag ?? 'latest'] ?? state.latest),
    readContract: vi.fn(async (query?: {address?: Address; functionName?: string; blockNumber?: bigint}) => {
      if (query?.functionName === 'isTrustedForwarder') {
        if (query.address === deploymentRegistry) return true
        const answer = state.trustOf ? state.trustOf(query.address!) : state.trusts
        if (answer instanceof Error) throw answer
        return answer
      }
      return state.nonceAt?.(query?.blockNumber) ?? state.nonce
    }),
    estimateGas: vi.fn(async () => 100_000n),
    getTransaction: vi.fn(async () => { if (!state.tx) throw new Error('transaction not found'); return state.tx }),
    getTransactionReceipt: vi.fn(async () => { if (!state.receipt) throw new Error('receipt not found'); return state.receipt }),
    getLogs: vi.fn(async () => state.logs),
  }
  const chain = {client, addresses: state.addresses} as unknown as TasraChainClient
  const posts: {url: string; body: Uint8Array}[] = []
  let gets = 0
  const transport: RelayTransport = {request: vi.fn(), relayRequest: vi.fn(async (url, {body}) => {
    if (body) { posts.push({url, body}); state.request = JSON.parse(new TextDecoder().decode(body)) as Wire; return h.onPost(url) }
    gets++
    return encode({id: h.attemptId?.(), ...state.status})
  })}
  const persisted: RelayAttempt[] = []
  const h = {chain, client, wallet, sign, state, transport, posts, persisted, gets: () => gets,
    onPost: (_url: string): Uint8Array => encode({state: 'queued'}),
    attemptId: undefined as (() => string | undefined) | undefined,
    submitter: (overrides: Partial<SelfNamedConfig> = {}) => createSelfNamedSubmitter(chain,
      {approvals: [approval('01')], forwarder, transport, attemptMs: 1, pollMs: 10, timeoutMs: 300,
        persistAttempt: async a => { persisted.push(structuredClone(a)) }, ...overrides}, wallet),
    /** The relayer reports the request mined in `txHash`; the chain holds `input` there with these logs. */
    mine(input: (request: Wire) => Hex, logs: (request: Wire) => ReturnType<typeof executed>[], block?: {number: bigint; hash: Hex}, to: Address = forwarder) {
      h.attemptId = () => persisted.at(-1)?.id
      state.status = {state: 'mined', tx_hash: txHash}
      // The block is the chain's block at its height unless the test said otherwise.
      if (block && !state.canonical.has(block.number)) state.canonical.set(block.number, block.hash)
      client.getTransaction.mockImplementation(async () => ({to, value: 0n, input: input(state.request!)}))
      client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: logs(state.request!), gasUsed: 125_000n, effectiveGasPrice: 2n,
        ...(block ? {blockNumber: block.number, blockHash: block.hash} : {})}))
      client.getLogs.mockImplementation(async () => state.nonce > 0n ? logs(state.request!) : [])
    },
  }
  return h
}

describe('a forwarded request inside a forwarder batch', () => {
  const block = {number: 12n, hash: hash('b1')}
  /** Another signer's forward request, validly signed for `nonce`. */
  async function foreign(signer: typeof other, nonce: bigint, data: Hex = '0xaabbccdd') {
    const message = {from: signer.address, to: target, value: 0n, gas: 50_000n, nonce, deadline: 2_000_000_000, data}
    const signature = await signer.signTypedData({domain: {name: 'KeykeeperForwarder', version: '1', chainId: 31337, verifyingContract: forwarder}, types: forwardTypes, primaryType: 'ForwardRequest', message})
    return {from: message.from, to: message.to, value: 0n, gas: message.gas, deadline: message.deadline, data, signature}
  }

  it('is confirmed from the batch transaction that carries this exact request', async () => {
    const h = harness(), stranger = await foreign(other, 7n)
    h.mine(r => batchInput([stranger, entry(r)]), () => [executed(other.address, 7n, true), executed(account.address, 0n, true)], block)
    const receipt = await h.submitter().submit(target, '0x12345678')
    expect(receipt).toMatchObject({txHash, gasUsed: 125_000, blockNumber: '12', blockHash: hash('b1'), finality: 'latest'})
    expect(receipt.id).toBe(h.persisted[0]!.id)
    expect(h.posts).toHaveLength(1)
  })

  it('is confirmed beside another signer\'s request at the SAME nonce, as fresh accounts all have', async () => {
    // Two accounts that never relayed before both sign for nonce 0: each log has its own signer's entry, and only that one.
    const stranger = await foreign(other, 0n)
    for (const [name, requests, logs] of [
      ['the other request first', (r: Wire) => [stranger, entry(r)], () => [executed(other.address, 0n, true), executed(account.address, 0n, true)]],
      ['this request first', (r: Wire) => [entry(r), stranger], () => [executed(account.address, 0n, true), executed(other.address, 0n, true)]],
      ['the other request reverted', (r: Wire) => [stranger, entry(r)], () => [executed(other.address, 0n, false), executed(account.address, 0n, true)]],
    ] as const) {
      const h = harness()
      h.mine(r => batchInput(requests(r)), logs, block)
      const receipt = await h.submitter().submit(target, '0x12345678')
      expect(receipt, name).toMatchObject({txHash, blockNumber: '12', blockHash: hash('b1')})
      expect(receipt.id, name).toBe(h.persisted[0]!.id)
    }
    // And this request's own revert beside the other signer's success is this request's.
    const h = harness()
    h.mine(r => batchInput([stranger, entry(r)]), () => [executed(other.address, 0n, true), executed(account.address, 0n, false)], block)
    await expect(h.submitter().submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayExecutionRevertedError)
  })

  it('reports a request that executed and reverted in the batch as a definitive failure, releasing the signer', async () => {
    const h = harness()
    h.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, false)], block)
    const relay = h.submitter()
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RelayExecutionRevertedError)
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect((error as RelayExecutionRevertedError).attempt.id).toBe(h.persisted[0]!.id)
    expect((error as RelayExecutionRevertedError).receipt).toMatchObject({txHash, blockNumber: '12'})
    // The forwarder nonce is spent: the signer is free and the next operation takes the next nonce.
    expect(relay.pendingAttempt()).toBeUndefined()
    h.state.nonce = 1n
    h.mine(r => batchInput([entry(r)]), () => [executed(account.address, 1n, true)], block)
    await expect(relay.submit(target, '0x12345679')).resolves.toMatchObject({txHash})
    expect(h.sign).toHaveBeenCalledTimes(2)
  })

  it('finds the reverted request again from the forwarder log, while submitting and after a restart', async () => {
    const h = harness()
    const relay = h.submitter({timeoutMs: 200})
    // Nothing is known while the request is submitted: the relayer's answers are lost.
    h.state.status = {state: 'unknown'}
    await expect(relay.submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    const saved = JSON.parse(JSON.stringify(relay.pendingAttempt())) as RelayAttempt
    h.state.nonce = 1n
    h.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, false)], block)
    const result = await reconcileRelayAttempt(h.chain, saved)
    expect(result).toMatchObject({expired: false, reverted: {id: saved.id, txHash, blockNumber: '12', finality: 'latest'}})
    expect(result.receipt).toBeUndefined()
    // The submitter's own reconcile releases the signer on the same verdict.
    expect((await relay.reconcile())?.reverted).toBeDefined()
    expect(relay.pendingAttempt()).toBeUndefined()
    // The relayer never says `mined`: the nonce moves and the log scan finds the revert during submit.
    const g = harness()
    g.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, false)], block)
    g.state.status = {state: 'queued'}
    g.onPost = () => { g.state.nonce = 1n; return encode({state: 'queued'}) }
    await expect(g.submitter().submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayExecutionRevertedError)
  })

  it.each([
    ['another signature', (r: Wire) => batchInput([{...entry(r), signature: `0x${'ee'.repeat(65)}`}])],
    // Bytes that recover to the signer here but that the forwarder's own check skips: the log is not theirs.
    ['the same request under the other encoding of its signature, which the forwarder itself refuses', (r: Wire) => batchInput([{...entry(r), signature: otherEncoding(r.signature)}])],
    ['the same request with a recovery byte of 0 or 1, which the forwarder itself refuses', (r: Wire) => batchInput([{...entry(r), signature: `${r.signature.slice(0, 130)}${(parseInt(r.signature.slice(130), 16) - 27).toString(16).padStart(2, '0')}` as Hex}])],
    // 66 bytes: a lenient parser reads the last two as the recovery value and recovers the signer; the forwarder takes 65 bytes only.
    ['the same request with its signature padded to 66 bytes, which the forwarder itself refuses', (r: Wire) => batchInput([{...entry(r), signature: `${r.signature.slice(0, 130)}00${r.signature.slice(130)}` as Hex}])],
    ['other calldata', (r: Wire) => batchInput([{...entry(r), data: '0x12345679'}])],
    ['another gas limit', (r: Wire) => batchInput([{...entry(r), gas: BigInt(r.gas) + 1n}])],
    ['another deadline', (r: Wire) => batchInput([{...entry(r), deadline: r.deadline + 1}])],
    ['another target', (r: Wire) => batchInput([{...entry(r), to: address('77')}])],
    ['a value', (r: Wire) => batchInput([{...entry(r), value: 1n}])],
    ['no request at all', () => batchInput([])],
    ['an unrelated call', () => '0xdeadbeef' as Hex],
  ])('is not confirmed by a batch that carries %s', async (_what, input) => {
    const h = harness()
    h.mine(input, () => [executed(account.address, 0n, true)], block)
    const relay = h.submitter({timeoutMs: 150})
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(relay.pendingAttempt()?.id).toBe(h.persisted[0]!.id)
  })

  it('is not confirmed by a batch sent to another contract than the pinned forwarder, or with value', async () => {
    const h = harness()
    h.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, true)], block, address('99'))
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    const g = harness()
    g.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, true)], block)
    g.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 1n, input: batchInput([entry(g.state.request!)])}))
    await expect(g.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
  })

  it('is not confirmed without a forwarder log for its signer and nonce', async () => {
    // The forwarder skipped the request: no log at all, a log for another nonce, a log of another contract.
    for (const logs of [[], [executed(account.address, 1n, true)], [{...executed(account.address, 0n, true), address: address('99')}]]) {
      const h = harness()
      h.mine(r => batchInput([entry(r)]), () => logs, block)
      await expect(h.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    }
  })

  it('is not confirmed when the batch holds another request the signer signed for the same nonce', async () => {
    const h = harness(), twin = await foreign(account, 0n, '0xdeadbeef')
    h.mine(r => batchInput([twin, entry(r)]), () => [executed(account.address, 0n, true)], block)
    // The log names only signer and nonce: either request may have run, so neither is confirmed.
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // The same batch with a neighbour that is NOT valid at this nonce (signed for another one) has one reading.
    const g = harness(), later = await foreign(account, 1n, '0xdeadbeef')
    g.mine(r => batchInput([later, entry(r)]), () => [executed(account.address, 0n, true)], block)
    await expect(g.submitter().submit(target, '0x12345678')).resolves.toMatchObject({txHash})
    // Nor is the twin behind the request: one log, two entries that could have written it.
    const b = harness()
    b.mine(r => batchInput([entry(r), twin]), () => [executed(account.address, 0n, true)], block)
    await expect(b.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // And the request itself twice is not one reading either.
    const d = harness()
    d.mine(r => batchInput([entry(r), entry(r)]), () => [executed(account.address, 0n, true)], block)
    await expect(d.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
  })

  it('is not confirmed when the forwarder logs do not read as this batch, in order', async () => {
    const stranger = await foreign(other, 7n)
    // A request signed for the same nonce can run from INSIDE another request's call: its log then
    // precedes the log of the request that hosts it. Here the host is first in the batch, so this
    // request was skipped; the logs are out of the batch's order.
    const h = harness()
    h.mine(r => batchInput([stranger, entry(r)]), () => [executed(account.address, 0n, true), executed(other.address, 7n, true)], block)
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // The same logs for the batch in the other order are this batch's own.
    const g = harness()
    g.mine(r => batchInput([entry(r), stranger]), () => [executed(account.address, 0n, true), executed(other.address, 7n, true)], block)
    await expect(g.submitter().submit(target, '0x12345678')).resolves.toMatchObject({txHash})
    // A forwarder execution no entry of the batch explains (it ran from inside a call).
    const n = harness()
    n.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, true), executed(other.address, 7n, true)], block)
    await expect(n.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // A log two entries explain: the host's log could be read as a later copy of the host.
    const t = harness(), copy = await foreign(other, 7n, '0xaabbccde')
    t.mine(r => batchInput([stranger, entry(r), copy]), () => [executed(account.address, 0n, true), executed(other.address, 7n, true)], block)
    await expect(t.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
  })

  it('is not confirmed in a block past its deadline, off the chain, or without a block', async () => {
    // A batch skips an expired request silently: a log in such a block is another request's.
    const h = harness()
    h.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, true)], block)
    h.state.blockTime = h.state.latest.timestamp + 301n
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // At the deadline itself the forwarder still runs it.
    const e = harness()
    e.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, true)], block)
    e.client.getBlock.mockImplementation(async (query: {blockTag?: string; blockNumber?: bigint}) => query.blockNumber !== undefined
      ? {number: 12n, timestamp: BigInt(e.state.request!.deadline), hash: hash('b1')} : e.state.latest)
    await expect(e.submitter().submit(target, '0x12345678')).resolves.toMatchObject({txHash})
    const g = harness()
    g.state.canonical.set(12n, hash('c9'))
    g.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, true)], block)
    await expect(g.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    const n = harness()
    n.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, true)])
    await expect(n.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
  })

  it('refuses a persisted request whose signature is not the signer\'s, before another request\'s log can be taken for it', async () => {
    const h = harness(), relay = h.submitter({timeoutMs: 150})
    h.state.status = {state: 'unknown'}
    await relay.submit(target, '0x12345678').catch(() => {})
    const saved = JSON.parse(JSON.stringify(relay.pendingAttempt())) as RelayAttempt
    // The record's signature was replaced: its id still matches, but only the twin is valid at the nonce.
    const forged = {...saved, request: {...saved.request, signature: `0x${'ab'.repeat(32)}${'12'.repeat(32)}1b` as Hex}}
    const twin = await foreign(account, 0n, '0xdeadbeef')
    h.state.nonce = 1n
    h.mine(() => batchInput([entry(forged.request), twin]), () => [executed(account.address, 0n, true)], block)
    // Nobody signed what the record holds: it is refused where it enters, and nothing is read from the chain for it.
    const reads = h.client.readContract.mock.calls.length, logs = h.client.getLogs.mock.calls.length
    await expect(reconcileRelayAttempt(h.chain, forged)).rejects.toThrow('The stored relay attempt is not signed by its sender with a signature the forwarder accepts')
    expect({reads: h.client.readContract.mock.calls.length, logs: h.client.getLogs.mock.calls.length}).toEqual({reads, logs})
  })

  it('still requires the exact `execute` calldata for a single-request transaction', async () => {
    const h = harness()
    h.mine(r => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [{...entry(r), data: '0x12345679'}]}), () => [executed(account.address, 0n, true)])
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // And a failed log cannot turn a single `execute` into a revert verdict: `execute` reverts as a whole.
    const g = harness()
    g.mine(r => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]}), () => [executed(account.address, 0n, false)])
    await expect(g.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // A transaction that failed as a whole proves nothing.
    const f = harness()
    f.mine(r => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]}), () => [executed(account.address, 0n, true)])
    f.client.getTransactionReceipt.mockImplementation(async () => ({status: 'reverted', logs: [], gasUsed: 125_000n, effectiveGasPrice: 2n}))
    await expect(f.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
  })
})

describe('the order of a submission without a relay session', () => {
  it('signs and stores the request before a provider is authenticated, as it always did', async () => {
    const h = harness(), order: string[] = []
    vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => {
      order.push('authenticate')
      return {record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-forward']}} as Awaited<ReturnType<typeof authenticateApprovedService>>
    })
    const signer = {signTypedData: async (typed: unknown) => { order.push('sign'); return account.signTypedData(typed as never) }}
    h.mine(r => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]}), () => [executed(account.address, 0n, true)])
    await h.submitter({signer, persistAttempt: async a => { order.push('persist'); h.persisted.push(structuredClone(a)) }}).submit(target, '0x12345678')
    expect(order).toEqual(['sign', 'persist', 'authenticate'])
    // With no provider the signed request is already stored; nothing carried it anywhere, so the error is plain.
    const g = harness()
    vi.mocked(authenticateApprovedService).mockRejectedValue(new Error('registry record revoked'))
    const error = await g.submitter().submit(target, '0x12345678').catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toBe('No approved relayer authenticated')
    expect(g.sign).toHaveBeenCalledTimes(1)
    expect(g.persisted).toHaveLength(1)
    expect(g.posts).toHaveLength(0)
  })
})

describe('what a receipt says was read, and required finality', () => {
  const single = (r: Wire) => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]})

  it('reads at latest by default and reports the block of the receipt', async () => {
    const h = harness()
    h.mine(single, () => [executed(account.address, 0n, true)], {number: 21n, hash: hash('b2')})
    await expect(h.submitter().submit(target, '0x12345678')).resolves.toMatchObject({blockNumber: '21', blockHash: hash('b2'), finality: 'latest'})
    expect(h.client.getBlock.mock.calls.every(([query]) => query.blockTag === 'latest')).toBe(true)
  })

  it('reports a mined but not yet final request neither as executed nor as expired', async () => {
    const h = harness()
    h.state.tagged.finalized = {number: 15n, timestamp: h.state.latest.timestamp, hash: hash('f0')}
    h.mine(single, () => [executed(account.address, 0n, true)], {number: 21n, hash: hash('b2')})
    const relay = h.submitter({finality: 'finalized', timeoutMs: 200})
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect((error as Error).message).toMatch(/Mined in block 21, which is not yet finalized/)
    // Not lost either: the signer stays fenced on this request, nothing is re-signed.
    expect(relay.pendingAttempt()?.id).toBe(h.persisted[0]!.id)
    expect(await relay.reconcile()).toEqual({expired: false})
    expect(relay.pendingAttempt()).toBeDefined()
    // The chain finalises block 21 unchanged: now, and only now, it is executed.
    h.state.tagged.finalized = {number: 25n, timestamp: h.state.latest.timestamp, hash: hash('f1')}
    h.state.canonical.set(21n, hash('b2'))
    h.state.nonce = 1n
    const settled = await relay.reconcile()
    expect(settled?.receipt).toMatchObject({txHash, blockNumber: '21', blockHash: hash('b2'), finality: 'finalized'})
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(h.client.getBlock).toHaveBeenCalledWith({blockTag: 'finalized'})
    expect(h.client.getBlock.mock.calls.some(([query]) => query.blockTag === 'latest')).toBe(false)
  })

  it('does not confirm a block that is no longer on the chain at its height', async () => {
    const h = harness()
    h.state.tagged.safe = {number: 25n, timestamp: h.state.latest.timestamp, hash: hash('f1')}
    h.state.canonical.set(21n, hash('c9'))
    h.mine(single, () => [executed(account.address, 0n, true)], {number: 21n, hash: hash('b2')})
    await expect(h.submitter({finality: 'safe', timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // The same block still canonical is confirmed.
    h.state.canonical.set(21n, hash('b2'))
    const g = harness()
    g.state.tagged.safe = {number: 25n, timestamp: g.state.latest.timestamp, hash: hash('f1')}
    g.state.canonical.set(21n, hash('b2'))
    g.mine(single, () => [executed(account.address, 0n, true)], {number: 21n, hash: hash('b2')})
    await expect(g.submitter({finality: 'safe'}).submit(target, '0x12345678')).resolves.toMatchObject({finality: 'safe', blockNumber: '21'})
  })

  it('declares expiry only from the required block', async () => {
    const h = harness()
    const relay = h.submitter({finality: 'finalized', timeoutMs: 150})
    h.state.tagged.finalized = {number: 15n, timestamp: h.state.latest.timestamp, hash: hash('f0')}
    h.state.status = {state: 'unknown'}
    await expect(relay.submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // Latest is past the deadline, the finalized block is not: the request may still be in a block that finalises.
    h.state.latest = {...h.state.latest, timestamp: h.state.latest.timestamp + 10_000n}
    expect(await relay.reconcile()).toEqual({expired: false})
    h.state.tagged.finalized = {number: 30n, timestamp: h.state.latest.timestamp, hash: hash('f2')}
    expect(await relay.reconcile()).toEqual({expired: true})
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('ends with a plain error and a free signer when the deadline passes with the nonce unused', async () => {
    const h = harness()
    h.state.status = {state: 'unknown'}
    // Accepted, never executed: the chain's clock passes the signed deadline.
    h.onPost = () => { h.state.latest = {...h.state.latest, timestamp: h.state.latest.timestamp + 10_000n}; return encode({state: 'queued'}) }
    const relay = h.submitter({timeoutMs: 200})
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toBe('Forward request expired without execution')
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(await relay.reconcile()).toBeUndefined()
  })

  it('refuses an unknown finality', async () => {
    const h = harness()
    expect(() => h.submitter({finality: 'pending' as never})).toThrow(/Invalid registered relayer policy/)
    await expect(reconcileRelayAttempt(h.chain, {} as RelayAttempt, 1_000, {finality: 'earliest' as never})).rejects.toThrow(/Invalid relay finality/)
  })
})

describe('the wallet signature and the relay clock', () => {
  const single = (r: Wire) => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]})
  const slow = (h: ReturnType<typeof harness>, ms: number) => {
    // The spy has replaced the wallet method: sign with the account itself once the wait is over.
    h.sign.mockImplementation(async args => { await new Promise(resolve => setTimeout(resolve, ms)); return account.signTypedData(args as never) })
  }

  it('counts signing against the relay deadline when no signing limit is set', async () => {
    const h = harness()
    slow(h, 60_000)
    const {result, elapsedMs} = await onPausedClock(() => h.submitter({timeoutMs: 10_000}).submit(target, '0x12345678'))
    expect((settledError(result) as Error).message).toBe('Relay deadline exceeded')
    expect(elapsedMs).toBe(10_000)
    expect(h.posts).toHaveLength(0)
    expect(h.persisted).toHaveLength(0)
  })

  it('stops the relay clock while the wallet signs within its own limit, and leaves 300 s to relay', async () => {
    const h = harness()
    slow(h, 200_000)
    h.mine(single, () => [executed(account.address, 0n, true)])
    const started = Date.now()
    const {result, elapsedMs} = await onPausedClock(() => h.submitter({timeoutMs: 10_000, signTimeoutMs: 240_000}).submit(target, '0x12345678'), {now: started})
    expect(settledValue(result).txHash).toBe(txHash)
    expect(elapsedMs).toBeGreaterThanOrEqual(200_000)
    // The signed deadline is extended by the whole signing limit: 300 s remain however long the wallet took.
    const deadline = h.persisted[0]!.request.deadline, signedAt = Math.floor((started + 200_000) / 1000)
    expect(deadline).toBe(Math.floor(started / 1000) + 300 + 240)
    expect(deadline - signedAt).toBeGreaterThanOrEqual(300)
  })

  it('keeps the 300 s deadline when no signing limit is set', async () => {
    const h = harness()
    h.mine(single, () => [executed(account.address, 0n, true)])
    const started = Date.now()
    await onPausedClock(() => h.submitter().submit(target, '0x12345678'), {now: started})
    expect(h.persisted[0]!.request.deadline).toBe(Math.floor(started / 1000) + 300)
  })

  it('ends at the signing limit without persisting or sending anything, and tells an abortable signer', async () => {
    const h = harness()
    let aborted: AbortSignal | undefined
    const signTypedData = vi.fn((_typed: unknown, signal: AbortSignal) => { aborted = signal; return new Promise<Hex>(() => {}) })
    const relay = h.submitter({timeoutMs: 10_000, signTimeoutMs: 240_000, signer: {signTypedData}})
    const {result, elapsedMs} = await onPausedClock(() => relay.submit(target, '0x12345678'))
    const error = settledError(result) as Error
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toBe('The wallet did not sign the forward request within the signing limit')
    expect(elapsedMs).toBe(240_000)
    expect(aborted?.aborted).toBe(true)
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.persisted).toHaveLength(0)
    expect(h.posts).toHaveLength(0)
    // Nothing was signed into the world: the signer is free.
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('uses an abortable signer in place of the wallet and accepts only the wallet account\'s signature', async () => {
    const h = harness()
    h.mine(single, () => [executed(account.address, 0n, true)])
    const signTypedData = vi.fn(async (typed: Parameters<typeof account.signTypedData>[0], signal: AbortSignal) => { expect(signal.aborted).toBe(false); return account.signTypedData(typed) })
    await expect(h.submitter({signer: {signTypedData: signTypedData as never}}).submit(target, '0x12345678')).resolves.toMatchObject({txHash})
    expect(signTypedData).toHaveBeenCalledTimes(1)
    expect(h.sign).not.toHaveBeenCalled()
    const g = harness()
    const foreign = vi.fn(async (typed: Parameters<typeof other.signTypedData>[0]) => other.signTypedData(typed))
    await expect(g.submitter({signer: {signTypedData: foreign as never}}).submit(target, '0x12345678')).rejects.toThrow(/signature by the relay wallet account/)
    expect(g.posts).toHaveLength(0)
    expect(g.persisted).toHaveLength(0)
  })

  it('refuses a signing limit outside its range', () => {
    const h = harness()
    for (const signTimeoutMs of [0, -1, 900_001, 1.5]) expect(() => h.submitter({signTimeoutMs})).toThrow(/Invalid registered relayer policy/)
  })
})

describe('an uncertain outcome', () => {
  const forwards = (h: ReturnType<typeof harness>) => h.posts.filter(p => p.url.endsWith('/v1/relay/forward'))

  it('returns the request id and the signed attempt when the POST answer is lost, re-signs nothing and then sends nothing more', async () => {
    const h = harness()
    h.onPost = () => { throw new Error('socket hang up') }
    h.state.status = {state: 'unknown'}
    h.attemptId = () => h.persisted.at(-1)?.id
    const relay = h.submitter({timeoutMs: 200})
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e) as RelayOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.attempt.id).toMatch(/^0x[0-9a-f]{64}$/)
    expect(error.attempt).toEqual(h.persisted[0])
    expect(error.attempt.request.signature).toMatch(/^0x[0-9a-f]{130}$/)
    expect(error.message).toContain(error.attempt.id)
    // One signature, one POST: the lost answer was not answered with a second request.
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(forwards(h)).toHaveLength(1)
    // The submitter has declared the outcome unknown: from here on it sends nothing at all.
    const sent = vi.mocked(h.transport.relayRequest).mock.calls.length, authenticated = vi.mocked(authenticateApprovedService).mock.calls.length
    await expect(relay.submit(target, '0x12345678')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt: error.attempt})
    // Another call was never signed: it is refused as such, with the request that holds the signer and its deadline.
    const busy = await relay.submit(address('77'), '0xaabbccdd').catch((e: unknown) => e) as RelaySignerBusyError
    expect(busy).toBeInstanceOf(RelaySignerBusyError)
    expect(busy.blocking).toEqual({id: error.attempt.id, deadline: error.attempt.request.deadline})
    expect(vi.mocked(h.transport.relayRequest).mock.calls.length).toBe(sent)
    expect(vi.mocked(authenticateApprovedService).mock.calls.length).toBe(authenticated)
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(h.persisted).toHaveLength(1)
    // Reconciling reads the chain only.
    expect(await relay.reconcile()).toEqual({expired: false})
    expect(vi.mocked(h.transport.relayRequest).mock.calls.length).toBe(sent)
  })

  it('does the same when the relayer accepts the request and then reports it unknown', async () => {
    const h = harness()
    h.state.status = {state: 'unknown'}
    h.attemptId = () => h.persisted.at(-1)?.id
    const relay = h.submitter({timeoutMs: 200})
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e) as RelayOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.attempt).toEqual(h.persisted[0])
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(forwards(h)).toHaveLength(1)
    const sent = vi.mocked(h.transport.relayRequest).mock.calls.length
    await expect(relay.submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(vi.mocked(h.transport.relayRequest).mock.calls.length).toBe(sent)
    expect(h.sign).toHaveBeenCalledTimes(1)
  })

  it('offers the identical signed bytes to at most three approved providers, by design, and never a re-signed request', async () => {
    const h = harness()
    h.onPost = () => { throw new Error('socket hang up') }
    h.state.status = {state: 'unknown'}
    h.attemptId = () => h.persisted.at(-1)?.id
    const relay = h.submitter({approvals: ['01', '02', '03', '04'].map(approval), timeoutMs: 300})
    await expect(relay.submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // The forwarder spends the nonce once, so the same bytes at several providers execute at most once.
    expect(forwards(h).map(p => p.url)).toEqual(['01', '02', '03'].map(id => `https://${id}.example.com/v1/relay/forward`))
    expect(forwards(h).every(p => Buffer.from(p.body).equals(Buffer.from(forwards(h)[0]!.body)))).toBe(true)
    expect(h.sign).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(h.transport.relayRequest).mock.calls.length
    await expect(relay.submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(vi.mocked(h.transport.relayRequest).mock.calls.length).toBe(sent)
  })
})

// Every check below is driven alone: each case is decided by ONE condition, so a check that stops
// working cannot hide behind its neighbour.
describe('the forwarded submitter: each check on its own', () => {
  const block = {number: 12n, hash: hash('b1')}
  const single = (r: Wire) => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]})
  const domain = {name: 'KeykeeperForwarder', version: '1', chainId: 31337, verifyingContract: forwarder}
  /** A forward request of `account` for the harness's call, validly signed, as a persisted record. */
  async function signedAttempt(deadline: number): Promise<RelayAttempt> {
    const message = {from: account.address, to: target, value: 0n, gas: 135_000n, nonce: 0n, deadline, data: '0x12345678' as Hex}
    const typed = {domain, types: forwardTypes, primaryType: 'ForwardRequest' as const, message}
    return {chainId: 31337, forwarder, fromBlock: '10', id: hashTypedData(typed),
      request: {from: account.address, to: target, value: '0', gas: 135_000, nonce: 0, deadline, data: '0x12345678', signature: await account.signTypedData(typed), label: ''}}
  }
  /** The signer's own next request, validly signed for `nonce`, as a batch entry. */
  async function ownNext(nonce: bigint) {
    const message = {from: account.address, to: target, value: 0n, gas: 50_000n, nonce, deadline: 2_000_000_000, data: '0xaabbccdd' as Hex}
    const signature = await account.signTypedData({domain, types: forwardTypes, primaryType: 'ForwardRequest', message})
    return {from: message.from, to: message.to, value: 0n, gas: message.gas, deadline: message.deadline, data: message.data, signature}
  }
  const approvals = (count: number) => Array.from({length: count}, (_, i) => approval((i + 1).toString(16).padStart(2, '0')))

  it.each<[string, Partial<SelfNamedConfig>]>([
    ['more than sixteen providers', {approvals: approvals(17)}],
    ['a fractional number of attempts', {approvals: approvals(2), maxAttempts: 1.5}],
    ['no attempt', {maxAttempts: 0}],
    ['more than three attempts', {approvals: approvals(4), maxAttempts: 4}],
    ['more attempts than providers', {maxAttempts: 2}],
    ['a fractional relay budget', {timeoutMs: 1.5}],
    ['no relay budget', {timeoutMs: 0}],
    ['a relay budget over two minutes', {timeoutMs: 120_001}],
    ['a fractional poll interval', {pollMs: 10.5}],
    ['a poll interval under 10 ms', {pollMs: 9}],
    ['a fractional provider window', {attemptMs: 1.5}],
    ['no provider window', {attemptMs: 0}],
    ['a provider window over 30 s', {attemptMs: 30_001}],
    ['a fractional busy budget', {busyRetries: 1.5}],
    ['a negative busy budget', {busyRetries: -1}],
    ['more than five busy retries', {busyRetries: 6}],
    ['a signer that is no object', {signer: 'wallet' as never}],
    ['no signer where one is named', {signer: null as never}],
  ])('refuses a configuration with %s', (_what, overrides) => {
    expect(() => harness().submitter(overrides)).toThrow('Invalid registered relayer policy')
  })

  it('accepts every limit at its bound', () => {
    expect(() => harness().submitter({approvals: approvals(16), maxAttempts: 3, timeoutMs: 120_000, pollMs: 10, attemptMs: 30_000, busyRetries: 5, signTimeoutMs: 900_000})).not.toThrow()
    expect(() => harness().submitter({maxAttempts: 1, timeoutMs: 1, attemptMs: 1, busyRetries: 0, signTimeoutMs: 1})).not.toThrow()
  })

  it('refuses a chain other than the wallet\'s, and a provider approved for another chain, each on its own', async () => {
    // The node and the approval agree on a chain that is not the wallet's.
    const h = harness()
    h.client.getChainId.mockResolvedValue(43113)
    await expect(h.submitter({approvals: [{...approval('01'), chainId: 43113}]}).submit(target, '0x12345678')).rejects.toThrow('Relay chain mismatch')
    expect(h.sign).not.toHaveBeenCalled()
    // The node and the wallet agree; one provider is approved for another chain.
    const g = harness()
    await expect(g.submitter({approvals: [approval('01'), {...approval('02'), chainId: 43113}]}).submit(target, '0x12345678')).rejects.toThrow('Relay chain mismatch')
    expect(g.sign).not.toHaveBeenCalled()
    expect(vi.mocked(authenticateApprovedService)).not.toHaveBeenCalled()
  })

  it('skips a provider that does not advertise the forward route', async () => {
    const h = harness()
    vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => ({record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`},
      manifest: {capabilities: a.serviceId === hash('01') ? ['relay-raw'] : ['relay-forward']}} as Awaited<ReturnType<typeof authenticateApprovedService>>))
    h.mine(single, () => [executed(account.address, 0n, true)])
    await expect(h.submitter({approvals: approvals(2)}).submit(target, '0x12345678')).resolves.toMatchObject({txHash})
    expect(h.posts.map(p => p.url)).toEqual(['https://02.example.com/v1/relay/forward'])
  })

  it('reads its own result in a batch that also carries the signer\'s next request', async () => {
    const next = await ownNext(1n)
    // This request ran; the signer's next one ran in the same batch and its call reverted.
    const h = harness()
    h.mine(r => batchInput([entry(r), next]), () => [executed(account.address, 0n, true), executed(account.address, 1n, false)], block)
    await expect(h.submitter().submit(target, '0x12345678')).resolves.toMatchObject({txHash})
    // And the other way round: this one reverted, the next one ran.
    const g = harness()
    g.mine(r => batchInput([entry(r), next]), () => [executed(account.address, 0n, false), executed(account.address, 1n, true)], block)
    await expect(g.submitter().submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayExecutionRevertedError)
  })

  it('is not confirmed from a batch receipt that names a block hash without a number, or a number without a hash', async () => {
    // No number: the hash is the latest block's own, and still nothing ties the receipt to a height.
    const h = harness()
    h.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, true)])
    h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [executed(account.address, 0n, true)], gasUsed: 125_000n, effectiveGasPrice: 2n, blockHash: h.state.latest.hash}))
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    // No hash: not confirmed, and reported as an unknown outcome like any other.
    const g = harness()
    g.mine(r => batchInput([entry(r)]), () => [executed(account.address, 0n, true)])
    g.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [executed(account.address, 0n, true)], gasUsed: 125_000n, effectiveGasPrice: 2n, blockNumber: 12n}))
    g.onPost = () => { g.state.nonce = 1n; return encode({state: 'queued'}) }
    const error = await g.submitter({timeoutMs: 150}).submit(target, '0x12345678').catch((e: unknown) => e) as Error
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toMatch(/^Nonce consumed without a matching successful forward request/)
  })

  it('treats a forwarder nonce below the signed one as an anomaly at latest, and as an older block at a required finality', async () => {
    const h = harness()
    h.state.nonce = 5n
    h.onPost = () => { h.state.nonce = 4n; return encode({state: 'queued'}) }
    const error = await h.submitter({timeoutMs: 150}).submit(target, '0x12345678').catch((e: unknown) => e) as Error
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toMatch(/^Forwarder nonce moved backwards/)
    expect(h.posts).toHaveLength(1)
    // An older `finalized` block may simply not hold the signer's earlier requests yet.
    const g = harness()
    g.state.nonce = 5n
    g.state.tagged.finalized = {number: 15n, timestamp: g.state.latest.timestamp, hash: hash('a1')}
    g.onPost = () => { g.state.nonce = 4n; return encode({state: 'queued'}) }
    const later = await g.submitter({timeoutMs: 150, finality: 'finalized'}).submit(target, '0x12345678').catch((e: unknown) => e) as Error
    expect(later).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(later.message).not.toMatch(/moved backwards/)
  })

  it('reads no transaction for the signer\'s requests at other nonces', async () => {
    const h = harness()
    h.onPost = () => {
      h.state.nonce = 3n
      h.state.logs = [executed(account.address, 1n, true, hash('71')), executed(account.address, 2n, true, hash('72'))]
      return encode({state: 'queued'})
    }
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(h.client.getLogs).toHaveBeenCalled()
    expect(h.client.getTransaction).not.toHaveBeenCalled()
  })

  it('sends the identical bytes again when the status says the relayer is busy, and goes on to the receipt', async () => {
    const h = harness()
    h.attemptId = () => h.persisted.at(-1)?.id
    h.state.status = {state: 'rejected', reason: 'relayer busy: the lane is full'}
    h.onPost = () => { if (h.posts.length === 2) h.mine(single, () => [executed(account.address, 0n, true)]); return encode({state: 'queued'}) }
    const done = await onPausedClock(() => h.submitter({timeoutMs: 5_000}).submit(target, '0x12345678'))
    expect(settledValue(done.result)).toMatchObject({txHash})
    expect(h.posts).toHaveLength(2)
    expect(Buffer.from(h.posts[1]!.body).equals(Buffer.from(h.posts[0]!.body))).toBe(true)
    expect(h.sign).toHaveBeenCalledTimes(1)
  })

  it('reports the receipt when the chain shows the request executed although its provider refused it', async () => {
    const h = harness()
    h.mine(single, () => [executed(account.address, 0n, true)])
    h.onPost = () => { h.state.nonce = 1n; return encode({id: '', state: 'rejected', reason: 'identity budget exhausted'}) }
    await expect(h.submitter().submit(target, '0x12345678')).resolves.toMatchObject({txHash})
    expect(h.posts).toHaveLength(1)
  })

  it('does not send a request that a session voucher makes larger than the relayer reads', async () => {
    const h = harness()
    const grant = {generation: 1, voucher: {pad: 'x'.repeat(66_000)}, tokenHash: hash('aa'), exp: 0, prove: async () => ({signature: '0x00'})}
    const session = {chainId: 31337, slotId: hash('77'), current: () => grant, acquire: async () => grant, invalidate: vi.fn(), close: vi.fn()}
    const relay = h.submitter({session: session as never})
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toBe('Relay request too large')
    expect(h.posts).toHaveLength(0)
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('does not present for a signed request that is about to expire', async () => {
    const h = harness()
    const grant = {generation: 1, voucher: {}, tokenHash: hash('aa'), exp: 0, prove: async () => ({signature: '0x00'})}
    // No usable voucher when the request is to leave, and 30 s of the signed request left: less than the time kept to relay it.
    const acquire = vi.fn(async () => grant)
    const session = {chainId: 31337, slotId: hash('77'), current: () => undefined, acquire, invalidate: vi.fn(), close: vi.fn()}
    const record = await signedAttempt(Math.floor(Date.now() / 1000) + 30)
    const error = await h.submitter({session: session as never, resumeAttempt: async () => record}).submit(target, '0x12345678').catch((e: unknown) => e) as Error
    // The stored request can still run until then, so the failure is reported as its unknown outcome, with the request.
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect((error as RelayOutcomeUnknownError).attempt.id).toBe(record.id)
    expect(error.message).toMatch(/^The signed forward request expires before the relay session could present; retry once it has expired; reconcile request 0x/)
    // The one presentation was the one before the request was taken up; none was started for the expiring request.
    expect(acquire).toHaveBeenCalledTimes(1)
    expect(h.posts).toHaveLength(0)
    expect(h.sign).not.toHaveBeenCalled()
  })
})

describe('a forwarder nonce that something else may have spent', () => {
  const block = {number: 12n, hash: hash('b1')}
  const domain = {name: 'KeykeeperForwarder', version: '1', chainId: 31337, verifyingContract: forwarder}
  const executeInput = (q: ReturnType<typeof entry>) => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [q]})
  /** The signer's own second signature over the same request: other bytes, the same digest, valid for the forwarder. */
  const signedAgain = (r: Wire): Hex => {
    const digest = hashTypedData({domain, types: forwardTypes, primaryType: 'ForwardRequest', message: {from: r.from, to: r.to, value: 0n, gas: BigInt(r.gas), nonce: BigInt(r.nonce), deadline: r.deadline, data: r.data}})
    for (;;) {
      const signature = secp256k1.sign(digest.slice(2), hash('01').slice(2), {extraEntropy: true})
      const again = `0x${signature.toCompactHex()}${(27 + signature.recovery).toString(16)}` as Hex
      if (again.toLowerCase() !== r.signature.toLowerCase()) return again
    }
  }
  /** A request validly signed by `signer` for `nonce`, as a forwarder entry. */
  async function requestBy(signer: typeof account, nonce: bigint, fields: {data?: Hex; deadline?: number; to?: Address} = {}) {
    const message = {from: signer.address, to: fields.to ?? target, value: 0n, gas: 50_000n, nonce, deadline: fields.deadline ?? 2_000_000_000, data: fields.data ?? '0xdeadbeef' as Hex}
    const signature = await signer.signTypedData({domain, types: forwardTypes, primaryType: 'ForwardRequest', message})
    return {from: message.from, to: message.to, value: 0n, gas: message.gas, deadline: message.deadline, data: message.data, signature}
  }
  /** A request this submitter signed and never saw decided, as a restart finds it. */
  async function lost(h: ReturnType<typeof harness>) {
    const relay = h.submitter({timeoutMs: 150})
    h.state.status = {state: 'unknown'}
    await expect(relay.submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    return {relay, saved: JSON.parse(JSON.stringify(relay.pendingAttempt())) as RelayAttempt}
  }

  it('reads the same request under a second signature of its signer as executed: never as superseded, never as unknown', async () => {
    // Its own `execute` transaction, with other signature bytes than the ones this submitter stored.
    const h = harness()
    h.mine(r => executeInput({...entry(r), signature: signedAgain(r)}), () => [executed(account.address, 0n, true)])
    const receipt = await h.submitter().submit(target, '0x12345678')
    expect(receipt).toMatchObject({txHash, id: h.persisted[0]!.id})
    // Inside a batch, executed and reverted.
    const b = harness(), stranger = await requestBy(other, 7n)
    b.mine(r => batchInput([stranger, {...entry(r), signature: signedAgain(r)}]), () => [executed(other.address, 7n, true), executed(account.address, 0n, true)], block)
    expect(await b.submitter().submit(target, '0x12345678')).toMatchObject({txHash, blockNumber: '12'})
    const f = harness()
    f.mine(r => batchInput([{...entry(r), signature: signedAgain(r)}]), () => [executed(account.address, 0n, false)], block)
    await expect(f.submitter().submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayExecutionRevertedError)
    // And after a restart, from the stored attempt alone.
    const g = harness(), {relay, saved} = await lost(g)
    g.state.nonce = 1n
    g.mine(() => executeInput({...entry(saved.request), signature: signedAgain(saved.request)}), () => [executed(account.address, 0n, true)])
    const result = await reconcileRelayAttempt(g.chain, saved)
    expect(result).toMatchObject({expired: false, receipt: {id: saved.id, txHash}})
    expect(result.superseded).toBeUndefined()
    expect((await relay.reconcile())?.receipt).toBeDefined()
  })

  it('decides a request whose nonce another request of its signer spent in its own execute transaction: superseded, the signer free', async () => {
    const h = harness(), rival = await requestBy(account, 0n)
    h.mine(() => executeInput(rival), () => [executed(account.address, 0n, true)])
    h.state.status = {state: 'queued'}
    h.onPost = () => { h.state.nonce = 1n; return encode({state: 'queued'}) }
    const relay = h.submitter()
    const error = await relay.submit(target, '0x12345678').catch((e: unknown) => e) as RelaySupersededError
    expect(error).toBeInstanceOf(RelaySupersededError)
    expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
    expect({name: error.name, txHash: error.txHash, attempt: error.attempt.id}).toEqual({name: 'RelaySupersededError', txHash, attempt: h.persisted[0]!.id})
    expect(error.message).toBe(`Relayed request ${h.persisted[0]!.id} never ran: another request of its signer spent forwarder nonce 0 in ${txHash}`)
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(await relay.reconcile()).toBeUndefined()
    // The relayer's pointer at the other request's transaction decides nothing by itself: the nonce read does.
    const p = harness()
    p.mine(() => executeInput(rival), () => [executed(account.address, 0n, true)])
    await expect(p.submitter({timeoutMs: 150}).submit(target, '0x12345678')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
  })

  it('reports the same verdict after a restart, and releases the submitter that still holds the request', async () => {
    const h = harness(), {relay, saved} = await lost(h), rival = await requestBy(account, 0n)
    h.state.nonce = 1n
    h.mine(() => executeInput(rival), () => [executed(account.address, 0n, true)])
    expect(await reconcileRelayAttempt(h.chain, saved)).toEqual({expired: false, superseded: {txHash}})
    expect(relay.pendingAttempt()?.id).toBe(saved.id)
    expect(await relay.reconcile()).toEqual({expired: false, superseded: {txHash}})
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('signs the same call again when the stored attempt it resumes was superseded', async () => {
    const h = harness(), {saved} = await lost(h), rival = await requestBy(account, 0n)
    h.state.nonce = 1n
    h.state.status = {state: 'queued'}
    // The first log is the other request's, at the lost nonce; the new request then runs at the next one.
    h.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 0n, input: h.state.nonce === 1n ? executeInput(rival) : executeInput(entry(h.state.request!))}))
    h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [executed(account.address, h.state.nonce === 1n ? 0n : 1n, true)], gasUsed: 125_000n, effectiveGasPrice: 2n}))
    h.client.getLogs.mockImplementation(async () => h.state.nonce === 1n ? [executed(account.address, 0n, true)] : [executed(account.address, 0n, true), executed(account.address, 1n, true)])
    h.onPost = () => { h.state.nonce = 2n; return encode({state: 'queued'}) }
    const signed = h.sign.mock.calls.length
    const receipt = await h.submitter({resumeAttempt: async () => saved}).submit(target, '0x12345678')
    expect(h.sign).toHaveBeenCalledTimes(signed + 1)
    expect(h.persisted.at(-1)!.request.nonce).toBe(1)
    expect(receipt.id).toBe(h.persisted.at(-1)!.id)
  })

  it('decides it inside a batch only when the batch has one reading and the other request was neither expired nor skipped there', async () => {
    const stranger = await requestBy(other, 7n)
    const scene = async (change: (h: ReturnType<typeof harness>, rival: Awaited<ReturnType<typeof requestBy>>) => void | Promise<void>, deadline?: number) => {
      const h = harness(), {saved} = await lost(h), rival = await requestBy(account, 0n, deadline === undefined ? {} : {deadline})
      h.state.nonce = 1n
      h.mine(() => batchInput([rival, stranger]), () => [executed(account.address, 0n, true), executed(other.address, 7n, true)], block)
      await change(h, rival)
      return reconcileRelayAttempt(h.chain, saved).then(result => result.superseded ? 'superseded' : 'other', (e: Error) => e.message.replace(/;.*/, ''))
    }
    const unknown = 'Nonce consumed without a matching successful forward request'
    expect(await scene(() => {})).toBe('superseded')
    // The other request's call reverted in the batch: it spent the nonce all the same.
    expect(await scene((h, rival) => { h.mine(() => batchInput([rival, stranger]), () => [executed(account.address, 0n, false), executed(other.address, 7n, true)], block) })).toBe('superseded')
    // An entry of the signer whose signature is not valid at the nonce explains no log.
    expect(await scene((h, rival) => { h.mine(() => batchInput([{...rival, data: '0xdeadbeee'}, stranger]), () => [executed(account.address, 0n, true), executed(other.address, 7n, true)], block) })).toBe(unknown)
    // A batch skips an expired request without a word: in a block past the other request's deadline its log is not proven to be its own.
    expect(await scene(h => { h.state.blockTime = 1_900_000_001n }, 1_900_000_000)).toBe(unknown)
    expect(await scene(h => { h.state.blockTime = 1_900_000_000n }, 1_900_000_000)).toBe('superseded')
    // It also skips a request whose target does not trust the forwarder, or whose trust cannot be read.
    expect(await scene(h => { h.state.trusts = false })).toBe(unknown)
    expect(await scene(h => { h.state.trusts = new Error('execution reverted') })).toBe(unknown)
    expect(await scene(h => { h.state.trusts = 1n as never })).toBe(unknown)
    // The block of the batch is no longer the chain's block at its height.
    expect(await scene(h => { h.state.canonical.set(12n, hash('c9')) })).toBe(unknown)
    // Not a call to the forwarder itself: the log came from inside another contract's transaction.
    expect(await scene(h => { h.client.getTransaction.mockImplementation(async () => ({to: address('99'), value: 0n, input: '0x12345678' as Hex})) })).toBe(unknown)
    // An input that decodes as neither entry point, and the forwarder's own `nonces` call.
    expect(await scene(h => { h.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 0n, input: '0xdeadbeef' as Hex})) })).toBe(unknown)
    expect(await scene(h => { h.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 0n, input: encodeFunctionData({abi: relayForwarderAbi, functionName: 'nonces', args: [account.address]})})) })).toBe(unknown)
    // Two requests of the signer valid at the nonce: the log does not say which one ran.
    expect(await scene(async (h, rival) => { const second = await requestBy(account, 0n, {data: '0xfeedface'}); h.mine(() => batchInput([rival, second, stranger]), () => [executed(account.address, 0n, true), executed(other.address, 7n, true)], block) })).toBe(unknown)
    // The logs are not in the batch's order: the nonce may have been spent from inside the other entry's call.
    expect(await scene((h, rival) => { h.mine(() => batchInput([stranger, rival]), () => [executed(account.address, 0n, true), executed(other.address, 7n, true)], block) })).toBe(unknown)
    // No entry of the signer at all.
    expect(await scene(h => { h.mine(() => batchInput([stranger]), () => [executed(account.address, 0n, true), executed(other.address, 7n, true)], block) })).toBe(unknown)
  })

  // What the forwarder does, and what its logs do not say. A batch passes over, without a log, an
  // entry that is expired, whose target does not trust the forwarder, or whose signature is not
  // valid at its signer's current nonce. An entry that runs logs AFTER its call returns, so a
  // request the forwarder executes from inside that call logs before the entry that hosts it.
  // Each scene below says what happened on chain; the logs alone read otherwise.
  describe('a batch whose logs came from inside another entry', () => {
    const unknown = 'Nonce consumed without a matching successful forward request'
    const elsewhere = address('77')
    type Scene = ReturnType<typeof harness>
    const verdict = (h: Scene, saved: RelayAttempt) => reconcileRelayAttempt(h.chain, saved)
      .then(result => result.superseded ? 'superseded' : result.receipt ? 'executed' : result.reverted ? 'reverted' : 'undecided', (e: Error) => e.message.replace(/;.*/, ''))
    const trustReads = (h: Scene) => h.client.readContract.mock.calls.map(([query]) => query!).filter(query => query.functionName === 'isTrustedForwarder' && query.address !== deploymentRegistry)
      .map(query => ({address: query.address, blockNumber: query.blockNumber}))
    const only = (untrusted: Address, answer: unknown) => (asked: Address) => asked.toLowerCase() === untrusted.toLowerCase() ? answer : true
    /** This submitter's lost request at forwarder nonce 1; the chain's nonce has moved on to 2 since. */
    async function lostAtOne(h: Scene) {
      h.state.nonce = 1n
      const made = await lost(h)
      expect(made.saved.request.nonce).toBe(1)
      h.state.nonce = 2n
      return made
    }

    it('does not read superseded when an expired entry of the signer stands in for the log of the nonce before: this request ran', async () => {
      // On chain the signer's nonce is 0. Entry 0 (the signer's, nonce 0) is expired and passed over. Entry 1 (another request of
      // the signer at nonce 1) is not valid at nonce 0 and passed over. Entry 2 (a stranger's) runs, and from inside its call the
      // forwarder executes a live request of the signer at nonce 0 and then THIS request at nonce 1.
      const h = harness(), {saved} = await lostAtOne(h)
      const expired = await requestBy(account, 0n, {deadline: 1_000_000_000, data: '0xaaaaaaaa'}), rival = await requestBy(account, 1n), host = await requestBy(other, 7n)
      h.mine(() => batchInput([expired, rival, host]), () => [executed(account.address, 0n, true), executed(account.address, 1n, true), executed(other.address, 7n, true)], block)
      expect(await verdict(h, saved)).toBe(unknown)
      // With a live entry at nonce 0 the same logs have one story: every entry ran in its turn, and the other request took nonce 1.
      const live = await requestBy(account, 0n, {data: '0xaaaaaaaa'})
      h.mine(() => batchInput([live, rival, host]), () => [executed(account.address, 0n, true), executed(account.address, 1n, true), executed(other.address, 7n, true)], block)
      expect(await verdict(h, saved)).toBe('superseded')
    })

    it('does not read superseded when the log of the nonce before comes after the log of this nonce: this request ran', async () => {
      // On chain the signer's nonce is 0. Entry 0 (another request of the signer at nonce 1) is not valid at nonce 0 and passed
      // over. Entry 1 (the signer's, nonce 0) runs, and from inside its call the forwarder executes THIS request at nonce 1.
      const h = harness(), {saved} = await lostAtOne(h)
      const rival = await requestBy(account, 1n), before = await requestBy(account, 0n, {data: '0xaaaaaaaa'})
      h.mine(() => batchInput([rival, before]), () => [executed(account.address, 1n, true), executed(account.address, 0n, true)], block)
      expect(await verdict(h, saved)).toBe(unknown)
      // The same when this request's own entry is the one that was passed over: executed is not read either.
      h.mine(() => batchInput([entry(saved.request), before]), () => [executed(account.address, 1n, true), executed(account.address, 0n, true)], block)
      expect(await verdict(h, saved)).toBe(unknown)
    })

    it('does not read executed, or reverted, when this request was passed over and another one ran from inside another entry', async () => {
      // The mirror: entry 0 (the signer's, nonce 0) is expired and passed over, entry 1 is THIS request and not valid at nonce 0.
      // The stranger's call executes a live request at nonce 0 and then another request at nonce 1, whose call succeeds or reverts.
      for (const success of [true, false]) {
        const h = harness(), {saved} = await lostAtOne(h)
        const expired = await requestBy(account, 0n, {deadline: 1_000_000_000, data: '0xaaaaaaaa'}), host = await requestBy(other, 7n)
        h.mine(() => batchInput([expired, entry(saved.request), host]), () => [executed(account.address, 0n, true), executed(account.address, 1n, success), executed(other.address, 7n, true)], block)
        expect(await verdict(h, saved), String(success)).toBe(unknown)
      }
    })

    it('does not read a verdict past an entry of the nonce before whose target does not trust the forwarder, or cannot be asked', async () => {
      // As above, with the entry at nonce 0 passed over for its target in place of its deadline.
      const scene = async (own: boolean, answer: unknown) => {
        const h = harness(), {saved} = await lostAtOne(h)
        const before = await requestBy(account, 0n, {to: elsewhere, data: '0xaaaaaaaa'}), rival = await requestBy(account, 1n), host = await requestBy(other, 7n)
        h.state.trustOf = only(elsewhere, answer)
        h.mine(() => batchInput([before, own ? entry(saved.request) : rival, host]), () => [executed(account.address, 0n, true), executed(account.address, 1n, true), executed(other.address, 7n, true)], block)
        return verdict(h, saved)
      }
      for (const [what, answer] of [['untrusted', false], ['a read that fails', new Error('execution reverted')], ['an answer that is no boolean', 1n]] as const) {
        expect(await scene(false, answer), what).toBe(unknown)
        expect(await scene(true, answer), what).toBe(unknown)
      }
      // Trusted, the entry at nonce 0 ran in its turn and so did the one after it.
      expect(await scene(false, true)).toBe('superseded')
      expect(await scene(true, true)).toBe('executed')
    })

    it('does not read executed, or reverted, from this request\'s own entry when its target does not trust the forwarder', async () => {
      // On chain this request's entry is passed over for its target. The stranger's entry runs, and from inside its call the
      // forwarder executes another request of the signer at the same nonce: its log stands where this entry's would.
      const scene = async (success: boolean, answer: boolean | Error) => {
        const h = harness(), {saved} = await lost(h), host = await requestBy(other, 7n)
        h.state.nonce = 1n
        h.state.trusts = answer
        h.mine(() => batchInput([entry(saved.request), host]), () => [executed(account.address, 0n, success), executed(other.address, 7n, true)], block)
        return verdict(h, saved)
      }
      for (const success of [true, false]) {
        expect(await scene(success, false), String(success)).toBe(unknown)
        expect(await scene(success, new Error('execution reverted')), String(success)).toBe(unknown)
      }
      expect(await scene(true, true)).toBe('executed')
      expect(await scene(false, true)).toBe('reverted')
    })

    it('still reads a plain batch of two consecutive requests of the signer: the second one executed, or reverted', async () => {
      // The control: both entries ran in their turn, and the reading says so, as it did before.
      for (const success of [true, false]) {
        const h = harness(), {saved} = await lostAtOne(h)
        const before = await requestBy(account, 0n, {data: '0xaaaaaaaa'})
        h.mine(() => batchInput([before, entry(saved.request)]), () => [executed(account.address, 0n, true), executed(account.address, 1n, success)], block)
        expect(await verdict(h, saved)).toBe(success ? 'executed' : 'reverted')
        // A record whose signer a store wrote in lower case is the same signer as the one the forwarder logged.
        expect(await verdict(h, {...saved, request: {...saved.request, from: saved.request.from.toLowerCase() as Address}})).toBe(success ? 'executed' : 'reverted')
      }
    })

    it('asks the target of every entry it relies on, once each, at the block of the batch', async () => {
      const h = harness(), {saved} = await lostAtOne(h)
      const before = await requestBy(account, 0n, {to: elsewhere, data: '0xaaaaaaaa'})
      h.mine(() => batchInput([before, entry(saved.request)]), () => [executed(account.address, 0n, true), executed(account.address, 1n, true)], block)
      expect(await verdict(h, saved)).toBe('executed')
      expect(trustReads(h)).toEqual([{address: elsewhere, blockNumber: 12n}, {address: target, blockNumber: 12n}])
      // Two entries for one target: one read.
      const g = harness(), same = await lostAtOne(g)
      const first = await requestBy(account, 0n, {to: target.toUpperCase().replace('0X', '0x') as Address, data: '0xaaaaaaaa'})
      g.mine(() => batchInput([first, entry(same.saved.request)]), () => [executed(account.address, 0n, true), executed(account.address, 1n, false)], block)
      expect(await verdict(g, same.saved)).toBe('reverted')
      expect(trustReads(g)).toHaveLength(1)
      expect(trustReads(g)[0]!.blockNumber).toBe(12n)
    })

    it('counts the entry of the nonce before as passed over only in a block after its deadline', async () => {
      const scene = async (after: bigint) => {
        const h = harness(), {saved} = await lostAtOne(h), deadline = Number(h.state.latest.timestamp) + 10
        const before = await requestBy(account, 0n, {deadline, data: '0xaaaaaaaa'})
        h.state.blockTime = BigInt(deadline) + after
        h.mine(() => batchInput([before, entry(saved.request)]), () => [executed(account.address, 0n, true), executed(account.address, 1n, true)], block)
        return verdict(h, saved)
      }
      // The forwarder still runs a request in the block whose time is its deadline.
      expect(await scene(0n)).toBe('executed')
      expect(await scene(1n)).toBe(unknown)
    })

    it('ends with the time limit, not with a verdict, while a target does not answer the trust question', async () => {
      const h = harness(), {saved} = await lostAtOne(h)
      const before = await requestBy(account, 0n, {to: elsewhere, data: '0xaaaaaaaa'})
      h.state.trustOf = only(elsewhere, new Promise(() => {}))
      h.mine(() => batchInput([before, entry(saved.request)]), () => [executed(account.address, 0n, true), executed(account.address, 1n, true)], block)
      const started = Date.now()
      await expect(reconcileRelayAttempt(h.chain, saved, 80)).rejects.toThrow('Relay deadline exceeded')
      expect(Date.now() - started).toBeLessThan(2_000)
    })

    it('is not disturbed by what decides nothing about this nonce: a later nonce of the signer, and another signer\'s lower nonce, logged afterwards', async () => {
      const h = harness(), {saved} = await lostAtOne(h)
      const next = await requestBy(account, 2n, {to: elsewhere}), stranger = await requestBy(other, 0n, {to: elsewhere})
      h.state.trustOf = only(elsewhere, false)
      h.mine(() => batchInput([entry(saved.request), next, stranger]), () => [executed(account.address, 1n, true), executed(account.address, 2n, true), executed(other.address, 0n, true)], block)
      expect(await verdict(h, saved)).toBe('executed')
      // Neither of them is asked about: only this request's own target is.
      expect(trustReads(h)).toEqual([{address: target, blockNumber: 12n}])
      // A stranger's entry before, at this very nonce and at a lower one, is no entry of this signer either.
      const g = harness(), made = await lostAtOne(g)
      const lowerNonce = await requestBy(other, 0n, {to: elsewhere}), sameNonce = await requestBy(other, 1n, {to: elsewhere})
      g.state.trustOf = only(elsewhere, false)
      g.mine(() => batchInput([lowerNonce, sameNonce, entry(made.saved.request)]), () => [executed(other.address, 0n, true), executed(other.address, 1n, false), executed(account.address, 1n, true)], block)
      expect(await verdict(g, made.saved)).toBe('executed')
      expect(trustReads(g)).toEqual([{address: target, blockNumber: 12n}])
    })
  })

  it('asks the target of the other request whether it trusts the pinned forwarder, at the block of the batch', async () => {
    const h = harness(), {saved} = await lost(h), rival = await requestBy(account, 0n, {to: address('77')})
    h.state.nonce = 1n
    h.mine(() => batchInput([rival]), () => [executed(account.address, 0n, true)], block)
    expect(await reconcileRelayAttempt(h.chain, saved)).toEqual({expired: false, superseded: {txHash}})
    expect(h.client.readContract).toHaveBeenCalledWith(expect.objectContaining({address: address('77'), functionName: 'isTrustedForwarder', args: [forwarder], blockNumber: 12n}))
    // A single `execute` reverts as a whole for such a target, so its success needs no such read.
    const s = harness(), single = await lost(s)
    s.state.nonce = 1n
    s.state.trusts = new Error('must not be read')
    s.mine(() => executeInput(rival), () => [executed(account.address, 0n, true)])
    expect(await reconcileRelayAttempt(s.chain, single.saved)).toEqual({expired: false, superseded: {txHash}})
  })

  it('keeps it unknown in a single execute whose log is missing or whose request the forwarder would have refused', async () => {
    const outcome = async (input: (rival: Awaited<ReturnType<typeof requestBy>>) => Hex, logs: ReturnType<typeof executed>[]) => {
      const h = harness(), {saved} = await lost(h), rival = await requestBy(account, 0n)
      h.state.nonce = 1n
      h.mine(() => input(rival), () => logs)
      h.client.getLogs.mockImplementation(async () => [executed(account.address, 0n, true)])
      return reconcileRelayAttempt(h.chain, saved).then(result => result.superseded ? 'superseded' : 'other', (e: Error) => e.message.replace(/;.*/, ''))
    }
    const unknown = 'Nonce consumed without a matching successful forward request'
    expect(await outcome(executeInput, [executed(account.address, 0n, true)])).toBe('superseded')
    expect(await outcome(executeInput, [])).toBe(unknown)
    expect(await outcome(executeInput, [executed(account.address, 0n, false)])).toBe(unknown)
    expect(await outcome(executeInput, [executed(account.address, 1n, true)])).toBe(unknown)
    // Another signer's request, a signature for another nonce, and the two encodings the forwarder's own check refuses.
    expect(await outcome(rival => executeInput({...rival, from: other.address}), [executed(account.address, 0n, true)])).toBe(unknown)
    expect(await outcome(rival => executeInput({...rival, data: '0xdeadbeee'}), [executed(account.address, 0n, true)])).toBe(unknown)
    expect(await outcome(rival => executeInput({...rival, signature: otherEncoding(rival.signature)}), [executed(account.address, 0n, true)])).toBe(unknown)
    expect(await outcome(rival => executeInput({...rival, signature: `${rival.signature.slice(0, 130)}${(parseInt(rival.signature.slice(130), 16) - 27).toString(16).padStart(2, '0')}` as Hex}), [executed(account.address, 0n, true)])).toBe(unknown)
    expect(await outcome(rival => executeInput({...rival, signature: `${rival.signature}00` as Hex}), [executed(account.address, 0n, true)])).toBe(unknown)
    // A signature too short to hold an `s` is read as refused, like any other the forwarder does not accept: the reading does not fail on it.
    expect(await outcome(rival => executeInput({...rival, signature: '0x'}), [executed(account.address, 0n, true)])).toBe(unknown)
    expect(await outcome(rival => executeInput({...rival, signature: rival.signature.slice(0, 130) as Hex}), [executed(account.address, 0n, true)])).toBe(unknown)
  })
})

describe('the block a reconciliation reads', () => {
  const domain = {name: 'KeykeeperForwarder', version: '1', chainId: 31337, verifyingContract: forwarder}
  async function attemptWith(deadline: number): Promise<RelayAttempt> {
    const message = {from: account.address, to: target, value: 0n, gas: 135_000n, nonce: 0n, deadline, data: '0x12345678' as Hex}
    const typed = {domain, types: forwardTypes, primaryType: 'ForwardRequest' as const, message}
    return {chainId: 31337, forwarder, fromBlock: '10', id: hashTypedData(typed),
      request: {from: account.address, to: target, value: '0', gas: 135_000, nonce: 0, deadline, data: '0x12345678', signature: await account.signTypedData(typed), label: ''}}
  }

  it('reads the forwarder nonce at the block of the required tag, not at the head', async () => {
    const h = harness(), attempt = await attemptWith(Number(h.state.latest.timestamp) + 300)
    // The head already shows the nonce spent; the safe block, five blocks behind, does not.
    h.state.tagged.safe = {number: 15n, timestamp: h.state.latest.timestamp, hash: hash('5a')}
    h.state.nonceAt = at => at === 15n ? 0n : 1n
    expect(await reconcileRelayAttempt(h.chain, attempt, 30_000, {finality: 'safe'})).toEqual({expired: false})
    expect(h.client.readContract).toHaveBeenCalledWith(expect.objectContaining({functionName: 'nonces', blockNumber: 15n}))
    expect(h.client.getLogs).not.toHaveBeenCalled()
    // At latest the same chain shows the nonce spent, and with no log for it the outcome is unknown.
    h.state.nonceAt = at => at === 20n ? 1n : 0n
    await expect(reconcileRelayAttempt(h.chain, attempt)).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(h.client.readContract).toHaveBeenLastCalledWith(expect.objectContaining({functionName: 'nonces', blockNumber: 20n}))
  })

  it('counts a request as expired only in a block after its deadline: the forwarder still runs it in the block whose time is the deadline', async () => {
    const h = harness(), deadline = Number(h.state.latest.timestamp) + 300, attempt = await attemptWith(deadline)
    h.state.latest = {...h.state.latest, timestamp: BigInt(deadline) - 1n}
    expect(await reconcileRelayAttempt(h.chain, attempt)).toEqual({expired: false})
    h.state.latest = {...h.state.latest, timestamp: BigInt(deadline)}
    expect(await reconcileRelayAttempt(h.chain, attempt)).toEqual({expired: false})
    h.state.latest = {...h.state.latest, timestamp: BigInt(deadline) + 1n}
    expect(await reconcileRelayAttempt(h.chain, attempt)).toEqual({expired: true})
  })
})

describe('forwarded requests of one signer from several submitters', () => {
  it('signs them one at a time in one process: the second submitter reads the nonce only after the first request is settled', async () => {
    const h = harness()
    const first = h.submitter(), second = h.submitter()
    const order: string[] = []
    h.sign.mockImplementation((async (typed: {message: {nonce: bigint; data: Hex}}) => { order.push(`sign ${typed.message.data} at ${typed.message.nonce}`); return account.signTypedData(typed as never) }) as never)
    // Each request runs when it is posted: its own execute transaction, with the forwarder's log.
    h.attemptId = () => h.persisted.at(-1)?.id
    h.onPost = () => {
      const r = h.state.request!, nonce = BigInt(r.nonce)
      order.push(`post ${r.data}`)
      h.state.nonce = nonce + 1n
      h.state.status = {state: 'mined', tx_hash: txHash}
      h.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 0n, input: encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]})}))
      h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [executed(account.address, nonce, true)], gasUsed: 125_000n, effectiveGasPrice: 2n}))
      return encode({state: 'queued'})
    }
    const settled = await Promise.allSettled([first.submit(target, '0x01'), second.submit(target, '0x02')])
    expect(settled.map(s => s.status)).toEqual(['fulfilled', 'fulfilled'])
    expect(order).toEqual(['sign 0x01 at 0', 'post 0x01', 'sign 0x02 at 1', 'post 0x02'])
  })

  it('keeps submitters of other signers, forwarders and chains apart: none waits for another', async () => {
    const h = harness()
    let decline = () => {}
    const gate = new Promise<void>(resolve => { decline = resolve })
    // The first submitter's request is held at the wallet; the others must not wait for it.
    h.sign.mockImplementationOnce((async () => { await gate; throw new Error('declined') }) as never)
    const held = h.submitter({timeoutMs: 20_000}).submit(target, '0x01').then(() => new Error('executed'), (e: unknown) => e as Error)
    const signer = createWalletClient({account: other, chain: chainDef, transport: http('http://localhost:1')})
    const elsewhere = createWalletClient({account, chain: defineChain({...chainDef, id: 31338}), transport: http('http://localhost:1')})
    const reached = (submitter: ReturnType<typeof createSelfNamedSubmitter>) => Promise.race([
      submitter.submit(target, '0x02').then(() => 'executed', (e: unknown) => (e as Error).message),
      new Promise<string>(resolve => { setTimeout(() => resolve('waited for the held request'), 3_000) }),
    ])
    const config = {approvals: [approval('01')], forwarder, transport: h.transport, attemptMs: 1, pollMs: 10, timeoutMs: 300, persistAttempt: async () => {}}
    // Another signer and another forwarder get as far as the relayer (no outcome is arranged for them); another chain is refused at its own check.
    expect(await reached(createSelfNamedSubmitter(h.chain, config, signer))).toMatch(/reconcile request/)
    expect(await reached(createSelfNamedSubmitter(h.chain, {...config, forwarder: address('12')}, h.wallet))).toMatch(/reconcile request/)
    expect(await reached(createSelfNamedSubmitter(h.chain, config, elsewhere))).toBe('Relay chain mismatch')
    decline()
    expect((await held).message).toBe('declined')
  })

  it('keeps the queue through a request that ends while another waits: a third request still waits for the second', async () => {
    const h = harness()
    const answer: (() => void)[] = [], asked: string[] = []
    // Every request is held at the wallet until it is answered, and then declined.
    h.sign.mockImplementation((async (typed: {message: {data: Hex}}) => {
      asked.push(typed.message.data)
      await new Promise<void>(resolve => { answer.push(resolve) })
      throw new Error(`declined ${typed.message.data}`)
    }) as never)
    const ended = (data: Hex) => h.submitter({timeoutMs: 20_000}).submit(target, data).then(() => 'executed', (e: unknown) => (e as Error).message)
    const first = ended('0x01')
    await vi.waitFor(() => { expect(asked).toEqual(['0x01']) })
    const second = ended('0x02')
    // The first ends while the second waits for it.
    answer[0]!()
    expect(await first).toBe('declined 0x01')
    await vi.waitFor(() => { expect(asked).toEqual(['0x01', '0x02']) })
    // A third arrives while the second is at the wallet: it waits its turn.
    const third = ended('0x03')
    await new Promise(resolve => { setTimeout(resolve, 200) })
    expect(asked).toEqual(['0x01', '0x02'])
    answer[1]!()
    expect(await second).toBe('declined 0x02')
    await vi.waitFor(() => { expect(asked).toEqual(['0x01', '0x02', '0x03']) })
    answer[2]!()
    expect(await third).toBe('declined 0x03')
  })

  it('lets the next request through with the same nonce after one that was never sent, and holds it back after one that can still run', async () => {
    const h = harness()
    const sentNonces = () => h.posts.map(p => (JSON.parse(new TextDecoder().decode(p.body)) as Wire).nonce)
    // Declined at the wallet, then stored and offered to no relayer: neither request left this process.
    h.sign.mockRejectedValueOnce(new Error('declined'))
    await expect(h.submitter().submit(target, '0x01')).rejects.toThrow('declined')
    vi.mocked(authenticateApprovedService).mockRejectedValueOnce(new Error('stale approval'))
    await expect(h.submitter().submit(target, '0x01')).rejects.toThrow('No approved relayer authenticated')
    expect(h.persisted).toHaveLength(1)
    expect(relayLaneCount()).toBe(0)
    // The next request signs the nonce those two never used, and reaches the relayer.
    h.state.status = {state: 'unknown'}
    const second = await h.submitter({timeoutMs: 150}).submit(target, '0x02').catch((e: unknown) => e) as RelayOutcomeUnknownError
    expect(second).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(sentNonces()).toEqual([0])
    // It was sent and can still run: a third submitter signs nothing and sends nothing for another call.
    const signed = h.sign.mock.calls.length
    const third = await h.submitter({timeoutMs: 150}).submit(target, '0x03').catch((e: unknown) => e) as RelaySignerBusyError
    expect(third).toBeInstanceOf(RelaySignerBusyError)
    expect(third.blocking).toEqual({id: second.attempt.id, deadline: second.attempt.request.deadline})
    expect({nonces: sentNonces(), signed: h.sign.mock.calls.length}).toEqual({nonces: [0], signed})
    // Once a block past its deadline shows its nonce unused, the third request goes through, with that same nonce.
    h.state.latest = {...h.state.latest, timestamp: BigInt(second.attempt.request.deadline) + 1n}
    await h.submitter({timeoutMs: 150}).submit(target, '0x03').catch(() => {})
    expect(sentNonces()).toEqual([0, 0])
    expect((JSON.parse(new TextDecoder().decode(h.posts[1]!.body)) as Wire).data).toBe('0x03')
  })
})


describe('the fence of a signer: one undecided request for the whole process', () => {
  const block = {number: 12n, hash: hash('b1')}, sponsorSlot = hash('77')
  const domain = {name: 'KeykeeperForwarder', version: '1', chainId: 31337, verifyingContract: forwarder}
  const single = (r: Wire) => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]})
  const wire = (post: {body: Uint8Array}) => JSON.parse(new TextDecoder().decode(post.body)) as Wire & {kind?: string}
  const forwards = (h: ReturnType<typeof harness>) => h.posts.filter(p => p.url.endsWith('/v1/relay/forward')).map(wire)
  const counts = (h: ReturnType<typeof harness>) => ({signed: h.sign.mock.calls.length, posts: h.posts.length, statuses: h.gets(),
    authenticated: vi.mocked(authenticateApprovedService).mock.calls.length, stored: h.persisted.length})
  /** One request that reached the relayer and that nothing decides: the relayer does not know it and the chain shows its nonce unused. */
  async function undecided(h: ReturnType<typeof harness>, overrides: Partial<SelfNamedConfig> = {}) {
    h.state.status = {state: 'unknown'}
    const relay = h.submitter({timeoutMs: 150, ...overrides})
    const error = await relay.submit(target, '0x01').catch((e: unknown) => e) as RelayOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    return {relay, attempt: error.attempt}
  }
  /** The chain now shows this request executed in its own transaction. */
  function executes(h: ReturnType<typeof harness>, r: Wire) {
    const logs = [executed(account.address, BigInt(r.nonce), true)]
    h.state.nonce = BigInt(r.nonce) + 1n
    h.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 0n, input: single(r)}))
    h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs, gasUsed: 125_000n, effectiveGasPrice: 2n}))
    h.client.getLogs.mockImplementation(async () => logs)
  }
  /** The chain now shows the nonce of `r` spent in `input`, a transaction to the forwarder in a block of the chain, with this log. */
  function spentIn(h: ReturnType<typeof harness>, input: Hex, success: boolean) {
    const logs = [executed(account.address, 0n, success)]
    h.state.nonce = 1n
    h.state.canonical.set(block.number, block.hash)
    h.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 0n, input}))
    h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs, gasUsed: 125_000n, effectiveGasPrice: 2n, blockNumber: block.number, blockHash: block.hash}))
    h.client.getLogs.mockImplementation(async () => logs)
  }
  function sponsorIntent(a: RelayAttempt) {
    return {operation: {chain_id: a.chainId, slot_id: sponsorSlot, action: 'relay', payload_digest: sha256(a.id), description: 'Sponsor this exact request', exp: a.request.deadline},
      operation_sig: `0x${'aa'.repeat(65)}`, delegation: {chain_id: a.chainId, slot_ids: [sponsorSlot], actions: ['relay'], delegate: account.address,
        nonce: 1, exp: a.request.deadline + 100, signature: `0x${'bb'.repeat(65)}`}, message_hex: a.id, sponsorship_slot: sponsorSlot}
  }

  it('refuses another call of the signer on every submitter while a sent request can still run: nothing is signed or sent, and the refusal names the request and its deadline', async () => {
    const h = harness(), {relay, attempt} = await undecided(h)
    const before = counts(h)
    for (const submitter of [h.submitter(), relay]) {
      const error = await submitter.submit(target, '0x02').catch((e: unknown) => e) as RelaySignerBusyError
      expect(error).toBeInstanceOf(RelaySignerBusyError)
      // A call that was never signed has no unknown outcome of its own.
      expect(error).not.toBeInstanceOf(RelayOutcomeUnknownError)
      expect(error.name).toBe('RelaySignerBusyError')
      expect(error.blocking).toEqual({id: attempt.id, deadline: attempt.request.deadline})
      expect(error.message).toBe(`Nothing of this call was signed or sent: forwarded request ${attempt.id} of the same signer is not decided yet ` +
        `(it can still run, at the latest until ${attempt.request.deadline} in Unix seconds); call again once it is`)
      // The refused submitter holds nothing: the request is not its own.
      if (submitter !== relay) expect(submitter.pendingAttempt()).toBeUndefined()
    }
    // A label is shown to the relayer and names nothing: the same operation under another label is the fenced request.
    await expect(h.submitter().submit(target, '0x01', 'another label')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
    // The same calldata for another target is another operation.
    await expect(h.submitter().submit(address('23'), '0x01')).rejects.toBeInstanceOf(RelaySignerBusyError)
    expect(counts(h)).toEqual(before)
    expect(relay.pendingAttempt()).toEqual(attempt)
  })

  it('ends the same call on another submitter with the fenced request, which that submitter holds from then on', async () => {
    const h = harness(), {attempt} = await undecided(h)
    const before = counts(h), second = h.submitter()
    await expect(second.submit(target, '0x01')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
    expect(second.pendingAttempt()).toEqual(attempt)
    expect(counts(h)).toEqual(before)
    // It reads the chain for it like the submitter that signed it.
    expect(await second.reconcile()).toEqual({expired: false})
  })

  it('returns the receipt of the fenced request to the same call and signs nothing, once the chain shows it executed: the signer is free, and the submitter that signed it can still report it', async () => {
    const h = harness(), {relay, attempt} = await undecided(h)
    executes(h, attempt.request)
    const before = counts(h)
    expect(relayLaneCount()).toBe(1)
    const receipt = await h.submitter().submit(target, '0x01')
    expect(receipt).toMatchObject({id: attempt.id, txHash})
    expect(counts(h)).toEqual(before)
    // The signer is free at once: nothing of it is kept in the process.
    expect(relayLaneCount()).toBe(0)
    // The submitter that signed it has not reported the outcome yet, and does so once.
    expect((await relay.reconcile())?.receipt).toMatchObject({id: attempt.id, txHash})
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(await relay.reconcile()).toBeUndefined()
  })

  it('lets another call through at the next nonce once the fenced request executed', async () => {
    const h = harness(), {relay, attempt} = await undecided(h)
    executes(h, attempt.request)
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x02')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(forwards(h).map(r => [r.data, r.nonce])).toEqual([['0x01', 0], ['0x02', 1]])
    // Read in passing by the other call, which tells nobody: the submitter that signed it still reports it, once.
    expect(relay.pendingAttempt()).toEqual(attempt)
    expect((await relay.reconcile())?.receipt).toMatchObject({id: attempt.id, txHash})
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(await relay.reconcile()).toBeUndefined()
  })

  it('signs the same call anew, at the same nonce, once a block past the deadline shows the fenced request unused', async () => {
    const h = harness(), {relay, attempt} = await undecided(h)
    h.state.latest = {...h.state.latest, timestamp: BigInt(attempt.request.deadline) + 1n}
    await h.submitter({timeoutMs: 150}).submit(target, '0x01').catch(() => {})
    expect(h.sign).toHaveBeenCalledTimes(2)
    expect(forwards(h).map(r => [r.data, r.nonce])).toEqual([['0x01', 0], ['0x01', 0]])
    // The submitter that signed the first one learns what became of it, and holds nobody up meanwhile.
    expect(relay.pendingAttempt()).toEqual(attempt)
    expect(await relay.reconcile()).toEqual({expired: true})
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('signs the same call anew, at the next nonce, once the chain shows another request spent the fenced one\'s nonce', async () => {
    const h = harness(), {relay, attempt} = await undecided(h)
    const message = {from: account.address, to: target, value: 0n, gas: 50_000n, nonce: 0n, deadline: 2_000_000_000, data: '0xdeadbeef' as Hex}
    const rival = {...message, signature: await account.signTypedData({domain, types: forwardTypes, primaryType: 'ForwardRequest', message})}
    spentIn(h, encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [rival]}), true)
    expect(await relay.reconcile()).toEqual({expired: false, superseded: {txHash}})
    expect(relay.pendingAttempt()).toBeUndefined()
    await h.submitter({timeoutMs: 150}).submit(target, '0x01').catch(() => {})
    expect(forwards(h).map(r => [r.data, r.nonce])).toEqual([['0x01', 0], ['0x01', 1]])
    expect(forwards(h)[1]!.signature).not.toBe(attempt.request.signature)
  })

  it('signs the same call anew, at the next nonce, when the fenced request executed in a batch and its call reverted: it had no effect', async () => {
    const h = harness(), {relay, attempt} = await undecided(h)
    spentIn(h, batchInput([entry(attempt.request)]), false)
    // The submitter that signed it reports the revert, with the transaction it happened in.
    expect((await relay.reconcile())?.reverted).toMatchObject({txHash, blockNumber: '12'})
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(relayLaneCount()).toBe(0)
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x01')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(forwards(h).map(r => [r.data, r.nonce])).toEqual([['0x01', 0], ['0x01', 1]])
    expect(forwards(h)[1]!.signature).not.toBe(attempt.request.signature)
    // Another call is not held back by it, and is not told about it.
    const g = harness(), lost = await undecided(g)
    spentIn(g, batchInput([entry(lost.attempt.request)]), false)
    await expect(g.submitter({timeoutMs: 150}).submit(target, '0x02')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(forwards(g).map(r => [r.data, r.nonce])).toEqual([['0x01', 0], ['0x02', 1]])
  })

  it('keeps a request whose nonce is spent with nothing to show by what unknown for the same call, on every submitter, and lets other calls go on', async () => {
    const h = harness(), {relay, attempt} = await undecided(h)
    h.state.nonce = 1n
    h.client.getLogs.mockImplementation(async () => [])
    const before = counts(h)
    // It may have executed: it is not signed again, neither where it was signed nor elsewhere.
    await expect(relay.submit(target, '0x01')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
    const second = h.submitter()
    const same = await second.submit(target, '0x01').catch((e: unknown) => e) as RelayOutcomeUnknownError
    expect(same).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(same.attempt).toEqual(attempt)
    expect(same.message).toContain('Nonce consumed without a matching successful forward request')
    expect(second.pendingAttempt()).toEqual(attempt)
    expect(counts(h)).toEqual(before)
    // The spent nonce cannot be used by that request any more: another call is signed at the next one.
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x02')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    expect(forwards(h).map(r => [r.data, r.nonce])).toEqual([['0x01', 0], ['0x02', 1]])
    // The first call stays unknown all the same, and is never signed again.
    expect(relay.pendingAttempt()).toEqual(attempt)
    expect(second.pendingAttempt()).toEqual(attempt)
    await expect(relay.submit(target, '0x01')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
    expect(forwards(h)).toHaveLength(2)
  })

  /** The request of `undecided` has its nonce spent with nothing to show by what, and another call has since taken the fence and executed. */
  async function remembered(h: ReturnType<typeof harness>) {
    const {attempt} = await undecided(h)
    h.state.nonce = 1n
    h.client.getLogs.mockImplementation(async () => [])
    await expect(h.submitter({timeoutMs: 150}).submit(target, '0x02')).rejects.toBeInstanceOf(RelayOutcomeUnknownError)
    executes(h, forwards(h)[1]!)
    expect((await h.submitter().submit(target, '0x02')).id).toBe(h.persisted.at(-1)!.id)
    return {attempt}
  }

  it('remembers that request for the same call after the request that followed it is decided, and after a restart, until the chain shows its own execution', async () => {
    const h = harness(), {attempt} = await remembered(h)
    // Nothing of it is left in the process: the record of the operation is what remembers.
    expect(relayLaneCount()).toBe(0)
    forgetRelayLanes()
    const before = counts(h)
    await expect(h.submitter().submit(target, '0x01')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
    expect(counts(h)).toEqual(before)
    // The node shows it: the call is given its own transaction, and nothing is signed.
    executes(h, forwards(h)[0]!)
    h.state.nonce = 2n
    expect((await h.submitter().submit(target, '0x01')).id).toBe(attempt.id)
    expect(counts(h)).toEqual(before)
    expect(relayLaneCount()).toBe(0)
    // Decided and reported: the same operation keeps its result, whatever the chain can still show.
    h.client.getLogs.mockImplementation(async () => [])
    expect((await h.submitter().submit(target, '0x01')).id).toBe(attempt.id)
    expect(counts(h)).toEqual(before)
  })

  it('fences the signer again when its call is asked for and the chain shows the nonce unused after all: it can run again', async () => {
    const h = harness(), {attempt} = await remembered(h)
    // The blocks in which the nonces were spent were replaced.
    h.state.nonce = 0n
    h.client.getLogs.mockImplementation(async () => [])
    const before = counts(h), blocking = {id: attempt.id, deadline: attempt.request.deadline}
    await expect(h.submitter().submit(target, '0x01')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
    await expect(h.submitter().submit(target, '0x04')).rejects.toMatchObject({name: 'RelaySignerBusyError', blocking})
    expect(counts(h)).toEqual(before)
  })

  it('does not take a chain that cannot be read for a decision: the same call stays unknown, another call is refused with the reason', async () => {
    const h = harness(), {attempt} = await undecided(h)
    const before = counts(h)
    h.client.getBlock.mockRejectedValueOnce(new Error('rpc down'))
    const same = await h.submitter().submit(target, '0x01').catch((e: unknown) => e) as RelayOutcomeUnknownError
    expect(same).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(same.attempt).toEqual(attempt)
    expect(same.message).toContain('rpc down')
    h.client.getBlock.mockRejectedValueOnce(new Error('rpc down'))
    const other = await h.submitter().submit(target, '0x02').catch((e: unknown) => e) as RelaySignerBusyError
    expect(other).toBeInstanceOf(RelaySignerBusyError)
    expect(other.blocking).toEqual({id: attempt.id, deadline: attempt.request.deadline})
    expect(other.message).toContain('(it could not be read from the chain: rpc down)')
    expect(counts(h)).toEqual(before)
  })

  it('fences the signer before the voucher-intent request of a per-request sponsorship, which carries the signed request', async () => {
    const h = harness()
    const authorize = vi.fn(async () => { throw new Error('wallet declined') })
    h.onPost = () => encode(sponsorIntent(h.persisted.at(-1)!))
    const sponsored = h.submitter({sponsorship: {slotId: sponsorSlot, authorize}})
    // The wallet declines after the relayer was sent the signed request with the intent request.
    await expect(sponsored.submit(target, '0x01')).rejects.toThrow('wallet declined')
    expect(h.posts.map(p => p.url.slice(p.url.lastIndexOf('/') + 1))).toEqual(['voucher-intent'])
    const attempt = sponsored.pendingAttempt()!
    expect(attempt).toEqual(h.persisted[0])
    expect(wire(h.posts[0]!)).toMatchObject({kind: 'forward', nonce: 0, signature: attempt.request.signature})
    // Whoever holds that signed request can still have it executed: nothing else is signed for the signer.
    const before = counts(h)
    const error = await h.submitter().submit(target, '0x02').catch((e: unknown) => e) as RelaySignerBusyError
    expect(error).toBeInstanceOf(RelaySignerBusyError)
    expect(error.blocking.id).toBe(attempt.id)
    expect(counts(h)).toEqual(before)
    // The same call goes on with the same signed request: the intent is asked for it again, and nothing is signed.
    await expect(sponsored.submit(target, '0x01')).rejects.toThrow('wallet declined')
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(h.posts.map(wire).map(r => r.signature)).toEqual([attempt.request.signature, attempt.request.signature])
  })

  it('says where a call stands without signing or sending: free, held back, executed and left for submit, or about to be sent again', async () => {
    const h = harness()
    expect(await h.submitter().standing(target, '0x01')).toEqual({state: 'free'})
    expect(counts(h)).toEqual({signed: 0, posts: 0, statuses: 0, authenticated: 0, stored: 0})
    const {relay, attempt} = await undecided(h)
    const before = counts(h), second = h.submitter()
    await expect(second.standing(target, '0x01')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
    await expect(h.submitter().standing(target, '0x02')).rejects.toBeInstanceOf(RelaySignerBusyError)
    // Executed: reported, and left as it is so that submit still returns it.
    executes(h, attempt.request)
    const stands = await h.submitter().standing(target, '0x01')
    expect(stands).toMatchObject({state: 'executed', receipt: {id: attempt.id, txHash}})
    expect(relay.pendingAttempt()).toEqual(attempt)
    // It holds nobody up any more.
    expect(relayLaneCount()).toBe(0)
    expect(await relay.submit(target, '0x01')).toMatchObject({id: attempt.id, txHash})
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(counts(h)).toEqual(before)
    // For another call the executed request is simply out of the way.
    expect(await h.submitter().standing(target, '0x02')).toEqual({state: 'free'})
    // Under another chain than the wallet's nothing is said at all.
    h.client.getChainId.mockResolvedValueOnce(1)
    await expect(h.submitter().standing(target, '0x02')).rejects.toThrow('Relay chain mismatch')
  })

  it('says that an undecided request of a sponsored submitter goes out again, and sends the same signed bytes when it does', async () => {
    const h = harness()
    const voucherOf = (a: RelayAttempt) => ({compound_token: {token_type: 'JWT', seed: hash('01'), epoch: 1, slot_id: sponsorSlot, vp_hash: hash('02'), holder_hash: hash('03'), rule_hash: hash('04'),
      request_hash: bytesToHex(requestHash(a.chainId, hexToBytes(sponsorSlot), 'relay', hexToBytes(sha256(a.id)))), binding: 'holder_key', verifier_indexes: [0], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 120,
      signatures: [{verifier_index: 0, signature: `0x${'ab'.repeat(64)}`}]}, verifier_proofs: [{verifier_index: 0, operator: account.address, pubkey: hash('05'), proof: []}]})
    const authorize = vi.fn(async ({attempt}: {attempt: RelayAttempt}) => voucherOf(attempt))
    h.onPost = url => url.endsWith('voucher-intent') ? encode(sponsorIntent(h.persisted.at(-1)!)) : encode({state: 'queued'})
    const config = {sponsorship: {slotId: sponsorSlot, authorize: authorize as never}}
    const {attempt} = await undecided(h, config)
    expect(attempt.voucher).toBeDefined()
    const second = h.submitter({timeoutMs: 150, ...config})
    expect(await second.standing(target, '0x01')).toEqual({state: 'resumes'})
    // Asking makes nothing this submitter's to report; sending it again does.
    expect(second.pendingAttempt()).toBeUndefined()
    await expect(second.submit(target, '0x01')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
    expect(second.pendingAttempt()).toEqual(attempt)
    // One signature, one consent; the forward route received the same bytes twice.
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledTimes(1)
    const sent = h.posts.filter(p => p.url.endsWith('/v1/relay/forward'))
    expect(sent).toHaveLength(2)
    expect(sent[1]!.body).toEqual(sent[0]!.body)
  })

  it('reads its own undecided request only from the chain the request was signed for', async () => {
    const h = harness(), {relay, attempt} = await undecided(h)
    h.client.getChainId.mockResolvedValueOnce(1)
    await expect(relay.reconcile()).rejects.toThrow('Relay reconciliation domain or request mismatch')
    expect(relay.pendingAttempt()).toEqual(attempt)
    h.state.latest = {...h.state.latest, timestamp: BigInt(attempt.request.deadline) + 1n}
    expect(await relay.reconcile()).toEqual({expired: true})
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(relayLaneCount()).toBe(0)
  })

  it('takes a stored attempt that is still undecided for the signer\'s fence at once, whoever sent it and when', async () => {
    const h = harness(), {attempt} = await undecided(h)
    // A restart: nothing is fenced in the new process; the application's store still has the attempt.
    forgetRelayLanes()
    const stored = JSON.parse(JSON.stringify(attempt)) as RelayAttempt
    const resumed = h.submitter({resumeAttempt: async intent => intent.data === '0x01' ? stored : undefined})
    await expect(resumed.submit(target, '0x01')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
    expect(resumed.pendingAttempt()).toEqual(attempt)
    const before = counts(h)
    await expect(h.submitter().submit(target, '0x02')).rejects.toMatchObject({name: 'RelaySignerBusyError', blocking: {id: attempt.id, deadline: attempt.request.deadline}})
    expect(counts(h)).toEqual(before)
  })
})

describe('a stored forwarded attempt is checked where it enters', () => {
  const domain = {name: 'KeykeeperForwarder', version: '1', chainId: 31337, verifyingContract: forwarder}
  const REFUSED = 'Invalid stored relay attempt', MISMATCH = 'Relay reconciliation domain or request mismatch', UNSIGNED = 'The stored relay attempt is not signed by its sender with a signature the forwarder accepts'
  /** A request the account really signed, as an application stores it. */
  async function signed(h: ReturnType<typeof harness>, fields: {chainId?: number; forwarder?: Address; by?: typeof account} = {}): Promise<RelayAttempt> {
    const chainId = fields.chainId ?? 31337, at = fields.forwarder ?? forwarder
    const message = {from: account.address, to: target, value: 0n, gas: 135_000n, nonce: 0n, deadline: Number(h.state.latest.timestamp) + 300, data: '0x12345678' as Hex}
    const typed = {domain: {...domain, chainId, verifyingContract: at}, types: forwardTypes, primaryType: 'ForwardRequest' as const, message}
    return {chainId, forwarder: at, fromBlock: '10', id: hashTypedData(typed),
      request: {from: account.address, to: target, value: '0', gas: 135_000, nonce: 0, deadline: message.deadline, data: message.data, signature: await (fields.by ?? account).signTypedData(typed), label: ''}}
  }

  it('is read when it is what its sender signed, in either spelling of an address', async () => {
    const h = harness(), attempt = await signed(h)
    expect(await reconcileRelayAttempt(h.chain, attempt)).toEqual({expired: false})
    expect(await reconcileRelayAttempt(h.chain, {...attempt, forwarder: attempt.forwarder.toLowerCase() as Address, request: {...attempt.request, from: attempt.request.from.toLowerCase() as Address}})).toEqual({expired: false})
    // A record of the release before this one has no more than these fields: it still reads.
    const {label: _label, ...bare} = attempt.request
    expect(await reconcileRelayAttempt(h.chain, {...attempt, request: bare as RelayAttempt['request']})).toEqual({expired: false})
  })

  it.each<[string, (a: RelayAttempt) => unknown]>([
    ['nothing at all', () => undefined],
    ['no request', a => ({...a, request: undefined})],
    ['a chain id that is no integer', a => ({...a, chainId: 31337.5})],
    ['a forwarder that is no address', a => ({...a, forwarder: '0x11'})],
    ['a start block that is no number', a => ({...a, fromBlock: 'latest'})],
    ['a start block that is negative', a => ({...a, fromBlock: '-1'})],
    ['an id that is no 32-byte value', a => ({...a, id: '0x1234'})],
    ['a sender that is no address', a => ({...a, request: {...a.request, from: 'somebody'}})],
    ['a target that is no address', a => ({...a, request: {...a.request, to: '0x22'}})],
    ['a fractional gas limit', a => ({...a, request: {...a.request, gas: 1.5}})],
    ['a negative gas limit', a => ({...a, request: {...a.request, gas: -1}})],
    ['a nonce that is text', a => ({...a, request: {...a.request, nonce: '0'}})],
    ['a negative nonce', a => ({...a, request: {...a.request, nonce: -1}})],
    ['a fractional deadline', a => ({...a, request: {...a.request, deadline: 1.5}})],
    ['a negative deadline', a => ({...a, request: {...a.request, deadline: -1}})],
    ['a deadline beyond the forwarder\'s 48 bits', a => ({...a, request: {...a.request, deadline: 2 ** 48}})],
    ['calldata that is no hex', a => ({...a, request: {...a.request, data: '0x123'}})],
    ['a signature that is no text', a => ({...a, request: {...a.request, signature: 7}})],
    ['an address in a spelling its checksum refuses', a => ({...a, request: {...a.request, to: `0x${'aB'.repeat(20)}`}})],
  ])('is refused as no record with %s, before anything is read for it', async (_what, tamper) => {
    const h = harness()
    await expect(reconcileRelayAttempt(h.chain, tamper(await signed(h)) as RelayAttempt)).rejects.toThrow(REFUSED)
    expect(h.client.getBlock).not.toHaveBeenCalled()
    expect(h.client.readContract).not.toHaveBeenCalled()
  })

  it.each<[string, (a: RelayAttempt) => RelayAttempt, string]>([
    ['a changed id', a => ({...a, id: hash('ab')}), MISMATCH],
    ['an id in another spelling than the digest\'s', a => ({...a, id: a.id.toUpperCase().replace('0X', '0x') as Hex}), MISMATCH],
    ['changed calldata under the old id', a => ({...a, request: {...a.request, data: '0x12345679'}}), MISMATCH],
    ['another forwarder under the old id', a => ({...a, forwarder: address('12')}), MISMATCH],
    ['a signature by another key', a => a, UNSIGNED],
    ['a signature of 65 zero bytes', a => ({...a, request: {...a.request, signature: `0x${'00'.repeat(65)}`}}), UNSIGNED],
    ['its own signature in the encoding the forwarder refuses', a => ({...a, request: {...a.request, signature: otherEncoding(a.request.signature)}}), UNSIGNED],
    ['a signature cut short', a => ({...a, request: {...a.request, signature: a.request.signature.slice(0, 130) as Hex}}), UNSIGNED],
  ])('is refused with %s, by the standalone reader and by a submitter that is offered it', async (what, tamper, message) => {
    const h = harness(), record = tamper(await signed(h, what === 'a signature by another key' ? {by: other} : {}))
    await expect(reconcileRelayAttempt(h.chain, record)).rejects.toThrow(message)
    expect(h.client.getBlock).not.toHaveBeenCalled()
    // The resume path of a submitter: refused, nothing signed, nothing held, nothing fenced.
    const offered = h.submitter({resumeAttempt: async () => record})
    await expect(offered.submit(target, record.request.data)).rejects.toThrow(message)
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.posts).toHaveLength(0)
    expect(offered.pendingAttempt()).toBeUndefined()
    expect(relayLaneCount()).toBe(0)
  })

  it('is refused for another chain: as a mismatch by the standalone reader, as another operation by a submitter; one for another call as a taken name', async () => {
    const h = harness(), elsewhere = await signed(h, {chainId: 1})
    await expect(reconcileRelayAttempt(h.chain, elsewhere)).rejects.toThrow(MISMATCH)
    const offered = h.submitter({resumeAttempt: async () => elsewhere})
    await expect(offered.submit(target, '0x12345678')).rejects.toThrow('Persisted relay operation does not match this request')
    // A validly signed record for another sender, target or calldata is another operation too. One for another
    // forwarder is this operation, signed before the deployment changed it: see chain.relay-operation-faults.test.ts.
    const sender = {...(await signed(h)), request: {...(await signed(h)).request, from: other.address}}
    for (const [record, to, data] of [[sender, target, '0x12345678'],
      [await signed(h), address('23'), '0x12345678'], [await signed(h), target, '0x12345679']] as [RelayAttempt, Address, Hex][]) {
      const refusal = await h.submitter({resumeAttempt: async () => record}).submit(to, data).catch((e: unknown) => e) as Error
      if (record.request.to === to && record.request.data === data) expect(refusal.message).toContain('Persisted relay operation does not match this request')
      else expect(refusal).toBeInstanceOf(RelayOperationConflictError)
    }
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.client.getBlock).not.toHaveBeenCalled()
  })

  it('never reads a record nobody signed as executed, whatever the contract it names as its forwarder shows', async () => {
    // Any contract somebody deployed: it answers `nonces` and logs what it likes. It is not the deployment's forwarder.
    const h = harness(), any = address('ee'), victim = account.address
    const request = {from: victim, to: target, value: '0' as const, gas: 100_000, nonce: 0, deadline: 2_000_000_000, data: '0xfeedbeef' as Hex, signature: `0x${'00'.repeat(65)}` as Hex, label: 'fund'}
    // The id is a hash anyone can compute; nobody signed anything.
    const id = hashTypedData({domain: {...domain, verifyingContract: any}, types: forwardTypes, primaryType: 'ForwardRequest',
      message: {from: victim, to: target, value: 0n, gas: 100_000n, nonce: 0n, deadline: request.deadline, data: request.data}})
    const forged: RelayAttempt = {chainId: 31337, forwarder: any, fromBlock: '10', id, request}
    const log = {...executed(victim, 0n, true), address: any}
    h.state.nonce = 1n
    h.client.getLogs.mockImplementation(async () => [log])
    h.client.getTransaction.mockImplementation(async () => ({to: any, value: 0n, input: encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(request)]})}))
    h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [log], gasUsed: 1n, effectiveGasPrice: 1n}))
    await expect(reconcileRelayAttempt(h.chain, forged)).rejects.toThrow(UNSIGNED)
  })

  it('must name the forwarder the deployment trusts, and is refused by a reader that knows no contract of the deployment to ask', async () => {
    const h = harness(), attempt = await signed(h)
    const asked = () => h.client.readContract.mock.calls.map(([q]) => q!).filter(q => q.functionName === 'isTrustedForwarder').map(q => q.address)
    // No contract of the deployment in the address book: nobody can say whose forwarder the record names, and nothing is read from it.
    delete h.state.addresses.KeyRegistry
    await expect(reconcileRelayAttempt(h.chain, attempt)).rejects.toThrow('The chain reader names no contract of the deployment')
    await expect(reconcileRelayAttempt({client: h.client} as unknown as TasraChainClient, attempt)).rejects.toThrow('The chain reader names no contract of the deployment')
    expect(h.client.readContract).not.toHaveBeenCalled()
    // The first one the book names is asked about the record's forwarder.
    h.state.addresses.BondingCurve = address('d4')
    h.state.addresses.Settlement = address('d2')
    expect(await reconcileRelayAttempt(h.chain, attempt)).toEqual({expired: false})
    expect(asked()).toEqual([address('d2')])
    expect(h.client.readContract).toHaveBeenCalledWith(expect.objectContaining({address: address('d2'), functionName: 'isTrustedForwarder', args: [forwarder]}))
    h.state.addresses.KeyRegistry = address('d1')
    h.state.trustOf = at => at === address('d1') ? false : true
    const reads = h.client.getBlock.mock.calls.length
    await expect(reconcileRelayAttempt(h.chain, attempt)).rejects.toThrow('The stored relay attempt names a forwarder that the deployment does not trust')
    expect(h.client.getBlock.mock.calls.length).toBe(reads)
    // An answer that is not `true` is no trust; an entry that is no address is not asked.
    h.state.trustOf = () => 1
    await expect(reconcileRelayAttempt(h.chain, attempt)).rejects.toThrow('does not trust')
    h.state.addresses.KeyRegistry = 'unset' as Address
    h.state.trustOf = at => at === address('d2')
    expect(await reconcileRelayAttempt(h.chain, attempt)).toEqual({expired: false})
    // A validly signed record for a contract of the signer's own choosing is refused by the deployment.
    h.state.trustOf = () => false
    await expect(reconcileRelayAttempt(h.chain, await signed(h, {forwarder: address('ee')}))).rejects.toThrow('does not trust')
  })
})

describe('the outcome of a request whose nonce is spent, read over its own lifetime', () => {
  const domain = {name: 'KeykeeperForwarder', version: '1', chainId: 31337, verifyingContract: forwarder}
  const UNKNOWN = 'Nonce consumed without a matching successful forward request'
  const single = (r: Wire) => encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry(r)]})
  /**
   * A request signed at block 10 whose nonce the chain shows spent. Blocks up to `lifetimeEnd` have a
   * time inside its lifetime, later ones are past its deadline; `head` is the block read.
   */
  async function aged(lifetimeEnd: bigint, head: bigint) {
    const h = harness(), signedAt = Number(h.state.latest.timestamp), deadline = signedAt + 300
    const message = {from: account.address, to: target, value: 0n, gas: 135_000n, nonce: 0n, deadline, data: '0x12345678' as Hex}
    const typed = {domain, types: forwardTypes, primaryType: 'ForwardRequest' as const, message}
    const attempt: RelayAttempt = {chainId: 31337, forwarder, fromBlock: '10', id: hashTypedData(typed),
      request: {from: account.address, to: target, value: '0', gas: 135_000, nonce: 0, deadline, data: message.data, signature: await account.signTypedData(typed), label: ''}}
    h.state.timeOf = number => BigInt(number <= lifetimeEnd ? deadline : deadline + 1)
    h.state.latest = {number: head, timestamp: h.state.timeOf(head)!, hash: hash('a0')}
    h.state.nonce = 1n
    const queries: [bigint, bigint][] = []
    /** The forwarder logged the signer's nonce 0 in `tx`, in this block. */
    const logged = (at: bigint, tx: Hex = txHash, success = true) => {
      const log = executed(account.address, 0n, success, tx)
      h.state.canonical.set(at, hash('c1'))
      h.client.getLogs.mockImplementation((async (q: {fromBlock: bigint; toBlock: bigint}) => { queries.push([q.fromBlock, q.toBlock]); return q.fromBlock <= at && at <= q.toBlock ? [log] : [] }) as never)
      h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [log], gasUsed: 125_000n, effectiveGasPrice: 2n, blockNumber: at, blockHash: hash('c1')}))
      return log
    }
    h.client.getLogs.mockImplementation((async (q: {fromBlock: bigint; toBlock: bigint}) => { queries.push([q.fromBlock, q.toBlock]); return [] }) as never)
    return {h, attempt, deadline, queries, logged}
  }

  it('proves an executed request 10001 blocks after it ran: the log is looked for in the blocks of its own lifetime, whatever the age of the record', async () => {
    // It ran in block 12, the last block whose time is not past its deadline; the head is 10001 blocks on.
    const {h, attempt, queries, logged} = await aged(12n, 10_013n)
    logged(12n)
    h.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 0n, input: single(attempt.request)}))
    expect(await reconcileRelayAttempt(h.chain, attempt)).toEqual({expired: false, receipt: expect.objectContaining({id: attempt.id, txHash, blockNumber: '12'}) as unknown})
    // Its lifetime, to its last block and no further.
    expect(queries).toEqual([[10n, 12n]])
    // A submitter that is offered the record returns that result and signs nothing.
    expect((await h.submitter({resumeAttempt: async () => attempt}).submit(target, '0x12345678')).txHash).toBe(txHash)
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.posts).toHaveLength(0)
  })

  it('reads a nonce spent in a block past the deadline as superseded, naming that transaction, without pairing it with a request', async () => {
    const {h, attempt, queries, logged} = await aged(12n, 20n)
    const spender = hash('5e')
    logged(15n, spender)
    expect(await reconcileRelayAttempt(h.chain, attempt)).toEqual({expired: false, superseded: {txHash: spender}})
    // First its lifetime, then the blocks after it.
    expect(queries).toEqual([[10n, 12n], [13n, 20n]])
    // The forwarder refuses this request in that block: what the transaction carried does not matter.
    expect(h.client.getTransaction).not.toHaveBeenCalled()
    expect(h.client.getTransactionReceipt).toHaveBeenCalledWith({hash: spender})
  })

  it.each<[string, (w: Awaited<ReturnType<typeof aged>>, log: ReturnType<typeof executed>) => void]>([
    ['a transaction that failed', ({h}, log) => { h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'reverted', logs: [log], gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: 15n, blockHash: hash('c1')})) }],
    ['a receipt without the forwarder\'s log of this nonce', ({h}) => { h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [executed(account.address, 1n, true)], gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: 15n, blockHash: hash('c1')})) }],
    ['a receipt whose log is another signer\'s', ({h}) => { h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [executed(other.address, 0n, true)], gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: 15n, blockHash: hash('c1')})) }],
    ['a receipt whose log is another contract\'s', ({h}, log) => { h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [{...log, address: address('ee')}], gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: 15n, blockHash: hash('c1')})) }],
    ['a receipt without a block number', ({h}, log) => { h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [log], gasUsed: 1n, effectiveGasPrice: 1n, blockHash: hash('c1')})) }],
    ['a receipt without a block hash', ({h}, log) => { h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [log], gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: 15n})) }],
    ['a block newer than the one read', ({h}, log) => { h.state.canonical.set(21n, hash('c1')); h.client.getTransactionReceipt.mockImplementation(async () => ({status: 'success', logs: [log], gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: 21n, blockHash: hash('c1')})) }],
    ['a block that is not the chain\'s block at its height', ({h}) => { h.state.canonical.set(15n, hash('c2')) }],
    ['a block whose own time is not past the deadline', w => { const timeOf = w.h.state.timeOf!; w.h.state.timeOf = number => number === 15n ? BigInt(w.deadline) : timeOf(number) }],
  ])('does not read %s as superseded: the outcome stays unknown', async (_what, change) => {
    const w = await aged(12n, 20n)
    change(w, w.logged(15n, hash('5e')))
    const error = await reconcileRelayAttempt(w.h.chain, w.attempt).catch((e: unknown) => e) as RelayOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayOutcomeUnknownError)
    expect(error.message).toContain(UNKNOWN)
  })

  it('never reads a log that was not found as "never ran": a node that returns no logs leaves the record unknown, and nothing is signed', async () => {
    // The request executed in block 12; the node answers every log query with nothing.
    for (const head of [20n, 10_010n, 10_011n, 10_013n]) {
      const {h, attempt} = await aged(12n, head)
      const read = await reconcileRelayAttempt(h.chain, attempt).then(result => result, (e: unknown) => e)
      // Every block up to the bound was read and shows nothing: unknown. Blocks beyond it were not read: unresolvable.
      if (head <= 10_010n) expect((read as Error).message).toContain(UNKNOWN)
      else expect(read).toEqual({expired: false, unresolvable: true})
      const offered = h.submitter({resumeAttempt: async () => attempt})
      await expect(offered.submit(target, '0x12345678')).rejects.toMatchObject({name: 'RelayOutcomeUnknownError', attempt})
      expect(offered.pendingAttempt()).toEqual(attempt)
      expect(h.sign).not.toHaveBeenCalled()
      expect(h.posts).toHaveLength(0)
    }
  })

  it('searches the blocks after the deadline up to 10000 blocks past the start block, in requests of 2000, and no further', async () => {
    const reached = await aged(12n, 10_020n), spender = hash('5e')
    reached.logged(10_010n, spender)
    expect(await reconcileRelayAttempt(reached.h.chain, reached.attempt)).toEqual({expired: false, superseded: {txHash: spender}})
    expect(reached.queries).toEqual([[10n, 12n], [13n, 2_012n], [2_013n, 4_012n], [4_013n, 6_012n], [6_013n, 8_012n], [8_013n, 10_010n]])
    const beyond = await aged(12n, 10_020n)
    beyond.logged(10_011n, spender)
    expect(await reconcileRelayAttempt(beyond.h.chain, beyond.attempt)).toEqual({expired: false, unresolvable: true})
    expect(Math.max(...beyond.queries.map(([, to]) => Number(to)))).toBe(10_010)
  })

  it('searches a lifetime of up to 10000 blocks and reports a longer one as unresolvable without a log query', async () => {
    // Its last block is exactly 10000 blocks after its first: searched, and the execution there is found.
    const widest = await aged(10_010n, 10_011n)
    widest.logged(10_010n)
    widest.h.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 0n, input: single(widest.attempt.request)}))
    expect(await reconcileRelayAttempt(widest.h.chain, widest.attempt)).toMatchObject({receipt: {txHash, blockNumber: '10010'}})
    expect(widest.queries).toEqual([[10n, 2_009n], [2_010n, 4_009n], [4_010n, 6_009n], [6_010n, 8_009n], [8_010n, 10_009n], [10_010n, 10_010n]])
    const longer = await aged(10_011n, 10_012n)
    longer.logged(10_011n)
    expect(await reconcileRelayAttempt(longer.h.chain, longer.attempt)).toEqual({expired: false, unresolvable: true})
    expect(longer.queries).toEqual([])
  })

  it('finds the last block of the lifetime by block time alone, wherever it lies between the start block and the block read', async () => {
    for (const [end, head] of [[10n, 11n], [10n, 500n], [11n, 12n], [57n, 500n], [498n, 500n], [499n, 500n]] as [bigint, bigint][]) {
      const w = await aged(end, head)
      await reconcileRelayAttempt(w.h.chain, w.attempt).catch(() => {})
      expect(w.queries[0]).toEqual([10n, end])
      // A halving search: a handful of block reads, not one for each block.
      expect(w.h.client.getBlock.mock.calls.filter(([q]) => q.blockNumber !== undefined).length).toBeLessThanOrEqual(10)
    }
    // Not one block of the lifetime: the start block's own time is already past the deadline.
    const none = await aged(9n, 20n)
    none.logged(10n, hash('5e'))
    expect(await reconcileRelayAttempt(none.h.chain, none.attempt)).toEqual({expired: false, superseded: {txHash: hash('5e')}})
    expect(none.queries).toEqual([[10n, 20n]])
  })

  it('leaves the reading as it was while the block read is still inside the lifetime, at every finality', async () => {
    for (const finality of ['latest', 'safe', 'finalized'] as const) {
      const {h, attempt, queries, logged} = await aged(20n, 20n)
      h.state.tagged[finality] = h.state.latest
      logged(14n)
      h.client.getTransaction.mockImplementation(async () => ({to: forwarder, value: 0n, input: single(attempt.request)}))
      expect(await reconcileRelayAttempt(h.chain, attempt, 30_000, {finality})).toMatchObject({receipt: {txHash, blockNumber: '14', finality}})
      // From the start block to the block read, and no block time is asked for.
      expect(queries).toEqual([[10n, 20n]])
      expect(h.client.getBlock.mock.calls.filter(([q]) => q.blockNumber !== undefined && q.blockNumber !== 14n)).toEqual([])
    }
  })
})

describe('the lanes of the forwarded submitters', () => {
  it('give each signer one turn at a time and keep a lane only while it is used or fenced', async () => {
    const order: string[] = []
    const turn = (key: string, name: string, ms: number, fail = false) => inRelayLane<{id: string}, string>(key, async lane => {
      order.push(`${name} starts`)
      await new Promise(resolve => { setTimeout(resolve, ms) })
      order.push(`${name} ends`)
      if (fail) throw new Error(`${name} failed`)
      if (name === 'c') lane.fence = {id: 'kept'}
      return name
    })
    const all = Promise.allSettled([turn('one', 'a', 30, true), turn('one', 'b', 1), turn('two', 'x', 5), turn('one', 'c', 1)])
    expect(relayLaneCount()).toBe(2)
    expect((await all).map(s => s.status === 'fulfilled' ? s.value : (s.reason as Error).message)).toEqual(['a failed', 'b', 'x', 'c'])
    // Lane `one` ran a, b, c in the order they asked, a failure included; lane `two` did not wait for it.
    expect(order.filter(o => !o.startsWith('x'))).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends'])
    expect(order.indexOf('x ends')).toBeLessThan(order.indexOf('a ends'))
    // `two` is idle and unfenced: gone. `one` holds a fence: kept, until that very fence is lifted.
    expect(relayLaneCount()).toBe(1)
    const fence = relayLaneFence<{id: string}>('one')!
    expect(fence).toEqual({id: 'kept'})
    liftRelayLaneFence('one', {id: 'kept'})
    expect(relayLaneFence('one')).toBe(fence)
    liftRelayLaneFence('two', fence)
    expect(relayLaneCount()).toBe(1)
    liftRelayLaneFence('one', fence)
    expect(relayLaneFence('one')).toBeUndefined()
    expect(relayLaneCount()).toBe(0)
    // A fence lifted inside a turn keeps the lane for the turns that still wait, and drops it after the last.
    const waits = inRelayLane<{id: string}, void>('three', async lane => { lane.fence = {id: 'f'}; liftRelayLaneFence('three', lane.fence); expect(relayLaneCount()).toBe(1) })
    const last = inRelayLane<{id: string}, number>('three', async () => relayLaneCount())
    await waits
    expect(await last).toBe(1)
    expect(relayLaneCount()).toBe(0)
  })
})
