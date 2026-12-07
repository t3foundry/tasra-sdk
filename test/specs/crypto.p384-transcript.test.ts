import {readFileSync} from 'node:fs'
import {describe, expect, it} from 'vitest'
import {sha384} from '@noble/hashes/sha512'
import {p384OpenTranscript, type P384Transcript, type P384TranscriptClaim} from '../../src/crypto/p384-tdh2.js'

// Printed by the Rust crate from real ceremonies:
// `cargo test -p keykeeper-p384 --test transcript print_transcript_samples -- --ignored --nocapture`.
const vectors = JSON.parse(readFileSync(new URL('../p384-transcript-vectors.json', import.meta.url), 'utf8'))
const un = (h: string) => Uint8Array.from(h.match(/../g) ?? [], x => parseInt(x, 16))
const hex = (b: Uint8Array) => Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('')
const flip = (b: Uint8Array, at: number) => { const out = b.slice(); out[at] = out[at]! ^ 1; return out }

function load(v: any): {claim: P384TranscriptClaim; transcript: P384Transcript; record: Uint8Array} {
  return {
    claim: {chainId: v.chain_id, registry: un(v.registry), slotId: un(v.slot_id), keyEpoch: v.key_epoch, committeeVersion: v.committee_version, k: v.k, members: v.new_members},
    transcript: {
      ceremonyId: un(v.ceremony_id),
      dealers: v.reshare ? v.reshare.dealers : [],
      resharedFrom: v.reshare ? {committeeVersion: v.reshare.old_committee_version, k: v.reshare.old_k} : undefined,
      round1: v.round1.map(un),
      sealKeys: v.seal_keys.map(un),
    },
    record: un(v.mpk + v.transcript_hash),
  }
}

describe('P-384 transcript opening: the same package the Rust crate derives', () => {
  for (const name of ['key_generation', 'reshare']) {
    it(`${name}: key and every verifying share`, () => {
      const v = vectors[name]
      const {claim, transcript, record} = load(v)
      const opened = p384OpenTranscript(claim, transcript, record)
      expect(hex(opened.mpk)).toBe(v.mpk)
      expect(Object.fromEntries([...opened.members].map(([id, y]) => [String(id), hex(y)]))).toEqual(v.members)
      // The committee may be given in any order.
      expect(() => p384OpenTranscript({...claim, members: [...claim.members].reverse()}, transcript, record)).not.toThrow()
    })
  }
  it('a reshare keeps the key of the committee it replaced', () => {
    expect(vectors.reshare.reshare.mpk).toBe(vectors.reshare.mpk)
  })
})

describe('P-384 transcript opening: what is refused', () => {
  for (const name of ['key_generation', 'reshare']) {
    const {claim, transcript, record} = load(vectors[name])
    const open = (c: Partial<P384TranscriptClaim>, t: Partial<P384Transcript>, r = record) => () => p384OpenTranscript({...claim, ...c}, {...transcript, ...t}, r)
    it(`${name}: anything the chain's record does not commit to`, () => {
      expect(open({}, {})).not.toThrow()
      const commits = /not the one the chain's record commits to|does not prove knowledge/
      expect(open({chainId: Number(claim.chainId) + 1}, {})).toThrow(commits)
      expect(open({registry: flip(claim.registry, 0)}, {})).toThrow(commits)
      expect(open({slotId: flip(claim.slotId, 0)}, {})).toThrow(commits)
      expect(open({keyEpoch: Number(claim.keyEpoch) + 1}, {})).toThrow(commits)
      expect(open({committeeVersion: Number(claim.committeeVersion) + 1}, {})).toThrow(commits)
      expect(open({}, {ceremonyId: flip(transcript.ceremonyId, 0)})).toThrow(commits)
      // The transcript hash itself (second half of the record).
      expect(open({}, {}, flip(record, 60))).toThrow(/not the one the chain's record commits to/)
      // A committee with another member.
      expect(open({members: [...claim.members.slice(1), 77]}, {})).toThrow(/commits to|malformed/)
      // A missing or an extra message.
      expect(open({}, {round1: transcript.round1.slice(1)})).toThrow(/commits to/)
      expect(open({}, {sealKeys: [...transcript.sealKeys, new Uint8Array(51)]})).toThrow(/commits to/)
    })
    it(`${name}: a changed first-round message`, () => {
      // Byte 100 is inside the first commitment.
      const round1 = [flip(transcript.round1[0]!, 100), ...transcript.round1.slice(1)]
      expect(open({}, {round1})).toThrow(/malformed|does not prove knowledge|commits to/)
      const short = [transcript.round1[0]!.subarray(1), ...transcript.round1.slice(1)]
      expect(open({}, {round1: short})).toThrow(/first-round message of dealer \d+ is malformed/)
    })
    it(`${name}: another key in the record`, () => {
      // A valid point that is not the key: a member's verifying share.
      const other = un(Object.values(vectors[name].members)[0] as string)
      const forged = Uint8Array.from([...other, ...record.subarray(49)])
      expect(open({}, {}, forged)).toThrow(/another key than the chain records|commits to/)
    })
  }
  it('a reshare without its dealers, a key generation with dealers', () => {
    const rs = load(vectors.reshare)
    expect(() => p384OpenTranscript(rs.claim, {...rs.transcript, dealers: []}, rs.record)).toThrow(/exactly when it is a reshare/)
    const kg = load(vectors.key_generation)
    expect(() => p384OpenTranscript(kg.claim, {...kg.transcript, dealers: [1, 2]}, kg.record)).toThrow(/exactly when it is a reshare/)
    expect(() => p384OpenTranscript(rs.claim, {...rs.transcript, resharedFrom: {committeeVersion: rs.claim.committeeVersion, k: 2}}, rs.record)).toThrow(/does not increase/)
    expect(() => p384OpenTranscript(rs.claim, {...rs.transcript, resharedFrom: {committeeVersion: 1, k: 3}}, rs.record)).toThrow(/commits to/)
  })
})

describe('P-384 transcript opening: a dealer must prove knowledge of its secret', () => {
  it('refuses a key-generation transcript whose proof is broken even when the record commits to it', () => {
    const v = vectors.key_generation
    const {claim, transcript} = load(v)
    const be = (n: number, bytes: number) => { const out = new Uint8Array(bytes); let r = BigInt(n); for (let i = bytes - 1; i >= 0; i--) { out[i] = Number(r & 0xffn); r >>= 8n } return out }
    const cat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap(part => [...part]))
    // The ceremony context of a key generation (suite specification 12.4), rebuilt here.
    const ctx = cat(
      new TextEncoder().encode('keykeeper/p384-tdh2/v1'), Uint8Array.of(1), be(v.chain_id, 8), un(v.registry), un(v.slot_id),
      be(v.key_epoch, 8), be(v.committee_version, 8), un(v.ceremony_id), be(v.k, 2),
      be(v.new_members.length, 2), ...v.new_members.map((id: number) => be(id, 2)),
    )
    const hashOf = (round1: Uint8Array[]) => hex(sha384(cat(ctx, ...round1)))
    // This rebuilt context is the real one: it reproduces the hash the ceremony confirmed.
    expect(hashOf(transcript.round1)).toBe(v.transcript_hash)
    // The last byte of a first-round message is inside the proof's response scalar.
    const first = transcript.round1[0]!
    const round1 = [flip(first, first.length - 1), ...transcript.round1.slice(1)]
    const record = un(v.mpk + hashOf(round1))
    expect(() => p384OpenTranscript(claim, {...transcript, round1}, record)).toThrow(/dealer 1 does not prove knowledge of its secret/)
  })
})
