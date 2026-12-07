// The client flow for a P384-TDH2-v1 slot: fetch the ceremony transcript a keeper serves,
// and decrypt an envelope through k keepers. EXPERIMENTAL: the mode is not served by any
// released network. Nothing a keeper returns is trusted: the transcript is opened against
// the chain's record by the caller (p384OpenTranscript), and every partial is opened and
// verified here against the verifying shares that opening produced.
import {evidenceBody} from '../committee/evidence.js'
import type {VerifierProof} from '../committee/client.js'
import type {DualOperationProof} from '../committee/dual-operation.js'
import type {CompoundTokenWire} from '../committee/token.js'
import {base64Decode, base64Encode} from '../crypto/envelope.js'
import {hexToBytes} from '../crypto/hex.js'
import {p384ContentDigest, p384PayloadDigest} from '../crypto/p384-request.js'
import {checkedDecryptionRequestHash} from '../crypto/recipient.js'
import {
  P384_MAX_MEMBERS, P384_SEALED_PARTIAL_LEN, p384Combine, p384OpenPartial, p384VerifyShare,
  type P384Recipient, type P384SlotContext, type P384Transcript,
} from '../crypto/p384-tdh2.js'
import {httpError} from '../errors.js'
import {withNetworkDeadline} from '../internal/network.js'

const TRANSCRIPT_CAP = 512 * 1024
const PARTIAL_CAP = 16 * 1024

async function boundedText(response: Response, cap: number, what: string): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const {done, value} = await reader.read()
    if (done) break
    size += value.length
    if (size > cap) {
      void reader.cancel().catch(() => {})
      throw new Error(`${what} exceeds ${cap} bytes`)
    }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) { all.set(chunk, at); at += chunk.length }
  return new TextDecoder().decode(all)
}
const slotHex = (slot: string) => slot.replace(/^0x/, '').toLowerCase()
const isCount = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max

/** A transcript as one keeper served it, with the committee that keeper says it belongs to. Untrusted. */
export interface P384ServedTranscript {
  /** Key epoch the keeper names. Compare it with the chain. */
  keyEpoch: number
  /** Committee version the keeper names. Compare it with the chain. */
  committeeVersion: number
  /** The transcript, for `p384OpenTranscript`. */
  transcript: P384Transcript
}

/** Fetch the public ceremony transcript of a P-384 slot's confirmed committee from one keeper.
 * The result proves nothing until `p384OpenTranscript` accepts it against the chain's record.
 * @param nodeUrl - A keeper endpoint.
 * @param slotId - The 32-byte key slot id as hex.
 * @param opts - Optional transport and cancellation.
 * @param opts.fetchImpl - Guarded HTTP transport; defaults to global fetch.
 * @param opts.signal - Cancels the request.
 */
export async function fetchP384Transcript(nodeUrl: string, slotId: string, opts: {fetchImpl?: typeof fetch; signal?: AbortSignal} = {}): Promise<P384ServedTranscript> {
  if (!/^[0-9a-f]{64}$/.test(slotHex(slotId))) throw new Error('the slot id must be 32 bytes of hex')
  return withNetworkDeadline(async signal => {
    const url = `${nodeUrl.replace(/\/$/, '')}/v1/committee/p384/transcript/${slotHex(slotId)}`
    const res = await (opts.fetchImpl ?? fetch)(url, {signal})
    const text = await boundedText(res, TRANSCRIPT_CAP, 'the transcript reply')
    if (!res.ok) throw await httpError(new Response(text, {status: res.status}), url, 'P-384 transcript')
    const d = JSON.parse(text) as Record<string, unknown>
    const malformed = new Error('the keeper returned a malformed transcript')
    const list = (v: unknown): Uint8Array[] => {
      if (!Array.isArray(v) || v.length > P384_MAX_MEMBERS || !v.every(item => typeof item === 'string')) throw malformed
      return (v as string[]).map(item => base64Decode(item))
    }
    if (typeof d.key_slot_id !== 'string' || slotHex(d.key_slot_id) !== slotHex(slotId)) throw new Error('the keeper returned the transcript of another slot')
    if (!isCount(d.key_epoch, Number.MAX_SAFE_INTEGER) || !isCount(d.committee_version, Number.MAX_SAFE_INTEGER) || typeof d.ceremony_id !== 'string' || !/^[0-9a-f]{64}$/.test(d.ceremony_id)) throw malformed
    if (!Array.isArray(d.dealers) || d.dealers.length > P384_MAX_MEMBERS || !d.dealers.every(id => isCount(id, 0xffff))) throw malformed
    const reshared = d.old_committee_version != null || d.old_k != null
    if (reshared && (!isCount(d.old_committee_version, Number.MAX_SAFE_INTEGER) || !isCount(d.old_k, 0xffff))) throw malformed
    return {
      keyEpoch: d.key_epoch,
      committeeVersion: d.committee_version,
      transcript: {
        ceremonyId: hexToBytes(d.ceremony_id),
        dealers: d.dealers as number[],
        ...(reshared ? {resharedFrom: {committeeVersion: d.old_committee_version as number, k: d.old_k as number}} : {}),
        round1: list(d.round1),
        sealKeys: list(d.seal_keys),
      },
    }
  }, opts.signal)
}

/** One P-384 decryption through the slot's keepers. */
export interface P384DecryptOpts {
  /** Cancels the whole fan-out. */
  signal?: AbortSignal
  /** Guarded HTTP transport; defaults to global fetch. */
  fetchImpl?: typeof fetch
  /** Distinct keeper endpoints of the slot's committee. */
  nodeUrls: string[]
  /** The slot as the caller read it from the chain (chain id, slot id, key epoch, key). */
  slot: P384SlotContext
  /** The slot's current committee version, from the chain. */
  committeeVersion: number | bigint
  /** The slot's threshold, from the chain. */
  threshold: number
  /** Verifying share of every committee member, from `p384OpenTranscript`. */
  members: ReadonlyMap<number, Uint8Array>
  /** The envelope to decrypt, exactly as it was produced by `p384Encrypt`. */
  envelope: Uint8Array
  /** The one-request recipient key the authorization session was opened with. */
  recipient: P384Recipient
  /** The committee's authorization, bound to this envelope, key epoch and recipient. */
  committeeToken: CompoundTokenWire
  /** Registry membership proofs for the token's verifier snapshot. */
  verifierProofs?: VerifierProof[]
  /** Native approvals (`assembleDualOperation` with operation `p384-decrypt`) for a slot with an approval policy. */
  dualControl?: DualOperationProof
  /** Assigned operator address pinned by the operation policy. */
  targetKeykeeper?: string
  /** Sealed credential evidence associated with the token. */
  evidenceCt?: string
  /** Audit correlator sent as `x-request-id`. */
  requestId?: string
}

/** Decrypt a P384-TDH2-v1 envelope: ask every keeper for its sealed partial, open and verify
 * each against the verifying shares, and combine the first `threshold` valid ones. A keeper
 * that refuses, answers for another committee or returns an invalid partial is skipped.
 * Bounded to 15 seconds in all.
 * @param opts - The slot as read from the chain, the authorization and the keeper endpoints.
 */
export async function p384Decrypt(opts: P384DecryptOpts): Promise<Uint8Array> {
  return withNetworkDeadline(signal => decryptWithin({...opts, signal}), opts.signal)
}

async function decryptWithin(opts: P384DecryptOpts): Promise<Uint8Array> {
  const {slot, threshold} = opts
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > opts.members.size || threshold > opts.nodeUrls.length) throw new Error('the threshold does not fit the committee and the keeper endpoints given')
  const urls = opts.nodeUrls.map(u => u.replace(/\/$/, ''))
  if (new Set(urls).size !== urls.length) throw new Error('duplicate keeper endpoint')
  const keyEpoch = Number(slot.keyEpoch)
  if (!Number.isSafeInteger(keyEpoch) || keyEpoch < 0) throw new Error('the key epoch is out of range')
  const slotId = Array.from(slot.slotId, b => b.toString(16).padStart(2, '0')).join('')
  if (slotHex(opts.committeeToken.slot_id) !== slotId) throw new Error('the token is for another slot')
  const digest = p384PayloadDigest(p384ContentDigest(opts.envelope), keyEpoch, opts.recipient.publicKey)
  const requestHash = checkedDecryptionRequestHash(slot.chainId, opts.committeeToken.slot_id, 'decrypt', digest, opts.committeeToken.request_hash)
  const bind = {requestHash, committeeVersion: opts.committeeVersion}
  const members = new Map([...opts.members].map(([id, share]) => [id, share.slice()]))
  const body = JSON.stringify({
    committee_token: opts.committeeToken,
    envelope: base64Encode(opts.envelope),
    key_epoch: keyEpoch,
    recipient_public: base64Encode(opts.recipient.publicKey),
    ...evidenceBody(opts.committeeToken, opts.evidenceCt),
    ...(opts.dualControl ? {dual_control: opts.dualControl} : {}),
    ...(opts.targetKeykeeper ? {target_keykeeper: opts.targetKeykeeper.replace(/^0x/, '')} : {}),
    ...(opts.verifierProofs ? {verifier_proofs: opts.verifierProofs.map(p => ({verifier_index: p.verifierIndex, operator: p.operator.replace(/^0x/, ''), pubkey: p.pubkey.replace(/^0x/, ''), proof: p.proof.map(h => h.replace(/^0x/, ''))}))} : {}),
  })
  const controller = new AbortController()
  const signal = opts.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller.signal

  const one = async (base: string): Promise<{identifier: number; share: Uint8Array}> => {
    const url = `${base}/v1/committee/p384/decrypt/partial`
    const res = await (opts.fetchImpl ?? fetch)(url, {method: 'POST', headers: {'Content-Type': 'application/json', ...(opts.requestId ? {'x-request-id': opts.requestId} : {})}, body, signal})
    const text = await boundedText(res, PARTIAL_CAP, 'the partial reply')
    if (!res.ok) throw await httpError(new Response(text, {status: res.status}), url, 'P-384 partial')
    const d = JSON.parse(text) as {key_slot_id?: unknown; identifier?: unknown; key_epoch?: unknown; committee_version?: unknown; sealed_partial?: unknown}
    if (typeof d.key_slot_id !== 'string' || slotHex(d.key_slot_id) !== slotId || d.key_epoch !== keyEpoch) throw new Error('the keeper answered for another slot or key epoch')
    if (BigInt(d.committee_version as number) !== BigInt(opts.committeeVersion)) throw new Error('the keeper answered for another committee version')
    if (!isCount(d.identifier, 0xffff) || typeof d.sealed_partial !== 'string') throw new Error('the keeper returned a malformed partial')
    const verifyingShare = members.get(d.identifier)
    if (!verifyingShare) throw new Error(`keeper ${d.identifier} is not a member of the committee`)
    const sealed = base64Decode(d.sealed_partial)
    if (sealed.length !== P384_SEALED_PARTIAL_LEN) throw new Error('the keeper returned a malformed partial')
    const share = await p384OpenPartial(opts.recipient, sealed, requestHash, d.identifier, keyEpoch, verifyingShare)
    try {
      // The opened share must name the keeper that answered, and carry its proof.
      if (((share[0]! << 8) | share[1]!) !== d.identifier) throw new Error('the partial names another keeper')
      p384VerifyShare(slot, bind, opts.envelope, share, verifyingShare)
    } catch (e) { share.fill(0); throw e }
    return {identifier: d.identifier, share}
  }

  const valid = new Map<number, Uint8Array>()
  const errors: string[] = []
  const wipe = () => { for (const share of valid.values()) share.fill(0) }
  try {
    await new Promise<void>((resolve, reject) => {
      let remaining = urls.length
      let done = false
      const settle = () => {
        if (done) return
        if (valid.size >= threshold) { done = true; resolve() }
        else if (remaining + valid.size < threshold) { done = true; reject(new Error(`P-384 partial threshold not met (${valid.size}/${threshold}): ${errors.join('; ')}`)) }
      }
      for (const base of urls) void one(base).then(({identifier, share}) => {
        remaining--
        if (done || valid.has(identifier)) share.fill(0)
        else valid.set(identifier, share)
        settle()
      }, error => {
        remaining--
        errors.push(`${base}: ${error instanceof Error ? error.message : String(error)}`)
        settle()
      })
    })
    controller.abort()
    return await p384Combine(slot, bind, opts.envelope, [...valid.values()], threshold, members)
  } finally {
    controller.abort()
    wipe()
  }
}
