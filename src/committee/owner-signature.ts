// Slot-owner ("user") signatures for KEM decryption and IBE identity-key extraction.
//
// A slot with a registered owner Ed25519 key (`user_pubkey`) refuses a decryption or
// extraction unless the request carries the owner's signature. The bytes the keeper verifies
// are transcribed from keykeeper-node, not from prose:
//
// - decrypt (`/v1/committee/decrypt/partial`, `/v1/decrypt`, sealed sessions, shard partials):
//   `api/decrypt.rs` `decrypt_user_sig_fingerprint` (:214) and
//   `canonical_decrypt_user_sig_payload` (:234), verified by `enforce_decrypt_user_signature`
//   (:260) as Ed25519 over the FULL payload (no pre-hash). The request id is the request's
//   `x-request-id` header (`api/mod.rs` `extract_request_id`, at most 128 visible-ASCII bytes).
// - IBE extraction (`/v1/shards/ibe/extract`): `api/shards/ibe_extract.rs` `ibe_extract_marker`
//   (:130), verified by `enforce_extract_user_signature` (:141) as Ed25519 over the 32-byte
//   Keccak-256 marker.
//
// Both domains differ from the sign-side `keykeeper:user-sig:v1` payload (signing/frost.ts), so
// a signature for one operation cannot be replayed as another.

import {ed25519} from '@noble/curves/ed25519'
import {sha256} from '@noble/hashes/sha256'
import {keccak_256} from '@noble/hashes/sha3'
import {concatBytes, utf8ToBytes} from '@noble/hashes/utils'
import {hexToBytes} from '../crypto/hex.js'
import type {Ciphertext} from '../crypto/kem.js'
import {TasraError} from '../errors.js'

/** Domain prefix of the owner-signed decryption payload (`keykeeper:user-sig:decrypt:v1`). */
export const DECRYPT_USER_SIGNATURE_DOMAIN = 'keykeeper:user-sig:decrypt:v1'
/** Domain prefix of the ciphertext fingerprint inside the decryption payload. */
export const DECRYPT_USER_SIGNATURE_FINGERPRINT_DOMAIN = 'keykeeper/decrypt-user-sig-fingerprint/v1'
/** Domain prefix of the owner-signed IBE extraction marker (`keykeeper:ibe-extract:v1`). */
export const IBE_EXTRACT_USER_SIGNATURE_DOMAIN = 'keykeeper:ibe-extract:v1'
/** Longest `x-request-id` a keeper reads; a longer header is ignored, so the signature cannot bind it. */
export const MAX_OWNER_SIGNATURE_REQUEST_ID_LEN = 128

/**
 * Produces a 64-byte Ed25519 signature with the slot owner's registered key over exactly the
 * given bytes. Lets a wallet, HSM or non-extractable key sign without exposing the secret key.
 */
export type OwnerSigner = (message: Uint8Array) => Uint8Array | Promise<Uint8Array>

function u64le(n: number): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true)
  return b
}

function slotBytes(slotId: string): Uint8Array {
  if (typeof slotId !== 'string' || !/^(?:0x)?(?:[0-9a-fA-F]{2})+$/.test(slotId)) {
    throw new TasraError('Invalid slot id: expected non-empty hexadecimal bytes')
  }
  return hexToBytes(slotId)
}

/**
 * Refuse a request id the keeper would not read back byte for byte. The header must be non-empty
 * visible ASCII (fetch trims surrounding whitespace, and the keeper drops non-visible bytes and
 * values over 128 bytes), otherwise the keeper sees no id and refuses the signed request.
 */
function requestIdBytes(requestId: string): Uint8Array {
  if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > MAX_OWNER_SIGNATURE_REQUEST_ID_LEN ||
    !/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(requestId)) {
    throw new TasraError(`Invalid request id: expected 1-${MAX_OWNER_SIGNATURE_REQUEST_ID_LEN} visible ASCII characters without surrounding spaces`)
  }
  return utf8ToBytes(requestId)
}

function signed(signature: Uint8Array): Uint8Array {
  if (!(signature instanceof Uint8Array) || signature.length !== 64) throw new TasraError('Owner signature must be 64 bytes')
  return signature
}

/**
 * The 32-byte ciphertext fingerprint the decryption payload binds:
 * `SHA-256(fingerprint-domain ‖ u64_LE(len U) ‖ U ‖ u64_LE(len aeadCt) ‖ aeadCt ‖ u64_LE(len identity) ‖ identity)`.
 * The nonce is excluded because it is derived from `U`.
 *
 * @param ciphertext - KEM ciphertext being decrypted.
 * @param identity - Exact identity (associated data) bytes sent with the request.
 */
export function decryptUserSignatureFingerprint(ciphertext: Ciphertext, identity: Uint8Array): Uint8Array {
  return sha256(concatBytes(
    utf8ToBytes(DECRYPT_USER_SIGNATURE_FINGERPRINT_DOMAIN),
    u64le(ciphertext.u.length), ciphertext.u,
    u64le(ciphertext.aeadCt.length), ciphertext.aeadCt,
    u64le(identity.length), identity,
  ))
}

/**
 * The exact bytes a keeper verifies for an owner-approved decryption:
 * `"keykeeper:user-sig:decrypt:v1" ‖ u64_LE(len slot) ‖ slot ‖ u64_LE(32) ‖ fingerprint ‖
 * u64_LE(len requestId) ‖ requestId`, where `fingerprint` is
 * {@link decryptUserSignatureFingerprint}. The owner signs these bytes directly with Ed25519.
 *
 * @param slotId - Slot identifier as hexadecimal text, with or without 0x.
 * @param ciphertext - KEM ciphertext being decrypted.
 * @param identity - Exact identity (associated data) bytes sent with the request.
 * @param requestId - Value sent as the request's `x-request-id` header.
 */
export function decryptUserSignaturePayload(slotId: string, ciphertext: Ciphertext, identity: Uint8Array, requestId: string): Uint8Array {
  const slot = slotBytes(slotId), rid = requestIdBytes(requestId)
  return concatBytes(
    utf8ToBytes(DECRYPT_USER_SIGNATURE_DOMAIN),
    u64le(slot.length), slot,
    u64le(32), decryptUserSignatureFingerprint(ciphertext, identity),
    u64le(rid.length), rid,
  )
}

/**
 * Sign the decryption payload with the slot owner's 32-byte Ed25519 secret key. Pass the result
 * as `userSignature` and send the same `requestId` as the request's `x-request-id`.
 *
 * @param secretKey - 32-byte Ed25519 owner secret key.
 * @param slotId - Slot identifier as hexadecimal text, with or without 0x.
 * @param ciphertext - KEM ciphertext being decrypted.
 * @param identity - Exact identity (associated data) bytes sent with the request.
 * @param requestId - Value sent as the request's `x-request-id` header.
 */
export function signDecryptUserRequest(secretKey: Uint8Array, slotId: string, ciphertext: Ciphertext, identity: Uint8Array, requestId: string): Uint8Array {
  return ed25519.sign(decryptUserSignaturePayload(slotId, ciphertext, identity, requestId), secretKey)
}

/**
 * The 32-byte message a keeper verifies for an owner-approved IBE identity-key extraction:
 * `Keccak-256("keykeeper:ibe-extract:v1" ‖ identity)`. It binds the identity only; the owner
 * signs these 32 bytes directly with Ed25519, and the signature is reusable for that identity.
 *
 * @param identity - Requested identity, as text (encoded UTF-8) or its exact bytes.
 */
export function ibeExtractUserSignatureMarker(identity: string | Uint8Array): Uint8Array {
  return keccak_256(concatBytes(utf8ToBytes(IBE_EXTRACT_USER_SIGNATURE_DOMAIN), typeof identity === 'string' ? utf8ToBytes(identity) : identity))
}

/**
 * Sign the IBE extraction marker with the slot owner's 32-byte Ed25519 secret key. Pass the
 * result as `userSignature` on an extraction request for the same identity.
 *
 * @param secretKey - 32-byte Ed25519 owner secret key.
 * @param identity - Requested identity, as text (encoded UTF-8) or its exact bytes.
 */
export function signIbeExtractUserRequest(secretKey: Uint8Array, identity: string | Uint8Array): Uint8Array {
  return ed25519.sign(ibeExtractUserSignatureMarker(identity), secretKey)
}

/** @internal Resolve a caller-supplied signature or produce one with the owner signer. */
export async function resolveOwnerSignature(userSignature: Uint8Array | undefined, ownerSigner: OwnerSigner | undefined,
  message: () => Uint8Array): Promise<Uint8Array | undefined> {
  if (userSignature && ownerSigner) throw new TasraError('Pass either userSignature or ownerSigner, not both')
  if (!ownerSigner) return userSignature
  return signed(await ownerSigner(message())).slice()
}
