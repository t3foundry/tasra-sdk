// The relayer's raw route and the EIP-2612 permit helper built on it.
// A raw call is not a forwarded call: nothing on chain names its envelope, so the caller proves the
// outcome, identical bytes go to ONE provider unless the call is declared replay-safe, and an
// uncertain outcome fences the signer and sends nothing more.
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {concat, createWalletClient, decodeFunctionData, defineChain, encodeAbiParameters, encodeFunctionData, http, keccak256, recoverAddress, sha256, stringToHex, type Address, type Hex} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import type {TasraChainClient} from '../../src/chain/client.js'
import {authenticateApprovedService} from '../../src/chain/serviceIdentity.js'
import type {RelayHttpResponse, RelayTransport} from '../../src/chain/registeredRelay.js'
import {createRawRelaySubmitter, relayEnvelopeDigest, relayEnvelopeHash, relayRawRequestId, RelayRawOutcomeUnknownError, RELAY_ENVELOPE_DOMAIN,
  type RawRelayConfig, type RelayRawAttempt, type RelayRawCall, type RelayRawOutcome} from '../../src/chain/relayRaw.js'
import {allowanceTransaction, erc20PermitAbi, permitOutcomeProof, permitTransaction, reconcileRelayedPermit, signPermitRelayCall, TASRA_TOKEN_PERMIT_DOMAIN, type RelayPermitRecord, type SignedPermit} from '../../src/chain/relayPermit.js'
import type {RelayVoucher, RelayVoucherIntent} from '../../src/chain/relayVoucher.js'
import type {ServiceApproval} from '../../src/chain/services.js'
import {requestHash} from '../../src/oid4vp/binding.js'
import {bytesToHex, hexToBytes} from '../../src/crypto/hex.js'
import {onPausedClock, settledError} from '../support/pausedClock.js'

vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const token = address('22'), spender = address('88'), txHash = hash('33')
const account = privateKeyToAccount(hash('01')), other = privateKeyToAccount(hash('02'))
const chainDef = defineChain({id: 31337, name: 'fixture', nativeCurrency: {name: 'ETH', symbol: 'ETH', decimals: 18}, rpcUrls: {default: {http: ['http://localhost:1']}}})
const approval = (id: string): ServiceApproval => ({chainId: 31337, registry: address('44'), serviceId: hash(id), owner: address('55'), revision: 1n, manifestHash: hash('66'), serviceType: 0})
const json = (status: number, value: unknown, retryAfterMs?: number): RelayHttpResponse => ({status, body: new TextEncoder().encode(JSON.stringify(value)), ...(retryAfterMs !== undefined ? {retryAfterMs} : {})})
const busy = () => json(422, {id: '', state: 'rejected', reason: 'relayer busy: the raw queue is full; retry shortly or submit directly'}, 5)
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b))

beforeEach(() => {
  vi.mocked(authenticateApprovedService).mockReset()
  vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => ({record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-forward', 'relay-raw']}} as Awaited<ReturnType<typeof authenticateApprovedService>>))
})

describe('raw envelope digest and request id', () => {
  it('equals the values the network\'s Rust implementation produces', () => {
    // Pinned in the network's own test (keykeeper-eth relay.rs, `every_envelope_field_moves_the_digest`).
    expect(relayRawRequestId(address('11'), hash('22'))).toBe('0x2bc0e4453d022b3e9e099d968a3291ad16b616abdb07af6b9d3b771b8b35da13')
    // The Rust test pins no envelope literal; these were produced by compiling `relay_envelope_digest`
    // and `relay_raw_request_id` verbatim from that file and running them on the inputs below.
    const data = stringToHex('data')
    const digest = relayEnvelopeDigest(43114, address('01'), data, 100, 1)
    expect(digest).toBe('0x09494edafa2137a4fec85f720b08ae21d6261a417c6720893eb7f938fe73dfd8')
    expect(relayRawRequestId(address('33'), digest)).toBe('0xd88da066775a06d97ba586d819f1cd149946d528a8aada9966306b1650003d88')
    expect(relayEnvelopeDigest((1n << 64n) - 1n, address('ab'), '0x', 1893456000, (1n << 64n) - 1n)).toBe('0x25864e1c71639318ccfe6e03c878d604673b9ab9000541e1ed3784ff10d823cc')
    expect(RELAY_ENVELOPE_DOMAIN).toBe('keykeeper/relay-envelope/v1')
  })

  it('moves with every field and names the signer only in the id', () => {
    const data = stringToHex('data'), base = relayEnvelopeDigest(43114, address('01'), data, 100, 1)
    const moved = [relayEnvelopeDigest(43113, address('01'), data, 100, 1), relayEnvelopeDigest(43114, address('02'), data, 100, 1), relayEnvelopeDigest(43114, address('01'), stringToHex('datb'), 100, 1),
      relayEnvelopeDigest(43114, address('01'), data, 100, 1, 1n), relayEnvelopeDigest(43114, address('01'), data, 101, 1), relayEnvelopeDigest(43114, address('01'), data, 100, 2)]
    expect(new Set([base, ...moved]).size).toBe(7)
    expect(relayRawRequestId(address('11'), base)).not.toBe(relayRawRequestId(address('12'), base))
    expect(() => relayEnvelopeDigest(1n << 64n, address('01'), data, 100, 1)).toThrow(/chain id/)
    expect(() => relayEnvelopeDigest(1, address('01'), data, -1, 1)).toThrow(/deadline/)
    expect(() => relayEnvelopeDigest(1, '0x01' as Address, data, 1, 1)).toThrow(/target/)
  })

  it('is an EIP-191 personal signature over the envelope hash', async () => {
    const inner = relayEnvelopeHash(31337, token, '0x1234', 500, 9)
    // Independent layout: seven 32-byte words, then the personal-message prefix.
    const words = concat([keccak256(stringToHex('keykeeper/relay-envelope/v1')), encodeAbiParameters([{type: 'uint256'}, {type: 'address'}, {type: 'bytes32'}, {type: 'uint256'}, {type: 'uint256'}, {type: 'uint256'}],
      [31337n, token, keccak256('0x1234'), 0n, 500n, 9n])])
    expect(inner).toBe(keccak256(words))
    const digest = relayEnvelopeDigest(31337, token, '0x1234', 500, 9)
    expect(digest).toBe(keccak256(concat([stringToHex('\x19Ethereum Signed Message:\n32'), inner])))
    expect(await recoverAddress({hash: digest, signature: await account.signMessage({message: {raw: inner}})})).toBe(account.address)
  })
})

type Outcome = RelayRawOutcome['state']
/** One wallet, a relayer under the test's control and a proof that reads what the test set. */
function harness() {
  const wallet = createWalletClient({account, chain: chainDef, transport: http('http://localhost:1')})
  const sign = vi.spyOn(wallet, 'signMessage')
  const calls: string[] = [], posts: {url: string; body: Uint8Array}[] = [], persisted: RelayRawAttempt[] = []
  const state = {outcome: 'undecided' as Outcome, status: {state: 'queued'} as Record<string, unknown>, tx: undefined as {to: Address; input: Hex} | undefined}
  const client = {getChainId: vi.fn(async () => 31337), getBlockNumber: vi.fn(async () => 10n),
    getTransaction: vi.fn(async () => { if (!state.tx) throw new Error('transaction not found'); return state.tx }),
    getTransactionReceipt: vi.fn(async () => ({status: 'success'}))}
  const chain = {client} as unknown as TasraChainClient
  const outcome = vi.fn(async (): Promise<RelayRawOutcome> => ({state: state.outcome, blockNumber: '42', blockHash: hash('b4')}))
  const h = {wallet, sign, calls, posts, persisted, state, client, chain, outcome,
    onPost: (_url: string, _body: Uint8Array): RelayHttpResponse => json(202, {id: persisted.at(-1)?.id, state: 'queued'}),
    transport: undefined as unknown as RelayTransport,
    config: (overrides: Partial<RawRelayConfig> = {}): RawRelayConfig => ({approvals: [approval('01'), approval('02')], transport: h.transport, attemptMs: 1, pollMs: 10, timeoutMs: 300,
      persistAttempt: async a => { calls.push('persist'); persisted.push(structuredClone(a)) }, ...overrides}),
    submitter: (overrides: Partial<RawRelayConfig> = {}) => createRawRelaySubmitter(chain, h.config(overrides), wallet),
    call: (overrides: Partial<RelayRawCall> = {}): RelayRawCall => ({to: token, data: '0xd505accf0011', outcome, ...overrides}),
    urls: () => posts.map(p => p.url),
  }
  const exchange = async (url: string, {body}: {body?: Uint8Array}): Promise<RelayHttpResponse> => {
    if (body) { calls.push('post ' + url.split('/v1/relay/')[1]); posts.push({url, body}); return h.onPost(url, body) }
    calls.push('status')
    return json(200, {id: persisted.at(-1)?.id, ...state.status})
  }
  h.transport = {request: vi.fn(), relayExchange: vi.fn(exchange), relayRequest: vi.fn(async (url, options) => (await exchange(url, options)).body)}
  return h
}
const sent = (h: ReturnType<typeof harness>) => vi.mocked(h.transport.relayRequest).mock.calls.length + vi.mocked(h.transport.relayExchange!).mock.calls.length

describe('raw relay submitter', () => {
  it('ends at the relay limit when the application\'s store never returns a record or never confirms one: nothing is sent, and nothing is held', async () => {
    const never = () => new Promise<never>(() => {})
    // The store is asked for an earlier request of this call before the wallet is asked to sign.
    const h = harness(), unread = h.submitter({timeoutMs: 150, resumeAttempt: never})
    const first = await unread.submit(h.call()).catch((e: unknown) => e) as Error
    expect(`${first.name}: ${first.message}`).toBe('Error: Relay deadline exceeded')
    expect(h.sign).not.toHaveBeenCalled()
    // The signed request is stored before any relayer receives it: a store that never confirms keeps it here.
    const unstored = h.submitter({timeoutMs: 150, persistAttempt: never})
    const second = await unstored.submit(h.call()).catch((e: unknown) => e) as Error
    expect(`${second.name}: ${second.message}`).toBe('Error: Relay deadline exceeded')
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(h.posts).toHaveLength(0)
    expect([unread.pendingAttempt(), unstored.pendingAttempt()]).toEqual([undefined, undefined])
  })

  it('persists the signed request before the first POST and sends exactly the relayer\'s raw request', async () => {
    const h = harness()
    h.onPost = () => { h.state.outcome = 'executed'; return json(202, {id: h.persisted[0]!.id, state: 'queued'}) }
    const receipt = await h.submitter().submit(h.call({label: 'permit'}))
    expect(h.calls.slice(0, 2)).toEqual(['persist', 'post raw'])
    const attempt = h.persisted[0]!, body = JSON.parse(new TextDecoder().decode(h.posts[0]!.body)) as Record<string, unknown>
    expect(h.posts[0]!.url).toBe('https://01.example.com/v1/relay/raw')
    expect(body).toEqual(attempt.request)
    expect(Object.keys(body).sort()).toEqual(['data', 'deadline', 'label', 'nonce', 'signature', 'signer', 'to', 'value'])
    expect(body).toMatchObject({to: token, data: '0xd505accf0011', value: '0', signer: account.address, label: 'permit'})
    // The record is plain JSON and rebuilds to the same id and digest.
    expect(JSON.parse(JSON.stringify(attempt))).toEqual(attempt)
    expect(attempt.kind).toBe('raw')
    expect(attempt.digest).toBe(relayEnvelopeDigest(31337, token, '0xd505accf0011', attempt.request.deadline, attempt.request.nonce))
    expect(attempt.id).toBe(relayRawRequestId(account.address, attempt.digest))
    expect(await recoverAddress({hash: attempt.digest, signature: attempt.request.signature})).toBe(account.address)
    expect(Number.isSafeInteger(attempt.request.nonce)).toBe(true)
    expect(receipt).toEqual({id: attempt.id, digest: attempt.digest, blockNumber: '42', blockHash: hash('b4'), finality: 'latest'})
    expect(h.outcome).toHaveBeenCalledWith(expect.objectContaining({attempt, finality: 'latest'}))
  })

  it('asks the proof at the required finality, in a submission and in a reconciliation, and names it in the receipt', async () => {
    const h = harness()
    h.onPost = () => { h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    const receipt = await h.submitter({finality: 'finalized'}).submit(h.call())
    expect(receipt.finality).toBe('finalized')
    // Every reading the proof was asked for, by tag.
    const tags = (proof: typeof h.outcome) => [...new Set((proof.mock.calls as unknown as [{finality: string}][]).map(([context]) => context.finality))]
    expect(tags(h.outcome)).toEqual(['finalized'])
    const g = harness()
    g.state.status = {state: 'unknown'}
    const relay = g.submitter({finality: 'safe', timeoutMs: 300})
    await expect(relay.submit(g.call())).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    const again = vi.fn(g.outcome)
    await relay.reconcile(again)
    expect(again).toHaveBeenCalledWith(expect.objectContaining({finality: 'safe'}))
    expect(tags(g.outcome)).toEqual(['safe'])
  })

  it('signs a fresh envelope nonce for every request and a deadline the relayer accepts', async () => {
    const h = harness()
    h.onPost = () => { h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    const relay = h.submitter(), started = Math.floor(Date.now() / 1000)
    await relay.submit(h.call())
    await relay.submit(h.call({deadlineSecs: 60}))
    const [first, second] = h.persisted
    expect(first!.request.nonce).not.toBe(second!.request.nonce)
    expect(first!.id).not.toBe(second!.id)
    expect(first!.request.deadline - started).toBeGreaterThanOrEqual(300)
    expect(first!.request.deadline - started).toBeLessThanOrEqual(302)
    expect(second!.request.deadline - started).toBeLessThanOrEqual(62)
  })

  it('re-sends the identical bytes to the same provider after a busy refusal', async () => {
    const h = harness()
    let posts = 0
    h.onPost = () => { if (++posts < 3) return busy(); h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    const {result} = await onPausedClock(() => h.submitter({timeoutMs: 60_000}).submit(h.call()))
    expect(result.status).toBe('fulfilled')
    expect(h.urls()).toEqual(Array(3).fill('https://01.example.com/v1/relay/raw'))
    expect(same(h.posts[1]!.body, h.posts[0]!.body) && same(h.posts[2]!.body, h.posts[0]!.body)).toBe(true)
    expect(h.sign).toHaveBeenCalledTimes(1)
  })

  it('never offers a call to a second provider unless it is declared replay-safe', async () => {
    const h = harness()
    h.state.status = {state: 'unknown'}
    const relay = h.submitter({timeoutMs: 200})
    const error = await relay.submit(h.call()).catch((e: unknown) => e) as RelayRawOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(new Set(h.urls())).toEqual(new Set(['https://01.example.com/v1/relay/raw']))
    expect(vi.mocked(authenticateApprovedService)).toHaveBeenCalledTimes(1)
    // A lost POST answer changes nothing: still one provider.
    const g = harness()
    g.onPost = () => { throw new Error('socket hang up') }
    g.state.status = {state: 'unknown'}
    await expect(g.submitter({timeoutMs: 200}).submit(g.call())).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(g.urls()).toEqual(['https://01.example.com/v1/relay/raw'])
  })

  it('offers a replay-safe call to the next provider with the identical bytes', async () => {
    const h = harness()
    h.state.status = {state: 'unknown'}
    h.onPost = url => { if (url.includes('02.example')) h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    await expect(h.submitter().submit(h.call({replaySafe: true}))).resolves.toMatchObject({blockNumber: '42'})
    expect(h.urls()).toEqual(['https://01.example.com/v1/relay/raw', 'https://02.example.com/v1/relay/raw'])
    expect(same(h.posts[0]!.body, h.posts[1]!.body)).toBe(true)
    expect(h.sign).toHaveBeenCalledTimes(1)
  })

  it('ends an uncertain outcome in an error carrying the attempt, then signs and sends nothing more', async () => {
    const h = harness()
    h.state.status = {state: 'failed', reason: 'request expired in queue; not submitted'}
    const relay = h.submitter({timeoutMs: 200})
    const error = await relay.submit(h.call()).catch((e: unknown) => e) as RelayRawOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.attempt).toEqual(h.persisted[0])
    expect(error.attempt).toMatchObject({id: h.persisted[0]!.id, digest: h.persisted[0]!.digest, request: {signature: expect.stringMatching(/^0x[0-9a-f]{130}$/) as string}})
    // The relayer's word is reported, never believed.
    expect(error.message).toContain('relayer reported failed: request expired in queue; not submitted')
    expect(error.message).toContain(error.attempt.id)
    expect(relay.pendingAttempt()).toEqual(error.attempt)
    const before = sent(h), authenticated = vi.mocked(authenticateApprovedService).mock.calls.length
    await expect(relay.submit(h.call())).rejects.toMatchObject({name: 'RelayRawOutcomeUnknownError', attempt: error.attempt})
    await expect(relay.submit(h.call({to: address('77'), replaySafe: true}))).rejects.toMatchObject({name: 'RelayRawOutcomeUnknownError', attempt: error.attempt})
    expect(sent(h)).toBe(before)
    expect(vi.mocked(authenticateApprovedService).mock.calls.length).toBe(authenticated)
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(h.persisted).toHaveLength(1)
    // Only the proof releases the signer, and reconciling sends nothing.
    expect(await relay.reconcile(h.outcome)).toMatchObject({state: 'undecided'})
    expect(relay.pendingAttempt()).toBeDefined()
    h.state.outcome = 'void'
    expect(await relay.reconcile(h.outcome)).toMatchObject({state: 'void', blockNumber: '42'})
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(sent(h)).toBe(before)
  })

  it('does not take a relayer\'s refusal or its mined status for the outcome', async () => {
    const h = harness()
    h.onPost = () => json(422, {id: '', state: 'rejected', reason: 'target/selector not sponsored'})
    const relay = h.submitter({timeoutMs: 200})
    const refused = await relay.submit(h.call()).catch((e: unknown) => e) as Error
    expect(refused).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(refused.message).toContain('relayer refused: target/selector not sponsored')
    expect(h.posts).toHaveLength(1)
    // The proof says the call can no longer execute: only now is the signer free.
    h.state.outcome = 'void'
    await relay.reconcile(h.outcome)
    expect(relay.pendingAttempt()).toBeUndefined()
    // A relayer that claims `mined` proves nothing: the chain read stays undecided.
    const g = harness()
    g.state.status = {state: 'mined', tx_hash: txHash}
    const {result} = await onPausedClock(() => g.submitter({timeoutMs: 5_000}).submit(g.call()))
    expect(settledError(result)).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(g.outcome.mock.calls.length).toBeGreaterThan(3)
  })

  it('reports the relayer\'s transaction only when the chain shows it carrying this exact call', async () => {
    const h = harness()
    h.state.status = {state: 'mined', tx_hash: txHash}
    h.state.outcome = 'executed'
    h.state.tx = {to: token, input: '0xd505accf0011'}
    await expect(h.submitter().submit(h.call())).resolves.toMatchObject({txHash})
    for (const tx of [{to: token, input: '0xd505accf0012' as Hex}, {to: address('77'), input: '0xd505accf0011' as Hex}]) {
      const g = harness()
      g.state.status = {state: 'mined', tx_hash: txHash}
      g.state.outcome = 'executed'
      g.state.tx = tx
      const receipt = await g.submitter().submit(g.call())
      expect(receipt.txHash).toBeUndefined()
      expect(receipt.blockNumber).toBe('42')
    }
  })

  it('does not report a relayer transaction that carries this exact call and reverted', async () => {
    const h = harness()
    h.state.status = {state: 'mined', tx_hash: txHash}
    h.state.outcome = 'executed'
    h.state.tx = {to: token, input: '0xd505accf0011'}
    // The call ran some other way (the proof says so); this transaction did not run it.
    h.client.getTransactionReceipt.mockResolvedValue({status: 'reverted'})
    const receipt = await h.submitter().submit(h.call())
    expect(receipt.txHash).toBeUndefined()
    expect(receipt.blockNumber).toBe('42')
    expect(h.client.getTransactionReceipt).toHaveBeenCalledWith({hash: txHash})
  })

  it('throws a plain error and frees the signer when the proof says the call can no longer execute', async () => {
    const h = harness()
    h.onPost = () => { h.state.outcome = 'void'; return json(202, {state: 'queued'}) }
    const relay = h.submitter()
    const error = await relay.submit(h.call()).catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('Raw relay request can no longer take effect')
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('refuses a malformed proof answer instead of trusting it', async () => {
    const h = harness()
    h.outcome.mockResolvedValue({state: 'executed', blockNumber: 'latest', blockHash: hash('b4')} as RelayRawOutcome)
    await expect(h.submitter({timeoutMs: 200}).submit(h.call())).rejects.toThrow(/Invalid raw relay outcome proof/)
    // A state the contract does not name is no verdict: it neither ends a submission nor frees the signer.
    const g = harness()
    g.state.status = {state: 'unknown'}
    const relay = g.submitter({timeoutMs: 200})
    await expect(relay.submit(g.call())).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    await expect(relay.reconcile(async () => ({state: 'done', blockNumber: '42', blockHash: hash('b4')} as never))).rejects.toThrow(/Invalid raw relay outcome proof/)
    expect(relay.pendingAttempt()?.id).toBe(g.persisted[0]!.id)
    await expect(relay.submit(g.call())).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(g.posts).toHaveLength(1)
  })

  it('skips a provider that does not advertise the raw route', async () => {
    const h = harness()
    vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => ({record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-forward']}} as Awaited<ReturnType<typeof authenticateApprovedService>>))
    await expect(h.submitter().submit(h.call())).rejects.toThrow('No approved relayer authenticated')
    expect(h.posts).toHaveLength(0)
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.persisted).toHaveLength(0)
  })

  it('authenticates the first usable provider before the wallet is asked, and signs and stores nothing when none authenticates', async () => {
    const h = harness()
    vi.mocked(authenticateApprovedService).mockRejectedValue(new Error('registry record revoked'))
    const relay = h.submitter()
    const error = await relay.submit(h.call({replaySafe: true})).catch((e: unknown) => e) as Error
    // A plain error: nothing was signed, so there is no outcome to reconcile.
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('No approved relayer authenticated')
    expect(authenticateApprovedService).toHaveBeenCalledTimes(2)
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.persisted).toHaveLength(0)
    expect(h.client.getBlockNumber).not.toHaveBeenCalled()
    expect(sent(h)).toBe(0)
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('posts the signed request at once to the provider authenticated before the signature, and does not ask a refused provider again', async () => {
    const h = harness()
    vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => {
      h.calls.push(`authenticate ${a.serviceId.slice(2, 4)}`)
      if (a.serviceId === hash('01')) throw new Error('unreachable')
      return {record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-raw']}} as Awaited<ReturnType<typeof authenticateApprovedService>>
    })
    h.onPost = () => { h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    const signer = {signMessage: async (message: {raw: Hex}) => { h.calls.push('sign'); return account.signMessage({message}) }}
    await h.submitter({signer}).submit(h.call({replaySafe: true}))
    expect(h.calls.slice(0, 5)).toEqual(['authenticate 01', 'authenticate 02', 'sign', 'persist', 'post raw'])
    expect(h.urls()).toEqual(['https://02.example.com/v1/relay/raw'])
    expect(h.calls.filter(c => c.startsWith('authenticate'))).toHaveLength(2)
  })

  it('requires durable persistence and a well-formed call', async () => {
    const h = harness()
    expect(() => createRawRelaySubmitter(h.chain, {...h.config(), persistAttempt: undefined as never}, h.wallet)).toThrow(/durable persistence/)
    const relay = h.submitter()
    await expect(relay.submit({to: token, data: '0x1', outcome: h.outcome})).rejects.toThrow(/Invalid raw relay call/)
    await expect(relay.submit({to: token, data: '0x12', outcome: undefined as never})).rejects.toThrow(/Invalid raw relay call/)
    await expect(relay.submit(h.call({deadlineSecs: 3_601}))).rejects.toThrow(/Invalid raw relay call/)
    await expect(h.submitter({signTimeoutMs: 900_000}).submit(h.call({deadlineSecs: 3_000}))).rejects.toThrow(/relayer bound/)
    expect(h.posts).toHaveLength(0)
  })
})

describe('raw relay submitter: limits and hostile answers', () => {
  it('refuses a configuration without approved profiles, a guarded transport or sane limits', () => {
    const h = harness()
    expect(() => createRawRelaySubmitter(h.chain, {...h.config(), transport: {request: vi.fn()} as never}, h.wallet)).toThrow(/guarded RelayTransport/)
    expect(() => createRawRelaySubmitter(h.chain, {...h.config(), approvals: 'https://relayer.example' as never}, h.wallet)).toThrow(/guarded RelayTransport/)
    const bad: Partial<RawRelayConfig>[] = [{approvals: []}, {approvals: [{...approval('01'), serviceType: 1}]}, {maxAttempts: 3}, {maxAttempts: 0}, {timeoutMs: 120_001}, {pollMs: 9}, {attemptMs: 30_001}, {busyRetries: 6},
      {finality: 'pending' as never}, {signTimeoutMs: 0}, {signTimeoutMs: 900_001}, {signer: null as never}, {signer: 'wallet' as never}]
    for (const [index, overrides] of bad.entries()) expect(() => h.submitter(overrides), `case ${index}`).toThrow(/Invalid registered relayer policy/)
    expect(() => h.submitter({sponsorship: {slotId: hash('00'), authorize: async () => ({} as RelayVoucher)}})).toThrow(/Raw relay sponsorship requires/)
    expect(() => relayRawRequestId('0x11' as Address, hash('22'))).toThrow(/Invalid raw relay request identity/)
    expect(() => relayRawRequestId(address('11'), '0x22')).toThrow(/Invalid raw relay request identity/)
  })

  it('refuses another chain before signing', async () => {
    const h = harness()
    h.client.getChainId.mockResolvedValue(43113)
    await expect(h.submitter().submit(h.call())).rejects.toThrow('Relay chain mismatch')
    await expect(harness().submitter({approvals: [{...approval('01'), chainId: 43113}]}).submit(h.call())).rejects.toThrow('Relay chain mismatch')
    expect(h.sign).not.toHaveBeenCalled()
  })

  it('works over a transport that reports no HTTP status', async () => {
    const h = harness()
    let posts = 0
    h.transport = {request: vi.fn(), relayRequest: vi.fn(async (url: string, {body}: {body?: Uint8Array}) => {
      if (!body) return new TextEncoder().encode(JSON.stringify({id: h.persisted[0]!.id, state: 'queued'}))
      h.posts.push({url, body})
      // The first answer is a busy refusal, recognisable by its body alone.
      if (++posts === 1) return busy().body
      h.state.outcome = 'executed'
      return new TextEncoder().encode(JSON.stringify({state: 'queued'}))
    })}
    const {result} = await onPausedClock(() => h.submitter({timeoutMs: 30_000}).submit(h.call()))
    expect(result.status).toBe('fulfilled')
    expect(h.posts).toHaveLength(2)
    expect(same(h.posts[0]!.body, h.posts[1]!.body)).toBe(true)
  })

  it('stops re-sending when the provider stays busy, and sends the same bytes again when the status says busy', async () => {
    const h = harness()
    h.onPost = () => busy()
    const {result} = await onPausedClock(() => h.submitter({timeoutMs: 30_000}).submit(h.call()))
    expect(settledError(result)).toBeInstanceOf(RelayRawOutcomeUnknownError)
    // The first POST and three repeats, all identical, all to one provider.
    expect(h.urls()).toEqual(Array(4).fill('https://01.example.com/v1/relay/raw'))
    expect(h.posts.every(p => same(p.body, h.posts[0]!.body))).toBe(true)
    // Accepted, then reported rejected as busy by the status: one more identical POST.
    const g = harness()
    let posts = 0
    g.state.status = {state: 'rejected', reason: 'relayer busy: the raw queue is full'}
    g.onPost = () => { if (++posts === 2) { g.state.status = {state: 'queued'}; g.state.outcome = 'executed' } return json(202, {state: 'queued'}) }
    const again = await onPausedClock(() => g.submitter({timeoutMs: 30_000}).submit(g.call()))
    expect(again.result.status).toBe('fulfilled')
    expect(g.posts).toHaveLength(2)
    expect(same(g.posts[0]!.body, g.posts[1]!.body)).toBe(true)
    expect(g.sign).toHaveBeenCalledTimes(1)
  })

  it('does not read a status for another request or an oversized one, and keeps asking the proof', async () => {
    for (const reply of [() => json(200, {id: hash('ee'), state: 'failed', tx_hash: txHash}), () => ({status: 200, body: new Uint8Array(4_097)})]) {
      const h = harness()
      vi.mocked(h.transport.relayRequest).mockImplementation(async (url, {body}) => {
        if (body) { h.posts.push({url, body}); return json(202, {state: 'queued'}).body }
        return reply().body
      })
      vi.mocked(h.transport.relayExchange!).mockImplementation(async (url, {body}) => { h.posts.push({url, body: body!}); return json(202, {state: 'queued'}) })
      const {result} = await onPausedClock(() => h.submitter({timeoutMs: 5_000}).submit(h.call()))
      const error = settledError(result) as Error
      expect(error).toBeInstanceOf(RelayRawOutcomeUnknownError)
      // A foreign `failed` is not this request's: nothing of it is reported.
      expect(error.message).not.toContain('relayer reported')
      expect(h.outcome.mock.calls.length).toBeGreaterThan(2)
      expect(h.posts).toHaveLength(1)
    }
  })

  it('moves a replay-safe call on when the first provider\'s status is lost, and not at all once the proof reads executed', async () => {
    const h = harness()
    vi.mocked(h.transport.relayRequest).mockImplementation(async url => { if (url.includes('01.example')) throw new Error('socket hang up'); return json(200, {id: h.persisted[0]!.id, state: 'queued'}).body })
    h.onPost = url => { if (url.includes('02.example')) h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    await expect(h.submitter().submit(h.call({replaySafe: true}))).resolves.toMatchObject({blockNumber: '42'})
    expect(h.urls()).toEqual(['https://01.example.com/v1/relay/raw', 'https://02.example.com/v1/relay/raw'])
    // The first provider's request executes while it is reported unknown: the second provider is never contacted.
    const g = harness(), authenticated = vi.mocked(authenticateApprovedService).mock.calls.length
    g.state.status = {state: 'unknown'}
    let reads = 0
    g.outcome.mockImplementation(async () => ({state: ++reads > 1 ? 'executed' : 'undecided', blockNumber: '42', blockHash: hash('b4')}))
    await expect(g.submitter().submit(g.call({replaySafe: true}))).resolves.toMatchObject({id: expect.any(String) as string})
    expect(g.urls()).toEqual(['https://01.example.com/v1/relay/raw'])
    expect(vi.mocked(authenticateApprovedService).mock.calls.length - authenticated).toBe(1)
  })

  it('reports no transaction when the relayer\'s hash cannot be read, and passes a bounded proof detail on', async () => {
    const h = harness()
    h.state.status = {state: 'mined', tx_hash: txHash}
    h.outcome.mockResolvedValue({state: 'executed', blockNumber: '42', blockHash: hash('b4'), detail: 'x'.repeat(600)})
    const receipt = await h.submitter().submit(h.call())
    expect(receipt.txHash).toBeUndefined()
    const g = harness()
    g.outcome.mockResolvedValue({state: 'undecided', blockNumber: '42', blockHash: hash('b4'), detail: 'y'.repeat(600)})
    g.state.status = {state: 'unknown'}
    const relay = g.submitter({timeoutMs: 200})
    await expect(relay.submit(g.call())).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect((await relay.reconcile(g.outcome))?.detail).toHaveLength(512)
    await expect(relay.reconcile(undefined as never)).rejects.toThrow(/Invalid raw relay reconciliation/)
    await expect(relay.reconcile(g.outcome, 0)).rejects.toThrow(/Invalid raw relay reconciliation/)
    await expect(relay.reconcile(async () => ({state: 'executed', blockNumber: '42', blockHash: hash('b4'), detail: 7} as never))).rejects.toThrow(/Invalid raw relay outcome proof/)
    expect(relay.pendingAttempt()).toBeDefined()
    expect(await harness().submitter().reconcile(g.outcome)).toBeUndefined()
  })
})

describe('raw relay recovery after a restart', () => {
  async function saved() {
    const h = harness()
    h.state.status = {state: 'unknown'}
    await h.submitter({timeoutMs: 150}).submit(h.call()).catch(() => {})
    return JSON.parse(JSON.stringify(h.persisted[0])) as RelayRawAttempt
  }

  it('returns a receipt for an executed attempt without signing or sending', async () => {
    const record = await saved(), h = harness()
    h.state.outcome = 'executed'
    const receipt = await h.submitter({resumeAttempt: async () => record}).submit(h.call())
    expect(receipt).toMatchObject({id: record.id, digest: record.digest, blockNumber: '42'})
    expect(h.sign).not.toHaveBeenCalled()
    expect(sent(h)).toBe(0)
  })

  it('fences an undecided attempt and sends nothing, unless the call is replay-safe', async () => {
    const record = await saved(), h = harness()
    const relay = h.submitter({resumeAttempt: async () => record})
    await expect(relay.submit(h.call())).rejects.toMatchObject({name: 'RelayRawOutcomeUnknownError', attempt: record})
    expect(sent(h)).toBe(0)
    expect(h.sign).not.toHaveBeenCalled()
    // Declared replay-safe: the SAME signed bytes go out again; nothing is signed.
    const g = harness()
    g.onPost = () => { g.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    await expect(g.submitter({resumeAttempt: async () => record}).submit(g.call({replaySafe: true}))).resolves.toMatchObject({id: record.id})
    expect(JSON.parse(new TextDecoder().decode(g.posts[0]!.body))).toEqual(record.request)
    expect(g.sign).not.toHaveBeenCalled()
  })

  it('signs a replacement only when the proof says the old request can no longer execute', async () => {
    const record = await saved(), h = harness()
    // The old request is void (its envelope has expired, say); the proof has nothing against a new one for the same call.
    h.outcome.mockImplementation((async ({attempt}: {attempt: RelayRawAttempt}) => ({state: attempt.id === record.id ? 'void' : h.state.outcome, blockNumber: '42', blockHash: hash('b4')})) as never)
    h.onPost = () => { h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    const receipt = await h.submitter({resumeAttempt: async () => record}).submit(h.call())
    expect(receipt.id).not.toBe(record.id)
    expect(receipt.id).toBe(h.persisted[0]!.id)
    expect(h.sign).toHaveBeenCalledTimes(1)
    expect(h.posts).toHaveLength(1)
  })

  it('neither stores nor sends a replacement when the proof says the call itself can no longer execute', async () => {
    const record = await saved(), h = harness()
    // Void whatever request carries the call: a permit whose nonce is spent reads like this.
    h.state.outcome = 'void'
    const relay = h.submitter({resumeAttempt: async () => record})
    const error = await relay.submit(h.call({replaySafe: true})).catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('Raw relay request can no longer take effect')
    // The proof was asked about the old request and about its replacement.
    expect(h.outcome).toHaveBeenCalledTimes(2)
    expect(h.persisted).toHaveLength(0)
    expect(sent(h)).toBe(0)
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('refuses a persisted request for another chain, signer, target or calldata, each on its own', async () => {
    // Every record below is a consistent, validly signed raw request: only its match with THIS request differs.
    async function consistent(overrides: {chainId?: number; by?: typeof account; to?: Address; data?: Hex} = {}): Promise<RelayRawAttempt> {
      const chainId = overrides.chainId ?? 31337, by = overrides.by ?? account, to = overrides.to ?? token, data = overrides.data ?? '0xd505accf0011'
      const deadline = Math.floor(Date.now() / 1000) + 300, nonce = 7
      const digest = relayEnvelopeDigest(chainId, to, data, deadline, nonce)
      const signature = await by.signMessage({message: {raw: relayEnvelopeHash(chainId, to, data, deadline, nonce)}})
      return {kind: 'raw', chainId, fromBlock: '10', id: relayRawRequestId(by.address, digest), digest, request: {to, data, value: '0', deadline, nonce, signer: by.address, signature, label: ''}}
    }
    const own = await consistent(), h = harness()
    h.state.outcome = 'executed'
    await expect(h.submitter({resumeAttempt: async () => own}).submit(h.call())).resolves.toMatchObject({id: own.id})
    const others: [string, Parameters<typeof consistent>[0]][] = [['chain', {chainId: 1}], ['signer', {by: other}], ['target', {to: address('77')}], ['calldata', {data: '0xd505accf0012'}]]
    for (const [what, overrides] of others) {
      const record = await consistent(overrides), g = harness()
      g.state.outcome = 'executed'
      await expect(g.submitter({resumeAttempt: async () => record}).submit(g.call()), what).rejects.toThrow('Persisted raw relay operation does not match this request')
      expect(g.outcome, what).not.toHaveBeenCalled()
      expect(sent(g), what).toBe(0)
    }
  })

  it('refuses a record that is not the signed request it claims to be', async () => {
    const record = await saved()
    for (const tampered of [{...record, digest: hash('ee')}, {...record, id: hash('ee')}, {...record, request: {...record.request, deadline: record.request.deadline + 1}},
      {...record, request: {...record.request, signer: other.address}}, {...record, request: {...record.request, data: '0xd505accf0012' as Hex}}, {...record, kind: 'forward' as never}]) {
      const h = harness()
      h.state.outcome = 'executed'
      await expect(h.submitter({resumeAttempt: async () => tampered}).submit(h.call())).rejects.toThrow(/does not match this request/)
      expect(h.outcome).not.toHaveBeenCalled()
      expect(sent(h)).toBe(0)
    }
  })
})

describe('raw relay signing limit', () => {
  it('bounds a slow signature separately, extends the deadline by the limit, and tells an abortable signer', async () => {
    const h = harness()
    let aborted: AbortSignal | undefined
    const signMessage = vi.fn((_message: {raw: Hex}, signal: AbortSignal) => { aborted = signal; return new Promise<Hex>(() => {}) })
    const {result, elapsedMs} = await onPausedClock(() => h.submitter({timeoutMs: 5_000, signTimeoutMs: 240_000, signer: {signMessage}}).submit(h.call()))
    expect((settledError(result) as Error).message).toBe('The wallet did not sign the raw relay request within the signing limit')
    expect(elapsedMs).toBe(240_000)
    expect(aborted?.aborted).toBe(true)
    expect(h.persisted).toHaveLength(0)
    expect(sent(h)).toBe(0)
    const g = harness(), started = Date.now()
    g.onPost = () => { g.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    const slow = vi.fn(async (message: {raw: Hex}) => { await new Promise(resolve => setTimeout(resolve, 200_000)); return account.signMessage({message}) })
    const done = await onPausedClock(() => g.submitter({timeoutMs: 5_000, signTimeoutMs: 240_000, signer: {signMessage: slow}}).submit(g.call()), {now: started})
    expect(done.result.status).toBe('fulfilled')
    expect(g.persisted[0]!.request.deadline).toBe(Math.floor(started / 1000) + 300 + 240)
    expect(g.sign).not.toHaveBeenCalled()
  })

  it('accepts only a signature by the wallet account', async () => {
    const h = harness()
    const signMessage = vi.fn(async (message: {raw: Hex}) => other.signMessage({message}))
    await expect(h.submitter({signer: {signMessage}}).submit(h.call())).rejects.toThrow(/not by the relay wallet account/)
    expect(h.persisted).toHaveLength(0)
    expect(sent(h)).toBe(0)
  })
})

describe('raw relay with a per-request voucher', () => {
  const slot = hash('77')
  const intentFor = (digest: Hex, deadline: number): RelayVoucherIntent => ({operation: {chain_id: 31337, slot_id: slot, action: 'relay', payload_digest: sha256(digest), description: 'Sponsor this exact request', exp: deadline},
    operation_sig: `0x${'aa'.repeat(65)}`, delegation: {chain_id: 31337, slot_ids: [slot], actions: ['relay'], delegate: account.address, nonce: 1, exp: deadline + 100, signature: `0x${'bb'.repeat(65)}`},
    message_hex: digest, sponsorship_slot: slot})
  const voucherFor = (digest: Hex): RelayVoucher => {
    const now = Math.floor(Date.now() / 1000)
    return {compound_token: {token_type: 'JWT', seed: hash('01'), epoch: 1, slot_id: slot, vp_hash: hash('02'), holder_hash: hash('03'), rule_hash: hash('04'),
      request_hash: bytesToHex(requestHash(31337, hexToBytes(slot), 'relay', hexToBytes(sha256(digest)))), binding: 'holder_key', verifier_indexes: [0], iat: now, exp: now + 120,
      signatures: [{verifier_index: 0, signature: `0x${'ab'.repeat(64)}`}]}, verifier_proofs: [{verifier_index: 0, operator: account.address, pubkey: hash('05'), proof: []}]}
  }

  it('asks for a raw intent, binds the voucher to the envelope digest and persists it before the raw POST', async () => {
    const h = harness()
    const authorize = vi.fn(async ({attempt}: {attempt: RelayRawAttempt}) => voucherFor(attempt.digest))
    h.onPost = url => {
      const attempt = h.persisted.at(-1)!
      if (url.endsWith('/voucher-intent')) return json(200, intentFor(attempt.digest, attempt.request.deadline))
      h.state.outcome = 'executed'
      return json(202, {state: 'queued'})
    }
    await h.submitter({sponsorship: {slotId: slot, authorize}}).submit(h.call())
    expect(h.calls.slice(0, 4)).toEqual(['persist', 'post voucher-intent', 'persist', 'post raw'])
    const intentBody = JSON.parse(new TextDecoder().decode(h.posts[0]!.body)) as Record<string, unknown>
    expect(intentBody).toEqual({kind: 'raw', ...h.persisted[0]!.request})
    expect(h.persisted[1]!.voucher).toBeDefined()
    expect(h.persisted[1]!.request).toEqual(h.persisted[0]!.request)
    expect(JSON.parse(new TextDecoder().decode(h.posts[1]!.body))).toEqual({...h.persisted[0]!.request, voucher: h.persisted[1]!.voucher})
  })

  it('keeps its order: the request is signed and stored before a provider is authenticated, because the voucher binds it', async () => {
    const h = harness()
    const authorize = vi.fn(async ({attempt}: {attempt: RelayRawAttempt}) => voucherFor(attempt.digest))
    vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => {
      h.calls.push(`authenticate ${a.serviceId.slice(2, 4)}`)
      return {record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-raw']}} as Awaited<ReturnType<typeof authenticateApprovedService>>
    })
    h.onPost = url => {
      const attempt = h.persisted.at(-1)!
      if (url.endsWith('/voucher-intent')) return json(200, intentFor(attempt.digest, attempt.request.deadline))
      h.state.outcome = 'executed'
      return json(202, {state: 'queued'})
    }
    const signer = {signMessage: async (message: {raw: Hex}) => { h.calls.push('sign'); return account.signMessage({message}) }}
    await h.submitter({sponsorship: {slotId: slot, authorize}, signer}).submit(h.call())
    expect(h.calls.slice(0, 6)).toEqual(['sign', 'persist', 'authenticate 01', 'post voucher-intent', 'persist', 'post raw'])
    // With no provider the signed request is already stored, as before; nothing carried it anywhere.
    const g = harness()
    vi.mocked(authenticateApprovedService).mockRejectedValue(new Error('registry record revoked'))
    const error = await g.submitter({sponsorship: {slotId: slot, authorize}}).submit(g.call()).catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('No approved relayer authenticated')
    expect(g.sign).toHaveBeenCalledTimes(1)
    expect(g.persisted).toHaveLength(1)
    expect(sent(g)).toBe(0)
  })

  it('refuses an intent or a voucher bound to the request id instead of the envelope digest', async () => {
    const h = harness()
    const authorize = vi.fn(async ({attempt}: {attempt: RelayRawAttempt}) => voucherFor(attempt.digest))
    h.onPost = () => { const attempt = h.persisted.at(-1)!; return json(200, intentFor(attempt.id, attempt.request.deadline)) }
    const relay = h.submitter({sponsorship: {slotId: slot, authorize}, timeoutMs: 200})
    const error = await relay.submit(h.call()).catch((e: unknown) => e) as Error
    // The intent request carried the signature: the outcome is the chain's to tell, and the signer is fenced.
    expect(error).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toContain('Relay voucher intent does not bind this request and sponsorship slot')
    expect(authorize).not.toHaveBeenCalled()
    expect(h.urls()).toEqual(['https://01.example.com/v1/relay/voucher-intent'])
    const g = harness()
    g.onPost = () => { const attempt = g.persisted.at(-1)!; return json(200, intentFor(attempt.digest, attempt.request.deadline)) }
    const wrong = vi.fn(async ({attempt}: {attempt: RelayRawAttempt}) => voucherFor(attempt.id))
    await expect(g.submitter({sponsorship: {slotId: slot, authorize: wrong}, timeoutMs: 200}).submit(g.call())).rejects.toThrow(/Relay voucher does not bind this request/)
    expect(g.urls()).toEqual(['https://01.example.com/v1/relay/voucher-intent'])
  })
})

describe('EIP-2612 permit for the raw route', () => {
  const separatorOf = (name: string, version: string, verifyingContract: Address) => keccak256(encodeAbiParameters([{type: 'bytes32'}, {type: 'bytes32'}, {type: 'bytes32'}, {type: 'uint256'}, {type: 'address'}],
    [keccak256(stringToHex('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')), keccak256(stringToHex(name)), keccak256(stringToHex(version)), 31337n, verifyingContract]))
  function tokenChain(domain = {name: 'Tasra Network Token', version: '1'}) {
    const state = {nonce: 5n, allowance: 0n, head: {number: 100n, hash: hash('c1'), timestamp: 1_000n},
      /** The time of a block read by number; the head's when unset. */
      timeOf: undefined as ((block: bigint) => bigint) | undefined,
      /** The token's `Approval(owner, spender)` logs, and the transactions they are in. */
      approvals: [] as {blockNumber: bigint; value: bigint; transactionHash: Hex}[], txs: new Map<Hex, {to: Address | null; input: Hex}>()}
    const reads: {functionName: string; blockNumber?: bigint}[] = []
    const client = {getChainId: vi.fn(async () => 31337),
      getBlock: vi.fn(async (query: {blockTag?: string; blockNumber?: bigint}) => query.blockNumber !== undefined && state.timeOf ? {number: query.blockNumber, hash: hash('c0'), timestamp: state.timeOf(query.blockNumber)} : state.head),
      getLogs: vi.fn(async ({fromBlock, toBlock}: {address: Address; args: {owner: Address; spender: Address}; fromBlock: bigint; toBlock: bigint; strict: boolean}) =>
        state.approvals.filter(l => l.blockNumber >= fromBlock && l.blockNumber <= toBlock).map(l => ({transactionHash: l.transactionHash, blockNumber: l.blockNumber, args: {owner: account.address, spender, value: l.value}}))),
      getTransaction: vi.fn(async ({hash: id}: {hash: Hex}) => { const tx = state.txs.get(id); if (!tx) throw new Error('transaction not found'); return tx }),
      readContract: vi.fn(async ({functionName, blockNumber}: {functionName: string; blockNumber?: bigint}) => {
        reads.push({functionName, blockNumber})
        return functionName === 'DOMAIN_SEPARATOR' ? separatorOf(domain.name, domain.version, token) : functionName === 'nonces' ? state.nonce : state.allowance
      })}
    const wallet = createWalletClient({account, chain: chainDef, transport: http('http://localhost:1')})
    return {state, reads, client, chain: {client} as unknown as TasraChainClient, wallet, sign: vi.spyOn(wallet, 'signTypedData')}
  }
  const deadline = Math.floor(Date.now() / 1000) + 900
  /** A permit for 700 at nonce 5 that the token refuses after second 2000, and the raw request that carries it. */
  const signedPermit: SignedPermit = {token, owner: account.address, spender, value: '700', nonce: '5', deadline: 2_000, v: 27, r: hash('a1'), s: hash('a2')}
  const permitData = encodeFunctionData({abi: erc20PermitAbi, functionName: 'permit', args: [account.address, spender, 700n, 2_000n, 27, hash('a1'), hash('a2')]})
  const asked = (fromBlock = '90') => ({fromBlock, request: {to: token, data: permitData}}) as RelayRawAttempt

  it('signs the exact amount and deadline under the token\'s domain and splits the signature into v, r, s', async () => {
    const t = tokenChain()
    const call = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 1_234_567n, deadline})
    expect(TASRA_TOKEN_PERMIT_DOMAIN).toEqual({name: 'Tasra Network Token', version: '1'})
    expect(call.to).toBe(token)
    expect(call.replaySafe).toBe(true)
    expect(call.data.slice(0, 10)).toBe('0xd505accf')
    const {functionName, args} = decodeFunctionData({abi: erc20PermitAbi, data: call.data})
    expect(functionName).toBe('permit')
    const [owner, to, value, until, v, r, s] = args as [Address, Address, bigint, bigint, number, Hex, Hex]
    expect([owner, to, value, until]).toEqual([account.address, spender, 1_234_567n, BigInt(deadline)])
    expect(call.permit).toEqual({token, owner: account.address, spender, value: '1234567', nonce: '5', deadline, v, r, s})
    // The digest the token itself checks (EIP-2612), built here from the standard's own layout.
    const struct = keccak256(encodeAbiParameters([{type: 'bytes32'}, {type: 'address'}, {type: 'address'}, {type: 'uint256'}, {type: 'uint256'}, {type: 'uint256'}],
      [keccak256(stringToHex('Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)')), account.address, spender, 1_234_567n, 5n, BigInt(deadline)]))
    const digest = keccak256(concat(['0x1901', separatorOf('Tasra Network Token', '1', token), struct]))
    expect([27, 28]).toContain(v)
    expect(await recoverAddress({hash: digest, signature: {r, s, v: BigInt(v)}})).toBe(account.address)
  })

  it('refuses a token whose domain differs before the wallet is asked, and signs another token under a passed domain', async () => {
    const t = tokenChain({name: 'Another Token', version: '2'})
    await expect(signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 1n, deadline})).rejects.toThrow(/does not sign permits under this EIP-712 domain/)
    expect(t.sign).not.toHaveBeenCalled()
    const call = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 1n, deadline, domain: {name: 'Another Token', version: '2'}})
    const [, , , , v, r, s] = decodeFunctionData({abi: erc20PermitAbi, data: call.data}).args as [Address, Address, bigint, bigint, number, Hex, Hex]
    const struct = keccak256(encodeAbiParameters([{type: 'bytes32'}, {type: 'address'}, {type: 'address'}, {type: 'uint256'}, {type: 'uint256'}, {type: 'uint256'}],
      [keccak256(stringToHex('Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)')), account.address, spender, 1n, 5n, BigInt(deadline)]))
    expect(await recoverAddress({hash: keccak256(concat(['0x1901', separatorOf('Another Token', '2', token), struct])), signature: {r, s, v: BigInt(v)}})).toBe(account.address)
  })

  it('refuses a past deadline, a zero spender and a signature by another account', async () => {
    const t = tokenChain()
    await expect(signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 1n, deadline: Math.floor(Date.now() / 1000) - 1})).rejects.toThrow(/Invalid permit request/)
    await expect(signPermitRelayCall(t.chain, t.wallet, {token, spender: address('00'), value: 1n, deadline})).rejects.toThrow(/Invalid permit request/)
    await expect(signPermitRelayCall(t.chain, t.wallet, {token, spender, value: -1n, deadline})).rejects.toThrow(/Invalid permit request/)
    const foreign = {signTypedData: async (typed: unknown) => other.signTypedData(typed as never)}
    await expect(signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 1n, deadline, signer: foreign})).rejects.toThrow(/not by the wallet account/)
    const controller = new AbortController()
    const pending = signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 1n, deadline, signal: controller.signal, signer: {signTypedData: () => new Promise<Hex>(() => {})}})
    controller.abort(new Error('stop signing'))
    await expect(pending).rejects.toThrow('stop signing')
  })

  it('accepts a wallet signature with a 0/1 recovery byte, and refuses another chain or a block without a hash', async () => {
    const t = tokenChain()
    const compact = {signTypedData: async (typed: unknown) => { const full = await account.signTypedData(typed as never); return `${full.slice(0, 130)}${full.endsWith('1b') ? '00' : '01'}` as Hex }}
    const call = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 5n, deadline, signer: compact})
    expect([27, 28]).toContain(call.permit.v)
    const plain = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 5n, deadline})
    expect(call.data).toBe(plain.data)
    t.client.getChainId.mockResolvedValue(43113)
    await expect(signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 5n, deadline})).rejects.toThrow('Permit chain mismatch')
    t.client.getBlock.mockResolvedValue({number: 100n, timestamp: 1_000n} as never)
    await expect(call.outcome({attempt: {fromBlock: '90', request: {to: call.to, data: call.data}} as RelayRawAttempt, finality: 'latest', signal: new AbortController().signal})).rejects.toThrow(/no hash/)
  })

  it('refuses a signature whose recovery byte names no signer, or that is not a signature', async () => {
    const t = tokenChain()
    const withByte = (byte: string) => ({signTypedData: async (typed: unknown) => `${(await account.signTypedData(typed as never)).slice(0, 130)}${byte}` as Hex})
    for (const byte of ['1d', '02', 'ff']) await expect(signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 5n, deadline, signer: withByte(byte)}), byte).rejects.toThrow('The permit signature is not by the wallet account')
    for (const signature of ['0x1234', `0x${'zz'.repeat(65)}`, 7, undefined]) {
      await expect(signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 5n, deadline, signer: {signTypedData: async () => signature as Hex}}), String(signature)).rejects.toThrow('The permit signature is not by the wallet account')
    }
  })

  it('proves the outcome from the nonce and the allowance read at one block', async () => {
    const t = tokenChain()
    const proof = permitOutcomeProof(t.chain, signedPermit)
    const read = () => proof({attempt: asked(), finality: 'finalized', signal: new AbortController().signal})
    // Nonce unchanged, deadline not passed.
    expect(await read()).toEqual({state: 'undecided', blockNumber: '100', blockHash: hash('c1')})
    expect(t.client.getBlock).toHaveBeenCalledWith({blockTag: 'finalized'})
    expect(t.reads).toEqual([{functionName: 'nonces', blockNumber: 100n}, {functionName: 'allowance', blockNumber: 100n}])
    // The allowance already being the permitted amount proves nothing while the nonce is unchanged.
    t.state.allowance = 700n
    expect(await read()).toEqual({state: 'undecided', blockNumber: '100', blockHash: hash('c1')})
    // Nonce spent and the allowance is the permitted amount: executed, without reading a log.
    t.state.nonce = 6n; t.state.allowance = 700n
    expect(await read()).toEqual({state: 'executed', blockNumber: '100', blockHash: hash('c1')})
    expect(t.client.getLogs).not.toHaveBeenCalled()
    // Nonce unchanged at a block past the deadline: it can never execute. At the deadline itself it still can.
    t.state.nonce = 5n; t.state.allowance = 0n
    t.state.head = {number: 101n, hash: hash('c2'), timestamp: 2_000n}
    expect(await read()).toEqual({state: 'undecided', blockNumber: '101', blockHash: hash('c2')})
    t.state.head = {number: 102n, hash: hash('c3'), timestamp: 2_001n}
    expect(await read()).toEqual({state: 'void', blockNumber: '102', blockHash: hash('c3')})
    // The allowance alone never proves execution.
    t.state.allowance = 700n
    expect(await read()).toMatchObject({state: 'void'})
    // A block that reads BELOW the signed nonce (an older final block, a reorganised chain) has not run the permit
    // either: undecided while the deadline is open, void once the block is past it.
    t.state.nonce = 4n
    t.state.head = {number: 103n, hash: hash('c4'), timestamp: 2_000n}
    expect(await read()).toMatchObject({state: 'undecided', blockNumber: '103'})
    t.state.head = {number: 104n, hash: hash('c5'), timestamp: 2_001n}
    expect(await read()).toEqual({state: 'void', blockNumber: '104', blockHash: hash('c5')})
    expect(t.client.getLogs).not.toHaveBeenCalled()
  })

  it('decides a spent nonce with another allowance from the token\'s own approval log for the permitted amount', async () => {
    const t = tokenChain()
    const read = () => permitOutcomeProof(t.chain, signedPermit)({attempt: asked('90'), finality: 'latest', signal: new AbortController().signal})
    t.state.nonce = 6n
    // The permit ran and the allowance was used since: the token logged the approval in the window.
    t.state.allowance = 0n
    t.state.approvals = [{blockNumber: 95n, value: 700n, transactionHash: hash('d1')}]
    expect(await read()).toEqual({state: 'executed', blockNumber: '100', blockHash: hash('c1')})
    const query = t.client.getLogs.mock.calls[0]![0]
    expect(query).toMatchObject({address: token, args: {owner: account.address, spender}, fromBlock: 90n, toBlock: 100n, strict: true})
    expect((query as unknown as {event: {name: string}}).event.name).toBe('Approval')
    // Whoever sent that transaction, and through whatever contract: it is not read. A signed permit runs for anyone who submits it.
    expect(t.client.getTransaction).not.toHaveBeenCalled()
  })

  it('reads a spent nonce as void when the token\'s log of the permitted amount is not found in the blocks searched, and says that this does not show whether the permit ran', async () => {
    const t = tokenChain()
    const read = () => permitOutcomeProof(t.chain, signedPermit)({attempt: asked('90'), finality: 'latest', signal: new AbortController().signal})
    const spent = {state: 'void', blockNumber: '100', blockHash: hash('c1'), detail: 'The permit nonce is spent, so this permit can no longer set the allowance, and the allowance is not the permitted amount. The token\'s log of its approval was not found in the blocks of its lifetime, which does not show whether it ran; only a new permit can set the allowance'}
    t.state.nonce = 6n; t.state.allowance = 5n
    // Nothing approved this spender in the window.
    expect(await read()).toEqual(spent)
    expect(t.client.getLogs).toHaveBeenCalledTimes(1)
    // Another permit of the owner spent the nonce: its log carries another amount and is not this permit.
    t.state.approvals = [{blockNumber: 95n, value: 5n, transactionHash: hash('d1')}, {blockNumber: 96n, value: 701n, transactionHash: hash('d2')}, {blockNumber: 97n, value: 699n, transactionHash: hash('d3')}]
    expect(await read()).toEqual(spent)
    // An approval before the request was signed, or after the block read, is outside the window.
    t.state.approvals = [{blockNumber: 89n, value: 700n, transactionHash: hash('d3')}, {blockNumber: 101n, value: 700n, transactionHash: hash('d3')}]
    expect(await read()).toEqual(spent)
    // The first and the last block of the window are inside it.
    for (const blockNumber of [90n, 100n]) {
      t.state.approvals = [{blockNumber, value: 700n, transactionHash: hash('d3')}]
      expect(await read(), `block ${blockNumber}`).toMatchObject({state: 'executed'})
    }
    expect(t.client.getTransaction).not.toHaveBeenCalled()
  })

  it('reads the logs newest first in requests of 2000 blocks, from the block read back to the request\'s block, and stops at the approval', async () => {
    const t = tokenChain()
    const read = (fromBlock: string) => permitOutcomeProof(t.chain, signedPermit)({attempt: asked(fromBlock), finality: 'latest', signal: new AbortController().signal})
    const ranges = () => t.client.getLogs.mock.calls.map(([q]) => [q.fromBlock, q.toBlock])
    t.state.nonce = 6n; t.state.allowance = 0n
    t.state.head = {number: 4_500n, hash: hash('c1'), timestamp: 1_000n}
    expect(await read('0')).toMatchObject({state: 'void'})
    expect(ranges()).toEqual([[2_501n, 4_500n], [501n, 2_500n], [0n, 500n]])
    // Found in the second request: the third is not made.
    t.client.getLogs.mockClear()
    t.state.approvals = [{blockNumber: 2_100n, value: 700n, transactionHash: hash('d1')}]
    expect(await read('0')).toMatchObject({state: 'executed', blockNumber: '4500'})
    expect(ranges()).toEqual([[2_501n, 4_500n], [501n, 2_500n]])
    // A window that ends on a request boundary makes no empty request; one block is one request.
    t.client.getLogs.mockClear()
    t.state.approvals = []
    t.state.head = {number: 3_999n, hash: hash('c1'), timestamp: 1_000n}
    expect(await read('0')).toMatchObject({state: 'void'})
    expect(await read('3999')).toMatchObject({state: 'void'})
    expect(ranges()).toEqual([[2_000n, 3_999n], [0n, 1_999n], [3_999n, 3_999n]])
  })

  it('releases the signer on a spent nonce whose lifetime holds more than 10000 blocks: void, and the detail says the lifetime was not searched', async () => {
    const t = tokenChain()
    const read = (fromBlock: string) => permitOutcomeProof(t.chain, signedPermit)({attempt: asked(fromBlock), finality: 'latest', signal: new AbortController().signal})
    const beyond = {state: 'void', blockNumber: '10001', blockHash: hash('c1'),
      detail: 'The permit nonce is spent, so this permit can no longer set the allowance. Its lifetime holds more blocks than are searched and was not searched: the permit may have run and its allowance been used since'}
    t.state.nonce = 6n; t.state.allowance = 0n
    t.state.head = {number: 10_001n, hash: hash('c1'), timestamp: 1_000n}
    // The token logged the permit long ago: it is not looked for, and the answer does not claim that the permit never ran.
    t.state.approvals = [{blockNumber: 0n, value: 700n, transactionHash: hash('d1')}]
    expect(await read('0')).toEqual(beyond)
    expect(t.client.getLogs).not.toHaveBeenCalled()
    // Exactly 10000 blocks back is still read, in six requests, and says what the log says.
    t.state.approvals = []
    expect(await read('1')).toEqual({state: 'void', blockNumber: '10001', blockHash: hash('c1'), detail: 'The permit nonce is spent, so this permit can no longer set the allowance, and the allowance is not the permitted amount. The token\'s log of its approval was not found in the blocks of its lifetime, which does not show whether it ran; only a new permit can set the allowance'})
    expect(t.client.getLogs).toHaveBeenCalledTimes(6)
    // A block read BEFORE the request's own block (an older final block) cannot hold its transaction.
    t.client.getLogs.mockClear()
    expect(await read('10002')).toEqual(beyond)
    expect(t.client.getLogs).not.toHaveBeenCalled()
    // An amount equal to the allowance is executed however old the request is.
    t.state.allowance = 700n
    expect(await read('0')).toMatchObject({state: 'executed'})
  })

  it('looks for the approval in the blocks of the permit\'s own lifetime, whatever the age of the record, and in no block past its deadline', async () => {
    const t = tokenChain()
    const read = (fromBlock = '90') => permitOutcomeProof(t.chain, signedPermit)({attempt: asked(fromBlock), finality: 'latest', signal: new AbortController().signal})
    const ranges = () => t.client.getLogs.mock.calls.map(([q]) => [q.fromBlock, q.toBlock])
    // The token took the permit up to block 95 (second 2000, its deadline); the block read is 20000 blocks on.
    t.state.timeOf = block => block <= 95n ? 2_000n : 2_001n
    t.state.head = {number: 20_095n, hash: hash('c1'), timestamp: 2_001n}
    t.state.nonce = 6n; t.state.allowance = 0n
    // It ran in the last block of its lifetime and its allowance was used since: proven however old the record is.
    t.state.approvals = [{blockNumber: 95n, value: 700n, transactionHash: hash('d1')}]
    expect(await read()).toEqual({state: 'executed', blockNumber: '20095', blockHash: hash('c1')})
    expect(ranges()).toEqual([[90n, 95n]])
    // The lifetime's end is found by halving on block times: a handful of reads for 20000 blocks.
    expect(t.client.getBlock.mock.calls.filter(([q]) => q.blockNumber !== undefined).length).toBeLessThanOrEqual(16)
    // An approval of that amount in a block past the deadline is not this permit's: the token refused the permit there.
    t.state.approvals = [{blockNumber: 96n, value: 700n, transactionHash: hash('d2')}]
    const later = await read()
    expect(later).toMatchObject({state: 'void', blockNumber: '20095'})
    expect(later.detail).toContain('was not found in the blocks of its lifetime, which does not show whether it ran')
    // A node that returns no logs for the blocks that hold the approval: still void (the nonce is spent, which the chain shows), and the detail claims nothing about a log it did not see.
    t.state.approvals = []
    expect((await read()).detail).toContain('does not show whether it ran')
    // No block of the record is inside the lifetime (it was stored after the deadline): nothing is searched.
    t.client.getLogs.mockClear()
    t.state.timeOf = () => 2_001n
    expect(await read()).toMatchObject({state: 'void'})
    expect(t.client.getLogs).not.toHaveBeenCalled()
    // A lifetime of exactly 10000 blocks is searched, one more is not.
    t.state.timeOf = block => block <= 10_090n ? 2_000n : 2_001n
    t.state.approvals = [{blockNumber: 10_090n, value: 700n, transactionHash: hash('d1')}]
    expect(await read()).toMatchObject({state: 'executed'})
    t.state.timeOf = block => block <= 10_091n ? 2_000n : 2_001n
    t.state.approvals = [{blockNumber: 10_091n, value: 700n, transactionHash: hash('d1')}]
    t.client.getLogs.mockClear()
    expect((await read()).detail).toContain('Its lifetime holds more blocks than are searched and was not searched')
    expect(t.client.getLogs).not.toHaveBeenCalled()
  })

  it('names the transaction that gave the allowance in force: the newest approval up to the block read, when it covers the amount', async () => {
    const t = tokenChain(), of = {token, owner: account.address, spender}
    const given = (atLeast: bigint, upTo: bigint) => allowanceTransaction(t.chain, of, atLeast, upTo)
    const ranges = () => t.client.getLogs.mock.calls.map(([q]) => [q.fromBlock, q.toBlock])
    // Two approvals in one range of blocks: the later one set the allowance.
    t.state.approvals = [{blockNumber: 50n, value: 900n, transactionHash: hash('d1')}, {blockNumber: 60n, value: 700n, transactionHash: hash('d2')}]
    expect(await given(700n, 100n)).toBe(hash('d2'))
    expect(ranges()).toEqual([[0n, 100n]])
    // Up to an earlier block, the approval before it did.
    expect(await given(700n, 59n)).toBe(hash('d1'))
    // The newest one set less than the amount: no older one is named in its place.
    expect(await given(701n, 100n)).toBeUndefined()
    t.state.approvals = [{blockNumber: 3_000n, value: 900n, transactionHash: hash('d1')}, {blockNumber: 6_000n, value: 700n, transactionHash: hash('d2')}]
    expect(await given(701n, 7_000n)).toBeUndefined()
    // The last 10000 blocks are read, newest first, and no block before them.
    t.client.getLogs.mockClear()
    t.state.approvals = [{blockNumber: 10_000n, value: 700n, transactionHash: hash('d3')}]
    expect(await given(700n, 20_000n)).toBe(hash('d3'))
    expect(ranges()).toEqual([[18_001n, 20_000n], [16_001n, 18_000n], [14_001n, 16_000n], [12_001n, 14_000n], [10_001n, 12_000n], [10_000n, 10_000n]])
    expect(await given(700n, 20_001n)).toBeUndefined()
    expect(t.client.getLogs).toHaveBeenLastCalledWith(expect.objectContaining({address: token, args: {owner: account.address, spender}}))
  })

  it('ends for good on a spent nonce beyond the window: the submitter that held the request is released and signs again', async () => {
    const t = tokenChain(), h = harness()
    const call = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 700n, deadline})
    h.state.status = {state: 'unknown'}
    const relay = h.submitter({timeoutMs: 150, approvals: [approval('01')]})
    await expect(relay.submit(call)).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    // Much later: the nonce is spent, the allowance is another amount, and the request's block is more than 10000 blocks back.
    t.state.nonce = 6n; t.state.allowance = 5n
    t.state.head = {number: 20_000n, hash: hash('c9'), timestamp: 1_000n}
    const read = await relay.reconcile(call.outcome)
    expect(read).toMatchObject({state: 'void', blockNumber: '20000', detail: expect.stringMatching(/was not searched/) as unknown})
    expect(relay.pendingAttempt()).toBeUndefined()
    expect(t.client.getLogs).not.toHaveBeenCalled()
  })

  it('answers about its own permit only, and refuses a malformed permit', async () => {
    const t = tokenChain()
    const proof = permitOutcomeProof(t.chain, signedPermit)
    const ask = (attempt: unknown) => proof({attempt: attempt as RelayRawAttempt, finality: 'latest', signal: new AbortController().signal})
    for (const attempt of [undefined, {}, {fromBlock: '90'}, {fromBlock: '90', request: {to: address('77'), data: permitData}}, {fromBlock: '90', request: {to: token, data: `${permitData.slice(0, -2)}ff`}},
      {fromBlock: '0x5a', request: {to: token, data: permitData}}, {fromBlock: '', request: {to: token, data: permitData}}, {fromBlock: '-1', request: {to: token, data: permitData}}]) {
      await expect(ask(attempt), JSON.stringify(attempt)).rejects.toThrow('The permit outcome proof was asked about another request')
    }
    expect(t.client.getBlock).not.toHaveBeenCalled()
    await expect(ask({fromBlock: '90', request: {to: token.toUpperCase().replace('0X', '0x'), data: permitData.toUpperCase().replace('0X', '0x')}})).resolves.toMatchObject({state: 'undecided'})
    const bad: Partial<SignedPermit>[] = [{token: '0x22' as Address}, {owner: '0x01' as Address}, {spender: 'spender' as Address}, {value: '-1'}, {value: '0x2bc'}, {nonce: ''}, {nonce: '5.0'},
      {deadline: 2_000.5}, {deadline: -1}, {v: 26}, {v: 0}, {r: '0xa1'}, {s: hash('a2').slice(0, -1) as Hex}]
    for (const overrides of bad) expect(() => permitOutcomeProof(t.chain, {...signedPermit, ...overrides}), JSON.stringify(overrides)).toThrow(/Invalid permit/)
    expect(() => permitOutcomeProof(t.chain, undefined as never)).toThrow(/Invalid permit/)
    for (const v of [27, 28]) expect(() => permitOutcomeProof(t.chain, {...signedPermit, v})).not.toThrow()
  })

  describe('a stored record, judged under the token\'s own separator', () => {
    const another = {name: 'Another Token', version: '2'}
    const unsigned = 'The stored permit record is not signed by its owner for its nonce'
    /** Relay a permit signed under `domain` for the token of `t`, and return what a store would hold for it. */
    async function stored(t: ReturnType<typeof tokenChain>, domain?: {name: string; version: string}): Promise<RelayPermitRecord> {
      const h = harness()
      const call = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 700n, deadline, ...(domain ? {domain} : {})})
      h.onPost = () => { t.state.nonce = 6n; t.state.allowance = 700n; return json(202, {state: 'queued'}) }
      await h.submitter().submit(call)
      return {attempt: h.persisted[0]!, permit: call.permit}
    }

    it('settles the record of a token with another domain name, before and after its permit ran', async () => {
      const t = tokenChain(another), record = await stored(t, another)
      t.reads.length = 0
      expect(await reconcileRelayedPermit(t.chain, record)).toMatchObject({state: 'executed', blockNumber: '100', blockHash: hash('c1')})
      // The separator is the token's own, read from the chain; nothing else names the domain.
      expect(t.reads.filter(read => read.functionName === 'DOMAIN_SEPARATOR')).toHaveLength(1)
      expect(vi.mocked(t.client.readContract).mock.calls.find(([query]) => query.functionName === 'DOMAIN_SEPARATOR')![0]).toMatchObject({address: token})
      t.state.nonce = 5n; t.state.allowance = 0n
      expect(await reconcileRelayedPermit(t.chain, record)).toMatchObject({state: 'undecided'})
      t.state.head = {...t.state.head, timestamp: BigInt(deadline) + 1n}
      expect(await reconcileRelayedPermit(t.chain, record)).toMatchObject({state: 'void'})
    })

    it('refuses a record whose permit the token would not accept: signed under one domain, for a token that answers another separator', async () => {
      // Signed for the Tasra token's domain; the token at that address signs permits under another one.
      const tasra = tokenChain(), record = await stored(tasra)
      await expect(reconcileRelayedPermit(tokenChain(another).chain, record)).rejects.toThrow(unsigned)
      // And the other way round.
      const elsewhere = tokenChain(another), foreign = await stored(elsewhere, another)
      await expect(reconcileRelayedPermit(tokenChain().chain, foreign)).rejects.toThrow(unsigned)
      // Each is accepted where its token answers the separator it was signed under.
      expect(await reconcileRelayedPermit(tasra.chain, record)).toMatchObject({state: 'executed'})
      expect(await reconcileRelayedPermit(elsewhere.chain, foreign)).toMatchObject({state: 'executed'})
      // A nonce the signature does not cover stays refused under any separator.
      await expect(reconcileRelayedPermit(elsewhere.chain, {...foreign, permit: {...foreign.permit, nonce: '6'}})).rejects.toThrow(unsigned)
    })

    it('ends with its time limit when the token does not answer its separator, and passes on a read that fails', async () => {
      const t = tokenChain(another), record = await stored(t, another)
      const answer = t.client.readContract.getMockImplementation() as (query: {functionName: string; blockNumber?: bigint}) => Promise<bigint | Hex>
      vi.mocked(t.client.readContract).mockImplementation(query => query.functionName === 'DOMAIN_SEPARATOR' ? new Promise(() => {}) : answer(query))
      const started = Date.now()
      await expect(reconcileRelayedPermit(t.chain, record, 60)).rejects.toThrow('Relay deadline exceeded')
      expect(Date.now() - started).toBeLessThan(2_000)
      vi.mocked(t.client.readContract).mockImplementation(async query => { if (query.functionName === 'DOMAIN_SEPARATOR') throw new Error('execution reverted'); return answer(query) })
      await expect(reconcileRelayedPermit(t.chain, record)).rejects.toThrow('execution reverted')
    })
  })

  it('relays a permit on the raw route, to a second provider if need be, and proves it from the token', async () => {
    const t = tokenChain(), h = harness()
    const call = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 700n, deadline, label: 'allowance'})
    h.state.status = {state: 'unknown'}
    h.onPost = url => { if (url.includes('02.example')) { t.state.nonce = 6n; t.state.allowance = 700n }; return json(202, {state: 'queued'}) }
    const receipt = await h.submitter().submit(call)
    expect(h.urls()).toEqual(['https://01.example.com/v1/relay/raw', 'https://02.example.com/v1/relay/raw'])
    expect(JSON.parse(new TextDecoder().decode(h.posts[0]!.body))).toMatchObject({to: token, data: call.data, label: 'allowance'})
    expect(receipt).toMatchObject({blockNumber: '100', blockHash: hash('c1'), finality: 'latest'})
  })

  it('releases the signer when the permit\'s nonce was spent otherwise: a plain error, and a new permit can be signed', async () => {
    const t = tokenChain(), h = harness()
    const call = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 700n, deadline})
    h.state.status = {state: 'unknown'}
    // Another permit of the owner ran first: the nonce is spent and the allowance is that permit's.
    h.onPost = () => { t.state.nonce = 6n; t.state.allowance = 5n; return json(202, {state: 'queued'}) }
    const relay = h.submitter({approvals: [approval('01')]})
    const error = await relay.submit(call).catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('Raw relay request can no longer take effect')
    expect(relay.pendingAttempt()).toBeUndefined()
    // The logs were read from the block the request was signed at to the block the outcome was read at.
    expect(t.client.getLogs.mock.calls[0]![0]).toMatchObject({fromBlock: 10n, toBlock: 100n})
    // The signer is free: a new permit at the token's current nonce is signed and relayed.
    const again = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 700n, deadline})
    expect(again.permit.nonce).toBe('6')
    h.onPost = () => { t.state.nonce = 7n; t.state.allowance = 700n; return json(202, {state: 'queued'}) }
    await expect(relay.submit(again)).resolves.toMatchObject({blockNumber: '100', blockHash: hash('c1')})
    expect(h.sign).toHaveBeenCalledTimes(2)
  })

  it('confirms a permit that executed and whose allowance was used before the outcome was read', async () => {
    const t = tokenChain(), h = harness()
    const call = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 700n, deadline})
    h.state.status = {state: 'unknown'}
    h.onPost = () => {
      t.state.nonce = 6n; t.state.allowance = 0n
      t.state.approvals = [{blockNumber: 50n, value: 700n, transactionHash: hash('d1')}]
      t.state.txs.set(hash('d1'), {to: token, input: call.data})
      return json(202, {state: 'queued'})
    }
    const relay = h.submitter({approvals: [approval('01')]})
    await expect(relay.submit(call)).resolves.toMatchObject({blockNumber: '100', blockHash: hash('c1')})
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('does not send a permit again after a restart once its nonce is spent otherwise', async () => {
    const t = tokenChain(), h = harness()
    const call = await signPermitRelayCall(t.chain, t.wallet, {token, spender, value: 700n, deadline})
    h.state.status = {state: 'unknown'}
    // Sent, and nothing known when the process stops: the nonce has not moved.
    await expect(h.submitter({timeoutMs: 150, approvals: [approval('01')]}).submit(call)).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    const record = JSON.parse(JSON.stringify(h.persisted[0])) as RelayRawAttempt
    // After the restart the nonce is spent, and the allowance is not this permit's.
    t.state.nonce = 6n; t.state.allowance = 5n
    const g = harness()
    const relay = g.submitter({resumeAttempt: async () => record})
    const error = await relay.submit(call).catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('Raw relay request can no longer take effect')
    expect(sent(g)).toBe(0)
    expect(g.persisted).toHaveLength(0)
    expect(relay.pendingAttempt()).toBeUndefined()
  })
})

// Every input check below is driven alone: each case is refused by ONE condition, so a check that
// stops working cannot hide behind its neighbour.
describe('raw relay: each check on its own', () => {
  const slot = hash('77')
  /** A consistent raw request for the harness's call, validly signed by `by`. */
  async function signedRaw({by = account, deadline = Math.floor(Date.now() / 1000) + 300}: {by?: typeof account; deadline?: number} = {}): Promise<RelayRawAttempt> {
    const to = token, data = '0xd505accf0011' as Hex, nonce = 7
    const digest = relayEnvelopeDigest(31337, to, data, deadline, nonce)
    const signature = await by.signMessage({message: {raw: relayEnvelopeHash(31337, to, data, deadline, nonce)}})
    return {kind: 'raw', chainId: 31337, fromBlock: '10', id: relayRawRequestId(account.address, digest), digest, request: {to, data, value: '0', deadline, nonce, signer: account.address, signature, label: ''}}
  }
  const intentFor = (digest: Hex, deadline: number): RelayVoucherIntent => ({operation: {chain_id: 31337, slot_id: slot, action: 'relay', payload_digest: sha256(digest), description: 'Sponsor this exact request', exp: deadline},
    operation_sig: `0x${'aa'.repeat(65)}`, delegation: {chain_id: 31337, slot_ids: [slot], actions: ['relay'], delegate: account.address, nonce: 1, exp: deadline + 100, signature: `0x${'bb'.repeat(65)}`},
    message_hex: digest, sponsorship_slot: slot})
  const voucherFor = (digest: Hex): RelayVoucher => {
    const now = Math.floor(Date.now() / 1000)
    return {compound_token: {token_type: 'JWT', seed: hash('01'), epoch: 1, slot_id: slot, vp_hash: hash('02'), holder_hash: hash('03'), rule_hash: hash('04'),
      request_hash: bytesToHex(requestHash(31337, hexToBytes(slot), 'relay', hexToBytes(sha256(digest)))), binding: 'holder_key', verifier_indexes: [0], iat: now, exp: now + 120,
      signatures: [{verifier_index: 0, signature: `0x${'ab'.repeat(64)}`}]}, verifier_proofs: [{verifier_index: 0, operator: account.address, pubkey: hash('05'), proof: []}]}
  }
  /** Valid JSON padded with spaces to `size` bytes: only its length is wrong. */
  const padded = (value: unknown, size: number) => { const bytes = new Uint8Array(size).fill(0x20); bytes.set(new TextEncoder().encode(JSON.stringify(value))); return bytes }
  const calldata = (bytes: number) => `0xd505accf${'ab'.repeat(bytes)}` as Hex

  it('refuses calldata that is not whole bytes of hex in the envelope hash', () => {
    for (const data of ['0x1', '0xzz', 'data', '']) expect(() => relayEnvelopeHash(31337, token, data as Hex, 100, 1), data).toThrow('Invalid relay envelope target or calldata')
  })

  it.each<[string, (record: RelayRawAttempt) => unknown]>([
    ['no request', r => ({...r, request: undefined})],
    ['a start block that is no number', r => ({...r, fromBlock: 'latest'})],
    ['a target that is no text', r => ({...r, request: {...r.request, to: 5}})],
    ['a signer that is no text', r => ({...r, request: {...r.request, signer: 5}})],
    ['calldata that is no text', r => ({...r, request: {...r.request, data: 5}})],
    ['a native value', r => ({...r, request: {...r.request, value: '1'}})],
    ['a deadline that is text', r => ({...r, request: {...r.request, deadline: String(r.request.deadline)}})],
    ['a nonce that is text', r => ({...r, request: {...r.request, nonce: String(r.request.nonce)}})],
    ['a negative nonce', r => ({...r, request: {...r.request, nonce: -1}})],
    ['a label that is no text', r => ({...r, request: {...r.request, label: 5}})],
    ['a signature that is not hex', r => ({...r, request: {...r.request, signature: `0x${'zz'.repeat(65)}`}})],
  ])('refuses a persisted record with %s before the proof is asked', async (_what, tamper) => {
    const h = harness()
    h.state.outcome = 'executed'
    const record = tamper(await signedRaw()) as RelayRawAttempt
    await expect(h.submitter({resumeAttempt: async () => record}).submit(h.call())).rejects.toThrow('Persisted raw relay operation does not match this request')
    expect(h.outcome).not.toHaveBeenCalled()
    expect(h.sign).not.toHaveBeenCalled()
    expect(sent(h)).toBe(0)
  })

  it('refuses a persisted record signed by another key under the wallet account\'s name, and resumes the wallet\'s own', async () => {
    const h = harness()
    h.state.outcome = 'executed'
    const forged = await signedRaw({by: other})
    await expect(h.submitter({resumeAttempt: async () => forged}).submit(h.call())).rejects.toThrow('Persisted raw relay operation does not match this request')
    expect(h.outcome).not.toHaveBeenCalled()
    const own = await signedRaw()
    await expect(h.submitter({resumeAttempt: async () => own}).submit(h.call())).resolves.toMatchObject({id: own.id})
  })

  it('refuses a proof answer with a missing or mistyped member, each on its own, and stays fenced', async () => {
    const h = harness()
    h.state.status = {state: 'unknown'}
    const relay = h.submitter({timeoutMs: 200})
    await expect(relay.submit(h.call())).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    const good = {state: 'executed', blockNumber: '42', blockHash: hash('b4')}
    const bad: [string, unknown][] = [['nothing', null], ['a function carrying the members', Object.assign(() => {}, good)], ['a block number that is no text', {...good, blockNumber: 42}],
      ['a block hash that is no text', {...good, blockHash: [hash('b4')]}], ['a block hash of another length', {...good, blockHash: '0x1234'}]]
    for (const [what, answer] of bad) {
      await expect(relay.reconcile(async () => answer as never), what).rejects.toThrow('Invalid raw relay outcome proof')
      expect(relay.pendingAttempt(), what).toBeDefined()
    }
    await expect(relay.reconcile(async () => good as never)).resolves.toEqual(good)
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('refuses a reconciliation limit that is fractional or over two minutes', async () => {
    const h = harness()
    h.state.status = {state: 'unknown'}
    const relay = h.submitter({timeoutMs: 200})
    await expect(relay.submit(h.call())).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    const asked = vi.fn(async (): Promise<RelayRawOutcome> => ({state: 'executed', blockNumber: '42', blockHash: hash('b4')}))
    for (const limit of [1.5, 120_001]) await expect(relay.reconcile(asked, limit), String(limit)).rejects.toThrow('Invalid raw relay reconciliation')
    expect(asked).not.toHaveBeenCalled()
    await expect(relay.reconcile(asked, 120_000)).resolves.toMatchObject({state: 'executed'})
  })

  it('requires a transport that can also read the registry', () => {
    const h = harness()
    expect(() => createRawRelaySubmitter(h.chain, {...h.config(), transport: {relayRequest: vi.fn()} as never}, h.wallet)).toThrow(/guarded RelayTransport/)
  })

  it.each<[string, Partial<RawRelayConfig>]>([
    ['more than sixteen providers', {approvals: Array.from({length: 17}, (_, i) => approval((i + 1).toString(16).padStart(2, '0')))}],
    ['a fractional number of attempts', {maxAttempts: 1.5}],
    ['more than three attempts', {approvals: ['01', '02', '03', '04'].map(approval), maxAttempts: 4}],
    ['a fractional relay budget', {timeoutMs: 1.5}],
    ['no relay budget', {timeoutMs: 0}],
    ['a fractional poll interval', {pollMs: 10.5}],
    ['a fractional provider window', {attemptMs: 1.5}],
    ['no provider window', {attemptMs: 0}],
    ['a fractional busy budget', {busyRetries: 1.5}],
    ['a negative busy budget', {busyRetries: -1}],
  ])('refuses a configuration with %s', (_what, overrides) => {
    expect(() => harness().submitter(overrides)).toThrow('Invalid registered relayer policy')
  })

  it('accepts every limit at its bound', () => {
    const sixteen = Array.from({length: 16}, (_, i) => approval((i + 1).toString(16).padStart(2, '0')))
    expect(() => harness().submitter({approvals: sixteen, maxAttempts: 3, timeoutMs: 120_000, pollMs: 10, attemptMs: 30_000, busyRetries: 5, signTimeoutMs: 900_000})).not.toThrow()
    expect(() => harness().submitter({maxAttempts: 1, timeoutMs: 1, attemptMs: 1, busyRetries: 0, signTimeoutMs: 1})).not.toThrow()
  })

  it.each<[string, unknown]>([
    ['no call', undefined],
    ['a target that is no address', {to: '0x22', data: '0xd505accf0011'}],
    ['a replay-safety that is no boolean', {to: token, data: '0xd505accf0011', replaySafe: 'yes'}],
    ['a fractional deadline', {to: token, data: '0xd505accf0011', deadlineSecs: 60.5}],
    ['a deadline under 30 s', {to: token, data: '0xd505accf0011', deadlineSecs: 29}],
  ])('refuses %s before anything is read', async (_what, call) => {
    const h = harness()
    await expect(h.submitter().submit((call ? {outcome: h.outcome, ...call} : call) as never)).rejects.toThrow('Invalid raw relay call')
    expect(h.client.getChainId).not.toHaveBeenCalled()
    expect(vi.mocked(authenticateApprovedService)).not.toHaveBeenCalled()
    expect(h.sign).not.toHaveBeenCalled()
  })

  it('accepts a deadline at each bound', async () => {
    for (const deadlineSecs of [30, 3_000]) {
      const h = harness()
      h.onPost = () => { h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
      await expect(h.submitter().submit(h.call({deadlineSecs})), String(deadlineSecs)).resolves.toMatchObject({blockNumber: '42'})
    }
  })

  it('refuses a chain other than the wallet\'s when the node and every approval agree on it', async () => {
    const h = harness()
    h.client.getChainId.mockResolvedValue(43113)
    await expect(h.submitter({approvals: [{...approval('01'), chainId: 43113}]}).submit(h.call())).rejects.toThrow('Relay chain mismatch')
    expect(h.sign).not.toHaveBeenCalled()
    expect(vi.mocked(authenticateApprovedService)).not.toHaveBeenCalled()
  })

  it('accepts a signature only as 65 bytes of hex text', async () => {
    const valid = (message: {raw: Hex}) => account.signMessage({message})
    const shapes: [string, (signature: Hex) => unknown][] = [['a list holding the signature', s => [s]], ['66 bytes', s => `${s}00`], ['text that is not hex', () => `0x${'zz'.repeat(65)}`]]
    for (const [what, shape] of shapes) {
      const h = harness()
      await expect(h.submitter({signer: {signMessage: async message => shape(await valid(message)) as Hex}}).submit(h.call()), what).rejects.toThrow('The raw relay signature is not by the relay wallet account')
      expect(h.persisted, what).toHaveLength(0)
      expect(sent(h), what).toBe(0)
    }
  })

  it('reads no transaction when the relayer named none', async () => {
    const h = harness()
    h.state.tx = {to: token, input: '0xd505accf0011'}
    h.onPost = () => { h.state.outcome = 'executed'; return json(202, {id: h.persisted[0]!.id, state: 'queued'}) }
    const receipt = await h.submitter().submit(h.call())
    expect(receipt.txHash).toBeUndefined()
    expect(h.client.getTransaction).not.toHaveBeenCalled()
  })

  it('neither stores nor sends a request larger than the relayer reads', async () => {
    const h = harness()
    await expect(h.submitter().submit(h.call({data: calldata(33_000)}))).rejects.toThrow('Relay request too large')
    expect(h.persisted).toHaveLength(0)
    expect(sent(h)).toBe(0)
  })

  it('does not ask for approval on a sponsor intent larger than the relayer may send', async () => {
    const h = harness()
    const authorize = vi.fn(async ({attempt}: {attempt: RelayRawAttempt}) => voucherFor(attempt.digest))
    // The intent itself is valid: only its size is not.
    h.onPost = () => { const attempt = h.persisted.at(-1)!; return {status: 200, body: padded(intentFor(attempt.digest, attempt.request.deadline), 65_537)} }
    const error = await h.submitter({sponsorship: {slotId: slot, authorize}, timeoutMs: 200}).submit(h.call()).catch((e: unknown) => e) as Error
    expect(error).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toContain('Relay voucher intent too large')
    expect(authorize).not.toHaveBeenCalled()
    expect(h.urls()).toEqual(['https://01.example.com/v1/relay/voucher-intent'])
  })

  it('does not send a request that its voucher makes larger than the relayer reads', async () => {
    const h = harness()
    const authorize = vi.fn(async ({attempt}: {attempt: RelayRawAttempt}) => voucherFor(attempt.digest))
    h.onPost = () => { const attempt = h.persisted.at(-1)!; return json(200, intentFor(attempt.digest, attempt.request.deadline)) }
    const error = await h.submitter({sponsorship: {slotId: slot, authorize}, timeoutMs: 200}).submit(h.call({data: calldata(32_400)})).catch((e: unknown) => e) as Error
    expect(error.message).toContain('Relay request too large')
    // The bare request fitted and was stored; with the voucher it does not, and it is neither stored again nor sent.
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(h.persisted).toHaveLength(1)
    expect(h.urls()).toEqual(['https://01.example.com/v1/relay/voucher-intent'])
  })

  it('ends at the relay limit when the session key never answers: nothing is sent, and the signer is free', async () => {
    const h = harness()
    let prove = (): Promise<unknown> => new Promise(() => {})
    const grant = {generation: 1, voucher: {}, tokenHash: hash('aa'), exp: 0, prove: () => prove()}
    const session = {chainId: 31337, slotId: slot, current: () => grant, acquire: async () => grant, invalidate: vi.fn(), close: vi.fn()}
    const relay = h.submitter({timeoutMs: 150, session: session as never})
    const error = await relay.submit(h.call()).catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(h.posts).toHaveLength(0)
    expect(relay.pendingAttempt()).toBeUndefined()
    prove = async () => ({signature: '0x00'})
    h.state.outcome = 'executed'
    expect((await relay.submit(h.call())).id).toBe(h.persisted.at(-1)!.id)
  })

  it('does not send a request that a session voucher makes larger than the relayer reads', async () => {
    const h = harness()
    const grant = {generation: 1, voucher: {pad: 'x'.repeat(66_000)}, tokenHash: hash('aa'), exp: 0, prove: async () => ({signature: '0x00'})}
    const session = {chainId: 31337, slotId: slot, current: () => grant, acquire: async () => grant, invalidate: vi.fn(), close: vi.fn()}
    const relay = h.submitter({session: session as never})
    const error = await relay.submit(h.call()).catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('Relay request too large')
    expect(sent(h)).toBe(0)
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('ignores a status larger than the relayer may send, whatever it says', async () => {
    const h = harness()
    let reads = 0
    // This request's own id, a final state and valid JSON: only the size is wrong.
    vi.mocked(h.transport.relayRequest).mockImplementation(async () => padded({id: h.persisted[0]!.id, state: 'failed', reason: 'nonce too low'}, 4_097))
    h.outcome.mockImplementation(async () => ({state: ++reads > 3 ? 'executed' : 'undecided', blockNumber: '42', blockHash: hash('b4')}))
    const {result} = await onPausedClock(() => h.submitter({timeoutMs: 5_000}).submit(h.call()))
    // Nothing of the oversized answer is acted on: the request keeps being watched until the proof reads executed.
    expect(result.status).toBe('fulfilled')
    expect(reads).toBe(4)
    expect(h.posts).toHaveLength(1)
  })

  it('does not ask for approval when the signed request is about to expire', async () => {
    const h = harness()
    const authorize = vi.fn(async ({attempt}: {attempt: RelayRawAttempt}) => voucherFor(attempt.digest))
    // 30 s left: less than the time kept to relay the request once sponsorship is approved.
    const record = await signedRaw({deadline: Math.floor(Date.now() / 1000) + 30})
    h.onPost = () => json(200, intentFor(record.digest, record.request.deadline))
    const error = await h.submitter({sponsorship: {slotId: slot, authorize}, resumeAttempt: async () => record, timeoutMs: 200}).submit(h.call({replaySafe: true})).catch((e: unknown) => e) as Error
    expect(error.message).toContain('The signed raw request expires before sponsorship could be approved')
    expect(authorize).not.toHaveBeenCalled()
    expect(h.urls()).toEqual(['https://01.example.com/v1/relay/voucher-intent'])
    expect(h.sign).not.toHaveBeenCalled()
  })

  it('leaves a provider whose status is lost at once when another can take a replay-safe call', async () => {
    const h = harness()
    let lost = 0
    vi.mocked(h.transport.relayRequest).mockImplementation(async url => { if (url.includes('01.example')) { lost++; throw new Error('socket hang up') } return json(200, {id: h.persisted[0]!.id, state: 'queued'}).body })
    h.onPost = url => { if (url.includes('02.example')) h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    const {result, elapsedMs} = await onPausedClock(() => h.submitter({attemptMs: 5_000, timeoutMs: 30_000}).submit(h.call({replaySafe: true})))
    expect(result.status).toBe('fulfilled')
    // One lost answer is enough: the provider's window is not waited out.
    expect(lost).toBe(1)
    expect(elapsedMs).toBeLessThan(5_000)
    expect(h.urls()).toEqual(['https://01.example.com/v1/relay/raw', 'https://02.example.com/v1/relay/raw'])
  })

  it('reports a call the proof reads executed although its provider refused the request', async () => {
    const h = harness()
    h.onPost = () => { h.state.outcome = 'executed'; return json(422, {id: '', state: 'rejected', reason: 'identity budget exhausted'}) }
    await expect(h.submitter().submit(h.call())).resolves.toMatchObject({blockNumber: '42', blockHash: hash('b4')})
    expect(h.posts).toHaveLength(1)
  })
})

describe('EIP-2612 permit request: each check on its own', () => {
  const deadline = Math.floor(Date.now() / 1000) + 900
  it.each<[string, Record<string, unknown>]>([
    ['a token that is no address', {token: '0x22'}],
    ['a spender that is no address', {spender: '0x88'}],
    ['an amount that is no bigint', {value: 5}],
    ['an amount above uint256', {value: 1n << 256n}],
    ['a fractional deadline', {deadline: deadline + 0.5}],
    ['a domain name that is no text', {domain: {name: 5, version: '1'}}],
    ['an empty domain name', {domain: {name: '', version: '1'}}],
    ['a domain name over 256 characters', {domain: {name: 'T'.repeat(257), version: '1'}}],
    ['a domain version that is no text', {domain: {name: 'Tasra Network Token', version: 1}}],
    ['an empty domain version', {domain: {name: 'Tasra Network Token', version: ''}}],
    ['a domain version over 32 characters', {domain: {name: 'Tasra Network Token', version: '1'.repeat(33)}}],
  ])('refuses %s before the chain or the wallet is asked', async (_what, overrides) => {
    const getChainId = vi.fn(async () => 31337), readContract = vi.fn()
    const wallet = createWalletClient({account, chain: chainDef, transport: http('http://localhost:1')})
    const sign = vi.spyOn(wallet, 'signTypedData')
    await expect(signPermitRelayCall({client: {getChainId, readContract}} as unknown as TasraChainClient, wallet, {token, spender, value: 1n, deadline, ...overrides} as never)).rejects.toThrow('Invalid permit request')
    expect(getChainId).not.toHaveBeenCalled()
    expect(readContract).not.toHaveBeenCalled()
    expect(sign).not.toHaveBeenCalled()
  })
})

describe('raw relay: what can fail without sending, done on its own', () => {
  const slot = hash('77')
  const intentOf = (digest: Hex, deadline: number): RelayVoucherIntent => ({operation: {chain_id: 31337, slot_id: slot, action: 'relay', payload_digest: sha256(digest), description: 'Sponsor this exact request', exp: deadline},
    operation_sig: `0x${'aa'.repeat(65)}`, delegation: {chain_id: 31337, slot_ids: [slot], actions: ['relay'], delegate: account.address, nonce: 1, exp: deadline + 100, signature: `0x${'bb'.repeat(65)}`},
    message_hex: digest, sponsorship_slot: slot})
  const voucherOf = (digest: Hex): RelayVoucher => {
    const now = Math.floor(Date.now() / 1000)
    return {compound_token: {token_type: 'JWT', seed: hash('01'), epoch: 1, slot_id: slot, vp_hash: hash('02'), holder_hash: hash('03'), rule_hash: hash('04'),
      request_hash: bytesToHex(requestHash(31337, hexToBytes(slot), 'relay', hexToBytes(sha256(digest)))), binding: 'holder_key', verifier_indexes: [0], iat: now, exp: now + 120,
      signatures: [{verifier_index: 0, signature: `0x${'ab'.repeat(64)}`}]}, verifier_proofs: [{verifier_index: 0, operator: account.address, pubkey: hash('05'), proof: []}]}
  }

  it('authenticates the first usable provider and signs, stores and sends nothing', async () => {
    const h = harness()
    vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => {
      h.calls.push(`authenticate ${a.serviceId.slice(2, 4)}`)
      if (a.serviceId === hash('01')) throw new Error('registry record revoked')
      return {record: {endpoint: `https://${a.serviceId.slice(2, 4)}.example.com`}, manifest: {capabilities: ['relay-raw']}} as Awaited<ReturnType<typeof authenticateApprovedService>>
    })
    const relay = h.submitter()
    await expect(relay.ready()).resolves.toBeUndefined()
    expect(h.calls).toEqual(['authenticate 01', 'authenticate 02'])
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.persisted).toHaveLength(0)
    expect(sent(h)).toBe(0)
    // The block the next request's outcome is read from is fixed here, once.
    expect(h.client.getBlockNumber).toHaveBeenCalledTimes(1)
    expect(relay.pendingAttempt()).toBeUndefined()
  })

  it('hands the submission that follows what it established: nothing is authenticated or read again before the request is sent', async () => {
    for (const mode of ['a relay session or none', 'per-request sponsorship'] as const) {
      const h = harness()
      const authorize = vi.fn(async ({attempt}: {attempt: RelayRawAttempt}) => voucherOf(attempt.digest))
      h.onPost = url => {
        const attempt = h.persisted.at(-1)!
        if (url.endsWith('/voucher-intent')) return json(200, intentOf(attempt.digest, attempt.request.deadline))
        h.state.outcome = 'executed'
        return json(202, {state: 'queued'})
      }
      // The first provider does not authenticate: the second is the one `ready()` settles on.
      vi.mocked(authenticateApprovedService).mockImplementation(async (_, a) => {
        if (a.serviceId === hash('01')) throw new Error('registry record revoked')
        return {record: {endpoint: 'https://02.example.com'}, manifest: {capabilities: ['relay-raw']}} as Awaited<ReturnType<typeof authenticateApprovedService>>
      })
      const relay = h.submitter(mode === 'per-request sponsorship' ? {sponsorship: {slotId: slot, authorize}} : {})
      await relay.ready()
      // From here every check `ready()` made would fail: a signature given in between must not be lost to one of them.
      vi.mocked(authenticateApprovedService).mockReset()
      vi.mocked(authenticateApprovedService).mockRejectedValue(new Error('registry unreachable'))
      h.client.getChainId.mockRejectedValue(new Error('rpc unreachable'))
      h.client.getBlockNumber.mockRejectedValue(new Error('rpc unreachable'))
      h.client.getBlockNumber.mockClear()
      await expect(relay.submit(h.call()), mode).resolves.toMatchObject({blockNumber: '42'})
      expect(vi.mocked(authenticateApprovedService), mode).not.toHaveBeenCalled()
      expect(h.client.getBlockNumber, mode).not.toHaveBeenCalled()
      expect(h.persisted[0]!.fromBlock, mode).toBe('10')
      expect(new Set(h.urls().map(url => new URL(url).host)), mode).toEqual(new Set(['02.example.com']))
    }
  })

  it('serves one submission only, and not one that starts more than fifteen minutes later', async () => {
    const h = harness()
    h.onPost = () => { h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    const relay = h.submitter()
    const authenticated = () => vi.mocked(authenticateApprovedService).mock.calls.length
    await relay.ready()
    expect([authenticated(), h.client.getBlockNumber.mock.calls.length]).toEqual([1, 1])
    await relay.submit(h.call())
    expect([authenticated(), h.client.getBlockNumber.mock.calls.length]).toEqual([1, 1])
    // The next submission was not prepared: it authenticates and reads the block itself.
    await relay.submit(h.call())
    expect([authenticated(), h.client.getBlockNumber.mock.calls.length]).toEqual([2, 2])
    const clock = vi.spyOn(Date, 'now')
    try {
      const t0 = Date.now()
      // Exactly fifteen minutes later the preparation still serves.
      await relay.ready()
      clock.mockReturnValue(t0 + 900_000)
      await relay.submit(h.call())
      expect([authenticated(), h.client.getBlockNumber.mock.calls.length]).toEqual([3, 3])
      // One millisecond more and it does not.
      clock.mockReturnValue(t0)
      await relay.ready()
      clock.mockReturnValue(t0 + 900_001)
      await relay.submit(h.call())
      expect([authenticated(), h.client.getBlockNumber.mock.calls.length]).toEqual([5, 5])
    } finally { clock.mockRestore() }
  })

  it('presents again, before the request is signed, when the session voucher lapsed while the wallet was busy', async () => {
    const h = harness()
    h.onPost = () => { h.state.outcome = 'executed'; return json(202, {state: 'queued'}) }
    const grant = {generation: 1, voucher: {}, tokenHash: hash('aa'), exp: 0, prove: async () => ({signature: '0x00'})}
    let held: typeof grant | undefined
    const acquire = vi.fn(async () => { h.calls.push('present'); held = grant; return grant })
    const session = {chainId: 31337, slotId: slot, current: () => held, acquire, invalidate: vi.fn(), close: vi.fn()}
    const relay = h.submitter({session: session as never})
    h.sign.mockImplementation((async (args: Parameters<typeof account.signMessage>[0]) => { h.calls.push('sign'); return account.signMessage(args) }) as never)
    await relay.ready()
    held = undefined
    await relay.submit(h.call())
    expect(h.calls.slice(0, 5)).toEqual(['present', 'present', 'sign', 'persist', 'post raw'])
    // A voucher still in hand is not presented again.
    h.calls.length = 0
    await relay.ready()
    await relay.submit(h.call())
    expect(h.calls.slice(0, 3)).toEqual(['sign', 'persist', 'post raw'])
  })

  it('fails with a plain error when no provider authenticates, or on another chain', async () => {
    const h = harness()
    vi.mocked(authenticateApprovedService).mockRejectedValue(new Error('registry record revoked'))
    const error = await h.submitter().ready().catch((e: unknown) => e) as Error
    expect(error).not.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.message).toBe('No approved relayer authenticated')
    const g = harness()
    g.client.getChainId.mockResolvedValue(43113)
    vi.mocked(authenticateApprovedService).mockClear()
    await expect(g.submitter().ready()).rejects.toThrow('Relay chain mismatch')
    expect(vi.mocked(authenticateApprovedService)).not.toHaveBeenCalled()
  })

  it('holds a usable session voucher when it returns: it presents if none is in hand, and not again', async () => {
    const h = harness()
    const grant = {generation: 1, voucher: {}, tokenHash: hash('aa'), exp: 0, prove: async () => ({signature: '0x00'})}
    let held: typeof grant | undefined
    const acquire = vi.fn(async (context: {intent: (body: Uint8Array, signal: AbortSignal) => Promise<Uint8Array>; signal: AbortSignal}) => {
      // The presentation asks the authenticated provider's own intent route.
      await context.intent(new TextEncoder().encode('{}'), context.signal)
      held = grant
      return grant
    })
    const session = {chainId: 31337, slotId: slot, current: () => held, acquire, invalidate: vi.fn(), close: vi.fn()}
    const relay = h.submitter({session: session as never})
    await relay.ready()
    expect(acquire).toHaveBeenCalledTimes(1)
    expect(h.urls()).toEqual(['https://01.example.com/v1/relay/voucher-session-intent'])
    await relay.ready()
    expect(acquire).toHaveBeenCalledTimes(1)
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.persisted).toHaveLength(0)
    // A presentation that fails is the caller's error, as it is: nothing was signed for it.
    const g = harness()
    const failing = {chainId: 31337, slotId: slot, current: () => undefined, acquire: async () => { throw new Error('the holder declined') }, invalidate: vi.fn(), close: vi.fn()}
    await expect(g.submitter({session: failing as never}).ready()).rejects.toThrow('the holder declined')
    expect(g.sign).not.toHaveBeenCalled()
  })

  it('refuses a session for another chain before anything is authenticated', async () => {
    const h = harness()
    const session = {chainId: 43113, slotId: slot, current: vi.fn(), acquire: vi.fn(), invalidate: vi.fn(), close: vi.fn()}
    await expect(h.submitter({session: session as never}).ready()).rejects.toThrow('Relay chain mismatch')
    expect(vi.mocked(authenticateApprovedService)).not.toHaveBeenCalled()
    expect(session.acquire).not.toHaveBeenCalled()
  })

  it('refuses while an earlier request is undecided, with that request', async () => {
    const h = harness()
    h.state.status = {state: 'unknown'}
    const relay = h.submitter({timeoutMs: 200})
    await expect(relay.submit(h.call())).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    const authenticated = vi.mocked(authenticateApprovedService).mock.calls.length
    const error = await relay.ready().catch((e: unknown) => e) as RelayRawOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.attempt.id).toBe(h.persisted[0]!.id)
    expect(vi.mocked(authenticateApprovedService).mock.calls.length).toBe(authenticated)
  })
})

describe('the transaction that carried a permit', () => {
  const permit: SignedPermit = {token, owner: account.address, spender, value: '700', nonce: '5', deadline: 2_000, v: 27, r: hash('a1'), s: hash('a2')}
  function tokenLogs(logs: {blockNumber: bigint; value: bigint; transactionHash: Hex}[], txs: Record<Hex, {to: Address | null; input: Hex}>) {
    const getLogs = vi.fn(async ({fromBlock, toBlock}: {fromBlock: bigint; toBlock: bigint}) => logs.filter(l => l.blockNumber >= fromBlock && l.blockNumber <= toBlock)
      .map(l => ({transactionHash: l.transactionHash, blockNumber: l.blockNumber, args: {owner: account.address, spender, value: l.value}})))
    const getTransaction = vi.fn(async ({hash: id}: {hash: Hex}) => { const tx = txs[id]; if (!tx) throw new Error('transaction not found'); return tx })
    return {getLogs, getTransaction, chain: {client: {getLogs, getTransaction}} as unknown as TasraChainClient}
  }

  it('is the newest transaction in which the token logged this owner\'s approval of the spender for exactly the permitted amount', async () => {
    const t = tokenLogs([{blockNumber: 91n, value: 5n, transactionHash: hash('e1')}, {blockNumber: 92n, value: 700n, transactionHash: hash('e2')}, {blockNumber: 93n, value: 700n, transactionHash: hash('e3')},
      {blockNumber: 94n, value: 701n, transactionHash: hash('e4')}, {blockNumber: 95n, value: 699n, transactionHash: hash('e5')}], {})
    await expect(permitTransaction(t.chain, permit, 90n, 100n)).resolves.toBe(hash('e3'))
    expect(t.getLogs).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({address: token, args: {owner: account.address, spender}, fromBlock: 90n, toBlock: 100n, strict: true}))
    // The log is the token's own word: who sent the transaction, and to which contract, is not read.
    expect(t.getTransaction).not.toHaveBeenCalled()
  })

  it('is nothing when the window holds no approval of that amount', async () => {
    const t = tokenLogs([{blockNumber: 92n, value: 700n, transactionHash: hash('e2')}, {blockNumber: 95n, value: 7n, transactionHash: hash('e3')}], {})
    await expect(permitTransaction(t.chain, permit, 93n, 100n)).resolves.toBeUndefined()
    await expect(permitTransaction(t.chain, permit, 90n, 91n)).resolves.toBeUndefined()
    await expect(permitTransaction(t.chain, permit, 92n, 92n)).resolves.toBe(hash('e2'))
    // A window that ends before it starts holds nothing and reads nothing.
    t.getLogs.mockClear()
    await expect(permitTransaction(t.chain, permit, 93n, 92n)).resolves.toBeUndefined()
    expect(t.getLogs).not.toHaveBeenCalled()
  })

  it('reads at most 10000 blocks of history, newest first in requests of 2000, and none beyond', async () => {
    const t = tokenLogs([{blockNumber: 90n, value: 700n, transactionHash: hash('e5')}], {})
    await expect(permitTransaction(t.chain, permit, 90n, 10_091n)).resolves.toBeUndefined()
    expect(t.getLogs).not.toHaveBeenCalled()
    await expect(permitTransaction(t.chain, permit, 90n, 10_090n)).resolves.toBe(hash('e5'))
    expect(t.getLogs.mock.calls.map(([q]) => [q.fromBlock, q.toBlock])).toEqual([[8_091n, 10_090n], [6_091n, 8_090n], [4_091n, 6_090n], [2_091n, 4_090n], [91n, 2_090n], [90n, 90n]])
  })
})
