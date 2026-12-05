// FROST-Ed25519 signing types and the slot owner's user-gated approval helper.
// Committee signing itself lives in `committee/` (`committeeSign`) and `/app`
// (`tasra.slots.frost(slotId).sign`).

import {hexToBytes} from '../crypto/hex.js'
import {utf8ToBytes, concatBytes} from '@noble/hashes/utils'
import {sha256} from '@noble/hashes/sha256'
import {ed25519} from '@noble/curves/ed25519'
import type {FrostSignature} from '../crypto/frost.js'
import type {OperationReceipt} from '../committee/receipts.js'

function u64le(n: number): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true)
  return b
}

/** FROST group signature with slot, key epoch, message digest and optional keeper receipt. */
export interface FrostSignResult {
  /** Optional keeper evidence; verify separately with verifyOperationReceipt. */
  receipt?: OperationReceipt
  /** Identifier of the slot that produced the result. */
  keySlotId: string
  /** 32-byte compressed Edwards group public key. */
  groupPublicKey: Uint8Array
  /** The group signature (R, z). Verify with verifyFrostSignature(). */
  signature: FrostSignature
  /** SHA-256 of the signed message, as returned by the node. */
  messageSha256: Uint8Array
  /** Slot key epoch reported with the signature. */
  epoch: number
}

// user-gated signature helper

const USER_SIG_DOMAIN = 'keykeeper:user-sig:v1'

/**
 * The canonical payload the node verifies for a user-gated sign:
 *  domain || u64_LE(len slot) || slot || u64_LE(32) || SHA256(message) ||
 *  u64_LE(len requestId) || requestId.
 *
 * @param slotId - 32-byte slot identifier as hexadecimal text.
 * @param message - Raw message bytes to authorize.
 * @param requestId - Request identifier to bind into the owner approval.
 */
export function userSignaturePayload(
  slotId: string,
  message: Uint8Array,
  requestId: string,
): Uint8Array {
  const slot = hexToBytes(slotId)
  const rid = utf8ToBytes(requestId)
  return concatBytes(
    utf8ToBytes(USER_SIG_DOMAIN),
    u64le(slot.length),
    slot,
    u64le(32),
    sha256(message),
    u64le(rid.length),
    rid,
  )
}

/**
 * Sign the user-gated payload with the slot owner's 32-byte Ed25519 secret key.
 *  Pass the result as the operation's `userSignature` together with the same requestId.
 *
 * @param secretKey - 32-byte Ed25519 owner secret key.
 * @param slotId - 32-byte slot identifier as hexadecimal text.
 * @param message - Raw message bytes to authorize.
 * @param requestId - Request identifier to bind into the owner approval.
 */
export function signUserRequest(
  secretKey: Uint8Array,
  slotId: string,
  message: Uint8Array,
  requestId: string,
): Uint8Array {
  return ed25519.sign(userSignaturePayload(slotId, message, requestId), secretKey)
}
