import {expect, it} from 'vitest'
import type {Hex} from 'viem'
import {readRecipientEvidence, SETTLEMENT_EVENTS, type EventLog, type LogReader} from '../verify/settlement.ts'
import {correctedBatchId, requireRecipientCoverage, type WindowEvent} from '../verify/recipient-fees.ts'

const hex = (digit: string): Hex => `0x${digit.repeat(64)}`
const filler = (i: number): Hex => `0xc${i.toString(16).padStart(63, '0')}`
type Chain = Partial<Record<string, EventLog[]>>
const log = (args: Record<string, unknown>, transactionHash: Hex, blockNumber: bigint, logIndex = 0): EventLog => ({args, transactionHash, removed: false, blockNumber, logIndex})
const norm = (v: unknown) => typeof v === 'string' ? v.toLowerCase() : v
/** A node that applies `getLogs` topic filters (an OR list per indexed argument) and records every query. */
function node(chain: Chain) {
  const queries: Array<{signature: string; args?: Record<string, readonly unknown[]>}> = []
  const reader: LogReader = async (signature, toBlock, args) => {
    queries.push({signature, args})
    return (chain[signature] ?? []).filter(l => l.blockNumber <= toBlock
      && Object.entries(args ?? {}).every(([name, values]) => values.map(norm).includes(norm(l.args[name]))))
  }
  return {reader, queries}
}
const batchArgs = (batchId: Hex, extra: Record<string, unknown> = {}) => ({batchId, prevBatchId: hex('0'), root: hex('7'), total: 20n, coveredCount: 1n, ...extra})
const window: WindowEvent = {slot: hex('1'), nonce: 2n, baseNonce: 0n, batchId: hex('8'), amount: 20n, transactionHash: hex('a')}

it('fetches batch evidence by the batch ids the windows reference, so 5000 unrelated batches pass', async () => {
  const unrelated = Array.from({length: 5000}, (_, i) => log(batchArgs(filler(i)), hex('d'), BigInt(i)))
  const {reader, queries} = node({[SETTLEMENT_EVENTS.cumulativeBatch]: [...unrelated, log(batchArgs(hex('8')), hex('a'), 6000n)]})
  const evidence = await readRecipientEvidence(reader, [window], 7000n)
  expect(evidence.batches.map(b => b.batchId)).toEqual([hex('8')])
  expect(requireRecipientCoverage(evidence)).toEqual([{slot: hex('1'), nonce: 2n, kind: 'batch', charged: 20n, batchId: hex('8'), root: hex('7')}])
  // Every query names what it is about; none scans the contract's whole history unfiltered.
  for (const q of queries) expect(q.args?.batchId).toEqual([hex('8')])
})
it('still bounds each query', async () => {
  const flood = Array.from({length: 4097}, () => log(batchArgs(hex('8')), hex('a'), 1n))
  const {reader} = node({[SETTLEMENT_EVENTS.cumulativeBatch]: flood})
  await expect(readRecipientEvidence(reader, [window], 10n)).rejects.toThrow(/Unbounded settlement evidence/)
})
it('reads the challenges of a committee batch chain and follows an upheld challenge to the corrected head', async () => {
  const committee = (batchId: Hex, height: bigint, tx: Hex, block: bigint) => log(batchArgs(batchId, {chain: 1, height}), tx, block)
  const root = hex('e'), cid = correctedBatchId(3n, root)
  const chain: Chain = {
    // hex('5') at height 4 is challenged; the workload's batch hex('8') at height 5 was built on it.
    [SETTLEMENT_EVENTS.committeeBatch]: [committee(hex('5'), 4n, hex('b'), 10n), committee(hex('8'), 5n, hex('a'), 11n), committee(hex('9'), 1n, hex('c'), 3n)],
    [SETTLEMENT_EVENTS.challenged]: [log({id: 3n, batchId: hex('5'), chain: 1}, hex('f'), 12n), log({id: 4n, batchId: hex('9'), chain: 2}, hex('f'), 12n, 1)],
    [SETTLEMENT_EVENTS.upheld]: [log({id: 3n, correctedBatchId: cid, correctedRoot: root}, hex('f'), 20n)],
  }
  const {reader, queries} = node(chain)
  const evidence = await readRecipientEvidence(reader, [window], 100n)
  expect(evidence.challenges.opened.map(c => c.id)).toEqual([3n]) // chain 2's challenge is not fetched
  expect(evidence.batches.map(b => b.batchId).sort()).toEqual([hex('5'), hex('8')])
  expect(requireRecipientCoverage(evidence)).toEqual([{slot: hex('1'), nonce: 2n, kind: 'corrected', charged: 20n, batchId: cid, root}])
  expect(queries.find(q => q.signature === SETTLEMENT_EVENTS.challenged)?.args).toEqual({chain: [1]})
  for (const q of queries) expect(q.args).toBeDefined()
})
