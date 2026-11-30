// Certification-only: every metered settlement window of the workload is settled in a batch whose
// root names who was paid (Settlement v8/v9, ADR-0105/0106).
//
// Every window is logged by the batch that settled it - `WindowSettled` (a group-key batch, before
// the first committee rotation) or `PricedWindowSettled` (a committee batch) - with the window's
// cursors, its amount and the batch id. The batch itself is logged in the SAME transaction -
// `CumulativeBatchSettled` or `CommitteeBatchSettled` - with the cumulative root that commits every
// operator's earnings through it, its total and how many windows it covered.
// Anything else (a window without its batch, a batch in another transaction, a zero root over a
// charged window, a batch whose windows add up to another total) fails the gate.
import assert from 'node:assert/strict'
import {closeSync, fsyncSync, openSync, writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import type {Hex} from 'viem'

const json = (value: unknown) => JSON.stringify(value, (_key, v: unknown) => typeof v === 'bigint' ? v.toString() : v, 2) + '\n'
/** Write private evidence once (never overwritten), flushed with its directory. */
export function saveCertificationEvidence(file: string, value: unknown) {
  const fd = openSync(file, 'wx', 0o600)
  try {writeFileSync(fd, json(value)); fsyncSync(fd)} finally {closeSync(fd)}
  const parent = openSync(dirname(file), 'r'); try {fsyncSync(parent)} finally {closeSync(parent)}
}

const ZERO32 = `0x${'00'.repeat(32)}`
const key = (slot: Hex, nonce: bigint) => `${slot.toLowerCase()}|${nonce}`

/** One settlement window of a slot, as `WindowSettled` / `PricedWindowSettled` logged it. */
export interface WindowEvent {slot: Hex; nonce: bigint; baseNonce: bigint; batchId: Hex; amount: bigint; transactionHash: Hex}
/** A settled batch, as `CumulativeBatchSettled` / `CommitteeBatchSettled` logged it. */
export interface BatchEvent {batchId: Hex; root: Hex; total: bigint; coveredCount: bigint; transactionHash: Hex}
export interface RecipientEvidence {windows: WindowEvent[]; batches: BatchEvent[]}

/**
 * Every window has exactly one batch - in its own transaction, under its batch id - with a root, and
 * a batch whose every covered window was observed charged exactly its total. Returns, per window,
 * what the slot was charged for it.
 */
export function requireRecipientCoverage(evidence: RecipientEvidence): Array<{slot: Hex; nonce: bigint; kind: 'batch'; charged: bigint}> {
  const {windows, batches} = evidence
  assert(windows.length <= 4096 && batches.length <= 4096, 'Unbounded settlement evidence')
  const batchBy = new Map<string, BatchEvent>()
  for (const b of batches) {
    const id = b.batchId.toLowerCase()
    assert(!batchBy.has(id), 'Batch logged twice')
    assert(b.coveredCount > 0n, 'A batch that covers no window')
    batchBy.set(id, b)
  }
  const seen = new Set<string>()
  const perBatch = new Map<string, {count: bigint; sum: bigint}>()
  const out: ReturnType<typeof requireRecipientCoverage> = []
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
    out.push({slot: w.slot, nonce: w.nonce, kind: 'batch', charged: w.amount})
  }
  for (const [id, acc] of perBatch) {
    const batch = batchBy.get(id)!
    assert(acc.count <= batch.coveredCount, 'More windows than the batch covered')
    // Only a batch whose every window is in the evidence can be reconciled; one that also covered
    // other slots states a total this evidence cannot split.
    if (acc.count === batch.coveredCount) assert.equal(acc.sum, batch.total, 'Batch total differs from its windows')
  }
  return out
}
