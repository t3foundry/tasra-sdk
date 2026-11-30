import {expect, it} from 'vitest'
import {decodeEventLog, encodeEventTopics, encodeAbiParameters} from 'viem'
import {settlementAbi} from '../../src/chain/abis/settlement.ts'

type Entry = {type: string; name?: string}
const names = (type: string) => new Set((settlementAbi as readonly Entry[]).filter(e => e.type === type).map(e => e.name))

// Settlement v8/v9 (ADR-0105/0106/0108): what the SDK calls and what an indexer reads today.
const CURRENT_EVENTS = ['WindowSettled', 'PricedWindowSettled', 'CumulativeBatchSettled', 'CommitteeBatchSettled', 'CumulativeClaimed',
  'CommitteeRegistered', 'BatchChallenged', 'BatchChallengeUpholdPending', 'BatchChallengeUpheld', 'BatchChallengeRejected',
  'PricingChanged', 'StatementWindowChanged', 'Funded', 'Withdrawn']
const CURRENT_FUNCTIONS = ['balanceOf', 'lastNonce', 'operationsSettled', 'revenueSplit', 'pricing', 'statementWindowAt', 'claimCumulative',
  'claimCumulativeMany', 'settleCommittee', 'registerRotation', 'challengeBatch', 'batchMeta', 'chainState', 'version']
// 0.5.0 history: a network upgraded in place (Fuji) keeps these logs; an indexer must still decode them.
const HISTORY_EVENTS = ['BundleSettled', 'BundleRootSettled', 'Settled', 'Claimed', 'ConsolidatedSettled', 'ConsolidatedClaimed',
  'SettlementWindow', 'OperationsSettled', 'AggSettled', 'AggQuorumChanged', 'ClaimPoolSwept', 'ConsolidatedPoolSwept',
  'ConsolidatedSweepClockStarted']
const REMOVED_FUNCTIONS = ['settleBls', 'settleBlsRoot', 'settleAgg', 'claim', 'claimConsolidated', 'claimConsolidatedMany',
  'sweepClaimPool', 'sweepConsolidatedPool']

it('carries the v8/v9 surface the SDK and an indexer use', () => {
  for (const n of CURRENT_EVENTS) expect(names('event').has(n), n).toBe(true)
  for (const n of CURRENT_FUNCTIONS) expect(names('function').has(n), n).toBe(true)
})
it('keeps every 0.5.0 event as decode-only history, and none of its removed functions', () => {
  for (const n of HISTORY_EVENTS) expect(names('event').has(n), n).toBe(true)
  for (const n of REMOVED_FUNCTIONS) expect(names('function').has(n), n).toBe(false)
  // One entry per event name: history never shadows a current event.
  const events = (settlementAbi as readonly Entry[]).filter(e => e.type === 'event').map(e => e.name)
  expect(new Set(events).size).toBe(events.length)
})
it('decodes a 0.5.0 SettlementWindow log of an upgraded network', () => {
  const slotId = `0x${'ab'.repeat(32)}` as const
  const topics = encodeEventTopics({abi: settlementAbi, eventName: 'SettlementWindow', args: {slotId, nonce: 1_764_500_000n}})
  const data = encodeAbiParameters([{type: 'uint64'}], [1_764_499_700n])
  const decoded = decodeEventLog({abi: settlementAbi, topics: topics as [`0x${string}`, ...`0x${string}`[]], data})
  expect(decoded.eventName).toBe('SettlementWindow')
  expect(decoded.args).toMatchObject({slotId, nonce: 1_764_500_000n, baseNonce: 1_764_499_700n})
})
