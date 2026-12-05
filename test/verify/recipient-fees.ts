// Certification-only: every metered settlement window of the workload is settled in a batch whose
// root names who was paid (Settlement v8/v9, ADR-0105/0106/0108).
//
// Every window is logged by the batch that settled it - `WindowSettled` (a group-key batch, before
// the first committee rotation) or `PricedWindowSettled` (a committee batch) - with the window's
// cursors, its amount and the batch id. The batch itself is logged in the SAME transaction -
// `CumulativeBatchSettled` or `CommitteeBatchSettled` - with the cumulative root that commits every
// operator's earnings through it, its total and how many windows it covered.
// Anything else (a window without its batch, a batch in another transaction, a zero root over a
// charged window, a batch whose windows add up to another total) fails the gate.
//
// A v9 committee batch can be challenged (ADR-0108 D3). The gate replays the challenge events and
// refuses what the contract would refuse a claim against: a batch its chain froze (an open or
// pending-uphold challenge) or one an upheld challenge voided. For a voided batch the contract
// installed a corrected head whose root replaces it ("only who earned what is corrected"), so the
// window's recipient evidence is that corrected root. Contract references are to
// keykeeper-network contracts/src/settlement (Settlement v9).
import assert from 'node:assert/strict'
import {closeSync, fsyncSync, openSync, writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {encodeAbiParameters, keccak256, type Hex} from 'viem'

const json = (value: unknown) => JSON.stringify(value, (_key, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2) + '\n'
/** Write private evidence once (never overwritten), flushed with its directory. */
export function saveCertificationEvidence(file: string, value: unknown) {
  const fd = openSync(file, 'wx', 0o600)
  try {writeFileSync(fd, json(value)); fsyncSync(fd)} finally {closeSync(fd)}
  const parent = openSync(dirname(file), 'r'); try {fsyncSync(parent)} finally {closeSync(parent)}
}

/** At most this many logs per `eth_getLogs` query; more is refused as unbounded evidence. */
export const MAX_LOGS_PER_QUERY = 4096
/** Refuse one query's result above {@link MAX_LOGS_PER_QUERY}. */
export function requireBoundedQuery<T>(logs: T[]): T[] {
  assert(logs.length <= MAX_LOGS_PER_QUERY, 'Unbounded settlement evidence')
  return logs
}

const ZERO32 = `0x${'00'.repeat(32)}`
const key = (slot: Hex, nonce: bigint) => `${slot.toLowerCase()}|${nonce}`

/** Where a log sits on the chain: canonical order is (block, log index). */
export interface LogPosition {blockNumber: bigint; logIndex: number}
const before = (a: LogPosition, b: LogPosition) => a.blockNumber === b.blockNumber ? a.logIndex < b.logIndex : a.blockNumber < b.blockNumber

/** One settlement window of a slot, as `WindowSettled` / `PricedWindowSettled` logged it. */
export interface WindowEvent {slot: Hex; nonce: bigint; baseNonce: bigint; batchId: Hex; amount: bigint; transactionHash: Hex}
/**
 * A settled batch, as `CumulativeBatchSettled` / `CommitteeBatchSettled` logged it. `chain` and
 * `height` are set for a committee batch only; a group-key (version-8) batch has neither and cannot
 * be challenged (SettlementPayouts.sol:646).
 */
export interface BatchEvent extends LogPosition {batchId: Hex; root: Hex; total: bigint; coveredCount: bigint; transactionHash: Hex; chain?: number; height?: bigint}
/** The batch-challenge events (SettlementPayouts.sol:384-388) of the chains the windows' batches are on. */
export interface ChallengeEvidence {
  opened: Array<LogPosition & {id: bigint; batchId: Hex; chain: number}>
  upholdPending: Array<LogPosition & {id: bigint; correctedRoot: Hex}>
  vetoed: Array<LogPosition & {id: bigint}>
  upheld: Array<LogPosition & {id: bigint; correctedBatchId: Hex; correctedRoot: Hex}>
  rejected: Array<LogPosition & {id: bigint}>
}
export const noChallenges = (): ChallengeEvidence => ({opened: [], upholdPending: [], vetoed: [], upheld: [], rejected: []})
/**
 * `batches` holds the batch of every window and the batch of every challenge on those batches'
 * chains (it may hold others; they are ignored). `challenges` is every challenge on those chains.
 */
export interface RecipientEvidence {windows: WindowEvent[]; batches: BatchEvent[]; challenges: ChallengeEvidence}
/** What one window charged, and the batch whose root names who was paid for it. */
export interface WindowCoverage {slot: Hex; nonce: bigint; kind: 'batch' | 'corrected'; charged: bigint; batchId: Hex; root: Hex}

/** `SETTLEMENT_CORRECTED_BATCH_DOMAIN` (SettlementStorage.sol:23). */
const CORRECTED_BATCH_DOMAIN = 'keykeeper/corrected-batch/v1'
/** The corrected head's batch id: `keccak256(abi.encode(DOMAIN, id, correctedRoot))` (SettlementPayouts.sol:741). */
export const correctedBatchId = (id: bigint, correctedRoot: Hex): Hex =>
  keccak256(encodeAbiParameters([{type: 'string'}, {type: 'uint256'}, {type: 'bytes32'}], [CORRECTED_BATCH_DOMAIN, id, correctedRoot]))

type Challenge = {id: bigint; chain: number; height: bigint; state: 1 | 2 | 3 | 4; upheld?: LogPosition & {correctedBatchId: Hex; correctedRoot: Hex}}

/** Replay the challenge state machine (SettlementPayouts.sol:637-774) in log order. */
function replayChallenges(evidence: ChallengeEvidence, batchBy: Map<string, BatchEvent>): Challenge[] {
  type Step = LogPosition & {id: bigint} & ({kind: 'opened'; batchId: Hex; chain: number} | {kind: 'pending'} | {kind: 'vetoed'}
    | {kind: 'rejected'} | {kind: 'upheld'; correctedBatchId: Hex; correctedRoot: Hex})
  const steps: Step[] = [
    ...evidence.opened.map(e => ({...e, kind: 'opened' as const})),
    ...evidence.upholdPending.map(e => ({...e, kind: 'pending' as const})),
    ...evidence.vetoed.map(e => ({...e, kind: 'vetoed' as const})),
    ...evidence.upheld.map(e => ({...e, kind: 'upheld' as const})),
    ...evidence.rejected.map(e => ({...e, kind: 'rejected' as const})),
  ].sort((a, b) => before(a, b) ? -1 : before(b, a) ? 1 : 0)
  const byId = new Map<bigint, Challenge>()
  for (const step of steps) {
    const current = byId.get(step.id)
    if (step.kind === 'opened') {
      assert(!current, 'Inconsistent challenge evidence')
      // Only a committee batch can be challenged (SettlementPayouts.sol:646); the gate needs its height.
      const batch = batchBy.get(step.batchId.toLowerCase())
      assert(batch?.height !== undefined && batch.chain === step.chain, 'Challenged batch evidence missing')
      assert(before(batch, step), 'Inconsistent challenge evidence')
      byId.set(step.id, {id: step.id, chain: step.chain, height: batch.height, state: 1})
      continue
    }
    assert(current, 'Inconsistent challenge evidence')
    if (step.kind === 'pending') { assert(current.state === 1, 'Inconsistent challenge evidence'); current.state = 2 } // :686-688
    else if (step.kind === 'vetoed') { assert(current.state === 2, 'Inconsistent challenge evidence'); current.state = 1 } // :698-700
    else if (step.kind === 'rejected') {
      // finishChallenge resolves an open or pending challenge (SettlementPayouts.sol:722-729).
      assert(current.state === 1 || current.state === 2, 'Inconsistent challenge evidence')
      current.state = 4 // :764
    } else {
      assert(current.state === 1 || current.state === 2, 'Inconsistent challenge evidence') // :722-729
      assert(step.correctedRoot.toLowerCase() !== ZERO32, 'A corrected head needs a root') // :736
      assert.equal(step.correctedBatchId.toLowerCase(), correctedBatchId(step.id, step.correctedRoot).toLowerCase(), 'Corrected head id differs from its derivation')
      current.state = 3 // :737
      current.upheld = {blockNumber: step.blockNumber, logIndex: step.logIndex, correctedBatchId: step.correctedBatchId, correctedRoot: step.correctedRoot}
    }
  }
  return [...byId.values()]
}

/**
 * The root that names who was paid for `batch`, as a claim would see it at the observed block
 * (`_requireClaimable`, SettlementPayouts.sol:623-634):
 *   - a group-key batch (no height) is never frozen or voided (:627);
 *   - an open or pending challenge on the batch's chain at or below its height freezes it (:629, :676);
 *   - an upheld challenge voids the inclusive height range [challenged height, chain height at the
 *     uphold] (:740). Heights on a chain only grow (:589, :742) and a frozen chain settles nothing
 *     (:524), so the batch is in that range exactly when its height is at least the challenged
 *     height and it was settled before the uphold. Its replacement is the corrected head (:741-745);
 *   - a rejected challenge changes nothing (:763-772).
 */
function recipientRoot(batch: BatchEvent, challenges: Challenge[]): {kind: 'batch' | 'corrected'; batchId: Hex; root: Hex} {
  if (batch.height === undefined) return {kind: 'batch', batchId: batch.batchId, root: batch.root}
  let replaced: Challenge['upheld']
  for (const c of challenges) {
    if (c.chain !== batch.chain || batch.height < c.height) continue
    assert(c.state !== 1 && c.state !== 2, 'Settlement batch is frozen by an open batch challenge')
    if (c.state === 3 && before(batch, c.upheld!)) {
      assert(!replaced, 'Inconsistent challenge evidence')
      replaced = c.upheld
    }
  }
  return replaced ? {kind: 'corrected', batchId: replaced.correctedBatchId, root: replaced.correctedRoot} : {kind: 'batch', batchId: batch.batchId, root: batch.root}
}

/**
 * Every window has exactly one batch - in its own transaction, under its batch id - with a root, and
 * a batch whose every covered window was observed charged exactly its total. A window whose batch was
 * voided is covered by the corrected head that replaced it; one whose batch is frozen fails. Returns,
 * per window, what the slot was charged for it and whose root names the recipients.
 */
export function requireRecipientCoverage(evidence: RecipientEvidence): WindowCoverage[] {
  const {windows, batches} = evidence
  assert(windows.length <= MAX_LOGS_PER_QUERY, 'Unbounded settlement evidence')
  const batchBy = new Map<string, BatchEvent>()
  for (const b of batches) {
    const id = b.batchId.toLowerCase()
    assert(!batchBy.has(id), 'Batch logged twice')
    assert(b.coveredCount > 0n, 'A batch that covers no window')
    assert((b.chain === undefined) === (b.height === undefined), 'A committee batch needs its chain and height')
    batchBy.set(id, b)
  }
  const challenges = replayChallenges(evidence.challenges, batchBy)
  const seen = new Set<string>()
  const perBatch = new Map<string, {count: bigint; sum: bigint}>()
  const out: WindowCoverage[] = []
  for (const w of windows) {
    const id = key(w.slot, w.nonce)
    assert(!seen.has(id), 'Settlement window logged twice'); seen.add(id)
    assert(w.nonce > w.baseNonce, 'Settlement window does not advance its cursor')
    assert(w.amount >= 0n, 'Negative window amount')
    const batch = batchBy.get(w.batchId.toLowerCase())
    assert(batch, 'Settlement window without its batch')
    assert.equal(batch.transactionHash.toLowerCase(), w.transactionHash.toLowerCase(), 'Batch belongs to another transaction')
    assert(batch.root.toLowerCase() !== ZERO32 || w.amount === 0n, 'A charged window needs a batch root')
    const acc = perBatch.get(w.batchId.toLowerCase()) ?? {count: 0n, sum: 0n}
    perBatch.set(w.batchId.toLowerCase(), {count: acc.count + 1n, sum: acc.sum + w.amount})
    out.push({slot: w.slot, nonce: w.nonce, charged: w.amount, ...recipientRoot(batch, challenges)})
  }
  for (const [id, acc] of perBatch) {
    const batch = batchBy.get(id)!
    assert(acc.count <= batch.coveredCount, 'More windows than the batch covered')
    // Only a batch whose every window is in the evidence can be reconciled; one that also covered
    // other slots states a total this evidence cannot split. A voided batch's debits stand (:738-739).
    if (acc.count === batch.coveredCount) assert.equal(acc.sum, batch.total, 'Batch total differs from its windows')
  }
  return out
}
