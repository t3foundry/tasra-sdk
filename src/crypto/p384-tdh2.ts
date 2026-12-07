// P384-TDH2-v1 on the client: encrypt to a slot key, open the sealed partials the keepers
// return, and combine them. EXPERIMENTAL: the mode is not served by any released network.
// Byte-for-byte the Rust crate keykeeper-p384 (checked against its fixed vectors,
// test/p384-tdh2-vectors.json). Built on @noble (pure JavaScript, bigint arithmetic): it is
// NOT a FIPS-validated module and is not constant-time; a deployment that needs a validated
// boundary on the client must replace this file's primitives.
import {p384} from '@noble/curves/p384'
import {sha384} from '@noble/hashes/sha512'

const utf8 = (s: string) => new TextEncoder().encode(s)
const SUITE = utf8('keykeeper/p384-tdh2/v1')
const DST_CT = utf8('keykeeper/p384-tdh2/ciphertext-proof/v1')
const DST_SH = utf8('keykeeper/p384-tdh2/share-proof/v1')
const DST_ENC = utf8('keykeeper/p384-tdh2/enc-randomness/v1')
const KDF_SALT = utf8('keykeeper/p384-tdh2/kdf/v1')
const DELIVERY_SALT = utf8('keykeeper/p384-tdh2/sealed-partial/v1')
// G' of the suite: hash_to_curve under "keykeeper/p384-tdh2/second-generator/v1" (Rust SECOND_GENERATOR).
const SECOND_GENERATOR_HEX = '037014fd8c4c986389f13bb1b153edbe67124df24630771281b2460067c1b1ce79cf227139241c3ae1c4661e9bf17953eb'

const VERSION = 0x10
/** Length of a compressed P-384 point. */
export const P384_POINT_LEN = 49
const SCALAR_LEN = 48
const NONCE_LEN = 12
const TAG_LEN = 16
/** Longest label an envelope may carry. */
export const P384_MAX_LABEL_LEN = 1024
/** Longest message one envelope may carry. */
export const P384_MAX_MESSAGE_LEN = 1024 * 1024
/** Length of one decryption share. */
export const P384_SHARE_LEN = 2 + P384_POINT_LEN + 2 * SCALAR_LEN
const DELIVERY_POINT_LEN = 97
/** Length of one sealed partial as a keeper returns it. */
export const P384_SEALED_PARTIAL_LEN = DELIVERY_POINT_LEN + NONCE_LEN + P384_SHARE_LEN + TAG_LEN
const MAX_KEY_EPOCH = 0x7fff_ffff_ffff_ffffn

type Point = InstanceType<typeof p384.ProjectivePoint>
const Pt = p384.ProjectivePoint
const N = p384.CURVE.n

/** The slot a ciphertext belongs to, as the CALLER read it from the chain (never from a ciphertext). */
export interface P384SlotContext {
  /** Chain id of the deployment. */
  chainId: number | bigint
  /** The 32-byte key slot id. */
  slotId: Uint8Array
  /** The slot's current key epoch. */
  keyEpoch: number | bigint
  /** The slot's public key: the first 49 bytes of the record the chain publishes. */
  mpk: Uint8Array
}

/** The authorized request the partials were produced for. */
export interface P384RequestBinding {
  /** The 32-byte request hash the committee authorized. */
  requestHash: Uint8Array
  /** The committee version of the sharing. */
  committeeVersion: number | bigint
}

// AES-256-GCM, HKDF-SHA-384, the recipient's ECDH and the random bytes run in the
// platform's WebCrypto module. The threshold arithmetic and SHA-384 hashing do not.
function subtle(): SubtleCrypto {
  const s = (globalThis.crypto as Crypto | undefined)?.subtle
  if (!s) throw new Error('WebCrypto (crypto.subtle) is required for P384-TDH2-v1')
  return s
}
function buf(u8: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(u8)
}
function randomBytes(n: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(n))
}
/** HKDF-SHA-384 straight into a non-extractable AES-256-GCM key: the key bytes never enter JavaScript. */
async function aeadKey(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  const base = await subtle().importKey('raw', buf(ikm), 'HKDF', false, ['deriveKey'])
  return subtle().deriveKey({name: 'HKDF', hash: 'SHA-384', salt: buf(salt), info: buf(info)}, base, {name: 'AES-GCM', length: 256}, false, [usage])
}
async function seal(key: CryptoKey, nonce: Uint8Array, aad: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().encrypt({name: 'AES-GCM', iv: buf(nonce), additionalData: buf(aad), tagLength: 128}, key, buf(message)))
}
async function open(key: CryptoKey, nonce: Uint8Array, aad: Uint8Array, body: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().decrypt({name: 'AES-GCM', iv: buf(nonce), additionalData: buf(aad), tagLength: 128}, key, buf(body)))
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
function be(value: number | bigint, bytes: number, what: string): Uint8Array {
  const v = BigInt(value)
  if (v < 0n || v >= 1n << BigInt(8 * bytes)) throw new Error(`${what} does not fit ${8 * bytes} bits`)
  const out = new Uint8Array(bytes)
  let rest = v
  for (let i = bytes - 1; i >= 0; i--) { out[i] = Number(rest & 0xffn); rest >>= 8n }
  return out
}
function toBig(bytes: Uint8Array): bigint {
  let v = 0n
  for (const b of bytes) v = (v << 8n) | BigInt(b)
  return v
}
function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}
const mod = (v: bigint) => ((v % N) + N) % N
function mul(p: Point, s: bigint): Point {
  const k = mod(s)
  return k === 0n ? Pt.ZERO : p.multiply(k)
}
function encodePoint(p: Point, what: string): Uint8Array {
  if (p.equals(Pt.ZERO)) throw new Error(`${what} is the identity`)
  return p.toRawBytes(true)
}
function decodePoint(bytes: Uint8Array, what: string): Point {
  if (bytes.length !== P384_POINT_LEN || (bytes[0] !== 0x02 && bytes[0] !== 0x03)) throw new Error(`${what} is not a compressed P-384 point`)
  let p: Point
  try { p = Pt.fromHex(bytes) } catch { throw new Error(`${what} is not a point of P-384`) }
  p.assertValidity()
  return p
}
function decodeScalar(bytes: Uint8Array, what: string): bigint {
  const v = toBig(bytes)
  if (bytes.length !== SCALAR_LEN || v >= N) throw new Error(`${what} is not a canonical scalar`)
  return v
}
const encodeScalar = (s: bigint) => be(mod(s), SCALAR_LEN, 'scalar')

/** expand_message_xmd (RFC 9380, SHA-384) to 72 bytes, reduced into the scalar field. */
function hashToScalar(dst: Uint8Array, ...parts: Uint8Array[]): bigint {
  const OUT = 72
  const dstPrime = concat(dst, Uint8Array.of(dst.length))
  const b0 = sha384(concat(new Uint8Array(128), ...parts, Uint8Array.of(OUT >> 8, OUT & 0xff, 0), dstPrime))
  const b1 = sha384(concat(b0, Uint8Array.of(1), dstPrime))
  const x = b0.map((v, i) => v ^ b1[i]!)
  const b2 = sha384(concat(x, Uint8Array.of(2), dstPrime))
  return toBig(concat(b1, b2.subarray(0, OUT - 48))) % N
}

function contextBytes(ctx: P384SlotContext): {bytes: Uint8Array; mpk: Point} {
  if (ctx.slotId.length !== 32) throw new Error('the slot id must be 32 bytes')
  if (BigInt(ctx.keyEpoch) > MAX_KEY_EPOCH) throw new Error('the key epoch is out of range')
  const mpk = decodePoint(ctx.mpk, 'the slot key')
  return {bytes: concat(SUITE, be(ctx.chainId, 8, 'chain id'), ctx.slotId, be(ctx.keyEpoch, 8, 'key epoch'), ctx.mpk), mpk}
}
function statementOf(label: Uint8Array, u: Uint8Array, uPrime: Uint8Array): Uint8Array {
  if (label.length > P384_MAX_LABEL_LEN) throw new Error(`a label of ${label.length} bytes is above ${P384_MAX_LABEL_LEN}`)
  return concat(be(label.length, 2, 'label length'), label, u, uPrime)
}
function challengeCt(ctx: Uint8Array, statement: Uint8Array, w: Point, wPrime: Point, nonce: Uint8Array, c: Uint8Array): bigint {
  return hashToScalar(DST_CT, ctx, statement, encodePoint(w, 'a ciphertext proof point'), encodePoint(wPrime, 'a ciphertext proof point'), nonce, sha384(c))
}
async function deriveKey(z: Point, ctx: Uint8Array, statement: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  if (z.equals(Pt.ZERO)) throw new Error('the shared point is the identity')
  const x = be(z.toAffine().x, 48, 'x coordinate')
  try { return await aeadKey(x, KDF_SALT, concat(ctx, statement), usage) } finally { x.fill(0) }
}

interface Parsed {
  slotId: Uint8Array
  keyEpoch: bigint
  label: Uint8Array
  nonce: Uint8Array
  u: Point
  uPrime: Point
  uBytes: Uint8Array
  uPrimeBytes: Uint8Array
  e: bigint
  f: bigint
  c: Uint8Array
  /** The ciphertext header: everything of the ciphertext before the payload length. */
  header: Uint8Array
}

function parseEnvelope(bytes: Uint8Array): Parsed {
  let at = 0
  const take = (n: number, what: string) => {
    if (bytes.length - at < n) throw new Error(`the envelope is truncated at ${what}`)
    const out = bytes.subarray(at, at + n)
    at += n
    return out
  }
  if (take(1, 'the version')[0] !== VERSION) throw new Error('the envelope version is not P384-TDH2-v1')
  const slotId = take(32, 'the slot id')
  const keyEpoch = toBig(take(8, 'the key epoch'))
  if (keyEpoch > MAX_KEY_EPOCH) throw new Error('the envelope key epoch is out of range')
  const headerStart = at
  if (take(1, 'the ciphertext version')[0] !== VERSION) throw new Error('the ciphertext version is not P384-TDH2-v1')
  const labelLen = Number(toBig(take(2, 'the label length')))
  if (labelLen > P384_MAX_LABEL_LEN) throw new Error('the envelope label is too long')
  const label = take(labelLen, 'the label')
  const nonce = take(NONCE_LEN, 'the nonce')
  const uBytes = take(P384_POINT_LEN, 'U')
  const uPrimeBytes = take(P384_POINT_LEN, "U'")
  const u = decodePoint(uBytes, 'U')
  const uPrime = decodePoint(uPrimeBytes, "U'")
  const e = decodeScalar(take(SCALAR_LEN, 'e'), 'e')
  const f = decodeScalar(take(SCALAR_LEN, 'f'), 'f')
  const header = bytes.subarray(headerStart, at)
  const cLen = Number(toBig(take(4, 'the payload length')))
  if (cLen < TAG_LEN || cLen > P384_MAX_MESSAGE_LEN + TAG_LEN) throw new Error('the envelope payload length is out of range')
  const c = take(cLen, 'the payload')
  if (at !== bytes.length) throw new Error('bytes follow the envelope')
  return {slotId, keyEpoch, label, nonce, u, uPrime, uBytes, uPrimeBytes, e, f, c, header}
}

/** Locator, then the ciphertext's proof of well-formedness, against the caller's own slot view. */
function checkCiphertext(ctx: P384SlotContext, ctxBytes: Uint8Array, env: Parsed): Uint8Array {
  if (!equal(env.slotId, ctx.slotId)) throw new Error('the envelope names another slot')
  if (env.keyEpoch !== BigInt(ctx.keyEpoch)) throw new Error(`the envelope is for key epoch ${env.keyEpoch}, the slot is at ${BigInt(ctx.keyEpoch)}`)
  const g2 = Pt.fromHex(SECOND_GENERATOR_HEX)
  const statement = statementOf(env.label, env.uBytes, env.uPrimeBytes)
  const w = mul(Pt.BASE, env.f).subtract(mul(env.u, env.e))
  const wPrime = mul(g2, env.f).subtract(mul(env.uPrime, env.e))
  let expect: bigint
  try { expect = challengeCt(ctxBytes, statement, w, wPrime, env.nonce, env.c) } catch { throw new Error('the ciphertext is not valid') }
  if (expect !== env.e) throw new Error('the ciphertext is not valid')
  return statement
}

async function encryptInner(ctx: P384SlotContext, label: Uint8Array, message: Uint8Array, rho: Uint8Array, nonce: Uint8Array): Promise<Uint8Array> {
  if (message.length > P384_MAX_MESSAGE_LEN) throw new Error(`a message of ${message.length} bytes is above ${P384_MAX_MESSAGE_LEN}`)
  if (label.length > P384_MAX_LABEL_LEN) throw new Error(`a label of ${label.length} bytes is above ${P384_MAX_LABEL_LEN}`)
  if (rho.length !== 48 || nonce.length !== NONCE_LEN) throw new Error('the encryption randomness has the wrong length')
  const {bytes: ctxBytes, mpk} = contextBytes(ctx)
  const labelLen = be(label.length, 2, 'label length')
  const mDigest = sha384(message)
  const r = hashToScalar(DST_ENC, Uint8Array.of(1), rho, ctxBytes, labelLen, label, mDigest)
  if (r === 0n) throw new Error('the encryption randomness was rejected; try again')
  const g2 = Pt.fromHex(SECOND_GENERATOR_HEX)
  const u = encodePoint(Pt.BASE.multiply(r), 'U')
  const uPrime = encodePoint(g2.multiply(r), "U'")
  const statement = statementOf(label, u, uPrime)
  const key = await deriveKey(mpk.multiply(r), ctxBytes, statement, 'encrypt')
  const c = await seal(key, nonce, concat(ctxBytes, statement), message)
  const s = hashToScalar(DST_ENC, Uint8Array.of(2), rho, ctxBytes, labelLen, label, nonce, mDigest, sha384(c))
  if (s === 0n) throw new Error('the encryption randomness was rejected; try again')
  const e = challengeCt(ctxBytes, statement, Pt.BASE.multiply(s), g2.multiply(s), nonce, c)
  const f = mod(s + r * e)
  return concat(
    Uint8Array.of(VERSION), ctx.slotId, be(ctx.keyEpoch, 8, 'key epoch'),
    Uint8Array.of(VERSION), labelLen, label, nonce, u, uPrime, encodeScalar(e), encodeScalar(f),
    be(c.length, 4, 'payload length'), c,
  )
}

/** Encrypt `message` to a P384-TDH2-v1 slot. Returns the envelope a keeper is later asked to decrypt.
 * @param ctx - The slot, read by the caller from the chain.
 * @param label - Public bytes bound into the ciphertext (may be empty).
 * @param message - The plaintext, at most {@link P384_MAX_MESSAGE_LEN} bytes.
 */
export async function p384Encrypt(ctx: P384SlotContext, label: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const rho = randomBytes(48)
  try { return await encryptInner(ctx, label, message, rho, randomBytes(NONCE_LEN)) } finally { rho.fill(0) }
}

/** {@link p384Encrypt} with the randomness given: for known-answer tests ONLY. A repeated
 * (rho, nonce) pair under one key breaks confidentiality.
 * @param ctx - The slot.
 * @param label - Public label bytes.
 * @param message - The plaintext.
 * @param rho - 48 bytes of encryption randomness.
 * @param nonce - The 12-byte AES-GCM nonce.
 * @internal
 */
export async function p384EncryptWithRandomness(ctx: P384SlotContext, label: Uint8Array, message: Uint8Array, rho: Uint8Array, nonce: Uint8Array): Promise<Uint8Array> {
  return encryptInner(ctx, label, message, rho, nonce)
}

/** A one-request recipient key pair for sealed partials. */
export interface P384Recipient {
  /** The private key, held by the platform's WebCrypto module (from {@link p384GenerateRecipient}: not extractable). Discard it once the request is combined. */
  privateKey: CryptoKey
  /** The 97-byte uncompressed public key sent in the request. */
  publicKey: Uint8Array
}

const ECDH = {name: 'ECDH', namedCurve: 'P-384'} as const

/** Generate the recipient key pair one decryption request's partials are sealed to. The private key is generated inside WebCrypto and cannot be exported. */
export async function p384GenerateRecipient(): Promise<P384Recipient> {
  const pair = await subtle().generateKey(ECDH, false, ['deriveBits'])
  return {privateKey: pair.privateKey, publicKey: new Uint8Array(await subtle().exportKey('raw', pair.publicKey))}
}

/** A recipient from a given 48-byte secret: for known-answer tests ONLY. The secret is in
 * JavaScript memory here; {@link p384GenerateRecipient} never exposes one.
 * @param secret - A P-384 private key, 48 bytes big-endian.
 * @internal
 */
export async function p384ImportRecipient(secret: Uint8Array): Promise<P384Recipient> {
  const v = toBig(secret)
  if (secret.length !== SCALAR_LEN || v === 0n || v >= N) throw new Error('the recipient secret is not a P-384 private key')
  const publicKey = p384.getPublicKey(secret, false)
  const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const jwk = {kty: 'EC', crv: 'P-384', d: b64u(secret), x: b64u(publicKey.subarray(1, 49)), y: b64u(publicKey.subarray(49))}
  return {privateKey: await subtle().importKey('jwk', jwk, ECDH, false, ['deriveBits']), publicKey}
}

function deliveryAad(requestHash: Uint8Array, identifier: number, keyEpoch: number | bigint, verifyingShare: Uint8Array): Uint8Array {
  if (requestHash.length !== 32) throw new Error('the request hash must be 32 bytes')
  if (!Number.isInteger(identifier) || identifier < 1 || identifier > 0xffff) throw new Error('the keeper identifier must be 1..=65535')
  if (BigInt(keyEpoch) > MAX_KEY_EPOCH) throw new Error('the key epoch is out of range')
  decodePoint(verifyingShare, 'the verifying share')
  return concat(requestHash, be(identifier, 2, 'identifier'), be(keyEpoch, 8, 'key epoch'), verifyingShare)
}

/** Open one sealed partial a keeper returned. The result is a decryption share for {@link p384Combine}.
 * @param recipient - The recipient key pair the request named.
 * @param sealed - The sealed partial, {@link P384_SEALED_PARTIAL_LEN} bytes.
 * @param requestHash - The request hash the committee authorized.
 * @param identifier - The keeper's operator id.
 * @param keyEpoch - The slot's key epoch.
 * @param verifyingShare - The keeper's 49-byte verifying share.
 */
export async function p384OpenPartial(recipient: P384Recipient, sealed: Uint8Array, requestHash: Uint8Array, identifier: number, keyEpoch: number | bigint, verifyingShare: Uint8Array): Promise<Uint8Array> {
  if (sealed.length !== P384_SEALED_PARTIAL_LEN || sealed[0] !== 0x04) throw new Error('the sealed partial is malformed')
  const aad = deliveryAad(requestHash, identifier, keyEpoch, verifyingShare)
  const enc = sealed.subarray(0, DELIVERY_POINT_LEN)
  const nonce = sealed.subarray(DELIVERY_POINT_LEN, DELIVERY_POINT_LEN + NONCE_LEN)
  const body = sealed.subarray(DELIVERY_POINT_LEN + NONCE_LEN)
  if (recipient.publicKey.length !== DELIVERY_POINT_LEN || recipient.publicKey[0] !== 0x04) throw new Error('the recipient public key is malformed')
  // The keeper's point is public: checked here, so a malformed one reads the same on every platform.
  try { Pt.fromHex(enc).assertValidity() } catch { throw new Error('the sealed partial is malformed') }
  const info = concat(enc, recipient.publicKey, aad)
  let key: CryptoKey
  try {
    const peer = await subtle().importKey('raw', buf(enc), ECDH, false, [])
    const z = new Uint8Array(await subtle().deriveBits({name: 'ECDH', public: peer}, recipient.privateKey, 384))
    try { key = await aeadKey(z, DELIVERY_SALT, info, 'decrypt') } finally { z.fill(0) }
  } catch {
    throw new Error('the sealed partial does not open for this request, keeper and recipient')
  }
  try {
    return await open(key, nonce, info, body)
  } catch {
    throw new Error('the sealed partial does not open for this request, keeper and recipient')
  }
}

function lagrangeAtZero(id: number, ids: number[]): bigint {
  const xi = BigInt(id)
  let num = 1n
  let den = 1n
  for (const j of ids) {
    if (j === id) continue
    num = mod(num * BigInt(j))
    den = mod(den * (BigInt(j) - xi))
  }
  return mod(num * invertModN(den))
}
function invertModN(v: bigint): bigint {
  // Fermat: N is prime.
  let result = 1n
  let base = mod(v)
  let exp = N - 2n
  if (base === 0n) throw new Error('the share identifiers do not interpolate')
  while (exp > 0n) {
    if (exp & 1n) result = mod(result * base)
    base = mod(base * base)
    exp >>= 1n
  }
  return result
}

function bindingBytes(ctx: P384SlotContext, bind: P384RequestBinding, env: Parsed): Uint8Array {
  if (bind.requestHash.length !== 32) throw new Error('the request hash must be 32 bytes')
  return concat(bind.requestHash, be(ctx.keyEpoch, 8, 'key epoch'), be(bind.committeeVersion, 8, 'committee version'), sha384(env.header), sha384(env.c))
}

/** One share's proof that it is the keeper's own partial of THIS ciphertext for THIS request. */
function checkShare(ctxBytes: Uint8Array, bindBytes: Uint8Array, env: Parsed, id: number, bytes: Uint8Array, yBytes: Uint8Array): {id: number; d: Point} {
  const y = decodePoint(yBytes, `the verifying share of keeper ${id}`)
  let d: Point, e: bigint, f: bigint
  try {
    d = decodePoint(bytes.subarray(2, 2 + P384_POINT_LEN), 'D')
    e = decodeScalar(bytes.subarray(2 + P384_POINT_LEN, 2 + P384_POINT_LEN + SCALAR_LEN), 'e')
    f = decodeScalar(bytes.subarray(2 + P384_POINT_LEN + SCALAR_LEN), 'f')
  } catch { throw new Error(`the share of keeper ${id} is malformed`) }
  const bad = new Error(`the share of keeper ${id} is not valid`)
  const a = mul(Pt.BASE, f).subtract(mul(y, e))
  const b = mul(env.u, f).subtract(mul(d, e))
  if (a.equals(Pt.ZERO) || b.equals(Pt.ZERO)) throw bad
  const expect = hashToScalar(DST_SH, ctxBytes, bindBytes, be(id, 2, 'identifier'), yBytes, env.uBytes, d.toRawBytes(true), a.toRawBytes(true), b.toRawBytes(true))
  if (expect !== e) throw bad
  return {id, d}
}

/** Check ONE opened share against the envelope, the request and the keeper's verifying share.
 * Throws if it is not that keeper's valid partial. Lets a caller drop a bad keeper before combining.
 * @param ctx - The slot, read by the caller from the chain.
 * @param bind - The authorized request and committee version.
 * @param envelope - The envelope that was sent.
 * @param share - One opened decryption share.
 * @param verifyingShare - The 49-byte verifying share of the keeper the share names.
 */
export function p384VerifyShare(ctx: P384SlotContext, bind: P384RequestBinding, envelope: Uint8Array, share: Uint8Array, verifyingShare: Uint8Array): void {
  const env = parseEnvelope(envelope)
  const {bytes: ctxBytes} = contextBytes(ctx)
  checkCiphertext(ctx, ctxBytes, env)
  if (share.length !== P384_SHARE_LEN) throw new Error('the share is malformed')
  const id = (share[0]! << 8) | share[1]!
  if (id === 0) throw new Error('the share is malformed')
  checkShare(ctxBytes, bindingBytes(ctx, bind, env), env, id, share, verifyingShare)
}

/** Verify every share and recover the plaintext. Every share given must verify: one bad share
 * fails the call and names its keeper, so the caller can drop it and retry.
 * @param ctx - The slot, read by the caller from the chain.
 * @param bind - The authorized request and committee version the shares were made for.
 * @param envelope - The envelope that was sent.
 * @param shares - Opened decryption shares ({@link p384OpenPartial}).
 * @param k - The slot's threshold.
 * @param members - Verifying share (49 bytes) of each committee member, by operator id.
 */
export async function p384Combine(ctx: P384SlotContext, bind: P384RequestBinding, envelope: Uint8Array, shares: Uint8Array[], k: number, members: Map<number, Uint8Array>): Promise<Uint8Array> {
  const env = parseEnvelope(envelope)
  const {bytes: ctxBytes} = contextBytes(ctx)
  const statement = checkCiphertext(ctx, ctxBytes, env)
  const bindBytes = bindingBytes(ctx, bind, env)

  const raw = shares.map((bytes, position) => {
    if (bytes.length !== P384_SHARE_LEN) throw new Error(`share ${position} is malformed`)
    const id = (bytes[0]! << 8) | bytes[1]!
    if (id === 0) throw new Error(`share ${position} is malformed`)
    return {id, bytes}
  }).sort((a, b) => a.id - b.id)
  for (let i = 1; i < raw.length; i++) if (raw[i]!.id === raw[i - 1]!.id) throw new Error(`two shares name keeper ${raw[i]!.id}`)

  const valid = raw.map(({id, bytes}) => {
    const yBytes = members.get(id)
    if (!yBytes) throw new Error(`keeper ${id} is not a member of the committee`)
    return checkShare(ctxBytes, bindBytes, env, id, bytes, yBytes)
  })
  if (!Number.isInteger(k) || k < 1 || valid.length < k) throw new Error(`${valid.length} valid shares, ${k} are needed`)

  const used = valid.slice(0, k)
  const ids = used.map(s => s.id)
  let sum = Pt.ZERO
  for (const share of used) sum = sum.add(mul(share.d, lagrangeAtZero(share.id, ids)))
  const key = await deriveKey(sum, ctxBytes, statement, 'decrypt')
  try {
    return await open(key, env.nonce, concat(ctxBytes, statement), env.c)
  } catch {
    throw new Error('the combined key does not open the envelope')
  }
}

const DST_POK = utf8('keykeeper/p384-tdh2/dkg-pok/v1')
/** Largest committee the suite allows. */
export const P384_MAX_MEMBERS = 50
/** Length of the record a P-384 slot publishes on chain: the key (49) then the transcript hash (48). */
export const P384_RECORD_LEN = P384_POINT_LEN + 48

/** What the CALLER read from the chain about the committee a transcript claims to have produced. */
export interface P384TranscriptClaim {
  /** Chain id of the deployment. */
  chainId: number | bigint
  /** The 20-byte key registry address. */
  registry: Uint8Array
  /** The 32-byte key slot id. */
  slotId: Uint8Array
  /** The slot's key epoch. */
  keyEpoch: number | bigint
  /** The committee version the record was published for. */
  committeeVersion: number | bigint
  /** The slot's threshold. */
  k: number
  /** Operator ids of the committee, read from the chain. */
  members: number[]
}

/** A ceremony's public transcript as a keeper serves it. Untrusted until {@link p384OpenTranscript} accepts it. */
export interface P384Transcript {
  /** The 32-byte ceremony id. */
  ceremonyId: Uint8Array
  /** Dealers of a reshare; empty for a key generation. */
  dealers: number[]
  /** For a reshare: the committee version and threshold of the committee replaced. */
  resharedFrom?: {committeeVersion: number | bigint; k: number}
  /** Each dealer's first-round message, in dealer order. */
  round1: Uint8Array[]
  /** Each non-dealing member's seal-key message, in member order. */
  sealKeys: Uint8Array[]
}

/** What an accepted transcript proves about a committee. */
export interface P384PublicPackage {
  /** The slot key (49 bytes), equal to the chain's. */
  mpk: Uint8Array
  /** Each member's verifying share (49 bytes), by operator id: the `members` of {@link p384Combine}. */
  members: Map<number, Uint8Array>
}

function memberSet(ids: number[], what: string): number[] {
  const sorted = [...ids].sort((a, b) => a - b)
  if (sorted.length === 0 || sorted.length > P384_MAX_MEMBERS) throw new Error(`${what}: 1..=${P384_MAX_MEMBERS} members are possible`)
  sorted.forEach((id, i) => {
    if (!Number.isInteger(id) || id < 1 || id > 0xffff || (i > 0 && sorted[i - 1] === id)) throw new Error(`${what}: ids must be distinct and 1..=65535`)
  })
  return sorted
}
const encodeMembers = (ids: number[]) => concat(be(ids.length, 2, 'member count'), ...ids.map(id => be(id, 2, 'member id')))
function evalCommitments(commitments: Point[], at: number): Point {
  let acc = Pt.ZERO
  for (let i = commitments.length - 1; i >= 0; i--) acc = mul(acc, BigInt(at)).add(commitments[i]!)
  return acc
}

/** Derive a committee's key and verifying shares from its ceremony's public transcript, and
 * accept them ONLY if the transcript is the one the chain's published record commits to.
 * Throws otherwise. Who served the transcript does not matter.
 * @param claim - The slot and committee as the caller read them from the chain.
 * @param transcript - The transcript a keeper served.
 * @param record - The slot's published record from the chain ({@link P384_RECORD_LEN} bytes).
 */
export function p384OpenTranscript(claim: P384TranscriptClaim, transcript: P384Transcript, record: Uint8Array): P384PublicPackage {
  if (record.length !== P384_RECORD_LEN) throw new Error(`the published record must be ${P384_RECORD_LEN} bytes`)
  if (claim.registry.length !== 20 || claim.slotId.length !== 32 || transcript.ceremonyId.length !== 32) throw new Error('the registry, slot id or ceremony id has the wrong length')
  if (BigInt(claim.keyEpoch) > MAX_KEY_EPOCH) throw new Error('the key epoch is out of range')
  const chainKey = record.subarray(0, P384_POINT_LEN)
  const chainHash = record.subarray(P384_POINT_LEN)
  const recipients = memberSet(claim.members, 'the committee')
  if (!Number.isInteger(claim.k) || claim.k < 1 || claim.k > recipients.length) throw new Error('the threshold does not fit the committee')
  const from = transcript.resharedFrom
  if ((from !== undefined) !== (transcript.dealers.length > 0)) throw new Error('a transcript names dealers exactly when it is a reshare')
  let dealers = recipients
  let tail: Uint8Array[] = []
  if (from !== undefined) {
    dealers = memberSet(transcript.dealers, 'the dealers')
    if (dealers.some((id, i) => id !== transcript.dealers[i])) throw new Error('the dealers must be ascending')
    if (!Number.isInteger(from.k) || from.k < 1 || dealers.length < from.k) throw new Error('fewer dealers than the old threshold')
    if (BigInt(claim.committeeVersion) <= BigInt(from.committeeVersion)) throw new Error('the committee version does not increase')
    decodePoint(chainKey, 'the slot key')
    tail = [chainKey, be(from.committeeVersion, 8, 'old committee version'), be(from.k, 2, 'old threshold'), encodeMembers(dealers)]
  }
  const ctx = concat(
    SUITE, Uint8Array.of(from !== undefined ? 2 : 1), be(claim.chainId, 8, 'chain id'), claim.registry, claim.slotId,
    be(claim.keyEpoch, 8, 'key epoch'), be(claim.committeeVersion, 8, 'committee version'), transcript.ceremonyId,
    be(claim.k, 2, 'threshold'), encodeMembers(recipients), ...tail,
  )
  const sealOnly = recipients.filter(id => !dealers.includes(id))
  const mismatch = new Error("the transcript is not the one the chain's record commits to")
  if (transcript.round1.length !== dealers.length || transcript.sealKeys.length !== sealOnly.length) throw mismatch

  const bodyEnd = 2 + P384_POINT_LEN + claim.k * P384_POINT_LEN
  const dealings = dealers.map((dealer, i) => {
    const payload = transcript.round1[i]!
    const malformed = new Error(`the first-round message of dealer ${dealer} is malformed`)
    const expectLen = from !== undefined ? bodyEnd : bodyEnd + 2 * SCALAR_LEN
    if (payload.length !== expectLen || !equal(payload.subarray(0, 2), be(dealer, 2, 'dealer id'))) throw malformed
    const commitments: Point[] = []
    try {
      decodePoint(payload.subarray(2, 2 + P384_POINT_LEN), 'seal key')
      for (let at = 2 + P384_POINT_LEN; at < bodyEnd; at += P384_POINT_LEN) commitments.push(decodePoint(payload.subarray(at, at + P384_POINT_LEN), 'commitment'))
    } catch { throw malformed }
    if (from === undefined) {
      let c: bigint, z: bigint
      try {
        c = decodeScalar(payload.subarray(bodyEnd, bodyEnd + SCALAR_LEN), 'c')
        z = decodeScalar(payload.subarray(bodyEnd + SCALAR_LEN), 'z')
      } catch { throw malformed }
      const bad = new Error(`dealer ${dealer} does not prove knowledge of its secret`)
      const r = mul(Pt.BASE, z).subtract(mul(commitments[0]!, c))
      if (r.equals(Pt.ZERO)) throw bad
      if (hashToScalar(DST_POK, ctx, be(dealer, 2, 'dealer id'), payload.subarray(2, bodyEnd), r.toRawBytes(true)) !== c) throw bad
    }
    return commitments
  })
  sealOnly.forEach((sender, i) => {
    const raw = transcript.sealKeys[i]!
    const malformed = new Error(`the seal-key message of member ${sender} is malformed`)
    if (raw.length !== 2 + P384_POINT_LEN || !equal(raw.subarray(0, 2), be(sender, 2, 'member id'))) throw malformed
    try { decodePoint(raw.subarray(2), 'seal key') } catch { throw malformed }
  })
  if (!equal(sha384(concat(ctx, ...transcript.round1, ...transcript.sealKeys)), chainHash)) throw mismatch

  let mpk = Pt.ZERO
  for (const commitments of dealings) mpk = mpk.add(commitments[0]!)
  if (!equal(encodePoint(mpk, 'the derived key'), chainKey)) throw new Error('the transcript gives another key than the chain records')
  const members = new Map<number, Uint8Array>()
  for (const id of recipients) {
    let y = Pt.ZERO
    for (const commitments of dealings) y = y.add(evalCommitments(commitments, id))
    members.set(id, encodePoint(y, `the verifying share of member ${id}`))
  }
  return {mpk: chainKey.slice(), members}
}
