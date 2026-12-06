// ADR-0078 application composition. This is not a registered hybrid HPKE KEM.
import {CipherSuite, HkdfSha256} from '@hpke/core'
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519'
import {Chacha20Poly1305} from '@hpke/chacha20poly1305'
import {ml_kem768} from '@noble/post-quantum/ml-kem.js'
import {chacha20poly1305} from '@noble/ciphers/chacha'
import {hkdf} from '@noble/hashes/hkdf'
import {sha256} from '@noble/hashes/sha256'
import {x25519} from '@noble/curves/ed25519'

export const HYBRID_RECIPIENT_SUITE = 'keykeeper-hybrid-mlkem768-x25519-chacha20poly1305'
const domain = new TextEncoder().encode('keykeeper:hybrid-recipient-seal:v1')
const suiteName = new TextEncoder().encode(HYBRID_RECIPIENT_SUITE)
const suite = new CipherSuite({kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Chacha20Poly1305()})
const maxPlaintext = 64 * 1024
const maxContext = 4096

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) {out.set(p, offset); offset += p.length}
  return out
}
export function be64(n: number | bigint): Uint8Array {
  if (typeof n === 'number' && !Number.isSafeInteger(n)) throw new Error('unsafe integer')
  const value = BigInt(n)
  if (value < 0n || value > 0x7fffffffffffffffn) throw new Error('integer out of range')
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, value)
  return out
}
const buffer = (bytes: Uint8Array): ArrayBuffer => new Uint8Array(bytes).buffer
function binding(publicKey: Uint8Array, pqEnc: Uint8Array, context: Uint8Array): Uint8Array {
  return sha256(concat(domain, ...[suiteName, publicKey, pqEnc, context].flatMap(p => [be64(p.length), p])))
}
export interface HybridSealed {enc: Uint8Array; ciphertext: Uint8Array}
/** Validate an untrusted public key using the same primitives as sealing.
 * The fixed probe inputs are public and are never used to encrypt application data.
 */
export function validateHybridPublicKey(publicKey: Uint8Array): void {
  if (publicKey.length !== 1216) throw new Error('invalid hybrid public key')
  x25519.getSharedSecret(new Uint8Array(32).fill(1), publicKey.subarray(0, 32)).fill(0)
  ml_kem768.encapsulate(publicKey.subarray(32), new Uint8Array(32)).sharedSecret.fill(0)
}
export interface HybridKeypair {
  readonly publicKey: Uint8Array
  open(context: Uint8Array, sealed: HybridSealed): Promise<Uint8Array>
  destroy(): void
}

/** Optional 96-byte client recovery material: RFC9180 seed32 || ML-KEM seed64.
 * It is secret, must be uniformly random outside published test vectors, and never sent.
 */
export async function generateHybridKeypair(recovery?: Uint8Array): Promise<HybridKeypair> {
  if (recovery !== undefined && recovery.length !== 96) throw new Error('hybrid recovery material must be 96 bytes')
  const seed = recovery?.slice()
  let classical: CryptoKeyPair
  let pq: ReturnType<typeof ml_kem768.keygen>
  try {
    classical = seed ? await suite.kem.deriveKeyPair(buffer(seed.subarray(0,32))) : await suite.kem.generateKeyPair()
    pq = ml_kem768.keygen(seed?.subarray(32))
  } finally {seed?.fill(0)}
  const publicKey = concat(new Uint8Array(await suite.kem.serializePublicKey(classical.publicKey)), pq.publicKey)
  let destroyed = false
  return {
    get publicKey() {return new Uint8Array(publicKey)},
    destroy() {destroyed = true; pq.secretKey.fill(0)},
    async open(originalContext, originalSealed) {
      if (destroyed) throw new Error('recipient destroyed')
      if (originalContext.length > maxContext || originalSealed.enc.length !== 1120 || originalSealed.ciphertext.length < 32 || originalSealed.ciphertext.length > maxPlaintext + 32) throw new Error('invalid hybrid envelope')
      const context = new Uint8Array(originalContext)
      const enc = new Uint8Array(originalSealed.enc)
      const ciphertext = new Uint8Array(originalSealed.ciphertext)
      const aad = binding(publicKey, enc.subarray(32), context)
      const outer = await suite.createRecipientContext({recipientKey: classical.privateKey, enc: buffer(enc.subarray(0, 32)), info: buffer(domain)})
      const inner = new Uint8Array(await outer.open(buffer(ciphertext), buffer(aad)))
      let shared: Uint8Array | undefined
      let key: Uint8Array | undefined
      try {
        if (destroyed) throw new Error('recipient destroyed')
        shared = ml_kem768.decapsulate(enc.subarray(32), pq.secretKey)
        key = hkdf(sha256, shared, aad, domain, 32)
        return chacha20poly1305(key, new Uint8Array(12), aad).decrypt(inner)
      } finally {inner.fill(0); shared?.fill(0); key?.fill(0)}
    },
  }
}

export async function sealHybrid(originalPublic: Uint8Array, originalContext: Uint8Array, originalPlaintext: Uint8Array): Promise<HybridSealed> {
  if (originalPublic.length !== 1216 || originalContext.length > maxContext || originalPlaintext.length > maxPlaintext) throw new Error('invalid hybrid sealing input')
  const publicKey = new Uint8Array(originalPublic)
  const context = new Uint8Array(originalContext)
  const plaintext = new Uint8Array(originalPlaintext)
  let shared: Uint8Array | undefined
  let key: Uint8Array | undefined
  let inner: Uint8Array | undefined
  try {
    const encapsulated = ml_kem768.encapsulate(publicKey.subarray(32))
    shared = encapsulated.sharedSecret
    const aad = binding(publicKey, encapsulated.cipherText, context)
    key = hkdf(sha256, shared, aad, domain, 32)
    inner = chacha20poly1305(key, new Uint8Array(12), aad).encrypt(plaintext)
    const recipientPublicKey = await suite.kem.deserializePublicKey(buffer(publicKey.subarray(0, 32)))
    const outer = await suite.createSenderContext({recipientPublicKey, info: buffer(domain)})
    return {enc: concat(new Uint8Array(outer.enc), encapsulated.cipherText), ciphertext: new Uint8Array(await outer.seal(buffer(inner), buffer(aad)))}
  } finally {plaintext.fill(0); shared?.fill(0); key?.fill(0); inner?.fill(0)}
}
