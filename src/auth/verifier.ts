// Agnostic verifier-admin + JWT helpers.
//
// Pure HTTP/JSON against the keykeeper verifier and pure client-side JWT
// inspection. NOTHING here knows about any specific transport or product -
// a consumer brings a verifier URL and the relevant token(s).

import {httpError} from '../errors.js'

/** Verifier-issued bearer JWT with its holder identifier and expiry in Unix seconds. */
export interface IssuedToken {
  /** The signed JWT (EdDSA) to present to keykeeper-nodes as a Bearer token. */
  token: string
  /** Expiry, Unix seconds. */
  exp: number
  /** Subject / holder the token was minted for. */
  holder: string
}

function base(url: string): string {
  return url.replace(/\/$/, '')
}

async function postJson(url: string, body: unknown): Promise<unknown> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  })
  if (!res.ok) throw await httpError(res, url, `POST ${url}`)
  return res.json()
}

/**
 * Redeem an admin-issued, single-use credential/invite token for a JWT.
 * POST {verifier}/v1/credentials/redeem  {redemption_token, recipient_did}
 *
 * @param verifierUrl - Verifier HTTP base URL.
 * @param redemptionToken - Single-use credential redemption token.
 * @param recipientDid - DID of the recipient redeeming the token.
 */
export async function redeemCredential(
  verifierUrl: string,
  redemptionToken: string,
  recipientDid: string,
): Promise<IssuedToken> {
  const b = (await postJson(`${base(verifierUrl)}/v1/credentials/redeem`, {
    redemption_token: redemptionToken,
    recipient_did: recipientDid,
  })) as {jwt?: string; token?: string; exp: number; holder: string}
  const token = b.jwt ?? b.token
  if (!token) throw new Error('credentials/redeem: no token in response')
  return {token, exp: b.exp, holder: b.holder}
}

/** Single-use credential redemption token and its expiry in Unix seconds. */
export interface RedemptionGrant {
  /** Single-use token to exchange for a JWT via redeemCredential(). */
  redemptionToken: string
  /** Expiry of the redemption token, Unix seconds. */
  expiresAt: number
}

/**
 * Admin-mint a single-use credential (redemption token) for the given scopes.
 * Requires the verifier's admin secret. Pair with redeemCredential() to get a
 * JWT whose `sub` is the recipient DID you pass there.
 * POST {verifier}/v1/admin/credentials/issue  (header: X-Admin-Secret)
 *
 * @param verifierUrl - Verifier HTTP base URL.
 * @param adminSecret - Verifier administrative secret; keep it out of browser code and logs.
 * @param opts - Authorized scopes, optional slot bindings and lifetime.
 */
export async function issueAdminCredential(
  verifierUrl: string,
  adminSecret: string,
  opts: {scopes: string[]; slotIds?: string[]; ttlSecs?: number},
): Promise<RedemptionGrant> {
  const url = `${base(verifierUrl)}/v1/admin/credentials/issue`
  const res = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Admin-Secret': adminSecret},
    body: JSON.stringify({
      scopes: opts.scopes,
      slot_ids: opts.slotIds ?? [],
      ttl_secs: opts.ttlSecs ?? 600,
    }),
  })
  if (!res.ok) throw await httpError(res, url, 'admin/credentials/issue')
  const b = (await res.json()) as {redemption_token: string; expires_at: number}
  return {redemptionToken: b.redemption_token, expiresAt: b.expires_at}
}

/**
 * Submit an administrative request to revoke a holder DID's slot access.
 * Rotation is requested by default. A successful HTTP response confirms request
 * acceptance only; callers must confirm the new slot key and epoch before relying
 * on completed rotation. Resolve application handles to DIDs before calling.
 *
 * @param verifierUrl - Verifier HTTP base URL.
 * @param adminSecret - Verifier administrative secret.
 * @param opts - Slot, holder DID, optional rotation request and revocation reason.
 */
export async function revokeSlotUser(
  verifierUrl: string,
  adminSecret: string,
  opts: {slotId: string; did: string; rotate?: boolean; reason?: string},
): Promise<void> {
  if (!opts.did.startsWith('did:')) {
    throw new Error(`revokeSlotUser: expected a DID (got "${opts.did}") — the verifier blocklists by DID`)
  }
  const url = `${base(verifierUrl)}/v1/admin/slots/revoke-user`
  const res = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Admin-Secret': adminSecret},
    body: JSON.stringify({
      slot_id: opts.slotId,
      did: opts.did,
      rotate: opts.rotate ?? true,
      reason: opts.reason ?? 'revoked via SDK',
    }),
  })
  if (!res.ok) throw await httpError(res, url, 'admin/slots/revoke-user')
}

// client-side JWT inspection (no signature verification)

/** Decoded JWT claims for local inspection. Their presence does not establish signature validity. */
export interface JwtClaims {
  /** Unverified subject claim. */
  sub?: string
  /** Unverified issuer claim. */
  iss?: string
  /** Unverified audience claim. */
  aud?: string
  /** Unverified expiration time in Unix seconds. */
  exp?: number
  /** Unverified issue time in Unix seconds. */
  iat?: number
  /** Unverified scope claim. */
  scope?: string | string[]
  [k: string]: unknown
}

function b64urlDecode(s: string): string {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4))
  return atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad)
}

/**
 * Decode JWT claims WITHOUT verifying the signature (for expiry/UX only).
 *
 * @param jwt - Compact JWT to decode without signature verification.
 */
export function decodeJwtClaims(jwt: string): JwtClaims | null {
  const parts = jwt.split('.')
  if (parts.length !== 3) return null
  try {
    return JSON.parse(b64urlDecode(parts[1]!)) as JwtClaims
  } catch {
    return null
  }
}

/**
 * Expiry as epoch-ms, or null if absent/unparseable.
 *
 * @param jwt - Compact JWT whose expiration claim will be inspected without verification.
 */
export function jwtExpMs(jwt: string): number | null {
  const exp = decodeJwtClaims(jwt)?.exp
  return typeof exp === 'number' ? exp * 1000 : null
}

/**
 * True when the token is expired or within `skewMs` of expiring.
 *
 * @param jwt - Compact JWT to inspect without signature verification.
 * @param skewMs - Refresh lead time in milliseconds.
 */
export function isJwtExpiringSoon(jwt: string, skewMs = 30_000): boolean {
  const exp = jwtExpMs(jwt)
  if (exp === null) return false
  return Date.now() + skewMs >= exp
}
