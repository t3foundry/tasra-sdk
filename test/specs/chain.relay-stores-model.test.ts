// Named operations against random histories, beside chain.relay-lane-model: one durable store that
// several submitters share, restarts, required finality, per-request sponsorship, batches with reverted
// calls, dropped node reads, a store that fails, calls at the same time, several retries of one
// operation at once, and another process that spends nonces of the signer. Some operations make the very same call, and only their names differ.
//
// Whatever the order: an operation runs once, its result is always the same one, every request was in
// the store before a relayer saw it, and in the end every operation that was asked for has run.
// RELAY_STORES_SEED and RELAY_STORES_COUNT choose the histories, RELAY_STORES_TRACE=1 prints them.
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {encodeAbiParameters, encodeEventTopics, encodeFunctionData, hashTypedData, keccak256, parseAbi, sha256, type Address, type Hex} from 'viem'
import {createRegisteredRelaySubmitter, reconcileRelayAttempt, relayForwarderAbi, RelayExecutionRevertedError, RelayOutcomeUnknownError, RelaySignerBusyError, RelaySupersededError, type RelayAttempt, type RegisteredRelayConfig} from '../../src/chain/registeredRelay.js'
import {RelayOperationConflictError, type RelayCallRecord, type RelayStore} from '../../src/chain/relayOperation.js'
import {createTasraChainClient} from '../../src/chain/client.js'
import {forgetRelayLanes, relayLaneCount} from '../../src/internal/relayLanes.js'
import {requestHash} from '../../src/oid4vp/binding.js'
import {bytesToHex, hexToBytes} from '../../src/crypto/hex.js'
import {CHAIN_ID, createRelayWorld, FORWARDER, owner, REGISTRY, SETTLEMENT, SPONSOR_SLOT, TOKEN, CURVE, hash} from '../support/relayWorld.js'

const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))
beforeEach(() => { vi.useFakeTimers({toFake: ['Date']}) })
afterEach(() => { vi.useRealTimers() })

function rng(seed: number) {
  let a = seed >>> 0
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return {int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p}
}
const batchAbi = parseAbi(['function executeBatch((address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature)[] requests, address refundReceiver) payable'])
const types = {ForwardRequest: [{name: 'from', type: 'address'}, {name: 'to', type: 'address'}, {name: 'value', type: 'uint256'}, {name: 'gas', type: 'uint256'}, {name: 'nonce', type: 'uint256'}, {name: 'deadline', type: 'uint48'}, {name: 'data', type: 'bytes'}]} as const
const domain = {name: 'KeykeeperForwarder', version: '1', chainId: CHAIN_ID, verifyingContract: FORWARDER}
type Fwd = RelayAttempt['request']
const idOf = (r: Fwd) => hashTypedData({domain, types, primaryType: 'ForwardRequest', message: {from: r.from, to: r.to, value: 0n, gas: BigInt(r.gas), nonce: BigInt(r.nonce), deadline: r.deadline, data: r.data}})
const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v))
const tally: Record<string, number> = {}
const count = (k: string) => { tally[k] = (tally[k] ?? 0) + 1 }
const features = new Set((process.env.RELAY_STORES_FEATURES ?? 'store,restart,safe,sponsor,batch,faults,concurrent,badstore,record,race,rival').split(','))

async function history(seed: number): Promise<string[]> {
  vi.setSystemTime(1_800_000_000_000)
  forgetRelayLanes()
  const w = createRelayWorld(holder), r = rng(seed), wrong: string[] = []
  const say = (m: string) => { wrong.push(`seed ${seed}: ${m}`) }
  const now = () => Math.floor(Date.now() / 1000)
  // The chain of this model.
  const times = new Map<bigint, number>([[100n, now()]])
  let head = 100n, nonce = 0n, faults = 0, logsLost = false, storeFaults = 0, declines = 0.2, reverts = true
  const trace = (...m: unknown[]) => { if (process.env.RELAY_STORES_TRACE) console.log(seed, ...m.map(x => typeof x === "object" ? JSON.stringify(x) : String(x))) }
  type Run = {id: Hex; data: Hex; success: boolean}
  const ran: Run[] = [], txs = new Map<Hex, {input: Hex}>(), receipts = new Map<Hex, unknown>()
  const logs: {block: bigint; tx: Hex; nonce: bigint; success: boolean}[] = []
  const block = () => { head += 1n; times.set(head, now()); return head }
  const held: Fwd[] = []
  const status = new Map<Hex, Hex>()
  const live = (f: Fwd) => BigInt(f.nonce) === nonce && f.deadline >= now()
  const mine = (f: Fwd) => {
    if (!live(f)) return
    const batch = features.has('batch') && r.chance(0.5), success = !batch || !reverts || r.chance(0.6), at = block(), n = nonce
    nonce += 1n
    const entry = {from: f.from, to: f.to, value: 0n, gas: BigInt(f.gas), deadline: f.deadline, data: f.data, signature: f.signature}
    const input = batch ? encodeFunctionData({abi: batchAbi, functionName: 'executeBatch', args: [[entry], owner.address]}) : encodeFunctionData({abi: relayForwarderAbi, functionName: 'execute', args: [entry]})
    const tx = keccak256(`0x${at.toString(16).padStart(8, '0')}`)
    txs.set(tx, {input})
    receipts.set(tx, {status: 'success', gasUsed: 1n, effectiveGasPrice: 1n, blockNumber: at, blockHash: keccak256(`0x${at.toString(16).padStart(64, '0')}`), logs: [{address: FORWARDER, data: encodeAbiParameters([{type: 'uint256'}, {type: 'bool'}], [n, success]),
      topics: encodeEventTopics({abi: relayForwarderAbi, eventName: 'ExecutedForwardRequest', args: {signer: f.from}})}]})
    logs.push({block: at, tx, nonce: n, success})
    trace('RUN', f.data, idOf(f).slice(0, 8), success, 'nonce', String(n))
    ran.push({id: idOf(f), data: f.data, success})
    status.set(idOf(f), tx)
  }
  /** Another process of the same signer, which shares neither the queue nor the store, spends the nonce. */
  const rival = async () => {
    const f = {from: owner.address, to: REGISTRY, value: '0', gas: 90_000, nonce: Number(nonce), deadline: now() + 300, data: '0xdeadbeef', signature: '0x', label: ''} as Fwd
    f.signature = await owner.signTypedData({domain, types, primaryType: 'ForwardRequest', message: {from: f.from, to: f.to, value: 0n, gas: BigInt(f.gas), nonce: BigInt(f.nonce), deadline: f.deadline, data: f.data}})
    mine(f)
    count('rival')
  }
  const flaky = () => { if (faults && r.chance(faults)) throw new Error('node: connection reset') }
  holder.client = {
    getChainId: async () => CHAIN_ID,
    getBlockNumber: async () => { flaky(); return head },
    getBlock: async (q: {blockTag?: string; blockNumber?: bigint}) => {
      flaky()
      const number = q.blockNumber ?? (q.blockTag === 'safe' ? head - 2n : head)
      let t = times.get(number); if (t === undefined) t = times.get(100n)! - Number(100n - number)
      return {number, timestamp: BigInt(t), hash: keccak256(`0x${number.toString(16).padStart(64, '0')}`)}
    },
    estimateGas: async () => { flaky(); return 100_000n },
    readContract: async (q: {functionName: string; blockNumber?: bigint}) => {
      flaky()
      if (q.functionName === 'nonces') return q.blockNumber === undefined ? nonce : BigInt(logs.filter(l => l.block <= q.blockNumber!).length)
      if (q.functionName === 'isTrustedForwarder') return true
      throw new Error(`read ${q.functionName}`)
    },
    getTransaction: async ({hash: h}: {hash: Hex}) => { flaky(); const t = txs.get(h); if (!t) throw new Error('no tx'); return {to: FORWARDER, value: 0n, input: t.input} },
    getTransactionReceipt: async ({hash: h}: {hash: Hex}) => { flaky(); const t = receipts.get(h); if (!t) throw new Error('no receipt'); return t },
    getLogs: async (q: {fromBlock: bigint; toBlock: bigint}) => { flaky(); return logsLost ? [] : logs.filter(l => l.block >= q.fromBlock && l.block <= q.toBlock).map(l => ({transactionHash: l.tx, args: {signer: owner.address, nonce: l.nonce, success: l.success}})) },
  }
  let mode: 'run' | 'hold' | 'lose' | 'refuse' = 'run'
  const base = w.transport.relayExchange!
  w.transport.relayExchange = async (url, o) => {
    if (!o.body) { const id = url.slice(url.lastIndexOf('/') + 1) as Hex, tx = status.get(id); return {status: 200, body: enc(tx ? {id, state: 'mined', tx_hash: tx} : {id, state: held.some(h => idOf(h) === id) ? 'queued' : 'unknown'})} }
    const sent = JSON.parse(new TextDecoder().decode(o.body)) as Fwd
    // A signed request leaves the process with both of these.
    if (/\/(voucher-intent|forward)$/.test(url) && !nameOf.has(idOf(sent))) say(`a relayer received request ${idOf(sent).slice(0, 8)}, which was never saved`)
    if (url.endsWith('/v1/relay/voucher-intent')) {
      const id = idOf(sent), t = now()
      return {status: 200, body: enc({operation: {chain_id: CHAIN_ID, slot_id: SPONSOR_SLOT, action: 'relay', payload_digest: sha256(id), description: 'Sponsor', exp: sent.deadline}, operation_sig: `0x${'aa'.repeat(65)}`,
        delegation: {chain_id: CHAIN_ID, slot_ids: [SPONSOR_SLOT], actions: ['relay'], delegate: owner.address, nonce: 1, exp: t + 400, signature: `0x${'bb'.repeat(65)}`}, message_hex: id, sponsorship_slot: SPONSOR_SLOT})}
    }
    if (!url.endsWith('/v1/relay/forward')) return base(url, o)
    if (mode === 'refuse') return {status: 422, body: enc({id: '', state: 'rejected', reason: 'policy: no'})}
    if (mode === 'lose') return {status: 202, body: enc({})}
    if (mode === 'run') mine(sent)
    else if (!held.some(h => idOf(h) === idOf(sent))) held.push(sent)
    return {status: 202, body: enc({id: idOf(sent), state: 'queued'})}
  }
  // The application's store. It is durable: a restart keeps it.
  const records = new Map<string, RelayCallRecord>(), nameOf = new Map<Hex, string>()
  /** The signed calls in it: the store also says which operation each request belongs to. */
  const calls = () => [...records.values()].filter(x => x.kind === 'call')
  const flakyStore = () => { if (storeFaults && r.chance(storeFaults)) throw new Error('store down') }
  const store: RelayStore = {
    load: async key => { flakyStore(); return structuredClone(records.get(key)) },
    claim: async key => {
      flakyStore()
      if (records.has(key)) return false
      records.set(key, {claimed: true} as never)
      flakyStore()
      return true
    },
    save: async (key, value) => {
      if (r.chance(0.2)) await new Promise(done => setTimeout(done, r.int(12)))
      flakyStore()
      const record = value as RelayCallRecord
      records.set(key, structuredClone(record))
      if (record.kind === 'call') nameOf.set(record.attempt.id, record.operation)
      // Durable, and the answer is lost: the caller is told a failure.
      flakyStore()
    },
  }
  const make = () => {
    const c = w.client({timeoutMs: 40, relay: 'forward'}), kind = features.has('sponsor') ? r.int(3) : 0
    const authorize = async ({attempt}: {attempt: RelayAttempt}) => {
      if (r.chance(declines)) throw new Error('declined')
      const t = now()
      return {compound_token: {token_type: 'JWT', seed: hash('01'), epoch: 1, slot_id: SPONSOR_SLOT, vp_hash: hash('02'), holder_hash: hash('03'), rule_hash: hash('04'), request_hash: bytesToHex(requestHash(CHAIN_ID, hexToBytes(SPONSOR_SLOT), 'relay', hexToBytes(sha256(attempt.id)))),
        binding: 'holder_key', verifier_indexes: [0], iat: t, exp: t + 300, signatures: [{verifier_index: 0, signature: `0x${'ab'.repeat(64)}`}]}, verifier_proofs: [{verifier_index: 0, operator: owner.address, pubkey: hash('05'), proof: []}]}
    }
    const cfg = {...c.relay, pollMs: 10, finality: features.has('safe') && r.chance(0.3) ? 'safe' : 'latest',
      store} as Record<string, unknown>
    if (kind === 1) { delete cfg.session; cfg.sponsorship = {slotId: SPONSOR_SLOT, authorize} }
    if (kind === 2) delete cfg.session
    return createRegisteredRelaySubmitter(createTasraChainClient({rpcUrl: 'http://localhost:1', chainId: CHAIN_ID, addresses: {KeyRegistry: REGISTRY, ServiceRegistry: REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN, BondingCurve: CURVE}}), cfg as unknown as RegisteredRelayConfig, c.wallet as never)
  }
  let submitters = [make(), make(), make()]
  // Four operations make two different calls: a name is all that tells two of them apart.
  const operations = Array.from({length: 4}, (_, i) => ({operation: `op-${i + 1}`, data: `0xaaaa000${i % 2 + 1}` as Hex}))
  type Op = typeof operations[number]
  const asked = new Set<Op>(), results = new Map<string, string>()
  const runsOf = (o: Op) => ran.filter(x => nameOf.get(x.id) === o.operation && x.success)
  const alive = (o: Op) => held.some(h => nameOf.get(idOf(h)) === o.operation && live(h))
  const tell = (name: string, o: Op, id: string) => {
    const x = ran.find(q => q.id === id)
    if (!x?.success) say(`${name}: told a result of a request that did not run`)
    if (nameOf.get(id as Hex) !== o.operation) say(`${name}: ${o.operation} was told the result of ${nameOf.get(id as Hex)}`)
    if (results.has(o.operation) && results.get(o.operation) !== id) say(`${name}: ${o.operation} was told two results`)
    results.set(o.operation, id)
  }
  const step = async (name: string, o: Op) => {
    let result: unknown
    const s = submitters[r.int(submitters.length)]!
    let journalled = 0
    asked.add(o)
    trace(name, o.operation, o.data, 'on', submitters.indexOf(s), {mode, logsLost, faults, storeFaults, nonce: String(nonce), head: String(head), held: held.map(h => nameOf.get(idOf(h)) + '@' + h.nonce)})
    try { result = await s.submit(REGISTRY, o.data, {operation: o.operation, journal: async () => { journalled++ }}) } catch (e) { result = e }
    trace(name, o.operation, '->', result instanceof Error ? result.name + ' ' + result.message.slice(0, 200) : 'told ' + (result as {id: string}).id.slice(0, 8))
    if (runsOf(o).length > 1) say(`${name}: ${o.operation} ran twice`)
    if (journalled > 1) say(`${name}: journalled ${journalled} times`)
    const out = runsOf(o).length > 0 || alive(o)
    if (result instanceof RelaySignerBusyError) { count('busy'); if (out) say(`${name}: busy, while it ran or can run`); if (journalled) say(`${name}: busy and journalled`) }
    else if (result instanceof RelayOutcomeUnknownError) { count('unknown'); if (nameOf.get(result.attempt.id) !== o.operation) say(`${name}: unknown, with the request of another operation`); if (!journalled) say(`${name}: unknown and not journalled`) }
    else if (result instanceof RelayExecutionRevertedError) { count('reverted'); if (ran.find(x => x.id === (result as RelayExecutionRevertedError).attempt.id)?.success !== false) say(`${name}: told reverted, and it was not`) }
    else if (result instanceof RelaySupersededError) { count('superseded'); if (ran.some(x => x.id === (result as RelaySupersededError).attempt.id)) say(`${name}: superseded, and it ran`) }
    else if (result instanceof RelayOperationConflictError) say(`${name}: a conflict, and the call is the same`)
    // A store that cannot be read says nothing about the operation, and the error names it.
    else if (result instanceof Error) { count('plain'); if (out && !/store down/.test(result.message)) say(`${name}: plain error (${result.message}), while it ran or can run`) }
    else { count('told'); if (!journalled) say(`${name}: told and not journalled`); if (runsOf(o).length !== 1) say(`${name}: told, and it ran ${runsOf(o).length} times`); tell(name, o, (result as {id: Hex}).id) }
  }
  /** The name of an operation with the other call. */
  const conflict = async (name: string) => {
    const o = operations[r.int(4)]!
    if (!calls().some(x => x.operation === o.operation) || storeFaults) return
    const before = ran.length + held.length, other = operations[(operations.indexOf(o) + 1) % 4]!.data
    const e = await submitters[0]!.submit(REGISTRY, other, {operation: o.operation}).then(() => undefined, (x: unknown) => x)
    count('conflict')
    if (!(e instanceof RelayOperationConflictError) && !/connection reset/.test(String((e as Error)?.message))) say(`${name}: ${o.operation} was taken for another call (${String(e)})`)
    if (ran.length + held.length !== before) say(`${name}: a conflict sent something`)
  }
  const ask = async (name: string) => {
    for (const s of submitters) {
      const pending = s.pendingAttempt(), x = await s.reconcile().catch(() => undefined)
      if (x?.receipt && !ran.find(q => q.id === pending!.id)?.success) say(`${name} reconcile: a receipt of nothing`)
      if (x?.receipt) { count('reconciled'); const o = operations.find(q => q.operation === nameOf.get(pending!.id))!; tell(`${name} reconcile`, o, x.receipt.id) }
    }
  }
  /** The application reads one of its own records: asking changes nothing. */
  const readRecord = async (name: string) => {
    const record = calls()[r.int(calls().length || 1)]
    if (!record) return
    const chain = createTasraChainClient({rpcUrl: 'http://localhost:1', chainId: CHAIN_ID, addresses: {KeyRegistry: REGISTRY}})
    const x = await reconcileRelayAttempt(chain, record.attempt).catch(() => undefined)
    if (!x?.receipt) return
    count('record')
    tell(`${name} record`, operations.find(q => q.operation === record.operation)!, x.receipt.id)
  }
  for (let i = 0; i < 16; i++) {
    mode = (['run', 'run', 'hold', 'hold', 'lose', 'refuse'] as const)[r.int(6)]!
    logsLost = r.chance(0.12)
    faults = features.has('faults') && r.chance(0.3) ? 0.15 : 0
    storeFaults = features.has('badstore') && r.chance(0.15) ? 0.3 : 0
    if (r.chance(0.35)) for (const f of held.splice(0)) mine(f)
    if (features.has('rival') && r.chance(0.08)) await rival()
    if (r.chance(0.5)) block()
    if (r.chance(0.1)) { if (r.chance(0.5)) held.length = 0; vi.setSystemTime(Date.now() + 400_000); block(); block(); block(); count('lapse') }
    if (features.has('restart') && r.chance(0.08)) { trace('RESTART'); forgetRelayLanes(); submitters = [make(), make(), make()]; count('restart') }
    if (r.chance(0.12)) await ask(`step ${i}`)
    if (features.has('record') && r.chance(0.12)) await readRecord(`step ${i}`)
    if (r.chance(0.1)) await conflict(`step ${i}`)
    const any = () => operations[r.int(4)]!
    if (features.has('concurrent') && r.chance(0.3)) {
      const set = new Set([any(), any(), any()])
      await Promise.all([...set].map(o => step(`step ${i} (one of ${set.size})`, o)))
    } else if (features.has('race') && r.chance(0.4)) {
      count('race')
      const o = any()
      await Promise.all([step(`step ${i} (race)`, o), step(`step ${i} (race)`, o), ...(features.has('rival') && r.chance(0.3) ? [new Promise(done => setTimeout(done, r.int(20))).then(rival)] : []), new Promise(done => setTimeout(done, r.int(30))).then(() => r.chance(0.5) ? ask(`step ${i}`) : readRecord(`step ${i}`))])
    } else await step(`step ${i}`, any())
  }
  // Everything that stood in the way ends.
  faults = 0; storeFaults = 0; declines = 0; reverts = false; logsLost = false; mode = 'run'
  held.length = 0
  vi.setSystemTime(Date.now() + 400_000); block(); block(); block()
  for (const o of asked) {
    for (let i = 0; i < 6 && !results.has(o.operation); i++) { await step('end', o); block(); block(); block() }
    if (!results.has(o.operation)) say(`end: ${o.operation} has no result`)
    if (runsOf(o).length !== 1) say(`end: ${o.operation} ran ${runsOf(o).length} times`)
  }
  // The results stand, also for a process that never saw the operations.
  forgetRelayLanes()
  submitters = [make()]
  const executed = ran.length
  for (const o of asked) await step('after', o)
  if (ran.length !== executed) say('a retry of a finished operation ran something')
  if (relayLaneCount() !== 0) say('a lane is kept')
  return wrong
}

it('random histories', async () => {
  const first = Number(process.env.RELAY_STORES_SEED ?? 1), n = Number(process.env.RELAY_STORES_COUNT ?? 40), wrong: string[] = [], kinds = new Map<string, string>()
  for (let seed = first; seed < first + n; seed++) for (const m of await history(seed)) { wrong.push(m); const k = m.replace(/^seed \d+: /, '').replace(/(step|end) ?\d*( \(one of \d\))?/g, 'S').replace(/0x[0-9a-f]+/g, 'X'); if (!kinds.has(k)) kinds.set(k, m) }
  if (process.env.RELAY_STORES_TRACE) console.log(JSON.stringify({tally, wrong: wrong.length}, null, 1))
  expect([...kinds.values()]).toEqual([])
  // Every kind of outcome was really reached.
  for (const kind of ['told', 'unknown', 'busy', 'reverted', 'superseded', 'plain', 'restart', 'record', 'reconciled', 'race', 'rival', 'conflict', 'lapse']) expect(tally[kind], kind).toBeGreaterThan(0)
}, 600_000)
