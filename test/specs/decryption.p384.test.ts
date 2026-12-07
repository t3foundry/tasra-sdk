import {readFileSync} from 'node:fs'
import {gcm} from '@noble/ciphers/aes'
import {p384} from '@noble/curves/p384'
import {hkdf} from '@noble/hashes/hkdf'
import {sha384} from '@noble/hashes/sha512'
import {randomBytes} from '@noble/hashes/utils'
import {describe, expect, it} from 'vitest'
import type {CompoundTokenWire} from '../../src/committee/token.js'
import {p384ContentDigest, p384PayloadDigest} from '../../src/crypto/p384-request.js'
import {p384Encrypt, p384GenerateRecipient, p384OpenTranscript} from '../../src/crypto/p384-tdh2.js'
import {fetchP384Transcript, p384Decrypt} from '../../src/decryption/p384.js'
import {requestHash} from '../../src/oid4vp/binding.js'

// The committee of the Rust vectors: f(x) = 5 + 7x, members 11, 42, 300, threshold 2.
const v = JSON.parse(readFileSync(new URL('../p384-tdh2-vectors.json', import.meta.url), 'utf8'))
const tv = JSON.parse(readFileSync(new URL('../p384-transcript-vectors.json', import.meta.url), 'utf8'))
const un = (h: string) => Uint8Array.from(h.match(/../g) ?? [], x => parseInt(x, 16))
const hex = (b: Uint8Array) => Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('')
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const cat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap(part => [...part]))
const be = (n: number | bigint, bytes: number) => { const out = new Uint8Array(bytes); let r = BigInt(n); for (let i = bytes - 1; i >= 0; i--) { out[i] = Number(r & 0xffn); r >>= 8n } return out }
const big = (b: Uint8Array) => b.reduce((acc, x) => (acc << 8n) | BigInt(x), 0n)
const N = p384.CURVE.n
const G = p384.ProjectivePoint.BASE
const utf8 = (s: string) => new TextEncoder().encode(s)

const slot = {chainId: v.chain_id as number, slotId: un(v.slot_id), keyEpoch: v.key_epoch as number, mpk: un(v.mpk)}
const members = new Map<number, Uint8Array>(v.partials.map((p: any) => [p.identifier, un(p.verifying_share)]))
const ids: number[] = v.partials.map((p: any) => p.identifier)
const secretOf = (id: number) => (5n + 7n * BigInt(id)) % N

/** RFC 9380 expand_message_xmd (SHA-384) to 72 bytes, reduced: the suite's hash to a scalar. */
function hashToScalar(dst: string, ...parts: Uint8Array[]): bigint {
  const prime = cat(utf8(dst), Uint8Array.of(dst.length))
  const b0 = sha384(cat(new Uint8Array(128), ...parts, Uint8Array.of(0, 72, 0), prime))
  const b1 = sha384(cat(b0, Uint8Array.of(1), prime))
  const b2 = sha384(cat(b0.map((x, i) => x ^ b1[i]!), Uint8Array.of(2), prime))
  return big(cat(b1, b2.subarray(0, 24))) % N
}

/** What a keeper does (Rust `partial_decrypt` + `seal_partial`), for the simulated keepers below. */
function keeperPartial(id: number, envelope: Uint8Array, rh: Uint8Array, committeeVersion: number, recipient: Uint8Array, spoil = false): Uint8Array {
  const labelLen = (envelope[42]! << 8) | envelope[43]!
  const uAt = 41 + 1 + 2 + labelLen + 12
  const u = envelope.subarray(uAt, uAt + 49)
  const headerEnd = uAt + 49 + 49 + 48 + 48
  const ctx = cat(utf8('keykeeper/p384-tdh2/v1'), be(slot.chainId, 8), slot.slotId, be(slot.keyEpoch, 8), slot.mpk)
  const bind = cat(rh, be(slot.keyEpoch, 8), be(committeeVersion, 8), sha384(envelope.subarray(41, headerEnd)), sha384(envelope.subarray(headerEnd + 4)))
  const x = secretOf(id)
  const U = p384.ProjectivePoint.fromHex(u)
  const y = members.get(id)!
  const d = U.multiply(x).toRawBytes(true)
  const t = big(randomBytes(48)) % (N - 1n) + 1n
  const e = hashToScalar('keykeeper/p384-tdh2/share-proof/v1', ctx, bind, be(id, 2), y, u, d, G.multiply(t).toRawBytes(true), U.multiply(t).toRawBytes(true))
  const share = cat(be(id, 2), d, be(e, 48), be((t + x * e) % N, 48))
  if (spoil) share[share.length - 1] = share[share.length - 1]! ^ 1
  const eph = p384.utils.randomPrivateKey()
  const enc = p384.getPublicKey(eph, false)
  const z = p384.getSharedSecret(eph, recipient, false).subarray(1, 49)
  const info = cat(enc, recipient, rh, be(id, 2), be(slot.keyEpoch, 8), y)
  const nonce = randomBytes(12)
  const key = hkdf(sha384, z, utf8('keykeeper/p384-tdh2/sealed-partial/v1'), info, 32)
  return cat(enc, nonce, gcm(key, nonce, info).encrypt(share))
}

type Behaviour = 'honest' | 'refuses' | 'spoiled' | 'other-committee' | 'another-keepers-partial'
function network(behaviour: Record<number, Behaviour>, committeeVersion = 5) {
  const calls: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(url)
    const id = Number(new URL(url).hostname.replace('keeper', '').replace('.test', ''))
    const how = behaviour[id] ?? 'honest'
    if (how === 'refuses') return new Response(JSON.stringify({error: 'unavailable'}), {status: 503})
    const body = JSON.parse(String(init?.body))
    const envelope = Uint8Array.from(Buffer.from(body.envelope, 'base64'))
    const recipient = Uint8Array.from(Buffer.from(body.recipient_public, 'base64'))
    const rh = un(String(body.committee_token.request_hash).replace(/^0x/, ''))
    const sealed = keeperPartial(how === 'another-keepers-partial' ? ids.find(other => other !== id)! : id, envelope, rh, committeeVersion, recipient, how === 'spoiled')
    return new Response(JSON.stringify({
      key_slot_id: hex(slot.slotId), identifier: id, key_epoch: body.key_epoch,
      committee_version: how === 'other-committee' ? committeeVersion + 1 : committeeVersion, sealed_partial: b64(sealed),
    }), {status: 200})
  }) as typeof fetch
  return {calls, fetchImpl}
}

async function request(message: Uint8Array) {
  const envelope = await p384Encrypt(slot, utf8('label'), message)
  const recipient = await p384GenerateRecipient()
  const digest = p384PayloadDigest(p384ContentDigest(envelope), slot.keyEpoch, recipient.publicKey)
  const committeeToken = {slot_id: hex(slot.slotId), request_hash: hex(requestHash(slot.chainId, slot.slotId, 'decrypt', digest)), verifier_indexes: [0]} as unknown as CompoundTokenWire
  return {envelope, recipient, committeeToken}
}
const base = (fetchImpl: typeof fetch, r: Awaited<ReturnType<typeof request>>) => ({
  fetchImpl, nodeUrls: ids.map(id => `https://keeper${id}.test`), slot, committeeVersion: 5, threshold: 2, members, ...r,
})
const message = utf8('decrypted through simulated keepers')

describe('p384Decrypt: the client flow against simulated keepers', () => {
  it('decrypts when every keeper is honest', async () => {
    const net = network({})
    expect(hex(await p384Decrypt(base(net.fetchImpl, await request(message))))).toBe(hex(message))
    expect(net.calls.every(url => url.endsWith('/v1/committee/p384/decrypt/partial'))).toBe(true)
  })
  for (const how of ['refuses', 'spoiled', 'other-committee', 'another-keepers-partial'] as const) {
    // The count is what was valid when the threshold became unreachable: 0 or 1, by arrival order.
    it(`still decrypts when one keeper ${how}, and fails when two do`, async () => {
      expect(hex(await p384Decrypt(base(network({42: how}).fetchImpl, await request(message))))).toBe(hex(message))
      await expect(p384Decrypt(base(network({42: how, 300: how}).fetchImpl, await request(message)))).rejects.toThrow(/P-384 partial threshold not met \([01]\/2\)/)
    })
  }
  // The flow stops as soon as the threshold cannot be met, so two keepers misbehave alike.
  const reasons: Array<[Behaviour, RegExp]> = [
    ['spoiled', /keeper11\.test: the share of keeper 11 is not valid/],
    ['other-committee', /keeper11\.test: the keeper answered for another committee version/],
    ['another-keepers-partial', /keeper11\.test: the sealed partial does not open/],
    ['refuses', /keeper11\.test: .*503/],
  ]
  for (const [how, reason] of reasons) {
    it(`names why a keeper that ${how} was skipped`, async () => {
      await expect(p384Decrypt(base(network({11: how, 42: how}).fetchImpl, await request(message)))).rejects.toThrow(reason)
    })
  }
  it('asks no keeper when the token is not bound to this envelope, recipient or slot', async () => {
    const net = network({})
    const r = await request(message)
    await expect(p384Decrypt(base(net.fetchImpl, {...r, envelope: await p384Encrypt(slot, utf8('label'), message)}))).rejects.toThrow(/token is not bound/)
    await expect(p384Decrypt(base(net.fetchImpl, {...r, recipient: await p384GenerateRecipient()}))).rejects.toThrow(/token is not bound/)
    await expect(p384Decrypt(base(net.fetchImpl, {...r, committeeToken: {...r.committeeToken, slot_id: 'ab'.repeat(32)} as CompoundTokenWire}))).rejects.toThrow(/token is for another slot/)
    await expect(p384Decrypt({...base(net.fetchImpl, r), threshold: 4})).rejects.toThrow(/threshold does not fit/)
    await expect(p384Decrypt({...base(net.fetchImpl, r), nodeUrls: ['https://keeper11.test', 'https://keeper11.test/']})).rejects.toThrow(/duplicate keeper endpoint/)
    expect(net.calls).toEqual([])
  })
  it('sends exactly the body the keeper accepts', async () => {
    const bodies: any[] = []
    const net = network({})
    const spy = (async (input: RequestInfo | URL, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return net.fetchImpl(input, init) }) as typeof fetch
    const r = await request(message)
    await p384Decrypt(base(spy, r))
    expect(Object.keys(bodies[0]).sort()).toEqual(['committee_token', 'envelope', 'key_epoch', 'recipient_public'])
    expect(bodies[0].envelope).toBe(b64(r.envelope))
    expect(bodies[0].recipient_public).toBe(b64(r.recipient.publicKey))
    expect(bodies[0].key_epoch).toBe(slot.keyEpoch)
  })
})

describe('fetchP384Transcript', () => {
  const kg = tv.key_generation
  const reply = {
    key_slot_id: kg.slot_id, key_epoch: kg.key_epoch, committee_version: kg.committee_version, ceremony_id: kg.ceremony_id,
    dealers: [], old_committee_version: null, old_k: null, round1: kg.round1.map((m: string) => b64(un(m))), seal_keys: [],
  }
  const serve = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), {status})) as unknown as typeof fetch
  it('returns a transcript that opens against the chain record', async () => {
    let asked = ''
    const fetchImpl = (async (input: RequestInfo | URL) => { asked = String(input); return new Response(JSON.stringify(reply)) }) as typeof fetch
    const served = await fetchP384Transcript('https://keeper1.test/', `0x${kg.slot_id}`, {fetchImpl})
    expect(asked).toBe(`https://keeper1.test/v1/committee/p384/transcript/${kg.slot_id}`)
    expect([served.keyEpoch, served.committeeVersion]).toEqual([kg.key_epoch, kg.committee_version])
    const opened = p384OpenTranscript(
      {chainId: kg.chain_id, registry: un(kg.registry), slotId: un(kg.slot_id), keyEpoch: served.keyEpoch, committeeVersion: served.committeeVersion, k: kg.k, members: kg.new_members},
      served.transcript, un(kg.mpk + kg.transcript_hash))
    expect(hex(opened.mpk)).toBe(kg.mpk)
  })
  it('refuses another slot, a malformed reply, an oversized reply and a refusal', async () => {
    const get = (body: unknown, status = 200) => fetchP384Transcript('https://keeper1.test', kg.slot_id, {fetchImpl: serve(body, status)})
    await expect(get({...reply, key_slot_id: 'cd'.repeat(32)})).rejects.toThrow(/transcript of another slot/)
    await expect(get({...reply, ceremony_id: 'zz'})).rejects.toThrow(/malformed transcript/)
    await expect(get({...reply, round1: Array.from({length: 51}, () => 'AA==')})).rejects.toThrow(/malformed transcript/)
    await expect(get({...reply, old_k: 2})).rejects.toThrow(/malformed transcript/)
    await expect(get({...reply, pad: 'A'.repeat(600 * 1024)})).rejects.toThrow(/exceeds 524288 bytes/)
    await expect(get({error: 'not found'}, 404)).rejects.toThrow()
    await expect(fetchP384Transcript('https://keeper1.test', 'abcd', {fetchImpl: serve(reply)})).rejects.toThrow(/32 bytes of hex/)
  })
})
