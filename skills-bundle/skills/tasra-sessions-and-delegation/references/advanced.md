# Advanced: signing a delegation and the lower-level session pieces

Read this only when the main skill sends you here. A delegation is optional. An
application that does not need the creator's quota or recognition can sign its
operations with its own key as an open request.

## Sign a presentation delegation (creator side)

The SDK exports the `PresentationDelegation` wire type and the shared domain constants.
The struct below is the network's `PresentationDelegation` (`keykeeper-eth`
`presentation_auth.rs`): domain `Keykeeper Presentation` version `1`, bound to the chain
and the KeyRegistry, with this exact field order. The network refuses an `exp` in the past
or more than 30 days ahead, and accepts 1–64 slots and 1–8 actions. Still test it against
your deployment with a harmless operation before relying on it.

```ts
import {privateKeyToAccount} from 'viem/accounts'
import {PRESENTATION_EIP712_NAME, PRESENTATION_EIP712_VERSION, type PresentationDelegation} from '@t3foundry/tasra-sdk/oid4vp'

const PRESENTATION_DELEGATION_TYPES = {
  PresentationDelegation: [
    {name: 'chainId', type: 'uint256'},
    {name: 'slotIds', type: 'bytes32[]'},
    {name: 'delegate', type: 'address'},
    {name: 'actions', type: 'string[]'},
    {name: 'exp', type: 'uint256'},
    {name: 'nonce', type: 'uint256'},
  ],
} as const

export async function signDelegation(creatorKey: `0x${string}`, input: {chainId: number; keyRegistry: `0x${string}`;
  slotIds: `0x${string}`[]; delegate: `0x${string}`; actions: string[]; ttlSecs: number; nonce: number}): Promise<PresentationDelegation> {
  const creator = privateKeyToAccount(creatorKey) // keep this on the creator's backend, never in a browser
  const exp = Math.floor(Date.now() / 1000) + input.ttlSecs // the network caps exp at 30 days ahead by default
  const signature = await creator.signTypedData({
    domain: {name: PRESENTATION_EIP712_NAME, version: PRESENTATION_EIP712_VERSION, chainId: input.chainId, verifyingContract: input.keyRegistry},
    types: PRESENTATION_DELEGATION_TYPES,
    primaryType: 'PresentationDelegation',
    message: {chainId: BigInt(input.chainId), slotIds: input.slotIds, delegate: input.delegate, actions: input.actions,
      exp: BigInt(exp), nonce: BigInt(input.nonce)},
  })
  return {chain_id: input.chainId, slot_ids: input.slotIds, delegate: input.delegate, actions: input.actions, exp, nonce: input.nonce, signature}
}
```

Install `viem` as a direct dependency if your application imports it. Use a new
`nonce` when you rotate a delegation. Name only the actions the delegate needs, for
example `['decrypt']` for decrypt sessions. A contract creator signs through its own
governance-approved signer, and the network checks that signature with ERC-1271.

## Hand the delegate its key and delegation

The delegate signs operations with an ordinary `TypedDataSigner` (for example a viem
`LocalAccount`), and every opener takes the delegation beside it:

- `openDecryptSession` / `openOauthDecryptSession`: `{signer, delegation}` in the config.
- `registeredWalletAuthorization({client, signer, delegation, present})` and
  `registeredOauthAuthorization`: one operation each.
- `tasra.credentials.authorize({verifierAgentUrl, signer, delegation, identity, credentials})`.

The SDK does not check the delegation locally. The drawn verifiers do. A malformed or
out-of-scope delegation therefore shows up as a refusal from the agent, not a local
exception.

## Relay sponsorship: `intent.delegation`

User-class gas sponsorship (`docs/chain.md`) is a different case. The relayer returns
an intent whose `delegation` authorizes the **sponsor** for the `relay` action. The SDK
checks the intent's chain, slot, delegation scope and signature lengths. Create the
agent session with that intent's `operation`, `operation_sig`, `delegation` and
`message_hex`, unchanged. Do not sign a replacement operation. Relayer sponsorship
intents stay creator-only.

## Driving the session steps yourself

`openDecryptSession` is assembled from exported pieces: `createSessionKey`,
`sessionGrantCreateFragment`, `acceptSessionGrant`, `GrantedSession`
(`start`, `refresh`, `revoke`, `stop`), `decryptInSession` and `decryptBatchInSession`
from `/app`. From `/chain` you also get `createSlotDrawReader`, `readSlotVerifierDraw`,
`readSlotSharing`, `readCurrentBeaconEpoch` and `readBeaconDrawState`. Use them only
when the one-call opener cannot fit your transport or storage. Each piece checks only
its own step, so a step you skip is a check you skip.

`openDecryptSession` accepts `ruleHash(slot)` when the application holds the rule. A
grant naming another rule for that slot is then refused before use. Without it, the
rule hash is taken from what the drawn quorum signed.
