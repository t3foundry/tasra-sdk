# Advanced IBE: strict helpers, pinned shares and the CLI

Read this only when the main skill sends you here. The slot handle
(`tasra.slots.bls(slotId)`) is the default path. It reads the slot, keepers and
group key from the chain for you.

## Strict committee helpers

`extractIdentityStrict` and `decryptIdentityStrict` (`@t3foundry/tasra-sdk/committee`)
are what the handle calls. Call them directly only when you already hold, from an
independent source, the inputs they cannot authenticate:

- `groupPublicKey`: the 96-byte G2 key anchored on chain for this slot and `epoch`;
- `threshold`, `slotId` and `chainId`;
- `keepers`: every assigned operator with its URL, and its Ed25519 `publicKey` when
  `requireReceipts` is set. Two URLs for one operator, or one URL for two operators,
  are refused;
- `committeeToken`, `verifierProofs` and `recipient`: from the same authorization that
  bound this identity and recipient.

`shareTrust: 'pinned-shares'` also needs each keeper's `identifier` and
`verifyingShareG2` from a trusted source, such as a share certificate. A verifying
share that came back in the extraction reply is not such a source. Never fill these
fields from the response. `'anchored-group'` checks only the combined key against the
group key. That is the handle's mode.

All temporary partials are cleared, even when the call fails.
`decryptIdentityStrict` also clears the identity key. `extractIdentityStrict` returns
it, and the caller must clear it.

## Offline encryption with a known group key

```ts
import {ibeEncrypt, ibeDecryptWithKey, type IbeCiphertext} from '@t3foundry/tasra-sdk'

export function sealTo(groupKey: Uint8Array, identity: string, plaintext: Uint8Array): IbeCiphertext {
  return ibeEncrypt(groupKey, new TextEncoder().encode(identity), plaintext) // 96-byte anchored G2 key
}

export function openWith(identityKey: Uint8Array, identity: string, ciphertext: IbeCiphertext) {
  return ibeDecryptWithKey(identityKey, ciphertext, new TextEncoder().encode(identity))
}
```

Read the group key from the chain (`resolveSlotGroupKey` in `/chain`, mode `1`), not
from a keeper reply.

## Approvals from the CLI

The network's `tasra-cli dual-operation prepare|approve|assemble` produces the same
statement. Use `--operation ibe-extract`, which requires `--identity`. The approver
side refuses to sign unless `--expect-slot` and `--expect-payload-digest` match. Put
the **contents** of the assembled file in the SDK's `dualControl` option.
Preparation sends nothing and proves no current authorization. Keeper-side reads
remain authoritative.

Each credentialed approver's `dual-approve` grant covers
`SHA-256(prepared.message_hex)`, the statement bytes, not the extraction digest. The
verifier-agent reads the identity from those bytes and requires the token to attest
that same identity. Changing the delivery key does not add votes.
