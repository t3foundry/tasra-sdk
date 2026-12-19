// The reading of a forwarder transaction against a MODEL of OpenZeppelin's
// ERC2771Forwarder (execute, executeBatch atomic or not, nested calls from inside a target, the
// revert of a frame dropping its logs and nonces). Random transactions are built, the model says
// which request of the signer ran at each nonce, and `reconcileRelayAttempt` must never contradict it.
import {beforeAll, describe, expect, it, vi} from 'vitest'
import {encodeAbiParameters, encodeEventTopics, encodeFunctionData, hashTypedData, parseAbi, type Address, type Hex} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import type {TasraChainClient} from '../../src/chain/client.js'
import {reconcileRelayAttempt, relayForwarderAbi, type RelayAttempt} from '../../src/chain/registeredRelay.js'

// The pool of signatures is finite: remember each recovery (same inputs, same answer).
vi.mock('viem', async original => {
  const real = await original<typeof import('viem')>()
  const seen = new Map<string, Promise<Address>>()
  return {...real, recoverAddress: (q: {hash: Hex; signature: Hex}) => {
    const key = `${q.hash}|${q.signature}`
    let found = seen.get(key)
    if (!found) { found = real.recoverAddress(q); found.catch(() => {}); seen.set(key, found) }
    return found
  }}
})

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const FORWARDER = address('11'), REGISTRY = address('d0'), CHAIN = 31337, TX = hash('33'), BLOCK = {number: 12n, hash: hash('b1')}, NOW = 1_000n
const A = privateKeyToAccount(hash('01')), B = privateKeyToAccount(hash('02'))
const domain = {name: 'KeykeeperForwarder', version: '1', chainId: CHAIN, verifyingContract: FORWARDER}
const types = {ForwardRequest: [{name: 'from', type: 'address'}, {name: 'to', type: 'address'}, {name: 'value', type: 'uint256'}, {name: 'gas', type: 'uint256'},
  {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint48'}, {name: 'data', type: 'bytes'}]} as const
const batchAbi = parseAbi(['function executeBatch((address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature)[] requests, address refundReceiver) payable'])
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

/** One signed request of the pool. `valid`: the forwarder's ECDSA check accepts the signature for `from` at `nonce`. */
type Req = {id: number; from: Address; to: Address; gas: bigint; nonce: bigint; deadline: number; data: Hex; signature: Hex; digest: Hex; valid: boolean}
type Action = {kind: 'execute'; req: Req} | {kind: 'batch'; reqs: Req[]; atomic: boolean}
type Target = {trusted: boolean; succeeds: boolean; script: Action[]}
type ModelLog = {signer: Address; nonce: bigint; success: boolean; digest: Hex}

const TARGETS = ['a0', 'a1', 'a2', 'a3'].map(address)
const pool: Req[] = []

beforeAll(async () => {
  let id = 0
  const sign = async (signer: typeof A, to: Address, nonce: bigint, deadline: number, data: Hex): Promise<Req> => {
    const message = {from: signer.address, to, value: 0n, gas: 50_000n, nonce, deadline, data}
    const signature = await signer.signTypedData({domain, types, primaryType: 'ForwardRequest', message})
    return {id: id++, from: signer.address, to, gas: 50_000n, nonce, deadline, data, signature, digest: hashTypedData({domain, types, primaryType: 'ForwardRequest', message}), valid: true}
  }
  for (const signer of [A, B]) {
    for (let nonce = 0n; nonce < 3n; nonce++) {
      // Three live requests at every nonce, to different targets, and an expired one.
      for (let k = 0; k < 3; k++) pool.push(await sign(signer, TARGETS[(Number(nonce) + k) % 4]!, nonce, 2_000, `0x0${k + 1}`))
      pool.push(await sign(signer, TARGETS[(Number(nonce) + 3) % 4]!, nonce, 500, '0x04'))
    }
  }
  // The same request in the encoding the forwarder refuses (high s): it stands in a batch and never runs.
  for (const r of pool.filter((_, i) => i % 4 === 0)) {
    const s = SECP256K1_N - BigInt(`0x${r.signature.slice(66, 130)}`), v = parseInt(r.signature.slice(130), 16)
    pool.push({...r, id: id++, signature: `0x${r.signature.slice(2, 66)}${s.toString(16).padStart(64, '0')}${(v === 27 ? 28 : 27).toString(16)}`, valid: false})
  }
})

/** Deterministic random numbers, so a failure names its seed. */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return {next, int: (n: number) => Math.floor(next() * n), pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!, chance: (p: number) => next() < p}
}

class Revert extends Error {}

/** OpenZeppelin ERC2771Forwarder v5.1, as far as nonces, logs and reverts go. */
function forwarderModel(targets: Map<string, Target>, nonces: Map<string, bigint>) {
  let logs: ModelLog[] = []
  const snapshot = () => ({nonces: new Map(nonces), logs: logs.length})
  const restore = (s: ReturnType<typeof snapshot>) => { nonces.clear(); for (const [k, v] of s.nonces) nonces.set(k, v); logs = logs.slice(0, s.logs) }
  const target = (to: Address) => targets.get(to.toLowerCase())!
  const runnable = (r: Req) => target(r.to).trusted && BigInt(r.deadline) >= NOW && r.valid && r.nonce === nonces.get(r.from.toLowerCase())
  function inner(r: Req, requireValid: boolean, depth: number): boolean {
    if (!runnable(r)) { if (requireValid) throw new Revert(); return false }
    const current = nonces.get(r.from.toLowerCase())!
    nonces.set(r.from.toLowerCase(), current + 1n)
    const before = snapshot()
    let success = true
    // The call: what the target does with the forwarder is undone when the target reverts.
    try { call(r.to, depth + 1); if (!target(r.to).succeeds) throw new Revert() } catch { restore(before); success = false }
    logs.push({signer: r.from, nonce: current, success, digest: r.digest})
    return success
  }
  function execute(r: Req, depth: number): void {
    const before = snapshot()
    try { if (!inner(r, true, depth)) throw new Revert() } catch (e) { restore(before); throw e }
  }
  function executeBatch(reqs: Req[], atomic: boolean, depth: number): void {
    const before = snapshot()
    try { for (const r of reqs) inner(r, atomic, depth) } catch (e) { restore(before); throw e }
  }
  function call(to: Address, depth: number): void {
    if (depth > 4) return
    for (const action of target(to).script) {
      // A target catches a forwarder call that reverts and goes on.
      try { if (action.kind === 'execute') execute(action.req, depth); else executeBatch(action.reqs, action.atomic, depth) } catch { /* the nested call reverted */ }
    }
  }
  return {execute: (r: Req) => execute(r, 0), executeBatch: (reqs: Req[], atomic: boolean) => executeBatch(reqs, atomic, 0), logs: () => logs}
}

const wire = (r: Req) => ({from: r.from, to: r.to, value: 0n, gas: r.gas, deadline: r.deadline, data: r.data, signature: r.signature})

/** One random transaction to the forwarder, what the model says it did, and a chain that shows exactly that. */
function scenario(seed: number) {
  const r = rng(seed)
  const hosts = new Map<string, Target>()
  const nA = BigInt(r.int(2)), nB = 0n
  // Requests of the attempt's signer at its current nonce and the next are favoured: collisions at one nonce are what the rules are about.
  const near = pool.filter(q => q.from === A.address && (q.nonce === nA || q.nonce === nA + 1n)), ofB = pool.filter(q => q.from === B.address && q.nonce <= 1n)
  const any = () => { const x = r.next(); return x < 0.6 ? r.pick(near) : x < 0.9 ? r.pick(ofB) : r.pick(pool) }
  for (const t of TARGETS) {
    const script: Action[] = []
    if (r.chance(0.5)) for (let i = r.int(2) + 1; i > 0; i--) {
      script.push(r.chance(0.7) ? {kind: 'execute', req: any()} : {kind: 'batch', reqs: Array.from({length: r.int(3) + 1}, any), atomic: r.chance(0.3)})
    }
    hosts.set(t.toLowerCase(), {trusted: r.chance(0.75), succeeds: r.chance(0.85), script})
  }
  const nonces = new Map<string, bigint>([[A.address.toLowerCase(), nA], [B.address.toLowerCase(), nB]])
  const model = forwarderModel(hosts, nonces)
  const single = r.chance(0.15), atomic = r.chance(0.15)
  const entries = single ? [any()] : Array.from({length: r.int(5) + 1}, any)
  let reverted = false
  try { if (single) model.execute(entries[0]!); else model.executeBatch(entries, atomic) } catch { reverted = true }
  const logs = reverted ? [] : model.logs()
  const input = single ? encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [wire(entries[0]!)]})
    : encodeFunctionData({abi: batchAbi, functionName: 'executeBatch', args: [entries.map(wire), atomic ? address('00') : address('99')]})
  const receiptLogs = logs.map(l => ({address: FORWARDER, transactionHash: TX, data: encodeAbiParameters([{type: 'uint256'}, {type: 'bool'}], [l.nonce, l.success]),
    topics: encodeEventTopics({abi: relayForwarderAbi, eventName: 'ExecutedForwardRequest', args: {signer: l.signer}}), args: {signer: l.signer, nonce: l.nonce, success: l.success}}))
  const client = {
    getChainId: async () => CHAIN,
    getBlock: async (q: {blockNumber?: bigint}) => q.blockNumber !== undefined ? {number: q.blockNumber, timestamp: NOW, hash: BLOCK.hash} : {number: 20n, timestamp: NOW + 10n, hash: hash('a0')},
    readContract: async (q: {address: Address; functionName: string; args: readonly unknown[]}) => q.functionName === 'isTrustedForwarder'
      ? q.address === REGISTRY || hosts.get(q.address.toLowerCase())!.trusted : nonces.get((q.args[0] as string).toLowerCase()),
    getLogs: async (q: {args: {signer: Address}}) => receiptLogs.filter(l => l.args.signer.toLowerCase() === q.args.signer.toLowerCase()),
    getTransaction: async () => ({to: FORWARDER, value: 0n, input}),
    getTransactionReceipt: async () => ({status: reverted ? 'reverted' : 'success', logs: receiptLogs, gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: BLOCK.number, blockHash: BLOCK.hash}),
  }
  return {chain: {client, addresses: {KeyRegistry: REGISTRY}} as unknown as TasraChainClient, logs, entries, single, atomic, reverted, hosts}
}

const attemptOf = (q: Req): RelayAttempt => ({chainId: CHAIN, forwarder: FORWARDER, fromBlock: '10', id: q.digest,
  request: {from: q.from, to: q.to, value: '0', gas: Number(q.gas), nonce: Number(q.nonce), deadline: q.deadline, data: q.data, signature: q.signature, label: ''}})

describe('the forwarder reading against a model of ERC2771Forwarder', () => {
  it('never contradicts the model: executed, reverted and superseded only when the model says so', async () => {
    const wrong: string[] = []
    const tally = {scenarios: 0, verdicts: 0, executed: 0, reverted: 0, superseded: 0, unknown: 0, nested: 0}
    const first = Number(process.env.RELAY_MODEL_SEED ?? 1), count = Number(process.env.RELAY_MODEL_COUNT ?? 1500)
    for (let seed = first; seed < first + count; seed++) {
      const s = scenario(seed)
      tally.scenarios++
      if (s.logs.length > s.entries.length || s.logs.some(l => !s.entries.some(e => e.digest === l.digest))) tally.nested++
      for (const q of pool.filter(p => p.from === A.address && p.valid)) {
        const truth = s.logs.find(l => l.signer === q.from && l.nonce === q.nonce)
        let read: Awaited<ReturnType<typeof reconcileRelayAttempt>> | undefined
        try { read = await reconcileRelayAttempt(s.chain, attemptOf(q)) } catch { tally.unknown++; continue }
        tally.verdicts++
        const said = read.receipt ? 'executed' : read.reverted ? 'reverted' : read.superseded ? 'superseded' : read.unresolvable ? 'unresolvable' : read.expired ? 'expired' : 'open'
        const is = !truth ? 'not run' : truth.digest !== q.digest ? 'superseded' : truth.success ? 'executed' : 'reverted'
        if (said === 'executed') tally.executed++
        if (said === 'reverted') tally.reverted++
        if (said === 'superseded') tally.superseded++
        const consistent = said === is || (said === 'open' || said === 'expired') && is === 'not run'
        if (!consistent) wrong.push(`seed ${seed} request ${q.id} (nonce ${q.nonce}): read ${said}, the forwarder ${is}`)
      }
    }
    expect(wrong.slice(0, 10)).toEqual([])
    // The search is not empty: verdicts of every kind were read, and nested executions occurred.
    expect(tally.executed > 0 && tally.reverted > 0 && tally.superseded > 0 && tally.nested > 0).toBe(true)
  }, 600_000)
})
