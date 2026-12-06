// post-quantum client-side data envelopes. No keeper reconstructs the wrapping secret.
import {bls12_381} from '@noble/curves/bls12-381'
import {chacha20poly1305} from '@noble/ciphers/chacha'
import {sha256} from '@noble/hashes/sha256'
import {hkdf} from '@noble/hashes/hkdf'
import {randomBytes} from '@noble/hashes/utils'
import {assembleKey, leToScalar, scalarToLe} from './kem.js'
import {ibeEncrypt, ibeCombineDecrypt, type IbeCiphertext, type IbeDecryptionShare, type IbeVerifyingShares} from './ibe.js'
import {be64, concat, sealHybrid, validateHybridPublicKey, type HybridSealed} from './pq.js'
import {bytesToHex} from './hex.js'
import {requireAuthenticatedRoster, type AuthenticatedPqRoster} from '../internal/pqRosterTrust.js'

const utf8 = (s: string) => new TextEncoder().encode(s)
const envelopeMagic = utf8('KKPQ-envelope\x01')
const dataMagic = utf8('KKPQ-data\x01')
const contextDomain = utf8('keykeeper:pq-data-context:v1')
const {Fr} = bls12_381.fields
const MAX_HEADER = 80 * 1024
const MAX_DATA = 1024 * 1024
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])
const u16 = (n: number) => {
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error('invalid u16')
  return new Uint8Array([n >>> 8, n & 255])
}
const u32 = (n: number) => {const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b}
function fixed(bytes: Uint8Array, size: number, nonzero = false): Uint8Array {
  if (bytes.length !== size || (nonzero && bytes.every(b => b === 0))) throw new Error('invalid PQ field')
  return bytes
}
class Reader {
  private offset = 0
  constructor(private readonly bytes: Uint8Array) {}
  take(n: number): Uint8Array {
    if (n < 0 || this.offset + n > this.bytes.length) throw new Error('truncated PQ encoding')
    const b = this.bytes.slice(this.offset, this.offset + n); this.offset += n; return b
  }
  prefix(expected: Uint8Array) {if (!eq(this.take(expected.length), expected)) throw new Error('unsupported PQ encoding')}
  u16() {const b = this.take(2); return new DataView(b.buffer).getUint16(0)}
  u32() {const b = this.take(4); return new DataView(b.buffer).getUint32(0)}
  u64() {const b = this.take(8); return new DataView(b.buffer).getBigUint64(0)}
  rest() {return this.take(this.bytes.length - this.offset)}
  end() {if (this.offset !== this.bytes.length) throw new Error('trailing PQ bytes')}
}

export type PqAuthorization = {kind: 'confidentiality-only'} | {kind: 'required'; ruleHash: Uint8Array; trustRoot: Uint8Array; minimumQuorum: number}
/** Immutable application and authorization scope authenticated by the record. */
export interface PqDataContext {
  /** Deployment chain identifier. */
  chainId: bigint
  /** 20-byte KeyRegistry address. */
  registry: Uint8Array
  /** 32-byte BLS slot identifier. */
  slot: Uint8Array
  /** Canonical BLS key epoch; resharing preserves it. */
  epoch: bigint
  /** Fresh 32-byte document identity. */
  documentId: Uint8Array
  /** Exact UTF-8 IBE identity authorized by the slot rule. */
  identity: string
  /** Authenticated release policy; only confidentiality-only is currently available. */
  authorization: PqAuthorization
}
/** Original keeper recipient roster, committed into every protected header. */
export interface PqRoster {
  /** Deployment chain identifier. */
  chainId: bigint
  /** 20-byte KeyRegistry address. */
  registry: Uint8Array
  /** 32-byte BLS slot identifier. */
  slot: Uint8Array
  /** Canonical BLS key epoch; resharing preserves it. */
  epoch: bigint
  /** Membership version at encryption or rewrap. */
  committeeVersion: bigint
  /** Minimum number of distinct original PQ contributions. */
  threshold: number
  /** Independently authenticated original operator keys, indexed by nonzero u16 ID. */
  members: ReadonlyMap<number, Uint8Array>
}
interface WrappedShare {operator: number; commitment: Uint8Array; sealed: HybridSealed}
interface Envelope {roster: Uint8Array; id: Uint8Array; context: Uint8Array; shares: WrappedShare[]; nonce: Uint8Array; ciphertext: Uint8Array}
export interface PqDataHeader {context: PqDataContext; classical: IbeCiphertext; envelope: Envelope}
export interface PqProtectedData {header: Uint8Array; nonce: Uint8Array; ciphertext: Uint8Array}
/** A sensitive opened PQ contribution; erase bytes after use. */
export interface PqContribution {
  /** Original on-chain operator identifier. */
  operator: number
  /** Two canonical scalar shares, 64 bytes; held only by the authorized client. */
  bytes: Uint8Array
}

function encodeContext(c: PqDataContext): Uint8Array {
  const identity = utf8(c.identity)
  if (c.chainId <= 0n || c.epoch < 0n || identity.length === 0 || identity.length > 1024 || identity.includes(0) || new TextDecoder('utf-8', {fatal: true}).decode(identity) !== c.identity) throw new Error('invalid PQ context')
  if (c.authorization.kind === 'required' && (!Number.isInteger(c.authorization.minimumQuorum) || c.authorization.minimumQuorum < 1 || c.authorization.minimumQuorum > 50)) throw new Error('invalid PQ minimum quorum')
  const policy = c.authorization.kind === 'confidentiality-only' ? new Uint8Array([0]) : c.authorization.kind === 'required' ? concat(new Uint8Array([1]), fixed(c.authorization.ruleHash, 32, true), fixed(c.authorization.trustRoot, 32, true), u16(c.authorization.minimumQuorum)) : (() => {throw new Error('unknown PQ policy')})()
  return concat(contextDomain, be64(c.chainId), fixed(c.registry, 20, true), fixed(c.slot, 32, true), be64(c.epoch), fixed(c.documentId, 32, true), u16(identity.length), identity, policy)
}
function decodeContext(bytes: Uint8Array): PqDataContext {
  const r = new Reader(bytes); r.prefix(contextDomain)
  const chainId = r.u64(), registry = r.take(20), slot = r.take(32), epoch = r.u64(), documentId = r.take(32)
  const identity = new TextDecoder('utf-8', {fatal: true}).decode(r.take(r.u16()))
  const tag = r.take(1)[0]
  const authorization: PqAuthorization = tag === 0 ? {kind: 'confidentiality-only'} : tag === 1 ? {kind: 'required', ruleHash: r.take(32), trustRoot: r.take(32), minimumQuorum: r.u16()} : (() => {throw new Error('unknown PQ policy')})()
  r.end()
  const c = {chainId, registry, slot, epoch, documentId, identity, authorization}
  encodeContext(c)
  return c
}
export function pqRosterBytes(roster: PqRoster): Uint8Array {
  const members = [...roster.members].sort(([a], [b]) => a - b)
  if (roster.chainId <= 0n || roster.threshold < 1 || roster.threshold > members.length || members.length > 50) throw new Error('invalid PQ roster')
  const classical = new Set<string>(), pq = new Set<string>()
  for (const [id, key] of members) {
    if (id === 0) throw new Error('invalid PQ operator')
    u16(id); fixed(key, 1216)
    const a = bytesToHex(key.subarray(0, 32)), b = bytesToHex(key.subarray(32))
    if (classical.has(a) || pq.has(b)) throw new Error('duplicated PQ key component')
    classical.add(a); pq.add(b)
  }
  return concat(utf8('KKPQ-roster\x01'), new Uint8Array([1]), be64(roster.chainId), fixed(roster.registry, 20, true), fixed(roster.slot, 32, true), be64(roster.epoch), be64(roster.committeeVersion), u16(roster.threshold), u16(members.length), ...members.flatMap(([id, key]) => [u16(id), key]))
}
export function pqRosterCommitment(roster: PqRoster): Uint8Array {return sha256(concat(utf8('keykeeper:pq-key-roster:v1'), pqRosterBytes(roster)))}
export function decodePqRoster(encoded: Uint8Array): PqRoster {
  if (encoded.length > 100_000) throw new Error('PQ roster too large')
  const r = new Reader(encoded); r.prefix(utf8('KKPQ-roster\x01')); r.prefix(new Uint8Array([1]))
  const chainId=r.u64(),registry=r.take(20),slot=r.take(32),epoch=r.u64(),committeeVersion=r.u64(),threshold=r.u16(),count=r.u16()
  if (count < 1 || count > 50) throw new Error('invalid PQ roster count')
  const members=new Map<number,Uint8Array>();let previous=0
  for(let i=0;i<count;i++){const id=r.u16();if(id<=previous)throw new Error('noncanonical PQ roster');previous=id;members.set(id,r.take(1216))}
  r.end()
  const roster={chainId,registry,slot,epoch,committeeVersion,threshold,members}
  pqRosterBytes(roster)
  for (const key of members.values()) validateHybridPublicKey(key)
  return roster
}
function snapshotRoster(roster: PqRoster): PqRoster {
  pqRosterBytes(roster)
  return {...roster, registry: roster.registry.slice(), slot: roster.slot.slice(), members: new Map([...roster.members].map(([id, key]) => [id, key.slice()]))}
}
function checkScope(c: PqDataContext, r: PqRoster) {
  if (c.chainId !== r.chainId || c.epoch !== r.epoch || !eq(c.registry, r.registry) || !eq(c.slot, r.slot)) throw new Error('PQ roster scope mismatch')
}
function envelopeHeader(e: Envelope): Uint8Array {
  return concat(envelopeMagic, e.roster, e.id, e.context, u16(e.shares.length), ...e.shares.flatMap(s => [u16(s.operator), s.commitment, s.sealed.enc, s.sealed.ciphertext]))
}
export function pqEnvelopeDigest(header: PqDataHeader): Uint8Array {return sha256(concat(utf8('keykeeper:pq-envelope-header:v1'), envelopeHeader(header.envelope)))}
function shareContext(e: Envelope, operator: number): Uint8Array {return concat(utf8('keykeeper:pq-envelope-share:v1'), e.roster, e.id, e.context, u16(operator))}
function shareCommitment(e: Envelope, operator: number, bytes: Uint8Array): Uint8Array {return sha256(concat(utf8('keykeeper:pq-envelope-share-commitment:v1'), shareContext(e, operator), bytes))}
function wrappingContext(c: PqDataContext, ct: IbeCiphertext): Uint8Array {
  return sha256(concat(utf8('keykeeper:pq-data-wrap:v1'), sha256(encodeContext(c)), fixed(ct.u, 96), fixed(ct.nonce, 12), fixed(ct.aeadCt, 48)))
}
export function encodePqDataHeader(h: PqDataHeader): Uint8Array {
  const c = encodeContext(h.context), e = h.envelope
  const bytes = concat(dataMagic, u16(c.length), c, h.classical.u, h.classical.nonce, h.classical.aeadCt, envelopeHeader(e), e.nonce, u32(e.ciphertext.length), e.ciphertext)
  // Validate caller-created objects through the same bounded canonical decoder.
  decodePqDataHeader(bytes)
  return bytes
}
export function decodePqDataHeader(bytes: Uint8Array): PqDataHeader {
  if (bytes.length > MAX_HEADER) throw new Error('PQ header too large')
  const r = new Reader(bytes); r.prefix(dataMagic)
  const context = decodeContext(r.take(r.u16()))
  const classical = {u: r.take(96), nonce: r.take(12), aeadCt: r.take(48)}
  r.prefix(envelopeMagic)
  const roster = r.take(32), id = r.take(32), binding = r.take(32), count = r.u16()
  if (count < 1 || count > 50) throw new Error('invalid PQ recipient count')
  const shares: WrappedShare[] = []
  let previous = 0
  for (let i = 0; i < count; i++) {
    const operator = r.u16()
    if (operator <= previous) throw new Error('noncanonical PQ recipients')
    previous = operator
    shares.push({operator, commitment: r.take(32), sealed: {enc: r.take(1120), ciphertext: r.take(96)}})
  }
  const nonce = r.take(12)
  if (r.u32() !== 48) throw new Error('invalid wrapped DEK')
  const ciphertext = r.take(48); r.end()
  const envelope = {roster, id, context: binding, shares, nonce, ciphertext}
  if (!eq(binding, wrappingContext(context, classical))) throw new Error('PQ context mismatch')
  return {context, classical, envelope}
}
export function pqDataHeaderDigest(encoded: Uint8Array): Uint8Array {
  decodePqDataHeader(encoded)
  return sha256(concat(utf8('keykeeper:pq-data-header:v1'), encoded))
}
export function pqReleaseContext(encoded: Uint8Array, operator: number, requestHash: Uint8Array): Uint8Array {
  const h = decodePqDataHeader(encoded)
  const context = pqReleaseContexts(h, requestHash).get(operator)
  if (!context) throw new Error('unknown PQ recipient')
  return context
}
/** Prepare all reply contexts from one already-validated header and one digest. */
export function pqReleaseContexts(header: PqDataHeader, requestHash: Uint8Array): ReadonlyMap<number, Uint8Array> {
  const digest = pqEnvelopeDigest(header)
  fixed(requestHash, 32)
  return new Map(header.envelope.shares.map(s => [s.operator,
    concat(utf8('keykeeper:pq-envelope-release:v1'), digest, u16(s.operator), requestHash)]))
}
/** Validate an opened PQ contribution before counting it toward a quorum. */
export function validatePqContribution(header: PqDataHeader, operator: number, bytes: Uint8Array): void {
  const original = header.envelope.shares.find(s => s.operator === operator)
  if (!original || bytes.length !== 64 || !eq(original.commitment, shareCommitment(header.envelope, operator, bytes))) throw new Error('invalid PQ contribution')
  leToScalar(bytes.subarray(0, 32)); leToScalar(bytes.subarray(32))
}

function randomScalar(): bigint {
  // Rejection sampling over the existing BLS scalar field; no group commitments.
  const bytes = new Uint8Array(32)
  try {for (;;) {bytes.set(randomBytes(32)); try {return leToScalar(bytes)} catch { /* resample */ }}}
  finally {bytes.fill(0)}
}
function evaluate(poly: bigint[], id: number): Uint8Array {
  let result = 0n
  for (let i = poly.length - 1; i >= 0; i--) result = Fr.add(Fr.mul(result, BigInt(id)), poly[i]!)
  return scalarToLe(result)
}
async function wrap(c: PqDataContext, roster: PqRoster, mpk: Uint8Array, dek: Uint8Array): Promise<Uint8Array> {
  checkScope(c, roster)
  const half = randomBytes(32)
  const polys = [Array.from({length: roster.threshold}, randomScalar), Array.from({length: roster.threshold}, randomScalar)]
  const secret = concat(scalarToLe(polys[0]![0]!), scalarToLe(polys[1]![0]!), half)
  let key: Uint8Array | undefined
  try {
    const classical = ibeEncrypt(mpk, utf8(c.identity), half)
    const e: Envelope = {roster: pqRosterCommitment(roster), id: randomBytes(32), context: wrappingContext(c, classical), shares: [], nonce: randomBytes(12), ciphertext: new Uint8Array()}
    for (const [operator, publicKey] of [...roster.members].sort(([a], [b]) => a - b)) {
      const parts = polys.map(p => evaluate(p, operator))
      const bytes = concat(...parts); parts.forEach(p => p.fill(0))
      try {
        const commitment = shareCommitment(e, operator, bytes)
        const sealed = await sealHybrid(publicKey, concat(shareContext(e, operator), commitment), bytes)
        e.shares.push({operator, commitment, sealed})
      } finally {bytes.fill(0)}
    }
    const header = {context: c, classical, envelope: e}, digest = pqEnvelopeDigest(header)
    key = hkdf(sha256, secret, digest, utf8('keykeeper:pq-ibe-envelope-data-key:v1'), 32)
    e.ciphertext = chacha20poly1305(key, e.nonce, digest).encrypt(dek)
    return encodePqDataHeader(header)
  } finally {half.fill(0); secret.fill(0); key?.fill(0); polys.forEach(p => p.fill(0n))}
}
function unwrap(h: PqDataHeader, roster: PqRoster, verifying: IbeVerifyingShares, classical: IbeDecryptionShare[], pq: PqContribution[]): Uint8Array {
  checkScope(h.context, roster)
  if (!eq(h.envelope.roster, pqRosterCommitment(roster)) || !eq(h.envelope.context, wrappingContext(h.context, h.classical)) || h.envelope.shares.length !== roster.members.size || h.envelope.shares.some(s => !roster.members.has(s.operator))) throw new Error('PQ roster mismatch')
  if (pq.length < roster.threshold || pq.length > roster.members.size) throw new Error('insufficient distinct PQ recipients')
  const seen = new Set<number>()
  for (const s of pq) {
    const original = h.envelope.shares.find(o => o.operator === s.operator)
    if (!original || seen.has(s.operator) || s.bytes.length !== 64 || !eq(original.commitment, shareCommitment(h.envelope, s.operator, s.bytes))) throw new Error('invalid PQ contribution')
    leToScalar(s.bytes.subarray(0, 32)); leToScalar(s.bytes.subarray(32))
    seen.add(s.operator)
  }
  const half = ibeCombineDecrypt(verifying, classical, h.classical, utf8(h.context.identity))
  const secret = new Uint8Array(96)
  let key: Uint8Array | undefined
  try {
    fixed(half, 32); secret.set(half, 64)
    for (const offset of [0, 32]) {
      const parts = pq.map(s => ({id: s.operator, bytes: s.bytes.slice(offset, offset + 32)}))
      let reconstructed: Uint8Array | undefined
      try {reconstructed = assembleKey(parts); secret.set(reconstructed, offset)}
      finally {parts.forEach(p => p.bytes.fill(0)); reconstructed?.fill(0)}
    }
    const digest = pqEnvelopeDigest(h)
    key = hkdf(sha256, secret, digest, utf8('keykeeper:pq-ibe-envelope-data-key:v1'), 32)
    return chacha20poly1305(key, h.envelope.nonce, digest).decrypt(h.envelope.ciphertext)
  } finally {half.fill(0); secret.fill(0); key?.fill(0)}
}

/** Encrypt with a fresh DEK. This bounded body format uses single-shot ChaCha20-Poly1305.
 * It is separate from the existing chunked AES-GCM IBE blob format.
 */
export async function encryptPqData(context: PqDataContext, roster: AuthenticatedPqRoster, masterPublicKey: Uint8Array, plaintext: Uint8Array): Promise<PqProtectedData> {
  requireAuthenticatedRoster(roster)
  if (plaintext.length > MAX_DATA) throw new Error('PQ body too large')
  if (context.authorization.kind !== 'confidentiality-only') throw new Error('PQ release authorization is not available')
  const c = decodeContext(encodeContext(context)), r = snapshotRoster(roster), mpk = masterPublicKey.slice()
  const dek = randomBytes(32), nonce = randomBytes(12)
  try {
    const ciphertext = chacha20poly1305(dek, nonce, sha256(encodeContext(c))).encrypt(plaintext)
    return {header: await wrap(c, r, mpk, dek), nonce, ciphertext}
  } finally {dek.fill(0)}
}
export function decryptPqData(data: PqProtectedData, roster: PqRoster, verifying: IbeVerifyingShares, classical: IbeDecryptionShare[], pq: PqContribution[]): Uint8Array {
  if (data.ciphertext.length > MAX_DATA + 16) throw new Error('PQ body too large')
  const h = decodePqDataHeader(data.header)
  const dek = unwrap(h, roster, verifying, classical, pq)
  try {return chacha20poly1305(dek, fixed(data.nonce, 12), sha256(encodeContext(h.context))).decrypt(data.ciphertext)}
  finally {dek.fill(0)}
}
/** Candidate only: retain the old header until the new one opens and is durably stored.
 * Rewrap does not revoke captured old headers or cached plaintext/DEKs.
 */
export async function rewrapPqData(header: Uint8Array, oldRoster: PqRoster, newRoster: AuthenticatedPqRoster, masterPublicKey: Uint8Array, verifying: IbeVerifyingShares, classical: IbeDecryptionShare[], pq: PqContribution[]): Promise<Uint8Array> {
  requireAuthenticatedRoster(newRoster)
  const h = decodePqDataHeader(header), r = snapshotRoster(newRoster), mpk = masterPublicKey.slice()
  const dek = unwrap(h, oldRoster, verifying, classical, pq)
  try {return await wrap(h.context, r, mpk, dek)} finally {dek.fill(0)}
}
