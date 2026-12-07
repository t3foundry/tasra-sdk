// Creator-signed presentation DELEGATION (EIP-712), checked against the network's construction.
//
// Source (keykeeper-network origin/develop 6dd600d):
//   crates/protocol/keykeeper-eth/src/presentation_auth.rs
//     :69-76   sol! struct PresentationDelegation { uint256 chainId; bytes32[] slotIds;
//              address delegate; string[] actions; uint256 exp; uint256 nonce; }
//     :80,82   EIP712_NAME = "Keykeeper Presentation", EIP712_VERSION = "1"
//     :107-114 domain(): eip712_domain!{name, version, chain_id, verifying_contract: KeyRegistry}
//     :132-148 delegation_signing_hash = PresentationDelegation.eip712_signing_hash(&domain)
//     :151-157 recover_signer: 65-byte r||s||v, secp256k1 recovery from the prehash
//     :319-342 chain must equal the operation's; now < exp <= now + delegation_max_secs
//     :236-237 DEFAULT_DELEGATION_MAX_SECS = 30 days
//   crates/protocol/keykeeper-eth/src/presentation_auth/wire.rs :69-106 DelegationDto
//     (1..=64 slot_ids, 1..=8 actions, 65-byte signature)
//
// ⚠ NO SERVER VECTOR EXISTS. The network's tests sign delegations with random keys
// (presentation_auth.rs:697-807) and its only "conformance vector" (:862-878) is for the
// OPERATION hash and asserts only length and determinism, not bytes. So the evidence is:
//   1. the type hash equals keccak-256 of the type string transcribed from the sol! struct;
//   2. a hand-rolled EIP-712 encoder (independent Keccak from test/support) built from that
//      struct, ethers' TypedDataEncoder, and the SDK (viem) agree on the digest, using the
//      network test fixtures (KR=[0xaa;20], CHAIN 43112, NOW 1_800_000_000, delegation_for:
//      slots [0x11;32],[0x33;32], actions sign,decrypt, exp NOW+86400, nonce 1; :629-674);
//   3. a signature recovers (ethers) to the signer, and every field changes the digest.
// The pinned digest is an SDK-computed regression value, not a server vector.
//
// Run: tsx test/oid4vp.presentation-delegation.ts — exits non-zero on any failure.

import {TypedDataEncoder, verifyTypedData} from 'ethers'
import {privateKeyToAccount} from 'viem/accounts'
import {
  PRESENTATION_DELEGATION_MAX_SECS,
  PRESENTATION_DELEGATION_TYPE,
  PRESENTATION_DELEGATION_TYPES,
  presentationDelegationTypedData,
  signPresentationDelegation,
  type DelegationInput,
} from '../src/oid4vp/verifier-agent.ts'
import {keccak256} from './support/ownerSignatureReference.ts'

let passed = 0
const failures: string[] = []
function ok(name: string, cond: boolean, detail = ''): void {
  if (cond) passed++
  else failures.push(name + (detail ? ` — ${detail}` : ''))
}
function eq(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  ok(name, a === b, `got ${a}, want ${b}`)
}
function throwsWith(name: string, re: RegExp, run: () => unknown): void {
  try {
    run()
    ok(name, false, 'did not throw')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    ok(name, re.test(message), `message was ${JSON.stringify(message)}`)
  }
}
async function rejectsWith(name: string, re: RegExp, run: () => Promise<unknown>): Promise<void> {
  try {
    await run()
    ok(name, false, 'did not throw')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    ok(name, re.test(message), `message was ${JSON.stringify(message)}`)
  }
}
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex')
const k = (s: string | Uint8Array): Buffer => keccak256(typeof s === 'string' ? Buffer.from(s, 'utf8') : s)
const u256 = (n: bigint): Buffer => Buffer.from(n.toString(16).padStart(64, '0'), 'hex')
const addr32 = (a: string): Buffer => Buffer.concat([Buffer.alloc(12), Buffer.from(a.slice(2), 'hex')])

// The network fixtures (presentation_auth.rs:629-674); the delegate there is random, so a fixed one.
const KR = `0x${'aa'.repeat(20)}` as const
const CHAIN = 43112
const NOW = 1_800_000_000
const DELEGATE = `0x${'33'.repeat(20)}` as const // wire.rs:151 fixture delegate
const fixture: DelegationInput = {
  chainId: CHAIN, keyRegistry: KR, delegate: DELEGATE,
  slotIds: [`0x${'11'.repeat(32)}`, `0x${'33'.repeat(32)}`], actions: ['sign', 'decrypt'],
  exp: NOW + 24 * 3600, nonce: 1, nowSecs: NOW,
}

/** EIP-712 by hand, field by field from the sol! struct (presentation_auth.rs:69-76). */
function handRolledDigest(d: {chainId: number; slotIds: string[]; delegate: string; actions: string[]; exp: number; nonce: number}, kr: string): Buffer {
  // alloy eip712_domain!{name, version, chain_id, verifying_contract} (:107-114)
  const domainType = 'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'
  const domainSeparator = k(Buffer.concat([k(domainType), k('Keykeeper Presentation'), k('1'), u256(BigInt(d.chainId)), addr32(kr)]))
  const structHash = k(Buffer.concat([
    k('PresentationDelegation(uint256 chainId,bytes32[] slotIds,address delegate,string[] actions,uint256 exp,uint256 nonce)'),
    u256(BigInt(d.chainId)), // uint256 chainId
    k(Buffer.concat(d.slotIds.map(s => Buffer.from(s.slice(2), 'hex')))), // bytes32[]: keccak(concat elements)
    addr32(d.delegate), // address, left-padded
    k(Buffer.concat(d.actions.map(a => k(a)))), // string[]: keccak(concat keccak(utf8(each)))
    u256(BigInt(d.exp)),
    u256(BigInt(d.nonce)),
  ]))
  return k(Buffer.concat([Buffer.from('1901', 'hex'), domainSeparator, structHash]))
}

// ─── the type definition matches the Rust struct ──────────────────────────────
{
  eq('field order and types match presentation_auth.rs:69-76', PRESENTATION_DELEGATION_TYPES.PresentationDelegation.map(f => `${f.type} ${f.name}`),
    ['uint256 chainId', 'bytes32[] slotIds', 'address delegate', 'string[] actions', 'uint256 exp', 'uint256 nonce'])
  eq('the exported type string is the canonical encodeType', PRESENTATION_DELEGATION_TYPE,
    'PresentationDelegation(uint256 chainId,bytes32[] slotIds,address delegate,string[] actions,uint256 exp,uint256 nonce)')
  eq('ethers derives the same encodeType from the SDK types', TypedDataEncoder.from(structuredClone(PRESENTATION_DELEGATION_TYPES) as never).encodeType('PresentationDelegation'), PRESENTATION_DELEGATION_TYPE)
  // keccak256 of the transcribed type string, computed with the independent Keccak and pinned.
  eq('type hash = keccak256(type string)', hex(k(PRESENTATION_DELEGATION_TYPE)), '1d8566c331ed256172b83ed1b4241bbab486b23c42938201a0b296accdec5148')
  eq('30-day cap matches DEFAULT_DELEGATION_MAX_SECS (:236-237)', PRESENTATION_DELEGATION_MAX_SECS, 2_592_000)
}

// ─── the digest: hand-rolled = ethers = SDK ───────────────────────────────────
{
  const {typedData, delegation, digest} = presentationDelegationTypedData(fixture)
  eq('domain is Keykeeper Presentation v1, chain-bound, KeyRegistry as verifyingContract', typedData.domain,
    {name: 'Keykeeper Presentation', version: '1', chainId: CHAIN, verifyingContract: KR})
  eq('primary type', typedData.primaryType, 'PresentationDelegation')
  const expected = handRolledDigest({chainId: CHAIN, slotIds: [`0x${'11'.repeat(32)}`, `0x${'33'.repeat(32)}`], delegate: DELEGATE, actions: ['sign', 'decrypt'], exp: NOW + 86400, nonce: 1}, KR)
  eq('SDK digest equals the hand-rolled EIP-712 encoding', hex(digest), hex(expected))
  const ethersDigest = TypedDataEncoder.hash(typedData.domain, structuredClone(PRESENTATION_DELEGATION_TYPES) as never, typedData.message)
  eq('ethers TypedDataEncoder agrees', ethersDigest.slice(2), hex(expected))
  eq('digest regression value (SDK-computed, not a server vector)', hex(digest), '16ad4d9ca311d485bc23f17db0be527234d690467ce737a0e37ac57be75d8b2a')
  eq('wire form matches DelegationDto field names and order (wire.rs:69-78)', Object.keys(delegation), ['chain_id', 'slot_ids', 'delegate', 'actions', 'exp', 'nonce'])
  eq('wire values', delegation, {chain_id: CHAIN, slot_ids: [`0x${'11'.repeat(32)}`, `0x${'33'.repeat(32)}`], delegate: DELEGATE, actions: ['sign', 'decrypt'], exp: NOW + 86400, nonce: 1})
  eq('byte slot ids and mixed-case hex give the same digest', hex(presentationDelegationTypedData({...fixture, slotIds: [new Uint8Array(32).fill(0x11), `0x${'33'.repeat(32)}`], delegate: DELEGATE.toUpperCase().replace('0X', '0x') as `0x${string}`}).digest), hex(digest))

  // Every signed field changes the digest.
  const base = hex(digest)
  const differs = (name: string, patch: Partial<DelegationInput>): void => ok(`mutating ${name} changes the digest`, hex(presentationDelegationTypedData({...fixture, ...patch}).digest) !== base)
  differs('chainId', {chainId: 43113})
  differs('keyRegistry', {keyRegistry: `0x${'ab'.repeat(20)}`})
  differs('a slot id', {slotIds: [`0x${'11'.repeat(32)}`, `0x${'34'.repeat(32)}`]})
  differs('slot order', {slotIds: [`0x${'33'.repeat(32)}`, `0x${'11'.repeat(32)}`]})
  differs('delegate', {delegate: `0x${'34'.repeat(20)}`})
  differs('actions', {actions: ['sign']})
  differs('exp', {exp: NOW + 86401})
  differs('nonce', {nonce: 2})
}

// ─── signing: secp256k1, recovers to the creator ──────────────────────────────
{
  const creator = privateKeyToAccount(`0x${'01'.repeat(32)}`)
  const signed = await signPresentationDelegation(creator, fixture)
  eq('signature is 65 bytes r||s||v', signed.signature.length, 2 + 130)
  const {typedData} = presentationDelegationTypedData(fixture)
  eq('ethers recovers the creator from the wire delegation', verifyTypedData(typedData.domain, structuredClone(PRESENTATION_DELEGATION_TYPES) as never, typedData.message, signed.signature).toLowerCase(), creator.address.toLowerCase())
  const impostor = {address: creator.address, signTypedData: (t: Parameters<typeof creator.signTypedData>[0]) => privateKeyToAccount(`0x${'02'.repeat(32)}`).signTypedData(t)}
  await rejectsWith('a signature by another key is refused locally', /does not recover to the creator/, () => signPresentationDelegation(impostor, fixture))
  const viaContract = await signPresentationDelegation(impostor, fixture, {creatorIsContract: true})
  eq('creatorIsContract skips recovery (ERC-1271 is judged on chain)', viaContract.signature.length, 132)
  await rejectsWith('a non-65-byte signature is refused', /65 bytes/, () => signPresentationDelegation({address: creator.address, signTypedData: async () => `0x${'00'.repeat(64)}`}, fixture, {creatorIsContract: true}))
}

// ─── the wire and policy bounds the network enforces ──────────────────────────
{
  throwsWith('exp beyond 30 days is refused', /30 days/, () => presentationDelegationTypedData({...fixture, exp: NOW + PRESENTATION_DELEGATION_MAX_SECS + 1}))
  eq('exp exactly 30 days ahead is accepted', presentationDelegationTypedData({...fixture, exp: NOW + PRESENTATION_DELEGATION_MAX_SECS}).delegation.exp, NOW + PRESENTATION_DELEGATION_MAX_SECS)
  throwsWith('an expired delegation is refused', /in the future/, () => presentationDelegationTypedData({...fixture, exp: NOW}))
  eq('default lifetime is one day', presentationDelegationTypedData({...fixture, exp: undefined}).delegation.exp, NOW + 86400)
  throwsWith('no slots is refused', /1 to 64/, () => presentationDelegationTypedData({...fixture, slotIds: []}))
  throwsWith('65 slots is refused', /1 to 64/, () => presentationDelegationTypedData({...fixture, slotIds: Array.from({length: 65}, () => `0x${'11'.repeat(32)}` as const)}))
  throwsWith('a short slot id is refused', /32 bytes/, () => presentationDelegationTypedData({...fixture, slotIds: [`0x${'11'.repeat(31)}`]}))
  throwsWith('no actions is refused', /1 to 8/, () => presentationDelegationTypedData({...fixture, actions: []}))
  throwsWith('9 actions is refused', /1 to 8/, () => presentationDelegationTypedData({...fixture, actions: Array.from({length: 9}, () => 'sign')}))
  throwsWith('a malformed delegate is refused', /delegate/, () => presentationDelegationTypedData({...fixture, delegate: '0x1234'}))
  throwsWith('a negative nonce is refused', /nonce/, () => presentationDelegationTypedData({...fixture, nonce: -1}))
}

if (failures.length > 0) {
  console.error(`✗ oid4vp.presentation-delegation: ${failures.length} failed of ${passed + failures.length}:`)
  for (const f of failures) console.error('   - ' + f)
  process.exit(1)
}
console.log(`✓ oid4vp.presentation-delegation: ${passed} checks passed`)
