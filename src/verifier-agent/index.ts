import type {DecryptionBindingWire} from '../crypto/recipient.js'
import {assertEvidenceBinding, evidenceBody} from '../committee/evidence.js'
// Verifier Agent client - creates OID4VP sessions on the platform verifier-agent and
// polls for the compound token result.
//
// Usage:
// const session = await createOid4vpSession(verifierAgentUrl, {
// operation: { chain_id, slot_id, action, payload_digest, description, exp },
// operationSig: '0x...',
// messageHex: '0x...',
// })
// // ... wallet scans session.qrPayload ...
// const result = await pollOid4vpSession(verifierAgentUrl, session.sessionId, session.pollSecret)
// // result.compoundToken + result.bindingPreimage to committeeSign()

import {sha256} from '@noble/hashes/sha256'
import {bytesToHex} from '@noble/hashes/utils'
import {TasraError} from '../errors.js'
import {dpopHtu, platformAudience} from '../committee/oauth.js'
import {assertStatusAttestationsWire} from '../committee/token.js'
import {MAX_SESSION_SLOTS, parseSessionKeyJwk, type SessionGrantRequestWire, type SessionGrantWire} from '../committee/session-grant.js'

import type {DpopSigner} from '../auth/dpop.js'

/**
 * Operation details signed (EIP-712) by the key that opens the session: the slot creator, a
 * creator-signed delegate, or any other key (an open request: the slot's rule decides, and the
 * verifiers meter the signer's own quota).
 */
export interface PresentationOperation {
  /** EVM chain identifier. */
  chain_id: number
  /** 0x-hex 32-byte slot identifier */
  slot_id: string
  /** "sign" | "decrypt" | "ibe-extract" | "dual-approve" */
  action: string
  /** 0x-hex 32-byte digest (sha256 of the message for sign/ibe-extract) */
  payload_digest: string
  /** Human-readable description shown in transaction_data */
  description: string
  /** Unix timestamp - when the authorization expires */
  exp: number
}

/** EIP-712 delegation from the slot creator to a delegate address. */
export interface PresentationDelegation {
  /** EVM chain identifier. */
  chain_id: number
  /** Slot identifiers covered by this delegation. */
  slot_ids: string[]
  /** 0x-hex 20-byte delegate address */
  delegate: string
  /** Operation names the delegate may authorize. */
  actions: string[]
  /** Expiration time in Unix seconds. */
  exp: number
  /** Delegation nonce included in the signed payload. */
  nonce: number
  /** 0x-hex 65-byte EIP-712 signature */
  signature: string
}

/** Signed operation, optional delegation and payload submitted to the verifier agent. */
export interface CreateSessionParams {
  /** Public decryption binding committed by the signed operation; never include private recipient material. */
  decryption?: DecryptionBindingWire
  /**
   * Session mode (KEM `decrypt` only): also open a refreshable session grant for this FRESH public
   * session key (`sessionGrantCreateFragment`). The presentation nonce then binds the key's
   * RFC 7638 thumbprint; the grant arrives on the poll (`SessionStatusResult.sessionGrant`).
   */
  sessionGrant?: SessionGrantRequestWire
  /** Signed operation details presented for authorization. */
  operation: PresentationOperation
  /** 0x-hex 65-byte EIP-712 signature over the operation */
  operationSig: string
  /** Optional EIP-712 delegation from the slot creator */
  delegation?: PresentationDelegation
  /** The raw payload as 0x-hex */
  messageHex: string
}

/** Wallet presentation link and polling credentials for an opened authorization session. */
export interface CreateSessionResult {
  /** Opened authorization session identifier. */
  sessionId: string
  /** Bearer token for polling - treat as a secret */
  pollSecret: string
  /** OpenID4VP deep link for a wallet or QR code. */
  qrPayload: string
  /** URL from which the wallet retrieves the signed request. */
  requestUri: string
  /** Session mode: the granted (clamped) session parameters the agent answered at creation. */
  sessionGrantParams?: SessionGrantParamsReply
}

/** The clamped session-grant parameters of a creation reply (`session_grant_params`). */
export interface SessionGrantParamsReply {
  /** Lowercase 0x-prefixed 32-byte id of the session the grant will name. */
  sessionId: string
  /** The requested slots, lowercase and ascending. */
  slots: string[]
  /** The lifetimes as requested, in seconds. */
  requested: {accessTtlSecs: number; idleTimeoutSecs: number; absoluteTtlSecs: number}
  /** The lifetimes the platform granted, each at most the request. */
  granted: {accessTtlSecs: number; idleTimeoutSecs: number; absoluteTtlSecs: number}
}

const HEX32_LOWER = /^0x[0-9a-f]{64}$/
const GRANT_FIELDS = ['access_ttl_secs', 'idle_timeout_secs', 'absolute_ttl_secs'] as const

/**
 * Validate a session-mode request before anything is signed or sent: KEM decrypt only, a public
 * key, 1..16 distinct 32-byte slots naming the presentation's own slot, positive whole-second
 * lifetimes. Returns the canonical form the create body carries (slots lowercase and ascending,
 * the key re-encoded with exactly its RFC 7638 members), or undefined without a request.
 * @param params - Session creation parameters.
 */
export function sessionGrantRequest(params: Pick<CreateSessionParams, 'operation' | 'sessionGrant'>): SessionGrantRequestWire | undefined {
  const r = params.sessionGrant
  if (r === undefined) return undefined
  if (params.operation.action !== 'decrypt') throw new Error('A session grant opens only from a KEM decrypt presentation')
  if (!r || typeof r !== 'object' || Object.keys(r).some(k => !['session_key', 'slots', ...GRANT_FIELDS].includes(k))) throw new Error('Invalid session grant request')
  const slots = Array.isArray(r.slots) ? r.slots.map(s => typeof s === 'string' ? s.toLowerCase() : '') : []
  if (slots.length < 1 || slots.length > MAX_SESSION_SLOTS || new Set(slots).size !== slots.length || slots.some(s => !HEX32_LOWER.test(s))
    || !slots.includes(params.operation.slot_id.toLowerCase())) throw new Error(`A session grant names 1..${MAX_SESSION_SLOTS} distinct slots, including the presentation slot`)
  for (const field of GRANT_FIELDS) if (!Number.isSafeInteger(r[field]) || r[field] < 1) throw new Error('Session grant lifetimes must be positive whole seconds')
  return {session_key: parseSessionKeyJwk(r.session_key), slots: slots.sort(), access_ttl_secs: r.access_ttl_secs, idle_timeout_secs: r.idle_timeout_secs, absolute_ttl_secs: r.absolute_ttl_secs}
}

/**
 * Check a creation reply's `session_grant_params` against the request: present exactly when a
 * grant was requested, the requested slots and values echoed, each granted value at most the request.
 * @param value - Untrusted `session_grant_params` reply value.
 * @param request - The canonical request sent ({@link sessionGrantRequest}).
 */
export function checkSessionGrantParams(value: unknown, request: SessionGrantRequestWire | undefined): SessionGrantParamsReply | undefined {
  if (!request) {
    if (value != null) throw new Error('Session creation reply opened a session grant that was never requested')
    return undefined
  }
  const changed = () => new Error('Session creation reply changed the requested session grant')
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw changed()
  const g = value as Record<string, unknown>
  if (Object.keys(g).length !== 4 || typeof g.session_id !== 'string' || !HEX32_LOWER.test(g.session_id) || !Array.isArray(g.slots)
    || g.slots.length !== request.slots.length || g.slots.some((s, i) => s !== request.slots[i])
    || !g.requested || typeof g.requested !== 'object' || !g.granted || typeof g.granted !== 'object') throw changed()
  const requested = g.requested as Record<string, unknown>, granted = g.granted as Record<string, unknown>
  for (const field of GRANT_FIELDS) {
    const v = granted[field]
    if (requested[field] !== request[field] || typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > request[field]) throw changed()
  }
  const secs = (o: Record<string, unknown>) => ({accessTtlSecs: o.access_ttl_secs as number, idleTimeoutSecs: o.idle_timeout_secs as number, absoluteTtlSecs: o.absolute_ttl_secs as number})
  return {sessionId: g.session_id, slots: [...request.slots], requested: secs(requested), granted: secs(granted)}
}

/** an `oauth` session - the client brings a DPoP-bound access token. */
export interface CreateOauthSessionResult {
  /** Opened authorization session identifier. */
  sessionId: string
  /** Session secret used for polling and OAuth submission. Never expose it in logs. */
  pollSecret: string
  /** Initial DPoP challenge nonce for this session. */
  nonce: string
  /** Canonical OAuth response URI to bind into the DPoP proof. */
  dpopHtu: string
  /** Audience the identity provider must include in the access token for this platform. */
  platformAudience: string
  /** Session mode: the granted (clamped) session parameters the agent answered at creation. */
  sessionGrantParams?: SessionGrantParamsReply
}

/** Displayable authorization progress. A done phase means the committee answered; it does not mean the requested signing or decryption operation executed. */
export type SessionPhase = 'awaiting_wallet' | 'verifying' | 'done' | 'failed'

/** Authorization session progress and optional committee result or failure detail. */
export interface SessionStatusResult {
  /** Sealed presentation (base64url `bincode(Ciphertext)`) the token's `evidence_hash` names,
   *  retained unchanged and posted to the keeper beside the token as `evidence_ct`. */
  evidenceCt?: string
  /** Pending, completed or failed authorization state. */
  status: 'pending' | 'done' | 'failed'
  /** Displayable progress within the authorization lifecycle. */
  phase: SessionPhase
  /** Committee token returned after successful authorization. */
  compoundToken?: Record<string, unknown>
  /** Verifier membership proofs for the selected snapshot. */
  verifierProofs?: unknown
  /** Operation context used to derive the request-binding hash. */
  bindingPreimage?: Record<string, unknown>
  /** Optional failure detail reported by the verifier agent. */
  error?: string
  /**
   * Session mode, once `done`: the quorum-signed grant as the agent returned it (`refresh_seq`
   * 0), or the agent's `session_*` code saying why none came with the token. UNVERIFIED here:
   * hand `grant` to `acceptSessionGrant`, which checks it against the request, the session key
   * and each slot's anchored committee before anything uses it. Absent otherwise.
   */
  sessionGrant?: {grant?: {session_grant: SessionGrantWire; refresh_seq: 0}; error?: string}
}

/** Why a session did not yield a token - the class the UI explains, with a NON-SECRET
 *  correlation reference (the session id; the poll secret is never part of an error). */
export type VerifierAgentSessionErrorKind =
  /** The deadline passed while the verifier-agent still reported `pending`. */
  | 'timeout'
  /** The verifier-agent reported `failed`: a verifier or the wallet refused (`error` says which). */
  | 'refused'
  /** The verifier-agent (or its store) could not answer - retry later, the session may still complete. */
  | 'unavailable'
  /** The verifier-agent answered something the contract does not allow (a malformed reply, 401/404). */
  | 'protocol'
  /** The caller's `AbortSignal` fired. */
  | 'cancelled'

/**
 * A Verifier Agent session did not produce a compound token. `kind` says why;
 * `retryable` is true only for `timeout` and `unavailable` - the session may
 * still complete, so poll again. Extends {@link TasraError}.
 */
export class VerifierAgentSessionError extends TasraError {
  /** Failure category used to select recovery behavior. */
  readonly kind: VerifierAgentSessionErrorKind
  /** The session id - safe to show and to log. */
  readonly correlation: string
  /** The HTTP status that produced a `protocol`/`unavailable` error, when there was one. */
  readonly httpStatus?: number
  constructor(kind: VerifierAgentSessionErrorKind, correlation: string, message: string, httpStatus?: number) {
    super(`${message} (session ${correlation.slice(0, 12)}…)`, {
      retryable: kind === 'timeout' || kind === 'unavailable',
    })
    this.kind = kind
    this.correlation = correlation
    this.httpStatus = httpStatus
  }
}

const PHASES: ReadonlySet<string> = new Set(['awaiting_wallet', 'verifying', 'done', 'failed'])
const STATUSES: ReadonlySet<string> = new Set(['pending', 'done', 'failed'])
const HEX32 = /^0x[0-9a-f]{64}$/i

/**
 * The compound token the verifier-agent hands back must be the wire shape the keepers verify -
 *  checked field by field before anything is built on it.
 *
 * @param raw - Untrusted compound_token response value.
 * @param correlation - Session identifier used to correlate validation errors.
 */
export function assertCompoundTokenWire(raw: unknown, correlation: string): Record<string, unknown> {
  const bad: (why: string) => never = (why) => {
    throw new VerifierAgentSessionError('protocol', correlation, `compound_token: ${why}`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('not an object')
  const t = {...raw as Record<string, unknown>}
  // Reference-side optional fields are serialized as null for non-IBE operations. Normalize
  // absence before consumers decode the token; never replace it with a zero hash.
  for (const key of ['identity_hash', 'request_hash', 'payment_hash', 'payment', 'status_attestations', 'evidence_hash', 'evidence_key_id', 'evidence_signatures'] as const) if (t[key] === null) delete t[key]
  // The network bills metered only: a token naming a payment is not one this SDK can have asked for.
  if (t.payment_hash !== undefined || t.payment !== undefined) bad('carries an unexpected payment')
  for (const k of ['seed', 'slot_id', 'vp_hash', 'holder_hash', 'rule_hash'] as const) {
    if (typeof t[k] !== 'string' || !HEX32.test(t[k] as string)) bad(`${k} is not a 32-byte hex string`)
  }
  if (typeof t.token_type !== 'string') bad('token_type missing')
  for (const k of ['epoch', 'iat', 'exp'] as const) {
    if (typeof t[k] !== 'number' || !Number.isFinite(t[k] as number)) bad(`${k} is not a number`)
  }
  if ((t.exp as number) <= (t.iat as number)) bad('exp is not after iat')
  if (t.request_hash !== undefined && (typeof t.request_hash !== 'string' || !HEX32.test(t.request_hash))) bad('request_hash is not a 32-byte hex string')
  if (t.identity_hash !== undefined && (typeof t.identity_hash !== 'string' || !HEX32.test(t.identity_hash))) bad('identity_hash is not a 32-byte hex string')
  if (t.binding !== undefined && !['unbound', 'holder_key', 'issuer_asserted'].includes(t.binding as string)) bad('binding is not a known strength')
  if (!Array.isArray(t.verifier_indexes) || !t.verifier_indexes.every(i => Number.isInteger(i) && (i as number) >= 0)) bad('verifier_indexes is not an index list')
  if (!Array.isArray(t.signatures) || t.signatures.length === 0) bad('signatures missing')
  const checkSignatures = (list: unknown[], what: string) => {
    for (const sig of list) {
      const sg = sig as Record<string, unknown> | null
      if (!sg || typeof sg !== 'object' || !Number.isInteger(sg.verifier_index) || typeof sg.signature !== 'string') bad(`a ${what} entry is not {verifier_index, signature}`)
      if (!(t.verifier_indexes as number[]).includes(sg.verifier_index as number)) bad(`a ${what} entry names an index outside the committee`)
    }
  }
  checkSignatures(t.signatures as unknown[], 'signature')
  // the sealed-evidence binding is all-or-none.
  for (const key of ['evidence_hash', 'evidence_key_id', 'evidence_signatures'] as const) if (t[key] === null) delete t[key]
  const evidence = ['evidence_hash', 'evidence_key_id', 'evidence_signatures'].filter(k => t[k] !== undefined).length
  if (evidence !== 0 && evidence !== 3) bad('evidence_hash, evidence_key_id and evidence_signatures come together or not at all')
  if (evidence === 3) {
    for (const k of ['evidence_hash', 'evidence_key_id'] as const) {
      if (typeof t[k] !== 'string' || !HEX32.test(t[k] as string)) bad(`${k} is not a 32-byte hex string`)
    }
    if (!Array.isArray(t.evidence_signatures) || t.evidence_signatures.length === 0) bad('evidence_signatures missing')
    checkSignatures(t.evidence_signatures as unknown[], 'evidence signature')
  }
  // Revocation-status freshness attestations travel beside `signatures`, outside the token hash.
  // Keepers verify them; here the shape is checked strictly and the value carried unchanged.
  if (t.status_attestations !== undefined) {
    try {
      t.status_attestations = assertStatusAttestationsWire(t.status_attestations, (t.verifier_indexes as number[]).length)
    } catch (e) { bad(e instanceof Error ? e.message : String(e)) }
  }
  try { assertEvidenceBinding(t as unknown as Parameters<typeof assertEvidenceBinding>[0]) }
  catch { bad('invalid sealed evidence binding') }
  return t
}

/**
 * Compute the `payload_digest` for a given action and message.
 *
 * For `sign` and `ibe-extract`, this is `sha256(message_bytes)` as 0x-hex.
 * Other actions should supply the digest directly.
 *
 * @param action - Operation name: sign and ibe-extract hash the supplied bytes.
 * @param messageHex - Hexadecimal message bytes or an already computed digest for other actions.
 */
export function payloadDigest(action: string, messageHex: string): string {
  const clean = messageHex.replace(/^0x/, '')
  const messageBytes = new Uint8Array(
    clean.match(/.{1,2}/g)?.map((b) => parseInt(b, 16)) ?? [],
  )
  if (action === 'sign' || action === 'ibe-extract') {
    return '0x' + bytesToHex(sha256(messageBytes))
  }
  throw new Error(
    `payloadDigest not implemented for action "${action}" — supply it directly`,
  )
}

/**
 * Create an OID4VP session on the Verifier Agent.
 *
 * The verifier-agent derives a nonce, generates an ECDH key for JWE, and returns a QR
 * payload the wallet scans. The session ID and poll secret are used to poll
 * for the result.
 *
 * @param verifierAgentUrl - Verifier-agent HTTP base URL from the selected network manifest.
 * @param params - Signed operation, optional delegation and raw payload.
 */
export async function createOid4vpSession(
  verifierAgentUrl: string,
  params: CreateSessionParams,
): Promise<CreateSessionResult> {
  const url = `${verifierAgentUrl.replace(/\/$/, '')}/v1/sessions`
  const grantRequest = sessionGrantRequest(params)
  const resp = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      operation: params.operation,
      operation_sig: params.operationSig,
      delegation: params.delegation,
      message_hex: params.messageHex,
      decryption:params.decryption,
      ...(grantRequest ? {session_grant: grantRequest} : {}),
    }),
  })
  if (!resp.ok) {
    const body = await resp.text()
    throw new Error(`createOid4vpSession failed (${resp.status}): ${body}`)
  }
  const data = (await resp.json()) as Record<string, unknown>
  for (const k of ['session_id', 'poll_secret', 'qr_payload', 'request_uri'] as const) {
    if (typeof data[k] !== 'string' || !(data[k] as string)) throw new Error(`createOid4vpSession: reply lacks ${k}`)
  }
  if (!(data.qr_payload as string).startsWith('openid4vp://')) throw new Error('createOid4vpSession: qr_payload is not an openid4vp:// request')
  const sessionGrantParams = checkSessionGrantParams(data.session_grant_params, grantRequest)
  return {
    sessionId: data.session_id as string,
    pollSecret: data.poll_secret as string,
    qrPayload: data.qr_payload as string,
    requestUri: data.request_uri as string,
    ...(sessionGrantParams ? {sessionGrantParams} : {}),
  }
}

/**
 * Open an `oauth` session - same creator authorisation, same committee draw, same
 * derived nonce, same poll contract as {@link createOid4vpSession}. No QR, no Request
 * Object, no JWE key: the client presents an access token its own IdP minted.
 *
 * Unchecked: this does not verify the agent's `nonce` (nor its draw) against the chain or a local
 * derivation. The verifiers bind the token to that nonce, derived from whatever request the agent
 * forwards, so a client that presents for an unverified nonce lets the agent steer the token to
 * another operation. Applications use `registeredOauthAuthorization` (one operation) or
 * `openOauthDecryptSession` (a decrypt session) from `/app`, which check it first.
 *
 * @deprecated For application use: use `registeredOauthAuthorization` or `openOauthDecryptSession`.
 * Kept for protocol tests and callers that verify the session themselves (`assertAnchoredOauthSession`).
 * @param verifierAgentUrl - Verifier-agent HTTP base URL from the selected network manifest.
 * @param params - Signed operation, optional delegation and raw payload.
 */
export async function createOauthSession(
  verifierAgentUrl: string,
  params: CreateSessionParams,
): Promise<CreateOauthSessionResult> {
  const url = `${verifierAgentUrl.replace(/\/$/, '')}/v1/sessions`
  const grantRequest = sessionGrantRequest(params)
  const resp = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      operation: params.operation,
      operation_sig: params.operationSig,
      delegation: params.delegation,
      message_hex: params.messageHex,
      ...(params.decryption ? {decryption: params.decryption} : {}),
      kind: 'oauth',
      ...(grantRequest ? {session_grant: grantRequest} : {}),
    }),
  })
  if (!resp.ok) {
    const body = await resp.text()
    throw new Error(`createOauthSession failed (${resp.status}): ${body}`)
  }
  const data = (await resp.json()) as Record<string, unknown>
  for (const k of ['session_id', 'poll_secret', 'nonce', 'dpop_htu', 'platform_audience'] as const) {
    if (typeof data[k] !== 'string' || !(data[k] as string)) {
      throw new Error(`createOauthSession: reply lacks ${k}`)
    }
  }
  // A wallet session's reply would carry a QR. Getting one back means the agent ignored
  // `kind` - an older build - and the client would otherwise wait forever for a wallet that
  // is never coming.
  if (data.qr_payload !== undefined) {
    throw new Error(
      'createOauthSession: the agent returned a wallet session (qr_payload present) — it ' +
        'predates and does not support the oauth session kind',
    )
  }
  if (data.dpop_htu !== dpopHtu(verifierAgentUrl, data.session_id as string)
      || data.platform_audience !== platformAudience(verifierAgentUrl, params.operation.chain_id)) {
    throw new Error('createOauthSession: reply changed the original session target or audience')
  }
  const sessionGrantParams = checkSessionGrantParams(data.session_grant_params, grantRequest)
  return {
    sessionId: data.session_id as string,
    pollSecret: data.poll_secret as string,
    nonce: data.nonce as string,
    dpopHtu: data.dpop_htu,
    platformAudience: data.platform_audience,
    ...(sessionGrantParams ? {sessionGrantParams} : {}),
  }
}

/**
 * Submit a DPoP-bound access token and proof to an OAuth session. The signer must use the key bound to that token. A DPoP nonce challenge is refused unless `followNonceChallenge` is set.
 *
 * Speaks the RFC 9449 §9 resource-server contract — token in `Authorization: DPoP`, proof in
 * `DPoP:`. The proof carries `nonce` and nothing else: a `401` `use_dpop_nonce` challenge is
 * refused as `protocol` by default. With `followNonceChallenge: true` the proof is re-minted with
 * the server's nonce and resent ONCE, which lets the agent choose the nonce the token is bound to.
 *
 * Unchecked: this does not verify `nonce` or `dpopHtu`; it presents for whatever it is given.
 * Applications use `registeredOauthAuthorization` or `openOauthDecryptSession` from `/app`,
 * which verify both against the chain-anchored draw and a local derivation before presenting.
 *
 * `signer` must be the key the token is bound to — see `../auth/dpop.js` for the two shapes.
 *
 * Note: the proof is signed over `dpopHtu` — the agent's PUBLIC origin plus this session's route,
 * as {@link createOauthSession} returned it — and posted to `verifierAgentUrl`. When the two
 * name the same host (the normal case) they are the same URL. When a client reaches the
 * agent through a different base URL, the proof must still name the public one: that is
 * the origin the verifiers approved.
 *
 * Throws `VerifierAgentSessionError`: `refused` when the agent reports the session failed
 * (the committee refused, or could not be reached — `message` says which; not retryable on
 * this session), `unavailable` for other 502/503/504, `protocol` for any other non-2xx.
 *
 * @deprecated For application use: use `registeredOauthAuthorization` or `openOauthDecryptSession`.
 * Kept for protocol tests and callers that verify the session themselves (`assertAnchoredOauthSession`).
 * @param verifierAgentUrl - Verifier-agent HTTP base URL.
 * @param args - Session credentials, DPoP-bound access token, nonce, `dpopHtu` and matching signer.
 */
export async function submitOauthResponse(
  verifierAgentUrl: string,
  args: {
    sessionId: string
    pollSecret: string
    accessToken: string
    /** Initial DPoP challenge nonce returned when the OAuth session was created. */
    nonce: string
    dpopHtu: string
    signer: DpopSigner
    /** HTTP implementation for the POST; defaults to global fetch. */
    fetchImpl?: typeof fetch
    /**
     * Re-mint the proof with the nonce of a `use_dpop_nonce` challenge and resend once (default
     * false: the challenge is refused as `protocol` and no second proof is minted). Following it
     * lets the agent choose the nonce, and so the operation, the token is bound to.
     */
    followNonceChallenge?: boolean
  },
): Promise<void> {
  const base = verifierAgentUrl.replace(/\/$/, '')
  const url = `${base}/v1/sessions/${encodeURIComponent(args.sessionId)}/oauth-response`

  const send = async (nonce: string): Promise<Response> => {
    const proof = await args.signer.proof({
      htm: 'POST',
      htu: args.dpopHtu,
      nonce,
      accessToken: args.accessToken,
    })
    return (args.fetchImpl ?? fetch)(url, {
      method: 'POST',
      headers: {
        Authorization: `DPoP ${args.accessToken}`,
        DPoP: proof,
        'X-Poll-Secret': args.pollSecret,
      },
    })
  }

  let resp = await send(args.nonce)
  if (resp.status === 401) {
    const challenge = resp.headers.get('dpop-nonce')
    const wantsNonce = (resp.headers.get('www-authenticate') ?? '').includes('use_dpop_nonce')
    if (challenge && wantsNonce) {
      if (args.followNonceChallenge !== true) {
        await resp.body?.cancel().catch(() => {})
        throw new VerifierAgentSessionError('protocol', args.sessionId,
          'submitOauthResponse: the agent challenged for a DPoP nonce other than the one given; not followed', resp.status)
      }
      resp = await send(challenge)
    }
  }
  if (!resp.ok) {
    const body = await resp.text()
    // The agent answers a delivery that FAILED the session with `{status: "failed", error}`
    // — a committee refusal (403), an unreachable quorum (503) or disagreeing verifiers
    // (502). The session is over either way, so this is `refused` (not retryable) whatever
    // the status: re-sending to the same session cannot succeed, a new session might.
    let failed: {status?: unknown; error?: unknown} | undefined
    try {
      failed = JSON.parse(body) as {status?: unknown; error?: unknown}
    } catch {
      failed = undefined
    }
    if (failed?.status === 'failed' && typeof failed.error === 'string') {
      throw new VerifierAgentSessionError(
        'refused',
        args.sessionId,
        `submitOauthResponse: session failed (HTTP ${resp.status}): ${failed.error.slice(0, 500)}`,
        resp.status,
      )
    }
    const kind: VerifierAgentSessionErrorKind =
      resp.status === 502 || resp.status === 503 || resp.status === 504 ? 'unavailable' : 'protocol'
    throw new VerifierAgentSessionError(
      kind,
      args.sessionId,
      `submitOauthResponse: HTTP ${resp.status}${body ? `: ${body.slice(0, 300)}` : ''}`,
      resp.status,
    )
  }
}

/** How long a verifier-agent may hold a `?wait=1` status request before answering unchanged. */
const LONG_POLL_HOLD_MS = 20_000
/** A long poll that took at least this long ended on the server's hold timer, not on a change. */
const LONG_POLL_TIMEOUT_THRESHOLD_MS = 15_000
/** Per-request ceiling for one status request: the server hold plus network headroom. */
const POLL_REQUEST_TIMEOUT_MS = LONG_POLL_HOLD_MS + 10_000

/** Options for one session status request. */
export interface PollSessionOpts {
  /** Ask the verifier-agent to hold the reply until the session status or phase changes (`?wait=1`, up to 20 s). A server without that support answers at once. */
  wait?: boolean
  /** Cancel the request: rejects with `cancelled`. */
  signal?: AbortSignal
  /** Per-request ceiling in milliseconds (default 30000, which covers the 20 s hold); a reply that does not arrive in time is `unavailable`. */
  timeoutMs?: number
}

/**
 * Fetch and validate one authorization session status. Transport failures, a request that exceeds its timeout and HTTP 502, 503 or 504 produce an unavailable error; malformed or other failed replies produce a protocol error; an aborted signal produces a cancelled error. The polling secret is sent in the Authorization header.
 *
 * @param verifierAgentUrl - Verifier-agent HTTP base URL.
 * @param sessionId - Opened session identifier.
 * @param pollSecret - Secret returned at session creation; do not expose it in logs.
 * @param opts - Long-poll request, cancellation and per-request timeout.
 */
export async function pollOid4vpSession(
  verifierAgentUrl: string,
  sessionId: string,
  pollSecret: string,
  opts: PollSessionOpts = {},
): Promise<SessionStatusResult> {
  const url = `${verifierAgentUrl.replace(/\/$/, '')}/v1/sessions/${encodeURIComponent(sessionId)}${opts.wait ? '?wait=1' : ''}`
  const timeoutMs = opts.timeoutMs ?? POLL_REQUEST_TIMEOUT_MS
  // One timer and one listener per request, both released when it settles: thousands of
  // concurrent waits leave nothing behind.
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, Math.max(1, timeoutMs))
  const cancel = () => controller.abort()
  opts.signal?.addEventListener('abort', cancel, {once: true})
  try {
    if (opts.signal?.aborted) throw new VerifierAgentSessionError('cancelled', sessionId, 'polling cancelled')
    return await readSessionStatus(url, sessionId, pollSecret, controller.signal)
  } catch (e) {
    if (opts.signal?.aborted) throw new VerifierAgentSessionError('cancelled', sessionId, 'polling cancelled')
    if (timedOut) throw new VerifierAgentSessionError('unavailable', sessionId, `poll: no reply within ${timeoutMs} ms`)
    throw e
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', cancel)
  }
}

async function readSessionStatus(url: string, sessionId: string, pollSecret: string, signal: AbortSignal): Promise<SessionStatusResult> {
  let resp: Response
  try {
    resp = await fetch(url, {headers: {'Authorization': `Bearer ${pollSecret}`}, signal})
  } catch (e) {
    throw new VerifierAgentSessionError('unavailable', sessionId, `poll: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (!resp.ok) {
    const body = (await resp.text()).slice(0, 300)
    const kind: VerifierAgentSessionErrorKind = resp.status === 502 || resp.status === 503 || resp.status === 504 ? 'unavailable' : 'protocol'
    throw new VerifierAgentSessionError(kind, sessionId, `poll: HTTP ${resp.status}${body ? `: ${body}` : ''}`, resp.status)
  }
  let data: Record<string, unknown>
  try {
    data = (await resp.json()) as Record<string, unknown>
  } catch {
    throw new VerifierAgentSessionError('protocol', sessionId, 'poll: reply is not JSON')
  }
  return parseVerifierAgentSessionStatus(data, sessionId)
}

/**
 * Shared validation for the explicit-URL and registered-agent transports.
 *
 * @param data - Untrusted JSON session response.
 * @param sessionId - Session identifier used to correlate validation errors.
 */
export function parseVerifierAgentSessionStatus(data: Record<string, unknown>, sessionId: string): SessionStatusResult {
  if (typeof data.status !== 'string' || !STATUSES.has(data.status)) throw new VerifierAgentSessionError('protocol', sessionId, `poll: status ${JSON.stringify(data.status)} is not pending | done | failed`)
  const status = data.status as SessionStatusResult['status']
  const phase: SessionPhase = typeof data.phase === 'string' && PHASES.has(data.phase)
    ? (data.phase as SessionPhase)
    : status === 'pending' ? 'awaiting_wallet' : status
  if ((status === 'done') !== (phase === 'done') || (status === 'failed') !== (phase === 'failed')) throw new VerifierAgentSessionError('protocol', sessionId, `poll: phase ${phase} contradicts status ${status}`)
  if (status === 'done') data.compound_token = assertCompoundTokenWire(data.compound_token, sessionId)
  // Absent optional fields arrive as JSON `null` from the verifier-agent (serde `Option`): null = absent.
  if (data.error != null && typeof data.error !== 'string') throw new VerifierAgentSessionError('protocol', sessionId, 'poll: error is not a string')
  // Cheap shape refusal first (a named protocol error), then the binding check proper: the
  // ciphertext must be canonical base64url and hash to the token's `evidence_hash`, and a
  // sealed token without its ciphertext (or a ciphertext without a token) is refused.
  if (data.evidence_ct != null && (typeof data.evidence_ct !== 'string' || !/^[A-Za-z0-9_-]+$/.test(data.evidence_ct))) throw new VerifierAgentSessionError('protocol', sessionId, 'poll: evidence_ct is not base64url')
  let evidenceCt: string | undefined
  try {
    if (data.compound_token != null) evidenceCt = evidenceBody(assertCompoundTokenWire(data.compound_token, sessionId) as unknown as Parameters<typeof evidenceBody>[0], data.evidence_ct == null ? undefined : data.evidence_ct as string).evidence_ct
    else if (data.evidence_ct != null) throw new Error('ciphertext without a token')
  } catch { throw new VerifierAgentSessionError('protocol', sessionId, 'poll: invalid sealed evidence') }
  // Session mode: only a completed session carries a grant (or the code saying why it has none).
  let sessionGrant: SessionStatusResult['sessionGrant']
  if (data.session_grant != null || data.refresh_seq != null || data.session_grant_error != null) {
    if (status !== 'done') throw new VerifierAgentSessionError('protocol', sessionId, 'poll: a session grant on a session that is not done')
    if (data.session_grant != null) {
      if (typeof data.session_grant !== 'object' || Array.isArray(data.session_grant) || data.refresh_seq !== 0 || data.session_grant_error != null) {
        throw new VerifierAgentSessionError('protocol', sessionId, 'poll: an opening session grant answers refresh seq 0 and no error')
      }
      sessionGrant = {grant: {session_grant: structuredClone(data.session_grant) as SessionGrantWire, refresh_seq: 0}}
    } else {
      if (data.refresh_seq != null) throw new VerifierAgentSessionError('protocol', sessionId, 'poll: a refresh seq without a session grant')
      const code = data.session_grant_error
      sessionGrant = {error: typeof code === 'string' && /^session_[a-z_]{1,48}$/.test(code) ? code : 'session_grant_missing'}
    }
  }
  return {
    ...(evidenceCt !== undefined ? {evidenceCt} : {}),
    ...(sessionGrant ? {sessionGrant} : {}),
    status,
    phase,
    compoundToken: (data.compound_token ?? undefined) as Record<string, unknown> | undefined,
    verifierProofs: data.verifier_proofs ?? undefined,
    bindingPreimage: (data.binding_preimage ?? undefined) as Record<string, unknown> | undefined,
    error: (data.error ?? undefined) as string | undefined,
  }
}

/** Polling backoff, cancellation, progress callback and randomness options. */
export interface WaitOpts {
  /** Ceiling for the growing interval (default 4 times intervalMs). */
  maxIntervalMs?: number
  /** Cancel (a user closed the wallet prompt): rejects with `cancelled`. */
  signal?: AbortSignal
  /** Called on every poll with the phase the UI may show. */
  onPhase?: (phase: SessionPhase) => void
  /** Randomness for the jitter (tests inject a fixed value). */
  random?: () => number
}

/**
 * The next polling delay: geometric growth (times1.5) capped at `max`, plus or minus20 % full jitter.
 *  Pure, so the schedule is testable without timers.
 *
 * @param previousMs - Previous polling delay in milliseconds, or zero before the first poll.
 * @param baseMs - Initial polling interval in milliseconds.
 * @param maxMs - Maximum interval before jitter is applied.
 * @param random - Random source returning a value between zero and one.
 */
export function nextPollDelay(previousMs: number, baseMs: number, maxMs: number, random: () => number = Math.random): number {
  const grown = previousMs <= 0 ? baseMs : Math.min(maxMs, previousMs * 1.5)
  const jitter = (random() * 2 - 1) * 0.2 * grown
  return Math.max(1, Math.round(grown + jitter))
}

/** Progress order of the non-terminal phases; a long poll that answers with a later one saw a change. */
const PHASE_RANK: Readonly<Record<SessionPhase, number>> = {awaiting_wallet: 0, verifying: 1, done: 2, failed: 2}

/**
 * Poll until the session reaches a terminal state (done or failed) - bounded by
 * `timeoutMs`, with a growing jittered interval so many clients never poll in lock-step.
 * Every request asks the verifier-agent to hold its reply until the session moves
 * (`?wait=1`). A reply whose phase moved forward is followed by the next request at once;
 * an unchanged reply is followed by the backoff sleep, unless it took 15 s or more (the
 * server's hold ended), when the next request also goes at once. A server without long-poll
 * support answers at once and is polled on the backoff schedule. Any phase change resets the
 * backoff to `intervalMs`.
 * A transient `unavailable` answer (a 503, a dropped connection) is retried within the
 * deadline; a `protocol` answer stops at once; the deadline is a `timeout` error; the
 * caller's `signal` is a `cancelled` error. A terminal `failed` is RETURNED (the caller
 * decides how to explain it) - see `awaitVerifierAgentResult` for the version that throws `refused`.
 *
 * @param pollSecret - bearer token returned by `createOid4vpSession`
 * @param intervalMs - initial polling interval in milliseconds (default 2000)
 * @param timeoutMs - total deadline in milliseconds (default 300000 = 5 min)
 *
 * @param verifierAgentUrl - Verifier-agent HTTP base URL.
 * @param sessionId - Opened session identifier.
 * @param opts - Cancellation, phase callback and polling backoff controls.
 */
export async function waitForSession(
  verifierAgentUrl: string,
  sessionId: string,
  pollSecret: string,
  intervalMs = 2000,
  timeoutMs = 300_000,
  opts: WaitOpts = {},
): Promise<SessionStatusResult> {
  const deadline = Date.now() + timeoutMs
  const max = opts.maxIntervalMs ?? intervalMs * 4
  let delay = 0
  let lastUnavailable: VerifierAgentSessionError | undefined
  // A session opens awaiting the wallet; a reply in a later phase is a change.
  let lastPhase: SessionPhase = 'awaiting_wallet'
  while (true) {
    if (opts.signal?.aborted) throw new VerifierAgentSessionError('cancelled', sessionId, 'polling cancelled')
    if (Date.now() >= deadline) {
      throw new VerifierAgentSessionError('timeout', sessionId, lastUnavailable ? `no answer within ${timeoutMs} ms (last: ${lastUnavailable.message})` : `still pending after ${timeoutMs} ms`)
    }
    let immediate = false, holdJitter = 0
    const started = Date.now()
    try {
      // The request never outlives the overall deadline.
      const requestTimeout = Math.min(POLL_REQUEST_TIMEOUT_MS, deadline - started)
      const result = await pollOid4vpSession(verifierAgentUrl, sessionId, pollSecret, {wait: true, timeoutMs: requestTimeout, ...(opts.signal ? {signal: opts.signal} : {})})
      opts.onPhase?.(result.phase)
      if (result.status !== 'pending') return result
      lastUnavailable = undefined
      if (result.phase !== lastPhase) {
        // Progress (the wallet answered): the result is near, so restart the backoff.
        // Only a FORWARD move skips the sleep, which bounds the immediate requests.
        immediate = PHASE_RANK[result.phase] > PHASE_RANK[lastPhase]
        lastPhase = result.phase
        delay = 0
      } else if (Date.now() - started >= LONG_POLL_TIMEOUT_THRESHOLD_MS) {
        // The server's hold ended. Re-poll now, spread by a small jitter so waits that began
        // together do not keep re-polling in lock-step.
        immediate = true
        holdJitter = Math.round((opts.random ?? Math.random)() * 0.1 * intervalMs)
      }
    } catch (e) {
      if (e instanceof VerifierAgentSessionError && e.kind === 'unavailable') {
        lastUnavailable = e
      } else {
        throw e
      }
    }
    if (immediate && holdJitter === 0) continue
    const wait = immediate ? holdJitter : (delay = nextPollDelay(delay, intervalMs, max, opts.random))
    const remaining = deadline - Date.now()
    if (remaining <= 0) continue
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => { opts.signal?.removeEventListener('abort', onAbort); resolve() }, Math.min(wait, remaining))
      const onAbort = () => { clearTimeout(t); resolve() }
      opts.signal?.addEventListener('abort', onAbort, {once: true})
    })
  }
}
