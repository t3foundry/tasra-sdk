import {expect, it} from 'vitest'
import {mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {correctedBatchId, noChallenges, requireRecipientCoverage, saveCertificationEvidence, type RecipientEvidence} from '../verify/recipient-fees.ts'

const hex = (digit: string): `0x${string}` => `0x${digit.repeat(64)}`
/**
 * Settlement v8/v9: two windows in one group-key batch (its whole coverage, so its total
 * reconciles) and one window of a committee batch that also covered another slot.
 */
function fixture(): RecipientEvidence {
  return {
    windows: [
      {slot: hex('1'), nonce: 2n, baseNonce: 0n, batchId: hex('8'), amount: 20n, transactionHash: hex('a')},
      {slot: hex('2'), nonce: 5n, baseNonce: 0n, batchId: hex('8'), amount: 30n, transactionHash: hex('a')},
      {slot: hex('3'), nonce: 1n, baseNonce: 0n, batchId: hex('9'), amount: 40n, transactionHash: hex('c')},
    ],
    batches: [
      {batchId: hex('8'), root: hex('7'), total: 50n, coveredCount: 2n, transactionHash: hex('a'), blockNumber: 10n, logIndex: 3},
      {batchId: hex('9'), root: hex('6'), total: 95n, coveredCount: 2n, transactionHash: hex('c'), blockNumber: 20n, logIndex: 1, chain: 1, height: 5n},
    ],
    challenges: noChallenges(),
  }
}
it('accepts windows settled in group-key and committee batches and states what each charged', () => {
  expect(requireRecipientCoverage(fixture())).toEqual([
    {slot: hex('1'), nonce: 2n, kind: 'batch', charged: 20n, batchId: hex('8'), root: hex('7')},
    {slot: hex('2'), nonce: 5n, kind: 'batch', charged: 30n, batchId: hex('8'), root: hex('7')},
    {slot: hex('3'), nonce: 1n, kind: 'batch', charged: 40n, batchId: hex('9'), root: hex('6')},
  ])
  expect(requireRecipientCoverage({windows: [], batches: [], challenges: noChallenges()})).toEqual([])
})
it('a zero root is acceptable only over windows that charged nothing', () => {
  const e = fixture()
  e.windows = [{...e.windows[2]!, amount: 0n}]
  e.batches = [{...e.batches[1]!, root: hex('0'), total: 0n, coveredCount: 1n}]
  expect(requireRecipientCoverage(e)).toEqual([{slot: hex('3'), nonce: 1n, kind: 'batch', charged: 0n, batchId: hex('9'), root: hex('0')}])
})
it.each(['no-batch', 'batch-other-tx', 'zero-root', 'total-mismatch', 'more-windows-than-covered', 'empty-batch',
  'duplicate-batch', 'duplicate-window', 'stale-window', 'negative-amount'] as const)('refuses missing, inconsistent or substituted batch evidence: %s', kind => {
  const e = fixture()
  if (kind === 'no-batch') e.batches = e.batches.slice(1)
  if (kind === 'batch-other-tx') e.batches[1]!.transactionHash = hex('d')
  if (kind === 'zero-root') e.batches[1]!.root = hex('0')
  if (kind === 'total-mismatch') e.batches[0]!.total = 51n
  if (kind === 'more-windows-than-covered') e.batches[0]!.coveredCount = 1n
  if (kind === 'empty-batch') e.batches[1]!.coveredCount = 0n
  if (kind === 'duplicate-batch') e.batches.push({...e.batches[0]!})
  if (kind === 'duplicate-window') e.windows.push({...e.windows[0]!})
  if (kind === 'stale-window') e.windows[0]!.baseNonce = 2n
  if (kind === 'negative-amount') e.windows[2]!.amount = -1n
  expect(() => requireRecipientCoverage(e)).toThrow()
})

// Settlement v9 batch challenges (SettlementPayouts.sol:637-774). The committee batch hex('9') sits
// at height 5 of chain 1, settled at block 20; an earlier batch hex('5') at height 4 is the one
// challenged, so an uphold voids [4, chain height] - including hex('9') - and installs a corrected head.
const CORRECTED_ROOT = hex('e')
function challenged(outcome: 'open' | 'pending' | 'vetoed' | 'upheld' | 'rejected', options: {batchHeight?: bigint; challengedChain?: number} = {}): RecipientEvidence {
  const e = fixture()
  if (options.batchHeight !== undefined) e.batches[1]!.height = options.batchHeight
  e.batches.push({batchId: hex('5'), root: hex('4'), total: 7n, coveredCount: 1n, transactionHash: hex('b'), blockNumber: 15n, logIndex: 0, chain: options.challengedChain ?? 1, height: 4n})
  e.challenges.opened.push({id: 1n, batchId: hex('5'), chain: options.challengedChain ?? 1, blockNumber: 21n, logIndex: 0})
  if (outcome === 'pending' || outcome === 'vetoed') e.challenges.upholdPending.push({id: 1n, correctedRoot: CORRECTED_ROOT, blockNumber: 22n, logIndex: 0})
  if (outcome === 'vetoed') e.challenges.vetoed.push({id: 1n, blockNumber: 23n, logIndex: 0})
  if (outcome === 'upheld') e.challenges.upheld.push({id: 1n, correctedBatchId: correctedBatchId(1n, CORRECTED_ROOT), correctedRoot: CORRECTED_ROOT, blockNumber: 30n, logIndex: 2})
  if (outcome === 'rejected') e.challenges.rejected.push({id: 1n, blockNumber: 30n, logIndex: 2})
  return e
}
it('never certifies a voided batch root: an upheld challenge replaces it with the corrected head, or the gate refuses', () => {
  // The voided root hex('6') is not recipient evidence any more; the corrected head's root is.
  expect(requireRecipientCoverage(challenged('upheld'))[2]).toEqual(
    {slot: hex('3'), nonce: 1n, kind: 'corrected', charged: 40n, batchId: correctedBatchId(1n, CORRECTED_ROOT), root: CORRECTED_ROOT})
  // A corrected head whose id is not the contract's derivation (SettlementPayouts.sol:741) is refused.
  const forged = challenged('upheld'); forged.challenges.upheld[0]!.correctedBatchId = hex('f')
  expect(() => requireRecipientCoverage(forged)).toThrow(/Corrected head id/)
  // The challenged batch must be in the evidence: without its height the voided range is unknown.
  const blind = challenged('upheld'); blind.batches.pop()
  expect(() => requireRecipientCoverage(blind)).toThrow(/Challenged batch evidence missing/)
})
it.each(['open', 'pending', 'vetoed'] as const)('refuses a batch its chain froze for a %s challenge', outcome => {
  expect(() => requireRecipientCoverage(challenged(outcome))).toThrow(/frozen by an open batch challenge/)
})
it('a rejected challenge, a challenge above the batch, on another chain or upheld before it was settled leaves its root', () => {
  const own = {slot: hex('3'), nonce: 1n, kind: 'batch', charged: 40n, batchId: hex('9'), root: hex('6')}
  expect(requireRecipientCoverage(challenged('rejected'))[2]).toEqual(own)
  expect(requireRecipientCoverage(challenged('upheld', {batchHeight: 3n}))[2]).toEqual(own)
  expect(requireRecipientCoverage(challenged('upheld', {challengedChain: 2}))[2]).toEqual(own)
  // Settled after the uphold: above the voided range [4, height at the uphold].
  const later = challenged('upheld'); later.batches[1] = {...later.batches[1]!, height: 7n, blockNumber: 31n}
  expect(requireRecipientCoverage(later)[2]).toEqual(own)
})
it.each(['resolved-twice', 'veto-without-pending', 'resolution-without-challenge', 'zero-corrected-root'] as const)('refuses inconsistent challenge evidence: %s', kind => {
  const e = challenged('upheld')
  if (kind === 'resolved-twice') e.challenges.rejected.push({id: 1n, blockNumber: 31n, logIndex: 0})
  if (kind === 'veto-without-pending') e.challenges.vetoed.push({id: 1n, blockNumber: 22n, logIndex: 0})
  if (kind === 'resolution-without-challenge') e.challenges.rejected.push({id: 9n, blockNumber: 31n, logIndex: 0})
  if (kind === 'zero-corrected-root') e.challenges.upheld[0] = {...e.challenges.upheld[0]!, correctedRoot: hex('0'), correctedBatchId: correctedBatchId(1n, hex('0'))}
  expect(() => requireRecipientCoverage(e)).toThrow()
})
it('batches the windows do not reference never trip the evidence bound (a chain with more than 4096 batches)', () => {
  const e = fixture()
  for (let i = 0; i < 5000; i++)
    e.batches.push({batchId: `0xc${i.toString(16).padStart(63, '0')}`, root: hex('1'), total: 1n, coveredCount: 1n, transactionHash: hex('d'), blockNumber: BigInt(i), logIndex: 0})
  expect(requireRecipientCoverage(e)).toHaveLength(3)
})
it('retains private evidence exclusively without overwriting an earlier original', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdk-recipient-evidence-'))
  try {
    const file = join(dir, 'evidence.json')
    saveCertificationEvidence(file, {charged: 123n})
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({charged: '123'})
    expect(() => saveCertificationEvidence(file, {charged: 0n})).toThrow()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({charged: '123'})
  } finally {rmSync(dir, {recursive: true, force: true})}
})
