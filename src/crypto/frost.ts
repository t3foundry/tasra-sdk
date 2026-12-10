// FROST-Ed25519 client-side aggregation + verification.
//
// This is the CLIENT half of the shard-delivery signing flow: the
// nodes each return a Round-1 commitment (hiding D_i, binding E_i) and a Round-2
// signature share z_i; the client (this code) combines them into a single group
// Schnorr signature, byte-for-byte compatible with the keepers' implementation.
//
// The CHALLENGE is RFC 9591 H2, which IS the RFC 8032 PureEdDSA challenge:
// a bare SHA-512(R || Y || M) mod L, with NO domain tag and NO length prefix.
// So an aggregate here is also a valid stock Ed25519 (and `ssh-ed25519`)
// signature. Adding a domain tag here rejects every signature the network
// produces.
//
// The BINDING FACTOR (rho) is RFC 9591 section 4.4 exactly, with the
// FROST(Ed25519, SHA-512) hashes of section 6.1 (contextString
// "FROST-ED25519-SHA512-v1"):
//   rho_input_prefix = SerializeElement(Y) || H4(msg) || H5(encode_group_commitment_list)
//   rho_i            = H1(rho_input_prefix || SerializeScalar(i))
// with H1 = SHA-512(ctx || "rho" || m) mod L, H4 = SHA-512(ctx || "msg" || m),
// H5 = SHA-512(ctx || "com" || m), and the commitment list encoded (section 4.3)
// SORTED by identifier as SerializeScalar(i) || D_i || E_i. The keepers use the
// same construction; there is no fallback to an older one.
// test/frost.rfc9591.ts pins it to the RFC's own Appendix E.1 vector, and
// test/frost.crypto.ts to a known-answer vector from the keepers.
//
// All scalars are little-endian mod L (the ed25519 group order); all points are
// 32-byte compressed Edwards. Hash-to-scalar wide-reduces SHA-512 little-endian.

import {ed25519} from '@noble/curves/ed25519'
import {mod, invert} from '@noble/curves/abstract/modular'
import {sha512} from '@noble/hashes/sha512'
import {concatBytes, utf8ToBytes} from '@noble/hashes/utils'

const Point = ed25519.Point
/** ed25519 group order L = 2^252 + 27742317777372353535851937790883648493. */
const L = ed25519.CURVE.n

// RFC 9591 section 6.1 contextString and the per-hash labels. The challenge (H2)
// deliberately does NOT use them - it is bare RFC 8032, see the header.
const CONTEXT_STRING = utf8ToBytes('FROST-ED25519-SHA512-v1')
const LABEL_RHO = utf8ToBytes('rho')
const LABEL_MSG = utf8ToBytes('msg')
const LABEL_COM = utf8ToBytes('com')

// encoding helpers

/**
 * RFC 9591 section 6.1 SerializeScalar for an identifier: the 32-byte little-endian
 * encoding of the integer. Identifiers are on-chain operatorIds, i.e. small
 * non-zero integers (u16 on the node wire); a non-integer, zero or out-of-range
 * value is refused rather than silently truncated.
 */
function serializeIdentifier(id: number): Uint8Array {
  if (!Number.isSafeInteger(id) || id < 1 || id > 0xffff) {
    throw new Error(`frost: invalid identifier ${String(id)} (want an integer in 1..65535)`)
  }
  return scalarToLe(BigInt(id))
}

/** 32-byte little-endian to bigint (also used wide, for the 64-byte SHA-512). */
function leToBig(b: Uint8Array): bigint {
  let n = 0n
  for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i] as number)
  return n
}

/** bigint to 32-byte little-endian, reduced canonical mod L. */
export function scalarToLe(n: bigint): Uint8Array {
  let v = mod(n, L)
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return out
}

/** SHA-512 over the parts, interpreted little-endian, reduced mod L. */
function hashToScalar(...parts: Uint8Array[]): bigint {
  return mod(leToBig(sha512(concatBytes(...parts))), L)
}

type Pt = ReturnType<typeof Point.fromHex>

function decompress(b: Uint8Array): Pt {
  return Point.fromHex(b)
}

/**
 * RFC 9591 section 6.1 DeserializeElement for FROST(Ed25519, SHA-512): a 32-byte
 * RFC 8032 section 5.1.3 encoding that decodes, is CANONICAL (re-encodes to the same
 * bytes), is NOT the identity, and lies in the prime-order subgroup. Throws a
 * message naming `what` (e.g. "hiding commitment of identifier 3").
 */
export function deserializeElement(b: Uint8Array, what: string): Pt {
  if (!(b instanceof Uint8Array) || b.length !== 32) {
    throw new Error(`frost: ${what} must be 32 bytes`)
  }
  let p: Pt
  try {
    p = Point.fromHex(b, false) // strict RFC 8032 decoding, not ZIP-215
  } catch {
    throw new Error(`frost: ${what} is not a valid Edwards point encoding`)
  }
  const re = p.toRawBytes()
  let diff = 0
  for (let i = 0; i < 32; i++) diff |= (re[i] as number) ^ (b[i] as number)
  if (diff !== 0) throw new Error(`frost: ${what} is a non-canonical encoding`)
  if (p.equals(Point.ZERO)) throw new Error(`frost: ${what} is the identity element`)
  if (!p.isTorsionFree()) throw new Error(`frost: ${what} is not in the prime-order subgroup`)
  return p
}

/**
 * Validate one Round-1 commitment as RFC 9591 requires at deserialization:
 * a well-formed identifier and two canonical, non-identity, prime-order-subgroup
 * points. Called where commitments are parsed off the wire and again inside
 * {@link aggregate}.
 *
 * @param c - The commitment to check; throws naming the defect if it is invalid.
 */
export function validateCommitment(c: FrostCommitment): void {
  serializeIdentifier(c.identifier)
  deserializeElement(c.hiding, `hiding commitment of identifier ${c.identifier}`)
  deserializeElement(c.binding, `binding commitment of identifier ${c.identifier}`)
}

// RFC 9591 section 6.1 hashes for FROST(Ed25519, SHA-512).
const H1 = (m: Uint8Array): bigint => hashToScalar(CONTEXT_STRING, LABEL_RHO, m)
const H4 = (m: Uint8Array): Uint8Array => sha512(concatBytes(CONTEXT_STRING, LABEL_MSG, m))
const H5 = (m: Uint8Array): Uint8Array => sha512(concatBytes(CONTEXT_STRING, LABEL_COM, m))

/**
 * The commitment list as RFC 9591 requires it: validated, SORTED ascending by
 * identifier, with duplicate identifiers refused. The RFC defines the list as
 * sorted (section 4.3-4.5), so the encoding - and every rho - is a function of the SET
 * of commitments, not of the order a caller happened to collect them in.
 */
function sortedCommitmentList(commitments: FrostCommitment[]): FrostCommitment[] {
  for (const c of commitments) validateCommitment(c)
  const sorted = [...commitments].sort((a, b) => a.identifier - b.identifier)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.identifier === sorted[i - 1]!.identifier) {
      throw new Error(`frost: duplicate commitment for identifier ${sorted[i]!.identifier}`)
    }
  }
  return sorted
}

/** RFC 9591 section 4.3 encode_group_commitment_list over an already-sorted list. */
function encodeGroupCommitmentList(sorted: FrostCommitment[]): Uint8Array {
  return concatBytes(
    ...sorted.flatMap(c => [serializeIdentifier(c.identifier), c.hiding, c.binding]),
  )
}

/**
 * RFC 9591 section 4.4 compute_binding_factors for FROST(Ed25519, SHA-512): returns
 * rho_i per identifier, keyed by identifier. The list is validated and sorted
 * first (see {@link sortedCommitmentList}); the group public key must be a
 * valid non-identity element.
 */
export function computeBindingFactors(
  groupPublicKey: Uint8Array,
  message: Uint8Array,
  commitments: FrostCommitment[],
): Map<number, bigint> {
  deserializeElement(groupPublicKey, 'group public key')
  const sorted = sortedCommitmentList(commitments)
  const prefix = concatBytes(groupPublicKey, H4(message), H5(encodeGroupCommitmentList(sorted)))
  const out = new Map<number, bigint>()
  for (const c of sorted) out.set(c.identifier, H1(concatBytes(prefix, serializeIdentifier(c.identifier))))
  return out
}

/** Scalar-multiply, tolerating k ≡ 0 (noble's multiply throws on 0). */
function mul(p: Pt, k: bigint): Pt {
  const kk = mod(k, L)
  return kk === 0n ? Point.ZERO : p.multiply(kk)
}

// Lagrange basis polynomial for `xi` evaluated at 0 over the index set `xs`,
// in the scalar field mod L. Mirrors the reference lagrange-at-0.
function lagrangeAtZero(xi: bigint, xs: bigint[]): bigint {
  let num = 1n
  let den = 1n
  for (const xj of xs) {
    if (xj === xi) continue
    num = mod(num * mod(-xj, L), L)
    den = mod(den * mod(xi - xj, L), L)
  }
  return mod(num * invert(den, L), L)
}

// public types

/** One node's Round-1 commitment (from POST /v1/shards/sign/commit). */
export interface FrostCommitment {
  /** 1-indexed FROST participant id (u16). */
  identifier: number
  /** 32-byte compressed Edwards hiding nonce commitment D_i. */
  hiding: Uint8Array
  /** 32-byte compressed Edwards binding nonce commitment E_i. */
  binding: Uint8Array
}

/** One node's Round-2 signature share (from POST /v1/shards/sign/partial). */
export interface FrostShare {
  /** Nonzero threshold participant identifier. */
  identifier: number
  /** 32-byte little-endian scalar z_i. */
  z: Uint8Array
  /** 32-byte compressed Edwards verifying share Y_i = g^{s_i}. */
  verifyingShare: Uint8Array
}

/** A FROST-Ed25519 group signature: R (32B compressed) + z (32B LE scalar). */
export interface FrostSignature {
  /** 32-byte compressed Edwards group commitment. */
  r: Uint8Array
  /** 32-byte little-endian aggregate signature scalar. */
  z: Uint8Array
}

// aggregation + verification

/**
 * Combine k Round-1 commitments + k Round-2 shares into the group signature.
 * The binding factors are RFC 9591 section 4.4 (they take the group public key, the
 * message and the whole commitment list), so `groupPublicKey` must be the
 * slot's real group key. The list is sorted by identifier internally, as the
 * RFC requires; its input order does not matter, a duplicate identifier is
 * refused, and every commitment must be a canonical, non-identity point. Each
 * share is identifiable-abort verified; an invalid share throws naming its
 * identifier.
 *
 * @param message - Message signed by every participant.
 * @param groupPublicKey - 32-byte FROST group public key.
 * @param commitmentsIn - Commitments from the selected signing participants, in any order.
 * @param shares - Signature shares for those commitments.
 */
export function aggregate(
  message: Uint8Array,
  groupPublicKey: Uint8Array,
  commitmentsIn: FrostCommitment[],
  shares: FrostShare[],
): FrostSignature {
  if (commitmentsIn.length === 0) throw new Error('aggregate: no commitments')
  const commitments = sortedCommitmentList(commitmentsIn)

  // rho_i = H1(SerializeElement(Y) || H4(msg) || H5(encode(list)) || SerializeScalar(i))
  const rho = computeBindingFactors(groupPublicKey, message, commitments)

  // R = sum_i (D_i + rho_i * E_i)
  let R: Pt = Point.ZERO
  for (const c of commitments) {
    const Ri = decompress(c.hiding).add(mul(decompress(c.binding), rho.get(c.identifier)!))
    R = R.add(Ri)
  }
  const Rc = R.toRawBytes()

  // c = SHA-512(R || Y || M) mod L  - RFC 8032, no domain tag, no length prefix
  const chal = hashToScalar(Rc, groupPublicKey, message)

  const ids = commitments.map(c => BigInt(c.identifier))
  const shareById = new Map(shares.map(s => [s.identifier, s]))

  let z = 0n
  for (const c of commitments) {
    const share = shareById.get(c.identifier)
    if (!share) throw new Error(`aggregate: missing share for identifier ${c.identifier}`)
    const lambda = lagrangeAtZero(BigInt(c.identifier), ids)
    const zi = leToBig(share.z)

    // identifiable abort: g^{z_i} == D_i + rho_i*E_i + (λ_i*c)*Y_i
    const lhs = mul(Point.BASE, zi)
    const rhs = decompress(c.hiding)
      .add(mul(decompress(c.binding), rho.get(c.identifier)!))
      .add(mul(decompress(share.verifyingShare), mod(lambda * chal, L)))
    if (!lhs.equals(rhs)) {
      throw new Error(`aggregate: invalid signature share from identifier ${c.identifier}`)
    }
    z = mod(z + zi, L)
  }

  return {r: Rc, z: scalarToLe(z)}
}

/**
 * Verify the FROST-Ed25519 group signature using the challenge SHA-512 over
 * the concatenated commitment, group public key and message, reduced modulo
 * the scalar order. Return false if point decoding or signature verification fails.
 *
 * @param groupPublicKey - 32-byte FROST group public key.
 * @param message - Original signed message bytes.
 * @param sig - Aggregated FROST signature to verify.
 */
export function verify(
  groupPublicKey: Uint8Array,
  message: Uint8Array,
  sig: FrostSignature,
): boolean {
  try {
    const R = decompress(sig.r)
    const Y = decompress(groupPublicKey)
    const z = leToBig(sig.z)
    const chal = hashToScalar(sig.r, groupPublicKey, message)
    return mul(Point.BASE, z).equals(R.add(mul(Y, chal)))
  } catch {
    return false
  }
}
