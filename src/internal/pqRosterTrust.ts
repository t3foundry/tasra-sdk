import {pqRosterCommitment, type PqRoster} from '../crypto/pq-data.js'
import {bytesToHex} from '../crypto/hex.js'
declare const authenticated: unique symbol
/** A recently chain-authenticated roster; mutation or expiry invalidates it. */
export type AuthenticatedPqRoster = PqRoster & {
  /** Opaque discovery authority; checked at runtime against the recorded commitment. */
  readonly [authenticated]: true
}
const verified = new WeakMap<object, {commitment: string; expiresAt: number}>()
// Internal trust boundary. Only chain discovery calls this in shipped flows.
export function markAuthenticatedRoster(roster: PqRoster, expiresAt = Date.now() + 300_000): AuthenticatedPqRoster {
  verified.set(roster, {commitment: bytesToHex(pqRosterCommitment(roster)), expiresAt})
  return roster as AuthenticatedPqRoster
}
export function requireAuthenticatedRoster(roster: PqRoster): asserts roster is AuthenticatedPqRoster {
  const record = verified.get(roster)
  if (!record || record.expiresAt < Date.now() || record.commitment !== bytesToHex(pqRosterCommitment(roster))) throw new Error('PQ roster must come from recent authenticated chain discovery and remain unchanged')
}
