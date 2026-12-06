import {recipientPayloadDigest,postQuantumIbeContentDigest,type DecryptionBindingWire} from '../crypto/recipient.js'
import {HYBRID_RECIPIENT_SUITE} from '../crypto/pq.js'
import {sha256} from '@noble/hashes/sha256'
import {evidenceBody} from '../committee/evidence.js'
// The RELYING PARTY half against the Verifier Agent: the app that wants an authorization
// signs the operation tuple with its EVM key (EIP-712 `PresentationOperation`; the slot creator's
// key, a creator-signed delegate's, or any other key: the slot's rule decides),
// opens a session, hands the `openid4vp://` payload to a wallet as a QR or deep link, and later
// collects the compound token. Nothing about the presentation ever comes back here.
//
// Adds EIP-712 operation signing and action-specific payload binding to the session client.

import {bytesToHex, hexToBytes} from '../crypto/hex.js'
import type {SessionGrantRequestWire} from '../committee/session-grant.js'
import type {CompoundTokenWire} from '../committee/token.js'
import type {VerifierProof} from '../committee/client.js'
import {assertCompoundTokenWire, VerifierAgentSessionError, createOid4vpSession, waitForSession, type CreateSessionResult, type PresentationDelegation, type PresentationOperation, type WaitOpts, type SessionStatusResult} from '../verifier-agent/index.js'
import {payloadDigestFor, requestHash, type CommitteeAction} from './binding.js'
import {utf8} from './jose.js'
import {hashTypedData, recoverTypedDataAddress} from 'viem'

export {createOid4vpSession, pollOid4vpSession, waitForSession, payloadDigest, nextPollDelay, assertCompoundTokenWire, VerifierAgentSessionError} from '../verifier-agent/index.js'
export type {SessionPhase, VerifierAgentSessionErrorKind, WaitOpts} from '../verifier-agent/index.js'
export type {CreateSessionParams, CreateSessionResult, PresentationDelegation, PresentationOperation, SessionStatusResult} from '../verifier-agent/index.js'

/** EIP-712 domain name for creator-signed presentation operations. */
export const PRESENTATION_EIP712_NAME = 'Keykeeper Presentation'
/** EIP-712 domain version for creator-signed presentation operations. */
export const PRESENTATION_EIP712_VERSION = '1'

/** The EIP-712 types mirrored from the reference presentation-auth types - do not reorder. */
export const PRESENTATION_OPERATION_TYPES = {
  PresentationOperation: [
    {name: 'chainId', type: 'uint256'},
    {name: 'slotId', type: 'bytes32'},
    {name: 'action', type: 'string'},
    {name: 'payloadDigest', type: 'bytes32'},
    {name: 'description', type: 'string'},
    {name: 'exp', type: 'uint256'},
  ],
} as const

/** Anything that signs EIP-712 typed data for an address - a viem `LocalAccount` or `WalletClient`-bound account fits. */
export interface TypedDataSigner {
  /** EVM address of the signing wallet (creator, delegate or any requesting key). */
  address: `0x${string}`
  /** Sign the operation EIP-712 payload using the wallet's key. */
  signTypedData(args: {
    domain: {name: string; version: string; chainId: number; verifyingContract: `0x${string}`}
    types: typeof PRESENTATION_OPERATION_TYPES
    primaryType: 'PresentationOperation'
    message: {chainId: bigint; slotId: `0x${string}`; action: string; payloadDigest: `0x${string}`; description: string; exp: bigint}
  }): Promise<`0x${string}`>
}

/** Slot operation, payload context and authorization lifetime used to construct EIP-712 typed data. */
export interface OperationInput {
  /** Public recipient and epoch metadata bound into the operation digest before creator authorization. */
  decryption?: DecryptionBindingWire
  /** EVM chain identifier. */
  chainId: number
  /** The KeyRegistry address - the EIP-712 `verifyingContract`. */
  keyRegistry: `0x${string}`
  /** 32-byte slot identifier. */
  slotId: `0x${string}` | Uint8Array
  /** Operation whose payload and permission are being authorized. */
  action: CommitteeAction
  /** `sign`: the message; `ibe-extract`: use `identity`; `decrypt`/`dual-approve`: use `payloadDigest`. */
  message?: Uint8Array
  /** Exact identity string for an IBE extraction operation. */
  identity?: string
  /** Precomputed 32-byte digest for decrypt or dual-approve. */
  payloadDigest?: Uint8Array
  /** Shown by the wallet as the operation's purpose. */
  description: string
  /** Seconds the authorization stays valid (default 600, the verifier-agent caps at 3600). */
  ttlSecs?: number
  /** Current time override in Unix seconds. */
  nowSecs?: number
}

/**
 * The typed data a creator (or delegate) signs, plus the wire operation and the verifier-agent's `message_hex`.
 *
 * @param input - Network, slot, operation payload, description and authorization lifetime.
 */
export function presentationOperationTypedData(input: OperationInput): {
  typedData: Parameters<TypedDataSigner['signTypedData']>[0]
  operation: PresentationOperation
  messageHex: string
  payloadDigest: Uint8Array
} {
  const slot = typeof input.slotId === 'string' ? hexToBytes(input.slotId) : input.slotId
  if (slot.length !== 32) throw new Error('slotId must be 32 bytes')
  const messageBytes = input.action === 'ibe-extract' ? (input.identity !== undefined ? utf8(input.identity) : undefined) : input.message
  let digest:Uint8Array
  if(input.action==='decrypt'||input.action==='ibe-extract'){
    const d=input.decryption;if(!d)throw new Error('Recipient binding required before decryption authorization')
    if(input.action==='ibe-extract'&&input.identity===undefined)throw new Error('IBE requires identity')
    if(d.pq_header_digest!==undefined&&(input.action!=='ibe-extract'||d.recipient.suite!==HYBRID_RECIPIENT_SUITE))throw new Error('PQ header requires hybrid IBE extraction')
    const content=input.action==='ibe-extract'?(d.pq_header_digest===undefined?sha256(utf8(input.identity!)):postQuantumIbeContentDigest(utf8(input.identity!),hexToBytes(d.pq_header_digest))):hexToBytes(d.content_digest??'')
    if(input.action==='ibe-extract'&&d.content_digest!==undefined){
      const supplied=hexToBytes(d.content_digest)
      if(supplied.length!==32||!content.every((b,i)=>b===supplied[i]))throw new Error('IBE content digest differs from identity')
    }
    digest=recipientPayloadDigest(content,d.ciphertext_epoch,d.recipient)
    if(input.payloadDigest&&(input.payloadDigest.length!==32||!digest.every((b,i)=>b===input.payloadDigest![i])))throw new Error('Supplied digest differs from recipient binding')
  }else{
    if(input.decryption)throw new Error('Recipient binding only applies to decryption')
    digest=payloadDigestFor(input.action,{message:input.message,identity:input.identity,payloadDigest:input.payloadDigest})
  }
  // The verifier-agent requires `message_hex` and, for sign / ibe-extract, derives the digest from it; for the
  // other actions the digest is taken as signed, so the digest itself is the message it stores.
  const messageHex = bytesToHex(messageBytes ?? digest)
  const exp = (input.nowSecs ?? Math.floor(Date.now() / 1000)) + (input.ttlSecs ?? 600)
  const operation: PresentationOperation = {
    chain_id: input.chainId,
    slot_id: bytesToHex(slot),
    action: input.action,
    payload_digest: bytesToHex(digest),
    description: input.description,
    exp,
  }
  return {
    typedData: {
      domain: {name: PRESENTATION_EIP712_NAME, version: PRESENTATION_EIP712_VERSION, chainId: input.chainId, verifyingContract: input.keyRegistry},
      types: PRESENTATION_OPERATION_TYPES,
      primaryType: 'PresentationOperation',
      message: {chainId: BigInt(input.chainId), slotId: bytesToHex(slot) as `0x${string}`, action: input.action, payloadDigest: bytesToHex(digest) as `0x${string}`, description: input.description, exp: BigInt(exp)},
    },
    operation,
    messageHex,
    payloadDigest: digest,
  }
}

/**
 * The EIP-712 types of a creator-signed delegation, transcribed from the network's
 * `PresentationDelegation` struct (keykeeper-eth `presentation_auth.rs`) - do not reorder.
 * It shares the operation's domain: `Keykeeper Presentation`, version `1`, the chain id and
 * the KeyRegistry as `verifyingContract`.
 */
export const PRESENTATION_DELEGATION_TYPES = {
  PresentationDelegation: [
    {name: 'chainId', type: 'uint256'},
    {name: 'slotIds', type: 'bytes32[]'},
    {name: 'delegate', type: 'address'},
    {name: 'actions', type: 'string[]'},
    {name: 'exp', type: 'uint256'},
    {name: 'nonce', type: 'uint256'},
  ],
} as const

/** The EIP-712 encoded type of {@link PRESENTATION_DELEGATION_TYPES}; its keccak-256 is the type hash. */
export const PRESENTATION_DELEGATION_TYPE =
  'PresentationDelegation(uint256 chainId,bytes32[] slotIds,address delegate,string[] actions,uint256 exp,uint256 nonce)'

/** The network's default cap on how far ahead of verification a delegation's `exp` may sit (30 days). */
export const PRESENTATION_DELEGATION_MAX_SECS = 30 * 24 * 60 * 60

/** EIP-712 typed data a slot creator signs to delegate operation signing to another key. */
export interface PresentationDelegationTypedData {
  /** Shared presentation domain, bound to the chain and KeyRegistry. */
  domain: {name: string; version: string; chainId: number; verifyingContract: `0x${string}`}
  /** {@link PRESENTATION_DELEGATION_TYPES}. */
  types: typeof PRESENTATION_DELEGATION_TYPES
  /** Always `PresentationDelegation`. */
  primaryType: 'PresentationDelegation'
  /** Values in the struct's field order. */
  message: {chainId: bigint; slotIds: `0x${string}`[]; delegate: `0x${string}`; actions: string[]; exp: bigint; nonce: bigint}
}

/** Scope, delegate key and lifetime of a creator-signed delegation. */
export interface DelegationInput {
  /** EVM chain identifier; must equal the chain of every operation the delegate signs. */
  chainId: number
  /** The KeyRegistry address - the EIP-712 `verifyingContract`. */
  keyRegistry: `0x${string}`
  /** 1 to 64 slots (32 bytes each) the delegate may sign operations for. Order is signed. */
  slotIds: ReadonlyArray<`0x${string}` | Uint8Array>
  /** 20-byte secp256k1 address of the delegate key; it must sign each operation itself. */
  delegate: `0x${string}`
  /** 1 to 8 operation actions the delegate may sign (for example `sign`, `decrypt`). */
  actions: readonly string[]
  /** Distinguishes otherwise identical delegations (rotation). Non-negative safe integer. */
  nonce: number
  /** Absolute expiry in Unix seconds. Overrides `ttlSecs`. */
  exp?: number
  /** Lifetime in seconds from `nowSecs` (default 86400). At most 30 days. */
  ttlSecs?: number
  /** Current time override in Unix seconds. */
  nowSecs?: number
}

const isHex = (value: string, bytes: number): boolean => new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(value)

/**
 * The EIP-712 typed data and signing digest a slot creator signs to delegate operation signing,
 * exactly as the verifiers check it (`delegation_signing_hash`). Verifiers also require, when
 * the delegate's operation arrives: the delegation is signed by the slot's CURRENT creator
 * (or accepted by its ERC-1271 `isValidSignature`), names the operation's chain, slot and
 * action, is unexpired and expires at most 30 days ahead, and the operation is signed by
 * `delegate` with secp256k1. A transferred slot ends every delegation its old creator signed.
 *
 * @param input - Chain, KeyRegistry, delegate, slot and action scope, nonce and lifetime.
 */
export function presentationDelegationTypedData(input: DelegationInput): {
  typedData: PresentationDelegationTypedData
  delegation: Omit<PresentationDelegation, 'signature'>
  digest: Uint8Array
} {
  if (!Number.isSafeInteger(input.chainId) || input.chainId <= 0) throw new Error('chainId must be a positive integer')
  if (!isHex(input.keyRegistry, 20)) throw new Error('keyRegistry must be a 20-byte 0x-hex address')
  if (!isHex(input.delegate, 20)) throw new Error('delegate must be a 20-byte 0x-hex address')
  if (input.slotIds.length < 1 || input.slotIds.length > 64) throw new Error('slotIds must have 1 to 64 entries')
  if (input.actions.length < 1 || input.actions.length > 8 || input.actions.some(a => typeof a !== 'string' || a.length === 0)) throw new Error('actions must have 1 to 8 non-empty entries')
  if (!Number.isSafeInteger(input.nonce) || input.nonce < 0) throw new Error('nonce must be a non-negative safe integer')
  const slotIds = input.slotIds.map(id => {
    if (typeof id === 'string' ? !isHex(id, 32) : id.length !== 32) throw new Error('each slot id must be 32 bytes')
    return bytesToHex(typeof id === 'string' ? hexToBytes(id) : id).toLowerCase() as `0x${string}`
  })
  const now = input.nowSecs ?? Math.floor(Date.now() / 1000)
  const exp = input.exp ?? now + (input.ttlSecs ?? 86_400)
  if (!Number.isSafeInteger(exp) || exp <= now || exp > now + PRESENTATION_DELEGATION_MAX_SECS) throw new Error('delegation exp must be in the future and at most 30 days ahead')
  const delegate = input.delegate.toLowerCase() as `0x${string}`, actions = [...input.actions]
  const typedData: PresentationDelegationTypedData = {
    domain: {name: PRESENTATION_EIP712_NAME, version: PRESENTATION_EIP712_VERSION, chainId: input.chainId, verifyingContract: input.keyRegistry},
    types: PRESENTATION_DELEGATION_TYPES,
    primaryType: 'PresentationDelegation',
    message: {chainId: BigInt(input.chainId), slotIds, delegate, actions, exp: BigInt(exp), nonce: BigInt(input.nonce)},
  }
  return {
    typedData,
    delegation: {chain_id: input.chainId, slot_ids: [...slotIds], delegate, actions: [...actions], exp, nonce: input.nonce},
    digest: hexToBytes(hashTypedData(typedData)),
  }
}

/** A wallet that signs delegation typed data - a viem `LocalAccount` fits. */
export interface DelegationTypedDataSigner {
  /** EVM address of the slot creator. */
  address: `0x${string}`
  /** Sign the delegation's EIP-712 payload; returns a 65-byte `r || s || v` signature. */
  signTypedData(args: PresentationDelegationTypedData): Promise<`0x${string}`>
}

/**
 * Have the slot creator sign a delegation and return it in the wire form `delegation` options take.
 * The signature must recover to `creator.address`; pass `creatorIsContract` for an ERC-1271
 * creator, whose signature the verifiers judge on chain instead.
 *
 * @param creator - The slot creator's wallet.
 * @param input - Chain, KeyRegistry, delegate, slot and action scope, nonce and lifetime.
 * @param options - `creatorIsContract` skips the local secp256k1 recovery check.
 */
export async function signPresentationDelegation(creator: DelegationTypedDataSigner, input: DelegationInput,
  options: {creatorIsContract?: boolean} = {}): Promise<PresentationDelegation> {
  const {typedData, delegation} = presentationDelegationTypedData(input)
  const signature = await creator.signTypedData(typedData)
  if (!isHex(signature, 65)) throw new Error('delegation signature must be 65 bytes r || s || v')
  if (!options.creatorIsContract && (await recoverTypedDataAddress({...typedData, signature})).toLowerCase() !== creator.address.toLowerCase()) {
    throw new Error('delegation signature does not recover to the creator address')
  }
  return {...delegation, signature}
}

/** Operation, signing wallet and verifier-agent endpoint for opening a presentation session. */
export interface OpenVerifierAgentSessionOpts extends OperationInput {
  /** Verifier-agent HTTP base URL for the selected network. */
  verifierAgentUrl: string
  /**
   * The key that opens the session: the slot creator's, a delegate's (with `delegation`), or any
   * other key (an open request: the slot's rule decides; the verifiers meter this signer's quota).
   */
  signer: TypedDataSigner
  /** Session mode (KEM decrypt only): also open a session grant for this fresh session key. */
  sessionGrant?: SessionGrantRequestWire
  /** Optional creator-signed delegation authorizing the signing wallet. */
  delegation?: PresentationDelegation
}

/** Opened wallet session with its signed operation and expected request-binding hash. */
export interface OpenedVerifierAgentSession extends CreateSessionResult {
  /** Signed operation details presented for authorization. */
  operation: PresentationOperation
  /** The binding hash the token will carry - compare with the token's `request_hash`. */
  requestHash: Uint8Array
  /** Verifier-agent HTTP base URL for the selected network. */
  verifierAgentUrl: string
}

/**
 * Sign the operation and open a session; hand `qrPayload` to the wallet.
 *
 * @param opts - Operation details, signing wallet and verifier-agent endpoint.
 */
export async function openVerifierAgentSession(opts: OpenVerifierAgentSessionOpts): Promise<OpenedVerifierAgentSession> {
  const {typedData, operation, messageHex, payloadDigest} = presentationOperationTypedData(opts)
  const delegation = opts.delegation && structuredClone(opts.delegation), verifierAgentUrl = opts.verifierAgentUrl
  const slot = typeof opts.slotId === 'string' ? hexToBytes(opts.slotId) : opts.slotId
  const expectedRequestHash = requestHash(opts.chainId, slot, opts.action, payloadDigest)
  const operationSig = await opts.signer.signTypedData(typedData)
  const session = await createOid4vpSession(verifierAgentUrl, {operation, operationSig, delegation, messageHex, decryption:opts.decryption,
    ...(opts.sessionGrant ? {sessionGrant: structuredClone(opts.sessionGrant)} : {})})
  return {...session, operation, requestHash: expectedRequestHash, verifierAgentUrl}
}

/** Compound committee token with optional request preimage and verifier membership proofs. */
export interface VerifierAgentResult {
  /**
   * Sealed presentation ciphertext the token's `evidence_hash` binds, when the committee
   * sealed one: retain it and forward it unchanged to every keeper call (`evidenceCt`); a keeper
   * with `require_committee_evidence` refuses the token without it.
   */
  evidenceCt?: string
  /** Compound committee authorization token. */
  token: CompoundTokenWire
  /** Operation context used to derive the request-binding hash. */
  bindingPreimage?: Record<string, unknown>
  /**
   * Session mode: the grant the agent returned with the token (UNVERIFIED: hand it to
   * `acceptSessionGrant`), or the code saying why none came.
   */
  sessionGrant?: SessionStatusResult['sessionGrant']
  /**
   * The drawn verifiers' snapshot membership proofs the verifier-agent built at session creation -
   * hand them to every keeper call (`verifierProofs`): a keeper in snapshot-required mode
   * (`api.require_verifier_proofs`) refuses a committee request without them.
   */
  verifierProofs?: VerifierProof[]
}

/**
 * The verifier-agent's `verifier_proofs` DTO (`{verifier_index, operator, pubkey, proof}`) to the SDK shape.
 *
 * @param raw - Verifier-agent verifier_proofs response value.
 */
export function verifierAgentVerifierProofs(raw: unknown): VerifierProof[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: VerifierProof[] = []
  for (const p of raw) {
    if (!p || typeof p !== 'object') throw new Error('verifier_proofs: entry is not an object')
    const e = p as Record<string, unknown>
    const index = e.verifier_index
    if (typeof index !== 'number' || typeof e.operator !== 'string' || typeof e.pubkey !== 'string' || !Array.isArray(e.proof) || !e.proof.every(h => typeof h === 'string')) {
      throw new Error('verifier_proofs: entry is not {verifier_index, operator, pubkey, proof[]}')
    }
    out.push({verifierIndex: index, operator: e.operator, pubkey: e.pubkey, proof: e.proof as string[]})
  }
  return out
}

/**
 * Poll until the wallet has presented and the committee answered. Rejects with an
 * `VerifierAgentSessionError` whose `kind` the UI explains - `refused` (the verifier-agent's `error` names the
 * refusing side), `timeout`, `unavailable`, `protocol`, `cancelled` - and whose
 * `correlation` is the session id. A token that binds another request than this session
 * opened, or one whose proofs are malformed, is a `protocol` refusal: nothing is built on it.
 *
 * @param session - Opened session credentials and expected request-binding hash.
 * @param opts - Polling intervals, timeout, cancellation and progress callback.
 */
export async function awaitVerifierAgentResult(session: Pick<OpenedVerifierAgentSession, 'verifierAgentUrl' | 'sessionId' | 'pollSecret' | 'requestHash'>, opts: {intervalMs?: number; timeoutMs?: number} & WaitOpts = {}): Promise<VerifierAgentResult> {
  const {intervalMs, timeoutMs, ...wait} = opts
  const r = await waitForSession(session.verifierAgentUrl, session.sessionId, session.pollSecret, intervalMs, timeoutMs, wait)
  return verifierAgentResult(session, r)
}

/**
 * Validate request binding and proof encoding after either URL or registered-session polling.
 *
 * @param session - Session identifier and expected request-binding hash.
 * @param r - Completed session status to validate and decode.
 */
export function verifierAgentResult(session: Pick<OpenedVerifierAgentSession, 'sessionId' | 'requestHash'>, r: SessionStatusResult): VerifierAgentResult {
  if (r.status !== 'done' || !r.compoundToken) throw new VerifierAgentSessionError('refused', session.sessionId, `presentation ${r.status}: ${r.error ?? 'no token'}`)
  const token = assertCompoundTokenWire(r.compoundToken, session.sessionId) as unknown as CompoundTokenWire
  try { evidenceBody(token, r.evidenceCt) }
  catch { throw new VerifierAgentSessionError('protocol', session.sessionId, 'the token lacks its bound sealed evidence') }
  const rh = (token as unknown as {request_hash?: string}).request_hash
  if (!rh || rh.replace(/^0x/, '').toLowerCase() !== bytesToHex(session.requestHash).replace(/^0x/, '').toLowerCase()) {
    throw new VerifierAgentSessionError('protocol', session.sessionId, 'the token does not bind the request this session opened')
  }
  let verifierProofs: VerifierProof[] | undefined
  try {
    verifierProofs = verifierAgentVerifierProofs(r.verifierProofs)
  } catch (e) {
    throw new VerifierAgentSessionError('protocol', session.sessionId, e instanceof Error ? e.message : String(e))
  }
  return {token, bindingPreimage: r.bindingPreimage, verifierProofs, ...(r.evidenceCt !== undefined ? {evidenceCt: r.evidenceCt} : {}),
    ...(r.sessionGrant ? {sessionGrant: r.sessionGrant} : {})}
}
