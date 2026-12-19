// A chain and a relayer for specs that run the REAL relay parts end to end: the write client, both
// relay submitters, the relay session and the permit helper.
//
// Only the edges are the test's: a public client that keeps a token, a forwarder and the contracts
// behind it faithfully enough to refuse what the contracts refuse, and a relayer that verifies every
// signature it is given the way the network's does before it executes. A spec routes viem's
// `createPublicClient` to `holder.client` and mocks `authenticateApprovedService`:
//
//   const holder = vi.hoisted(() => ({client: undefined as unknown}))
//   vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
//   vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<...>(), authenticateApprovedService: vi.fn()}))
import {vi, type Mock, type MockInstance} from 'vitest'
import {createWalletClient, decodeFunctionData, defineChain, domainSeparator, encodeAbiParameters, encodeEventTopics, encodeFunctionData, hashTypedData, http, keccak256, recoverAddress, sha256,
  type Account, type Address, type Chain, type Hex, type Transport, type WalletClient} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import {createTasraWriteClient, type RelayConfig, type TasraWriteClient} from '../../src/chain/write.js'
import {authenticateApprovedService} from '../../src/chain/serviceIdentity.js'
import {relayForwarderAbi, type RelayAttempt, type RelayHttpResponse, type RelayTransport} from '../../src/chain/registeredRelay.js'
import {relayEnvelopeDigest, relayRawRequestId, type RelayRawAttempt} from '../../src/chain/relayRaw.js'
import {erc20PermitAbi, TASRA_TOKEN_PERMIT_DOMAIN, type RelayPermitRecord} from '../../src/chain/relayPermit.js'
import type {RelayStore} from '../../src/chain/relayOperation.js'
import {nameWrites, sameCall} from './namedWrites.js'
import {createRelaySession, relaySessionDigest, type RelaySession} from '../../src/chain/relaySession.js'
import type {RelayVoucher, RelayVoucherIntent} from '../../src/chain/relayVoucher.js'
import {settlementAbi} from '../../src/chain/abis/settlement.js'
import {bondingCurveAbi} from '../../src/chain/abis/bondingCurve.js'
import {tasraTokenAbi} from '../../src/chain/abis/index.js'
import {sessionKeyThumbprint, type SessionKeyJwk} from '../../src/committee/session-grant.js'
import {requestHash} from '../../src/oid4vp/binding.js'
import {bytesToHex, hexToBytes} from '../../src/crypto/hex.js'

export const address = (byte: string) => `0x${byte.repeat(20)}` as Address
export const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
export const CHAIN_ID = 31337
export const FORWARDER = address('11'), SETTLEMENT = address('22'), TOKEN = address('44'), CURVE = address('55'), REGISTRY = address('66')
/** The forwarder a deployment moves to, with nonces of its own; a write client uses it when `forwarder` says so. */
export const NEXT_FORWARDER = address('12')
export const SLOT = hash('a0'), SPONSOR_SLOT = hash('77')
export const owner = privateKeyToAccount(hash('01'))
export const chainDef = defineChain({id: CHAIN_ID, name: 'fixture', nativeCurrency: {name: 'ETH', symbol: 'ETH', decimals: 18}, rpcUrls: {default: {http: ['http://localhost:1']}}})
export const approvals = [{chainId: CHAIN_ID, registry: REGISTRY, serviceId: hash('02'), owner: REGISTRY, serviceType: 0, revision: 1n, manifestHash: hash('03')}] as const
export const lower = (value: string) => value.toLowerCase()
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
const permitTypes = {Permit: [{name: 'owner', type: 'address'}, {name: 'spender', type: 'address'}, {name: 'value', type: 'uint256'}, {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint256'}]} as const
const forwardTypes = {ForwardRequest: [{name: 'from', type: 'address'}, {name: 'to', type: 'address'}, {name: 'value', type: 'uint256'}, {name: 'gas', type: 'uint256'},
  {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint48'}, {name: 'data', type: 'bytes'}]} as const
const tokenDomain = {...TASRA_TOKEN_PERMIT_DOMAIN, chainId: CHAIN_ID, verifyingContract: TOKEN}
const forwarderDomain = (at: Address) => ({name: 'KeykeeperForwarder', version: '1', chainId: CHAIN_ID, verifyingContract: at})
const blockHash = (number: bigint) => keccak256(`0x${number.toString(16).padStart(64, '0')}`)

type Tx = {to: Address; value: bigint; input: Hex}
type Log = {address: Address; transactionHash: Hex; blockNumber: bigint; data: Hex; topics: Hex[]; args: Record<string, unknown>}
type Forward = RelayAttempt['request']
/** A contract read the world does not answer itself; return undefined to refuse it. */
type Read = (call: {address: Address; functionName: string; args?: readonly unknown[]}) => unknown

export interface RelayWorldClientOptions {
  /** Relay budget of one submission in milliseconds; 5000 when omitted. */
  timeoutMs?: number
  /** `false`: no relay at all, the wallet sends. `'forward'`: forwarded calls only, the wallet approves itself. Default: forwarded calls and relayed permits. */
  relay?: false | 'forward'
  /** A relay session shared with another client; a new one when omitted. */
  session?: RelaySession
  /** The forwarder its requests are signed for; `FORWARDER` when omitted. */
  forwarder?: Address
  /** A store of its own, in place of the world's one durable store. */
  store?: RelayStore
}

/** What `client()` hands a test: the write client, its wallet with every way of signing or sending watched, and the relay configuration it was made with. */
export interface RelayWorldClient {
  writer: TasraWriteClient
  wallet: WalletClient<Transport, Chain, Account>
  writeContract: MockInstance
  sendTransaction: MockInstance
  signTypedData: MockInstance
  signMessage: MockInstance
  /** The holder's presentation for the relay session. */
  authorize: Mock<(context: {sessionDigest: Hex}) => Promise<RelayVoucher>>
  session: RelaySession
  relay: RelayConfig
}

/** One world per test: call it in `beforeEach` with the holder `createPublicClient` is routed to. */
export function createRelayWorld(holder: {client: unknown}) {
  const chain = {head: 100n, forwarderNonce: 0n, nextForwarderNonce: 0n, permitNonce: 7n, allowance: new Map<string, bigint>(), tsra: 10_000n, credit: 0n, redeemed: 0n,
    /** Seconds added to the wall clock for every block time. */
    ahead: 0,
    txs: new Map<Hex, Tx>(), receipts: new Map<Hex, {status: string; logs: Log[]; gasUsed: bigint; effectiveGasPrice: bigint; blockNumber: bigint; blockHash: Hex}>(),
    approvals: [] as Log[], executions: [] as Log[],
    /** When set, a permit is mined in a transaction to this contract instead of to the token: someone else carried it. */
    permitVia: undefined as Address | undefined,
    /** What a forwarded call to the registry does; it throws to revert. Accepts everything when unset. */
    registry: undefined as ((from: Address, data: Hex) => void) | undefined,
    /** Reads beyond the token and the forwarder. */
    reads: undefined as Read | undefined,
    /** A node that answers every log query with nothing, whatever the range holds. */
    logsLost: false,
    /** Every log query the node was asked, in order. */
    logQueries: [] as {address: Address; fromBlock?: bigint; toBlock?: bigint}[]}
  // The time of every block that was mined. Time passes in blocks: a block keeps the time it was mined at.
  const minedAt = new Map<bigint, number>()
  const relayer = {posts: [] as {url: string; body: Record<string, unknown>}[], status: new Map<string, {tx?: Hex; failed?: string}>(),
    /** Refuse every signed request before it is journalled, with this reason. */
    refuse: undefined as string | undefined,
    /** Accept raw requests and do not execute them. */
    holdRaw: false,
    /** Accept forwarded requests and do not execute them. */
    holdForward: false,
    held: {raw: [] as RelayRawAttempt['request'][], forward: [] as Forward[]}}
  const stored = {
    /** The application's durable store, by key. It outlives every "process": `forgetRelayLanes()` forgets the process and not this. */
    records: new Map<string, unknown>(),
    /** Every signed request saved in it, in order, and how the relayer's view compares. */
    forward: [] as RelayAttempt[], permits: [] as RelayPermitRecord[], order: [] as string[]}
  /** The one store of the world: it keeps JSON, as a database does, and returns a copy. */
  const store: RelayStore = {
    load: async key => { const found = stored.records.get(key); return found === undefined ? undefined : structuredClone(found) },
    claim: async key => !stored.records.has(key) && !!stored.records.set(key, {claimed: true}),
    save: async (key, value) => {
      const record = JSON.parse(JSON.stringify(value)) as {kind?: string; attempt?: RelayAttempt; permit?: unknown}
      stored.records.set(key, record)
      if (record.kind === 'call' && !stored.forward.some(a => a.id === record.attempt!.id)) stored.forward.push(record.attempt!)
      if (record.permit !== undefined) stored.permits.push(record as unknown as RelayPermitRecord)
    },
  }
  const seconds = () => Math.floor(Date.now() / 1000) + chain.ahead
  /** The head. A head that was mined a minute or more ago is followed by an empty block at the present time: a chain does not stand still while time passes. */
  const tip = (): bigint => {
    const at = minedAt.get(chain.head)
    if (at !== undefined && seconds() - at >= 60) { chain.head += 1n; minedAt.set(chain.head, seconds()) }
    return chain.head
  }
  /** A mined block keeps its time. A block a test skipped over came just before the next mined one; past the last mined block the time is the present. */
  const timeOf = (block: bigint): number => {
    for (const [mined, at] of minedAt) if (mined >= block) return at
    return seconds()
  }

  function mine(to: Address, input: Hex, logs: (tx: Hex, block: bigint) => Log[]): Hex {
    chain.head = tip() + 1n
    minedAt.set(chain.head, seconds())
    const tx = keccak256(`0x${chain.head.toString(16).padStart(8, '0')}${input.slice(2)}`)
    chain.txs.set(tx, {to, value: 0n, input})
    chain.receipts.set(tx, {status: 'success', logs: logs(tx, chain.head), gasUsed: 90_000n, effectiveGasPrice: 2n, blockNumber: chain.head, blockHash: blockHash(chain.head)})
    return tx
  }
  const approved = (to: Address, input: Hex, spender: Address, value: bigint): Hex => {
    chain.allowance.set(lower(spender), value)
    return mine(to, input, (tx, block) => {
      const log: Log = {address: TOKEN, transactionHash: tx, blockNumber: block, data: '0x', topics: [], args: {owner: owner.address, spender, value}}
      chain.approvals.push(log)
      return [log]
    })
  }

  /** The token, as `TasraToken` behaves: a permit must be signed by its owner for the owner's CURRENT nonce and not be past its deadline. */
  async function permit(data: Hex): Promise<Hex> {
    const call = decodeFunctionData({abi: erc20PermitAbi, data})
    if (call.functionName !== 'permit') throw new Error('not a permit')
    const [permitOwner, spender, value, deadline, v, r, s] = call.args
    if (deadline < BigInt(seconds())) throw new Error('ERC2612ExpiredSignature')
    const signer = await recoverAddress({hash: hashTypedData({domain: tokenDomain, types: permitTypes, primaryType: 'Permit', message: {owner: permitOwner, spender, value, nonce: chain.permitNonce, deadline}}),
      signature: `0x${r.slice(2)}${s.slice(2)}${v.toString(16)}`})
    if (lower(signer) !== lower(permitOwner)) throw new Error('ERC2612InvalidSigner')
    chain.permitNonce += 1n
    return approved(chain.permitVia ?? TOKEN, chain.permitVia ? '0x12345678' : data, spender, value)
  }

  const pull = (spender: Address, amount: bigint) => {
    const allowance = chain.allowance.get(lower(spender)) ?? 0n
    if (allowance < amount) throw new Error('ERC20InsufficientAllowance')
    chain.allowance.set(lower(spender), allowance - amount)
    chain.tsra -= amount
  }
  /** The contracts behind the forwarder: the target pulls from `from`'s allowance. */
  function call(from: Address, to: Address, data: Hex): void {
    if (lower(to) === lower(SETTLEMENT)) {
      const decoded = decodeFunctionData({abi: settlementAbi, data})
      if (decoded.functionName !== 'fund') throw new Error(`unexpected settlement call ${decoded.functionName}`)
      pull(SETTLEMENT, decoded.args[1])
      chain.credit += decoded.args[1]
    } else if (lower(to) === lower(CURVE)) {
      const decoded = decodeFunctionData({abi: bondingCurveAbi, data})
      if (decoded.functionName !== 'redeem') throw new Error(`unexpected curve call ${decoded.functionName}`)
      pull(CURVE, decoded.args[0])
      chain.redeemed += decoded.args[0]
    } else if (lower(to) === lower(REGISTRY)) chain.registry?.(from, data)
    else throw new Error(`unexpected target ${to}`)
  }

  /** Which forwarder a request was signed for: the request does not say it, its signature does. */
  const digestAt = (at: Address, r: Forward, nonce: bigint) => hashTypedData({domain: forwarderDomain(at), types: forwardTypes, primaryType: 'ForwardRequest',
    message: {from: r.from, to: r.to, value: 0n, gas: BigInt(r.gas), nonce, deadline: r.deadline, data: r.data}})
  const forwarderOf = async (r: Forward): Promise<Address> =>
    lower(await recoverAddress({hash: digestAt(NEXT_FORWARDER, r, BigInt(r.nonce)), signature: r.signature})) === lower(r.from) ? NEXT_FORWARDER : FORWARDER
  /** The forwarder: a request must be signed by `from` for its CURRENT nonce and not be past its deadline; `execute` reverts as a whole. */
  async function execute(request: Forward): Promise<Hex> {
    const at = await forwarderOf(request), counter = at === FORWARDER ? 'forwarderNonce' : 'nextForwarderNonce'
    const message = {from: request.from, to: request.to, value: 0n, gas: BigInt(request.gas), nonce: chain[counter], deadline: request.deadline, data: request.data}
    if (BigInt(request.deadline) < BigInt(seconds())) throw new Error('ERC2771ForwarderExpiredRequest')
    if (lower(await recoverAddress({hash: digestAt(at, request, chain[counter]), signature: request.signature})) !== lower(request.from)) throw new Error('ERC2771ForwarderInvalidSigner')
    call(request.from, request.to, request.data)
    const nonce = chain[counter]
    chain[counter] += 1n
    return mine(at, encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [{...message, signature: request.signature}]}), (tx, block) => {
      const log: Log = {address: at, transactionHash: tx, blockNumber: block, data: encodeAbiParameters([{type: 'uint256'}, {type: 'bool'}], [nonce, true]),
        topics: encodeEventTopics({abi: relayForwarderAbi, eventName: 'ExecutedForwardRequest', args: {signer: request.from}}) as Hex[], args: {signer: request.from, nonce, success: true}}
      chain.executions.push(log)
      return [log]
    })
  }

  const forwardId = async (r: Forward) => digestAt(await forwarderOf(r), r, BigInt(r.nonce))
  const rawId = (r: RelayRawAttempt['request']) => relayRawRequestId(r.signer, relayEnvelopeDigest(CHAIN_ID, r.to, r.data, r.deadline, r.nonce))
  /** Execute a journalled request and keep what became of it: a transaction, or the reason it failed. */
  const settle = async (id: string, run: () => Promise<Hex>): Promise<void> => {
    try { relayer.status.set(id, {tx: await run()}) } catch (e) { relayer.status.set(id, {failed: e instanceof Error ? e.message : String(e)}) }
  }
  /** Execute everything the relayer held, in the order it arrived. */
  async function release(): Promise<void> {
    relayer.holdRaw = false
    relayer.holdForward = false
    for (const r of relayer.held.raw.splice(0)) await settle(rawId(r), () => permit(r.data))
    for (const r of relayer.held.forward.splice(0)) await settle(await forwardId(r), () => execute(r))
  }

  const digestFor = (key: SessionKeyJwk) => bytesToHex(relaySessionDigest(CHAIN_ID, hexToBytes(SPONSOR_SLOT), sessionKeyThumbprint(key))) as Hex
  function intentFor(digest: Hex): RelayVoucherIntent {
    const now = Math.floor(Date.now() / 1000)
    return {operation: {chain_id: CHAIN_ID, slot_id: SPONSOR_SLOT, action: 'relay', payload_digest: sha256(digest), description: 'Sponsor this relay session', exp: now + 300}, operation_sig: `0x${'aa'.repeat(65)}`,
      delegation: {chain_id: CHAIN_ID, slot_ids: [SPONSOR_SLOT], actions: ['relay'], delegate: owner.address, nonce: 1, exp: now + 400, signature: `0x${'bb'.repeat(65)}`},
      message_hex: digest, sponsorship_slot: SPONSOR_SLOT} as RelayVoucherIntent
  }
  function voucherFor(digest: Hex): RelayVoucher {
    const now = Math.floor(Date.now() / 1000)
    return {compound_token: {token_type: 'JWT', seed: hash('01'), epoch: 1, slot_id: SPONSOR_SLOT, vp_hash: hash('02'), holder_hash: hash('03'), rule_hash: hash('04'),
      request_hash: bytesToHex(requestHash(CHAIN_ID, hexToBytes(SPONSOR_SLOT), 'relay', hexToBytes(sha256(digest)))), binding: 'holder_key', verifier_indexes: [0], iat: now, exp: now + 300,
      signatures: [{verifier_index: 0, signature: `0x${'ab'.repeat(64)}`}]}, verifier_proofs: [{verifier_index: 0, operator: owner.address, pubkey: hash('05'), proof: []}]}
  }

  /** A relayer that checks what the network's checks before it spends gas, then executes at once unless told to hold. */
  const transport: RelayTransport = {
    request: vi.fn(),
    relayRequest: async (url, options) => (await transport.relayExchange!(url, options)).body,
    relayExchange: async (url, {body}): Promise<RelayHttpResponse> => {
      if (!body) {
        const id = url.slice(url.lastIndexOf('/') + 1), status = relayer.status.get(id)
        // A request the relayer journalled and has not executed yet is queued; one it never saw is unknown.
        return {status: 200, body: encode(status?.tx ? {id, state: 'mined', tx_hash: status.tx} : status?.failed !== undefined ? {id, state: 'failed', reason: status.failed} : {id, state: status ? 'queued' : 'unknown'})}
      }
      const sent = decode(body)
      relayer.posts.push({url, body: sent})
      if (url.endsWith('/v1/relay/voucher-session-intent')) return {status: 200, body: encode(intentFor(digestFor(sent.session_key as SessionKeyJwk)))}
      if (relayer.refuse !== undefined) return {status: 422, body: encode({id: '', state: 'rejected', reason: relayer.refuse})}
      // A voucher-class call without a voucher and this request's own session proof is refused before anything is journalled.
      if (!sent.voucher || !sent.voucher_session) return {status: 422, body: encode({id: '', state: 'rejected', reason: 'voucher required'})}
      if (url.endsWith('/v1/relay/raw')) {
        const r = sent as unknown as RelayRawAttempt['request']
        const digest = relayEnvelopeDigest(CHAIN_ID, r.to, r.data, r.deadline, r.nonce)
        if (lower(await recoverAddress({hash: digest, signature: r.signature})) !== lower(r.signer) || r.deadline < Math.floor(Date.now() / 1000)) return {status: 422, body: encode({id: '', state: 'rejected', reason: 'bad envelope'})}
        const id = relayRawRequestId(r.signer, digest)
        // The record must already be durable when the relayer first sees the request.
        stored.order.push(stored.permits.some(record => record.attempt.id === id) ? 'raw request arrived after it was stored' : 'raw request arrived BEFORE it was stored')
        // A request the relayer already journalled is the same request: it is not journalled or executed a second time.
        if (relayer.status.has(id)) return {status: 202, body: encode({id, state: 'queued'})}
        if (relayer.holdRaw) { relayer.held.raw.push(r); relayer.status.set(id, {}) }
        else await settle(id, () => permit(r.data))
        return {status: 202, body: encode({id, state: 'queued'})}
      }
      if (url.endsWith('/v1/relay/forward')) {
        const r = sent as unknown as Forward
        const id = await forwardId(r)
        stored.order.push(stored.forward.some(a => a.id === id) ? 'forward request arrived after it was stored' : 'forward request arrived BEFORE it was stored')
        if (relayer.status.has(id)) return {status: 202, body: encode({id, state: 'queued'})}
        if (relayer.holdForward) { relayer.held.forward.push(r); relayer.status.set(id, {}) }
        else await settle(id, () => execute(r))
        return {status: 202, body: encode({id, state: 'queued'})}
      }
      throw new Error(`unexpected relayer route ${url}`)
    },
  }

  /** A new wallet, relay session and write client for the one owner: what a restart, a second tab or the next application call makes. */
  function client(options: RelayWorldClientOptions = {}): RelayWorldClient {
    const wallet = createWalletClient({account: owner, chain: chainDef, transport: http('http://localhost:1')})
    // Without a relay (or for the approve a forward-only relay leaves to it) the wallet sends: the same contracts answer, a moment later.
    const direct = async (sent: {address: Address; functionName: string; args?: readonly unknown[]}): Promise<Hex> => {
      await new Promise(resolve => setTimeout(resolve, 1))
      const data = encodeFunctionData({abi: lower(sent.address) === lower(TOKEN) ? tasraTokenAbi : lower(sent.address) === lower(SETTLEMENT) ? settlementAbi : bondingCurveAbi,
        functionName: sent.functionName, args: sent.args} as Parameters<typeof encodeFunctionData>[0])
      if (lower(sent.address) === lower(TOKEN)) {
        if (sent.functionName !== 'approve') throw new Error(`unexpected token call ${sent.functionName}`)
        return approved(TOKEN, data, sent.args![0] as Address, sent.args![1] as bigint)
      }
      call(owner.address, sent.address, data)
      return mine(sent.address, data, () => [])
    }
    const writeContract = vi.spyOn(wallet, 'writeContract')
    if (options.relay === undefined) writeContract.mockRejectedValue(new Error('The wallet was asked to SEND a transaction'))
    else writeContract.mockImplementation(direct as never)
    const sendTransaction = vi.spyOn(wallet, 'sendTransaction').mockRejectedValue(new Error('The wallet was asked to SEND a transaction'))
    const signTypedData = vi.spyOn(wallet, 'signTypedData'), signMessage = vi.spyOn(wallet, 'signMessage')
    const authorize = vi.fn(async ({sessionDigest}: {sessionDigest: Hex}) => voucherFor(sessionDigest))
    const session = options.session ?? createRelaySession({chainId: CHAIN_ID, slotId: SPONSOR_SLOT, authorize})
    const relay = {
      forwarder: options.forwarder ?? FORWARDER, transport, session, pollMs: 10, attemptMs: 1_000, timeoutMs: options.timeoutMs ?? 5_000, approvals,
      store: options.store ?? store,
      ...(options.relay === 'forward' ? {} : {raw: {}}),
    }
    const writer = createTasraWriteClient({
      rpcUrl: 'http://localhost:1', wallet: wallet as never, chainId: CHAIN_ID,
      addresses: {KeyRegistry: REGISTRY, ServiceRegistry: REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN, BondingCurve: CURVE},
      ...(options.relay === false ? {} : {relay}),
    })
    return {writer, wallet, writeContract, sendTransaction, signTypedData, signMessage, authorize, session, relay}
  }

  const inRange = (log: Log, q: {fromBlock?: bigint; toBlock?: bigint}) => (q.fromBlock === undefined || log.blockNumber >= q.fromBlock) && (q.toBlock === undefined || log.blockNumber <= q.toBlock)
  holder.client = {
    getChainId: async () => CHAIN_ID,
    getBlockNumber: async () => tip(),
    getBlock: async (q: {blockTag?: string; blockNumber?: bigint}) => { const number = q.blockNumber ?? tip(); return {number, timestamp: BigInt(timeOf(number)), hash: blockHash(number)} },
    estimateGas: async () => 100_000n,
    readContract: async (read: {address: Address; functionName: string; args?: readonly unknown[]}) => {
      const {address: at, functionName, args} = read
      if (lower(at) === lower(FORWARDER) && functionName === 'nonces') return chain.forwarderNonce
      if (lower(at) === lower(NEXT_FORWARDER) && functionName === 'nonces') return chain.nextForwarderNonce
      if (lower(at) === lower(TOKEN)) {
        if (functionName === 'nonces') return chain.permitNonce
        if (functionName === 'allowance') return chain.allowance.get(lower(args![1] as string)) ?? 0n
        if (functionName === 'DOMAIN_SEPARATOR') return domainSeparator({domain: tokenDomain})
        if (functionName === 'balanceOf') return chain.tsra
      }
      // Every contract of the deployment trusts its forwarder, and the one it moves to.
      if (functionName === 'isTrustedForwarder') return [FORWARDER, NEXT_FORWARDER].map(lower).includes(lower(args![0] as string))
      const other = chain.reads?.(read)
      if (other !== undefined) return other
      throw new Error(`Unexpected read ${functionName} at ${at}`)
    },
    getTransaction: async ({hash: tx}: {hash: Hex}) => { const found = chain.txs.get(tx); if (!found) throw new Error('transaction not found'); return found },
    getTransactionReceipt: async ({hash: tx}: {hash: Hex}) => { const found = chain.receipts.get(tx); if (!found) throw new Error('receipt not found'); return found },
    getLogs: async (q: {address: Address; args?: {spender?: Address}; fromBlock?: bigint; toBlock?: bigint}) => {
      chain.logQueries.push({address: q.address, fromBlock: q.fromBlock, toBlock: q.toBlock})
      if (chain.logsLost) return []
      return lower(q.address) === lower(TOKEN)
        ? chain.approvals.filter(log => inRange(log, q) && lower(log.args.spender as string) === lower(q.args!.spender!))
        : chain.executions.filter(log => inRange(log, q) && lower(log.address) === lower(q.address))
    },
  }
  vi.mocked(authenticateApprovedService).mockReset()
  vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => ({record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-forward', 'relay-raw']}} as Awaited<ReturnType<typeof authenticateApprovedService>>))

  const posted = (route: string) => relayer.posts.filter(p => p.url.endsWith(route)).map(p => p.body)
  /** The owner's permit nonce a relayed permit was signed for, found by recovery. */
  const permitNonceOf = async (data: Hex): Promise<bigint> => {
    const decoded = decodeFunctionData({abi: erc20PermitAbi, data})
    const [permitOwner, spender, value, deadline, v, r, s] = decoded.args as readonly [Address, Address, bigint, bigint, number, Hex, Hex]
    for (let nonce = 0n; nonce < 20n; nonce++) {
      const signer = await recoverAddress({hash: hashTypedData({domain: tokenDomain, types: permitTypes, primaryType: 'Permit', message: {owner: permitOwner, spender, value, nonce, deadline}}), signature: `0x${r.slice(2)}${s.slice(2)}${v.toString(16)}`})
      if (lower(signer) === lower(permitOwner)) return nonce
    }
    throw new Error('no nonce recovers the owner')
  }
  /** A write client for specs in which the same call made again is a retry: it names each call after itself. */
  const retrying = (options: RelayWorldClientOptions = {}) => { const made = client(options); return {...made, writer: nameWrites(made.writer, sameCall)} }
  return {chain, relayer, stored, store, transport, retrying, client, posted, release, permitNonceOf, execute, permit}
}
export type RelayWorld = ReturnType<typeof createRelayWorld>
