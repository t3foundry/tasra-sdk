// Creator-scoped, keeper-signed usage and audit reads (network ADR-0100).
//
// A slot's CURRENT creator (or a key it delegated `read-metering` / `read-audit` to) reads the
// slot's metering statements and audit rows from one keeper, without any operator credential:
//
//   POST /v1/metering/:id/statements/by-creator   resource metering-statements, action read-metering
//   POST /v1/audit/:id/by-creator                  resource audit-sign | audit-decrypt | audit-ibe-extract,
//                                                  action read-audit
//
// The caller signs the existing EIP-712 `PresentationOperation` with `payloadDigest` = keccak256 of
// the canonical READ REQUEST (`keykeeper-creator-read:v1`), which binds chain, KeyRegistry, slot,
// audience, resource, range, page, issue time and a 16-byte nonce. One signature authorizes exactly
// one page at one keeper, once.
//
// The keeper signs the whole reply with its registered ed25519 operator key: a statement page
// (`keykeeper-creator-statement-page:v1`) or an audit page (`keykeeper-creator-audit-page:v1`).
// Every statement inside a page is also the keeper-signed window statement the accountants bill
// from (`keykeeper-metering-statement:v1`, or `keykeeper/window-statement/v1` when it counts
// verifier units). The SDK verifies all of them under the key NodeRegistry holds for the keeper,
// never a key the reply names, and returns only signed fields.
//
// Every encoder mirrors `keykeeper_fault::creator_usage` and `keykeeper_fault::statement` byte for
// byte; `test/creator-reads-vectors.json` pins them against bytes the network's own encoders made.

import {ed25519} from '@noble/curves/ed25519'
import {keccak_256} from '@noble/hashes/sha3'
import {concatBytes, randomBytes, utf8ToBytes} from '@noble/hashes/utils'
import {bytesToHex, getAddress, hexToBytes, isAddress, type Address, type Hex} from 'viem'
import {TasraError} from '../errors.js'
import {keeperEndpoint, readBoundedText} from '../internal/keeperHttp.js'
import {withNetworkDeadline} from '../internal/network.js'
import {
  PRESENTATION_EIP712_NAME,
  PRESENTATION_EIP712_VERSION,
  PRESENTATION_OPERATION_TYPES,
  type TypedDataSigner,
} from '../oid4vp/verifier-agent.js'
import type {PresentationDelegation} from '../verifier-agent/index.js'
import {keyRegistryAbi} from './abis/keyRegistry.js'
import {nodeRegistryAbi} from './abis/nodeRegistry.js'
import {chainIdOf} from './chainId.js'
import type {TasraChainClient} from './client.js'
import {requireAddress} from './deployments.js'

/** Domain tag of the canonical read request whose keccak256 the creator signs. */
export const CREATOR_READ_DOMAIN = 'keykeeper-creator-read:v1'
/** Domain tag of a keeper-signed page of metering statements. */
export const CREATOR_STATEMENT_PAGE_DOMAIN = 'keykeeper-creator-statement-page:v1'
/** Domain tag of a keeper-signed page of audit rows. */
export const CREATOR_AUDIT_PAGE_DOMAIN = 'keykeeper-creator-audit-page:v1'
/** Domain tag of a window statement without verifier units. */
export const METERING_STATEMENT_DOMAIN = 'keykeeper-metering-statement:v1'
/** Domain tag of a window statement that counts each verifier's authorizations. */
export const WINDOW_STATEMENT_DOMAIN = 'keykeeper/window-statement/v1'
/** Domain tag of the per-slot identity pseudonym in decrypt and IBE audit rows. */
export const CREATOR_IDENTITY_REF_DOMAIN = 'keykeeper-creator-identity-ref:v1'
/** Operation action that authorizes a metering-statement read; name it in a delegation to allow one. */
export const READ_METERING_ACTION = 'read-metering'
/** Operation action that authorizes an audit read; name it in a delegation to allow one. */
export const READ_AUDIT_ACTION = 'read-audit'

/** Largest statement page a keeper serves. */
const MAX_STATEMENT_PAGE = 64
/** Largest audit page a keeper serves. */
const MAX_AUDIT_PAGE = 500
/** Longest a read authorization lives, and how stale its issue time may be, in seconds. */
const MAX_READ_AUTH_SECS = 300
/** Largest `description` a keeper accepts, in UTF-8 bytes. */
const MAX_DESCRIPTION_BYTES = 512
/** Byte cap on a row's subject, outcome and request id. */
const MAX_ROW_STRING_BYTES = 512
/** Caps of one window statement. */
const MAX_SUBJECTS = 4096
const MAX_SIGNERS = 64
const MAX_VERIFIERS = 64
/** Largest reply read: 64 statements of up to 4096 subjects each, or 500 audit rows. */
const MAX_STATEMENT_REPLY_BYTES = 32 * 1024 * 1024
const MAX_AUDIT_REPLY_BYTES = 2 * 1024 * 1024

/** What a creator reads. The name and its one-byte code are both part of the signed request. */
export type CreatorReadResource = 'metering-statements' | 'audit-sign' | 'audit-decrypt' | 'audit-ibe-extract'
/** The audit resources: one per kind of operation the keeper records. */
export type CreatorAuditResource = Exclude<CreatorReadResource, 'metering-statements'>

const RESOURCE_CODES: Record<CreatorReadResource, number> = {
  'metering-statements': 1, 'audit-sign': 2, 'audit-decrypt': 3, 'audit-ibe-extract': 4,
}
const isAudit = (r: CreatorReadResource) => r !== 'metering-statements'
const actionOf = (r: CreatorReadResource) => isAudit(r) ? READ_AUDIT_ACTION : READ_METERING_ACTION

/**
 * One creator read request: exactly one page at one keeper. Every field is signed.
 * Statements take `from`/`to` as inclusive window starts and no cursor; audit reads take
 * `[from, to)` on row creation time and an optional cursor (the previous page's `nextCursor`).
 */
export interface CreatorReadRequest {
  /** Chain the keeper serves. */
  chainId: number
  /** 32-byte slot id. */
  slotId: Hex
  /** Operator address of the keeper that may serve it, or the zero address for any assigned keeper. */
  audience: Address
  /** What is read. */
  resource: CreatorReadResource
  /** Range start, Unix seconds. */
  from: number
  /** Range end, Unix seconds. */
  to: number
  /** Audit only: exclusive upper bound on row id, or `null` for the newest rows. Statements: `null`. */
  cursor: number | null
  /** Page size: 1 to 64 statements, or 1 to 500 audit rows. */
  limit: number
  /** Unix seconds the request was issued; a keeper accepts it for 300 s. */
  issuedAt: number
  /** 16 random bytes; a keeper serves one request digest once. */
  nonce: Hex
}

/**
 * Stable refusal categories of a creator read; branch on `code`, never on the message.
 * `not-registered`: NodeRegistry holds no 32-byte identity key or URL for the keeper.
 * `not-assigned`: the keeper is not assigned to the slot, so its signature cannot speak for it.
 * `unreachable`: the keeper could not be reached or its reply could not be read (retryable).
 * `unsupported`: the keeper predates these routes (404 or 405 without a refusal code).
 * `refused`: the keeper refused the request; `status` and `keeperCode` say why.
 * `malformed`: the reply is not a well-formed page. `mismatch`: it is about another chain,
 * keeper, slot, request, range or resource. `bad-signature`: a page or statement signature, or a
 * statement digest, does not verify.
 */
export type CreatorReadErrorCode = 'not-registered' | 'not-assigned' | 'unreachable' | 'unsupported' | 'refused' | 'malformed' | 'mismatch' | 'bad-signature'

/** A creator read that failed, or a reply that was not accepted. */
export class CreatorReadError extends TasraError {
  /** Refusal category; never infer it from the message. */
  readonly code: CreatorReadErrorCode
  /** HTTP status of a keeper refusal. */
  readonly status?: number
  /** The keeper's stable refusal code (for example `not_creator`, `auth_replayed`, `statement_log_off`). */
  readonly keeperCode?: string

  constructor(code: CreatorReadErrorCode, message: string, opts: {status?: number; keeperCode?: string; retryable?: boolean; cause?: unknown} = {}) {
    super(message, {cause: opts.cause, retryable: opts.retryable ?? code === 'unreachable'})
    this.code = code
    if (opts.status !== undefined) this.status = opts.status
    if (opts.keeperCode !== undefined) this.keeperCode = opts.keeperCode
  }
}

/** A window statement as the keeper signed it. Hex fields are lowercase. */
export interface MeteringStatement {
  /** Chain the keeper serves. */
  chainId: number
  /** 32-byte slot id. */
  slotId: Hex
  /** Operator address of the stating keeper. */
  keeper: Hex
  /** Unix seconds; a multiple of `windowSecs`. */
  windowStart: number
  /** Window length in seconds. */
  windowSecs: number
  /** Successful metered operations per subject (a presentation's `vp_hash`), ascending by subject bytes. */
  bySubject: {subject: string; ops: number}[]
  /** FROST signer identifiers that signed in the window, ascending. */
  signers: number[]
  /** Verifier operators that authorized in the window, ascending. */
  verifierOperators: Hex[]
  /** Authorizations counted per verifier operator, or `null` for a statement that does not count them. */
  verifierUnits: {operator: Hex; units: number}[] | null
}

/** A window statement whose digest and keeper signature verified. */
export interface VerifiedMeteringStatement {
  /** The signed statement; nothing outside it is returned. */
  statement: MeteringStatement
  /** keccak256 of the statement's canonical bytes. */
  digest: Hex
  /** The keeper's 64-byte ed25519 signature. */
  signature: Hex
}

/** A keeper-signed page of window statements whose page and statement signatures verified. */
export interface CreatorStatementPage {
  /** Chain the keeper serves. */
  chainId: number
  /** Operator address of the keeper that signed the page (checksummed). */
  keeper: Address
  /** Slot the page is about. */
  slotId: Hex
  /** Digest of the request this page answers. */
  requestDigest: Hex
  /** Requested first window start. */
  from: number
  /** Requested last window start. */
  to: number
  /** Statements held for windows in `[from, to]`, ascending by window start. */
  statements: VerifiedMeteringStatement[]
  /** `from` of the next page, or `null` when the range is exhausted. */
  nextFrom: number | null
  /** Unix seconds the keeper served the page. */
  servedAt: number
  /** The keeper's ed25519 page signature. */
  signature: Hex
}

/** One operation as the keeper recorded it, in the creator's view. */
export interface CreatorAuditRow {
  /** Keeper-local row id. */
  id: number
  /** Creation time, Unix milliseconds. */
  createdAtMs: number
  /** The presentation's `vp_hash`; never a stable holder identity. */
  subject: string
  /** Outcome, such as `success`. */
  outcome: string
  /** SHA-256 of the signed message (sign) or ciphertext (decrypt); `null` for IBE extraction. */
  contentSha256: Hex | null
  /** Per-slot pseudonym of the identity hash (decrypt and IBE extraction); see {@link creatorIdentityRef}. */
  identityRef: Hex | null
  /** Key epoch, when recorded. */
  epoch: number | null
  /** The caller's request id, when one was sent. */
  requestId: string | null
}

/** A keeper-signed page of audit rows whose signature verified. */
export interface CreatorAuditPage {
  /** Chain the keeper serves. */
  chainId: number
  /** Operator address of the keeper that signed the page (checksummed). */
  keeper: Address
  /** Slot the page is about. */
  slotId: Hex
  /** Digest of the request this page answers. */
  requestDigest: Hex
  /** Kind of operation the rows record. */
  resource: CreatorAuditResource
  /** Requested range start, Unix seconds (inclusive). */
  from: number
  /** Requested range end, Unix seconds (exclusive). */
  to: number
  /** Rows, newest first. */
  rows: CreatorAuditRow[]
  /** Cursor for the next (older) page, or `null` when this page was not full. */
  nextCursor: number | null
  /** Unix seconds the keeper served the page. */
  servedAt: number
  /** The keeper's ed25519 page signature. */
  signature: Hex
}

//  encoders

function u64(v: number): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(v))
  return out
}
function i64(v: number): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigInt64(0, BigInt(v))
  return out
}
function u32(v: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, v)
  return out
}
const lp = (b: Uint8Array) => concatBytes(u64(b.length), b)
const NONE = new Uint8Array([0])
const some = (b: Uint8Array) => concatBytes(new Uint8Array([1]), b)
const optU64 = (v: number | null) => v === null ? NONE : some(u64(v))
const tag = (domain: string) => utf8ToBytes(domain)

function fixedHex(v: string, bytes: number, what: string): Uint8Array {
  if (!new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(v)) throw new TasraError(`${what} must be ${bytes} bytes of 0x-hex`)
  return hexToBytes(v as Hex)
}
function checkUint(v: number, what: string, max = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isSafeInteger(v) || v < 0 || v > max) throw new TasraError(`${what} must be an integer in 0..=${max}`)
}

/** Refuse a request the keeper would refuse for its range, page or cursor (wire spec W1). */
function validateRequest(r: CreatorReadRequest): void {
  if (!(r.resource in RESOURCE_CODES)) throw new TasraError(`creator read: unknown resource ${JSON.stringify(r.resource)}`)
  for (const [what, v] of [['chainId', r.chainId], ['from', r.from], ['to', r.to], ['issuedAt', r.issuedAt]] as const) checkUint(v, `creator read ${what}`)
  const audit = isAudit(r.resource)
  if (audit ? !(r.from < r.to) : !(r.from <= r.to)) {
    throw new TasraError(`creator read: ${r.resource} needs ${audit ? 'from < to' : 'from <= to'} (got ${r.from}, ${r.to})`)
  }
  const max = audit ? MAX_AUDIT_PAGE : MAX_STATEMENT_PAGE
  if (!Number.isSafeInteger(r.limit) || r.limit < 1 || r.limit > max) throw new TasraError(`creator read: limit must be 1..=${max} for ${r.resource}`)
  if (r.cursor !== null) {
    if (!audit) throw new TasraError('creator read: metering statements resume by from = nextFrom, not by cursor')
    checkUint(r.cursor, 'creator read cursor')
  }
}

/**
 * The canonical bytes of a read request under `keyRegistry` (`keykeeper-creator-read:v1`):
 * `u64 chain_id ‖ 20 key_registry ‖ 32 slot_id ‖ 20 audience ‖ u8 resource ‖ u64 from ‖ u64 to
 * ‖ opt(u64 cursor) ‖ u32 limit ‖ u64 issued_at ‖ 16 nonce`, after the domain tag.
 * Throws a `TasraError` for a request the keeper would refuse for its widths, range, page or cursor.
 * @param request Request to encode.
 * @param keyRegistry The deployment's KeyRegistry, the EIP-712 `verifyingContract`.
 */
export function creatorReadRequestBytes(request: CreatorReadRequest, keyRegistry: Address): Uint8Array {
  validateRequest(request)
  return concatBytes(
    tag(CREATOR_READ_DOMAIN), u64(request.chainId), fixedHex(keyRegistry, 20, 'keyRegistry'), fixedHex(request.slotId, 32, 'slotId'),
    fixedHex(request.audience, 20, 'audience'), new Uint8Array([RESOURCE_CODES[request.resource]]), u64(request.from), u64(request.to),
    optU64(request.cursor), u32(request.limit), u64(request.issuedAt), fixedHex(request.nonce, 16, 'nonce'),
  )
}

/**
 * keccak256 of {@link creatorReadRequestBytes}: the `payloadDigest` the creator signs and the
 * `request_digest` the keeper's page names.
 * @param request Request to hash.
 * @param keyRegistry The deployment's KeyRegistry.
 */
export function creatorReadRequestDigest(request: CreatorReadRequest, keyRegistry: Address): Hex {
  return bytesToHex(keccak_256(creatorReadRequestBytes(request, keyRegistry)))
}

/**
 * The EIP-712 `PresentationOperation` a creator (or its delegate) signs to authorize one read:
 * domain `Keykeeper Presentation` v1 on the KeyRegistry, action `read-metering` or `read-audit`,
 * `payloadDigest` = {@link creatorReadRequestDigest}.
 * @param input The request, the KeyRegistry, the wallet-visible description and the expiry (Unix seconds, at most 300 s after `issuedAt`).
 */
export function creatorReadTypedData(input: {request: CreatorReadRequest; keyRegistry: Address; description: string; exp: number}) {
  return {
    domain: {name: PRESENTATION_EIP712_NAME, version: PRESENTATION_EIP712_VERSION, chainId: input.request.chainId, verifyingContract: input.keyRegistry},
    types: PRESENTATION_OPERATION_TYPES,
    primaryType: 'PresentationOperation' as const,
    message: {
      chainId: BigInt(input.request.chainId),
      slotId: input.request.slotId,
      action: actionOf(input.request.resource),
      payloadDigest: creatorReadRequestDigest(input.request, input.keyRegistry),
      description: input.description,
      exp: BigInt(input.exp),
    },
  }
}

/**
 * The per-slot pseudonym a creator sees instead of an identity hash in decrypt and IBE audit rows:
 * `keccak256("keykeeper-creator-identity-ref:v1" ‖ u64 chain_id ‖ 32 slot ‖ 32 identity_sha256)`.
 * Compare it with a row's `identityRef` to test whether a known identity was used on the slot.
 * @param chainId Chain of the slot.
 * @param slotId 32-byte slot id.
 * @param identitySha256 SHA-256 of the identity string (32 bytes, or its hex).
 */
export function creatorIdentityRef(chainId: number, slotId: Hex, identitySha256: Uint8Array | Hex): Hex {
  checkUint(chainId, 'chainId')
  const id = typeof identitySha256 === 'string' ? fixedHex(identitySha256, 32, 'identitySha256') : identitySha256
  if (id.length !== 32) throw new TasraError('identitySha256 must be 32 bytes')
  return bytesToHex(keccak_256(concatBytes(tag(CREATOR_IDENTITY_REF_DOMAIN), u64(chainId), fixedHex(slotId, 32, 'slotId'), id)))
}

/** The bytes whose keccak256 is a statement's digest (`statement.rs` `canonical_bytes`). */
export function meteringStatementBytes(s: MeteringStatement): Uint8Array {
  const parts: Uint8Array[] = [
    tag(s.verifierUnits === null ? METERING_STATEMENT_DOMAIN : WINDOW_STATEMENT_DOMAIN),
    u64(s.chainId), hexToBytes(s.slotId), hexToBytes(s.keeper), u64(s.windowStart), u64(s.windowSecs), u64(s.bySubject.length),
  ]
  for (const line of s.bySubject) parts.push(lp(utf8ToBytes(line.subject)), u64(line.ops))
  parts.push(u64(s.signers.length), ...s.signers.map(u32), u64(s.verifierOperators.length), ...s.verifierOperators.map(v => hexToBytes(v)))
  if (s.verifierUnits !== null) parts.push(...s.verifierUnits.map(u => u64(u.units)))
  return concatBytes(...parts)
}

/** The bytes a keeper signs over a statement: `domain ‖ u64 chain ‖ 20 keeper ‖ 32 slot ‖ u64 window_start ‖ 32 digest`. */
export function meteringStatementMessage(s: MeteringStatement, digest: Uint8Array): Uint8Array {
  return concatBytes(tag(s.verifierUnits === null ? METERING_STATEMENT_DOMAIN : WINDOW_STATEMENT_DOMAIN),
    u64(s.chainId), hexToBytes(s.keeper), hexToBytes(s.slotId), u64(s.windowStart), digest)
}

//  reply parsing (strict: an unknown field is not covered by any signature)

const malformed = (message: string) => new CreatorReadError('malformed', message)
const mismatch = (message: string) => new CreatorReadError('mismatch', message)

function record(v: unknown, what: string, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw malformed(`${what} is not an object`)
  const r = v as Record<string, unknown>
  const extra = Object.keys(r).find(k => !keys.includes(k) && !optional.includes(k))
  if (extra !== undefined) throw malformed(`${what} carries an unknown field ${JSON.stringify(extra)}`)
  const missing = keys.find(k => !(k in r))
  if (missing !== undefined) throw malformed(`${what} lacks ${missing}`)
  return r
}
function uint(v: unknown, what: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > max) throw malformed(`${what} is not an integer in 0..=${max}`)
  return v
}
function sint(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw malformed(`${what} is not a safe integer`)
  return v
}
function optUint(v: unknown, what: string): number | null {
  return v === null || v === undefined ? null : uint(v, what)
}
/** Lowercase 0x-hex of exactly `bytes` bytes: the only spelling keepers emit. */
function lowHex(v: unknown, bytes: number, what: string): Hex {
  if (typeof v !== 'string' || v.length !== 2 + bytes * 2 || !/^0x[0-9a-f]*$/.test(v)) throw malformed(`${what} is not ${bytes} bytes of lowercase 0x-hex`)
  return v as Hex
}
function boundedString(v: unknown, what: string): string {
  if (typeof v !== 'string') throw malformed(`${what} is not a string`)
  if (utf8ToBytes(v).length > MAX_ROW_STRING_BYTES) throw malformed(`${what} exceeds ${MAX_ROW_STRING_BYTES} bytes`)
  return v
}
function array(v: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(v)) throw malformed(`${what} is not an array`)
  if (v.length > max) throw malformed(`${what} exceeds ${max} entries`)
  return v
}
/** Rust `String` order: lexicographic over the UTF-8 bytes. */
function utf8Less(a: string, b: string): boolean {
  const x = utf8ToBytes(a), y = utf8ToBytes(b)
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! < y[i]!
  return x.length < y.length
}
function ascending<T>(xs: T[], less: (a: T, b: T) => boolean, what: string): void {
  for (let i = 1; i < xs.length; i++) if (!less(xs[i - 1]!, xs[i]!)) throw malformed(`${what} is not strictly ascending`)
}

/** Parse and structurally validate a statement as `MeteringStatement::validate` does. */
function parseStatement(raw: unknown): MeteringStatement {
  const r = record(raw, 'statement', ['chain_id', 'slot_id', 'keeper', 'window_start', 'window_secs', 'by_subject', 'signers', 'verifier_operators'], ['verifier_units'])
  const windowSecs = uint(r.window_secs, 'statement window_secs')
  const windowStart = uint(r.window_start, 'statement window_start')
  if (windowSecs === 0) throw malformed('statement window_secs is zero')
  if (windowStart % windowSecs !== 0) throw malformed(`statement window_start ${windowStart} is not a multiple of window_secs ${windowSecs}`)
  const bySubject = array(r.by_subject, 'statement by_subject', MAX_SUBJECTS).map((line, i) => {
    const l = record(line, `statement by_subject[${i}]`, ['subject', 'ops'])
    if (typeof l.subject !== 'string') throw malformed(`statement by_subject[${i}].subject is not a string`)
    return {subject: l.subject, ops: uint(l.ops, `statement by_subject[${i}].ops`)}
  })
  ascending(bySubject, (a, b) => utf8Less(a.subject, b.subject), 'statement by_subject')
  const signers = array(r.signers, 'statement signers', MAX_SIGNERS).map((s, i) => uint(s, `statement signers[${i}]`, 0xffff_ffff))
  ascending(signers, (a, b) => a < b, 'statement signers')
  const verifierOperators = array(r.verifier_operators, 'statement verifier_operators', MAX_VERIFIERS)
    .map((v, i) => lowHex(v, 20, `statement verifier_operators[${i}]`))
  ascending(verifierOperators, (a, b) => a < b, 'statement verifier_operators')
  let verifierUnits: MeteringStatement['verifierUnits'] = null
  if (r.verifier_units !== undefined && r.verifier_units !== null) {
    verifierUnits = array(r.verifier_units, 'statement verifier_units', MAX_VERIFIERS).map((u, i) => {
      const x = record(u, `statement verifier_units[${i}]`, ['operator', 'units'])
      return {operator: lowHex(x.operator, 20, `statement verifier_units[${i}].operator`), units: uint(x.units, `statement verifier_units[${i}].units`)}
    })
    if (verifierUnits.length !== verifierOperators.length || verifierUnits.some((u, i) => u.operator !== verifierOperators[i])) {
      throw malformed('statement verifier_units do not name exactly verifier_operators')
    }
    if (verifierUnits.some(u => u.units === 0)) throw malformed('statement lists a verifier with zero units')
  }
  return {
    chainId: uint(r.chain_id, 'statement chain_id'), slotId: lowHex(r.slot_id, 32, 'statement slot_id'), keeper: lowHex(r.keeper, 20, 'statement keeper'),
    windowStart, windowSecs, bySubject, signers, verifierOperators, verifierUnits,
  }
}

function edVerify(signature: Hex, message: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    return ed25519.verify(hexToBytes(signature), message, publicKey, {zip215: false})
  } catch {
    return false
  }
}

function publicKeyBytes(key: Uint8Array | Hex): Uint8Array {
  const b = typeof key === 'string' ? (/^0x[0-9a-fA-F]{64}$/.test(key) ? hexToBytes(key) : new Uint8Array()) : key
  if (b.length !== 32) throw new TasraError('keeper public key must be 32 bytes')
  return b
}

/**
 * Verify one keeper-signed window statement exactly as the accountants do
 * (`keykeeper-accountant` `verify_signed_statement`): structure and caps, chain, optional window
 * grid, keccak256 of the canonical bytes against the claimed digest, then the keeper's strict
 * ed25519 signature under the statement's own domain. It does not check that `keeperPublicKey` is
 * the key NodeRegistry holds for `statement.keeper` or that the keeper is assigned to the slot;
 * {@link readCreatorMeteringStatements} does both. Throws a {@link CreatorReadError}.
 * @param signed A `{statement, digest, signature}` object as the keeper serializes it.
 * @param keeperPublicKey The keeper's registered 32-byte ed25519 key (bytes or hex).
 * @param options Expected chain and, when known, the window length.
 */
export function verifyMeteringStatement(signed: unknown, keeperPublicKey: Uint8Array | Hex, options: {chainId: number; windowSecs?: number}): VerifiedMeteringStatement {
  const key = publicKeyBytes(keeperPublicKey)
  const r = record(signed, 'signed statement', ['statement', 'digest', 'signature'])
  const statement = parseStatement(r.statement)
  const digest = lowHex(r.digest, 32, 'statement digest')
  const signature = lowHex(r.signature, 64, 'statement signature')
  if (statement.chainId !== options.chainId) throw mismatch(`statement names chain ${statement.chainId}, not ${options.chainId}`)
  if (options.windowSecs !== undefined && statement.windowSecs !== options.windowSecs) {
    throw mismatch(`statement window_secs ${statement.windowSecs} is not the grid ${options.windowSecs}`)
  }
  const computed = keccak_256(meteringStatementBytes(statement))
  if (bytesToHex(computed) !== digest) throw new CreatorReadError('bad-signature', `statement digest of window ${statement.windowStart} does not match its canonical bytes`)
  if (!edVerify(signature, meteringStatementMessage(statement, computed), key)) {
    throw new CreatorReadError('bad-signature', `statement of window ${statement.windowStart} does not verify under the keeper key`)
  }
  return {statement, digest, signature}
}

/** What a page must answer, and the key it must be signed with. */
export interface ExpectedCreatorPage {
  /** The request that was signed and sent. */
  request: CreatorReadRequest
  /** The deployment's KeyRegistry the request digest is bound to. */
  keyRegistry: Address
  /** Operator address of the keeper that was asked. */
  keeper: Address
  /** That keeper's identity key as NodeRegistry holds it (32 bytes, or its hex). */
  keeperPublicKey: Uint8Array | Hex
  /** Statements only: the window length every statement must have, when known. */
  windowSecs?: number
}

function checkEnvelope(r: Record<string, unknown>, expected: ExpectedCreatorPage): {keeper: Address; digest: Hex; signature: Hex; servedAt: number} {
  const q = expected.request
  const digest = creatorReadRequestDigest(q, expected.keyRegistry)
  const chainId = uint(r.chain_id, 'page chain_id')
  const keeper = lowHex(r.keeper, 20, 'page keeper')
  const slot = lowHex(r.slot_id, 32, 'page slot_id')
  const requestDigest = lowHex(r.request_digest, 32, 'page request_digest')
  const from = uint(r.from, 'page from'), to = uint(r.to, 'page to')
  const servedAt = uint(r.served_at, 'page served_at')
  const signature = lowHex(r.signature, 64, 'page signature')
  if (chainId !== q.chainId) throw mismatch(`page names chain ${chainId}, not ${q.chainId}`)
  if (keeper !== expected.keeper.toLowerCase()) throw mismatch(`page is signed for keeper ${keeper}, not ${expected.keeper}`)
  if (slot !== q.slotId.toLowerCase()) throw mismatch(`page names slot ${slot}, not ${q.slotId}`)
  if (requestDigest !== digest) throw mismatch('page answers another request')
  if (from !== q.from || to !== q.to) throw mismatch(`page range [${from}, ${to}] is not the requested [${q.from}, ${q.to}]`)
  return {keeper: getAddress(keeper), digest, signature, servedAt}
}

/** The bytes a keeper signs over a statement page (wire spec W3). */
function statementPageBytes(p: Omit<CreatorStatementPage, 'signature'>): Uint8Array {
  return concatBytes(
    tag(CREATOR_STATEMENT_PAGE_DOMAIN), u64(p.chainId), hexToBytes(p.keeper), hexToBytes(p.slotId), hexToBytes(p.requestDigest),
    u64(p.from), u64(p.to), optU64(p.nextFrom), u64(p.servedAt), u64(p.statements.length),
    ...p.statements.flatMap(s => [u64(s.statement.windowStart), hexToBytes(s.digest)]),
  )
}

/** The bytes a keeper signs over an audit page (wire spec W4). */
function auditPageBytes(p: Omit<CreatorAuditPage, 'signature'>): Uint8Array {
  const parts: Uint8Array[] = [
    tag(CREATOR_AUDIT_PAGE_DOMAIN), u64(p.chainId), hexToBytes(p.keeper), hexToBytes(p.slotId), hexToBytes(p.requestDigest),
    new Uint8Array([RESOURCE_CODES[p.resource]]), u64(p.from), u64(p.to), optU64(p.nextCursor), u64(p.servedAt), u64(p.rows.length),
  ]
  for (const row of p.rows) {
    parts.push(i64(row.id), i64(row.createdAtMs), lp(utf8ToBytes(row.subject)), lp(utf8ToBytes(row.outcome)),
      row.contentSha256 === null ? NONE : some(hexToBytes(row.contentSha256)),
      row.identityRef === null ? NONE : some(hexToBytes(row.identityRef)),
      row.epoch === null ? NONE : some(i64(row.epoch)),
      row.requestId === null ? NONE : some(lp(utf8ToBytes(row.requestId))))
  }
  return concatBytes(...parts)
}

/**
 * Verify a keeper's statement page against the request it answers: the envelope names this
 * chain, keeper, slot, request digest and range; every statement verifies under the keeper key
 * and is the keeper's own statement about this slot, inside the range, ascending; `next_from` lies
 * past the last window; and the page signature covers all of it. Throws a {@link CreatorReadError}.
 * @param reply The parsed JSON reply.
 * @param expected The request, KeyRegistry, keeper and its registered key.
 */
export function verifyCreatorStatementPage(reply: unknown, expected: ExpectedCreatorPage): CreatorStatementPage {
  const q = expected.request
  if (q.resource !== 'metering-statements') throw new TasraError('verifyCreatorStatementPage: the request is not a metering-statements request')
  const key = publicKeyBytes(expected.keeperPublicKey)
  const r = record(reply, 'statement page', ['chain_id', 'keeper', 'slot_id', 'request_digest', 'from', 'to', 'statements', 'next_from', 'served_at', 'signature'])
  const env = checkEnvelope(r, expected)
  const raw = array(r.statements, 'page statements', Math.min(q.limit, MAX_STATEMENT_PAGE))
  const statements = raw.map(s => verifyMeteringStatement(s, key, {chainId: q.chainId, ...(expected.windowSecs !== undefined ? {windowSecs: expected.windowSecs} : {})}))
  const keeperHex = env.keeper.toLowerCase()
  for (const {statement: s} of statements) {
    if (s.keeper !== keeperHex) throw mismatch(`statement of window ${s.windowStart} was stated by ${s.keeper}, not the page's keeper`)
    if (s.slotId !== q.slotId.toLowerCase()) throw mismatch(`statement of window ${s.windowStart} is about another slot`)
    if (s.windowStart < q.from || s.windowStart > q.to) throw mismatch(`statement window ${s.windowStart} is outside [${q.from}, ${q.to}]`)
  }
  ascending(statements, (a, b) => a.statement.windowStart < b.statement.windowStart, 'page statements')
  const nextFrom = optUint(r.next_from, 'page next_from')
  const last = statements.at(-1)
  if (nextFrom !== null && last && nextFrom <= last.statement.windowStart) throw malformed('page next_from is not past its last window')
  const page = {chainId: q.chainId, keeper: env.keeper, slotId: q.slotId.toLowerCase() as Hex, requestDigest: env.digest, from: q.from, to: q.to,
    statements, nextFrom, servedAt: env.servedAt}
  if (!edVerify(env.signature, statementPageBytes(page), key)) throw new CreatorReadError('bad-signature', `statement page does not verify under the key of keeper ${env.keeper}`)
  return {...page, signature: env.signature}
}

function parseRow(raw: unknown, i: number): CreatorAuditRow {
  const r = record(raw, `audit rows[${i}]`, ['id', 'created_at_ms', 'subject', 'outcome', 'content_sha256', 'identity_ref', 'epoch', 'request_id'])
  return {
    id: sint(r.id, `audit rows[${i}].id`),
    createdAtMs: sint(r.created_at_ms, `audit rows[${i}].created_at_ms`),
    subject: boundedString(r.subject, `audit rows[${i}].subject`),
    outcome: boundedString(r.outcome, `audit rows[${i}].outcome`),
    contentSha256: r.content_sha256 === null ? null : lowHex(r.content_sha256, 32, `audit rows[${i}].content_sha256`),
    identityRef: r.identity_ref === null ? null : lowHex(r.identity_ref, 32, `audit rows[${i}].identity_ref`),
    epoch: r.epoch === null ? null : sint(r.epoch, `audit rows[${i}].epoch`),
    requestId: r.request_id === null ? null : boundedString(r.request_id, `audit rows[${i}].request_id`),
  }
}

/**
 * Verify a keeper's audit page against the request it answers: the envelope names this chain,
 * keeper, slot, request digest, resource and range; it holds at most `limit` rows; a `next_cursor`
 * is the last row's id; and the page signature covers every row field. Throws a {@link CreatorReadError}.
 * @param reply The parsed JSON reply.
 * @param expected The request, KeyRegistry, keeper and its registered key.
 */
export function verifyCreatorAuditPage(reply: unknown, expected: ExpectedCreatorPage): CreatorAuditPage {
  const q = expected.request
  if (!isAudit(q.resource)) throw new TasraError('verifyCreatorAuditPage: the request is not an audit request')
  const key = publicKeyBytes(expected.keeperPublicKey)
  const r = record(reply, 'audit page', ['chain_id', 'keeper', 'slot_id', 'request_digest', 'resource', 'from', 'to', 'rows', 'next_cursor', 'served_at', 'signature'])
  const env = checkEnvelope(r, expected)
  if (r.resource !== q.resource) throw mismatch(`page resource ${JSON.stringify(r.resource)} is not ${q.resource}`)
  const rows = array(r.rows, 'page rows', Math.min(q.limit, MAX_AUDIT_PAGE)).map(parseRow)
  const nextCursor = optUint(r.next_cursor, 'page next_cursor')
  if (nextCursor !== null && nextCursor !== rows.at(-1)?.id) throw malformed('page next_cursor is not its last row id')
  const page = {chainId: q.chainId, keeper: env.keeper, slotId: q.slotId.toLowerCase() as Hex, requestDigest: env.digest,
    resource: q.resource, from: q.from, to: q.to, rows, nextCursor, servedAt: env.servedAt}
  if (!edVerify(env.signature, auditPageBytes(page), key)) throw new CreatorReadError('bad-signature', `audit page does not verify under the key of keeper ${env.keeper}`)
  return {...page, signature: env.signature}
}

//  client

/** Who reads, from which keeper, and how. */
export interface CreatorReadOptions {
  /** Slot to read. */
  slotId: Hex
  /** Operator address of the keeper to read from; it must be assigned to the slot. */
  keeper: Address
  /** The slot's current creator, or a delegate named by `delegation`. Signs one request per page. */
  signer: TypedDataSigner
  /** A creator-signed delegation naming the slot and the action (`read-metering` or `read-audit`). */
  delegation?: PresentationDelegation
  /** Range start, Unix seconds. */
  from: number
  /** Range end, Unix seconds. */
  to: number
  /** Page size; defaults to the largest the keeper serves (64 statements, 500 audit rows). */
  limit?: number
  /** Text the signer's wallet shows; at most 512 UTF-8 bytes. */
  description?: string
  /** Authorization lifetime in seconds, 1 to 300 (default 300). */
  ttlSecs?: number
  /** Issue time in Unix seconds; defaults to the local clock. */
  nowSecs?: number
  /** Expected chain; defaults to the chain the client's RPC answers. */
  chainId?: number
  /** Fetch used for the keeper request; defaults to the global fetch. */
  fetchImpl?: typeof fetch
  /** Map the registered keeper URL to the address to request, for an application with mapped keeper routes. */
  route?: (url: string) => string
  /** Allow loopback HTTP on the disposable local chain 43112 only. Default false. */
  allowLocalHttp?: boolean
  /** Cancel the read. Chain reads and the keeper request are each bounded to 15 seconds. */
  signal?: AbortSignal
}

interface ResolvedKeeper {chainId: number; keyRegistry: Address; url: string; publicKey: Hex}

async function resolveKeeper(chain: TasraChainClient, o: CreatorReadOptions): Promise<ResolvedKeeper> {
  const keyRegistry = requireAddress(chain.addresses, 'KeyRegistry'), nodeRegistry = requireAddress(chain.addresses, 'NodeRegistry')
  const read = chain.client.readContract
  return withNetworkDeadline(async () => {
    const [chainId, node, assigned] = await Promise.all([
      o.chainId ?? chainIdOf(chain.client),
      read({address: nodeRegistry, abi: nodeRegistryAbi, functionName: 'nodeOf', args: [o.keeper]}),
      read({address: keyRegistry, abi: keyRegistryAbi, functionName: 'assignedNodes', args: [o.slotId]}),
    ])
    if (!/^0x[0-9a-fA-F]{64}$/.test(node.pubkey) || !node.url) {
      throw new CreatorReadError('not-registered', `${o.keeper} has no registered 32-byte identity key and URL in NodeRegistry; its reply could not be verified`)
    }
    if (!assigned.some(a => a.toLowerCase() === o.keeper.toLowerCase())) {
      throw new CreatorReadError('not-assigned', `${o.keeper} is not assigned to slot ${o.slotId}; its statements cannot speak for the slot`)
    }
    return {chainId, keyRegistry, url: node.url, publicKey: node.pubkey.toLowerCase() as Hex}
  }, o.signal)
}

function refusal(status: number, text: string, url: string): CreatorReadError {
  let keeperCode: string | undefined, message = text.slice(0, 200)
  try {
    const j = JSON.parse(text) as {code?: unknown; error?: unknown}
    if (typeof j.code === 'string') keeperCode = j.code
    if (typeof j.error === 'string') message = j.error.slice(0, 200)
  } catch { /* not a keeper refusal body */ }
  if ((status === 404 || status === 405) && keeperCode === undefined) {
    return new CreatorReadError('unsupported', `${url} → HTTP ${status}: this keeper does not serve creator reads`, {status})
  }
  const retryable = status >= 500 || status === 429 || keeperCode === 'auth_replayed' || keeperCode === 'auth_predates_restart'
  return new CreatorReadError('refused', `${url} → HTTP ${status}${keeperCode ? ` ${keeperCode}` : ''}${message ? `: ${message}` : ''}`,
    {status, ...(keeperCode !== undefined ? {keeperCode} : {}), retryable})
}

async function creatorRead<T>(chain: TasraChainClient, o: CreatorReadOptions, resource: CreatorReadResource, cursor: number | null,
  route: string, maxBytes: number, verify: (reply: unknown, expected: ExpectedCreatorPage) => T): Promise<T> {
  o.signal?.throwIfAborted()
  fixedHex(o.slotId, 32, 'slotId')
  if (!isAddress(o.keeper, {strict: false})) throw new TasraError(`creator read: keeper ${JSON.stringify(o.keeper)} is not an address`)
  const ttl = o.ttlSecs ?? MAX_READ_AUTH_SECS
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > MAX_READ_AUTH_SECS) throw new TasraError(`creator read: ttlSecs must be 1..=${MAX_READ_AUTH_SECS}`)
  const action = actionOf(resource)
  const description = o.description ?? `Read ${isAudit(resource) ? 'the audit records' : 'the metering statements'} of slot ${o.slotId}`
  if (utf8ToBytes(description).length > MAX_DESCRIPTION_BYTES) throw new TasraError(`creator read: description exceeds ${MAX_DESCRIPTION_BYTES} bytes`)
  const d = o.delegation
  if (d && !d.actions.includes(action)) throw new TasraError(`creator read: the delegation does not name the ${action} action`)
  const draft: CreatorReadRequest = {
    chainId: 0, slotId: o.slotId.toLowerCase() as Hex, audience: o.keeper.toLowerCase() as Address, resource,
    from: o.from, to: o.to, cursor, limit: o.limit ?? (isAudit(resource) ? MAX_AUDIT_PAGE : MAX_STATEMENT_PAGE),
    issuedAt: o.nowSecs ?? 0, nonce: bytesToHex(randomBytes(16)),
  }
  // Refuse a range, page or cursor the keeper would refuse before any chain read or signature.
  validateRequest(draft)

  const keeper = await resolveKeeper(chain, o)
  const issuedAt = o.nowSecs ?? Math.floor(Date.now() / 1000)
  const request: CreatorReadRequest = {...draft, chainId: keeper.chainId, issuedAt}
  const exp = issuedAt + ttl
  const signature = await o.signer.signTypedData(creatorReadTypedData({request, keyRegistry: keeper.keyRegistry, description, exp}))
  o.signal?.throwIfAborted()
  const body = JSON.stringify({
    request: {chain_id: request.chainId, slot_id: request.slotId, audience: request.audience, resource, from: request.from, to: request.to,
      cursor, limit: request.limit, issued_at: issuedAt, nonce: request.nonce},
    authorization: {exp, description, signature,
      delegation: d ? {chain_id: d.chain_id, slot_ids: d.slot_ids, delegate: d.delegate, actions: d.actions, exp: d.exp, nonce: d.nonce, signature: d.signature} : null},
  })

  return withNetworkDeadline(async signal => {
    let url: string, text: string, response: Response
    try {
      const base = keeperEndpoint(o.route ? o.route(keeper.url) : keeper.url, keeper.chainId, o.allowLocalHttp === true)
      url = `${base}${route.replace(':id', request.slotId.slice(2))}`
      response = await (o.fetchImpl ?? fetch)(url, {method: 'POST', headers: {'content-type': 'application/json'}, body, signal, redirect: 'error', credentials: 'omit'})
      text = await readBoundedText(response, signal, maxBytes)
    } catch (e) {
      signal.throwIfAborted()
      throw new CreatorReadError('unreachable', `creator read from ${o.keeper} failed: ${e instanceof Error ? e.message : String(e)}`, {cause: e})
    }
    if (!response.ok) throw refusal(response.status, text, url)
    let reply: unknown
    try {
      reply = JSON.parse(text)
    } catch (e) {
      throw new CreatorReadError('malformed', `creator read from ${o.keeper}: the reply is not JSON`, {cause: e})
    }
    return verify(reply, {request, keyRegistry: keeper.keyRegistry, keeper: o.keeper, keeperPublicKey: keeper.publicKey})
  }, o.signal)
}

/**
 * Read one page of a slot's metering statements from one assigned keeper, as the slot's creator
 * or its `read-metering` delegate (`POST /v1/metering/:id/statements/by-creator`).
 *
 * The SDK reads the keeper's registered key and URL from NodeRegistry and checks that it is
 * assigned to the slot, signs one request bound to that keeper, and verifies the reply: the page
 * signature and every window statement under the registered key. Windows are ascending; resume
 * with `from: page.nextFrom` until it is `null`. A window's billed count is the per-subject
 * maximum across the slot's keepers, so read every assigned keeper to reconstruct a bill.
 * Throws a {@link CreatorReadError}; a keeper refusal carries its `status` and `keeperCode`.
 * @param chain Reader for the deployment that owns the slot.
 * @param options Slot, keeper, signer, inclusive window range and transport; `windowSecs` pins the statement grid.
 */
export function readCreatorMeteringStatements(chain: TasraChainClient, options: CreatorReadOptions & {windowSecs?: number}): Promise<CreatorStatementPage> {
  return creatorRead(chain, options, 'metering-statements', null, '/v1/metering/:id/statements/by-creator', MAX_STATEMENT_REPLY_BYTES,
    (reply, expected) => verifyCreatorStatementPage(reply, {...expected, ...(options.windowSecs !== undefined ? {windowSecs: options.windowSecs} : {})}))
}

/**
 * Read one page of a slot's audit records of one kind from one assigned keeper, as the slot's
 * creator or its `read-audit` delegate (`POST /v1/audit/:id/by-creator`). Rows are newest first
 * over `[from, to)`; pass `cursor: page.nextCursor` for the next, older page until it is `null`.
 *
 * Rows name the presentation's `vp_hash` as subject and an identity pseudonym
 * ({@link creatorIdentityRef}), never a stable holder identity, error text or raw identity hash.
 * The page is verified under the keeper's registered key as for
 * {@link readCreatorMeteringStatements}. Throws a {@link CreatorReadError}.
 * @param chain Reader for the deployment that owns the slot.
 * @param options Slot, keeper, signer, kind of record, range, cursor and transport.
 */
export function readCreatorAuditRecords(chain: TasraChainClient, options: CreatorReadOptions & {resource: CreatorAuditResource; cursor?: number | null}): Promise<CreatorAuditPage> {
  if (!isAudit(options.resource) || !(options.resource in RESOURCE_CODES)) {
    return Promise.reject(new TasraError(`readCreatorAuditRecords: resource must be audit-sign, audit-decrypt or audit-ibe-extract`))
  }
  return creatorRead(chain, options, options.resource, options.cursor ?? null, '/v1/audit/:id/by-creator', MAX_AUDIT_REPLY_BYTES, verifyCreatorAuditPage)
}
