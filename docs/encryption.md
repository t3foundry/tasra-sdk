# Encrypt data and authorize decryption

Use a **non-exportable BLS slot** when credential holders should decrypt data
without receiving the master key. A slot is the network-managed key plus its access rule.

## Start with a new application

Follow [Build encrypted notes](encrypted-notes.md) for exact installation and run
commands. It creates a fresh issuer, Alice and Bob, then a BLS slot from the public
manifest. The only application runtime dependency is `@t3foundry/tasra-sdk`.

1. Connect with `new TasraClient({manifest, wallet, store})`.
2. Issue a holder-bound credential with `tasra.credentials.issue` and define the
   issuer-rooted document scope with `tasra.credentials.policy`.
3. Call `tasra.slots.create({name, mode: 'bls', policy, threshold, verifiers})`.
4. Encrypt: `slot.encrypt(aad, dataKey)` wraps a data key with BLS KEM, or
   `slot.encryptForIdentity(identity, bytes)` uses identity-based encryption. Decrypt with
   `slot.decrypt` or `slot.decryptForIdentity`, passing a client recipient, the slot's
   authenticated verifying shares and `tasra.credentials.authorize(...)`.
5. Verify the plaintext, actual server refusal for Bob, and ciphertext tampering.

Creation, rule commitment/delivery, key readiness and verifier setup are SDK
operations. Keep the private store and original intent when resuming; reconcile
unknown transaction outcomes before another submission.

## Decrypt many messages in one session

One credential presentation can authorize many KEM decryptions. `openDecryptSession` asks the
wallet once, receives a short-lived **session grant** signed by the slot's drawn verifiers, and
then decrypts any number of messages of the granted slots with no further wallet step. Each
keeper request is authorized by the grant and a proof from a session key that never leaves the
client. Nothing is paid: the keepers meter the work against the slot's balance, which its owner
funds ([funding](funding.md)).

```ts
import {createTasra, openDecryptSession} from '@t3foundry/tasra-sdk/app'
import {createFileStore} from '@t3foundry/tasra-sdk/app/node'
import {createNodeAgentTransport} from '@t3foundry/tasra-sdk/chain/node'

const app = createTasra({deployment})
const session = await openDecryptSession({
  app,
  agent: {profile, transport: createNodeAgentTransport()}, // an independently approved verifier-agent
  store: createFileStore('.tasra/sessions'),
  signer,                      // any EVM key of the application: it signs the operation request
  present: async opened => showQr(opened.qrPayload), // the wallet step
}, {
  slots: [slotId],
  first: {slot: slotId, ciphertext: messages[0].ciphertext, identity: messages[0].identity},
})

const plaintext = await session.decrypt(slotId, messages[0])
const results = await session.decryptMany(slotId, messages) // 64 per keeper request, one result each
await session.revoke()
```

What the application supplies, and what it does not:

- **The slot IDs** (1 to 16 KEM slots) and **the first message**: a session opens from a KEM
  decrypt presentation of one real ciphertext.
- **A signing key of its own.** Any key may sign the operation request: the slot's creator, a
  delegate the creator signed for (`delegation`), or an unrelated key. The slot's rule decides
  whether the presented credential is admitted, and the verifiers count the request against that
  signer's quota.
- **The wallet step** (`present`) and a durable private store (`createFileStore`,
  `createIndexedDbStore` from `/app/browser`, or `createMemoryStore` for tests).
- **No rule, no rule salt, no TSRA** and nothing else the slot owner holds. An application that
  does hold the rule may pass `ruleHash(slot)` so a grant naming another rule is refused locally.

Before the grant is used, the SDK verifies it against the request (slots, lifetimes, this session
key) and against each slot's verifier draw as anchored on chain: the beacon seed, the
verifier-set snapshot root and the slot's committee policy are read from the chain, and the
verifier keys come from a snapshot artifact served by an accountant and checked leaf by leaf
against that root (`snapshotHosts`, by default the registered accountants).

The session refreshes its grant in the background before it expires and whenever the beacon
moves to a new epoch. Lifetimes are requested with `accessTtlSecs`, `idleTimeoutSecs` and
`absoluteTtlSecs`; the platform clamps them (45 s per grant, 30 minutes idle, 12 hours in all).

| Failure | Meaning | What to do |
|---|---|---|
| `SessionGrantUnavailableError` `session_unavailable` | The presentation completed but the verifiers issue no session grants. | Use single operations (`slot.decrypt`). |
| `SessionGrantUnavailableError` `session_context_changed` | The beacon ticked before the wallet answered. | Open the session again. |
| `SessionMessageError` with `slotBalance` | A keeper answered HTTP 402: the slot's balance does not cover its unsettled metered work. | The slot's owner funds the slot; then decrypt again. |
| `SessionEndedError` | Idle or absolute expiry, a revocation, a definite refusal, or the grant fell two epochs behind. | Open a new session, or set `presentAgainOnEnd` to ask the wallet again automatically. |
| `SessionMessageError` | The keepers refused this message (`code` names the first refusal). | Treat like a refused single decrypt; other messages are unaffected. |
| `SessionGrantError` | The grant failed verification (wrong chain, key, slot, seed, signatures or quorum). | Do not use the grant; report the agent. |

### Sessions for users who sign in with OAuth

When the application's users sign in with their own identity provider (for example Keycloak) and
the slot's rule is an OAuth rule (`oauth+access-token+dpop`), open the session with
`openOauthDecryptSession` instead. It takes the same request and returns the same session; the
wallet step is replaced by `credential`, which returns a DPoP-bound access token and its signer.

```ts
import {createTasra, openOauthDecryptSession} from '@t3foundry/tasra-sdk/app'

const session = await openOauthDecryptSession({
  app,
  agent: {profile, transport: createNodeAgentTransport()},
  store: createFileStore('.tasra/sessions'),
  signer,
  // Called once per opening, after the SDK has checked the session. Return a current token.
  credential: async ({platformAudience}) => {
    const accessToken = await idp.currentAccessToken({audience: platformAudience}) // your IdP client
    return {accessToken, signer: dpopKey.signer} // dpopKey: the key the token is bound to (createDpopKey)
  },
}, {
  slots: [roomSlot],
  first: {slot: roomSlot, ciphertext: messages[0].ciphertext, identity: messages[0].identity},
  presentAgainOnEnd: true, // ask `credential` for a fresh token when the session ends
})
```

Before `credential` is called, and before any token or DPoP proof is sent, the SDK checks the
session: the agent must name this deployment's audience and the session's own response URL, echo
the requested grant parameters, report the slot's verifier draw exactly as the chain gives it,
and answer the DPoP nonce the SDK derives itself for this session key. The proof carries only that
nonce; an agent that asks for a different one is refused.

The verifiers cap the grant and every refresh at the access token's expiry (`exp`). A refresh
does not carry a new token, so a session cannot outlive the token it was opened with. When the
token expires the session ends; with `presentAgainOnEnd` the next message asks `credential` for a
fresh token and opens a new session. Do not cache tokens across calls to `credential`.

`oauthFetch(session)` sets the HTTP implementation for the one request that delivers the token
(default: `fetchImpl`, else global fetch); it is called with redirects refused and no cookies.

The pieces are also exported for applications that drive the steps themselves:
`createSessionKey`, `sessionGrantCreateFragment`, `acceptSessionGrant`, `GrantedSession`
(`start`, `refresh`, `revoke`, `stop`), `decryptInSession` and `decryptBatchInSession` from
`/app`; `createSlotDrawReader`, `readSlotVerifierDraw`, `readSlotSharing`,
`readCurrentBeaconEpoch` and `readBeaconDrawState` from `/chain`. `createNodeAgentTransport`
(`/chain/node`) and `createBrowserAgentTransport` (`/app/browser`) carry discovery, session
creation and polling, and the session's refresh and revoke on one guarded transport.

## Advanced existing committee integrations

The remaining sections describe the lower-level committee/session path for
applications that already supply credentials and slots. Use it only when its
protocol matches your deployment; it is not the setup for the new tutorial.

### Before you start


Download and checksum-verify the selected manifest from
[tasra-releases](https://github.com/t3foundry/tasra-releases). Confirm that the
deployment supports the chosen authorization and decryption routes, then prepare:

| Input | Where it comes from |
|---|---|
| Deployment manifest, trusted checksum, RPC | The downloaded release manifest and its trusted pointer. |
| BLS slot ID | [Create and provision a slot](prerequisites.md#operator-setup), or use one supplied by the fleet owner. |
| Credential issued to your holder DID | An issuer accepted by the slot's credential rule. Creating a holder key does not issue a credential. |
| Holder signing key and verifier audience | Your wallet/key store and the deployment's verifier configuration. |
| Metering balance and verifier-set snapshot | The slot's funding and the deployment's active verifier set. |

Use [the configuration table](prerequisites.md#application-configuration) to set the
`KK_*` inputs for the shipped Node example. If the fleet uses a private CA, configure
`NODE_EXTRA_CA_CERTS` with its public CA file before starting Node.

The direct committee example requires a fleet that accepts compound tokens without
request binding. For a fleet enforcing request binding, use the
[verifier-agent presentation flow](api.md#t3foundrytasra-sdkoid4vp--credential-wallets-against-the-verifier-agent).

### Run the complete example

From your application directory, after installing the compatible SDK and `tsx` as developer tooling:

```sh
npx tsx node_modules/@t3foundry/tasra-sdk/examples/getting-started.ts
```

Expected result:

```text
Threshold decrypt succeeded; the master key was not exported.
```

Read [the application](../examples/getting-started.ts) and its
[configuration helpers](../examples/live-config.ts). Both ship in the npm package.
The helpers load your files, verify the deployment, discover keepers, and create
a fresh holder proof for each verifier. They do not start services or issue credentials.

### Understand the two operations

`createCommitteeSlotClient` is the application client for this flow:

| Operation | Behavior |
|---|---|
| `client.encrypt(slotId, plaintext, {identity})` | Reads the slot's public key and encrypts locally. Returns serialized envelope bytes. |
| `client.decrypt(slotId, request)` | Obtains authorization, requests threshold decryption from keepers, and returns plaintext bytes. |

Decode the encrypted envelope with `fromBytes` to obtain `ciphertext`, `identity`,
and `epoch`. Decryption also needs the keeper IDs and peer records discovered from
the slot. The complete example supplies these rather than assuming a fixed committee.

To verify access control, repeat with a holder whose credential does not satisfy
the rule. Record the authorization denial separately from connectivity failures.
If testing revocation, wait for the deployment's documented propagation/token-expiry
window. Revocation cannot erase plaintext already received.

See [errors and retry decisions](errors.md) for failures, and
[Advanced clients and OAuth](api.md) for other custody and encryption APIs.

[Documentation index](README.md)

## Optional post-quantum stored records

The `pq-record-v1` profile adds hybrid ML-KEM-768/X25519 protection to a BLS
identity-encrypted record, up to 1 MiB. Both the classical contribution and an
independent threshold of PQ contributions are required to recover its data key.
The client creates and reconstructs the data key; keepers retain separate recipient
keys. This is not a PQ DKG or a replacement for existing BLS, FROST or ECDSA slots.
The current profile protects recorded ciphertext against later quantum attacks;
identity registration and release authorization still use classical signatures.
`required` PQ release authorization is unavailable and is refused, without fallback.

The shipped writer uses the authenticated full committee and its slot threshold.
A custom writer can choose a smaller roster or threshold; keepers authenticate their
own encrypted contributions and do not enforce that choice. Before accepting a record,
readers should inspect its stored roster and enforce the application's approved
minimum threshold and membership policy. The threshold is chosen at writing time;
it is not a keeper-certified property of an arbitrary record.

Use the lower-level functions for applications that already perform bound committee
authorization. They are additive; existing encryption APIs retain their formats.

1. First call `checkPqDataCompatibility(chain, approvedAgentUrl)` from `/chain`
   to check the agent and all active verifiers. Call `readPqDataRecipients(chain, slotId)`.
   It authenticates every
   assigned keeper through the chain registry, verifies its signed current PQ key,
   and returns the roster, master public key and original key metadata. Discovery
   must succeed for all assigned keepers. Use HTTPS with the deployment's trusted CA.
2. Call `sealPostQuantumRecord(recipients, identity, plaintext)` from the main entry
   point. Persist the **entire returned `PostQuantumRecord`**, including `roster`
   and `keys`, atomically with the application's document metadata. A discovered
   roster expires at the earliest attestation's five-minute lifetime; rediscover
   before a long batch or after an expiry refusal.
3. For each read, create a fresh `createPostQuantumDecryptionRecipient()` and call
   `postQuantumRecordBinding(record, recipient)` **before** obtaining authorization.
   Pass its `decryption` into the verifier-agent operation. The resulting compound
   token must authorize that exact header, identity, epoch and response recipient.
4. Use `inspectPostQuantumRecord(record)` and `readPqDataHeadroom(chain, roster,
   generations)` to resolve eligible original keys. Pass the original decoded header
   (`base64Decode(record.header)`), roster and returned recipient metadata in
   `collectSealedPartials`'s `pqData`, with the current sharing's URLs, threshold and
   authenticated verifying shares. Retain the grant's sealed evidence and proofs.
   Each successful result contains both `value` and `pqContribution`; an omitted PQ
   reply cannot satisfy the threshold.
5. Call `openPostQuantumRecord(record, verifyingG2Shares, classicalShares, pqShares)`.
   Classical inputs are `{identifier, value}`; PQ inputs are
   `{operator: identifier, bytes: pqContribution}`. Clear both sets of contributions
   and destroy the client recipient in `finally`, including on a failed open.

A record provides confidentiality and ciphertext integrity, **not sender identity**:
encryption to an identity is permissionless. Authenticate the application's stored
record and document association separately. Tampering with an unauthenticated key
generation can deny reads; replacing the whole record can substitute another valid
ciphertext. This format does not protect against a compromised application client.

### Retention, churn and rewrapping

A current keeper can release only a share addressed to a key it still retains.
Headroom is the number of available original recipients minus the greater of the
original PQ threshold and the current BLS threshold. A newly joined keeper has no
share in an old record. Headroom is an observation, not a future retention promise;
when the classical quorum itself is unavailable discovery fails before a headroom
report can be made.

Before headroom is exhausted, an authorized reader calls `rewrapPostQuantumRecord`
with freshly discovered recipients and the old record's contributions. It returns a
candidate with the same body, document context and authorization policy. Obtain a
**second authorized, metered release through the candidate's new recipients**, open
it successfully, then atomically replace the saved record. Keep the original until
that succeeds. A normal maintenance rewrap therefore requires two quorum releases.
It cannot repair data after too many original keys are lost or after canonical BLS
key rotation; membership resharing within the same key epoch is the supported case.

Unread records do not maintain themselves. A public headroom sweep only detects
risk. The application must arrange a credentialed reader before the recovery limit
is reached, or accept loss of cold data. A maintenance credential covering all such
identities is powerful access and must be designed as part of the application's
policy. No automatic maintenance principal or background rewrap service is created.

Rewrapping does not invalidate previously captured headers, cached data keys or
plaintext. Converting classical ciphertext to PQ protection needs a fresh data key
and full body reencryption; it cannot protect an old ciphertext already recorded.
Large streaming objects remain on the existing blob profile; splitting them into
independent records requires an application-authenticated manifest and ordering.

### Deployment and implementation limits

Upgrade verifier/agent services and keepers before enabling writers. Check the
agent and every eligible verifier with `checkPqDataCompatibility`, and keepers'
`/v1/info` for `pq_data_protection`. Missing
capabilities or unknown fields are compatibility failures, never permission to use
classical fallback. Clustered keeper workers do not yet support PQ data keys.

The Rust implementation pins AWS-LC and the SDK pins `@noble/post-quantum` 0.7.1.
The SDK dependency has not been independently audited. JavaScript does not guarantee
constant-time execution or complete erasure; clearing arrays cannot clear every
engine copy. The hybrid composition and sharing protocol require independent
cryptographic review. NIST algorithm standardization is not certification of this
implementation. This branch is not evidence that the whole platform, its DKG,
blockchain or authorization is quantum-resistant.

The PQ threshold is cumulative over the recipient keys' lifetimes. An attacker
who obtains enough original keeper decapsulation keys at different times can open
the PQ half of a captured header. BLS resharing does not refresh these independent
PQ recipient keys, and rotation or rewrapping cannot revoke a stolen key for an old
captured header. This profile does not provide proactive compromise recovery.
Protect backup copies and their sealing keys to the same standard as the live keys;
no automatic safe-retirement procedure for old PQ generations is implemented.

This protection covers record content and returned contributions. Access times,
identities, requesters and credential attributes are not PQ-protected: request and
presentation traffic still uses classical TLS and JWE. A recorded presentation may
therefore expose sensitive metadata to a future quantum adversary.
