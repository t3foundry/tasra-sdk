# `@t3foundry/tasra-sdk/chain` — on-chain + network-service

> The chain subpath: reads, writes, slot creation, discovery, and the slot-driven clients.

## User-class gas sponsorship

Configure registered relay writes with `sponsorship: {slotId, authorize}` when the
relayer's user-class policy requires a holder-bound voucher. Approve `slotId`
independently of the relayer. The SDK saves the signed forward request in the relay's
`store` (see [Name every relayed call](#name-every-relayed-call)) before asking the authenticated
relayer for `/v1/relay/voucher-intent`, then checks the intent's chain, slot, digest,
expiry and delegation scope. Your `authorize({attempt, intent, signal})` callback
completes the wallet flow through an independently approved verifier-agent and
returns `{compound_token, verifier_proofs}` in wire format, optionally with
`status_attestations` and `evidence_ct`. Do not include session metadata in this bundle.
Authenticate the agent and its Request Object before presenting credentials; the
agent must verify the sponsor's creator/delegate authority. Retain session recovery
under `attempt.id` and honor cancellation.

Create the agent session with the original `intent.operation`, `intent.operation_sig`,
`intent.delegation` and `intent.message_hex`; do not sign a replacement operation. Persist
the creation intent under `attempt.id` before its POST, then persist the returned session's
`recovery` checkpoint before wallet delivery. It contains the poll secret: keep it in
private durable application storage, never logs or public artifacts. After restart,
`agent.restoreSession(checkpoint, {signal})` checks the independently approved profile
and live registry, then polls only that original session. It performs no creation POST or
provider failover. Retain the original operation separately, derive its request hash, and
use `assertRegisteredWalletRequest` before presenting and immediately before submitting.
If creation was interrupted before its checkpoint was saved, retain that uncertain intent
and refuse automatic creation of another session.

The SDK checks the returned voucher's request binding and persists the voucher with
the original signature before submitting. The relayer independently verifies the
committee signatures, snapshot proofs, standing and revocation freshness. TASRA slot funding and AVAX gas
sponsorship remain separate balances. Busy retries and alternative providers receive
the same signed request and voucher. Restarting with a retained, unexpired voucher
does not sign a new request or open another wallet session. A consumed nonce with
an unresolvable execution outcome refuses replacement; investigate that original
request before creating another operation. Expired vouchers require explicit recovery
and are not silently renewed. Native wallet/fleet acceptance is required before rollout.

Download the selected manifest from
[tasra-releases](https://github.com/t3foundry/tasra-releases), verify its trusted
checksum, and derive the address book with `addressBookFromManifest`.

## Recover registered relay writes

### Name every relayed call

Two calls with the same target and calldata look the same, whether the second one is a
retry or a second top-up of the same amount. Only your application knows which. So every
relayed call carries a name that you choose, `operation`, and the relay configuration has a
`store` that keeps what became of it:

```ts
const writer = createTasraWriteClient({...deployment, wallet,
  relay: {forwarder, approvals, transport, session, store}})

// 'topup-4711' is the id of the row in your own database that asks for this top-up.
await writer.fundSlot(slotId, 100n, {operation: 'topup-4711'})
```

| You call | What happens |
|---|---|
| The same name again, with the same call | It is the same operation. It returns the result of the first one, or finishes it. It runs once, however often, whenever and from however many places in this process you call |
| A new name | It is a new operation, also when the call is the same |
| The same name with another target, amount, slot or method | `RelayOperationConflictError`. This call signs and sends nothing. The first call may have run or may still run: repeat that one, with its original arguments, before you do anything under a new name |
| No name, or no `store` | Refused. Nothing is signed or sent |

So one rule covers every failure. Whatever a relayed call threw, and also when your process
ended in the middle of it, make the same call again under the same name:

```ts
async function topUp(row: {id: string; slotId: Hex; amount: bigint}) {
  for (;;) {
    try { return await writer.fundSlot(row.slotId, row.amount, {operation: row.id}) }
    catch (error) {
      // It may have run, or another request of this account has to be decided first. Ask again.
      // Any other error is for you to look at; the call is still repeated under this same name.
      if (!(error instanceof RelayOutcomeUnknownError || error instanceof RelaySignerBusyError
        || error instanceof RelayRawOutcomeUnknownError)) throw error
      await new Promise(resolve => setTimeout(resolve, 5_000))
    }
  }
}
```

Two endings need more than another call:

- An outcome that stays unknown long after the request's deadline needs a person: see
  [How a stored attempt is decided](#how-a-stored-attempt-is-decided). Do not give such a call a
  new name.
- `SlotCommitmentExpiredError` ends a slot creation for good. Its deposit was paid, its reveal
  did not happen in time, and no slot can come from it any more. Create the slot under a new
  name; that pays a new deposit.

Choose the name before the first call, and store it with the work it names. A name is 1 to
128 printable ASCII characters without spaces, and belongs to one account on one chain. No
relayer receives it. What a name cannot do:

- A new name for each retry pays each time. Never generate the name inside the retry.
- An old name for a payment that really is new returns the old result and pays nothing.

The name covers every argument, also the smallest output that `redeemTsra` and `buyTsra` accept.
Store that minimum with the name and repeat it unchanged. If the price has moved, do not retry
with a fresh minimum: finish the first call with the old one, and start a new operation only when
that call has ended without effect.

`createSlot` and `createSlotCommitReveal` take the name in their arguments. They save the
`slotId`, `salt` and `ruleSalt` under it before anything is signed, so a retry continues the
same creation: there is no second deposit, and the secret `ruleSalt` is not lost. You need
not generate them. Every argument must be the same in every retry: another rule, policy,
authorization family, threshold or id under the name is refused.

```ts
const {slotId, ruleSalt} = await writer.createSlotCommitReveal({rule, k: 3, n: 5, mode: 'bls', operation: 'slot-order-88'})
```

A write client without a relay takes no name and refuses one: nothing records what a wallet
sends by itself. `createRegisteredRelaySubmitter(chain, config, wallet)` takes the same
`store`, and `submit(to, data, {operation, label, journal})` the same name. In the
application layer (`/app`) the name is the one you already give, and the records go to your
`ApplicationStore`.

### The store

```ts
const store: RelayStore = {
  load: async key => (await db.query('select record from relay_records where key = $1', [key])).rows[0]?.record,
  claim: async key => (await db.query(
    `insert into relay_records (key, record) values ($1, '{"claimed": true}') on conflict (key) do nothing`, [key])).rowCount === 1,
  save: async (key, record) => { await db.query(
    'insert into relay_records (key, record) values ($1, $2) on conflict (key) do update set record = excluded.record', [key, record]) },
}
```

`save` resolves only when the record is durable; `load` returns the last record saved under a
key, or nothing when there never was one. `claim` creates the record `{claimed: true}` in one
atomic step, only where no record is, and says whether it did.

**Never answer "nothing" for a record you could not read.** Let `load` throw when the database
does not answer, and read the copy that `save` writes to, not a replica or a cache that can be
behind or drop entries. A missing record means a new operation. Before the SDK signs for a name
that `load` returned nothing for, it claims the name: when the store answers that the key exists,
the call is refused with nothing signed, and the same call can be made again once the store reads
correctly. A `load` that returns an older record than the last one is not caught by this.

Records are JSON and belong to the SDK: keep them unchanged. Keep each one
for as long as its name may be used again, because a name without a record is a new
operation. They hold signed requests and the `ruleSalt` of a creation, so the store must be
as private as your other application secrets. The store also holds one small record for each
signed request that says which operation it belongs to, so that two equal payments are never
signed as one and the same request.

The SDK saves a signed request and reads it back before any endpoint receives it. A store
that does not return what it was given is refused there, with nothing sent. When the result
of a request that ran cannot be saved, the call still returns it, and the next call reads it
from the chain again.

Give all three functions a time limit of your own, such as a statement timeout. A `load` or
`claim` that does not answer ends the call at the relay limit. A `save` that does not answer makes the call fail at
that limit too, but the call **ends only when the `save` has ended**: until then the write can still
land, and the lock your processes share must stay held. Other operations of the same account go on
meanwhile. Only the saving of a result is left running, after 30 s at most: nothing follows a
result, and the same name returns it at once. A `save` that failed must not take effect later, and
neither must one whose process has ended; run it on the connection that holds the lock, or make it
fail when the lock is lost.

The signed request in a record (`RelayAttempt`) is checked before it is trusted, by a
submitter that loads it and by `reconcileRelayAttempt`:

| Check | A record that fails it |
|---|---|
| Its shape | `Invalid stored relay attempt` |
| The chain is the reader's, and `id` is the EIP-712 digest of the stored request | `Relay reconciliation domain or request mismatch` |
| The signature recovers to `request.from` and is one the forwarder accepts (65 bytes, low `s`, recovery byte 27 or 28) | `The stored relay attempt is not signed by its sender with a signature the forwarder accepts` |
| A submitter only: the target and calldata are this call's | `RelayOperationConflictError` |
| A submitter only: the chain and sender are this call's | `Persisted relay operation does not match this request` |
| `reconcileRelayAttempt` only: the first of `KeyRegistry`, `Settlement`, `NodeRegistry` and `BondingCurve` in the reader's address book answers `isTrustedForwarder(forwarder)` with `true` | `The stored relay attempt names a forwarder that the deployment does not trust` |

A reader whose address book names none of the four contracts cannot ask the deployment,
and refuses the record with an error that says so. Pass a reader made from the
deployment's manifest.

When a deployment changes its forwarder, names keep their meaning. A request that was signed for
the earlier forwarder is read there. Its result is returned, or it stays unknown while it can
still run, and the call is signed for the new forwarder once the earlier request is over.

### How a stored attempt is decided

A forwarder executes a request only in a block whose time is not past the request's
deadline, and only at the signer's current nonce. So the whole story of a request is
inside its own lifetime, and a reading decides it at any age:

| The chain shows, at the block read | The reading |
|---|---|
| The signer's nonce is still the request's, and the block's time is not past the deadline | Undecided: the request can still run |
| The nonce is still the request's, and the block's time is past the deadline | `expired`: the request never ran and never can |
| The nonce has moved, and the forwarder logged this signer and nonce in a block of the request's lifetime | Executed, reverted or superseded, as that transaction shows (see [A nonce that another request spent](#a-nonce-that-another-request-spent)) |
| The nonce has moved, and the forwarder logged this signer and nonce in a block whose time is past the deadline | `superseded`, with that transaction: the forwarder refuses this request in that block, so another request spent the nonce |
| The nonce has moved, and no such log was found | Unknown. Never `expired` and never `superseded` |

The lifetime is searched whatever the age of the record: from the record's `fromBlock`
to the last block whose time is not past the deadline, which a halving search on block
times finds. A request that executed is therefore proven however long ago it ran. The
blocks after the deadline are searched up to 10,000 blocks past `fromBlock`. For the
log past the deadline, the transaction must have succeeded, its receipt must hold the
forwarder's log of this signer and nonce, and its block must be the chain's block at
that height.

Every verdict that lets a call be signed again rests on a fact the chain shows: an
unused nonce at a block past the deadline, or a log in a block of the chain. A log that
was not found decides nothing. A node behind a load balancer can answer a log query
from a backend that is a block behind, or answer a range it does not hold with an empty
list, and the request may have executed all the same.

When the nonce has moved and blocks remain unread (a lifetime of more than 10,000
blocks, or a head more than 10,000 blocks past `fromBlock` with nothing found),
`reconcile()` returns `{expired: false, unresolvable: true}`. When every block up to
the head was read and holds no such log, it throws `RelayOutcomeUnknownError`. Both
keep `pendingAttempt()` intact, and `submit` signs nothing more under that name: it ends in
`RelayOutcomeUnknownError`. A spent nonce proves that the original signed request
cannot execute again; it does not prove whether its inner call already ran.

Preserve the record and investigate its receipt and resulting chain state. Do not delete it
or use a new name to get past it: the call may have run. Reconciliation releases the signer only for a verified receipt, when the
deadline passed with the original nonce still unused, or when the chain shows which
other transaction spent the nonce.

### Confirm a request inside a forwarder batch

A relayer with batching on sends `executeBatch(...)`, never `execute(...)`. The submitter
confirms its request from either transaction.

A batch needs more care than a single `execute`, because the forwarder's log names only
the signer, the nonce and whether the call succeeded. A batch passes over, without a log,
an entry that is expired, whose target does not trust the forwarder, or whose signature
is not valid at its signer's current nonce. An entry that runs logs after its call
returns, so a request that the forwarder executes from inside that call logs first. A
request the batch names can therefore be passed over while another request of the same
signer and nonce runs inside a later entry, and the log then looks like the named one's.

So the transaction must be a call to the pinned forwarder with no value, the forwarder
must have logged this signer and nonce, and all of the following must hold:

1. Every execution log of the transaction is explained by exactly one batch entry (a
   request of the log's signer with a signature the forwarder accepts at the log's
   nonce), in the batch's order.
2. Every entry of this signer that the logs pair with one of its nonces up to and
   including this one could run in that block: the block's time is not past its
   deadline, and its target answers `isTrustedForwarder(forwarder)` with `true` when
   asked at that block. This holds for the entry of this request too.
3. No log of this signer at a lower nonce follows the log of this nonce.

A batch that fails one of them is not confirmed and decides nothing: a second request
signed for the same nonce, a log that no entry explains, an entry of the signer that
was expired or untrusted, a trust question that could not be answered, or logs out of
order. The outcome stays unknown, as for any transaction that proves nothing.

What remains is an assumption about the targets: a target answers
`isTrustedForwarder` from its own state, the same to every caller, and that state does
not change inside the block of the batch. The answer is read at the end of that block,
so the node must still have the state of that block; a node that does not leaves the
outcome unknown.

A request that executed inside a batch and whose call reverted is a definitive
failure, not an unknown outcome: `submit` throws `RelayExecutionRevertedError` with
the `attempt` and the verified `receipt`, the forwarder nonce is spent and the signer
is free. `reconcile()` and `reconcileRelayAttempt` report the same case as `reverted`.

### A nonce that another request spent

Two requests that are signed for one wallet at the same forwarder nonce cannot both
run. What keeps that from happening depends on where the two are signed.

#### Within one process

Each signer has one fence for each forwarder and chain, shared by every submitter and
write client of the process. Forwarded requests of the signer are read, signed and sent
one at a time. From the moment a signed request has been stored, and before any endpoint
receives it, that request holds the fence until a reading of the chain decides it. The
voucher-intent request of per-request `sponsorship` is such an endpoint: it carries the
signed request.

Every `submit` first reads the record of its name, and then the fence, inside the call's own
`timeoutMs`:

| The last signed request of this name | The chain shows it | `submit` |
|---|---|---|
| None | | Signs the call |
| Its result is saved | Not asked | Returns that receipt. Nothing is signed |
| Its result is not saved | Executed | Returns that receipt. Nothing is signed |
| | Expired, superseded, or executed in a batch with its call reverted | It had no effect and can have none: the call is signed anew |
| | Undecided | Throws `RelayOutcomeUnknownError` with that request. With a relay session or per-request `sponsorship` the same signed bytes are sent again and watched first, and the call returns their receipt when they execute in time |

| The fence is held by another operation | `submit` |
|---|---|
| Whose request the chain has decided, or whose nonce is spent | Goes on. That operation reads its own result under its own name |
| Whose request can still run | Throws `RelaySignerBusyError`: nothing of this call was signed or sent. When this operation has an undecided request of its own, it throws `RelayOutcomeUnknownError` for that one |

`RelaySignerBusyError.blocking` is `{id, deadline}` of the request that holds the
signer. `deadline` is the Unix time in seconds after which that request can no longer
run, so the signer is free at the latest once a block past it shows the nonce unused.
A chain that cannot be read decides nothing: the same operation stays unknown, and another
one is refused with the reason in the message.

`pendingAttempt()` is the last request that this submitter signed or took over and whose
outcome it has not reported. `reconcile()` (`reconcileRelay()` on the write client) reads that
outcome from the chain, and signs and sends nothing. A later request of the same submitter
takes its place: to learn the result of an operation, call it again under its name.
`standing(to, data, {operation})` answers where an operation stands without changing anything.

With per-request `sponsorship` the relayer receives
the signed request together with the question for the voucher. When consent is then refused
or does not come in time, the call ends in that plain error, and the request holds the
signer until it has expired: a retry made earlier sends the same request again and asks for
consent again.

`submit` awaits `journal`, when you pass one, before anything is signed, once the
signer is known to be free or the operation has an earlier request. Record the
step there: a call refused with `RelaySignerBusyError` then leaves no step behind. The
write client journals the steps of a slot creation and of `setVerifierPolicy` this way.

One case lets other calls through while the request itself stays unknown. When the
chain shows the request's nonce spent and nothing shows by what, the request can no
longer run, so another operation is signed at the next nonce. The same name still ends in
`RelayOutcomeUnknownError`: the request may have executed.

#### Across processes and after a restart

The records are in your store, so a retry after a restart is the same retry: it reads the
record of its name and returns, finishes or replaces that request. There is nothing to
reconcile first.

The fence is memory of one process. After a restart another operation can therefore be signed
at the nonce of a request that is still undecided. Only one of the two can run, and the other
one is signed again when it is called again under its name. Without `relay.raw` such an operation
can also replace the allowance of the undecided one, which then fails without paying and is
signed again in the same way.

Two processes that sign for one wallet at the same time need one lock
(see [Several processes for one signer](#several-processes-for-one-signer)).

#### The request that lost its nonce

A request that was signed outside the process can still take the nonce. The request
that lost is decided from the transaction that spent its nonce. The submitter locates
the forwarder's log for the signer and nonce in the blocks of the stored request's
lifetime and reads the call that transaction made to the forwarder (`execute` or
`executeBatch`):

| The transaction carries | The stored request |
|---|---|
| A request of this signer, valid at this nonce, with the EIP-712 digest of the stored request | Ran: executed or reverted, as the log says. The signature bytes may differ, because a wallet can sign one request twice |
| A request of this signer, valid at this nonce, with another digest | Is superseded: another request used the nonce, so this one never ran and never can |
| Anything else | Stays unknown, as before |

"Valid" means a signature the forwarder itself accepts (65 bytes, low `s`, recovery
byte 27 or 28) that recovers to the signer at that nonce. "Anything else" covers a
transaction that is not a call to the pinned forwarder, an input that does not decode,
no valid request or more than one, and a log that was not found. Inside a batch the
three rules of
[Confirm a request inside a forwarder batch](#confirm-a-request-inside-a-forwarder-batch)
apply to every row of the table: a request that merely stands in the batch proves
nothing, about itself or about the stored request.

A log in a block whose time is past the stored request's deadline needs no such
pairing. The forwarder refuses the stored request in that block, so whatever spent the
nonce there was another request, and the stored one is superseded by that transaction.

A superseded request is a decided result, not an uncertain one:

- `reconcile()` and `reconcileRelayAttempt` return `{expired: false, superseded: {txHash}}`,
  and the submitter's signer is free.
- `submit` throws `RelaySupersededError` with the `attempt` and the `txHash` of the
  transaction that spent the nonce, when that happens while the request is watched.
- A call made again under the name of a superseded request is signed again at the current
  nonce.

`RelaySupersededError` extends plain `Error`. It is neither
`RelayOutcomeUnknownError` (nothing is known) nor `expired` (the nonce is unused and
the deadline passed).

### Read the outcome at a final block

Every `RelayReceipt` names what was read: `blockNumber`, `blockHash` and `finality`
(the block tag). Set `finality: 'safe'` or `'finalized'` on the submitter, or pass
`{finality}` to `reconcileRelayAttempt`, to require that block. A request mined in a
newer block is then reported neither executed nor expired: `submit` keeps watching
and ends in `RelayOutcomeUnknownError` ("Mined in block N, which is not yet
finalized") when the block does not become final within `timeoutMs`. The signer stays
fenced and `reconcile()` settles it later. The default stays `latest`.

### Bound a slow signature separately

`timeoutMs` (at most 120 s) bounds one submission, and by default the wallet signs
inside it. Set `signTimeoutMs` (up to 900 000) for a signer that can take minutes:
the relay clock is stopped while the wallet signs, the full `timeoutMs` starts once
the signature is in, and the signed deadline is extended by the signing limit so that
300 s remain to relay.

The SDK cannot cancel `wallet.signTypedData`. Without an abortable `signer`, a
signature may still be produced after `submit` has failed at the signing limit; it is
never sent and the forwarder nonce stays unused. Pass
`signer: {signTypedData(typedData, signal)}` when your signer can be cancelled: it
receives the signal that ends the signing step, and its signature must be by the
wallet's account.

### What an uncertain outcome means

When the relayer's answer is lost, its status says `unknown`, or the relay deadline
passes, `submit` throws `RelayOutcomeUnknownError` with the signed `attempt` and its
`id`. Nothing was signed twice. From then on nothing else is signed for that signer in
this process until a reading of the chain decides the request: `reconcile()`, or the
next `submit` of any submitter of the signer, which reads the chain before it signs
anything (see [Within one process](#within-one-process)). Call again under the same name to
learn the result. Before that point the
identical signed bytes may have been offered to up to three approved providers, and
the same call sends them again when it is made with a relay session or per-request
`sponsorship`. This is by design: the forwarder spends the request's nonce once, so
the same request cannot execute twice whoever sends it.

## Relay a raw call

A call whose calldata carries its own authorisation (an EIP-2612 `permit`) goes to
the relayer's raw route: the relayer's own key sends it as an ordinary transaction.
`createRawRelaySubmitter(chain, config, wallet)` signs the relay envelope, persists a
`RelayRawAttempt` before the first POST (`persistAttempt` is required) and posts it
to `/v1/relay/raw` of a provider that advertises `relay-raw`.

A raw call is not a forwarded call. No forwarder executes it, so nothing on chain
names the envelope. Three rules follow:

- You supply the proof of the outcome. `call.outcome({attempt, finality, signal})`
  reads the chain at one block and answers `executed`, `void` (it can no longer take
  effect) or `undecided`, with the block number and hash it read.
- The identical bytes are re-sent to the same provider after a busy refusal. A second
  provider is contacted only when you set `replaySafe: true`, declaring that the chain
  lets this exact calldata take effect at most once.
- An unproven outcome ends in `RelayRawOutcomeUnknownError` carrying the attempt
  (`id`, `digest`, `request`). The submitter then signs and sends nothing more.
  `reconcile(outcome)` asks the proof again, without sending anything, and releases
  the signer on `executed` or `void` only. A relayer's refusal or `mined` status is
  reported, never taken for the outcome.

```ts
import {createRawRelaySubmitter, signPermitRelayCall} from '@t3foundry/tasra-sdk/chain'

const relay = createRawRelaySubmitter(chain, {approvals, transport, persistAttempt, resumeAttempt}, wallet)
// Exact amount and deadline; the token's on-chain EIP-712 domain is checked before signing.
const call = await signPermitRelayCall(chain, wallet, {token, spender, value: 2_500_000n, deadline})
const receipt = await relay.submit(call)
```

`signPermitRelayCall` builds a permit for `TasraToken` (domain name
`Tasra Network Token`, version `1`). It reads the owner's nonce, signs the typed
data, splits the signature into `v`, `r`, `s` and returns a replay-safe call with its
proof and the signed `permit`. Pass `domain: {name, version}` for another EIP-2612
token; the helper refuses a token whose `DOMAIN_SEPARATOR()` differs.

The proof (`permitOutcomeProof(chain, permit)`) reads the owner's `nonces` and the
allowance at one block. It always ends, because a spent nonce is final and a deadline
passes:

| The chain shows | The proof answers |
|---|---|
| The nonce has moved past the signed one and the allowance is the permitted amount | `executed` |
| The nonce has moved, the allowance differs, and the token logged an `Approval` of this owner for this spender of exactly the permitted amount in a block of the permit's lifetime | `executed`: the allowance was used or changed afterwards |
| The nonce has moved, the allowance differs, and no such log was found in those blocks | `void`, with a `detail` that says the log was not found, which does not show whether the permit ran |
| The nonce has moved, the allowance differs, and the permit's lifetime holds more than 10,000 blocks | `void`, with a `detail` that says the lifetime was not searched |
| The nonce has not moved and the block is past the permit deadline | `void` |
| Anything else | `undecided` |

The permit's lifetime runs from the request's `fromBlock` to the last block whose time
is not past the permit deadline: the token refuses the permit in every later block. It
is searched whatever the age of the record, so a permit that ran is proven however long
ago that was. The write client's permits live ten minutes; a lifetime of more than
10,000 blocks needs a deadline your application chose itself.

For a permit, `void` means that it can no longer take effect, not that it never ran.
`void` rests on what the chain shows at the block read: a spent nonce, or an unused
nonce past the deadline. It never rests on a log that was not found. In the two rows
without a log the permit may have run and its allowance been used since: the proof
cannot tell, and it does not need to, because a spent nonce cannot run again and the
signer can safely be released for a new permit. A permit sets the allowance, it does
not add to it, so a new permit for the amount wanted is correct in both cases.

The token's own log is read, not the sender of a transaction: a signed permit that a
third party submitted, directly or through another contract, reads `executed` like one
the relayer sent. So does an `approve` of exactly that amount by the owner in those
blocks, which leaves the same allowance. A proof asked about a request that does not
carry its own permit is refused. Permits of one owner share one nonce: sign and relay
them one after the other.

The envelope signer and the permit owner are both the wallet's account here. The
envelope names who asked for the relay; the permit names whose allowance changes.

### What happens before the wallet is asked

A signature the user gave for a request that then cannot be sent is wasted. So
everything that can fail without sending happens first, and a failure there is a
plain error: nothing was signed, stored or sent, and the signer is free.

| Submitter | Before the wallet signs |
|---|---|
| Raw, with a relay session or with no sponsorship | The chain is checked, the first usable provider is authenticated, and with a session a usable voucher is in hand |
| Forwarded, with a relay session | The same |
| Forwarded or raw, with per-request `sponsorship` | Unchanged: the request is signed and stored first, because its voucher binds the signed request |
| Forwarded, with neither | Unchanged: the request is signed and stored first |

The signed deadline is taken after that step, so a slow presentation takes nothing
from the time left to relay. The provider authenticated before the signature receives
the request at once; a provider that refused to authenticate is not asked again.

A raw submitter also offers the step on its own. `await relay.ready()` does what a
submission can fail at without sending, and nothing else. Call it before you ask the
wallet for a signature that only a raw call can carry, such as a permit.

What `ready()` established is handed to the one submission that follows within fifteen
minutes: the chain, the authenticated provider and the starting block are not read or
checked a second time, so a permit signed in between cannot be lost to a check that has
just passed. Only a session voucher that lapsed while the wallet was busy is presented
again, and that happens before the request is signed or stored. A later submission, or a
second one, prepares for itself.

## Relay sessions

With per-request `sponsorship`, every request needs one credential presentation. A
relay session presents once for a session key, and every request then carries the
session's voucher and a proof by that key:

```ts
import {createRelaySession} from '@t3foundry/tasra-sdk/chain'

const session = createRelaySession({chainId, slotId, authorize, refreshStatus, maxAgeSecs})
const first = createRegisteredRelaySubmitter(chain, {approvals, transport, forwarder, store, session}, walletA)
const second = createRawRelaySubmitter(chain, {approvals, transport, persistAttempt, session}, walletB)
```

Several submitters can share one session. One presentation is in flight at a time:
the requests that need a voucher wait for it together and are then sent independently
of each other. `authorize({intent, sessionKey, sessionDigest, signal})` has the
contract of `sponsorship.authorize`, with the session digest as the presented
message. Before it is called the SDK checks that the relayer's intent binds exactly
this chain, slot and session key (the digest is recomputed locally) within the same
bounds as a single-request intent.

The holder is asked once at a time, also when the request that ran a presentation gave
up. `authorize` receives a signal, but a wallet prompt cannot always be withdrawn. So
the session keeps the promise your `authorize` returned: while it is open, no second
`authorize` starts. A request that needs a voucher meanwhile waits, and ends at its own
limit with `An earlier presentation of this relay session is still open with the
holder; no second one is started while it is`. A voucher that arrives for a request
that gave up is discarded, and the next request then asks in its own right. Settle the
promise when the holder's step has ended, however it ended.

The session key is Ed25519 by default (`createRelaySessionKey({alg: 'ES256'})` gives
a non-extractable P-256 key where WebCrypto offers one). It is held in memory only:
it is not a property of any handle and never appears in a persisted attempt, a
request, an error or a log. A restart starts a new session; a persisted request is
resumed under the new voucher without signing it again.

`session.close()` ends the session for good. Nothing is requested after it: no
session intent, no presentation, no status refresh. A request that was waiting for any
of them ends with `Relay session closed`, and a presentation the holder completes
afterwards is discarded.

The rule for a voucher that stops working is the same in every case. When the
token's `exp` has passed (or the relayer's `maxAgeSecs`, see `readRelaySessionMaxAge`),
when a status refresh is refused, or when the relayer refuses the voucher
(`voucher invalid: ...`), the session presents again and the submitter sends the same
signed request, with a byte-identical signature, under the new voucher. A second
voucher refusal of the same request is a refusal: it ends in the unknown-outcome
error with the relayer's reason and no further presentation. A policy or budget
refusal never starts a presentation.

A session renews ahead of its end, so that no request waits for a refresh or a
presentation while the voucher in hand can still be sent. Each request reads the
current voucher without waiting. When a renewal is due it starts in the background,
one at a time, and the voucher in hand keeps being sent until it really ends. A
presentation starts before the end by twice the time the last presentation took, at
least 10 s and never more than half the voucher's life. A status refresh goes first
when both are due: it is quick and keeps the voucher alive while a presentation
runs. A renewal that fails changes nothing for the requests: the voucher in hand
stays and the next try waits 10 s. Only when no usable voucher is left does a
request wait, and then every waiting request shares the one presentation.

`refreshStatus({voucher, tokenHash, signal})` renews the token's status attestations
while requests flow: at the latest every `refreshMs` (default 30 s), sooner when the
attestations are about to lapse, never within 10 s of the last refresh (counted from
its end, also when it was given up) and at most 16 times per token (the verifiers' own
limits). How long a session lasts is the
network's decision: on a network with short beacon epochs a refresh is refused after
about two epochs and the session presents again, on a network with hourly epochs it
lasts up to the relayer's limit. The code path is the same.

### Refresh status through the guarded transport

`refreshStatusViaAgent` takes a `fetch`, an agent URL, a session id and the poll secret.
`refreshStatusViaAgentTransport` (from `@t3foundry/tasra-sdk/committee`) takes none of
the three. It takes the authenticated agent session and a guarded agent transport:

```ts
const result = await refreshStatusViaAgentTransport({
  token, set, quorum,                    // the grant, its roster and its quorum, as for refreshStatusViaAgent
  transport: createNodeAgentTransport(), // or createBrowserAgentTransport()
  session,                               // the authenticated agent session the grant came from
  proof,                                 // one signed refresh proof
})
```

`session` is the object the SDK returned when it authenticated the provider:
from `createRegisteredAgentClient(...)` (`createSession`, `createOauthSession`,
`restoreSession`), from `openRegisteredVerifierAgentSession` or
`openRegisteredOauthSession`, or the session the application layer hands to your
`present` callback. The proof and the session's poll secret go to the endpoint pinned
in that session and nowhere else. Only the object itself is accepted. A copy, or
another object with the same fields, is refused before anything is read or sent: keep
the session, and after a restart restore a wallet session with
`restoreSession(recovery)` from the checkpoint you saved. An `oauth` session has no
checkpoint: after a restart its grant is not refreshed, and the next authorisation
opens a new session. A session opened without the registered agent client has no
authenticated provider and is not accepted either; `refreshStatusViaAgent` is the
call for it.

Before the proof leaves, the provider's registration is read again, as for a poll of
the session. If it is no longer the one the session was opened under, the refresh
rejects with the same error a poll gives and sends nothing. The guarded transport
admits exactly `POST /v1/sessions/<id>/status-refresh` with the poll secret and a
proof body, and exposes only the statuses a typed refusal travels with. The answer is
verified under the grant's original roster, as before.

## Relay what the write client sends

`createTasraWriteClient({..., relay})` forwards every sender-bound call it routes
through the relayer, and the wallet only signs. Add `raw` to the same `relay`
configuration and the token approvals that used to need the native coin become
relayed permits:

```ts
const writer = createTasraWriteClient({...deployment, wallet, relay: {
  forwarder, approvals, transport, session,           // shared by both submitters
  store,                                              // signed requests, permits and results
  raw: {},                                            // relay the token approvals as permits
}})
// A permit and a forwarded fund: no transaction from the wallet.
await writer.fundSlot(slotId, amount, {operation: 'topup-4711'})
```

With `relay.raw`, `fundSlot`, `redeemTsra` and the slot creation deposit of
`createSlotCommitReveal` sign an EIP-2612 permit for the same exact amount the
approve used, relay it on the raw route and forward the call that spends it. The
permit and the following call share the relay configuration's approvals, transport,
limits and `session`: one presentation sponsors both. `approveTx` in the result is
the relayer's proven transaction, or else the transaction in which the token logged the
approval of the permitted amount since the permit was signed, whoever sent it.

| Rule | What it means |
|---|---|
| Optional | A relay configuration without `raw` behaves as before, including the direct approve |
| Durable | The signed permit and its request are stored as one `RelayPermitRecord` in the relay's `store` before any relayer sees them. There is one such record for each owner, token and chain: the last permit |
| One sponsorship mode | `raw.sponsorship` is required exactly when `relay.sponsorship` is set; with a relay session neither is |
| No fallback | When the permit cannot be relayed the call fails with a `TasraError` that says so. A direct approve is never sent in its place |
| One at a time | Within one process, permits of one owner on one token and chain are signed and relayed one after the other, across write clients: they share the owner's nonce |
| Permit and spend together | A permit sets the allowance, it does not add to it. The permit (or, without `raw`, the direct approve) and the call that spends it run as one section for one owner and spender within one process, across write clients |
| The call first, then its allowance | Inside that section the forwarded call is asked where it stands before anything is signed for its allowance (see the table below). No permit is signed and no approve is sent for a call that cannot follow it, so none overwrites an allowance that an undecided forwarded call of this process still has to spend. One exception: after a deployment changed its forwarder, a call through the new one does not wait for another operation's request at the earlier one. That request can then fail without paying, and is signed again when it is called again |
| A store that answers in time | After `relay.timeoutMs` (120 s when that is unset) without an answer from the store, the owner's queue is free for the next call. The call itself fails, as soon as no `save` of it is running any more |
| A bounded signature | The wallet has `relay.signTimeoutMs` to sign the permit when that is set, else the permit's remaining lifetime. A prompt nobody answers ends the call with nothing sent |

A permit whose outcome is not proven ends in `RelayRawOutcomeUnknownError`. The stored
record settles it, also after a restart and in another write client: every call that
can need a permit first loads the owner's last record and reads its outcome from the chain, before the owner's permit nonce is read and before the
wallet is asked.

| The stored permit reads | The call |
|---|---|
| `executed` or `void` | Goes on to the forwarded call's own standing, below |
| `undecided` | Ends in `RelayRawOutcomeUnknownError` with the stored request. Nothing was signed or sent. It is decided at the latest when the permit's deadline has passed |

Then the forwarded call that will spend the allowance is asked where it stands, as
`submit` will decide it (see [Within one process](#within-one-process)), with nothing
signed or sent. This holds for `fundSlot`, `redeemTsra` and the creation deposit alike:

| The forwarded call | What happens |
|---|---|
| Is free to be signed | An allowance that already covers the amount is used and no permit is signed. Otherwise a permit for the exact amount is relayed. Then the call is forwarded |
| Already executed | The result of that operation is returned and nothing is signed. `approveTx` is the transaction of its allowance, which is kept in its record. This does not wait for the owner's permits |
| Has an undecided request of its own, or the signer is held by another undecided request | Ends in `RelayOutcomeUnknownError` or `RelaySignerBusyError`. No permit is signed and no approve is sent |
| Has an undecided request that is sent again (a relay session or per-request `sponsorship`) | No permit is signed: the allowance is the one that request was signed with |

`fundSlot` and `redeemTsra` return `approveTx`, so they use an allowance only when the
token's `Approval` log of the last 10,000 blocks names the transaction that set it. When
the log names none, a free call signs a new permit. The transaction is then kept in the
record of the operation, and a retry returns the same one. The creation deposit
needs no transaction for an allowance that already covers it: `depositApproveTx` is
left out, as before. Without `raw` the wallet still approves
the exact amount for a free `fundSlot` or `redeemTsra`, whatever the allowance is.

One gap remains inside a process. Between this step and the forwarded call, another
write client can send another forwarded call of the same signer. The spending call then
ends in `RelaySignerBusyError` after its permit ran. Nothing is lost: the allowance
stands, and the next call under the same name uses it.

A stored record is validated before it is trusted: its shape, the chain, the token, an
owner equal to the wallet's account, calldata equal to the permit rebuilt from the
stored fields, and the owner's signature at the stored nonce. The signature is checked
as the token checks it, against the token's own `DOMAIN_SEPARATOR()` read from the
chain, so a record of any EIP-2612 token is judged under that token's domain. A record
for another owner, token or chain is refused with a `TasraError` that says nothing was
signed.

The application layer needs nothing more: `createPreparedSlot`,
`createApplicationSlot` and `tasra.slots.create` make their write clients from the
`relay` you pass, so calling them again settles a stored permit by itself.
`writer.pendingRawRelayAttempt()` returns the undecided request and
`writer.reconcileRawRelay()` asks the chain again without sending anything. Without a
write client in hand, `reconcileRelayedPermit(chain, record)` reads the same outcome
from the record alone, for `TasraToken` and for any other EIP-2612 token a permit was
signed for with `signPermitRelayCall`.

A permit can take effect without the relayer's transaction: anyone who sees the signed
permit can submit it, directly or through another contract. The spending call goes
ahead all the same, and `approveTx` then names the transaction of the token's own
approval log. Only when that log is not found in the blocks since the permit was signed
does the call stop, before anything is forwarded, with a retryable `TasraError`. Call
again: the allowance is used when the log then names its transaction, and a new permit
is signed otherwise.

### Several processes for one signer

Two processes that sign for one wallet at the same time must share one store and hold
one lock for that signer:

- One store: every process reads and writes the same records.
- One lock: a process holds it from before a call that signs until that call has
  returned or thrown. Nothing that the call wrote can land after that, except its result;
  a failed call waits for its own `journal` callback as well. The same operation started in two processes at the same moment is then
  found by the second one. A permit and the call that spends it, and a forwarded
  request and its outcome, are never interleaved with another process's.

The application layer's named calls (`setApprovalPolicy`, `lockKeyRotation`,
`wallet.transfer`) already run under the application store's lock for the wallet, and
the Node store holds that lock across processes. Calls on a write client are not under
it, and neither are the slot creations of the application layer (`createPreparedSlot`,
`createApplicationSlot`, `tasra.slots.create`), which lock at most their own slot: wrap them
yourself.

The lock is required. Without it, two processes that start the same operation at the same
moment can both find no record and both run it: **that pays twice**. Two equal payments under
different names that are signed in the same second can, rarely, be one and the same request: **one
is then paid and both report it**. And of two calls that collide, one fails: a forwarded request
or a permit whose nonce the other process spent has to be signed again, and two permits for one
spender overwrite each other.

Some calls still go out from the wallet itself, with or without a relay:

| Call | Why the wallet sends it |
|---|---|
| `sendEth`, `transferTsra` | A plain transfer of the wallet's own funds |
| `approveEurcForCurve`, `mintMockEurc` | EURC is not relayed; the mint is a test helper |
| `burnTsra`, `treasuryWithdraw`, `treasuryRefund`, `vaultRelease` | The token, the treasury and the vesting vaults do not trust the forwarder |
| `rotateKey`, `rotateKeyAtEpoch`, `reshareKey` | A relayer sponsors these for registered operators only |
| The approve of `fundSlot`, `redeemTsra` and the creation deposit | Only without `relay.raw` |

`cancelSlot`, `setRulePolicy` and the redeem of `redeemTsra` are forwarded whenever a
relay is configured, like `renewSlot`: the contracts read the creator, or the operator,
from the forwarded request. Without `relay.raw` the approve of `redeemTsra` is still the
wallet's own transaction and its redeem is forwarded. Without a relay the wallet sends
both, as before.

## Create a read client

```ts
import {createTasraChainClient} from '@t3foundry/tasra-sdk/chain'

// rpcUrl, chainId and addresses come from your deployment configuration.
const chain = createTasraChainClient({rpcUrl, chainId, addresses})
const block = await chain.client.getBlockNumber()
const slot = await chain.readers.keyRegistry.getKeySlot(slotId)
```

| Parameter | Required? | Source / meaning |
|---|---|---|
| `rpcUrl` | Yes | Deployment's JSON-RPC endpoint. |
| `addresses` | Yes | `addressBookFromManifest(manifest)` for the downloaded release manifest. Include the contracts your reads use. |
| `chainId` | Pass explicitly | Deployment chain ID. The constructor does not query the RPC to verify it. |
| `logWindow` | No | Maximum block range per `getLogs` query; defaults to 2,000. |
| `multicall3` | No | Auto-detected by default; pass an address or `false` to disable batching. |
| `rpcBatch` | No | JSON-RPC batching of small requests; defaults to batches of 32. Pass `{batchSize, wait}` to tune it or `false` for an RPC without batch support. |

**Returns:** a `TasraChainClient`. Use `client` for underlying viem calls and `readers`
for typed Tasra contract calls. Creating the client performs no network request;
individual reads can fail if the RPC is unreachable or a contract address is wrong.
Compare `await chain.client.getChainId()` with your configured ID before use.

## Verify a deployment

After loading `manifest` and `rpcUrl` as in the [Fuji guide](fuji.md):

```ts
import {observeNetworkManifest} from '@t3foundry/tasra-sdk/chain'

const observation = await observeNetworkManifest(manifest, rpcUrl)
if (!observation.matches) throw new Error('Deployed contract code differs from the manifest')
console.log(observation.blockNumber)
```

This checks chain identity, the manifest's recorded block, contract bytecode, and proxy
implementations at a finalized block. **Inspect `matches`**: mismatched code is reported
in the result. RPC errors or a chain mismatch can throw. Passing this check does not
verify credentials, service versions, access policy, or successful signing/decryption.

## Available chain APIs

A separate subpath export (so the crypto core stays lean and `viem` is only
loaded when you need it):

- **Contract ABIs** + a name→ABI map, generated from the Foundry artifacts.
- **Address discovery** — build an `AddressBook` from a Foundry broadcast JSON, an
  env file, or an inline object. `addressBookFromBroadcast`/`Env`/`Object`, `requireAddress`.
  Broadcast parsing handles both deploy shapes (plain `CREATE` and CREATE2 via the
  `DeterministicDeployer`) and resolves UUPS contracts to their proxy, never the
  implementation. Vesting vaults resolve per tranche — `requireVaultAddress(book, 'team')`.
- **Event registry + decoding** — `decodeContractLogs`, contract categorization, `jsonSafe`.
- **viem read client** — `createTasraChainClient`: a `PublicClient` with windowed
  `getLogs` and typed readers across NodeRegistry, KeyRegistry, Settlement,
  TasraToken, BondingCurve, Treasury, TasraVestingVault (per tranche), and the beacon.
- **Network-service read clients** — `nodeApi`, `verifierApi`, and a Prometheus parser
  for node/verifier info, key slots, heartbeats, and metering.
- **Sovereign write client** — `createTasraWriteClient` / `generateClientKey`:
  a client signs its own slot creation (incl. commit-reveal) + settlement funding,
  no relayer.
- **Slot-driven committee client** — `createCommitteeSlotClient`: the committee path
  from just a **slot id**, with **no static fallback**. It resolves the slot's keeper node
  and the active verifier set **only from chain** (`resolveSlotKeeperUrls`,
  `resolveVerifierDirectory` — verifiers are `NodeRegistry` operators tagged
  `keccak256("verifier")`, `VERIFIER_TAG`, indexed by ascending address to match the
  anchored snapshot), lets the beacon-seeded on-chain draw pick the committee, gathers a
  quorum of attributable verifier signatures, and submits the compound token —
  `sign` / `encrypt` / `decrypt`. There is no way to pass a hardcoded node/verifier list,
  and it **requires** trustless `VerifierSetRegistry` inclusion proofs (throws rather than
  let the keeper validate against a statically-configured set).
- **Format helpers** — `truncateHex`, `formatUnits`, `formatBps`, `formatWad`.

## Fund creation and usage

Without a relay the creator needs AVAX for gas on Avalanche; with `relay` and
`relay.raw` the write client relays the deposit and its permit (see
[Relay what the write client sends](#relay-what-the-write-client-sends)). Buy TASRA with EURC through
`approveEurcForCurve` and `buyTsra`, then deposit it into each slot with `fundSlot`.
[The funding guide](funding.md) includes the official Fuji faucet, runnable
commands and separate wallet/slot balance checks.

## Commit/reveal slot creation

`writer.createSlotCommitReveal(args)` commits the slot parameters, asks the accountant
set for a per-commitment seed, and reveals the slot with it in the next transaction.
It never waits for a beacon epoch. The accountants are asked concurrently (the first
valid seed wins); "not yet" answers are retried with jittered backoff that honours
`Retry-After`, for at most `slotSeedRetryMs` (default 90 s).

Without a seed it throws `SlotSeedUnavailableError`. When `detail.committed` is
`false`, no accountant was known and nothing was sent. When it is `true`, the
commitment stands: resume the same creation (same `slotId`, `salt`, `ruleSalt`, and
`recovery.commitTx`; `createPreparedSlot` does this from its journal) and nothing is
committed again.

Through a relay, both creation calls take `operation`, your own id of the creation, and save the
ids under it before anything is signed. After any failure make the same call again under the
same name: it continues the same creation and pays one deposit (see
[Name every relayed call](#name-every-relayed-call)). Everything that protects the deposit, the
number of active keepers and an accountant to ask, is checked again as long as the deposit is
not paid.

The options in `CommitRevealOptions` let you set `accountantUrls`, bound each request
with `slotSeedTimeoutMs`, set the window with `slotSeedRetryMs` and the stagger between
concurrent asks with `slotSeedHedgeMs`, and observe the outcome with `onSeed` and
`onSeedError`. The result includes `slotId`, `ruleSalt`, `commitTx`, `revealTx`,
`targetEpoch` and `seeded`.

A beacon-epoch commitment made by an older SDK can still be completed by resuming it
with `recovery.commitTx`. The resume checks the beacon once: before the commitment's
target epoch it throws `SlotRevealNotYetError` (with `targetEpoch` and `currentEpoch`)
instead of waiting; after its expiry it throws `SlotCommitmentExpiredError`.

For a custom commit/reveal flow, use `resolveAccountantUrls(chain)` and
`requestSlotSeed(chain, keyRegistry, commitment, options)`. Seed responses are checked
against the registry's commitment digest; the contract verifies the signature during
reveal. A failed seeded reveal through a relay is returned to the caller rather than
starting another signed request with the same forwarder nonce.

## Slot-driven committee flow (no hardcoded endpoints)

The committee path derives its keeper node and verifier set from the slot id and accepts
**no static list at all** — a slot is bound to its keeper committee on-chain at creation, and
verifiers are discovered network-wide by their `keccak256("verifier")` tag. "Random verifier
selection" is the beacon-seeded, verifiable on-chain committee draw, not a client
coin-flip. Committee `sign`/`decrypt` are **node-coordinated: the key is never
reassembled**. Keepers enforce authorization; metering and audit behavior depend
on deployment configuration. The flow
refuses to proceed unless the trustless on-chain verifier-set proofs are derivable, so it
never degrades to a keeper's statically-configured set.

```ts
import {createHolderProof, createDecryptionRecipient, decryptionBinding, fromBytes, hexToBytes, kemContentDigest} from '@t3foundry/tasra-sdk'
import {createTasraChainClient, createCommitteeSlotClient, addressBookFromManifest} from '@t3foundry/tasra-sdk/chain'
import {discoverBlsSharing} from '@t3foundry/tasra-sdk/committee'

const chain = createTasraChainClient({rpcUrl, addresses: addressBookFromManifest(manifest)})
const audience = 'your-verifier-iss'
const holderProof = await createHolderProof(verifierUrl, {signer: holderSigner, audience, credentials, slotId})
const kk = createCommitteeSlotClient({chain, holder, credentials, holderProof})

const sig = await kk.sign(slotId, message) // keeper + verifiers resolved from chain
const env = await kk.encrypt(slotId, plaintext) // local; group key read from KeyRegistry

// Decryption is bound to a client recipient, the slot's key epoch and its authenticated sharing.
const {ciphertext, identity, epoch} = fromBytes(env)
const slot = await chain.readers.keyRegistry.getKeySlot(slotId)
if (epoch === null || epoch !== BigInt(slot.epoch)) throw new Error('Envelope is not for the current slot key epoch')
const ciphertextEpoch = Number(slot.epoch)
const threshold = slot.threshold.k
const chainId = await chain.client.getChainId()
const keepers = await Promise.all((await chain.readers.keyRegistry.assignedNodes(slotId)).map(async operator => {
  const node = await chain.readers.nodeRegistry.nodeOf(operator)
  return {operator, nodeUrl: node.url, publicKey: hexToBytes(node.pubkey)}
}))
const {verifyingShares} = await discoverBlsSharing({
  chainId, slotId, epoch: ciphertextEpoch, committeeVersion: Number(slot.committeeVersion), threshold, keepers,
})
const recipient = await createDecryptionRecipient() // fresh per operation; its private key stays here
const {payloadDigest} = decryptionBinding(kemContentDigest(ciphertext, identity), ciphertextEpoch, recipient)
const binding = {chainId, action: 'decrypt' as const, payloadDigest, random: crypto.getRandomValues(new Uint8Array(32)), clientId: audience}
const text = await kk.decrypt(slotId, {ciphertext, identity, ciphertextEpoch, recipient, threshold, verifyingShares, binding})
```

`decrypt` takes the envelope's parts rather than its bytes, and refuses to request
authorization until it has the client recipient, the recipient-bound `binding`, the
`ciphertextEpoch` and an authenticated sharing quorum (`verifyingShares` and `threshold`).
Create the recipient before authorization: keepers seal their contributions to its public key,
so no keeper or verifier ever holds the plaintext. `binding.payloadDigest` must commit to
exactly this ciphertext, identity, epoch and recipient, and `binding.chainId` must match the
chain; `decrypt` checks both and compares the epoch and threshold with the canonical slot.
`decryptingSet` and `blsPeers` are historical fields that client-sealed delivery ignores.

`examples/committee-slot.ts` in the installed package is a runnable version.

**One holder proof does not serve a committee.** A proof is bound to a nonce that lives in
ONE verifier's store and is consumed atomically, so a single proof fanned to k verifiers is
spent by whichever answers first — the rest refuse under `require_holder_binding`. The
lower-level flow therefore accepts a proof **per verifier**: pass
`holderProofPerVerifier({signer, audience, credentials, slotId})` (from
`@t3foundry/tasra-sdk/committee`) as `holderProof` to `requestCommitteeToken` / `ibeDecryptRequest`
and each drawn verifier is asked for its own nonce.

## Keep a slot's key: rotation lock and custody health

Some keys are identities that must never change, such as a threshold-ECDSA slot whose
address holds an organization's rights. Rotation replaces a slot's key; resharing moves
the shares to other keepers and keeps the key.

**Threshold-ECDSA slots (`tecdsa`, `tecdsa-p256`) never rotate.** The network locks them
by their mode, existing slots included, because a rotation would remove the key, and with
it the address, for good. To change such a key, cancel the slot and create a new one; to
change its keepers, reshare. Any other slot can be locked by its creator, irreversibly:

```ts
import {createTasraWriteClient, isRotationLocked, readRotationLock} from '@t3foundry/tasra-sdk/chain'

const creator = createTasraWriteClient({...deployment, wallet})
const result = await creator.lockKeyRotation(slotId)
// {phase: 'locked', txHash} or, with nothing sent, {phase: 'already-locked', lockedByCreator, lockedByMode}
console.log(await isRotationLocked(chain, slotId))     // true
console.log(await readRotationLock(chain, slotId))     // creator lock, mode lock and the raw lastRotatedAt
```

The lock is set once. A slot that is already locked, including every threshold-ECDSA slot,
resolves `already-locked` without a transaction, so a threshold-ECDSA slot never emits
`KeyRotationLocked`; read the state with `isRotationLocked`, not from events. From an
application, `lockKeyRotation(app, slotId, {wallet, store})` (`/app`) sends the same call as a
durable named wallet transaction; with `relay` in its options the relayer carries it and the
wallet only signs. `rotateKey` refuses a locked slot before signing
(`RotationLockError`, code `locked`). On chain the refusal is the final revert
`RotationLocked()`; `decodeRotationLockRevert` names it, and `decodeKeyRotationLockedLogs`
reads the event.

**Bind a rotation to the epoch you decided at, so a retry is safe.** A plain
`rotateKey(slotId, reason)` rotates whatever epoch is current when it executes, so a retry
after a lost response, or a rotation that lands after someone else's, rotates the next epoch
too. Pass the epoch you read and the call becomes `rotateKeyAtEpoch`:

```ts
const {epoch} = await chain.readers.keyRegistry.getKeySlot(slotId)
await creator.rotateKey(slotId, 'compromised device', {expectedEpoch: epoch})
// A retry after it landed throws StaleEpochError {expectedEpoch, currentEpoch}; nothing is sent.
```

Once the slot has left `expectedEpoch` the rotation is refused as a `StaleEpochError`
(`code` `stale-epoch`, never retryable) naming the expected and current epoch: before
signing when the read already shows it, or decoded from the chain's
`StaleEpoch(expected, current)` revert, with `txHash` when the transaction mined. Read the
slot again and decide whether its current epoch needs rotating. A receipt timeout is not
classified, because the rotation may have landed; repeating the call with the same
`expectedEpoch` resolves it.

**Reshare a threshold-ECDSA slot by keeping at least `k` current members.** Only members
that stay re-deal the key, so a roster that keeps fewer than the current `k` is refused by
every keeper. `reshareKey` checks this before signing (`ReshareRosterError`, code
`keeps-too-few`), and `checkTecdsaReshareRoster` gives the same answer for a proposal you
build yourself. Replacing the whole committee takes two reshares. Newer registries also
revert `TecdsaReshareKeepsTooFew(staying, k)`.

**Watch custody health.** Each keeper answers for its own share with a statement signed by
its operator identity key. `readCustodyHealth` polls every assigned keeper and counts a
statement only when it verifies under the key `NodeRegistry` holds for that operator,
names this chain, slot and operator, and is at most 15 minutes old:

```ts
import {readCustodyHealth} from '@t3foundry/tasra-sdk/chain'

const health = await readCustodyHealth(chain, slotId)
health.committee.margin  // live keepers above k, from NodeRegistry; 0 or less needs a reshare
health.current           // operators whose signed statement shows a share of the current key
health.proven            // at least k of them
health.pending           // operators that have not finished a reshare
health.refused           // unsigned, stale, mismatched or unreachable replies; never counted
```

Liveness, margin and the rotation lock come from the SDK's own chain reads. A keeper's
unsigned reply fields are never used, and a reply whose unsigned fields contradict its
signed statement is refused. `statement.lastFailure` reports the keeper's last failed
reshare of the slot and, when known, the operator id it blamed.

## Keeper administrative capability

`nodeApi.info(keeperUrl)` reports the keeper's optional `admin_auth` field:

| Value | Keeper-reported capability |
|---|---|
| `separate` | Administrative tokens use an independent operator issuer key. |
| `unconfigured` | Administrative routes await operator configuration. |
| absent | The keeper did not report this capability. |

This is service metadata; reading it does not authenticate the keeper or grant
authority. Provisioning, rotation and governance require an administrative token
with the keeper's configured issuer, audience and `kk-admin+jwt` type. Obtain that
token from the operator; its signing seed belongs on the operator's system.

An unconfigured administrative route returns HTTP 503 with
`admin authentication not configured` in the response body. The SDK preserves
that diagnostic in `TasraHttpError.body` and the status in `TasraHttpError.status`.
The operator must configure the administrative issuer before retrying the action.

---

[Back to the README](../README.md) · [Documentation index](README.md)
