// Threshold ECDSA (secp256k1) helpers for EVM EOAs: the signature shape that
// committee eoa-digest signing returns (`committeeSignEoaDigest`,
// `tasra.slots.ecdsa`), the EVM `v` mapping and the address derivation.

import {bytesToHex as toHex} from '@noble/hashes/utils'
import {secp256k1} from '@noble/curves/secp256k1'
import {keccak_256} from '@noble/hashes/sha3'

/** Threshold ECDSA signature components, recovery identifier and signing public key. */
export interface EoaSignature {
  /** 33-byte compressed secp256k1 group public key (the EOA's pubkey). */
  groupPublicKey: Uint8Array
  /** 32-byte big-endian r. */
  r: Uint8Array
  /** 32-byte big-endian s (low-s normalized per EIP-2). */
  s: Uint8Array
  /** Raw recovery id, 0 or 1. Use ethSignatureV() to get the EVM `v`. */
  yParity: 0 | 1
}

/**
 * Map the raw recovery id (0/1) to an Ethereum `v`: legacy 27/28, or EIP-155
 *  (`35 + 2*chainId + yParity`) when a chainId is given.
 *
 * @param yParity - Recovery parity, zero or one.
 * @param chainId - Optional chain identifier for an EIP-155 transaction signature.
 */
export function ethSignatureV(yParity: number, chainId?: number): number {
  return chainId === undefined ? 27 + yParity : 35 + 2 * chainId + yParity
}

// EIP-55 checksum: uppercase each hex nibble whose matching keccak nibble is at least 8.
function toChecksumAddress(addrLowerNoPrefix: string): string {
  const hash = toHex(keccak_256(addrLowerNoPrefix)) // keccak of the lowercase ASCII hex
  let out = ''
  for (let i = 0; i < addrLowerNoPrefix.length; i++) {
    out += parseInt(hash[i]!, 16) >= 8 ? addrLowerNoPrefix[i]!.toUpperCase() : addrLowerNoPrefix[i]!
  }
  return out
}

/**
 * Derive the EIP-55 checksummed `0x` Ethereum address of a threshold EOA from its
 * secp256k1 group public key - pass `EoaSignature.groupPublicKey` (33-byte
 * compressed) or a 65-byte uncompressed key. Pure `@noble` (no ethers/web3): the
 * key is decompressed, keccak-256'd over X||Y, and the low 20 bytes are checksummed.
 * This is what an ethers `Signer.getAddress()` returns for a Tasra EOA slot.
 *
 * @param pubkey - SEC1-encoded secp256k1 public key, compressed or uncompressed.
 */
export function addressFromEoaPubkey(pubkey: Uint8Array): `0x${string}` {
  const uncompressed = secp256k1.ProjectivePoint.fromHex(pubkey).toRawBytes(false)
  const addr = toHex(keccak_256(uncompressed.subarray(1)).subarray(12)) // keccak(X||Y) to last 20B
  return `0x${toChecksumAddress(addr)}`
}
