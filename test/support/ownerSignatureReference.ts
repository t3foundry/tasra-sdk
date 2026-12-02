// Independent reference for the keeper's slot-owner signature checks, used to cross-check
// src/committee/owner-signature.ts. Deliberately shares NO code with the SDK: SHA-256 and
// Ed25519 come from node:crypto, Keccak-256 is a small Keccak-f[1600] written out here, and
// the layouts are transliterated line by line from keykeeper-node (origin/develop 6dd600d):
//
//   crates/services/keykeeper-node/src/api/decrypt.rs
//     :30   USER_SIG_DOMAIN_DECRYPT = b"keykeeper:user-sig:decrypt:v1"
//     :214  decrypt_user_sig_fingerprint
//     :234  canonical_decrypt_user_sig_payload
//     :260  enforce_decrypt_user_signature  (pk.verify(&payload, &sig), Ed25519, no pre-hash)
//   crates/services/keykeeper-node/src/api/shards/ibe_extract.rs
//     :130  ibe_extract_marker
//     :141  enforce_extract_user_signature  (vk.verify(&marker, &sig), Ed25519 over 32 bytes)

import {createHash, createPublicKey, verify as nodeVerify} from 'node:crypto'

const u64le = (n: number): Buffer => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(BigInt(n))
  return b
}

/** `decrypt_user_sig_fingerprint(ciphertext, identity)` (decrypt.rs:214-224). */
export function referenceDecryptFingerprint(u: Uint8Array, aeadCt: Uint8Array, identity: Uint8Array): Buffer {
  const h = createHash('sha256')
  h.update('keykeeper/decrypt-user-sig-fingerprint/v1') // :216
  h.update(u64le(u.length)) // :217 (ciphertext.u.len() as u64).to_le_bytes()
  h.update(u) // :218
  h.update(u64le(aeadCt.length)) // :219
  h.update(aeadCt) // :220
  h.update(u64le(identity.length)) // :221
  h.update(identity) // :222
  return h.digest() // :223
}

/** `canonical_decrypt_user_sig_payload(slot, fingerprint, request_id)` (decrypt.rs:234-250). */
export function referenceDecryptPayload(slot: Uint8Array, fingerprint: Uint8Array, requestId: string): Buffer {
  const rid = Buffer.from(requestId, 'utf8') // :239 request_id.as_bytes()
  return Buffer.concat([
    Buffer.from('keykeeper:user-sig:decrypt:v1'), // :243
    u64le(slot.length), // :244
    slot, // :245
    u64le(32), // :246 32u64.to_le_bytes()
    fingerprint, // :247
    u64le(rid.length), // :248
    rid, // :249
  ])
}

/** `ibe_extract_marker(identity)` (ibe_extract.rs:130-136). */
export function referenceIbeExtractMarker(identity: Uint8Array): Buffer {
  return keccak256(Buffer.concat([Buffer.from('keykeeper:ibe-extract:v1'), identity]))
}

/** Ed25519 verify with node:crypto over the exact message, as `VerifyingKey::verify` does. */
export function referenceEd25519Verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  const key = createPublicKey({key: {kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKey).toString('base64url')}, format: 'jwk'})
  return nodeVerify(null, message, key, signature)
}

// ── Keccak-256 (original Keccak padding 0x01, as sha3::Keccak256; NOT FIPS-202 SHA3-256) ──
const MASK = (1n << 64n) - 1n
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
]
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14]
const rotl = (x: bigint, n: number): bigint => n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK

function keccakF(a: bigint[]): void {
  for (const rc of RC) {
    const c = [0, 1, 2, 3, 4].map(x => a[x]! ^ a[x + 5]! ^ a[x + 10]! ^ a[x + 15]! ^ a[x + 20]!)
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5]! ^ rotl(c[(x + 1) % 5]!, 1)
      for (let y = 0; y < 25; y += 5) a[x + y]! ^= d
    }
    const b = new Array<bigint>(25)
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(a[x + 5 * y]!, ROT[x + 5 * y]!)
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x + 5 * y] = b[x + 5 * y]! ^ (~b[(x + 1) % 5 + 5 * y]! & MASK & b[(x + 2) % 5 + 5 * y]!)
    a[0] = a[0]! ^ rc
  }
}

/** Keccak-256: rate 136 bytes, pad10*1 with domain byte 0x01. */
export function keccak256(data: Uint8Array): Buffer {
  const rate = 136
  const padded = Buffer.alloc((Math.floor(data.length / rate) + 1) * rate)
  padded.set(data)
  padded[data.length] = padded[data.length]! ^ 0x01
  padded[padded.length - 1] = padded[padded.length - 1]! ^ 0x80
  const a = new Array<bigint>(25).fill(0n)
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) a[i] = a[i]! ^ padded.readBigUInt64LE(off + i * 8)
    keccakF(a)
  }
  const out = Buffer.alloc(32)
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(a[i]!, i * 8)
  return out
}
