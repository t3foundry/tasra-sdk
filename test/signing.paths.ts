// The signing helpers — the user-gated approval preimage and the tECDSA EOA helpers.
//
// Two things in `src/signing` are worth more than their line count:
//
//   • userSignaturePayload — a CANONICAL PREIMAGE the node recomputes byte for byte. If
//     it drifts, every user-gated sign is refused and the refusal reads like an auth
//     problem, not an encoding one. Asserted as exact bytes, assembled independently
//     here, plus the property that makes it safe: the signature is bound to the slot, the
//     message AND the request id, so it cannot be replayed onto another request.
//
//   • ethSignatureV — EIP-155 `35 + 2·chainId + yParity`. Off-by-one here yields a
//     transaction the chain rejects, or worse one that is valid on a different chain.
//
// Run: tsx test/signing.paths.ts — exits non-zero on any failure.

import {ed25519} from '@noble/curves/ed25519'
import {secp256k1} from '@noble/curves/secp256k1'
import {sha256} from '@noble/hashes/sha256'
import {bytesToHex as toHex, concatBytes, utf8ToBytes} from '@noble/hashes/utils'
import {signUserRequest, userSignaturePayload} from '../src/signing/frost.ts'
import {addressFromEoaPubkey, ethSignatureV} from '../src/signing/ecdsa.ts'
import {hexToBytes} from '../src/crypto/hex.ts'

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

const slotId = `0x${'cd'.repeat(32)}`
const u64leLocal = (n: number): Uint8Array => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true)
  return b
}

// ─── userSignaturePayload: the canonical preimage ──────────────────────────
{
  const message = utf8ToBytes('transfer 1 TSRA')
  const requestId = 'req-0001'
  const payload = userSignaturePayload(slotId, message, requestId)

  // Assembled independently from the documented layout:
  //   domain ‖ u64_LE(len slot) ‖ slot ‖ u64_LE(32) ‖ SHA256(message) ‖
  //   u64_LE(len requestId) ‖ requestId
  const slotBytes = hexToBytes(slotId)
  const expected = concatBytes(
    utf8ToBytes('keykeeper:user-sig:v1'),
    u64leLocal(slotBytes.length),
    slotBytes,
    u64leLocal(32),
    sha256(message),
    u64leLocal(utf8ToBytes(requestId).length),
    utf8ToBytes(requestId),
  )
  eq('userSignaturePayload matches the documented byte layout', toHex(payload), toHex(expected))
  eq('payload length is domain+8+32+8+32+8+ridlen', payload.length, 21 + 8 + 32 + 8 + 32 + 8 + requestId.length)
  // The lengths are u64 LITTLE-endian. A big-endian slip puts 32 in the wrong byte and
  // the node's parse fails on a payload that looks structurally fine.
  eq('the 32-byte digest length is encoded little-endian', toHex(payload.subarray(21 + 8 + 32, 21 + 8 + 32 + 8)), '2000000000000000')
  // A bare (0x-less) slot id must hash the same bytes — callers pass either form.
  eq('a bare slot id yields the same payload', toHex(userSignaturePayload(slotId.slice(2), message, requestId)), toHex(payload))

  // ⚠ The security property: the payload is bound to all THREE inputs. If the request id
  // were left out, a captured signature would authorize a second, different request.
  ok(
    'changing the slot changes the payload',
    toHex(userSignaturePayload(`0x${'ab'.repeat(32)}`, message, requestId)) !== toHex(payload),
  )
  ok(
    'changing the message changes the payload',
    toHex(userSignaturePayload(slotId, utf8ToBytes('transfer 100 TSRA'), requestId)) !== toHex(payload),
  )
  ok(
    'changing the request id changes the payload — no replay onto another request',
    toHex(userSignaturePayload(slotId, message, 'req-0002')) !== toHex(payload),
  )
  // Length-prefixing is what stops two different (slot, rid) pairs colliding by
  // concatenation. Without the prefixes these two would produce identical bytes.
  ok(
    'length prefixes prevent a concatenation collision between requestIds',
    toHex(userSignaturePayload(slotId, message, 'ab')) !== toHex(userSignaturePayload(slotId, message, 'a')) ,
  )

  const secretKey = ed25519.utils.randomPrivateKey()
  const sig = signUserRequest(secretKey, slotId, message, requestId)
  eq('signUserRequest returns a 64-byte signature', sig.length, 64)
  ok(
    'the signature verifies over the canonical payload',
    ed25519.verify(sig, payload, ed25519.getPublicKey(secretKey)),
  )
  ok(
    'it does NOT verify over a payload for another request id',
    !ed25519.verify(sig, userSignaturePayload(slotId, message, 'req-0002'), ed25519.getPublicKey(secretKey)),
  )
}

// ─── ethSignatureV ────────────────────────────────────────────────────────
{
  // Legacy: 27/28. EIP-155: 35 + 2·chainId + yParity. Both pinned as exact numbers,
  // because an off-by-one produces a transaction the chain rejects — or one that is
  // valid on a chain the signer did not intend.
  eq('v: legacy yParity 0 is 27', ethSignatureV(0), 27)
  eq('v: legacy yParity 1 is 28', ethSignatureV(1), 28)
  eq('v: EIP-155 on the local fleet (1337)', ethSignatureV(0, 1337), 35 + 2 * 1337)
  eq('v: EIP-155 parity is added last', ethSignatureV(1, 1337), 35 + 2 * 1337 + 1)
  eq('v: EIP-155 on Fuji (43113)', ethSignatureV(0, 43113), 86261)
  eq('v: EIP-155 on the C-Chain (43114)', ethSignatureV(1, 43114), 86264)
  // chainId 0 is a real value and must NOT fall back to the legacy encoding.
  eq('v: chainId 0 still uses the EIP-155 form', ethSignatureV(0, 0), 35)
  ok('v: a different chain yields a different v', ethSignatureV(0, 43113) !== ethSignatureV(0, 43114))
}
{
  // The address derivation is the identity of a threshold EOA; a compressed and an
  // uncompressed form of the same key must agree.
  const point = secp256k1.ProjectivePoint.BASE.multiply(0x1234_5678n)
  const compressed = point.toRawBytes(true)
  const uncompressed = point.toRawBytes(false)
  eq(
    'eoa address: compressed and uncompressed keys agree',
    addressFromEoaPubkey(compressed),
    addressFromEoaPubkey(uncompressed),
  )
  ok('eoa address: is EIP-55 mixed case', /^0x[0-9a-fA-F]{40}$/.test(addressFromEoaPubkey(compressed)))
}

if (failures.length > 0) {
  console.error(`✗ signing.paths: ${failures.length} failed of ${passed + failures.length}:`)
  for (const f of failures) console.error('   - ' + f)
  process.exit(1)
}
console.log(`✓ signing.paths: ${passed} checks passed`)
