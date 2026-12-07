// What a decryption request against a P384-TDH2-v1 slot authorizes. EXPERIMENTAL: the mode is
// not served by any released network. The byte layout is keykeeper_committee::p384_request
// (suite specification 12.13); nothing here parses the envelope or checks the recipient point.
import {sha256} from '@noble/hashes/sha256'
import {bytesToHex} from './hex.js'
import {base64Encode} from './envelope.js'

/** Length of an uncompressed P-384 point (`0x04 || X || Y`). */
export const P384_RECIPIENT_PUBLIC_LEN = 97
const utf8 = (s: string) => new TextEncoder().encode(s)
const CONTENT_DOMAIN = utf8('keykeeper:p384-tdh2-content:v1')
const PAYLOAD_DOMAIN = utf8('keykeeper:p384-recipient-bound-decryption:v1')

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
function be64(n: number | bigint): Uint8Array {
  const value = BigInt(n)
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) throw new Error('value does not fit an unsigned 64-bit integer')
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, value)
  return out
}

/** Public metadata of a P-384 decryption, sent when the authorization session is opened (Rust `P384DecryptionBinding`). */
export interface P384DecryptionBindingWire {
  /** Standard base64 of the 97-byte one-request recipient key. */
  recipient_public: string
  /** Key epoch the envelope was made for. */
  key_epoch: number
  /** `0x`-prefixed hex of {@link p384ContentDigest} of the envelope. */
  content_digest: string
}

/** Digest of the exact envelope bytes a P-384 decryption request names.
 * @param envelope - The ciphertext envelope exactly as it is sent to a keeper.
 */
export function p384ContentDigest(envelope: Uint8Array): Uint8Array {
  return sha256(concat(CONTENT_DOMAIN, be64(envelope.length), envelope))
}

/** Payload digest of a recipient-bound P-384 decryption: this content, for this key epoch, sealed to this recipient key.
 * @param content - 32-byte {@link p384ContentDigest}.
 * @param keyEpoch - Key epoch of the slot the envelope was made for.
 * @param recipientPublic - 97-byte uncompressed P-384 one-request recipient key.
 */
export function p384PayloadDigest(content: Uint8Array, keyEpoch: number | bigint, recipientPublic: Uint8Array): Uint8Array {
  if (content.length !== 32 || recipientPublic.length !== P384_RECIPIENT_PUBLIC_LEN || recipientPublic[0] !== 4) throw new Error('invalid P-384 recipient binding')
  return sha256(concat(PAYLOAD_DOMAIN, content, be64(keyEpoch), recipientPublic))
}

/** Prepare the payload digest and the session metadata of a P-384 decryption.
 * @param envelope - The ciphertext envelope exactly as it is sent to a keeper.
 * @param keyEpoch - Key epoch of the slot the envelope was made for.
 * @param recipientPublic - 97-byte uncompressed P-384 one-request recipient key.
 */
export function p384DecryptionBinding(envelope: Uint8Array, keyEpoch: number, recipientPublic: Uint8Array): {payloadDigest: Uint8Array, binding: P384DecryptionBindingWire} {
  if (!Number.isSafeInteger(keyEpoch) || keyEpoch < 0) throw new Error('invalid P-384 key epoch')
  const content = p384ContentDigest(envelope)
  return {
    payloadDigest: p384PayloadDigest(content, keyEpoch, recipientPublic),
    binding: {recipient_public: base64Encode(recipientPublic), key_epoch: keyEpoch, content_digest: bytesToHex(content)},
  }
}
