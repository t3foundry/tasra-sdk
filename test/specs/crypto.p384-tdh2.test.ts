import {readFileSync} from 'node:fs'
import {describe, expect, it} from 'vitest'
import {
  P384_SEALED_PARTIAL_LEN, P384_SHARE_LEN, p384Combine, p384Encrypt, p384EncryptWithRandomness,
  p384GenerateRecipient, p384ImportRecipient, p384OpenPartial,
} from '../../src/crypto/p384-tdh2.js'
import type {P384Recipient} from '../../src/crypto/p384-tdh2.js'

// Printed by the Rust crate: `cargo run -p keykeeper-p384 --example sdk_vectors`.
const v = JSON.parse(readFileSync(new URL('../p384-tdh2-vectors.json', import.meta.url), 'utf8'))
const un = (h: string) => Uint8Array.from(h.match(/../g) ?? [], x => parseInt(x, 16))
const hex = (b: Uint8Array) => Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('')
const ctx = {chainId: v.chain_id, slotId: un(v.slot_id), keyEpoch: v.key_epoch, mpk: un(v.mpk)}
const bind = {requestHash: un(v.request_hash), committeeVersion: v.committee_version}
const members = new Map<number, Uint8Array>(v.partials.map((p: any) => [p.identifier, un(p.verifying_share)]))
const shares: Uint8Array[] = v.partials.map((p: any) => un(p.share))
const flip = (b: Uint8Array, at: number) => { const out = b.slice(); out[at] = out[at]! ^ 1; return out }

describe('P384-TDH2-v1: byte-identical to the Rust crate keykeeper-p384', () => {
  it('makes the same envelope from the same randomness', async () => {
    expect(hex(await p384EncryptWithRandomness(ctx, un(v.label), un(v.message), un(v.rho), un(v.nonce)))).toBe(v.envelope)
  })
  it('opens every sealed partial to the share the keeper made', async () => {
    const recipient = await p384ImportRecipient(un(v.recipient_secret))
    for (const p of v.partials) {
      expect(un(p.sealed).length).toBe(P384_SEALED_PARTIAL_LEN)
      const share = await p384OpenPartial(recipient, un(p.sealed), bind.requestHash, p.identifier, v.key_epoch, un(p.verifying_share))
      expect(share.length).toBe(P384_SHARE_LEN)
      expect(hex(share)).toBe(p.share)
    }
  })
  it('combines any two of the three shares, and all three', async () => {
    for (const pick of [[0, 1], [1, 2], [2, 0], [0, 1, 2]]) {
      expect(hex(await p384Combine(ctx, bind, un(v.envelope), pick.map(i => shares[i]!), v.k, members))).toBe(v.message)
    }
  })
})

describe('P384-TDH2-v1: what is refused', () => {
  const env = un(v.envelope)
  it('a sealed partial under another request, keeper, epoch, verifying share or recipient', async () => {
    const p = v.partials[0]
    const open = (recipient: P384Recipient, sealed: Uint8Array, rh: Uint8Array, id: number, epoch: number, y: Uint8Array) =>
      p384OpenPartial(recipient, sealed, rh, id, epoch, y)
    const s = await p384ImportRecipient(un(v.recipient_secret))
    const [w, rh, y] = [un(p.sealed), bind.requestHash, un(p.verifying_share)]
    await expect(open(s, w, rh, p.identifier, v.key_epoch, y)).resolves.toHaveLength(P384_SHARE_LEN)
    await expect(open(s, w, flip(rh, 0), p.identifier, v.key_epoch, y)).rejects.toThrow(/does not open/)
    await expect(open(s, w, rh, p.identifier + 1, v.key_epoch, y)).rejects.toThrow(/does not open/)
    await expect(open(s, w, rh, p.identifier, v.key_epoch + 1, y)).rejects.toThrow(/does not open/)
    await expect(open(s, w, rh, p.identifier, v.key_epoch, un(v.partials[1].verifying_share))).rejects.toThrow(/does not open/)
    await expect(open(await p384GenerateRecipient(), w, rh, p.identifier, v.key_epoch, y)).rejects.toThrow(/does not open/)
    await expect(open(s, flip(w, w.length - 1), rh, p.identifier, v.key_epoch, y)).rejects.toThrow(/does not open/)
    await expect(open(s, w.subarray(1), rh, p.identifier, v.key_epoch, y)).rejects.toThrow(/malformed/)
  })
  it('too few shares, a repeated keeper, an unknown keeper', async () => {
    await expect(p384Combine(ctx, bind, env, [shares[0]!], v.k, members)).rejects.toThrow(/1 valid shares, 2 are needed/)
    await expect(p384Combine(ctx, bind, env, [shares[0]!, shares[0]!], v.k, members)).rejects.toThrow(/two shares name keeper 11/)
    const fewer = new Map(members); fewer.delete(42)
    await expect(p384Combine(ctx, bind, env, [shares[0]!, shares[1]!], v.k, fewer)).rejects.toThrow(/keeper 42 is not a member/)
  })
  it('a share that is altered, made for another request or committee version, or checked against another verifying share', async () => {
    // Byte 60 is inside D, byte 100 inside e, the last byte inside f.
    for (const at of [60, 100, P384_SHARE_LEN - 1]) {
      await expect(p384Combine(ctx, bind, env, [flip(shares[0]!, at), shares[1]!, shares[2]!], v.k, members)).rejects.toThrow(/share of keeper 11 is (not valid|malformed)/)
    }
    await expect(p384Combine(ctx, {...bind, requestHash: flip(bind.requestHash, 0)}, env, shares, v.k, members)).rejects.toThrow(/share of keeper 11 is not valid/)
    await expect(p384Combine(ctx, {...bind, committeeVersion: v.committee_version + 1}, env, shares, v.k, members)).rejects.toThrow(/share of keeper 11 is not valid/)
    const swapped = new Map(members); swapped.set(11, members.get(42)!)
    await expect(p384Combine(ctx, bind, env, shares, v.k, swapped)).rejects.toThrow(/share of keeper 11 is not valid/)
  })
  it('an envelope that is altered, for another slot, epoch, chain or key', async () => {
    // Label, nonce, U, e and the payload each sit under the ciphertext proof.
    for (const at of [45, 52, 70, 170, env.length - 1]) {
      await expect(p384Combine(ctx, bind, flip(env, at), shares, v.k, members)).rejects.toThrow(/ciphertext is not valid|not a point|not a compressed/)
    }
    await expect(p384Combine({...ctx, slotId: flip(ctx.slotId, 0)}, bind, env, shares, v.k, members)).rejects.toThrow(/names another slot/)
    await expect(p384Combine({...ctx, keyEpoch: v.key_epoch + 1}, bind, env, shares, v.k, members)).rejects.toThrow(/is for key epoch 3, the slot is at 4/)
    await expect(p384Combine({...ctx, chainId: v.chain_id + 1}, bind, env, shares, v.k, members)).rejects.toThrow(/ciphertext is not valid/)
    await expect(p384Combine({...ctx, mpk: un(v.partials[0].verifying_share)}, bind, env, shares, v.k, members)).rejects.toThrow(/ciphertext is not valid/)
    await expect(p384Combine(ctx, bind, env.subarray(0, env.length - 1), shares, v.k, members)).rejects.toThrow(/truncated/)
    await expect(p384Combine(ctx, bind, Uint8Array.from([...env, 0]), shares, v.k, members)).rejects.toThrow(/bytes follow/)
  })
  it('an oversized label or message, a key that is no point', async () => {
    await expect(p384Encrypt(ctx, new Uint8Array(1025), new Uint8Array(1))).rejects.toThrow(/label of 1025 bytes/)
    await expect(p384Encrypt(ctx, new Uint8Array(), new Uint8Array(1024 * 1024 + 1))).rejects.toThrow(/message of 1048577 bytes/)
    await expect(p384Encrypt({...ctx, mpk: new Uint8Array(49)}, new Uint8Array(), new Uint8Array(1))).rejects.toThrow(/slot key/)
  })
})

describe('P384-TDH2-v1: fresh randomness', () => {
  it('two encryptions of one message differ, and each has a valid proof', async () => {
    const [a, b] = [await p384Encrypt(ctx, un(v.label), un(v.message)), await p384Encrypt(ctx, un(v.label), un(v.message))]
    expect(hex(a)).not.toBe(hex(b))
    expect(a.length).toBe(un(v.envelope).length)
    // The vector's shares are for another ciphertext: the envelope passes its own proof and
    // the first share is then refused, which is past the ciphertext check.
    await expect(p384Combine(ctx, bind, a, shares, v.k, members)).rejects.toThrow(/share of keeper 11 is not valid/)
  })
  it('generates distinct recipient keys of the wire length', async () => {
    const [a, b] = [await p384GenerateRecipient(), await p384GenerateRecipient()]
    expect(a.publicKey.length).toBe(97)
    expect(a.publicKey[0]).toBe(4)
    expect(hex(a.publicKey)).not.toBe(hex(b.publicKey))
    // The private key stays inside WebCrypto: usable for the exchange, never exportable.
    expect(a.privateKey.extractable).toBe(false)
    expect(a.privateKey.usages).toEqual(['deriveBits'])
  })
})
