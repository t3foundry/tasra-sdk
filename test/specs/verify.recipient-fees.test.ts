import {expect, it} from 'vitest'
import {mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {requireRecipientCoverage, saveCertificationEvidence, type RecipientEvidence} from '../verify/recipient-fees.ts'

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
      {batchId: hex('8'), root: hex('7'), total: 50n, coveredCount: 2n, transactionHash: hex('a')},
      {batchId: hex('9'), root: hex('6'), total: 95n, coveredCount: 2n, transactionHash: hex('c')},
    ],
  }
}
it('accepts windows settled in group-key and committee batches and states what each charged', () => {
  expect(requireRecipientCoverage(fixture())).toEqual([
    {slot: hex('1'), nonce: 2n, kind: 'batch', charged: 20n},
    {slot: hex('2'), nonce: 5n, kind: 'batch', charged: 30n},
    {slot: hex('3'), nonce: 1n, kind: 'batch', charged: 40n},
  ])
  expect(requireRecipientCoverage({windows: [], batches: []})).toEqual([])
})
it('a zero root is acceptable only over windows that charged nothing', () => {
  const e = fixture()
  e.windows = [{...e.windows[2]!, amount: 0n}]
  e.batches = [{...e.batches[1]!, root: hex('0'), total: 0n, coveredCount: 1n}]
  expect(requireRecipientCoverage(e)).toEqual([{slot: hex('3'), nonce: 1n, kind: 'batch', charged: 0n}])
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
