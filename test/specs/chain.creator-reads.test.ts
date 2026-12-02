// ADR-0100 creator-scoped reads. The encoders are pinned two ways: against bytes written out field
// by field from the network's own tests (`creator_usage.rs` `vectors`, `statement.rs`), and against
// `test/creator-reads-vectors.json`, which the network's encoders (keykeeper-fault @ 6dd600d) and
// ed25519-dalek produced for a fixed keeper seed. The client tests assert the exact request a keeper
// receives and that a reply counts only when it verifies under the registered key.
import {readFileSync} from 'node:fs'
import {describe, expect, it, vi} from 'vitest'
import {ed25519} from '@noble/curves/ed25519'
import {bytesToHex, encodePacked, getAddress, hexToBytes, keccak256, recoverTypedDataAddress, toHex, type Address, type Hex} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import {
  CreatorReadError,
  creatorIdentityRef,
  creatorReadRequestBytes,
  creatorReadRequestDigest,
  creatorReadTypedData,
  meteringStatementBytes,
  meteringStatementMessage,
  readCreatorAuditRecords,
  readCreatorMeteringStatements,
  verifyCreatorAuditPage,
  verifyCreatorStatementPage,
  verifyMeteringStatement,
  type CreatorReadRequest,
  type ExpectedCreatorPage,
  type MeteringStatement,
} from '../../src/chain/creatorReads.js'
import type {TasraChainClient} from '../../src/chain/client.js'

interface Dto {chain_id: number; slot_id: Hex; audience: Address; resource: CreatorReadRequest['resource']; from: number; to: number; cursor: number | null; limit: number; issued_at: number; nonce: Hex}
type Json = Record<string, unknown>
const V = JSON.parse(readFileSync(new URL('../creator-reads-vectors.json', import.meta.url), 'utf8')) as {
  keeper_seed: Hex; keeper_public_key: Hex; key_registry: Address
  request: {dto: Dto; bytes: Hex; digest: Hex}
  audit_request: {dto: Dto; bytes: Hex; digest: Hex}
  identity_ref: {chain_id: number; slot: Hex; identity_sha256: Hex; ref: Hex}
  statements: {canonical_bytes: Hex; signed_message: Hex}[]
  statement_page: {reply: Json & {statements: Json[]}; signed_bytes: Hex}
  audit_page: {reply: Json & {rows: Json[]}; signed_bytes: Hex}
}

const fromDto = (d: Dto): CreatorReadRequest => ({chainId: d.chain_id, slotId: d.slot_id, audience: d.audience, resource: d.resource, from: d.from,
  to: d.to, cursor: d.cursor, limit: d.limit, issuedAt: d.issued_at, nonce: d.nonce})
const clone = <T>(v: T): T => structuredClone(v)
const SEED = hexToBytes(V.keeper_seed)
const KEEPER = getAddress(`0x${'22'.repeat(20)}`)
const SLOT: Hex = `0x${'11'.repeat(32)}`
const KR = V.key_registry

function refused(run: () => unknown, code: string): CreatorReadError {
  try {
    run()
  } catch (e) {
    expect(e).toBeInstanceOf(CreatorReadError)
    expect((e as CreatorReadError).code, (e as Error).message).toBe(code)
    return e as CreatorReadError
  }
  throw new Error('accepted')
}

describe('creator read request (W2)', () => {
  it('reproduces creator_usage.rs `vectors` byte for byte, written out field by field', () => {
    // keykeeper-fault/src/creator_usage.rs:546-569, expected hex assembled exactly as the Rust test does.
    const expected = '0x' + toHex('keykeeper-creator-read:v1').slice(2) + '000000000000a869' + 'aa'.repeat(20) + '11'.repeat(32) + '22'.repeat(20) + '01'
      + toHex(1_800_000_000n, {size: 8}).slice(2) + toHex(1_800_086_400n, {size: 8}).slice(2) + '00' + '00000040'
      + toHex(1_800_000_100n, {size: 8}).slice(2) + '33'.repeat(16)
    const bytes = creatorReadRequestBytes(fromDto(V.request.dto), KR)
    expect(bytesToHex(bytes)).toBe(expected)
    expect(bytes.length).toBe(25 + 8 + 20 + 32 + 20 + 1 + 8 + 8 + 1 + 4 + 8 + 16)
    expect(bytesToHex(bytes)).toBe(V.request.bytes)
    expect(creatorReadRequestDigest(fromDto(V.request.dto), KR)).toBe(V.request.digest)
    expect(V.request.digest).toBe(keccak256(expected as Hex))
  })

  it('encodes a present cursor as 0x01 ‖ u64 and the resource code, as the network does', () => {
    const a = creatorReadRequestBytes(fromDto(V.audit_request.dto), KR)
    expect(bytesToHex(a)).toBe(V.audit_request.bytes)
    expect(creatorReadRequestDigest(fromDto(V.audit_request.dto), KR)).toBe(V.audit_request.digest)
    const off = 25 + 8 + 20 + 32 + 20
    expect(a[off]).toBe(4) // audit-ibe-extract
    expect([...a.slice(off + 17, off + 26)]).toEqual([1, 0, 0, 0, 0, 0, 0, 3, 0x2c]) // creator_usage.rs:577
  })

  it('binds every field (creator_usage.rs every_request_field_is_bound)', () => {
    const base = fromDto(V.request.dto), d0 = creatorReadRequestDigest(base, KR)
    expect(creatorReadRequestDigest(base, `0x${'ab'.repeat(20)}`)).not.toBe(d0)
    const muts: Partial<CreatorReadRequest>[] = [{chainId: 43114}, {slotId: `0x10${'11'.repeat(31)}`}, {audience: `0x23${'22'.repeat(19)}`},
      {resource: 'audit-sign', to: base.to}, {from: base.from + 1}, {to: base.to + 1}, {limit: 63}, {issuedAt: base.issuedAt + 1}, {nonce: `0x${'33'.repeat(15)}32`}]
    for (const m of muts) expect(creatorReadRequestDigest({...base, ...m}, KR), JSON.stringify(m)).not.toBe(d0)
  })

  it('refuses what the keeper refuses (creator_usage.rs request_rules_bind)', () => {
    const r = fromDto(V.request.dto)
    expect(() => creatorReadRequestBytes({...r, from: r.to + 1}, KR)).toThrow(/from <= to/)
    expect(() => creatorReadRequestBytes({...r, to: r.from}, KR)).not.toThrow()
    expect(() => creatorReadRequestBytes({...r, to: r.from, resource: 'audit-sign'}, KR)).toThrow(/from < to/)
    expect(() => creatorReadRequestBytes({...r, limit: 65}, KR)).toThrow(/limit/)
    expect(() => creatorReadRequestBytes({...r, limit: 0}, KR)).toThrow(/limit/)
    expect(() => creatorReadRequestBytes({...r, cursor: 5}, KR)).toThrow(/cursor/)
    expect(() => creatorReadRequestBytes({...r, resource: 'audit-decrypt', limit: 500, cursor: 5}, KR)).not.toThrow()
    expect(() => creatorReadRequestBytes({...r, resource: 'audit-decrypt', limit: 501}, KR)).toThrow(/limit/)
    expect(() => creatorReadRequestBytes({...r, nonce: '0x33'}, KR)).toThrow(/nonce/)
  })

  it('signs the existing PresentationOperation with the request digest as payloadDigest', () => {
    const r = fromDto(V.audit_request.dto)
    const td = creatorReadTypedData({request: r, keyRegistry: KR, description: '', exp: r.issuedAt + 300})
    expect(td.domain).toEqual({name: 'Keykeeper Presentation', version: '1', chainId: 43113, verifyingContract: KR})
    expect(td.message).toEqual({chainId: 43113n, slotId: r.slotId, action: 'read-audit', payloadDigest: V.audit_request.digest, description: '', exp: BigInt(r.issuedAt + 300)})
    expect(creatorReadTypedData({request: fromDto(V.request.dto), keyRegistry: KR, description: '', exp: 1}).message.action).toBe('read-metering')
  })

  it('derives the identity pseudonym of the network', () => {
    const i = V.identity_ref
    expect(creatorIdentityRef(i.chain_id, i.slot, i.identity_sha256)).toBe(i.ref)
    expect(i.ref).toBe(keccak256(encodePacked(['string', 'uint64', 'bytes32', 'bytes32'], ['keykeeper-creator-identity-ref:v1', 43113n, i.slot, i.identity_sha256])))
  })
})

describe('window statements', () => {
  const pk = V.keeper_public_key
  const signed = V.statement_page.reply.statements

  it('reproduces statement.rs a_statement_without_units_keeps_its_exact_bytes_and_message', () => {
    // keykeeper-fault/src/statement.rs:433-454 and 478-502, rebuilt field by field.
    const s: MeteringStatement = {chainId: 43112, slotId: `0x${'11'.repeat(32)}`, keeper: `0x${'22'.repeat(20)}`, windowStart: Math.floor(1_700_000_100 / 300) * 300,
      windowSecs: 300, bySubject: [{subject: 'did:key:a', ops: 3}, {subject: 'did:key:b', ops: 1}], signers: [1, 3],
      verifierOperators: [`0x${'33'.repeat(20)}`], verifierUnits: null}
    const want = encodePacked(['string', 'uint64', 'bytes32', 'address', 'uint64', 'uint64', 'uint64', 'uint64', 'string', 'uint64', 'uint64', 'string', 'uint64',
      'uint64', 'uint32', 'uint32', 'uint64', 'address'],
    ['keykeeper-metering-statement:v1', 43112n, s.slotId, s.keeper, BigInt(s.windowStart), 300n, 2n, 9n, 'did:key:a', 3n, 9n, 'did:key:b', 1n, 2n, 1, 3, 1n, s.verifierOperators[0]!])
    expect(bytesToHex(meteringStatementBytes(s))).toBe(want)
    const digest = new Uint8Array(32).fill(9)
    expect(bytesToHex(meteringStatementMessage(s, digest))).toBe(encodePacked(['string', 'uint64', 'address', 'bytes32', 'uint64', 'bytes32'],
      ['keykeeper-metering-statement:v1', 43112n, s.keeper, s.slotId, BigInt(s.windowStart), bytesToHex(digest)]))
  })

  it('verifies both statement kinds the network signed, with byte-identical canonical bytes and messages', () => {
    signed.forEach((raw, i) => {
      const v = verifyMeteringStatement(raw, pk, {chainId: 43113, windowSecs: 300})
      expect(bytesToHex(meteringStatementBytes(v.statement))).toBe(V.statements[i]!.canonical_bytes)
      expect(bytesToHex(meteringStatementMessage(v.statement, hexToBytes(v.digest)))).toBe(V.statements[i]!.signed_message)
      expect(v.digest).toBe(keccak256(V.statements[i]!.canonical_bytes))
      // Ed25519 is deterministic: noble with the same seed signs the network's message identically.
      expect(bytesToHex(ed25519.sign(hexToBytes(V.statements[i]!.signed_message), SEED))).toBe(raw.signature)
    })
    expect(V.statements[1]!.canonical_bytes.startsWith(toHex('keykeeper/window-statement/v1'))).toBe(true)
    expect(verifyMeteringStatement(signed[1], pk, {chainId: 43113}).statement.verifierUnits).toEqual([
      {operator: `0x${'33'.repeat(20)}`, units: 97}, {operator: `0x${'44'.repeat(20)}`, units: 3}])
  })

  it('refuses a statement the accountants refuse', () => {
    const s0 = signed[0] as {statement: Json; digest: Hex; signature: Hex}
    const st = (over: Json) => ({...clone(s0), statement: {...clone(s0.statement), ...over}})
    refused(() => verifyMeteringStatement(st({by_subject: [{subject: '0xvp-a', ops: 4}, {subject: '0xvp-b', ops: 1}]}), pk, {chainId: 43113}), 'bad-signature')
    refused(() => verifyMeteringStatement({...clone(s0), signature: signed[1]!.signature}, pk, {chainId: 43113}), 'bad-signature')
    refused(() => verifyMeteringStatement(s0, ed25519.getPublicKey(new Uint8Array(32).fill(8)), {chainId: 43113}), 'bad-signature')
    refused(() => verifyMeteringStatement(s0, pk, {chainId: 43112}), 'mismatch')
    refused(() => verifyMeteringStatement(s0, pk, {chainId: 43113, windowSecs: 60}), 'mismatch')
    refused(() => verifyMeteringStatement(st({by_subject: [{subject: '0xvp-b', ops: 1}, {subject: '0xvp-a', ops: 3}]}), pk, {chainId: 43113}), 'malformed')
    refused(() => verifyMeteringStatement(st({window_start: 1_800_000_001}), pk, {chainId: 43113}), 'malformed')
    refused(() => verifyMeteringStatement(st({signers: [3, 3]}), pk, {chainId: 43113}), 'malformed')
    refused(() => verifyMeteringStatement({...clone(s0), digest: s0.digest.toUpperCase().replace('0X', '0x')}, pk, {chainId: 43113}), 'malformed') // not lowercase
    refused(() => verifyMeteringStatement(st({extra: 1}), pk, {chainId: 43113}), 'malformed')
    refused(() => verifyMeteringStatement(st({verifier_units: [{operator: `0x${'33'.repeat(20)}`, units: 1}, {operator: `0x${'44'.repeat(20)}`, units: 1}]}), pk, {chainId: 43113}), 'malformed')
    // Removing the units turns a window statement into the other kind: its signature no longer verifies.
    const w = clone(signed[1]) as {statement: Json}
    delete w.statement.verifier_units
    w.statement.verifier_operators = [`0x${'33'.repeat(20)}`, `0x${'44'.repeat(20)}`]
    refused(() => verifyMeteringStatement(w, pk, {chainId: 43113}), 'bad-signature')
  })

  it('orders subjects by UTF-8 bytes, as Rust String does', () => {
    // U+FF5E sorts before U+1F600 in UTF-8 but after it in UTF-16 code units.
    const s0 = signed[0] as {statement: Json}
    const st = {...clone(s0), statement: {...clone(s0.statement), by_subject: [{subject: '～', ops: 1}, {subject: '\u{1f600}', ops: 1}]}}
    refused(() => verifyMeteringStatement(st, V.keeper_public_key, {chainId: 43113}), 'bad-signature') // structure accepted, digest differs
    const rev = {...st, statement: {...st.statement, by_subject: [{subject: '\u{1f600}', ops: 1}, {subject: '～', ops: 1}]}}
    refused(() => verifyMeteringStatement(rev, V.keeper_public_key, {chainId: 43113}), 'malformed')
  })
})

describe('keeper-signed pages', () => {
  const expectedFor = (dto: Dto, over: Partial<ExpectedCreatorPage> = {}): ExpectedCreatorPage =>
    ({request: fromDto(dto), keyRegistry: KR, keeper: KEEPER, keeperPublicKey: V.keeper_public_key, ...over})

  it('verifies the statement page the network built and signed', () => {
    const p = verifyCreatorStatementPage(V.statement_page.reply, expectedFor(V.request.dto, {windowSecs: 300}))
    expect(p).toMatchObject({chainId: 43113, keeper: KEEPER, slotId: SLOT, requestDigest: V.request.digest, nextFrom: 1_800_000_600, servedAt: 1_800_000_101})
    expect(p.statements.map(s => s.statement.windowStart)).toEqual([1_800_000_000, 1_800_000_300])
    expect(bytesToHex(ed25519.sign(hexToBytes(V.statement_page.signed_bytes), SEED))).toBe(V.statement_page.reply.signature)
  })

  it('verifies the audit page the network built and signed', () => {
    const p = verifyCreatorAuditPage(V.audit_page.reply, expectedFor(V.audit_request.dto))
    expect(p).toMatchObject({resource: 'audit-ibe-extract', nextCursor: 810, requestDigest: V.audit_request.digest})
    expect(p.rows).toEqual([
      {id: 811, createdAtMs: 1_800_000_050_123, subject: '0xvp', outcome: 'success', contentSha256: null, identityRef: V.identity_ref.ref, epoch: 3, requestId: 'op-7'},
      {id: 810, createdAtMs: 1_800_000_040_000, subject: '0xvp2', outcome: 'forbidden', contentSha256: `0x${'55'.repeat(32)}`, identityRef: null, epoch: null, requestId: null},
    ])
    expect(bytesToHex(ed25519.sign(hexToBytes(V.audit_page.signed_bytes), SEED))).toBe(V.audit_page.reply.signature)
  })

  it('refuses an altered, truncated, misaddressed or foreign-signed statement page', () => {
    const e = expectedFor(V.request.dto)
    const page = (f: (p: Json & {statements: Json[]}) => void) => { const p = clone(V.statement_page.reply); f(p); return p }
    refused(() => verifyCreatorStatementPage(page(p => { p.statements.pop() }), e), 'bad-signature') // omission
    refused(() => verifyCreatorStatementPage(page(p => { p.served_at = 1_800_000_102 }), e), 'bad-signature')
    refused(() => verifyCreatorStatementPage(page(p => { p.next_from = null }), e), 'bad-signature')
    refused(() => verifyCreatorStatementPage(V.statement_page.reply, {...e, keeperPublicKey: ed25519.getPublicKey(new Uint8Array(32).fill(8))}), 'bad-signature')
    refused(() => verifyCreatorStatementPage(V.statement_page.reply, {...e, request: {...e.request, nonce: `0x${'34'.repeat(16)}`}}), 'mismatch')
    refused(() => verifyCreatorStatementPage(V.statement_page.reply, {...e, keeper: getAddress(`0x${'23'.repeat(20)}`)}), 'mismatch')
    refused(() => verifyCreatorStatementPage(V.statement_page.reply, {...e, request: {...e.request, chainId: 43112}}), 'mismatch')
    refused(() => verifyCreatorStatementPage(V.statement_page.reply, {...e, request: {...e.request, limit: 1}}), 'mismatch') // the limit is signed
    refused(() => verifyCreatorStatementPage(page(p => { p.statements.reverse() }), e), 'malformed')
    refused(() => verifyCreatorStatementPage(page(p => { p.next_from = 1_800_000_300 }), e), 'malformed')
    refused(() => verifyCreatorStatementPage(page(p => { p.extra = 1 }), e), 'malformed')
    refused(() => verifyCreatorStatementPage(page(p => { p.signature = (p.signature as string).toUpperCase().replace('0X', '0x') }), e), 'malformed')
    // A window outside the requested range is refused even though the keeper signed it.
    const narrow = {...e, request: {...e.request, to: 1_800_000_000}}
    refused(() => verifyCreatorStatementPage({...clone(V.statement_page.reply), to: 1_800_000_000, request_digest: creatorReadRequestDigest(narrow.request, KR)}, narrow), 'mismatch')
  })

  it('refuses an altered audit page and binds every row field', () => {
    const e = expectedFor(V.audit_request.dto)
    const row = (over: Json) => { const p = clone(V.audit_page.reply); Object.assign(p.rows[0]!, over); return p }
    for (const over of [{id: 812}, {created_at_ms: 1}, {subject: '0xvq'}, {outcome: 'forbidden'}, {content_sha256: `0x${'55'.repeat(32)}`},
      {identity_ref: null}, {epoch: null}, {epoch: -1}, {request_id: null}, {request_id: 'op-8'}]) {
      refused(() => verifyCreatorAuditPage(row(over), e), 'bad-signature')
    }
    refused(() => verifyCreatorAuditPage({...clone(V.audit_page.reply), resource: 'audit-decrypt'}, e), 'mismatch')
    refused(() => verifyCreatorAuditPage({...clone(V.audit_page.reply), next_cursor: 811}, e), 'malformed')
    refused(() => verifyCreatorAuditPage(row({error_message: 'boom'}), e), 'malformed')
    refused(() => verifyCreatorAuditPage(row({subject: 'x'.repeat(513)}), e), 'malformed')
  })
})

//  the client against a mocked chain and keeper

const creator = privateKeyToAccount(`0x${'42'.repeat(32)}`)
const NOW = 1_800_000_100

/** The canonical request bytes, assembled independently of the module from the body the keeper received. */
function bodyRequestBytes(r: Dto): Hex {
  const codes = {'metering-statements': 1, 'audit-sign': 2, 'audit-decrypt': 3, 'audit-ibe-extract': 4}
  const cursor: Hex = r.cursor === null ? '0x00' : encodePacked(['uint8', 'uint64'], [1, BigInt(r.cursor)])
  return encodePacked(['string', 'uint64', 'address', 'bytes32', 'address', 'uint8', 'uint64', 'uint64', 'bytes', 'uint32', 'uint64', 'bytes16'],
    ['keykeeper-creator-read:v1', BigInt(r.chain_id), KR, r.slot_id, r.audience, codes[r.resource], BigInt(r.from), BigInt(r.to), cursor, r.limit, BigInt(r.issued_at), r.nonce])
}

function chainClient(over: {pubkey?: Hex; assigned?: Address[]; url?: string} = {}) {
  const read = vi.fn(async ({functionName, args}: {functionName: string; args: readonly unknown[]}) => {
    if (functionName === 'nodeOf') {
      expect(getAddress(args[0] as Address)).toBe(KEEPER)
      return {operator: KEEPER, dns: '', url: over.url ?? 'https://k1.example/', p2pAddr: '', pubkey: over.pubkey ?? V.keeper_public_key, active: true}
    }
    if (functionName === 'assignedNodes') {
      expect(args[0]).toBe(SLOT)
      return over.assigned ?? [getAddress(`0x${'21'.repeat(20)}`), KEEPER]
    }
    throw new Error(`unexpected ${functionName}`)
  })
  return {client: {readContract: read, getChainId: async () => 43113}, addresses: {KeyRegistry: KR, NodeRegistry: getAddress(`0x${'92'.repeat(20)}`)}} as unknown as TasraChainClient
}

/** A keeper that answers the request it receives the way `creator_reads.rs` does, signing with the vector seed. */
function keeper(kind: 'statements' | 'audit', opts: {status?: number; reply?: string; seed?: Uint8Array} = {}) {
  const seen: {url: string; init: RequestInit; body: {request: Dto; authorization: Json}}[] = []
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as {request: Dto; authorization: Json}
    seen.push({url, init, body})
    if (opts.status) return new Response(opts.reply ?? '', {status: opts.status})
    const digest = keccak256(bodyRequestBytes(body.request))
    const r = body.request, seed = opts.seed ?? SEED
    if (kind === 'statements') {
      const statements = clone(V.statement_page.reply.statements)
      const bytes = encodePacked(['string', 'uint64', 'address', 'bytes32', 'bytes32', 'uint64', 'uint64', 'uint8', 'uint64', 'uint64',
        'uint64', 'bytes32', 'uint64', 'bytes32'],
      ['keykeeper-creator-statement-page:v1', 43113n, KEEPER, SLOT, digest, BigInt(r.from), BigInt(r.to), 0, 1_800_000_101n, 2n,
        1_800_000_000n, statements[0]!.digest as Hex, 1_800_000_300n, statements[1]!.digest as Hex])
      return Response.json({chain_id: 43113, keeper: KEEPER.toLowerCase(), slot_id: SLOT, request_digest: digest, from: r.from, to: r.to, statements,
        next_from: null, served_at: 1_800_000_101, signature: bytesToHex(ed25519.sign(hexToBytes(bytes), seed))})
    }
    const rows = [{id: 7, created_at_ms: 1_800_000_050_000, subject: '0xvp', outcome: 'success', content_sha256: `0x${'01'.repeat(32)}`, identity_ref: null, epoch: 2, request_id: 'r-1'}]
    const bytes = encodePacked(['string', 'uint64', 'address', 'bytes32', 'bytes32', 'uint8', 'uint64', 'uint64', 'uint8', 'uint64', 'uint64',
      'int64', 'int64', 'uint64', 'string', 'uint64', 'string', 'uint8', 'bytes32', 'uint8', 'uint8', 'int64', 'uint8', 'uint64', 'string'],
    ['keykeeper-creator-audit-page:v1', 43113n, KEEPER, SLOT, digest, 2, BigInt(r.from), BigInt(r.to), 0, 1_800_000_101n, 1n,
      7n, 1_800_000_050_000n, 4n, '0xvp', 7n, 'success', 1, `0x${'01'.repeat(32)}`, 0, 1, 2n, 1, 3n, 'r-1'])
    return Response.json({chain_id: 43113, keeper: KEEPER.toLowerCase(), slot_id: SLOT, request_digest: digest, resource: r.resource, from: r.from, to: r.to,
      rows, next_cursor: null, served_at: 1_800_000_101, signature: bytesToHex(ed25519.sign(hexToBytes(bytes), seed))})
  })
  return {fetchImpl: fetchImpl as unknown as typeof fetch, seen}
}

async function rejection(p: Promise<unknown>, code: string): Promise<CreatorReadError> {
  const e = await p.then(() => { throw new Error('accepted') }, (x: unknown) => x)
  expect(e).toBeInstanceOf(CreatorReadError)
  expect((e as CreatorReadError).code, (e as Error).message).toBe(code)
  return e as CreatorReadError
}

describe('readCreatorMeteringStatements', () => {
  it('sends exactly the W1 request, signed by the creator over the keeper-bound digest, and returns the verified page', async () => {
    const k = keeper('statements')
    const page = await readCreatorMeteringStatements(chainClient(), {slotId: SLOT, keeper: KEEPER, signer: creator, from: 1_800_000_000, to: 1_800_086_400,
      nowSecs: NOW, windowSecs: 300, fetchImpl: k.fetchImpl})
    expect(k.seen).toHaveLength(1)
    const {url, init, body} = k.seen[0]!
    expect(url).toBe(`https://k1.example/v1/metering/${'11'.repeat(32)}/statements/by-creator`)
    expect(init).toMatchObject({method: 'POST', headers: {'content-type': 'application/json'}, redirect: 'error', credentials: 'omit'})
    expect(Object.keys(body)).toEqual(['request', 'authorization'])
    expect(Object.keys(body.request)).toEqual(['chain_id', 'slot_id', 'audience', 'resource', 'from', 'to', 'cursor', 'limit', 'issued_at', 'nonce'])
    expect(body.request).toMatchObject({chain_id: 43113, slot_id: SLOT, audience: KEEPER.toLowerCase(), resource: 'metering-statements',
      from: 1_800_000_000, to: 1_800_086_400, cursor: null, limit: 64, issued_at: NOW})
    expect(body.request.nonce).toMatch(/^0x[0-9a-f]{32}$/)
    expect(Object.keys(body.authorization)).toEqual(['exp', 'description', 'signature', 'delegation'])
    expect(body.authorization).toMatchObject({exp: NOW + 300, delegation: null})
    // The signature recovers to the creator over the operation the keeper rebuilds from the body.
    const signer = await recoverTypedDataAddress({
      domain: {name: 'Keykeeper Presentation', version: '1', chainId: 43113, verifyingContract: KR},
      types: {PresentationOperation: [{name: 'chainId', type: 'uint256'}, {name: 'slotId', type: 'bytes32'}, {name: 'action', type: 'string'},
        {name: 'payloadDigest', type: 'bytes32'}, {name: 'description', type: 'string'}, {name: 'exp', type: 'uint256'}]},
      primaryType: 'PresentationOperation',
      message: {chainId: 43113n, slotId: SLOT, action: 'read-metering', payloadDigest: keccak256(bodyRequestBytes(body.request)),
        description: body.authorization.description as string, exp: BigInt(NOW + 300)},
      signature: body.authorization.signature as Hex,
    })
    expect(signer).toBe(creator.address)
    expect(page.requestDigest).toBe(keccak256(bodyRequestBytes(body.request)))
    expect(page.statements.map(s => [s.statement.windowStart, s.statement.bySubject])).toEqual([
      [1_800_000_000, [{subject: '0xvp-a', ops: 3}, {subject: '0xvp-b', ops: 1}]], [1_800_000_300, [{subject: '0xvp-a', ops: 3}, {subject: '0xvp-b', ops: 1}]]])
    expect(page.nextFrom).toBeNull()
  })

  it('uses a fresh nonce per page and forwards a delegation as the keeper DelegationDto', async () => {
    const k = keeper('statements')
    const delegation = {chain_id: 43113, slot_ids: [SLOT], delegate: creator.address, actions: ['read-metering'], exp: NOW + 3600, nonce: 1, signature: `0x${'ab'.repeat(65)}`}
    const args = {slotId: SLOT, keeper: KEEPER, signer: creator, from: 1_800_000_000, to: 1_800_000_300, nowSecs: NOW, fetchImpl: k.fetchImpl, delegation, limit: 2, ttlSecs: 60}
    await readCreatorMeteringStatements(chainClient(), args)
    await readCreatorMeteringStatements(chainClient(), args)
    expect(k.seen[0]!.body.request.nonce).not.toBe(k.seen[1]!.body.request.nonce)
    expect(k.seen[0]!.body.authorization).toMatchObject({exp: NOW + 60, delegation})
    expect(k.seen[0]!.body.request.limit).toBe(2)
    await expect(readCreatorMeteringStatements(chainClient(), {...args, delegation: {...delegation, actions: ['read-audit']}})).rejects.toThrow(/read-metering/)
    expect(k.seen).toHaveLength(2)
  })

  it('refuses a page signed by a key other than the registered one', async () => {
    await rejection(readCreatorMeteringStatements(chainClient(), {slotId: SLOT, keeper: KEEPER, signer: creator, from: 1_800_000_000, to: 1_800_086_400,
      nowSecs: NOW, fetchImpl: keeper('statements', {seed: new Uint8Array(32).fill(8)}).fetchImpl}), 'bad-signature')
  })

  it('reads nothing from a keeper that is not assigned or not registered, and checks arguments before any read', async () => {
    const base = {slotId: SLOT, keeper: KEEPER, signer: creator, from: 1_800_000_000, to: 1_800_086_400, nowSecs: NOW}
    const k = keeper('statements')
    await rejection(readCreatorMeteringStatements(chainClient({assigned: [getAddress(`0x${'21'.repeat(20)}`)]}), {...base, fetchImpl: k.fetchImpl}), 'not-assigned')
    await rejection(readCreatorMeteringStatements(chainClient({pubkey: '0x'}), {...base, fetchImpl: k.fetchImpl}), 'not-registered')
    const chain = chainClient()
    await expect(readCreatorMeteringStatements(chain, {...base, limit: 65, fetchImpl: k.fetchImpl})).rejects.toThrow(/limit/)
    await expect(readCreatorMeteringStatements(chain, {...base, from: base.to + 1, fetchImpl: k.fetchImpl})).rejects.toThrow(/from <= to/)
    await expect(readCreatorMeteringStatements(chain, {...base, ttlSecs: 301, fetchImpl: k.fetchImpl})).rejects.toThrow(/ttlSecs/)
    await expect(readCreatorMeteringStatements(chain, {...base, description: 'x'.repeat(513), fetchImpl: k.fetchImpl})).rejects.toThrow(/description/)
    expect((chain.client.readContract as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0)
    expect(k.seen).toHaveLength(0)
    await expect(readCreatorMeteringStatements(chainClient({url: 'http://k1.example'}), {...base, fetchImpl: k.fetchImpl})).rejects.toThrow(/transport policy/)
  })

  it('maps keeper refusals to typed errors with the keeper code', async () => {
    const base = {slotId: SLOT, keeper: KEEPER, signer: creator, from: 1_800_000_000, to: 1_800_086_400, nowSecs: NOW}
    const run = (status: number, reply: string) => readCreatorMeteringStatements(chainClient(), {...base, fetchImpl: keeper('statements', {status, reply}).fetchImpl})
    const e403 = await rejection(run(403, '{"error":"not the creator","code":"not_creator"}'), 'refused')
    expect([e403.status, e403.keeperCode, e403.retryable]).toEqual([403, 'not_creator', false])
    const e503 = await rejection(run(503, '{"error":"creator read","code":"chain_unavailable"}'), 'refused')
    expect([e503.keeperCode, e503.retryable]).toEqual(['chain_unavailable', true])
    expect((await rejection(run(403, '{"error":"x","code":"auth_replayed"}'), 'refused')).retryable).toBe(true)
    expect((await rejection(run(404, '{"error":"no log","code":"statement_log_off"}'), 'refused')).keeperCode).toBe('statement_log_off')
    await rejection(run(404, ''), 'unsupported')
    await rejection(run(405, ''), 'unsupported')
  })
})

describe('readCreatorAuditRecords', () => {
  it('sends the audit request with its resource and cursor, signed for read-audit, and returns the verified rows', async () => {
    const k = keeper('audit')
    const page = await readCreatorAuditRecords(chainClient(), {slotId: SLOT, keeper: KEEPER, signer: creator, resource: 'audit-sign', from: 1_800_000_000,
      to: 1_800_086_400, cursor: 9, limit: 10, nowSecs: NOW, fetchImpl: k.fetchImpl, description: 'audit export'})
    const {url, body} = k.seen[0]!
    expect(url).toBe(`https://k1.example/v1/audit/${'11'.repeat(32)}/by-creator`)
    expect(body.request).toMatchObject({resource: 'audit-sign', cursor: 9, limit: 10, audience: KEEPER.toLowerCase()})
    expect(body.authorization.description).toBe('audit export')
    const signer = await recoverTypedDataAddress({
      ...creatorReadTypedData({request: fromDto(body.request), keyRegistry: KR, description: 'audit export', exp: NOW + 300}),
      signature: body.authorization.signature as Hex,
    })
    expect(signer).toBe(creator.address)
    expect(creatorReadTypedData({request: fromDto(body.request), keyRegistry: KR, description: '', exp: 0}).message.payloadDigest).toBe(keccak256(bodyRequestBytes(body.request)))
    expect(page.rows).toEqual([{id: 7, createdAtMs: 1_800_000_050_000, subject: '0xvp', outcome: 'success', contentSha256: `0x${'01'.repeat(32)}`,
      identityRef: null, epoch: 2, requestId: 'r-1'}])
    expect(page.nextCursor).toBeNull()
  })

  it('refuses a non-audit resource and an empty range', async () => {
    const base = {slotId: SLOT, keeper: KEEPER, signer: creator, from: 1_800_000_000, to: 1_800_000_000, nowSecs: NOW, fetchImpl: keeper('audit').fetchImpl}
    await expect(readCreatorAuditRecords(chainClient(), {...base, resource: 'audit-decrypt'})).rejects.toThrow(/from < to/)
    await expect(readCreatorAuditRecords(chainClient(), {...base, to: base.to + 1, resource: 'metering-statements' as never})).rejects.toThrow(/resource/)
  })
})
