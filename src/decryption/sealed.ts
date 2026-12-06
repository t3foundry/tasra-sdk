import {evidenceBody} from '../committee/evidence.js'
import {readIbeReply} from '../committee/client.js'
import {decodeOperationReceipt, type OperationReceipt} from '../committee/receipts.js'
import {withNetworkDeadline} from '../internal/network.js'
import {sha256} from '@noble/hashes/sha256'
import {randomBytes} from '@noble/hashes/utils'
import {base64Decode, base64Encode} from '../crypto/envelope.js'
import {bytesToHex, hexToBytes} from '../crypto/hex.js'
import {combineDecryptShares, decodeKemU, verifyDecryptShareAt, type Ciphertext, type DecryptShare} from '../crypto/kem.js'
import {ibeIdentityPoint, ibeVerifyShareAt} from '../crypto/ibe.js'
import {checkedDecryptionRequestHash, kemContentDigest, recipientPayloadDigest, postQuantumIbeContentDigest, type ClientRecipient, type PostQuantumRecipient, type SealedShareWire} from '../crypto/recipient.js'
import {decodePqDataHeader, pqDataHeaderDigest, pqRosterCommitment, pqReleaseContexts, validatePqContribution, type PqRoster} from '../crypto/pq-data.js'
import {HYBRID_RECIPIENT_SUITE} from '../crypto/pq.js'
import type {CompoundTokenWire} from '../committee/token.js'
import type {VerifierProof} from '../committee/client.js'
import {httpError, TasraError, TasraHttpError} from '../errors.js'
import {isPreExecutionStatus, isStaleSessionRefusal} from './session.js'
import type {DualOperationProof} from '../committee/dual-operation.js'
import {decryptUserSignaturePayload, ibeExtractUserSignatureMarker, resolveOwnerSignature, type OwnerSigner} from '../committee/owner-signature.js'

/** Recipient-bound authorization and independently authenticated keeper quorum for local decryption. */
export interface SealedRequestOpts {
  /** Optional post-quantum header and independently authenticated original recipient metadata.
   * Every selected endpoint must still belong to the current BLS committee.
   * Requires a PostQuantumRecipient and threshold >= the original PQ threshold.
   */
  pqData?: {
    header: Uint8Array
    roster: PqRoster
    recipients: ReadonlyMap<string, {operator: number; keyGeneration: number; keyId: string}>
  }
  /** Cancel the complete fan-out, including approvals and response bodies. */
  signal?: AbortSignal
  /** Guarded HTTP transport; defaults to global fetch. */
  fetchImpl?: typeof fetch
  /** Distinct keeper endpoints resolved from the assigned operator roster. */
  nodeUrls: string[]
  /** Deployment chain identifier included in the signed request binding. */
  chainId: number | bigint
  /** Holder authorization bound to this content, recipient, slot, chain and action. */
  committeeToken: CompoundTokenWire
  /** Original client-held recipient created before requesting authorization. */
  recipient: ClientRecipient
  /** Canonical key epoch authorized for the ciphertext. */
  ciphertextEpoch: number
  /** Authenticate this package against the slot's published commitment before use.
   * Keys are keeper identifiers, values are 144-byte G2 || G1 verifying shares. */
  verifyingShares: ReadonlyMap<number, Uint8Array>
  /** Required number of distinct authenticated and pairing-verified contributions. */
  threshold: number
  /** Registry membership proofs for the token's anchored verifier snapshot. */
  verifierProofs?: VerifierProof[]
  /**
   * Native approvals for this exact operation (`assembleDualOperation`), required by a slot with
   * an approval policy. Carried in every keeper request body unchanged; each keeper re-verifies it.
   */
  dualControl?: DualOperationProof
  /** Optional assigned operator address pinned by the operation policy. */
  targetKeykeeper?: string
  /** Slot-owner signature when required by slot policy: over `decryptUserSignaturePayload`
   * for a KEM decryption (bound to `requestId`), or over `ibeExtractUserSignatureMarker` for
   * an IBE extraction. */
  userSignature?: Uint8Array
  /** Alternative to `userSignature`: called once per operation with the exact bytes the keepers
   * verify for this action, slot, ciphertext, identity and request id; must return the 64-byte
   * Ed25519 signature of the slot's registered owner key. For a KEM decryption without a
   * `requestId`, a random request id is generated and sent as `x-request-id`. Pass at most one
   * of the two. */
  ownerSigner?: OwnerSigner
  /** Original sealed credential evidence associated with the compound token. */
  evidenceCt?: string
  /** Sent as `x-request-id`. Use the same id when producing the KEM owner signature. */
  requestId?: string
}
/** Locally opened and verified contribution. Clear its value after combining or discarding it. */
export interface SealedPartial {
  /** Sensitive post-quantum contribution, present only for a PQ request. Clear alongside value. */
  pqContribution?: Uint8Array
  /** Validated operation receipt when the keeper includes one. */
  receipt?: OperationReceipt
  /** Distinct BLS participant identifier. */
  identifier: number
  /** Sensitive unsealed contribution, held only on the client. */
  value: Uint8Array
  /** Independently authenticated 144-byte G2 || G1 public verifying share. */
  verifyingShare: Uint8Array
  /** Authorized canonical key epoch. */
  epoch: number
  /** Endpoint from which this verified contribution was received. */
  nodeUrl: string
}

/** Collect the first threshold of distinct, locally opened and verified contributions.
 * The whole fan-out is bounded to 15 seconds. Outstanding reads are cancelled at quorum;
 * invalid, duplicate and late contributions are cleared. The caller owns returned values.
 * @param opts - Original recipient-bound grant, trusted public shares and assigned endpoints.
 * @param action - KEM decryption or IBE extraction; must match the signed token binding.
 * @param identity - Original UTF-8 identity bytes bound by authorization.
 * @param ciphertext - Complete KEM ciphertext, required for the decrypt action.
 */
export async function collectSealedPartials(opts: SealedRequestOpts, action: 'decrypt' | 'ibe-extract', identity: Uint8Array, ciphertext?: Ciphertext): Promise<SealedPartial[]> {
  return withNetworkDeadline(signal => collectWithinDeadline({...opts, signal}, action, identity, ciphertext), opts.signal)
}
async function collectWithinDeadline(opts: SealedRequestOpts, action: 'decrypt' | 'ibe-extract', identity: Uint8Array, ciphertext?: Ciphertext): Promise<SealedPartial[]> {
  if (!opts.recipient || !opts.verifyingShares || opts.nodeUrls.length === 0 || !Number.isInteger(opts.threshold) || opts.threshold < 1 || opts.threshold > opts.verifyingShares.size || opts.threshold > opts.nodeUrls.length) throw new Error('recipient, authenticated verifying shares, keeper URLs and a valid threshold are required')
  opts={...opts,nodeUrls:[...opts.nodeUrls],committeeToken:structuredClone(opts.committeeToken),verifyingShares:new Map([...opts.verifyingShares].map(([id,share])=>[id,share.slice()]))}
  if (opts.pqData) {
    opts.pqData = structuredClone(opts.pqData)
    opts.threshold = Math.max(opts.threshold, opts.pqData.roster.threshold)
    // Joiners cannot open shares addressed to original recipient keys.
    opts.nodeUrls = opts.nodeUrls.filter(url => opts.pqData!.recipients.has(url))
    if (opts.nodeUrls.length < opts.threshold || opts.verifyingShares.size < opts.threshold) throw new Error('insufficient eligible original PQ recipients after membership change')
  }
  if(new Set(opts.nodeUrls.map(u=>u.replace(/\/$/,''))).size!==opts.nodeUrls.length)throw new Error('duplicate sealed keeper endpoint')
  opts.signal?.throwIfAborted()
  const pq = opts.pqData
  const pqHeader = pq ? decodePqDataHeader(pq.header) : undefined
  const pqRecipient = opts.recipient as Partial<PostQuantumRecipient>
  if (pq && pqHeader) {
    if (action !== 'ibe-extract' || opts.recipient.recipient.suite !== HYBRID_RECIPIENT_SUITE || typeof pqRecipient.openEnvelope !== 'function') throw new Error('PQ data requires a hybrid IBE recipient')
    if (pqHeader.context.chainId !== BigInt(opts.chainId) || pqHeader.context.epoch !== BigInt(opts.ciphertextEpoch) || bytesToHex(pqHeader.context.slot) !== bytesToHex(hexToBytes(opts.committeeToken.slot_id)) || pqHeader.context.identity !== new TextDecoder('utf-8', {fatal:true}).decode(identity)) throw new Error('PQ request context mismatch')
    if (pqHeader.context.authorization.kind !== 'confidentiality-only') throw new Error('PQ release authorization is not available')
    if (bytesToHex(pqHeader.envelope.roster) !== bytesToHex(pqRosterCommitment(pq.roster))) throw new Error('PQ roster commitment mismatch')
    const seen = new Set<number>()
    for (const url of opts.nodeUrls) {
      const peer = pq.recipients.get(url)
      if (!peer || !pq.roster.members.has(peer.operator) || !opts.verifyingShares.has(peer.operator) || seen.has(peer.operator) || !Number.isSafeInteger(peer.keyGeneration) || peer.keyGeneration < 0 || hexToBytes(peer.keyId).length !== 32) throw new Error('invalid original PQ recipient metadata')
      const keyId = sha256(new Uint8Array([...new TextEncoder().encode('keykeeper:pq-data-key-id:v1'), ...pq.roster.members.get(peer.operator)!]))
      if (bytesToHex(keyId) !== bytesToHex(hexToBytes(peer.keyId))) throw new Error('PQ key ID differs from original roster')
      seen.add(peer.operator)
    }
  }
  const content = action === 'decrypt' ? kemContentDigest(ciphertext!, identity) : pq ? postQuantumIbeContentDigest(identity, pqDataHeaderDigest(pq.header)) : sha256(identity)
  const digest = recipientPayloadDigest(content, opts.ciphertextEpoch, opts.recipient.recipient)
  const hash = checkedDecryptionRequestHash(opts.chainId, opts.committeeToken.slot_id, action, digest, opts.committeeToken.request_hash)
  const pqContexts = pqHeader ? pqReleaseContexts(pqHeader, hash) : undefined
  // Refuse lossy UTF-8 conversion: the request must bind the same identity bytes.
  const textIdentity = new TextDecoder('utf-8', {fatal: true}).decode(identity)
  // Ask the owner only for an operation that passed the local binding checks above.
  if (opts.ownerSigner && action === 'decrypt') opts.requestId ??= bytesToHex(randomBytes(16)).slice(2)
  const slotId = opts.committeeToken.slot_id, requestId = opts.requestId
  opts.userSignature = await resolveOwnerSignature(opts.userSignature, opts.ownerSigner, () => action === 'decrypt'
    ? decryptUserSignaturePayload(slotId, ciphertext!, identity, requestId!)
    : ibeExtractUserSignatureMarker(identity))
  opts.signal?.throwIfAborted()
  // Decode U / hash Q_ID once per operation, not once per share.
  const U = action === 'decrypt' ? decodeKemU(ciphertext!.u) : undefined
  let qId: ReturnType<typeof ibeIdentityPoint> | undefined
  const controller = new AbortController()
  const requests = opts.nodeUrls.map(async nodeUrl => {
    const url = `${nodeUrl.replace(/\/$/, '')}${action === 'decrypt' ? '/v1/committee/decrypt/partial' : '/v1/shards/ibe/extract'}`
    const body: Record<string, unknown> = {
      committee_token: opts.committeeToken, identity: textIdentity,
      recipient: opts.recipient.recipient, ciphertext_epoch: opts.ciphertextEpoch,
      ...(pq ? {pq_data: {header: base64Encode(pq.header), key_generation: pq.recipients.get(nodeUrl)!.keyGeneration, key_id: pq.recipients.get(nodeUrl)!.keyId}} : {}),
      ...(ciphertext ? {ciphertext: {u: base64Encode(ciphertext.u), nonce: base64Encode(ciphertext.nonce), aead_ct: base64Encode(ciphertext.aeadCt)}} : {}),
      ...evidenceBody(opts.committeeToken, opts.evidenceCt),
      ...(opts.dualControl ? {dual_control: structuredClone(opts.dualControl)} : {}),
      ...(opts.targetKeykeeper?{target_keykeeper:opts.targetKeykeeper.replace(/^0x/,'')}:{}),
      ...(opts.userSignature ? {user_signature: bytesToHex(opts.userSignature).replace(/^0x/,'')} : {}),
      ...(opts.verifierProofs ? {verifier_proofs: opts.verifierProofs.map(p => ({verifier_index: p.verifierIndex, operator: p.operator.replace(/^0x/,''), pubkey: p.pubkey.replace(/^0x/,''), proof: p.proof.map(h=>h.replace(/^0x/,''))}))} : {}),
    }
    opts.signal?.throwIfAborted()
    const res = await (opts.fetchImpl??fetch)(url, {method: 'POST', headers: {'Content-Type': 'application/json', ...(opts.requestId ? {'x-request-id': opts.requestId} : {})}, body: JSON.stringify(body), signal: AbortSignal.any([controller.signal,opts.signal!])})
    const text=await readIbeReply(res,opts.signal)
    opts.signal?.throwIfAborted()
    if (!res.ok) throw await httpError(new Response(text,{status:res.status}), url, 'sealed partial')
    const d = JSON.parse(text) as {identifier: number; epoch: number; key_slot_id: string; verifying_share: string; sealed_share: SealedShareWire; pq_sealed_share?: SealedShareWire; op_id?: unknown; token_hash?: unknown; op_attestation?: unknown}
    if (pq && d.identifier !== pq.recipients.get(nodeUrl)!.operator) throw new Error('PQ reply operator differs from assigned endpoint')
    if (d.epoch !== opts.ciphertextEpoch || d.key_slot_id.replace(/^0x/, '').toLowerCase() !== opts.committeeToken.slot_id.replace(/^0x/, '').toLowerCase()) throw new Error('keeper returned another slot or epoch')
    const vs = opts.verifyingShares.get(d.identifier)
    const supplied = base64Decode(d.verifying_share)
    if (!vs || vs.length !== 144 || supplied.length !== 144 || !vs.every((b, i) => b === supplied[i])) throw new Error('keeper verifying share differs from authenticated package')
    const value = await opts.recipient.open(d.sealed_share, hash, d.identifier, d.epoch, vs)
    let pqContribution: Uint8Array | undefined
    try {
      if (action === 'decrypt') {
        if (value.length !== 96 || !verifyDecryptShareAt({id: d.identifier, decryptionShare: value, verifyingShare: vs}, U)) throw new Error('invalid KEM partial')
      } else {
        ibeVerifyShareAt(vs.slice(0, 96), qId ??= ibeIdentityPoint(identity), {identifier: d.identifier, value})
      }
      if (pq && pqHeader) {
        if (!d.pq_sealed_share) throw new Error('missing PQ contribution; downgrade refused')
        const context = pqContexts!.get(d.identifier)
        if (!context) throw new Error('unknown PQ reply recipient')
        pqContribution = await pqRecipient.openEnvelope!(d.pq_sealed_share, context)
        validatePqContribution(pqHeader, d.identifier, pqContribution)
      }
      return {...(decodeOperationReceipt(d)?{receipt:decodeOperationReceipt(d)}:{}),identifier: d.identifier, value, ...(pqContribution ? {pqContribution} : {}), verifyingShare: vs, epoch: d.epoch, nodeUrl}
    } catch (e) {value.fill(0); pqContribution?.fill(0); throw e}
  })
  const valid = new Map<number, SealedPartial>()
  const errors: string[] = []
  const refusals: Array<SealedRefusal | undefined> = []
  // Return at the first threshold of verified, distinct replies. A slow or
  // malicious keeper must not delay a successful operation. Wipe late arrivals.
  return new Promise<SealedPartial[]>((resolve, reject) => {
    let remaining = requests.length
    let done = false
    const wipe = (p: SealedPartial) => {p.value.fill(0); p.pqContribution?.fill(0)}
    const cancelled=()=>{if(done)return;done=true;controller.abort();for(const p of valid.values())wipe(p);reject(opts.signal?.reason)}
    opts.signal?.addEventListener('abort',cancelled,{once:true})
    const finish = () => {
      if (valid.size >= opts.threshold) {
        done = true
        opts.signal?.removeEventListener('abort',cancelled)
        controller.abort()
        resolve([...valid.values()])
      } else if (remaining + valid.size < opts.threshold) {
        // While every refusal so far is a pre-execution stale-grant refusal, hear the rest:
        // staleness is told only when NO keeper ran (the session path's rule), and those
        // keepers answer it at once, before any work.
        if (remaining > 0 && valid.size === 0 && refusals.every(r => r !== undefined && isStaleSessionRefusal(r))) return
        done = true
        opts.signal?.removeEventListener('abort',cancelled)
        controller.abort()
        for (const p of valid.values()) wipe(p)
        const message = `sealed partial threshold not met (${valid.size}/${opts.threshold}): ${errors.join('; ')}`
        reject(staleUnrun(valid.size, refusals, opts.nodeUrls.length)
          ? new StaleGrantError({message, grantEpoch: Number(opts.committeeToken.epoch), refusals: refusals as SealedRefusal[]})
          : new Error(message))
      }
    }
    if(opts.signal?.aborted)cancelled()
    for (const request of requests) void request.then(p => {
      remaining--
      if (done) {wipe(p); return}
      if (valid.has(p.identifier)) wipe(p)
      else valid.set(p.identifier, p)
      finish()
    }, error => {
      remaining--
      if (done) return
      errors.push(String(error))
      refusals.push(sealedRefusal(error))
      finish()
    })
  })
}

/** One keeper's HTTP refusal of a sealed request: its status, stable code and message. */
export interface SealedRefusal {
  /** The refusing keeper's request URL. */
  nodeUrl: string
  /** The keeper's HTTP status. */
  status: number
  /** The keeper's stable code, or `status N` from a keeper without one. */
  code: string
  /** The keeper's public-safe reason, truncated. */
  message?: string
}

/**
 * Every keeper refused the one-shot grant as no longer current (its epoch left the beacon's
 * window) and NONE ran the operation: every keeper answered with a refusal that precedes
 * execution, at least one of them stale. The grant cannot be renewed by the SDK (a new grant
 * is a new wallet presentation): the caller confirms the staleness itself (a keeper's word is
 * not proof - read the beacon) and asks for a fresh grant, once. Retryable on a new grant only.
 */
export class StaleGrantError extends TasraError {
  /** The beacon epoch the refused grant was drawn on. */
  readonly grantEpoch: number
  /** Every keeper's refusal, in answer order. */
  readonly refusals: readonly SealedRefusal[]

  constructor(args: {message: string; grantEpoch: number; refusals: readonly SealedRefusal[]}) {
    super(args.message, {retryable: true})
    this.grantEpoch = args.grantEpoch
    this.refusals = args.refusals
  }
}

/** A keeper's HTTP refusal as a {@link SealedRefusal}; `undefined` for anything else (a
 * transport failure, a bad reply), which leaves "did it run?" open. */
function sealedRefusal(error: unknown): SealedRefusal | undefined {
  if (!(error instanceof TasraHttpError)) return undefined
  let parsed: {error?: unknown; code?: unknown} = {}
  try {parsed = JSON.parse(error.body) as typeof parsed} catch {/* a body that is not JSON keeps its text */}
  const message = typeof parsed.error === 'string' ? parsed.error : error.body || undefined
  return {nodeUrl: error.url, status: error.status,
    code: typeof parsed.code === 'string' ? parsed.code : `status ${error.status}`, ...(message ? {message} : {})}
}

/** Whether the one-shot fan-out is stale and ran nowhere: every keeper answered with a
 * pre-execution HTTP refusal, none contributed, and at least one names a grant behind the
 * beacon's window (or past its `exp`). */
function staleUnrun(contributed: number, refusals: ReadonlyArray<SealedRefusal | undefined>, keepers: number): boolean {
  return contributed === 0 && refusals.length === keepers
    && refusals.every(r => r !== undefined && isPreExecutionStatus(r.status))
    && refusals.some(r => r !== undefined && isStaleSessionRefusal(r))
}

/** Collect and combine recipient-sealed KEM contributions locally, then clear all partials.
 * Servers receive only the authorized public recipient and never the recovered plaintext.
 * @param opts - Recipient-bound quorum settings, complete ciphertext and original identity bytes.
 */
export async function decryptWithCommitteePartials(opts: SealedRequestOpts & {ciphertext: Ciphertext; identity: Uint8Array}): Promise<Uint8Array> {
  const partials = await collectSealedPartials(opts, 'decrypt', opts.identity, opts.ciphertext)
  const shares: DecryptShare[] = partials.map(p => ({id: p.identifier, decryptionShare: p.value, verifyingShare: p.verifyingShare}))
  // collectSealedPartials pairing-verified every share against its authenticated verifying share
  // and this ciphertext's U; the combine's AEAD still authenticates the result.
  try {return combineDecryptShares(shares, opts.ciphertext, opts.identity, {verify: false})}
  finally {for (const p of partials) p.value.fill(0)}
}
