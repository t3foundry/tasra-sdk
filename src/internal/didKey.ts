// Shared offline checks for the public key a self-certifying DID (did:jwk, did:key) names.
import {ed25519} from '@noble/curves/ed25519'
import {p256} from '@noble/curves/p256'
import {b64url, b64urlDecode, type Jwk} from '../oid4vp/jose.js'

/**
 * Refuse a JWK that is not a canonical, valid Ed25519 or P-256 public key. A small-order or
 * mixed-order Ed25519 point and an off-curve P-256 point are refused.
 * @param key Public JWK decoded from a DID.
 */
export function validatePublicKey(key: Jwk): void {
  function coordinate(encoded: string) {
    if (typeof encoded !== 'string') throw new Error('Invalid credential public key')
    const bytes = b64urlDecode(encoded)
    if (bytes.length !== 32 || b64url(bytes) !== encoded) throw new Error('Invalid credential public key coordinate')
    return bytes
  }
  if (key.kty === 'OKP' && key.crv === 'Ed25519') {
    const point = ed25519.ExtendedPoint.fromHex(coordinate(key.x))
    if (point.isSmallOrder() || !point.isTorsionFree()) throw new Error('Invalid Ed25519 credential public key')
  } else if (key.kty === 'EC' && key.crv === 'P-256') {
    p256.ProjectivePoint.fromHex(new Uint8Array([4, ...coordinate(key.x), ...coordinate(key.y)]))
  } else throw new Error('Unsupported credential public key curve')
}
