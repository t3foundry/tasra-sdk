import {describe, expect, it} from 'vitest'
import {p384ContentDigest, p384DecryptionBinding, p384PayloadDigest} from '../../src/crypto/p384-request.js'
import {dualOperationRequestId} from '../../src/committee/dual-operation.js'
import {requestHash} from '../../src/oid4vp/binding.js'

const hex = (b: Uint8Array) => Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('')
const recipient = (fill: number) => { const key = new Uint8Array(97).fill(fill); key[0] = 4; return key }

describe('P-384 request digests: identical to keykeeper_committee::p384_request', () => {
  it('matches the reference values the Rust crate pins (computed there with openssl, not with either implementation)', () => {
    // envelope = bytes 0x00..=0x3f, key epoch 7, recipient = 0x04 || 0xa5 * 96.
    const envelope = Uint8Array.from({length: 64}, (_, i) => i)
    const content = p384ContentDigest(envelope)
    expect(hex(content)).toBe('ad0ffbd34b1ed174fc14c9877df507494b1816c5bacf75f06585b8ed643cc94d')
    expect(hex(p384PayloadDigest(content, 7, recipient(0xa5)))).toBe('f49bd77c6b29e7deebf4695244d8193c9a3fea0246ae0ba104fd8f0bbe2a2de4')
    expect(hex(p384ContentDigest(new Uint8Array()))).toBe('a15f7ca2b7d33307e680294fd5f9f70d21409b2eb77677442061c79741cd34f5')
  })
  it('moves with every input', () => {
    const content = p384ContentDigest(new TextEncoder().encode('envelope'))
    const base = hex(p384PayloadDigest(content, 4, recipient(1)))
    expect(hex(p384PayloadDigest(p384ContentDigest(new TextEncoder().encode('envelopf')), 4, recipient(1)))).not.toBe(base)
    expect(hex(p384PayloadDigest(content, 5, recipient(1)))).not.toBe(base)
    expect(hex(p384PayloadDigest(content, 4, recipient(2)))).not.toBe(base)
  })
  it('refuses a malformed binding', () => {
    const content = p384ContentDigest(new Uint8Array([1]))
    expect(() => p384PayloadDigest(content.subarray(1), 0, recipient(1))).toThrow(/invalid/)
    expect(() => p384PayloadDigest(content, 0, recipient(1).subarray(1))).toThrow(/invalid/)
    const compressed = recipient(1); compressed[0] = 2
    expect(() => p384PayloadDigest(content, 0, compressed)).toThrow(/invalid/)
    expect(() => p384PayloadDigest(content, -1, recipient(1))).toThrow(/64-bit/)
    expect(() => p384DecryptionBinding(new Uint8Array([1]), 1.5, recipient(1))).toThrow(/epoch/)
  })
  it('prepares the session metadata the verifier agent derives the same digest from', () => {
    const envelope = Uint8Array.from({length: 64}, (_, i) => i)
    const {payloadDigest, binding} = p384DecryptionBinding(envelope, 7, recipient(0xa5))
    expect(hex(payloadDigest)).toBe('f49bd77c6b29e7deebf4695244d8193c9a3fea0246ae0ba104fd8f0bbe2a2de4')
    expect(binding.key_epoch).toBe(7)
    expect(binding.content_digest).toBe('0xad0ffbd34b1ed174fc14c9877df507494b1816c5bacf75f06585b8ed643cc94d')
    expect(Uint8Array.from(atob(binding.recipient_public), c => c.charCodeAt(0))).toEqual(recipient(0xa5))
  })
  it('the dual-control request id of p384-decrypt is the request hash under the decrypt action', () => {
    const slot = new Uint8Array(32).fill(1), digest = new Uint8Array(32).fill(2)
    expect(dualOperationRequestId(43112, slot, 'p384-decrypt', digest)).toBe(hex(requestHash(43112, slot, 'decrypt', digest)))
  })
})
