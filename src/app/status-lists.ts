// Issuer-side revocation lists: a durable index ledger, revoke/unrevoke, signing, and a client
// for a hosted status service. A real issuer must never reuse an index or forget a revocation,
// so the ledger lives in an ApplicationStore the issuer keeps (createFileStore on Node,
// createIndexedDbStore in a browser); the in-memory default is for tests and demos only.
import {sha256} from '@noble/hashes/sha256'
import {bytesToHex} from '@noble/hashes/utils'
import {decodeJson, utf8} from '../oid4vp/jose.js'
import {assertStatusListCapacity, assertStatusListUrl, hostedStatusListUrl, signStatusListCredential, statusListBits, statusListEntry, statusServiceBase,
  STATUS_LIST_DEFAULT_CAPACITY, STATUS_LIST_MAX_VALIDITY_SECS, STATUS_LIST_MEDIA_TYPE, type CredentialStatusEntry} from '../oid4vp/status-list.js'
import {NETWORKS, networkNameForChain} from '../chain/networks.js'
import {createMemoryStore} from './memory-store.js'
import type {ApplicationStore} from './ready-slot.js'
import type {TasraIdentity} from './identity.js'

const MEMBER_MAX_BYTES = 2048
// A re-sign may run ahead of the clock by at most this much to keep `iat` strictly increasing.
const MAX_IAT_LEAD_SECS = 30

interface Ledger {
  schemaVersion: 1
  url: string
  issuer: string
  capacity: number
  nextIndex: number
  members: Record<string, number>
  revoked: number[]
  lastIssuedAt: number
}

/** Issuer, list URL and durable ledger store for {@link openStatusList}. */
export interface OpenStatusListOptions {
  /** The credential issuer; it alone signs the list. */
  issuer: TasraIdentity
  /** HTTPS URL the list is served from; see {@link StatusHost.listUrl}. Fixed for the ledger's life. */
  url: string
  /**
   * Durable private store for the allocation ledger. Defaults to an in-memory store, which loses
   * every allocation and revocation when the process exits: use createFileStore or
   * createIndexedDbStore for real credentials.
   */
  store?: ApplicationStore
  /** Entries in the list, a multiple of 8; defaults to 131072. Fixed when the ledger is created. */
  capacity?: number
}

/** Validity and clock overrides for {@link IssuerStatusList.sign}. */
export interface SignStatusListOptions {
  /** List validity in seconds (1 to 604800); defaults to 86400. Re-sign and publish before it ends. */
  ttlSecs?: number
  /** Current time in Unix seconds; defaults to the clock. */
  nowSecs?: number
}

/** An issuer's revocation list backed by a durable ledger. */
export interface IssuerStatusList {
  /** The list URL every entry names. */
  readonly url: string
  /** Issuer DID that signs the list. */
  readonly issuer: string
  /** Entries in the list. */
  readonly capacity: number
  /**
   * Durably allocate a fresh index, never handed out before. With `member`, the same member always
   * receives its first index again (idempotent re-issue).
   * @param member Optional stable application identifier for the holder or credential.
   */
  allocate(member?: string): Promise<CredentialStatusEntry>
  /**
   * Durably set an allocated index's bit. Takes effect for verifiers once a newly signed list is published.
   * @param index Allocated index.
   */
  revoke(index: number): Promise<void>
  /**
   * Durably clear an allocated index's bit (reinstate the credential).
   * @param index Allocated index.
   */
  unrevoke(index: number): Promise<void>
  /**
   * Whether an index is revoked in the ledger.
   * @param index Entry index.
   */
  isRevoked(index: number): Promise<boolean>
  /**
   * Sign the current ledger state as a StatusList2021 VC-JWT. Each call issues a strictly later
   * `iat` than the previous one (the network refuses an older or equal-time different list).
   * @param options Validity and clock override.
   */
  sign(options?: SignStatusListOptions): Promise<string>
}

function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label} must be an integer from ${min} to ${max}`)
  return value
}

function checkLedger(value: unknown, url: string, issuer: string): Ledger {
  const ledger = value as Ledger
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger) || ledger.schemaVersion !== 1
    || Object.keys(ledger).sort().join(',') !== 'capacity,issuer,lastIssuedAt,members,nextIndex,revoked,schemaVersion,url') throw new Error('Invalid status list ledger')
  if (ledger.url !== url) throw new Error('Status list ledger belongs to a different list URL')
  if (ledger.issuer !== issuer) throw new Error('Status list ledger belongs to a different issuer')
  assertStatusListCapacity(ledger.capacity)
  integer(ledger.nextIndex, 'Ledger next index', 0, ledger.capacity)
  integer(ledger.lastIssuedAt, 'Ledger last issue time', 0, Number.MAX_SAFE_INTEGER)
  if (!ledger.members || typeof ledger.members !== 'object' || Array.isArray(ledger.members) || !Array.isArray(ledger.revoked)) throw new Error('Invalid status list ledger')
  const indices = Object.values(ledger.members)
  if (new Set(indices).size !== indices.length || !indices.every(i => Number.isSafeInteger(i) && i >= 0 && i < ledger.nextIndex)
    || new Set(ledger.revoked).size !== ledger.revoked.length || !ledger.revoked.every(i => Number.isSafeInteger(i) && i >= 0 && i < ledger.nextIndex)) {
    throw new Error('Status list ledger indices are ambiguous or out of range')
  }
  return ledger
}

/**
 * Open (or create) an issuer's revocation list. The ledger is keyed by the list URL in `store`,
 * bound to the issuer, URL and capacity, and refuses any later mismatch.
 * @param options Issuer, list URL, durable store and capacity.
 * @returns The list handle.
 */
export async function openStatusList(options: OpenStatusListOptions): Promise<IssuerStatusList> {
  const url = assertStatusListUrl(options.url), issuer = options.issuer.did
  const capacity = assertStatusListCapacity(options.capacity ?? STATUS_LIST_DEFAULT_CAPACITY)
  const store = options.store ?? createMemoryStore()
  const key = `status-list-${bytesToHex(sha256(utf8(url))).slice(0, 32)}`
  const update = <T>(work: (ledger: Ledger) => T | Promise<T>, write = true) => store.withLock(key, async () => {
    const saved = await store.load<Ledger>(key)
    const ledger = saved === undefined
      ? {schemaVersion: 1 as const, url, issuer, capacity, nextIndex: 0, members: {}, revoked: [], lastIssuedAt: 0}
      : checkLedger(saved, url, issuer)
    if (ledger.capacity !== capacity) throw new Error('Status list ledger has a different capacity')
    const result = await work(ledger)
    if (write || saved === undefined) await store.save(key, ledger)
    return result
  })
  await update(() => undefined, false)
  const allocated = (ledger: Ledger, index: number) => {
    integer(index, 'Status list index', 0, capacity - 1)
    if (index >= ledger.nextIndex) throw new Error('Status list index was never allocated')
  }
  return Object.freeze({
    url, issuer, capacity,
    allocate: (member?: string) => update(ledger => {
      if (member !== undefined) {
        if (typeof member !== 'string' || !member || utf8(member).length > MEMBER_MAX_BYTES || Object.hasOwn(Object.prototype, member)) throw new Error('Invalid status list member')
        if (Object.hasOwn(ledger.members, member)) return statusListEntry(url, ledger.members[member]!)
      }
      if (ledger.nextIndex >= capacity) throw new Error('Status list is full; open a new list')
      const index = ledger.nextIndex++
      if (member !== undefined) ledger.members[member] = index
      return statusListEntry(url, index)
    }),
    revoke: (index: number) => update(ledger => {
      allocated(ledger, index)
      if (!ledger.revoked.includes(index)) ledger.revoked.push(index)
    }),
    unrevoke: (index: number) => update(ledger => {
      allocated(ledger, index)
      ledger.revoked = ledger.revoked.filter(i => i !== index)
    }),
    isRevoked: (index: number) => update(ledger => {
      integer(index, 'Status list index', 0, capacity - 1)
      return ledger.revoked.includes(index)
    }, false),
    sign: (signOptions: SignStatusListOptions = {}) => update(async ledger => {
      const now = integer(signOptions.nowSecs ?? Math.floor(Date.now() / 1000), 'Signing time', 0, Number.MAX_SAFE_INTEGER)
      const ttlSecs = integer(signOptions.ttlSecs ?? 86_400, 'Status list ttlSecs', 1, STATUS_LIST_MAX_VALIDITY_SECS)
      const issuedAt = Math.max(now, ledger.lastIssuedAt + 1)
      if (issuedAt > now + MAX_IAT_LEAD_SECS) throw new Error('Status list re-signed too quickly; retry in a few seconds')
      const jwt = await signStatusListCredential({issuer: options.issuer.issuer, url, bits: statusListBits(capacity, ledger.revoked), issuedAt, ttlSecs})
      // The issue time is durable before the list leaves this function, so no later list repeats it.
      ledger.lastIssuedAt = issuedAt
      return jwt
    }),
  })
}

/** A client for a hosted status-list service. */
export interface StatusHost {
  /** The service base URL, without a trailing slash. */
  readonly baseUrl: string
  /**
   * The URL the service serves an issuer's named list at; usable before the first publication.
   * @param issuer Issuer DID or identity.
   * @param name List name: 1-64 lowercase letters, digits or hyphens.
   */
  listUrl(issuer: string | Pick<TasraIdentity, 'did'>, name: string): string
  /**
   * Upload a signed list to the URL in its `vc.id`. The service accepts it only when it verifies
   * under the issuer DID, names exactly that URL, and its `iat` is later than the stored list's.
   * @param listJwt Signed list from {@link IssuerStatusList.sign}.
   * @param options Optional cancellation.
   * @returns The public list URL.
   */
  publish(listJwt: string, options?: {signal?: AbortSignal}): Promise<string>
}

/**
 * Create a client for a hosted status-list service. With no `baseUrl`, a `chainId` selects the
 * network profile's service (testnet only; local networks host their own lists).
 * @param options Base URL or chain ID, and an optional HTTP implementation.
 * @returns The client.
 */
export function statusHost(options: {baseUrl?: string; chainId?: number; fetchImpl?: typeof fetch}): StatusHost {
  const configured = options.baseUrl ?? (options.chainId !== undefined ? NETWORKS[networkNameForChain(options.chainId)].statusHostUrl : undefined)
  if (!configured) throw new Error('No hosted status service is configured for this network; pass baseUrl')
  const baseUrl = statusServiceBase(configured), fetchImpl = options.fetchImpl ?? fetch
  const listUrl = (issuer: string | Pick<TasraIdentity, 'did'>, name: string) => hostedStatusListUrl(baseUrl, typeof issuer === 'string' ? issuer : issuer.did, name)
  return Object.freeze({
    baseUrl, listUrl,
    async publish(listJwt: string, publishOptions: {signal?: AbortSignal} = {}) {
      if (typeof listJwt !== 'string' || listJwt.split('.').length !== 3) throw new Error('Status list must be a compact JWT')
      const claims = decodeJson<{iss?: unknown; vc?: {id?: unknown}}>(listJwt.split('.')[1]!)
      const url = claims?.vc?.id
      if (typeof url !== 'string' || typeof claims.iss !== 'string') throw new Error('Status list must name its issuer and URL')
      const name = url.slice(url.lastIndexOf('/') + 1)
      if (listUrl(claims.iss, name) !== url) throw new Error('Status list URL is not this service\'s URL for its issuer')
      const signals = [publishOptions.signal, AbortSignal.timeout(15_000)].filter((s): s is AbortSignal => s !== undefined)
      const response = await fetchImpl(url, {method: 'PUT', body: listJwt, headers: {'content-type': STATUS_LIST_MEDIA_TYPE}, redirect: 'error', signal: AbortSignal.any(signals)})
      if (response.status !== 200 && response.status !== 201) {
        const text = (await response.text().catch(() => '')).slice(0, 300)
        let reason = text
        try { const parsed = JSON.parse(text) as {error?: unknown}; if (typeof parsed.error === 'string') reason = parsed.error } catch { /* not JSON */ }
        throw new Error(`Status list publication refused: HTTP ${response.status}${reason ? ` (${reason})` : ''}`)
      }
      return url
    },
  })
}
