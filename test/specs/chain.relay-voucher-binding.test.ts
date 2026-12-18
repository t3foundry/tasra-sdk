// What a sponsor intent and a voucher must bind before a wallet is asked or a relayer is sent
// anything: each check is driven alone, so one that stops working cannot hide behind its neighbour.
import {afterEach, describe, expect, it, vi} from 'vitest'
import {sha256, type Address, type Hex} from 'viem'
import {assertVoucherBinding, assertVoucherIntentBinding, type RelayVoucher} from '../../src/chain/relayVoucher.js'
import {requestHash} from '../../src/oid4vp/binding.js'
import {bytesToHex, hexToBytes} from '../../src/crypto/hex.js'

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const slot = hash('77'), digest = hash('d1'), delegate = `0x${'ab'.repeat(20)}` as Address
const seconds = () => Math.floor(Date.now() / 1000)
const INTENT = 'Relay voucher intent does not bind this request and sponsorship slot', DOMAIN = 'Invalid relay voucher domain'
const VOUCHER = 'Relay voucher does not bind this request and sponsorship slot', MEMBERSHIP = 'Invalid relay voucher membership proof', UNPROVEN = 'Relay voucher signature lacks a membership proof'
afterEach(() => { vi.useRealTimers() })

function intentFor(chainId = 31337, at = slot, of = digest) {
  const now = seconds()
  return {operation: {chain_id: chainId, slot_id: at, action: 'relay', payload_digest: sha256(of), description: 'Sponsor this request', exp: now + 300} as Record<string, unknown>, operation_sig: `0x${'aa'.repeat(65)}`,
    delegation: {chain_id: chainId, slot_ids: [at], actions: ['relay'], delegate, nonce: 1, exp: now + 400, signature: `0x${'bb'.repeat(65)}`} as Record<string, unknown>,
    message_hex: of, sponsorship_slot: at}
}
function voucherFor(chainId = 31337, at = slot, of = digest): RelayVoucher {
  const now = seconds()
  return {compound_token: {token_type: 'JWT', seed: hash('01'), epoch: 1, slot_id: at, vp_hash: hash('02'), holder_hash: hash('03'), rule_hash: hash('04'),
    request_hash: bytesToHex(requestHash(chainId, hexToBytes(at), 'relay', hexToBytes(sha256(of)))), binding: 'holder_key', verifier_indexes: [0], iat: now, exp: now + 120,
    signatures: [{verifier_index: 0, signature: `0x${'ab'.repeat(64)}`}]}, verifier_proofs: [{verifier_index: 0, operator: delegate, pubkey: hash('05'), proof: []}]}
}

describe('a sponsor intent', () => {
  it('is accepted when it binds the digest, the chain and the approved slot', () => {
    expect(() => assertVoucherIntentBinding(intentFor(), {digest, chainId: 31337}, slot)).not.toThrow()
    // At each bound: 256 slots, 16 actions, a 4096-character description, an action name of 64 characters.
    const wide = intentFor()
    wide.delegation.slot_ids = [slot, ...Array.from({length: 255}, () => hash('78'))]
    wide.delegation.actions = ['relay', ...Array.from({length: 15}, () => 'a'.repeat(64))]
    wide.operation.description = 'd'.repeat(4096)
    expect(() => assertVoucherIntentBinding(wide, {digest, chainId: 31337}, slot)).not.toThrow()
  })

  it.each<[string, (intent: ReturnType<typeof intentFor>) => void]>([
    ['a description that is no text', i => { i.operation.description = 5 }],
    ['a description over 4096 characters', i => { i.operation.description = 'd'.repeat(4097) }],
    ['a fractional operation expiry', i => { i.operation.exp = seconds() + 300.5 }],
    ['slots that are no list', i => { i.delegation.slot_ids = slot }],
    ['more than 256 slots', i => { i.delegation.slot_ids = [slot, ...Array.from({length: 256}, () => hash('78'))] }],
    ['a slot that is no 32-byte value beside the approved one', i => { i.delegation.slot_ids = [slot, 'everything'] }],
    ['actions that are no list', i => { i.delegation.actions = 'relay' }],
    ['more than 16 actions', i => { i.delegation.actions = ['relay', ...Array.from({length: 16}, () => 'sign')] }],
    ['an action that is no text beside relay', i => { i.delegation.actions = ['relay', 5] }],
    ['an action name over 64 characters beside relay', i => { i.delegation.actions = ['relay', 'a'.repeat(65)] }],
    ['a delegate that is no address', i => { i.delegation.delegate = '0xab' }],
    ['a delegation signature that is not 65 bytes', i => { i.delegation.signature = '0xbb' }],
    ['a fractional delegation expiry', i => { i.delegation.exp = seconds() + 400.5 }],
    ['a fractional delegation nonce', i => { i.delegation.nonce = 1.5 }],
    ['a delegation nonce that is text', i => { i.delegation.nonce = '1' }],
  ])('is refused with %s', (_what, tamper) => {
    const intent = intentFor()
    tamper(intent)
    expect(() => assertVoucherIntentBinding(intent, {digest, chainId: 31337}, slot)).toThrow(INTENT)
  })

  it.each<[string, () => void]>([
    ['a slot that is no 32-byte value', () => assertVoucherIntentBinding(intentFor(31337, '0x77' as Hex), {digest, chainId: 31337}, '0x77' as Hex)],
    ['a digest that is no 32-byte value', () => assertVoucherIntentBinding(intentFor(31337, slot, '0xd1' as Hex), {digest: '0xd1' as Hex, chainId: 31337}, slot)],
    ['a fractional chain id', () => assertVoucherIntentBinding(intentFor(1.5), {digest, chainId: 1.5}, slot)],
    ['chain id zero', () => assertVoucherIntentBinding(intentFor(0), {digest, chainId: 0}, slot)],
  ])('is not even read for %s, however consistently the intent names it', (_what, check) => {
    expect(check).toThrow(DOMAIN)
  })
})

describe('a voucher', () => {
  it('is accepted when its token binds the digest, the chain and the approved slot', () => {
    expect(() => assertVoucherBinding(voucherFor(), {digest, chainId: 31337}, slot)).not.toThrow()
  })

  it.each<[string, () => void]>([
    ['a slot that is no 32-byte value', () => assertVoucherBinding(voucherFor(31337, hash('77')), {digest, chainId: 31337}, '0x77' as Hex)],
    ['a digest that is no 32-byte value', () => assertVoucherBinding(voucherFor(), {digest: '0xd1' as Hex, chainId: 31337}, slot)],
    ['a fractional chain id', () => assertVoucherBinding(voucherFor(), {digest, chainId: 1.5}, slot)],
    ['chain id zero', () => assertVoucherBinding(voucherFor(0), {digest, chainId: 0}, slot)],
  ])('is not even read for %s', (_what, check) => {
    expect(check).toThrow(DOMAIN)
  })

  // The clock stands still for these: a token's last valid second and its first invalid one are one apart.
  const NOW = 1_800_000_000
  const frozen = () => { vi.useFakeTimers({now: NOW * 1000, toFake: ['Date']}) }
  type Token = RelayVoucher['compound_token'] & Record<string, unknown>
  const check = (tamper: (voucher: RelayVoucher & Record<string, unknown>, token: Token) => void) => () => {
    const voucher = voucherFor() as RelayVoucher & Record<string, unknown>
    tamper(voucher, voucher.compound_token as Token)
    assertVoucherBinding(voucher, {digest, chainId: 31337}, slot)
  }
  const proofOf = (index: number) => ({verifier_index: index, operator: delegate, pubkey: hash('05'), proof: [] as Hex[]})

  it('is accepted at each bound: in its first and its last valid second, with 64 membership proofs of 32 steps, and with every signature proven', () => {
    frozen()
    expect(check((_v, t) => { t.iat = NOW; t.exp = NOW + 1 })).not.toThrow()
    expect(check((_v, t) => { t.iat = NOW - 3_600; t.exp = NOW + 1 })).not.toThrow()
    expect(check((v, t) => {
      t.verifier_indexes = Array.from({length: 64}, (_, i) => i)
      t.signatures = t.verifier_indexes.map(i => ({verifier_index: i, signature: `0x${'ab'.repeat(64)}`}))
      v.verifier_proofs = t.verifier_indexes.map(i => ({...proofOf(i), proof: Array.from({length: 32}, () => hash('0a'))}))
    })).not.toThrow()
    expect(check((v, t) => { t.verifier_indexes = [0, 0xffff_ffff]; t.signatures = [{verifier_index: 0xffff_ffff, signature: `0x${'ab'.repeat(64)}`}]; v.verifier_proofs = [proofOf(0xffff_ffff)] })).not.toThrow()
    expect(check(v => { v.evidence_ct = 'c'.repeat(65_536) })).not.toThrow()
  })

  it.each<[string, (voucher: RelayVoucher & Record<string, unknown>, token: Token) => void]>([
    ['a token for another slot', (_v, t) => { t.slot_id = hash('78') }],
    ['a token for another request', (_v, t) => { t.request_hash = hash('d2') }],
    ['a token without a request hash', (_v, t) => { delete t.request_hash }],
    ['a token that is not bound to the holder\'s key: unbound', (_v, t) => { t.binding = 'unbound' }],
    ['a token that is not bound to the holder\'s key: asserted by the issuer', (_v, t) => { t.binding = 'issuer_asserted' }],
    ['a token that names no binding', (_v, t) => { delete t.binding }],
    ['a token of another type', (_v, t) => { t.token_type = 'SD-JWT' as never }],
    ['a token scoped to an identity', (_v, t) => { t.identity_hash = hash('09') }],
    ['a token that expired a second ago', (_v, t) => { t.iat = NOW - 60; t.exp = NOW - 1 }],
    ['a token that expires in this very second', (_v, t) => { t.iat = NOW - 60; t.exp = NOW }],
    ['a token issued a second from now', (_v, t) => { t.iat = NOW + 1; t.exp = NOW + 120 }],
    ['a fractional expiry', (_v, t) => { t.exp = NOW + 120.5 }],
    ['a fractional issue time', (_v, t) => { t.iat = NOW - 0.5 }],
    ['epoch zero', (_v, t) => { t.epoch = 0 }],
    ['a fractional epoch', (_v, t) => { t.epoch = 1.5 }],
    ['membership proofs that are no list', v => { v.verifier_proofs = {0: proofOf(0)} as never }],
    ['no membership proof', v => { v.verifier_proofs = [] }],
    ['65 membership proofs', (v, t) => { t.verifier_indexes = Array.from({length: 65}, (_, i) => i); v.verifier_proofs = t.verifier_indexes.map(proofOf) }],
  ])('is refused with %s', (_what, tamper) => {
    frozen()
    expect(check(tamper)).toThrow(VOUCHER)
  })

  it.each<[string, (voucher: RelayVoucher & Record<string, unknown>) => void]>([
    ['a proof that is no object', v => { v.verifier_proofs = [proofOf(0), 'proof' as never] }],
    ['a fractional member index', v => { v.verifier_proofs = [proofOf(0), proofOf(1.5)] }],
    ['a member index beyond 32 bits', v => { v.verifier_proofs = [proofOf(0), proofOf(0x1_0000_0000)] }],
    ['the same member twice', v => { v.verifier_proofs = [proofOf(0), proofOf(0)] }],
    ['an operator that is no address', v => { v.verifier_proofs = [{...proofOf(0), operator: '0xab' as Address}] }],
    ['a member key that is no 32-byte value', v => { v.verifier_proofs = [{...proofOf(0), pubkey: '0x05' as Hex}] }],
    ['proof steps that are no list', v => { v.verifier_proofs = [{...proofOf(0), proof: hash('0a') as never}] }],
    ['33 proof steps', v => { v.verifier_proofs = [{...proofOf(0), proof: Array.from({length: 33}, () => hash('0a'))}] }],
    ['a proof step that is no 32-byte value', v => { v.verifier_proofs = [{...proofOf(0), proof: [hash('0a'), '0x0a' as Hex]}] }],
  ])('is refused with %s among its membership proofs', (_what, tamper) => {
    expect(check(tamper)).toThrow(MEMBERSHIP)
  })

  it.each<[string, (voucher: RelayVoucher & Record<string, unknown>, token: Token) => void]>([
    // Both signers are in the token's committee; the voucher proves the membership of one only.
    ['a signature by a member whose membership it does not prove', (_v, t) => { t.verifier_indexes = [0, 1]; t.signatures = [...t.signatures, {verifier_index: 1, signature: `0x${'ab'.repeat(64)}`}] }],
    ['a proof for another member than the one that signed', (v, t) => { t.verifier_indexes = [0, 1]; v.verifier_proofs = [proofOf(1)] }],
    ['a signature that is not 64 bytes', (_v, t) => { t.signatures = [{verifier_index: 0, signature: `0x${'ab'.repeat(63)}`}] }],
    ['a signature that is no hex', (_v, t) => { t.signatures = [{verifier_index: 0, signature: 'signed'}] }],
  ])('is refused with %s', (_what, tamper) => {
    expect(check(tamper)).toThrow(UNPROVEN)
  })

  it('is refused as a whole when it is no object, carries a member nobody defined, names a payment, or carries evidence that is no bounded text', () => {
    expect(() => assertVoucherBinding('voucher', {digest, chainId: 31337}, slot)).toThrow('Invalid relay voucher')
    expect(() => assertVoucherBinding(null, {digest, chainId: 31337}, slot)).toThrow('Invalid relay voucher')
    expect(check(v => { v.session = 'x' })).toThrow('Unexpected relay voucher field')
    // The network bills metered only: a token that names a payment is not one this SDK asked for.
    expect(check((_v, t) => { t.payment_hash = hash('0b') })).toThrow('carries an unexpected payment')
    expect(check((_v, t) => { t.payment = {amount: '1'} })).toThrow('carries an unexpected payment')
    expect(check(v => { v.evidence_ct = 5 as never })).toThrow('Invalid relay voucher evidence')
    expect(check(v => { v.evidence_ct = 'c'.repeat(65_537) })).toThrow('Invalid relay voucher evidence')
  })
})

