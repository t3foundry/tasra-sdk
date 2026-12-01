import {expect, it} from 'vitest'
import {decodeEventLog, encodeEventTopics, encodeAbiParameters, toEventSelector, type AbiEvent} from 'viem'
import {settlementAbi} from '../../src/chain/abis/settlement.ts'

type Entry = {type: string; name?: string}
/** `event Name(type [indexed] name, ...)`, as Solidity declares it. */
const declaration = (e: AbiEvent) => `event ${e.name}(${e.inputs.map(i => `${i.type}${i.indexed ? ' indexed' : ''} ${i.name}`).join(', ')})`
const names = (type: string) => new Set((settlementAbi as readonly Entry[]).filter(e => e.type === type).map(e => e.name))

// Settlement v8/v9 (ADR-0105/0106/0108): what the SDK calls and what an indexer reads today.
const CURRENT_EVENTS = ['WindowSettled', 'PricedWindowSettled', 'CumulativeBatchSettled', 'CommitteeBatchSettled', 'CumulativeClaimed',
  'CommitteeRegistered', 'BatchChallenged', 'BatchChallengeUpholdPending', 'BatchChallengeUpheld', 'BatchChallengeRejected',
  'PricingChanged', 'StatementWindowChanged', 'Funded', 'Withdrawn']
const CURRENT_FUNCTIONS = ['balanceOf', 'lastNonce', 'operationsSettled', 'revenueSplit', 'pricing', 'statementWindowAt', 'claimCumulative',
  'claimCumulativeMany', 'settleCommittee', 'registerRotation', 'challengeBatch', 'batchMeta', 'chainState', 'version']
// 0.5.0 history: a network upgraded in place (Fuji) keeps these logs; an indexer must still decode them.
// Pinned as full signatures with their `indexed` flags, as the 0.5.0 ABI declared them: a same-named
// event of another shape would decode those logs wrongly (or not at all).
const HISTORY_SIGNATURES = [
  'event BundleSettled(bytes32 indexed slotId, uint64 indexed nonce, address[] recipients, uint256[] amounts, uint64 deadline, bytes32 digest)',
  'event BundleRootSettled(bytes32 indexed slotId, uint64 indexed nonce, bytes32 root, uint256 total, uint64 deadline, bytes32 digest)',
  'event Settled(bytes32 indexed slotId, uint64 nonce, uint256 totalPaid, uint256 recipientCount, uint256 remainingBalance)',
  'event Claimed(bytes32 indexed slotId, uint64 indexed nonce, address indexed recipient, uint256 amount)',
  'event ConsolidatedSettled(bytes32 indexed batchId, bytes32 root, uint256 total, uint256 coveredCount, uint64 deadline, bytes32 digest)',
  'event ConsolidatedClaimed(bytes32 indexed batchId, address indexed operator, uint256 amount)',
  'event SettlementWindow(bytes32 indexed slotId, uint64 indexed nonce, uint64 baseNonce)',
  'event OperationsSettled(bytes32 indexed slotId, uint64 indexed nonce, uint64 operations, uint64 totalOperations, bytes32 statementsRoot)',
  'event AggSettled(bytes32 indexed slotId, uint64 indexed nonce, address[] signers, bytes32 digest)',
  'event AggQuorumChanged(uint256 previous, uint256 next)',
  'event ClaimPoolSwept(bytes32 indexed slotId, uint64 indexed nonce, address indexed to, uint256 amount)',
  'event ConsolidatedPoolSwept(bytes32 indexed batchId, address indexed to, uint256 amount)',
  'event ConsolidatedSweepClockStarted(uint64 startedAt)',
]
const REMOVED_FUNCTIONS = ['settleBls', 'settleBlsRoot', 'settleAgg', 'claim', 'claimConsolidated', 'claimConsolidatedMany',
  'sweepClaimPool', 'sweepConsolidatedPool']

it('carries the v8/v9 surface the SDK and an indexer use', () => {
  for (const n of CURRENT_EVENTS) expect(names('event').has(n), n).toBe(true)
  for (const n of CURRENT_FUNCTIONS) expect(names('function').has(n), n).toBe(true)
})
it('keeps every 0.5.0 event as decode-only history, and none of its removed functions', () => {
  const events = (settlementAbi as readonly Entry[]).filter((e): e is AbiEvent & Entry => e.type === 'event') as AbiEvent[]
  const declared = new Map(events.map(e => [e.name, e]))
  for (const signature of HISTORY_SIGNATURES) {
    const name = signature.slice('event '.length, signature.indexOf('('))
    const entry = declared.get(name)
    expect(entry && declaration(entry), name).toBe(signature)
    // The same topic0 the 0.5.0 contract emitted.
    expect(toEventSelector(entry!), name).toBe(toEventSelector(signature))
  }
  for (const n of REMOVED_FUNCTIONS) expect(names('function').has(n), n).toBe(false)
  // One entry per event name: history never shadows a current event.
  expect(new Set(events.map(e => e.name)).size).toBe(events.length)
})
it('decodes a 0.5.0 SettlementWindow log of an upgraded network', () => {
  const slotId = `0x${'ab'.repeat(32)}` as const
  const topics = encodeEventTopics({abi: settlementAbi, eventName: 'SettlementWindow', args: {slotId, nonce: 1_764_500_000n}})
  const data = encodeAbiParameters([{type: 'uint64'}], [1_764_499_700n])
  const decoded = decodeEventLog({abi: settlementAbi, topics: topics as [`0x${string}`, ...`0x${string}`[]], data})
  expect(decoded.eventName).toBe('SettlementWindow')
  expect(decoded.args).toMatchObject({slotId, nonce: 1_764_500_000n, baseNonce: 1_764_499_700n})
})
