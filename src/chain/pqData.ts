import {ed25519} from '@noble/curves/ed25519'
import {sha256} from '@noble/hashes/sha256'
import {equalBytes} from '@noble/curves/utils.js'
import type {Hex, Address} from 'viem'
import {hexToBytes, bytesToHex} from '../crypto/hex.js'
import {base64Decode} from '../crypto/envelope.js'
import {be64, concat, HYBRID_RECIPIENT_SUITE, sealHybrid} from '../crypto/pq.js'
import {type PqRoster} from '../crypto/pq-data.js'
import {markAuthenticatedRoster, type AuthenticatedPqRoster} from '../internal/pqRosterTrust.js'
import {keeperEndpoint, readBoundedText} from '../internal/keeperHttp.js'
import {withNetworkDeadline, resolveKeeperMembers} from '../internal/network.js'
import {readSlotSharing, type SlotSharingOptions, type SlotSharing} from './slotSharing.js'
import type {TasraChainClient} from './client.js'
import {resolveVerifierDirectory} from './discovery.js'
import {chainIdOf} from './chainId.js'

/** Refuse an older verifier/agent deployment before enabling PQ record writes.
 * Capability replies report compatibility, not a cryptographic security certification.
 * @param chain - Trusted deployment reader used to resolve all active verifiers.
 * @param agentUrl - Independently approved verifier-agent endpoint.
 * @param options - Guarded transport, URL mapping and cancellation.
 */
export async function checkPqDataCompatibility(chain: TasraChainClient, agentUrl: string, options: SlotSharingOptions = {}): Promise<void> {
  return withNetworkDeadline(async signal => {
    const [chainId, verifiers] = await Promise.all([chainIdOf(chain.client), resolveVerifierDirectory(chain)])
    if (!verifiers.length) throw new Error('PQ data requires an active verifier directory')
    const route = options.keeperUrl ?? ((url: string) => url)
    const endpoints = [...new Set([agentUrl, ...verifiers.map(v => route(v.url))])]
    await resolveKeeperMembers(endpoints, async url => {
      const base = keeperEndpoint(url, chainId, options.allowLocalHttp ?? false)
      const response = await (options.fetchImpl ?? fetch)(`${base}/v1/pq/capabilities`, {signal, redirect:'error', credentials:'omit'})
      const text = await readBoundedText(response, signal, 4096)
      if (!response.ok) throw new Error(`PQ data compatibility unavailable at ${base}: HTTP ${response.status}`)
      const data = JSON.parse(text) as {profiles?: unknown; pq_release_authorization?: unknown}
      if (!data || !Array.isArray(data.profiles) || !data.profiles.includes('adr78-confidentiality-v1') || typeof data.pq_release_authorization !== 'boolean') throw new Error(`PQ data profile unsupported at ${base}`)
    }, signal)
  }, options.signal)
}

export type {AuthenticatedPqRoster}
/** Original keeper key lookup metadata to persist with the record. */
export interface PqRecipientMetadata {
  /** Original registered operator identifier. */
  operator: number
  /** Exact retained key generation; changing it can deny reads. */
  keyGeneration: number
  /** Domain-separated SHA-256 key identifier in hex. */
  keyId: string
}
/** Authenticated discovery result for a new record or candidate rewrap. */
export interface PqDataRecipients {
  /** Current canonical BLS master public key. */
  masterPublicKey: Uint8Array
  /** Current PQ recipients, valid until the earliest attestation expires. */
  roster: AuthenticatedPqRoster
  /** Current authenticated BLS sharing and keeper endpoints. */
  sharing: SlotSharing
  /** Endpoint to original operator, generation and key ID. */
  recipients: ReadonlyMap<string, PqRecipientMetadata>
}
interface KeyReply {suite: string; chain_id: number; registry: string; operator_id: number; generation: number; key_id: string; public_key: string; issued_at: number; signer: string; signature: string; current: boolean}
export function verifyPqKeyReply(reply: unknown, expected: {chainId: number; registry: Uint8Array; operator: number; signer: Uint8Array; generation?: number; keyId?: string}): {publicKey: Uint8Array; metadata: PqRecipientMetadata; expiresAt: number} {
  if (!reply || typeof reply !== 'object') throw new Error('invalid PQ key reply')
  const r = reply as KeyReply
  if (r.suite !== HYBRID_RECIPIENT_SUITE || r.chain_id !== expected.chainId || r.operator_id !== expected.operator || !Number.isSafeInteger(r.generation) || r.generation < 0 || !Number.isSafeInteger(r.issued_at) || r.issued_at < 0 || r.issued_at > Date.now() / 1000 + 60 || typeof r.public_key !== 'string' || r.public_key.length !== 1624) throw new Error('PQ key attestation context mismatch')
  if (!equalBytes(hexToBytes(r.registry), expected.registry) || !equalBytes(hexToBytes(r.signer), expected.signer)) throw new Error('PQ key attestation names another registered signer')
  if (typeof r.current !== 'boolean' || (expected.generation === undefined && (!r.current || r.issued_at < Math.floor(Date.now()/1000)-300))) throw new Error('new writes require a recent active PQ key attestation')
  const publicKey = base64Decode(r.public_key)
  if (publicKey.length !== 1216 || expected.signer.length !== 32 || expected.registry.length !== 20 || !Number.isInteger(expected.operator) || expected.operator < 1 || expected.operator > 65535) throw new Error('invalid PQ key attestation fields')
  const keyId = bytesToHex(sha256(concat(new TextEncoder().encode('keykeeper:pq-data-key-id:v1'), publicKey)))
  if (bytesToHex(hexToBytes(r.key_id)) !== keyId || (expected.generation !== undefined && expected.generation !== r.generation) || (expected.keyId !== undefined && bytesToHex(hexToBytes(expected.keyId)) !== keyId)) throw new Error('PQ key generation or ID mismatch')
  const length = new Uint8Array(4); new DataView(length.buffer).setUint32(0, publicKey.length)
  const message = concat(new TextEncoder().encode('keykeeper:pq-data-key-status-attestation:v1'), be64(expected.chainId), expected.registry, new Uint8Array([expected.operator >>> 8, expected.operator & 255]), be64(r.generation), be64(r.issued_at), length, publicKey, new Uint8Array([r.current ? 1 : 0]))
  if (!ed25519.verify(hexToBytes(r.signature), message, expected.signer, {zip215: false})) throw new Error('invalid PQ key attestation signature')
  return {publicKey, metadata: {operator: expected.operator, keyGeneration: r.generation, keyId}, expiresAt:(r.issued_at+300)*1000}
}

async function fetchKey(url: string, expected: Parameters<typeof verifyPqKeyReply>[1], options: SlotSharingOptions, signal: AbortSignal) {
  const endpoint = keeperEndpoint(url, expected.chainId, options.allowLocalHttp ?? false)
  const query = expected.generation === undefined ? '' : `?generation=${expected.generation}&key_id=${expected.keyId}`
  const response = await (options.fetchImpl ?? fetch)(`${endpoint}/v1/pq/data-key${query}`, {signal, redirect:'error', credentials:'omit'})
  const text = await readBoundedText(response, signal, 8192)
  if (!response.ok) throw new Error(`PQ key discovery HTTP ${response.status}`)
  return verifyPqKeyReply(JSON.parse(text), expected)
}

/** Read the canonical committee and authenticate every PQ key against NodeRegistry.
 * Refuses partial enrollment: encryption starts only with all assigned keepers enrolled.
 * Chain and identity authentication remain classical in the confidentiality-only profile.
 * @param chain - Trusted deployment chain reader.
 * @param slotId - BLS slot with a published canonical key.
 * @param options - Keeper transport, URL mapping and cancellation.
 */
export async function readPqDataRecipients(chain: TasraChainClient, slotId: Hex, options: SlotSharingOptions = {}): Promise<PqDataRecipients> {
  return withNetworkDeadline(async signal => {
    const sharing = await readSlotSharing(chain, slotId, {...options, signal})
    const registry = hexToBytes(chain.addresses.KeyRegistry ?? '')
    const assigned = await chain.readers.keyRegistry.assignedNodes(slotId)
    if (assigned.length > 50 || sharing.keepers.length !== assigned.length || sharing.keepers.some(k => !assigned.some(a => a.toLowerCase() === k.operator.toLowerCase()))) throw new Error('all assigned keepers must have authenticated BLS and PQ keys')
    const rows = await resolveKeeperMembers(sharing.keepers, async keeper => {
      const operator = Number(await chain.readers.nodeRegistry.operatorIdOf(keeper.operator as Address))
      if (operator !== keeper.identifier) throw new Error('BLS report identifier differs from registered operator ID')
      const key = await fetchKey(keeper.nodeUrl, {chainId:sharing.chainId, registry, operator, signer:keeper.publicKey}, options, signal)
      // Exercise both libraries' public-key validation before accepting enrollment.
      await sealHybrid(key.publicKey, new TextEncoder().encode('keykeeper:pq-key-roster:v1'), new Uint8Array())
      return {...key, url:keeper.nodeUrl}
    }, signal)
    const latest = await chain.readers.keyRegistry.getKeySlot(slotId)
    const latestMembers = await chain.readers.keyRegistry.assignedNodes(slotId)
    if (!latest.exists || latest.cancelled || Number(latest.epoch) !== sharing.epoch || Number(latest.committeeVersion) !== sharing.committeeVersion || Number(latest.threshold.k) !== sharing.threshold || latestMembers.length !== assigned.length || latestMembers.some((m, i) => m.toLowerCase() !== assigned[i]!.toLowerCase())) throw new Error('committee changed during PQ discovery; retry')
    const roster = markAuthenticatedRoster({chainId:BigInt(sharing.chainId), registry, slot:hexToBytes(slotId), epoch:BigInt(sharing.epoch), committeeVersion:BigInt(sharing.committeeVersion), threshold:sharing.threshold, members:new Map(rows.map(r => [r.metadata.operator, r.publicKey]))},Math.min(...rows.map(r=>r.expiresAt)))
    return {roster, sharing, masterPublicKey:hexToBytes(latest.publicKey), recipients:new Map(rows.map(r => [r.url, r.metadata]))}
  }, options.signal)
}

/** Observe original keys still advertised by current committee members.
 * Reports availability, not revocation or a guarantee of future retention.
 * @param chain - Trusted deployment chain reader.
 * @param original - Persisted original roster from the record.
 * @param generations - Original operator IDs mapped to retained key generations.
 * @param options - Keeper transport, URL mapping and cancellation.
 */
export async function readPqDataHeadroom(chain: TasraChainClient, original: PqRoster, generations: ReadonlyMap<number, number>, options: SlotSharingOptions = {}) {
  const pinned = structuredClone(original), pinnedGenerations = new Map(generations)
  return withNetworkDeadline(async signal => {
    const slot = bytesToHex(pinned.slot) as Hex
    const sharing = await readSlotSharing(chain, slot, {...options, signal})
    if (BigInt(sharing.chainId) !== pinned.chainId || BigInt(sharing.epoch) !== pinned.epoch || !equalBytes(hexToBytes(chain.addresses.KeyRegistry ?? ''), pinned.registry)) throw new Error('original PQ envelope is outside this chain or canonical key epoch')
    const peers = sharing.keepers.filter(k => pinned.members.has(k.identifier))
    const results = await resolveKeeperMembers(peers, async keeper => {
      try {
        const operator = Number(await chain.readers.nodeRegistry.operatorIdOf(keeper.operator as Address))
        if (operator !== keeper.identifier) throw new Error('registered operator ID changed')
        const generation = pinnedGenerations.get(operator)
        if (generation === undefined) throw new Error('original PQ generation missing')
        const keyId = bytesToHex(sha256(concat(new TextEncoder().encode('keykeeper:pq-data-key-id:v1'), pinned.members.get(operator)!)))
        const key = await fetchKey(keeper.nodeUrl, {chainId:sharing.chainId, registry:pinned.registry, operator, signer:keeper.publicKey, generation, keyId}, options, signal)
        return {url:keeper.nodeUrl, metadata:key.metadata}
      } catch (error) {signal.throwIfAborted(); return {operator:keeper.identifier, error:String(error)}}
    }, signal)
    const available = results.flatMap(r => r.metadata ? [r] : [])
    const required = Math.max(sharing.threshold, pinned.threshold)
    return {sharing, available:available.length, required, headroom:available.length - required,
      recipients:new Map(available.map(r => [r.url, r.metadata])), failures:results.flatMap(r => r.error ? [{operator:r.operator, error:r.error}] : [])}
  }, options.signal)
}
