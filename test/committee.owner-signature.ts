// Slot-owner signatures for KEM decryption and IBE identity-key extraction.
//
// keykeeper-node (origin/develop 6dd600d) has NO byte vector for either construction: its tests
// (api/decrypt.rs:1206-1390, api/shards/ibe_extract.rs:1041-1097) sign and verify with random or
// fixed keys but never pin the bytes. So the evidence here is a Rust-free cross-check:
//
//   1. Each step of the keeper's construction is written out below as literal bytes, using the
//      keeper's OWN test fixtures (`ct()` at decrypt.rs:1198, identity "alice", slot "my-slot",
//      request id "fixed-rid-1" at decrypt.rs:1269-1272; identity "did:key:zAlice/labs/2026-08"
//      and `SigningKey::from_bytes(&[7u8; 32])` at ibe_extract.rs:1066-1069).
//   2. test/support/ownerSignatureReference.ts recomputes the digests with code that shares
//      nothing with the SDK (node:crypto SHA-256/Ed25519, a separate Keccak-f[1600]).
//   3. The SDK builders must agree with both, byte for byte.
//
// The pinned digests and the signature below are SDK-computed regression values, NOT server
// vectors; they stop silent drift, they do not prove agreement with a running keeper.
//
// Run: tsx test/committee.owner-signature.ts — exits non-zero on any failure.

import {createHash} from 'node:crypto'
import {ed25519} from '@noble/curves/ed25519'
import {sha256} from '@noble/hashes/sha256'
import {keccak_256, sha3_256} from '@noble/hashes/sha3'
import {
  DECRYPT_USER_SIGNATURE_DOMAIN,
  IBE_EXTRACT_USER_SIGNATURE_DOMAIN,
  decryptUserSignatureFingerprint,
  decryptUserSignaturePayload,
  ibeExtractUserSignatureMarker,
  signDecryptUserRequest,
  signIbeExtractUserRequest,
} from '../src/committee/index.ts'
import {userSignaturePayload} from '../src/signing/frost.ts'
import {collectSealedPartials} from '../src/decryption/sealed.ts'
import {requestIbeExtractionPartials} from '../src/committee/client.ts'
import {createDecryptionRecipient, kemContentDigest, recipientPayloadDigest} from '../src/crypto/recipient.ts'
import {requestHash} from '../src/oid4vp/binding.ts'
import {bytesToHex} from '../src/crypto/hex.ts'
import {keccak256, referenceDecryptFingerprint, referenceDecryptPayload, referenceEd25519Verify, referenceIbeExtractMarker} from './support/ownerSignatureReference.ts'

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
function throwsWith(name: string, re: RegExp, run: () => unknown): void {
  try {
    run()
    ok(name, false, 'did not throw')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    ok(name, re.test(message), `message was ${JSON.stringify(message)}`)
  }
}
async function rejectsWith(name: string, re: RegExp, run: () => Promise<unknown>): Promise<void> {
  try {
    await run()
    ok(name, false, 'did not throw')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    ok(name, re.test(message), `message was ${JSON.stringify(message)}`)
  }
}
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex')
const fill = (n: number, v: number): Uint8Array => new Uint8Array(n).fill(v)
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s)

// The keeper's fixtures.
const serverCt = {u: fill(96, 0x11), nonce: fill(12, 0), aeadCt: Uint8Array.from([0xab, 0xcd, 0xef])} // decrypt.rs:1198-1204
const serverSlotHex = hex(utf8('my-slot')) // b"my-slot", decrypt.rs:1269
const serverIdentity = utf8('alice') // decrypt.rs:1270
const serverRid = 'fixed-rid-1' // decrypt.rs:1271
const ibeIdentity = 'did:key:zAlice/labs/2026-08' // ibe_extract.rs:1069
const ownerSk = fill(32, 7) // ibe_extract.rs:1066 SigningKey::from_bytes(&[7u8; 32])

// ─── the reference Keccak is Keccak-256, not SHA3-256 ─────────────────────────
{
  // Published Keccak-256 values (the Ethereum test vectors), so the reference itself is pinned.
  eq('reference keccak256("")', hex(keccak256(new Uint8Array())), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')
  eq('reference keccak256("abc")', hex(keccak256(utf8('abc'))), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45')
  const twoBlocks = fill(200, 0x61) // crosses the 136-byte rate
  eq('reference keccak256 agrees with @noble across a block boundary', hex(keccak256(twoBlocks)), hex(keccak_256(twoBlocks)))
}

// ─── decrypt fingerprint: decrypt.rs:214-224, step by step ────────────────────
//
//  step | Rust (decrypt.rs)                                  | bytes
//  -----+----------------------------------------------------+-----------------------------------
//  :216 | h.update(b"keykeeper/decrypt-user-sig-fingerprint/v1") | 41 ASCII bytes
//  :217 | h.update((u.len() as u64).to_le_bytes())           | 60 00 00 00 00 00 00 00   (96)
//  :218 | h.update(&u)                                       | 11 × 96
//  :219 | h.update((aead_ct.len() as u64).to_le_bytes())     | 03 00 00 00 00 00 00 00
//  :220 | h.update(&aead_ct)                                 | ab cd ef
//  :221 | h.update((identity.len() as u64).to_le_bytes())    | 05 00 00 00 00 00 00 00
//  :222 | h.update(identity)                                 | 61 6c 69 63 65            ("alice")
//  :223 | Sha256 finalize                                    | 32 bytes
//       | (nonce is NOT hashed)
{
  const preimage = Buffer.concat([
    Buffer.from('6b65796b65657065722f646563727970742d757365722d7369672d66696e6765727072696e742f7631', 'hex'),
    Buffer.from('6000000000000000', 'hex'),
    Buffer.alloc(96, 0x11),
    Buffer.from('0300000000000000', 'hex'),
    Buffer.from('abcdef', 'hex'),
    Buffer.from('0500000000000000', 'hex'),
    Buffer.from('616c696365', 'hex'),
  ])
  eq('fingerprint domain bytes are the ASCII of the Rust literal', preimage.subarray(0, 41).toString('ascii'), 'keykeeper/decrypt-user-sig-fingerprint/v1')
  eq('fingerprint preimage length', preimage.length, 41 + 8 + 96 + 8 + 3 + 8 + 5)
  const expected = createHash('sha256').update(preimage).digest('hex')
  eq('reference fingerprint equals SHA-256 of the hand-assembled preimage', hex(referenceDecryptFingerprint(serverCt.u, serverCt.aeadCt, serverIdentity)), expected)
  eq('SDK fingerprint equals the keeper construction', hex(decryptUserSignatureFingerprint(serverCt, serverIdentity)), expected)
  eq('SDK fingerprint regression value (SDK-computed, not a server vector)', expected, '1cf4ba22875e92d4d8b6dc82c7dee2a796c0f55dc48b92592b05015385e7e25f')
}

// ─── decrypt payload: decrypt.rs:234-250, step by step ────────────────────────
//
//  step | Rust (decrypt.rs)                            | bytes
//  -----+----------------------------------------------+------------------------------------------
//  :243 | USER_SIG_DOMAIN_DECRYPT (:30)                | "keykeeper:user-sig:decrypt:v1" (29 bytes)
//  :244 | (key_slot_id.len() as u64).to_le_bytes()     | 07 00 00 00 00 00 00 00
//  :245 | key_slot_id                                  | 6d 79 2d 73 6c 6f 74      ("my-slot")
//  :246 | 32u64.to_le_bytes()                          | 20 00 00 00 00 00 00 00
//  :247 | ct_fingerprint                               | 32 bytes (above)
//  :248 | (rid.len() as u64).to_le_bytes()             | 0b 00 00 00 00 00 00 00
//  :249 | request_id.as_bytes()                        | "fixed-rid-1"
//  :288 | pk.verify(&payload, &sig) — Ed25519 over the WHOLE payload, no pre-hash
{
  const fp = Buffer.from('1cf4ba22875e92d4d8b6dc82c7dee2a796c0f55dc48b92592b05015385e7e25f', 'hex')
  const expected = Buffer.concat([
    Buffer.from('keykeeper:user-sig:decrypt:v1', 'ascii'),
    Buffer.from('0700000000000000', 'hex'),
    Buffer.from('6d792d736c6f74', 'hex'),
    Buffer.from('2000000000000000', 'hex'),
    fp,
    Buffer.from('0b00000000000000', 'hex'),
    Buffer.from('66697865642d7269642d31', 'hex'),
  ])
  eq('domain constant matches decrypt.rs:30', DECRYPT_USER_SIGNATURE_DOMAIN, 'keykeeper:user-sig:decrypt:v1')
  eq('reference payload equals the hand-assembled bytes', hex(referenceDecryptPayload(utf8('my-slot'), fp, serverRid)), hex(expected))
  const payload = decryptUserSignaturePayload(serverSlotHex, serverCt, serverIdentity, serverRid)
  eq('SDK payload equals the keeper construction byte for byte', hex(payload), hex(expected))
  eq('payload length is 29+8+7+8+32+8+11', payload.length, 103)
  eq('a 0x-prefixed slot id gives the same bytes', hex(decryptUserSignaturePayload(`0x${serverSlotHex}`, serverCt, serverIdentity, serverRid)), hex(expected))

  // A production slot: 32 bytes.
  const slot32 = `0x${'cd'.repeat(32)}`
  const ct = {u: fill(96, 1), nonce: fill(12, 2), aeadCt: fill(48, 3)}
  const id = utf8('did:example:sender')
  eq('32-byte slot payload agrees with the reference', hex(decryptUserSignaturePayload(slot32, ct, id, 'req-42')),
    hex(referenceDecryptPayload(fill(32, 0xcd), referenceDecryptFingerprint(ct.u, ct.aeadCt, id), 'req-42')))

  // The signature verifies under an independent Ed25519 (node:crypto) over exactly these bytes.
  const sig = signDecryptUserRequest(ownerSk, serverSlotHex, serverCt, serverIdentity, serverRid)
  const pk = ed25519.getPublicKey(ownerSk)
  eq('signDecryptUserRequest returns 64 bytes', sig.length, 64)
  ok('the decrypt signature verifies (node:crypto) over the keeper payload', referenceEd25519Verify(pk, expected, sig))
  ok('it does not verify over SHA-256(payload) — the keeper does not pre-hash', !referenceEd25519Verify(pk, sha256(expected), sig))
}

// ─── decrypt payload: every bound field changes the bytes; the nonce does not ───
{
  const slot = `0x${'cd'.repeat(32)}`
  const ct = {u: fill(96, 1), nonce: fill(12, 2), aeadCt: fill(48, 3)}
  const id = utf8('did:example:sender')
  const base = hex(decryptUserSignaturePayload(slot, ct, id, 'req-1'))
  const flip = (b: Uint8Array): Uint8Array => { const c = b.slice(); c[0] = c[0]! ^ 1; return c }
  ok('mutating the slot changes the payload', hex(decryptUserSignaturePayload(`0x${'ce'.repeat(32)}`, ct, id, 'req-1')) !== base)
  ok('mutating U changes the payload', hex(decryptUserSignaturePayload(slot, {...ct, u: flip(ct.u)}, id, 'req-1')) !== base)
  ok('mutating the AEAD ciphertext changes the payload', hex(decryptUserSignaturePayload(slot, {...ct, aeadCt: flip(ct.aeadCt)}, id, 'req-1')) !== base)
  ok('mutating the identity changes the payload', hex(decryptUserSignaturePayload(slot, ct, utf8('did:example:sendeR'), 'req-1')) !== base)
  ok('mutating the request id changes the payload', hex(decryptUserSignaturePayload(slot, ct, id, 'req-2')) !== base)
  eq('the nonce is excluded (decrypt.rs:211-213)', hex(decryptUserSignaturePayload(slot, {...ct, nonce: flip(ct.nonce)}, id, 'req-1')), base)
  // Length prefixes keep (aeadCt, identity) boundaries unambiguous.
  ok('moving a byte between AEAD ciphertext and identity changes the fingerprint',
    hex(decryptUserSignatureFingerprint({...ct, aeadCt: Uint8Array.from([1, 2])}, Uint8Array.from([3]))) !==
    hex(decryptUserSignatureFingerprint({...ct, aeadCt: Uint8Array.from([1])}, Uint8Array.from([2, 3]))))
  // Cross-domain: the sign-side payload over the same 32-byte field never equals the decrypt one.
  const sk = fill(32, 9)
  const decryptSig = signDecryptUserRequest(sk, slot, ct, id, 'req-1')
  ok('a decrypt signature does not verify as a sign-side keykeeper:user-sig:v1 approval',
    !referenceEd25519Verify(ed25519.getPublicKey(sk), userSignaturePayload(slot, decryptUserSignatureFingerprint(ct, id), 'req-1'), decryptSig))

  throwsWith('an empty request id is refused', /Invalid request id/, () => decryptUserSignaturePayload(slot, ct, id, ''))
  throwsWith('a request id longer than the keeper reads is refused', /Invalid request id/, () => decryptUserSignaturePayload(slot, ct, id, 'r'.repeat(129)))
  eq('a 128-character request id is accepted', decryptUserSignaturePayload(slot, ct, id, 'r'.repeat(128)).length, 29 + 8 + 32 + 8 + 32 + 8 + 128)
  throwsWith('a request id fetch would trim is refused', /Invalid request id/, () => decryptUserSignaturePayload(slot, ct, id, ' req'))
  throwsWith('a non-ASCII request id is refused', /Invalid request id/, () => decryptUserSignaturePayload(slot, ct, id, 'réq'))
  throwsWith('a non-hex slot id is refused', /Invalid slot id/, () => decryptUserSignaturePayload('0xzz', ct, id, 'req-1'))
  throwsWith('an empty slot id is refused', /Invalid slot id/, () => decryptUserSignaturePayload('0x', ct, id, 'req-1'))
}

// ─── IBE extraction marker: ibe_extract.rs:130-136, step by step ──────────────
//
//  step | Rust (ibe_extract.rs)                 | bytes
//  -----+---------------------------------------+-------------------------------------------------
//  :132 | Keccak256::new()  (sha3 crate)        | original Keccak padding, not FIPS SHA3-256
//  :133 | h.update(b"keykeeper:ibe-extract:v1") | 24 ASCII bytes
//  :134 | h.update(identity)                    | identity bytes, no length prefix
//  :135 | finalize                              | 32 bytes
//  :157 | vk.verify(&marker, &sig) — Ed25519 over the 32-byte marker
{
  const preimage = Buffer.concat([Buffer.from('6b65796b65657065723a6962652d657874726163743a7631', 'hex'), Buffer.from(ibeIdentity, 'utf8')])
  eq('marker domain bytes are the ASCII of the Rust literal', preimage.subarray(0, 24).toString('ascii'), 'keykeeper:ibe-extract:v1')
  eq('domain constant matches ibe_extract.rs:133', IBE_EXTRACT_USER_SIGNATURE_DOMAIN, 'keykeeper:ibe-extract:v1')
  const expected = hex(keccak256(preimage))
  eq('reference marker equals Keccak-256 of the hand-assembled preimage', hex(referenceIbeExtractMarker(utf8(ibeIdentity))), expected)
  eq('SDK marker (string identity) equals the keeper construction', hex(ibeExtractUserSignatureMarker(ibeIdentity)), expected)
  eq('SDK marker (byte identity) equals the keeper construction', hex(ibeExtractUserSignatureMarker(utf8(ibeIdentity))), expected)
  ok('the marker is not SHA3-256 (wrong padding would be refused)', hex(sha3_256(preimage)) !== expected)
  eq('SDK marker regression value (SDK-computed, not a server vector)', expected, '1b7aa15270a2c96bee9d971c07b6b808b1486bc5fbbdb8ca27b5ca2a2d9a5298')

  // The keeper's own fixture key ([7u8; 32]) signing the keeper's own fixture identity.
  const sig = signIbeExtractUserRequest(ownerSk, ibeIdentity)
  const pk = ed25519.getPublicKey(ownerSk)
  eq('fixture public key (RFC 8032 derivation of [7u8; 32])', hex(pk), 'ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c')
  ok('the extract signature verifies (node:crypto) over the 32-byte marker', referenceEd25519Verify(pk, Buffer.from(expected, 'hex'), sig))
  eq('Ed25519 is deterministic: regression signature (SDK-computed)', hex(sig),
    'a10c3c2d22e214b2fb0e93f1857ee87ab3d3482e679c03583009d00aa94921ba65977b111d1c65b8eaebf5c9fdaccb1560216c4c1478937cb7f3590eccc4700a')

  // ibe_extract.rs:1050-1058, 1074-1088: identity-bound and domain-separated.
  ok('mutating the identity changes the marker', hex(ibeExtractUserSignatureMarker('did:key:zAlice/labs/2026-09')) !== expected)
  ok('a signature for another identity does not verify', !referenceEd25519Verify(pk, Buffer.from(expected, 'hex'), signIbeExtractUserRequest(ownerSk, 'did:key:zAlice/imaging/2026-08')))
  ok('the marker differs from the /v1/shards/key export marker', hex(keccak256(utf8('keykeeper:shard-key-export:v1'))) !== expected)
}

// ─── wiring: ownerSigner on the sealed decrypt and extraction transports ──────
{
  const sent: Array<{url: string; body: Record<string, unknown>; requestId: string | null}> = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      requestId: new Headers(init?.headers).get('x-request-id')})
    // Refuse: these checks are about what is SENT; contribution crypto is covered elsewhere.
    return new Response('{"error":"forbidden"}', {status: 403})
  }) as typeof globalThis.fetch
  try {
    const recipient = await createDecryptionRecipient()
    const slot = fill(32, 7)
    const context = {recipient, chainId: 43112, verifyingShares: new Map([[1, fill(144, 1)]]), threshold: 1, nodeUrls: ['http://keeper-1']}
    const ciphertext = {u: fill(96, 1), nonce: fill(12, 2), aeadCt: fill(48, 3)}
    const identity = utf8('did:example:sender')
    const decryptToken = {slot_id: bytesToHex(slot), request_hash: bytesToHex(requestHash(43112, slot, 'decrypt', recipientPayloadDigest(kemContentDigest(ciphertext, identity), 4, recipient.recipient)))} as never
    const sk = fill(32, 0x42), pk = ed25519.getPublicKey(sk)
    const seen: Uint8Array[] = []
    const ownerSigner = (m: Uint8Array): Uint8Array => { seen.push(m.slice()); return ed25519.sign(m, sk) }

    // Caller-supplied request id.
    sent.length = 0
    await rejectsWith('sealed decrypt with ownerSigner reaches the keeper', /threshold not met|403/, () => collectSealedPartials({
      ...context, committeeToken: decryptToken, ciphertextEpoch: 4, ownerSigner, requestId: 'req-owner-1',
    }, 'decrypt', identity, ciphertext))
    eq('decrypt: the signer is called once per operation', seen.length, 1)
    const keeperPayload = referenceDecryptPayload(slot, referenceDecryptFingerprint(ciphertext.u, ciphertext.aeadCt, identity), 'req-owner-1')
    eq('decrypt: the signer receives exactly the keeper payload', hex(seen[0]!), hex(keeperPayload))
    eq('decrypt: x-request-id is the signed request id', sent[0]!.requestId, 'req-owner-1')
    const wireSig = Buffer.from(String(sent[0]!.body.user_signature), 'hex')
    ok('decrypt: the wire signature verifies as the keeper would (decrypt.rs:288)', referenceEd25519Verify(pk, keeperPayload, wireSig))

    // Generated request id.
    sent.length = 0; seen.length = 0
    await rejectsWith('sealed decrypt with ownerSigner and no request id reaches the keeper', /threshold not met|403/, () => collectSealedPartials({
      ...context, committeeToken: decryptToken, ciphertextEpoch: 4, ownerSigner,
    }, 'decrypt', identity, ciphertext))
    const generated = sent[0]!.requestId
    ok('decrypt: a request id is generated and sent', typeof generated === 'string' && /^[0-9a-f]{32}$/.test(generated))
    ok('decrypt: the generated id is the one signed', referenceEd25519Verify(pk,
      referenceDecryptPayload(slot, referenceDecryptFingerprint(ciphertext.u, ciphertext.aeadCt, identity), generated ?? ''),
      Buffer.from(String(sent[0]!.body.user_signature), 'hex')))

    // Existing parameter unchanged; ambiguous and malformed inputs refused before transport.
    sent.length = 0
    await rejectsWith('decrypt: userSignature alone still works', /threshold not met|403/, () => collectSealedPartials({
      ...context, committeeToken: decryptToken, ciphertextEpoch: 4, userSignature: fill(64, 9), requestId: 'req-x',
    }, 'decrypt', identity, ciphertext))
    eq('decrypt: a caller signature is sent unchanged', sent[0]!.body.user_signature, '09'.repeat(64))
    sent.length = 0
    await rejectsWith('decrypt: userSignature and ownerSigner together are refused', /either userSignature or ownerSigner/, () => collectSealedPartials({
      ...context, committeeToken: decryptToken, ciphertextEpoch: 4, userSignature: fill(64, 9), ownerSigner,
    }, 'decrypt', identity, ciphertext))
    await rejectsWith('decrypt: a signer returning a short signature is refused', /64 bytes/, () => collectSealedPartials({
      ...context, committeeToken: decryptToken, ciphertextEpoch: 4, ownerSigner: () => fill(63, 1),
    }, 'decrypt', identity, ciphertext))
    eq('decrypt: refused inputs send nothing', sent.length, 0)
    seen.length = 0
    await rejectsWith('decrypt: a token bound to other content is refused locally', /./, () => collectSealedPartials({
      ...context, committeeToken: decryptToken, ciphertextEpoch: 4, ownerSigner,
    }, 'decrypt', utf8('did:example:other'), ciphertext))
    eq('decrypt: the owner is never asked to sign a locally refused operation', seen.length, 0)

    // Extraction.
    const ibeId = 'did:example:alice/imaging'
    const ibeToken = {slot_id: bytesToHex(slot), request_hash: bytesToHex(requestHash(43112, slot, 'ibe-extract', recipientPayloadDigest(sha256(utf8(ibeId)), 2, recipient.recipient)))} as never
    sent.length = 0; seen.length = 0
    await rejectsWith('extraction with an async ownerSigner reaches the keeper', /no node served|403/, () => requestIbeExtractionPartials({
      ...context, threshold: undefined, committeeToken: ibeToken, identity: ibeId, ciphertextEpoch: 2,
      ownerSigner: async m => { seen.push(m.slice()); return ed25519.sign(m, sk) },
    }))
    const marker = referenceIbeExtractMarker(utf8(ibeId))
    eq('extract: the signer receives exactly the keeper marker', hex(seen[0]!), hex(marker))
    ok('extract: the wire signature verifies as the keeper would (ibe_extract.rs:157)',
      referenceEd25519Verify(pk, marker, Buffer.from(String(sent[0]!.body.user_signature), 'hex')))
    sent.length = 0; seen.length = 0
    await rejectsWith('sealed extraction with ownerSigner signs the marker', /threshold not met|403/, () => collectSealedPartials({
      ...context, committeeToken: ibeToken, ciphertextEpoch: 2, ownerSigner,
    }, 'ibe-extract', utf8(ibeId)))
    eq('sealed extract: the signer receives the keeper marker', hex(seen[0]!), hex(marker))
    eq('sealed extract: no request id is invented for extraction', sent[0]!.requestId, null)
    await rejectsWith('extract: userSignature and ownerSigner together are refused', /either userSignature or ownerSigner/, () => requestIbeExtractionPartials({
      ...context, committeeToken: ibeToken, identity: ibeId, ciphertextEpoch: 2, userSignature: fill(64, 9), ownerSigner,
    }))
  } finally {
    globalThis.fetch = realFetch
  }
}

if (failures.length > 0) {
  console.error(`✗ committee.owner-signature: ${failures.length} failed of ${passed + failures.length}:`)
  for (const f of failures) console.error('   - ' + f)
  process.exit(1)
}
console.log(`✓ committee.owner-signature: ${passed} checks passed`)
