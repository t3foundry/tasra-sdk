import {describe, expect, it, vi} from 'vitest'
import fc from 'fast-check'
import {gunzipSync, gzipSync} from 'node:zlib'
import {mkdtempSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {p256} from '@noble/curves/p256'
import {sha256} from '@noble/hashes/sha256'
import {bytesToHex} from '@noble/hashes/utils'
import {createIdentity, issueCredential, verifyCredential} from '../../src/app/identity.js'
import {openStatusList, statusHost} from '../../src/app/status-lists.js'
import {createMemoryStore} from '../../src/app/memory-store.js'
import {createFileStore} from '../../src/app/node.js'
import {NETWORKS} from '../../src/chain/networks.js'
import {decodeJson, ed25519HolderKey, holderSigner, signCompactJws} from '../../src/oid4vp/jose.js'
import {p256DidKeyIssuer, parseSdJwt} from '../../src/oid4vp/sd-jwt.js'
import {decodeStatusList, encodeStatusList, hostedStatusListUrl, signStatusListCredential, statusListBit, statusListBits,
  statusListCredentialClaims, statusListEntry, statusListIssuerKey, verifyStatusListCredential} from '../../src/oid4vp/status-list.js'

const URL_A = 'https://status.example/v1/lists/00112233445566778899aabbccddeeff/a'
const claimsOf = (jwt: string) => decodeJson<Record<string, any>>(jwt.split('.')[1]!)
const NOW = 1_800_000_000

describe('bitstring encoding', () => {
  const vectors = JSON.parse(readFileSync(join(import.meta.dirname, '../status-list-vectors.json'), 'utf8')) as {
    bitOrder: {bitsHex: string; set: number[]; clear: number[]}[]
    signedList: {seedHex: string; issuer: string; url: string; capacity: number; revoked: number[]; issuedAt: number; expiresAt: number; encodedList: string; jwt: string; entry: unknown}
  }
  it('matches the Rust bit order vectors (MSB first)', () => {
    for (const v of vectors.bitOrder) {
      const bits = Uint8Array.from(Buffer.from(v.bitsHex, 'hex'))
      for (const i of v.set) expect(statusListBit(bits, i)).toBe(true)
      for (const i of v.clear) expect(statusListBit(bits, i)).toBe(false)
      expect(bytesToHex(statusListBits(bits.length * 8, v.set))).toBe(v.bitsHex)
    }
  })
  it('reproduces the signed cross-implementation vector byte for byte', async () => {
    const s = vectors.signedList, holder = ed25519HolderKey(Uint8Array.from(Buffer.from(s.seedHex, 'hex')))
    expect(holder.did).toBe(s.issuer)
    const jwt = signCompactJws({typ: 'JWT', kid: `${holder.did}#0`}, statusListCredentialClaims({issuer: holder.did, url: s.url,
      encodedList: s.encodedList, issuedAt: s.issuedAt, expiresAt: s.expiresAt}), holderSigner(holder))
    expect(jwt).toBe(s.jwt)
    expect(await decodeStatusList(s.encodedList)).toEqual(statusListBits(s.capacity, s.revoked))
    expect(statusListEntry(s.url, 9)).toEqual(s.entry)
    expect(verifyStatusListCredential(s.jwt, {url: s.url, nowSecs: s.issuedAt + 1})).toMatchObject({issuer: s.issuer, issuedAt: s.issuedAt, expiresAt: s.expiresAt})
  })
  it('round-trips any revoked set through gzip/base64url, readable by zlib', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({min: 1, max: 64}).map(n => n * 8).chain(cap =>
      fc.tuple(fc.constant(cap), fc.uniqueArray(fc.nat({max: cap - 1}), {maxLength: 40}))), async ([cap, set]) => {
      const bits = statusListBits(cap, set), encoded = await encodeStatusList(bits)
      expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(await decodeStatusList(encoded)).toEqual(bits)
      expect(new Uint8Array(gunzipSync(Buffer.from(encoded, 'base64url')))).toEqual(bits)
      for (let i = 0; i < cap; i++) expect(statusListBit(bits, i)).toBe(set.includes(i))
    }), {numRuns: 50})
  })
  it('refuses malformed, padded and oversized encodings and out-of-range indices', async () => {
    await expect(decodeStatusList('AAAA=')).rejects.toThrow()
    await expect(decodeStatusList('not base64!')).rejects.toThrow()
    await expect(decodeStatusList(gzipSync(Buffer.alloc(2048)).toString('base64url'), 1024)).rejects.toThrow(/exceeds/)
    await expect(decodeStatusList(Buffer.from('plain').toString('base64url'))).rejects.toThrow()
    expect(() => statusListBits(12, [])).toThrow(/multiple of 8/)
    expect(() => statusListBits(8, [8])).toThrow()
    expect(() => statusListBit(new Uint8Array(1), 8)).toThrow()
    await expect(encodeStatusList(new Uint8Array())).rejects.toThrow()
  })
})

describe('issuer status list ledger', () => {
  it('never reuses an index, keeps members idempotent and survives reopening', async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.option(fc.constantFrom('a', 'b', 'c', 'd'), {nil: undefined}), {maxLength: 30}), async ops => {
      const issuer = createIdentity(), store = createMemoryStore()
      let list = await openStatusList({issuer, url: URL_A, store, capacity: 64})
      const fresh = new Set<string>(), byMember = new Map<string, string>()
      for (const [n, member] of ops.entries()) {
        if (n === 10) list = await openStatusList({issuer, url: URL_A, store, capacity: 64})
        const entry = await list.allocate(member)
        if (member !== undefined && byMember.has(member)) { expect(entry.statusListIndex).toBe(byMember.get(member)); continue }
        expect(fresh.has(entry.statusListIndex)).toBe(false)
        fresh.add(entry.statusListIndex)
        if (member !== undefined) byMember.set(member, entry.statusListIndex)
      }
    }), {numRuns: 40})
  })
  it('revoke flips exactly one bit of the signed list, and unrevoke restores it', async () => {
    const issuer = createIdentity(), list = await openStatusList({issuer, url: URL_A, capacity: 256})
    for (let i = 0; i < 20; i++) await list.allocate()
    const bitsOf = async (jwt: string) => decodeStatusList(claimsOf(jwt).vc.credentialSubject.encodedList as string)
    const before = await bitsOf(await list.sign({nowSecs: NOW}))
    await list.revoke(13)
    const after = await bitsOf(await list.sign({nowSecs: NOW + 1}))
    let flipped = 0
    for (let i = 0; i < 256; i++) if (statusListBit(before, i) !== statusListBit(after, i)) { flipped++; expect(i).toBe(13) }
    expect(flipped).toBe(1)
    expect(await list.isRevoked(13)).toBe(true)
    await list.revoke(13)
    await list.unrevoke(13)
    expect(await bitsOf(await list.sign({nowSecs: NOW + 2}))).toEqual(before)
    await expect(list.revoke(20)).rejects.toThrow(/never allocated/)
    await expect(list.unrevoke(300)).rejects.toThrow()
  })
  it('signs the exact fields the network verifier checks, with a strictly increasing iat', async () => {
    const issuer = createIdentity(), list = await openStatusList({issuer, url: URL_A, capacity: 64})
    const first = await list.sign({nowSecs: NOW, ttlSecs: 600}), second = await list.sign({nowSecs: NOW})
    const header = decodeJson<Record<string, unknown>>(first.split('.')[0]!), c = claimsOf(first)
    expect(header).toEqual({typ: 'JWT', kid: `${issuer.did}#0`, alg: 'EdDSA'})
    expect(c).toMatchObject({iss: issuer.did, sub: URL_A, jti: URL_A, iat: NOW, exp: NOW + 600,
      vc: {id: URL_A, issuer: issuer.did, type: ['VerifiableCredential', 'StatusList2021Credential'],
        credentialSubject: {id: `${URL_A}#list`, type: 'StatusList2021', statusPurpose: 'revocation'}}})
    expect(c).not.toHaveProperty('nbf')
    expect(claimsOf(second).iat).toBe(NOW + 1)
    expect(verifyStatusListCredential(first, {url: URL_A, nowSecs: NOW})).toMatchObject({issuer: issuer.did, url: URL_A, issuedAt: NOW, algorithm: 'EdDSA'})
    for (let i = 0; i < 29; i++) await list.sign({nowSecs: NOW})
    await expect(list.sign({nowSecs: NOW})).rejects.toThrow(/too quickly/)
    await expect(list.sign({nowSecs: NOW + 100, ttlSecs: 8 * 86400})).rejects.toThrow(/ttlSecs/)
  })
  it('binds the ledger to its issuer, URL and capacity, and refuses a full list', async () => {
    const issuer = createIdentity(), store = createMemoryStore()
    const list = await openStatusList({issuer, url: URL_A, store, capacity: 8})
    for (let i = 0; i < 8; i++) await list.allocate()
    await expect(list.allocate()).rejects.toThrow(/full/)
    await expect(openStatusList({issuer: createIdentity(), url: URL_A, store, capacity: 8})).rejects.toThrow(/different issuer/)
    await expect(openStatusList({issuer, url: URL_A, store, capacity: 16})).rejects.toThrow(/capacity/)
    await expect(list.allocate('__proto__')).rejects.toThrow(/member/)
    await expect(openStatusList({issuer, url: 'http://status.example/x'})).rejects.toThrow(/HTTPS/)
    await store.save((await store.list!('status-list-'))[0]!, {broken: true})
    await expect(openStatusList({issuer, url: URL_A, store, capacity: 8})).rejects.toThrow(/Invalid status list ledger/)
  })
  it('keeps allocations in a durable file store across processes', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sdk-status-ledger-')), issuer = createIdentity()
    const a = await openStatusList({issuer, url: URL_A, store: createFileStore(directory), capacity: 64})
    await a.allocate(); await a.allocate(); await a.revoke(1)
    const b = await openStatusList({issuer, url: URL_A, store: createFileStore(directory), capacity: 64})
    expect((await b.allocate()).statusListIndex).toBe('2')
    expect(await b.isRevoked(1)).toBe(true)
  })
  it('signs P-256 lists for did:jwk and did:key issuers that verify offline', async () => {
    const issuer = createIdentity({algorithm: 'P-256'}), list = await openStatusList({issuer, url: URL_A, capacity: 64})
    expect(verifyStatusListCredential(await list.sign({nowSecs: NOW}), {url: URL_A, nowSecs: NOW}).algorithm).toBe('ES256')
    const didKey = p256DidKeyIssuer(p256.utils.randomPrivateKey())
    const jwt = await signStatusListCredential({issuer: didKey, url: URL_A, bits: new Uint8Array(8), issuedAt: NOW})
    expect(verifyStatusListCredential(jwt, {url: URL_A, nowSecs: NOW}).issuer).toBe(didKey.did)
  })
})

describe('verifyStatusListCredential refusals', () => {
  const issuer = createIdentity()
  const sign = (mutate: (c: Record<string, any>) => void, header: Record<string, unknown> = {typ: 'JWT', kid: `${issuer.did}#0`}, signer = issuer.issuer.signer) => {
    const c = statusListCredentialClaims({issuer: issuer.did, url: URL_A, encodedList: gzipSync(Buffer.alloc(8)).toString('base64url'), issuedAt: NOW, expiresAt: NOW + 3600}) as Record<string, any>
    mutate(c)
    return signCompactJws(header, c, signer)
  }
  const refuse = (jwt: string, pattern: RegExp, url = URL_A) => expect(() => verifyStatusListCredential(jwt, {url, nowSecs: NOW})).toThrow(pattern)
  it('accepts the well-formed list', () => { expect(verifyStatusListCredential(sign(() => {}), {url: URL_A, nowSecs: NOW}).issuer).toBe(issuer.did) })
  it('refuses each broken rule', () => {
    refuse(sign(() => {}, undefined, createIdentity().issuer.signer), /signature/)
    refuse(sign(() => {}), /must all equal/, URL_A + 'x')
    refuse(sign(c => { c.jti = URL_A + '2' }), /must all equal/)
    refuse(sign(c => { c.sub = URL_A + '2' }), /must all equal/)
    refuse(sign(c => { c.vc.id = URL_A + '2' }), /must all equal/)
    refuse(sign(c => { c.vc.credentialSubject.id = 'https://other.example/list#list' }), /same list/)
    refuse(sign(c => { c.vc.credentialSubject.statusPurpose = 'suspension' }), /revocation/)
    refuse(sign(c => { c.vc.credentialSubject.type = 'BitstringStatusList' }), /StatusList2021/)
    refuse(sign(c => { c.vc.type = ['VerifiableCredential'] }), /type/)
    refuse(sign(c => { c.vc.issuer = 'did:jwk:other' }), /vc.issuer/)
    refuse(sign(c => { c.exp = NOW }), /expired/)
    refuse(sign(c => { c.exp = NOW + 8 * 86400 }), /validity/)
    refuse(sign(c => { delete c.iat }), /iat/)
    refuse(sign(c => { c.iat = NOW + 61 }), /iat/)
    refuse(sign(c => { c.nbf = NOW + 1 }), /not yet valid/)
    refuse(sign(c => { c.iss = 'did:web:example.com' }), /did:jwk or did:key/)
    refuse(sign(() => {}, {kid: 'did:jwk:other#0'}), /kid/)
    refuse(sign(() => {}, {crit: ['b64']}), /crit/)
    refuse('a.b', /compact JWS/)
  })
})

describe('credentials.issue status', () => {
  it('writes credentialStatus as a plain, always-disclosed claim', () => {
    const issuer = createIdentity(), holder = createIdentity()
    const credential = issueCredential({issuer, holder, type: 'Member', claims: {role: 'reader'}, status: {listUrl: URL_A, index: 7}})
    const parsed = parseSdJwt(credential)
    expect(parsed.payload.credentialStatus).toEqual(statusListEntry(URL_A, 7))
    expect(parsed.disclosures.map(d => d.name)).toEqual(['role'])
    expect(verifyCredential(credential, {holder}).credentialStatus).toEqual(statusListEntry(URL_A, 7))
    const viaEntry = issueCredential({issuer, holder, type: 'Member', claims: {}, status: statusListEntry(URL_A, 7)})
    expect(parseSdJwt(viaEntry).payload.credentialStatus).toEqual(statusListEntry(URL_A, 7))
  })
  it('stays backward compatible without a status and refuses ambiguous or bad ones', () => {
    const issuer = createIdentity(), holder = createIdentity()
    expect(parseSdJwt(issueCredential({issuer, holder, type: 'Member', claims: {}})).payload).not.toHaveProperty('credentialStatus')
    expect(() => issueCredential({issuer, holder, type: 'Member', claims: {credentialStatus: {}}, status: {listUrl: URL_A, index: 1}})).toThrow(/status option/)
    expect(() => issueCredential({issuer, holder, type: 'Member', claims: {}, status: {listUrl: 'http://x.example/l', index: 1}})).toThrow(/HTTPS/)
    expect(() => issueCredential({issuer, holder, type: 'Member', claims: {}, status: {listUrl: URL_A, index: -1}})).toThrow()
    expect(() => issueCredential({issuer, holder, type: 'Member', claims: {}, status: {...statusListEntry(URL_A, 1), statusListIndex: '01'}})).toThrow(/canonical/)
  })
})

describe('hosted status service client', () => {
  it('derives the list URL from the issuer DID deterministically', () => {
    const did = 'did:jwk:example'
    expect(statusListIssuerKey(did)).toBe(bytesToHex(sha256(new TextEncoder().encode(did))).slice(0, 32))
    expect(hostedStatusListUrl('https://status.example/', did, 'staff')).toBe(`https://status.example/v1/lists/${statusListIssuerKey(did)}/staff`)
    expect(() => hostedStatusListUrl('https://status.example', did, '../x')).toThrow(/name/)
    expect(() => hostedStatusListUrl('https://status.example', did, 'A')).toThrow(/name/)
    expect(() => hostedStatusListUrl('http://status.example', did, 'a')).toThrow(/HTTPS/)
    expect(statusHost({chainId: 43113}).baseUrl).toBe(NETWORKS.testnet.statusHostUrl)
    expect(() => statusHost({chainId: 43112})).toThrow(/No hosted status service/)
  })
  it('publishes with PUT, the JWT media type and no redirects, and reports refusals', async () => {
    const issuer = createIdentity(), fetchImpl = vi.fn<typeof fetch>(async () => new Response('{}', {status: 201}))
    const host = statusHost({baseUrl: 'https://status.example', fetchImpl}), url = host.listUrl(issuer, 'staff')
    const list = await openStatusList({issuer, url, capacity: 64}), jwt = await list.sign()
    expect(await host.publish(jwt)).toBe(url)
    const [target, init] = fetchImpl.mock.calls[0]!
    expect(target).toBe(url)
    expect(init).toMatchObject({method: 'PUT', body: jwt, headers: {'content-type': 'application/jwt'}, redirect: 'error'})
    fetchImpl.mockResolvedValueOnce(Response.json({error: 'iat must be later than the stored list'}, {status: 409}))
    await expect(host.publish(jwt)).rejects.toThrow(/HTTP 409 \(iat must be later/)
    const other = await openStatusList({issuer, url: 'https://elsewhere.example/v1/lists/x/staff', capacity: 64})
    await expect(host.publish(await other.sign())).rejects.toThrow(/not this service/)
    await expect(host.publish('nope')).rejects.toThrow(/compact JWT/)
  })
})
