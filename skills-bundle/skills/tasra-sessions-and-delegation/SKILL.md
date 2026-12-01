---
name: tasra-sessions-and-delegation
description: Decide which key opens a Tasra decrypt session and how that request is authorized. Use for openDecryptSession, open versus creator-delegated requests, sending a PresentationDelegation, per-signer quotas, and the phishing risk of open sessions.
compatibility: Requires @t3foundry/tasra-sdk to be installed (npm install @t3foundry/tasra-sdk)
metadata:
  package: "@t3foundry/tasra-skills"
  sources: "node_modules/@t3foundry/tasra-sdk/docs/encryption.md, node_modules/@t3foundry/tasra-sdk/dist/app/session-open.d.ts, node_modules/@t3foundry/tasra-sdk/dist/verifier-agent/index.d.ts, node_modules/@t3foundry/tasra-sdk/dist/oid4vp/verifier-agent.d.ts, node_modules/@t3foundry/tasra-sdk/dist/app/authorization.d.ts"
---

# Decrypt sessions: who may open one, and delegation

Every presentation session starts from an **operation request**: an EIP-712
`PresentationOperation` (chain, slot, action, payload digest, description, expiry)
signed by an EVM key of the application. **Any key may sign it.** The slot's
committed DCQL rule alone decides whether the holder's credential is admitted. The
signing key does not grant access. It fixes the operation tuple and names whose
quota pays for the request.

## Three kinds of request

| Who signs the operation | Sent with it | The network treats it as | Quota charged to |
|---|---|---|---|
| The slot's on-chain creator | nothing | authorized (creator) | the creator |
| A delegate key | a creator-signed `PresentationDelegation` naming that key | authorized (delegate) | the creator |
| Any other key | nothing | an **open request** | that signer |

- The quota is per charged address, not per slot. A per-slot cap could be used up by
  anyone, which would lock out the slot's real holders.
- A delegation you send **must verify**. If it does not, the request is refused. It is
  never treated as an open request instead. Do not attach a delegation "just in case".
- The rule is evaluated the same way for all three kinds. A creator signature does
  not get around the rule, and an open request is not refused for that reason alone.
- Only the creator may do creator actions: rule provisioning, slot lifecycle and the
  relayer's sponsorship intents. Signing a session request is not one of them.

Never ship the creator key to a browser so it can open sessions. The network now
accepts open requests because applications had done exactly that, which handed every
visitor the slot's admin key. Give the application its own key, such as a fresh
session key or a backend key.

## Open a session

`openDecryptSession` (`@t3foundry/tasra-sdk/app`) asks the wallet once. It then
decrypts any number of KEM messages of up to 16 slots without asking again:

```ts
import {createTasra, openDecryptSession, type TasraDeployment} from '@t3foundry/tasra-sdk/app'
import {createFileStore} from '@t3foundry/tasra-sdk/app/node'
import type {ApprovedAgentProfile} from '@t3foundry/tasra-sdk/chain'
import {createNodeAgentTransport} from '@t3foundry/tasra-sdk/chain/node'
import type {PresentationDelegation, TypedDataSigner} from '@t3foundry/tasra-sdk/oid4vp'
import type {Ciphertext} from '@t3foundry/tasra-sdk'

export async function readInbox(deployment: TasraDeployment, profile: ApprovedAgentProfile,
  signer: TypedDataSigner, slotId: `0x${string}`, messages: {ciphertext: Ciphertext; identity: Uint8Array}[],
  showQr: (qr: string) => Promise<void>, delegation?: PresentationDelegation) {
  const session = await openDecryptSession({
    app: createTasra({deployment}),
    agent: {profile, transport: createNodeAgentTransport()}, // an independently approved verifier-agent
    store: createFileStore('.tasra/sessions'),
    signer,                              // ANY key of the application
    ...(delegation ? {delegation} : {}), // only when the creator signed one for `signer`
    present: async opened => showQr(opened.qrPayload),
  }, {
    slots: [slotId],
    first: {slot: slotId, ...messages[0]!},
  })
  try {
    return await session.decryptMany(slotId, messages)
  } finally {
    await session.revoke()
  }
}
```

In a browser, use `createBrowserAgentTransport` from `/app/browser` and
`createIndexedDbStore` instead. The same `signer` and `delegation` fields exist on
`openOauthDecryptSession`, `registeredWalletAuthorization`,
`registeredOauthAuthorization` and `tasra.credentials.authorize`.

Before `present` runs, the SDK checks the session's signed Request Object against
the verifier draw anchored on chain. It also checks the returned grant against the
request, this session key and each slot's draw. Grant lifetimes are clamped by the
platform: 45 s per grant, 30 minutes idle and 12 hours in total.

**Sessions cover KEM decryption only.** A session grant opens only from a KEM
`decrypt` presentation, and it decrypts only KEM messages of the granted slots. IBE
extraction (`tasra-ibe-extraction`) and signing still need fresh authorization for
each operation.

## Delegation

Send a delegation when the slot's **creator** should be charged for, and recognized as
the source of, a request signed by another key. A typical case is a backend that holds
the creator key and authorizes browser keys. The delegation is the creator's EIP-712
signature over `{chainId, slotIds, delegate, actions, exp, nonce}`. It uses the
`Keykeeper Presentation` v1 domain with the KeyRegistry as `verifyingContract`, the
same domain as the operation. The SDK forwards it unchanged. Each drawn verifier then
checks that:

- the creator recovered from it is the slot's **current** on-chain creator. For a
  contract creator, the check uses ERC-1271;
- its `chainId` matches, it has not expired, and `exp` is no more than 30 days ahead
  (the network default);
- the operation's slot is in `slotIds` and its action is in `actions`. A session
  opens from `decrypt`;
- the key that signed the operation is `delegate`. Delegate keys are secp256k1 only.

The delegation's lifetime is its revocation. It ends early only if the slot's creator
is transferred, because the old creator's signature then no longer verifies. A leaked
delegation lets an attacker ask the slot's holders for consent until `exp`, charged to
the creator's quota. Keep delegations short and narrowly scoped. To sign one, read
[delegation signing and lower-level pieces](references/advanced.md).

## The phishing risk of open sessions (Risk 9)

Because anyone may open a session, anyone may ask a slot's holders to approve an
operation of their choosing. **The key that opened the session receives the token and
the result.** If the wallet cannot display the operation (`transaction_data`), the
holder cannot see what they are approving. The network's ADR-0069 records Fuji running
with `transaction_data` off. The network lists this as an open gap. The proposed fix
(ADR-0087) binds results to the presenter. For now:

- Tell holders to present only to QR codes or links that their own application
  displayed, and only right after an action they started. Show the operation's
  description in your own UI.
- Treat an unexpected presentation request as phishing, even when it carries the
  platform's real signature and your slot's real rule.
- OAuth sessions are narrower: the DPoP key ties the presenter to the client that
  opened the session.
- The rule itself is readable by anyone who opens a session for the slot. Do not put
  secrets in rule values. The rule's commitment salt stays with the operators.

## When something fails

| Symptom | Meaning |
|---|---|
| Refusal naming the delegation | The delegation was sent and failed a check above. Fix or remove it; it is never downgraded. |
| Quota refusal (the verifier answers HTTP 429) | The charged address (the creator, or the open signer) is over its sliding-window request quota. Wait. Do not rotate keys to get around it. |
| `SessionGrantUnavailableError` | The presentation completed without a grant. `session_context_changed` is retryable. |
| `SessionEndedError` | Idle or absolute expiry, revocation or a definite refusal. Open a new session. |

Refusals and retries are covered in `tasra-handle-errors`. Lower-level session pieces
are in [the advanced reference](references/advanced.md).
