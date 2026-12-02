// HTTP client for the keykeeper node API. Talks to nodes directly. A browser
// app needs the node's `api.cors_allowed_origins` to include its origin; there
// is no proxy in this package.

import {hexToBytes} from '../crypto/hex.js'
import {httpError, TasraError} from '../errors.js'

export interface MpkResponse {
  group_public_key: string
  epoch: number
}

/**
 * Fetch a slot's group public key and epoch from a keeper. Reject a reply without a ready key.
 *
 * @param nodeUrl - Keeper HTTP base URL from the downloaded network manifest or authenticated registry.
 * @param slotHex - 32-byte slot identifier, with or without the 0x prefix.
 */
export async function fetchMpk(
  nodeUrl: string,
  slotHex: string,
): Promise<{mpkBytes: Uint8Array; epoch: number}> {
  const clean = slotHex.startsWith('0x') ? slotHex : `0x${slotHex}`
  const res = await fetch(`${nodeUrl.replace(/\/$/, '')}/v1/keys/${clean}/public`)
  // The error has to carry enough to debug: which slot, which node, and what the
  // node actually said.
  if (!res.ok) {
    throw await httpError(res, nodeUrl, `fetchMpk(${clean.slice(0, 10)}…)`)
  }
  const body = (await res.json()) as MpkResponse
  if (!body.group_public_key) {
    // A known-but-unkeyed slot answers 200 with an empty key - DKG has not
    // finished yet. Transient, unlike a 404.
    throw new TasraError(
      `fetchMpk: ${nodeUrl} served slot ${clean.slice(0, 10)}… with no group_public_key ` +
        `(DKG has not completed for this slot yet)`,
      {retryable: true},
    )
  }
  return {mpkBytes: hexToBytes(body.group_public_key), epoch: body.epoch ?? 0}
}

// There is no `triggerDkg` here, and no keeper endpoint that creates a slot: a
// slot created over HTTP would have no on-chain record - no creator, no
// contract-drawn committee, no `KeySlotCreated` - and a DCQL rule nothing could
// commitment-check.
//
// Create the slot ON CHAIN
// (`createTasraWriteClient(...).createSlot(...)`, or the operator CLI
// `tasra-cli slot create`); each drawn keeper then runs the ceremony itself
// from the event. Afterwards the clear-text rule must be provisioned to the
// committee WITH its salt.
