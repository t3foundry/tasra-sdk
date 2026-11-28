import type {Hex} from 'viem'
import {openRegisteredVerifierAgentSession, awaitRegisteredVerifierAgentResult, openRegisteredOauthSession, assertAnchoredOauthSession, submitRegisteredOauthResponse,
  type RegisteredVerifierAgentOauthSession, type RegisteredVerifierAgentSession} from '../chain/registeredOperation.js'
import {createRegisteredAgentClient} from '../chain/registeredAgent.js'
import type {SlotDrawTrust} from '../chain/sessionDraw.js'
import {requestHash} from '../oid4vp/binding.js'
import {presentationOperationTypedData, type TypedDataSigner} from '../oid4vp/verifier-agent.js'
import {bytesToHex, hexToBytes} from '../crypto/hex.js'
import {TasraError} from '../errors.js'
import type {DpopSigner} from '../auth/dpop.js'
import type {PresentationDelegation, SessionPhase, SessionStatusResult} from '../verifier-agent/index.js'
import type {OperationAuthorizer} from './client.js'

/** What an OAuth session asks the application's identity provider client for, after the session was checked. */
export interface OauthCredentialRequest {
  /** The audience the access token must carry (`aud`): `{agent origin}/authz/{chainId}`. */
  platformAudience: string
  /** The URL the DPoP proof is signed over (`htu`): this session's OAuth response route. */
  dpopHtu: string
  /** The DPoP nonce the proof will carry, derived locally for this session and its session key. */
  nonce: string
}

/** A DPoP-bound access token and the signer over the key it is bound to. */
export interface OauthCredential {
  /** Access token from the application's identity provider, bound to `signer`'s key (`cnf.jkt`). */
  accessToken: string
  /** DPoP signer over the token's key (`createDpopKey().signer`, `auth0DpopSigner`, ...). */
  signer: DpopSigner
}


/**
 * Request-bound authorization through an independently approved registered agent.
 * `present` displays a QR/deep link or runs the application's credential wallet.
 * It never changes the selected provider or transfers a presentation to a fallback.
 * @param config Approved agent client, operation signer, wallet presentation callback and polling controls.
 */
export function registeredWalletAuthorization(config: {
  client: Pick<ReturnType<typeof createRegisteredAgentClient>, 'createSession'>
  signer: TypedDataSigner
  delegation?: PresentationDelegation
  present: (session: RegisteredVerifierAgentSession, signal?: AbortSignal) => Promise<void>
  onPhase?: (phase: SessionPhase) => void
  timeoutMs?: number
}): OperationAuthorizer {
  const {client, signer, delegation, present, onPhase, timeoutMs} = config
  return async request => {
    const session = await openRegisteredVerifierAgentSession(client, {...request, signer, delegation})
    request.signal?.throwIfAborted()
    await present(session, request.signal)
    request.signal?.throwIfAborted()
    const result = await awaitRegisteredVerifierAgentResult(session, {signal: request.signal, onPhase, timeoutMs})
    if (!result.verifierProofs?.length) throw new Error('Authorization did not include verifier membership proofs')
    return {token: result.token, verifierProofs: result.verifierProofs, ...(result.evidenceCt !== undefined ? {evidenceCt: result.evidenceCt} : {})}
  }
}

/**
 * The checked OAuth presentation step, shared by {@link registeredOauthAuthorization} and
 * `openOauthDecryptSession`: open the `oauth` session, check it against the chain-anchored draw
 * and the locally derived nonce (`assertAnchoredOauthSession`), and only then ask `credential` for
 * a token and deliver it with that nonce pinned. Returns the session to poll for the result.
 * @internal
 */
export async function presentRegisteredOauth(step: {
  client: Pick<ReturnType<typeof createRegisteredAgentClient>, 'createOauthSession'>
  opening: Parameters<typeof openRegisteredOauthSession>[1]
  credential: (request: OauthCredentialRequest, signal?: AbortSignal) => Promise<OauthCredential>
  /** The operation slot's draw at the epoch the session's binding preimage names, as the chain gives it. */
  drawAt: (status: SessionStatusResult, signal?: AbortSignal) => Promise<SlotDrawTrust>
  fetchFor: (session: RegisteredVerifierAgentOauthSession) => typeof fetch
  signal?: AbortSignal
}): Promise<RegisteredVerifierAgentOauthSession> {
  const {signal} = step
  const session = await openRegisteredOauthSession(step.client, step.opening)
  signal?.throwIfAborted()
  const status = await session.poll(signal)
  const nonce = assertAnchoredOauthSession(session, status, await step.drawAt(status, signal))
  signal?.throwIfAborted()
  const credential = await step.credential({platformAudience: session.platformAudience, dpopHtu: session.dpopHtu, nonce}, signal)
  signal?.throwIfAborted()
  if (!credential || typeof credential.accessToken !== 'string' || !credential.accessToken || typeof credential.signer?.proof !== 'function') {
    throw new TasraError('The credential source returned no access token and DPoP signer')
  }
  await submitRegisteredOauthResponse(session, {nonce, accessToken: credential.accessToken, signer: credential.signer, fetchImpl: step.fetchFor(session), ...(signal ? {signal} : {})})
  return session
}

/**
 * Request-bound authorization with an OAuth access token from the application's own identity
 * provider (DPoP-bound), through an independently approved registered agent: the OAuth
 * counterpart of {@link registeredWalletAuthorization}, for one operation.
 *
 * The agent chooses the session's random and reports its draw, and the verifiers bind the token to
 * the nonce derived from the request the agent forwards. So before `credential` is called, and
 * before any token or DPoP proof leaves the client, the session is checked: the agent's reply names
 * the approved endpoint's DPoP target and audience; the session's binding preimage names exactly
 * this operation; its draw is the slot's draw as `drawReader` reads it from the chain, with every
 * drawn member authenticated; and the nonce the proof will carry is derived locally from that draw
 * and this operation's request hash. The proof carries only that nonce; an agent that challenges
 * for another one is refused. An agent therefore cannot steer the token to another operation.
 *
 * @param config Approved agent client, operation signer, the slot draw reader, the credential source and polling controls.
 */
export function registeredOauthAuthorization(config: {
  /** Approved registered agent client (`createRegisteredAgentClient`). */
  client: Pick<ReturnType<typeof createRegisteredAgentClient>, 'createOauthSession'>
  /** The key that signs the operation request (the slot's rule decides whether it may). */
  signer: TypedDataSigner
  /** A creator-signed delegation for `signer`, when it has one. */
  delegation?: PresentationDelegation
  /** A slot's verifier draw as anchored on chain, with authenticated members (`createSlotDrawReader`). */
  drawReader: (slot: Hex, epoch: bigint, signal?: AbortSignal) => Promise<SlotDrawTrust>
  /** Return a CURRENT DPoP-bound access token for `platformAudience` and its signer; called once per operation, after the checks. */
  credential: (request: OauthCredentialRequest, signal?: AbortSignal) => Promise<OauthCredential>
  /** HTTP implementation for the token delivery (default global fetch); called with redirects refused and no cookies. */
  oauthFetch?: (session: RegisteredVerifierAgentOauthSession) => typeof fetch
  /** Called with the operation's request hash before the operation is signed (e.g. to journal it). */
  onRequestId?: (requestHash: Hex) => void | Promise<void>
  /** Called on every poll with the phase the UI may show. */
  onPhase?: (phase: SessionPhase) => void
  /** How long to wait for the committee, ms (default 300000). */
  timeoutMs?: number
}): OperationAuthorizer {
  const {client, signer, delegation, drawReader, credential, oauthFetch, onRequestId, onPhase, timeoutMs} = config
  if (typeof drawReader !== 'function' || typeof credential !== 'function') throw new TasraError('OAuth authorization needs a slot draw reader and a credential source')
  return async request => {
    const prepared = presentationOperationTypedData(request)
    const slot = (typeof request.slotId === 'string' ? request.slotId.toLowerCase() : bytesToHex(request.slotId)) as Hex
    if (onRequestId) await onRequestId(bytesToHex(requestHash(prepared.operation.chain_id, hexToBytes(slot), request.action, prepared.payloadDigest)) as Hex)
    request.signal?.throwIfAborted()
    const session = await presentRegisteredOauth({client, opening: {...request, signer, ...(delegation ? {delegation} : {})}, credential,
      drawAt: (status, signal) => {
        const epoch = status.bindingPreimage?.epoch
        if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0) throw new TasraError('The session reports no verifier draw to check it against')
        return drawReader(slot, BigInt(epoch), signal)
      },
      fetchFor: s => oauthFetch?.(s) ?? fetch, ...(request.signal ? {signal: request.signal} : {})})
    request.signal?.throwIfAborted()
    const result = await awaitRegisteredVerifierAgentResult(session, {signal: request.signal, onPhase, timeoutMs})
    if (!result.verifierProofs?.length) throw new Error('Authorization did not include verifier membership proofs')
    return {token: result.token, verifierProofs: result.verifierProofs, ...(result.evidenceCt !== undefined ? {evidenceCt: result.evidenceCt} : {})}
  }
}
