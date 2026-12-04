// StatusList2021 revocation lists for credential issuers: the bitstring, its gzip/base64url
// encoding, the signed VC-JWT and the `credentialStatus` entry a credential carries.
//
// The shapes here are what the Tasra network verifier accepts (keykeeper-verifier
// `verify_status_list_vc` and `revocation.rs`): a VC-JWT whose `vc.id`, `jti` and `sub` all equal
// the URL it is fetched from, `credentialSubject.id` naming the same list, a REQUIRED `exp`, a
// signed `iat`, `statusPurpose: "revocation"`, and a list issuer equal to the credential issuer.
// Bit order is most-significant-bit first: index 0 is the high bit of byte 0.
import {sha256} from '@noble/hashes/sha256'
import {bytesToHex} from '@noble/hashes/utils'
import {b64url, b64urlDecode, decodeJson, jwkFromDid, signCompactJws, utf8, verifyCompactJws} from './jose.js'
import type {SdJwtIssuer} from './sd-jwt.js'
import {validatePublicKey} from '../internal/didKey.js'

/** Default list size in entries (16 KiB of bits), the W3C StatusList2021 privacy minimum. */
export const STATUS_LIST_DEFAULT_CAPACITY = 131_072
/** Largest list in entries: the network verifier refuses a decoded list above 1 MiB. */
export const STATUS_LIST_MAX_CAPACITY = 8 * 1024 * 1024
/** Longest `statusListCredential` URL the network verifier accepts, in bytes. */
export const STATUS_LIST_URL_MAX_BYTES = 2048
/** Longest list validity (`exp - iat`) the SDK signs and the hosted status service accepts: 7 days. */
export const STATUS_LIST_MAX_VALIDITY_SECS = 7 * 86_400
/** Media type of a signed status list: a compact JWT (RFC 7519 §10.3.1). */
export const STATUS_LIST_MEDIA_TYPE = 'application/jwt'
/** Grammar of a hosted status-list name: lowercase letters, digits and hyphens, 1-64 characters. */
export const STATUS_LIST_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

const MAX_DECODED_BYTES = STATUS_LIST_MAX_CAPACITY / 8
// The verifier refuses an `iat` more than 60 s ahead of its clock; the list is signed for now.
const ISSUED_AT_LEEWAY_SECS = 60
const CONTEXT = ['https://www.w3.org/2018/credentials/v1', 'https://w3id.org/vc/status-list/2021/v1']

/** The `credentialStatus` claim a credential carries to name its revocation bit. */
export interface CredentialStatusEntry {
  /** `<list URL>#<index>`. */
  id: string
  /** Always `StatusList2021Entry`. */
  type: 'StatusList2021Entry'
  /** Always `revocation`: the only purpose the network verifier gates on. */
  statusPurpose: 'revocation'
  /** Decimal index of the credential's bit in the list. */
  statusListIndex: string
  /** HTTPS URL the signed list is fetched from; equal to the list's `vc.id`. */
  statusListCredential: string
}

/** Claims of a verified status list, returned by {@link verifyStatusListCredential}. */
export interface VerifiedStatusList {
  /** Issuer DID (`iss`, equal to `vc.issuer` when present). */
  issuer: string
  /** The list URL (`vc.id`, `jti` and `sub`). */
  url: string
  /** Signed issue time (`iat`), Unix seconds. The network orders list versions by it. */
  issuedAt: number
  /** Signed `nbf`, when present. */
  notBefore?: number
  /** Signed expiry (`exp`), Unix seconds. */
  expiresAt: number
  /** Gzip-compressed, base64url-encoded bitstring. */
  encodedList: string
  /** JWS algorithm that signed the list. */
  algorithm: 'EdDSA' | 'ES256'
}

function integer(value: unknown, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label} must be an integer from ${min} to ${max}`)
  return value
}

/**
 * Check a status-list URL: absolute HTTPS, canonical, without credentials, query or fragment, and
 * at most 2048 bytes.
 * @param url Candidate list URL.
 * @returns The same URL.
 */
export function assertStatusListUrl(url: string): string {
  if (typeof url !== 'string' || !url || utf8(url).length > STATUS_LIST_URL_MAX_BYTES) throw new Error('Status list URL must be a nonempty string of at most 2048 bytes')
  let parsed: URL
  try { parsed = new URL(url) } catch { throw new Error('Status list URL must be absolute') }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.href !== url) {
    throw new Error('Status list URL must be a canonical HTTPS URL without credentials, query or fragment')
  }
  return url
}

/**
 * Check a list capacity: a positive multiple of 8 entries, at most {@link STATUS_LIST_MAX_CAPACITY}.
 * @param capacity Number of entries.
 * @returns The same capacity.
 */
export function assertStatusListCapacity(capacity: number): number {
  integer(capacity, 'Status list capacity', 8, STATUS_LIST_MAX_CAPACITY)
  if (capacity % 8 !== 0) throw new Error('Status list capacity must be a multiple of 8')
  return capacity
}

/**
 * Build a bitstring with the given indices set, most-significant bit first.
 * @param capacity Number of entries; a multiple of 8.
 * @param revoked Indices whose bit is set.
 * @returns `capacity / 8` bytes.
 */
export function statusListBits(capacity: number, revoked: Iterable<number>): Uint8Array {
  const bits = new Uint8Array(assertStatusListCapacity(capacity) / 8)
  for (const index of revoked) {
    integer(index, 'Status list index', 0, capacity - 1)
    bits[index >>> 3]! |= 0x80 >>> (index & 7)
  }
  return bits
}

/**
 * Read one bit of a decoded list, most-significant bit first (index 0 is the high bit of byte 0).
 * @param bits Decoded bitstring.
 * @param index Entry index.
 * @returns Whether the entry is set (revoked).
 */
export function statusListBit(bits: Uint8Array, index: number): boolean {
  integer(index, 'Status list index', 0, bits.length * 8 - 1)
  return (bits[index >>> 3]! & (0x80 >>> (index & 7))) !== 0
}

async function readCapped(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = stream.getReader(), chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const {done, value} = await reader.read()
    if (done) break
    length += value.length
    if (length > max) { await reader.cancel(); throw new Error(`Decoded status list exceeds ${max} bytes`) }
    chunks.push(value)
  }
  const out = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
  return out
}

/**
 * Gzip and base64url-encode (without padding) a bitstring, the `encodedList` form.
 * Uses the platform's `CompressionStream` (Node 18+ and current browsers).
 * @param bits Bitstring to encode.
 * @returns `encodedList` text.
 */
export async function encodeStatusList(bits: Uint8Array): Promise<string> {
  if (!(bits instanceof Uint8Array) || !bits.length || bits.length > MAX_DECODED_BYTES) throw new Error('Status list bitstring must contain 1 byte to 1 MiB')
  const stream = new Blob([Uint8Array.from(bits)]).stream().pipeThrough(new CompressionStream('gzip'))
  return b64url(await readCapped(stream, MAX_DECODED_BYTES * 2))
}

/**
 * Decode an `encodedList`: strict unpadded base64url, then gzip with a bounded output.
 * @param encodedList Encoded list text.
 * @param maxBytes Largest decoded bitstring accepted; defaults to the network verifier's 1 MiB.
 * @returns The decoded bitstring.
 */
export async function decodeStatusList(encodedList: string, maxBytes = MAX_DECODED_BYTES): Promise<Uint8Array> {
  integer(maxBytes, 'Status list decode bound', 1, MAX_DECODED_BYTES)
  if (typeof encodedList !== 'string' || !/^[A-Za-z0-9_-]+$/.test(encodedList) || encodedList.length % 4 === 1 || encodedList.length > maxBytes) {
    throw new Error('Status list encodedList must be unpadded base64url within the size bound')
  }
  const gz = b64urlDecode(encodedList)
  if (b64url(gz) !== encodedList) throw new Error('Status list encodedList is not canonical base64url')
  const stream = new Blob([Uint8Array.from(gz)]).stream().pipeThrough(new DecompressionStream('gzip'))
  const bits = await readCapped(stream, maxBytes)
  if (!bits.length) throw new Error('Status list is empty')
  return bits
}

/**
 * The `credentialStatus` entry naming one bit of a list.
 * @param url HTTPS list URL.
 * @param index Entry index.
 * @returns A StatusList2021Entry with purpose `revocation`.
 */
export function statusListEntry(url: string, index: number): CredentialStatusEntry {
  assertStatusListUrl(url)
  integer(index, 'Status list index', 0, STATUS_LIST_MAX_CAPACITY - 1)
  return {id: `${url}#${index}`, type: 'StatusList2021Entry', statusPurpose: 'revocation', statusListIndex: String(index), statusListCredential: url}
}

/** Inputs of {@link statusListCredentialClaims}. */
export interface StatusListClaimsInput {
  /** Issuer DID; it must also issue every credential that names this list. */
  issuer: string
  /** HTTPS list URL, written to `vc.id`, `jti` and `sub`. */
  url: string
  /** Output of {@link encodeStatusList}. */
  encodedList: string
  /** `iat`, Unix seconds. */
  issuedAt: number
  /** `exp`, Unix seconds; after `issuedAt`. */
  expiresAt: number
  /** Optional `nbf`. Omit it unless required: the network verifier refuses a list before `nbf` without leeway. */
  notBefore?: number
}

/**
 * The JWT claims of a StatusList2021 credential, exactly as the network verifier reads them.
 * @param input Issuer, URL, encoded list and validity.
 * @returns JWT claims to sign.
 */
export function statusListCredentialClaims(input: StatusListClaimsInput): Record<string, unknown> {
  if (typeof input.issuer !== 'string' || !/^did:[a-z0-9]+:[^\s#]+$/.test(input.issuer)) throw new Error('Status list issuer must be a DID without a fragment')
  const url = assertStatusListUrl(input.url)
  if (typeof input.encodedList !== 'string' || !input.encodedList) throw new Error('Status list encodedList is required')
  const iat = integer(input.issuedAt, 'Status list iat'), exp = integer(input.expiresAt, 'Status list exp')
  if (exp <= iat) throw new Error('Status list exp must follow iat')
  if (input.notBefore !== undefined && integer(input.notBefore, 'Status list nbf') > iat) throw new Error('Status list nbf must not follow iat')
  return {
    iss: input.issuer, sub: url, jti: url, iat, ...(input.notBefore !== undefined ? {nbf: input.notBefore} : {}), exp,
    vc: {'@context': CONTEXT, id: url, type: ['VerifiableCredential', 'StatusList2021Credential'], issuer: input.issuer,
      credentialSubject: {id: `${url}#list`, type: 'StatusList2021', statusPurpose: 'revocation', encodedList: input.encodedList}},
  }
}

/** Inputs of {@link signStatusListCredential}. */
export interface SignStatusListInput {
  /** Issuer DID and signing key; the same issuer that signs the credentials. */
  issuer: SdJwtIssuer
  /** HTTPS list URL. */
  url: string
  /** Decoded bitstring; see {@link statusListBits}. */
  bits: Uint8Array
  /** `iat`, Unix seconds; defaults to now. It must increase with every new version of the list. */
  issuedAt?: number
  /** Validity in seconds, 1 to 7 days' worth; defaults to 1 day. Re-sign before it ends. */
  ttlSecs?: number
}

/**
 * Sign a StatusList2021 VC-JWT for a bitstring.
 * @param input Issuer key, list URL, bits, issue time and validity.
 * @returns Compact JWT to publish at `url`.
 */
export async function signStatusListCredential(input: SignStatusListInput): Promise<string> {
  const ttl = integer(input.ttlSecs ?? 86_400, 'Status list ttlSecs', 1, STATUS_LIST_MAX_VALIDITY_SECS)
  const iat = integer(input.issuedAt ?? Math.floor(Date.now() / 1000), 'Status list iat')
  const claims = statusListCredentialClaims({issuer: input.issuer.did, url: input.url, encodedList: await encodeStatusList(input.bits), issuedAt: iat, expiresAt: iat + ttl})
  return signCompactJws({typ: 'JWT', kid: input.issuer.kid ?? `${input.issuer.did}#0`}, claims, input.issuer.signer)
}

/** Expectations of {@link verifyStatusListCredential}. */
export interface VerifyStatusListOptions {
  /** The exact URL the list is (or will be) served from. */
  url: string
  /** Verification time in Unix seconds; defaults to now. */
  nowSecs?: number
  /** Longest accepted remaining validity (`exp - now`); defaults to 7 days. */
  maxValiditySecs?: number
}

/**
 * Verify a StatusList2021 VC-JWT signed by a self-certifying issuer (did:jwk or did:key, Ed25519
 * or P-256), resolved offline. Checks the signature, the identity fields against `url`, the type,
 * subject and purpose, and the validity window with no clock leeway except the verifier's 60 s on
 * `iat`. Does not decode the list; call {@link decodeStatusList} on `encodedList`.
 * @param jwt Compact status-list JWT.
 * @param options Expected URL, time and validity bound.
 * @returns The verified list claims.
 */
export function verifyStatusListCredential(jwt: string, options: VerifyStatusListOptions): VerifiedStatusList {
  const url = assertStatusListUrl(options.url)
  const now = integer(options.nowSecs ?? Math.floor(Date.now() / 1000), 'Verification time')
  const maxValidity = integer(options.maxValiditySecs ?? STATUS_LIST_MAX_VALIDITY_SECS, 'Status list validity bound', 1)
  if (typeof jwt !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(jwt)) throw new Error('Status list must be a compact JWS')
  const [h, p] = jwt.split('.') as [string, string]
  const header = decodeJson<Record<string, unknown>>(h), payload = decodeJson<Record<string, unknown>>(p)
  if (!header || typeof header !== 'object' || Array.isArray(header) || !payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Status list header and claims must be JSON objects')
  if (header.crit !== undefined) throw new Error('Status list declares an unsupported crit header')
  if (header.alg !== 'EdDSA' && header.alg !== 'ES256') throw new Error('Status list must be signed with EdDSA or ES256')
  const issuer = payload.iss
  if (typeof issuer !== 'string' || !/^did:(jwk|key):[^\s#]+$/.test(issuer)) throw new Error('Status list issuer must be a did:jwk or did:key')
  if (header.kid !== undefined && (typeof header.kid !== 'string' || !header.kid.startsWith(`${issuer}#`))) throw new Error('Status list kid does not name its issuer')
  const key = jwkFromDid(issuer)
  validatePublicKey(key)
  if ((key.kty === 'OKP') !== (header.alg === 'EdDSA')) throw new Error('Status list algorithm does not match the issuer key')
  verifyCompactJws(jwt, key)
  const vc = payload.vc as Record<string, unknown> | undefined
  if (!vc || typeof vc !== 'object' || Array.isArray(vc)) throw new Error('Status list requires a vc claim')
  if (payload.sub !== url || payload.jti !== url || vc.id !== url) throw new Error('Status list vc.id, jti and sub must all equal its URL')
  if (vc.issuer !== undefined && vc.issuer !== issuer) throw new Error('Status list vc.issuer differs from iss')
  if (!Array.isArray(vc.type) || !vc.type.includes('StatusList2021Credential')) throw new Error('Status list type must include StatusList2021Credential')
  const subject = vc.credentialSubject as Record<string, unknown> | undefined
  if (!subject || typeof subject !== 'object' || Array.isArray(subject)) throw new Error('Status list requires a credentialSubject')
  if (subject.type !== 'StatusList2021') throw new Error('Status list subject type must be StatusList2021')
  if (typeof subject.id !== 'string' || subject.id.split('#')[0] !== url) throw new Error('Status list subject must name the same list')
  if (subject.statusPurpose !== 'revocation') throw new Error('Status list purpose must be revocation')
  if (typeof subject.encodedList !== 'string' || !subject.encodedList) throw new Error('Status list encodedList is required')
  const iat = integer(payload.iat, 'Status list iat'), exp = integer(payload.exp, 'Status list exp')
  if (exp <= now) throw new Error('Status list has expired')
  if (exp - now > maxValidity) throw new Error(`Status list validity exceeds ${maxValidity} seconds`)
  if (iat >= exp || iat > now + ISSUED_AT_LEEWAY_SECS) throw new Error('Status list iat is invalid')
  let notBefore: number | undefined
  if (payload.nbf !== undefined) {
    notBefore = integer(payload.nbf, 'Status list nbf')
    if (notBefore > now) throw new Error('Status list is not yet valid')
  }
  return {issuer, url, issuedAt: iat, ...(notBefore !== undefined ? {notBefore} : {}), expiresAt: exp, encodedList: subject.encodedList, algorithm: header.alg}
}

/**
 * The hosted status service's path key for an issuer: the first 32 hex characters of
 * SHA-256(UTF-8 issuer DID).
 * @param issuerDid Issuer DID.
 * @returns 32 lowercase hex characters.
 */
export function statusListIssuerKey(issuerDid: string): string {
  if (typeof issuerDid !== 'string' || !/^did:[a-z0-9]+:[^\s#]+$/.test(issuerDid)) throw new Error('Issuer must be a DID without a fragment')
  return bytesToHex(sha256(utf8(issuerDid))).slice(0, 32)
}

/**
 * The URL a hosted status service serves an issuer's named list at:
 * `<baseUrl>/v1/lists/<statusListIssuerKey(issuer)>/<name>`. Deterministic, so a credential can
 * name the URL before the list's first publication.
 * @param baseUrl HTTPS origin (and optional path prefix) of the status service.
 * @param issuerDid Issuer DID.
 * @param name List name matching {@link STATUS_LIST_NAME_PATTERN}.
 * @returns The list URL.
 */
export function hostedStatusListUrl(baseUrl: string, issuerDid: string, name: string): string {
  if (typeof name !== 'string' || !STATUS_LIST_NAME_PATTERN.test(name)) throw new Error('Status list name must be 1-64 lowercase letters, digits or hyphens, starting with a letter or digit')
  return assertStatusListUrl(`${statusServiceBase(baseUrl)}/v1/lists/${statusListIssuerKey(issuerDid)}/${name}`)
}

/**
 * Normalize a status service base URL: HTTPS, without credentials, query or fragment, and without
 * a trailing slash.
 * @param baseUrl Candidate base URL.
 * @returns The base URL without a trailing slash.
 */
export function statusServiceBase(baseUrl: string): string {
  let parsed: URL
  try { parsed = new URL(baseUrl) } catch { throw new Error('Status service URL must be absolute') }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Status service URL must be HTTPS without credentials, query or fragment')
  }
  return parsed.href.replace(/\/+$/, '')
}
