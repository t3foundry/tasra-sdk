// The write client with `relay.raw`: every TSRA allowance it needs is a signed permit the relayer
// carries, and the call it serves is forwarded. The wallet signs and sends nothing.
//
// This file pins the write client's own part: what it asks the raw submitter and the permit signer
// for, in which order, and that a failure never turns into a direct approve. Both direct paths of
// the wallet are poisoned. The submitters themselves are replaced at their module boundary; their
// own behaviour is pinned in chain.relay-raw and chain.relay-session, and the whole chain of real
// parts in chain.write-relay-wallet-sends-nothing and chain.write-relay-retry (the fence of one
// owner's permits, with the real submitters, store and proof behind it).
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {createWalletClient, decodeFunctionData, defineChain, http, type Address, type Hex} from 'viem'
import {privateKeyToAccount} from 'viem/accounts'
import {createTasraWriteClient, type RelayConfig} from '../../src/chain/write.js'
import {SlotCreationDepositError} from '../../src/chain/index.js'
import {keyRegistryAbi} from '../../src/chain/abis/keyRegistry.js'
import {settlementAbi} from '../../src/chain/abis/settlement.js'
import {bondingCurveAbi} from '../../src/chain/abis/bondingCurve.js'
import {RelayExecutionRevertedError, RelayOutcomeUnknownError, RelaySignerBusyError, type RelayAttempt} from '../../src/chain/registeredRelay.js'
import {RelayRawOutcomeUnknownError, type RawRelayConfig, type RelayRawAttempt, type RelayRawSponsorshipConfig} from '../../src/chain/relayRaw.js'
import type {PermitRelayParams, RelayPermitRecord, SignedPermit} from '../../src/chain/relayPermit.js'
import type {RelaySession} from '../../src/chain/relaySession.js'
import type {ServiceApproval} from '../../src/chain/services.js'
import {TasraError} from '../../src/errors.js'

const mocks = vi.hoisted(() => ({
  forward: vi.fn(), standing: vi.fn(), read: vi.fn(), receipt: vi.fn(), block: vi.fn(), sign: vi.fn(), permitTx: vi.fn(), allowanceTx: vi.fn(), settle: vi.fn(),
  raw: {submit: vi.fn(), ready: vi.fn(), pendingAttempt: vi.fn(), reconcile: vi.fn()},
  made: [] as {chain: unknown; config: unknown; wallet: unknown}[],
  order: [] as string[],
}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => ({readContract: mocks.read, getTransactionReceipt: mocks.receipt, getBlock: mocks.block, getBlockNumber: async () => 500n})}))
vi.mock('../../src/chain/registeredRelay.js', async original => ({...await original<typeof import('../../src/chain/registeredRelay.js')>(), createRegisteredRelaySubmitter: () => ({submit: mocks.forward, standing: mocks.standing})}))
vi.mock('../../src/chain/relayRaw.js', async original => ({...await original<typeof import('../../src/chain/relayRaw.js')>(),
  createRawRelaySubmitter: (chain: unknown, config: unknown, wallet: unknown) => { mocks.made.push({chain, config, wallet}); return mocks.raw }}))
vi.mock('../../src/chain/relayPermit.js', async original => ({...await original<typeof import('../../src/chain/relayPermit.js')>(), signPermitRelayCall: mocks.sign, permitTransaction: mocks.permitTx, allowanceTransaction: mocks.allowanceTx, settlePermitRecord: mocks.settle}))

const hash = (v: string) => `0x${v.repeat(32)}` as Hex
const at = (v: string) => `0x${v.repeat(20)}` as Address
const KEY_REGISTRY = at('11'), SETTLEMENT = at('22'), NODE_REGISTRY = at('33'), TOKEN = at('44'), CURVE = at('55'), FORWARDER = at('66'), DEPOSIT_TOKEN = at('77')
const SLOT = hash('a0'), PERMIT_TX = hash('b1'), FORWARD_TX = hash('b2'), LOG_TX = hash('b3')
const chain = defineChain({id: 31337, name: 'fixture', nativeCurrency: {name: 'ETH', symbol: 'ETH', decimals: 18}, rpcUrls: {default: {http: ['http://localhost:1']}}})
const owner = privateKeyToAccount(hash('01'))
const approvals: ServiceApproval[] = [{chainId: 31337, registry: KEY_REGISTRY, serviceId: hash('02'), owner: KEY_REGISTRY, serviceType: 0, revision: 1n, manifestHash: hash('03')}]
const transport = {request: vi.fn(), relayRequest: vi.fn()}
const session = {chainId: 31337} as unknown as RelaySession
const persistRaw = vi.fn(async (_record: RelayPermitRecord) => {})
/** The store's answer for the owner's last permit on a token: nothing, unless a test stored one. */
const resumeRaw = vi.fn(async (_intent: {chainId: number; token: Address; owner: Address}): Promise<RelayPermitRecord | undefined> => undefined)
const rawStore = {persistAttempt: persistRaw, resumeAttempt: resumeRaw}
const NOW = 1_800_000_000

let wallet: ReturnType<typeof createWalletClient>
let state: {chainTime: number; deposit: bigint; balance: bigint; allowance: bigint}

/** A write client whose wallet may sign and may never send. */
function writer(relay: Partial<RelayConfig> = {session, raw: rawStore}) {
  wallet = createWalletClient({account: owner, chain, transport: http()})
  vi.spyOn(wallet, 'writeContract').mockImplementation((async (call: {functionName: string}) => { mocks.order.push(`direct ${call.functionName}`); return hash('d1') }) as never)
  vi.spyOn(wallet, 'sendTransaction').mockRejectedValue(new Error('Unexpected direct gas payment'))
  return createTasraWriteClient({
    rpcUrl: 'http://localhost:1', wallet: wallet as never,
    addresses: {KeyRegistry: KEY_REGISTRY, Settlement: SETTLEMENT, TasraToken: TOKEN, BondingCurve: CURVE, ThresholdRandomBeacon: KEY_REGISTRY, ServiceRegistry: KEY_REGISTRY},
    relay: {forwarder: FORWARDER, approvals, transport, ...relay},
  })
}
const signed = (params: PermitRelayParams): SignedPermit => ({token: params.token, owner: owner.address, spender: params.spender, value: params.value.toString(), nonce: '4', deadline: params.deadline, v: 27, r: hash('c1'), s: hash('c2')})
const permits = () => mocks.sign.mock.calls.map(([, , params]) => params as PermitRelayParams)
const forwarded = (abi: readonly unknown[]) => mocks.forward.mock.calls.map(([to, data]) => ({to: to as Address, ...decodeFunctionData({abi, data: data as Hex} as Parameters<typeof decodeFunctionData>[0])}))
const direct = () => vi.mocked(wallet.writeContract).mock.calls.length + vi.mocked(wallet.sendTransaction).mock.calls.length

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.useRealTimers()
  mocks.made.length = 0
  mocks.order.length = 0
  state = {chainTime: NOW, deposit: 0n, balance: 0n, allowance: 0n}
  vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000)
  mocks.block.mockImplementation(async () => { mocks.order.push('block'); return {number: 500n, timestamp: BigInt(state.chainTime), hash: hash('e0')} })
  mocks.receipt.mockResolvedValue({status: 'success', logs: []})
  mocks.raw.ready.mockImplementation(async () => { mocks.order.push('ready') })
  mocks.raw.pendingAttempt.mockReturnValue(undefined)
  mocks.raw.reconcile.mockImplementation(async () => { mocks.order.push('reconcile'); return {state: 'executed', blockNumber: '500', blockHash: hash('e0')} })
  mocks.raw.submit.mockImplementation(async () => { mocks.order.push('permit relayed'); return {id: hash('f1'), digest: hash('f2'), txHash: PERMIT_TX, blockNumber: '502', blockHash: hash('e2'), finality: 'latest'} })
  mocks.sign.mockImplementation(async (_chain: unknown, _wallet: unknown, params: PermitRelayParams) => {
    mocks.order.push('permit signed')
    return {to: params.token, data: '0xd505accf', label: params.label, replaySafe: true, outcome: vi.fn(), permit: signed(params)}
  })
  mocks.permitTx.mockResolvedValue(undefined)
  mocks.allowanceTx.mockResolvedValue(undefined)
  // Where the forwarded call stands: free to be signed, unless a test says otherwise.
  mocks.standing.mockImplementation(async () => { mocks.order.push('call stands free'); return {state: 'free'} })
  resumeRaw.mockImplementation(async () => { mocks.order.push('store asked'); return undefined })
  mocks.settle.mockImplementation(async () => { mocks.order.push('stored permit settled'); return {state: 'executed', blockNumber: '500', blockHash: hash('e0')} })
  mocks.forward.mockImplementation(async (_to: Address, data: Hex) => { mocks.order.push(`forwarded ${data.slice(0, 10)}`); return {id: hash('08'), txHash: FORWARD_TX} })
})

describe('fundSlot with relayed permits', () => {
  it('prepares the relay, then signs a permit for the exact amount, relays it and forwards the fund: the wallet sends nothing', async () => {
    const result = await writer().fundSlot(SLOT, 700n)
    // Everything that can fail without sending comes before the wallet is asked for the permit.
    expect(mocks.order).toEqual(['store asked', 'call stands free', 'ready', 'block', 'permit signed', 'permit relayed', expect.stringMatching(/^forwarded 0x/) as string])
    expect(permits()).toEqual([expect.objectContaining({token: TOKEN, spender: SETTLEMENT, value: 700n, label: 'permit'})])
    // The relayed call is the permit just signed, as it was signed.
    expect(mocks.raw.submit).toHaveBeenCalledExactlyOnceWith(await mocks.sign.mock.results[0]!.value)
    expect(forwarded(settlementAbi)).toEqual([{to: SETTLEMENT, functionName: 'fund', args: [SLOT, 700n]}])
    expect(result).toEqual({approveTx: PERMIT_TX, fundTx: FORWARD_TX, relay: {id: hash('08'), txHash: FORWARD_TX}})
    expect(direct()).toBe(0)
  })

  it('keeps the direct approve, exactly as before, for a relay configuration without `raw`', async () => {
    const result = await writer({session}).fundSlot(SLOT, 700n)
    expect(mocks.order).toEqual(['call stands free', 'direct approve', expect.stringMatching(/^forwarded 0x/) as string])
    expect(vi.mocked(wallet.writeContract).mock.calls[0]![0]).toMatchObject({address: TOKEN, functionName: 'approve', args: [SETTLEMENT, 700n]})
    expect(result.approveTx).toBe(hash('d1'))
    expect(mocks.made).toHaveLength(0)
    expect(mocks.sign).not.toHaveBeenCalled()
  })

  it.each([
    ['the chain clock when it is ahead of this machine', NOW + 5_000, undefined, NOW + 5_000 + 600],
    ['this machine\'s clock when the chain is idle and behind', NOW - 5_000, undefined, NOW + 600],
    ['twice the signing limit on top, for the two signatures', NOW, 90_500, NOW + 600 + 2 * 91],
  ])('sets the permit deadline ten minutes after %s', async (_name, chainTime, signTimeoutMs, deadline) => {
    state.chainTime = chainTime
    await writer({session, raw: rawStore, ...(signTimeoutMs !== undefined ? {signTimeoutMs} : {})}).fundSlot(SLOT, 1n)
    expect(permits()[0]!.deadline).toBe(deadline)
  })

  it('gives the raw submitter this configuration\'s approvals, transport, relay session and limits, and its own persistence', async () => {
    const signer = {signTypedData: vi.fn(), signMessage: vi.fn()}
    const client = writer({session, raw: rawStore, persistAttempt: vi.fn(), resumeAttempt: vi.fn(), label: 'application',
      pollMs: 700, timeoutMs: 90_000, maxAttempts: 1, attemptMs: 9_000, busyRetries: 2, signTimeoutMs: 30_000, signer, finality: 'finalized'})
    await client.fundSlot(SLOT, 1n)
    await client.fundSlot(SLOT, 2n)
    // One raw submitter for the client: it holds the fence of the one signer.
    expect(mocks.made).toHaveLength(1)
    const made = mocks.made[0]!.config as RawRelayConfig
    expect(made.approvals).toBe(approvals)
    expect(made.transport).toBe(transport)
    expect(made.session).toBe(session)
    // Its persistence is the write client's: the request is stored together with the permit it carries.
    expect(made).toEqual({approvals, transport, session, persistAttempt: expect.any(Function) as unknown, pollMs: 700, timeoutMs: 90_000, maxAttempts: 1, attemptMs: 9_000, busyRetries: 2, signTimeoutMs: 30_000, signer, finality: 'finalized'})
    // The raw submitter's own resume is by call; the write client asks the store by owner and token itself.
    expect(made).not.toHaveProperty('resumeAttempt')
    expect(mocks.made[0]!.wallet).toBe(wallet)
    // The permit is signed through the same abortable signer.
    expect(permits()[0]!.signer).toBe(signer)
  })

  it('passes no limit of its own: the raw submitter\'s defaults stand when the relay configuration sets none', async () => {
    await writer().fundSlot(SLOT, 1n)
    expect(mocks.made[0]!.config).toEqual({approvals, transport, session, persistAttempt: expect.any(Function) as unknown})
    expect(permits()[0]!).not.toHaveProperty('signer')
  })

  it('gives the permit signature a limit of its own: the signing limit when one is set, else the permit\'s lifetime', async () => {
    for (const [name, signTimeoutMs, limit] of [['the signing limit', 45_000, 45_000], ['the lifetime of the permit', undefined, 600_000]] as const) {
      vi.mocked(Date.now).mockRestore()
      vi.useFakeTimers({now: NOW * 1000, toFake: ['Date', 'setTimeout', 'clearTimeout']})
      try {
        // A prompt nobody answers: the signature ends only with its signal.
        mocks.sign.mockImplementationOnce(async (_chain: unknown, _wallet: unknown, params: PermitRelayParams) => new Promise((_, reject) => {
          params.signal!.addEventListener('abort', () => reject(params.signal!.reason as Error), {once: true})
        }))
        const client = writer({session, raw: rawStore, ...(signTimeoutMs !== undefined ? {signTimeoutMs} : {})})
        const funded = client.fundSlot(SLOT, 700n).then(() => new Error('funded'), (e: unknown) => e as Error)
        // The clock stands still until the wallet has been asked.
        while (mocks.sign.mock.calls.length === 0) await new Promise<void>(resolve => { setImmediate(resolve) })
        await vi.advanceTimersByTimeAsync(limit - 1)
        expect(permits().at(-1)!.signal!.aborted, name).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        const error = await funded
        expect(error, name).toBeInstanceOf(TasraError)
        expect(error.message, name).toBe(`fundSlot: the TSRA permit for ${SETTLEMENT} was not relayed (The wallet did not sign the permit within its limit); no approve transaction was sent in its place`)
        expect(mocks.raw.submit, name).not.toHaveBeenCalled()
        // The owner's next permit is not held behind the unanswered prompt, and a signature in time leaves no timer behind.
        await expect(client.fundSlot(SLOT, 700n), name).resolves.toMatchObject({approveTx: PERMIT_TX})
        expect(vi.getTimerCount(), name).toBe(0)
      } finally {
        vi.useRealTimers()
        vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000)
        mocks.sign.mockClear()
        mocks.raw.submit.mockClear()
      }
    }
  })

  it('mirrors per-request sponsorship: the permit has its own voucher flow, and no relay session', async () => {
    const forwardSponsorship = {slotId: hash('91'), authorize: vi.fn()}
    const rawSponsorship: RelayRawSponsorshipConfig = {slotId: hash('91'), authorize: vi.fn()}
    await writer({sponsorship: forwardSponsorship, persistAttempt: vi.fn(), raw: {...rawStore, sponsorship: rawSponsorship}}).fundSlot(SLOT, 1n)
    const made = mocks.made[0]!.config as RawRelayConfig
    expect(made.sponsorship).toBe(rawSponsorship)
    expect(made).not.toHaveProperty('session')
  })

  it('stores the signed request together with the permit it carries, and nothing when no permit is being relayed', async () => {
    // The request the submitter signed carries the permit's calldata (upper case here: calldata compares by value).
    const attempt = {kind: 'raw', id: hash('f1'), request: {to: TOKEN, data: '0xD505ACCF'}} as unknown as RelayRawAttempt
    const persist = (record = attempt) => (mocks.made[0]!.config as RawRelayConfig).persistAttempt!(record)
    const outcomes: unknown[] = []
    mocks.raw.submit.mockImplementationOnce(async () => {
      await persist()
      // The store's failure is the submitter's failure: nothing is sent for a request that was not stored.
      persistRaw.mockRejectedValueOnce(new Error('disk full'))
      outcomes.push(await persist().catch((e: unknown) => (e as Error).message))
      // A request that carries something else is not the permit being relayed: it is not stored under that permit.
      outcomes.push(await persist({kind: 'raw', id: hash('f3'), request: {to: TOKEN, data: '0xd505accf00'}} as unknown as RelayRawAttempt).catch((e: unknown) => (e as Error).message))
      return {id: hash('f1'), digest: hash('f2'), txHash: PERMIT_TX, blockNumber: '502', blockHash: hash('e2'), finality: 'latest'}
    })
    await writer().fundSlot(SLOT, 700n)
    expect(persistRaw).toHaveBeenCalledTimes(2)
    expect(persistRaw).toHaveBeenNthCalledWith(1, {attempt, permit: signed(permits()[0]!)})
    expect(outcomes).toEqual(['disk full', 'relayPermit: the request carries no permit that is being relayed'])
    // Once the permit has been relayed nothing is stored under it any more.
    await expect(persist()).rejects.toThrow('relayPermit: the request carries no permit that is being relayed')
    expect(persistRaw).toHaveBeenCalledTimes(2)
  })

  it('refuses a `raw` member that cannot work, when the client is made', () => {
    const sponsorship = {slotId: hash('91'), authorize: vi.fn()}
    const message = /^createTasraWriteClient: relay\.raw requires persistAttempt and resumeAttempt; permits are relayed only with a durable record of the last one signed$/
    expect(() => writer({session, raw: {} as never})).toThrow(message)
    expect(() => writer({session, raw: null as never})).toThrow(message)
    expect(() => writer({session, raw: 'yes' as never})).toThrow(message)
    // Not an object, although it carries the members: a function is no configuration.
    expect(() => writer({session, raw: Object.assign(() => undefined, rawStore) as never})).toThrow(message)
    expect(() => writer({session, raw: {...rawStore, persistAttempt: 'store' as never}})).toThrow(message)
    // A store that is only written is no fence: the record must be readable after a restart.
    expect(() => writer({session, raw: {persistAttempt: persistRaw} as never})).toThrow(message)
    expect(() => writer({session, raw: {...rawStore, resumeAttempt: 'store' as never}})).toThrow(message)
    expect(() => writer({session, raw: {resumeAttempt: resumeRaw} as never})).toThrow(message)
    // Per-request sponsorship on one route only would leave the other without a voucher.
    expect(() => writer({sponsorship, raw: rawStore})).toThrow(/relay\.raw\.sponsorship is required exactly when relay\.sponsorship is set/)
    expect(() => writer({session, raw: {...rawStore, sponsorship}})).toThrow(/relay\.raw\.sponsorship is required exactly when relay\.sponsorship is set/)
    expect(() => writer({raw: rawStore})).not.toThrow()
    expect(() => writer({session, raw: {} as never})).toThrow(TasraError)
  })
})

describe('a permit that cannot be relayed fails the call', () => {
  it('asks the wallet for nothing and sends nothing when no relayer can take it', async () => {
    mocks.raw.ready.mockRejectedValue(new Error('No approved relayer authenticated'))
    const error = await writer().fundSlot(SLOT, 700n).catch((e: unknown) => e) as TasraError
    expect(error).toBeInstanceOf(TasraError)
    expect(error.message).toBe(`fundSlot: the TSRA permit for ${SETTLEMENT} was not relayed (No approved relayer authenticated); no approve transaction was sent in its place`)
    expect((error.cause as Error).message).toBe('No approved relayer authenticated')
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.raw.submit).not.toHaveBeenCalled()
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })

  it('never falls back to a direct approve when the relayed permit fails after it was signed', async () => {
    mocks.raw.submit.mockRejectedValue(new Error('Raw relay request can no longer take effect'))
    await expect(writer().fundSlot(SLOT, 700n)).rejects.toThrow(/fundSlot: the TSRA permit for .* was not relayed \(Raw relay request can no longer take effect\); no approve transaction was sent/)
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })

  it('passes an unknown outcome on as it is, with its attempt, and forwards nothing', async () => {
    const attempt = {kind: 'raw', id: hash('f1')} as unknown as RelayRawAttempt
    const unknown = new RelayRawOutcomeUnknownError(attempt)
    mocks.raw.submit.mockRejectedValue(unknown)
    await expect(writer().fundSlot(SLOT, 700n)).rejects.toBe(unknown)
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })

  it('passes an unknown outcome on by its type, whatever its name reads', async () => {
    const unknown = Object.assign(new RelayRawOutcomeUnknownError({kind: 'raw', id: hash('f1')} as unknown as RelayRawAttempt), {name: 'Error'})
    mocks.raw.submit.mockRejectedValue(unknown)
    await expect(writer().fundSlot(SLOT, 700n)).rejects.toBe(unknown)
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })

  it('passes a thrown value that is not an error on as it is, even when it is named like one', async () => {
    const thrown = {name: 'Error', message: 'a provider threw a plain object'}
    mocks.raw.submit.mockRejectedValue(thrown)
    await expect(writer().fundSlot(SLOT, 700n)).rejects.toBe(thrown)
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })

  it('passes a typed error of the wallet on as it is', async () => {
    const refused = Object.assign(new Error('User rejected the request'), {name: 'UserRejectedRequestError'})
    mocks.sign.mockRejectedValue(refused)
    await expect(writer().fundSlot(SLOT, 700n)).rejects.toBe(refused)
    const thrown = {code: 4001}
    mocks.sign.mockRejectedValue(thrown)
    await expect(writer().fundSlot(SLOT, 700n)).rejects.toBe(thrown)
    expect(mocks.raw.submit).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })
})

describe('the transaction a relayed permit is reported with', () => {
  it('is the one the token\'s own log names when the relayer\'s transaction is not proven', async () => {
    mocks.raw.submit.mockResolvedValue({id: hash('f1'), digest: hash('f2'), blockNumber: '507', blockHash: hash('e7'), finality: 'latest'})
    mocks.permitTx.mockResolvedValue(LOG_TX)
    const result = await writer().fundSlot(SLOT, 700n)
    expect(result.approveTx).toBe(LOG_TX)
    // Read from the block seen before the permit was signed to the block its outcome was read at.
    const [reader, permit, from, to] = mocks.permitTx.mock.calls[0]! as [unknown, SignedPermit, bigint, bigint]
    expect(reader).toBe(mocks.made[0]!.chain)
    expect(permit).toEqual(signed(permits()[0]!))
    expect([from, to]).toEqual([500n, 507n])
    expect(mocks.forward).toHaveBeenCalledTimes(1)
  })

  it('does not look for another when the relayer\'s transaction is proven', async () => {
    await writer().fundSlot(SLOT, 700n)
    expect(mocks.permitTx).not.toHaveBeenCalled()
  })

  it('stops, retryable and before the fund is forwarded, only when the token\'s log of the permitted amount is not found in the blocks since the permit was signed', async () => {
    mocks.raw.submit.mockResolvedValue({id: hash('f1'), digest: hash('f2'), blockNumber: '507', blockHash: hash('e7'), finality: 'latest'})
    const error = await writer().fundSlot(SLOT, 700n).catch((e: unknown) => e) as TasraError
    expect(error).toBeInstanceOf(TasraError)
    expect(error.retryable).toBe(true)
    expect(error.message).toBe(`fundSlot: the allowance for ${SETTLEMENT} is the permitted amount, but the token's log of its approval was not found in the blocks since the permit was signed; call again`)
    expect(mocks.permitTx).toHaveBeenCalledTimes(1)
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })
})

describe('one owner, one permit nonce', () => {
  it('signs and relays permits one at a time, whatever they are for', async () => {
    let free: () => void = () => {}
    mocks.raw.submit.mockImplementationOnce(async () => { mocks.order.push('permit relayed'); await new Promise<void>(resolve => { free = resolve }); return {id: hash('f1'), digest: hash('f2'), txHash: PERMIT_TX, blockNumber: '502', blockHash: hash('e2'), finality: 'latest'} })
    const client = writer()
    const fund = client.fundSlot(SLOT, 700n), redeem = client.redeemTsra(5n)
    await vi.waitFor(() => expect(mocks.order).toContain('permit relayed'))
    // The second permit has not even asked the store while the first is in flight.
    const inFlight = [...mocks.order]
    free()
    await Promise.all([fund, redeem])
    expect(inFlight).toEqual(['store asked', 'call stands free', 'ready', 'block', 'permit signed', 'permit relayed'])
    expect(mocks.order.filter(step => step === 'permit signed' || step === 'permit relayed')).toEqual(['permit signed', 'permit relayed', 'permit signed', 'permit relayed'])
    // Which of the two went first is the scheduler's business; that they did not overlap is the rule.
    expect(permits().map(p => p.spender).sort()).toEqual([SETTLEMENT, CURVE].sort())
  })

  it('lets a failed permit through to the next one', async () => {
    mocks.raw.ready.mockRejectedValueOnce(new Error('No approved relayer authenticated'))
    const client = writer()
    await expect(client.fundSlot(SLOT, 700n)).rejects.toThrow(/was not relayed/)
    await expect(client.fundSlot(SLOT, 700n)).resolves.toMatchObject({approveTx: PERMIT_TX})
  })

  const record = (id: string): RelayPermitRecord => ({attempt: {kind: 'raw', id: hash(id)} as unknown as RelayRawAttempt,
    permit: {token: TOKEN, owner: owner.address, spender: SETTLEMENT, value: '700', nonce: '4', deadline: NOW + 600, v: 27, r: hash('c1'), s: hash('c2')}})

  it('asks the store for the owner\'s last permit on that token before anything else, and settles nothing when there is none', async () => {
    const client = writer()
    expect(client.pendingRawRelayAttempt()).toBeUndefined()
    await expect(client.reconcileRawRelay()).resolves.toBeUndefined()
    await client.fundSlot(SLOT, 700n)
    expect(mocks.order.slice(0, 5)).toEqual(['store asked', 'call stands free', 'ready', 'block', 'permit signed'])
    expect(resumeRaw).toHaveBeenCalledExactlyOnceWith({chainId: 31337, token: TOKEN, owner: owner.address})
    expect(mocks.settle).not.toHaveBeenCalled()
    // A store that answers null has nothing either.
    resumeRaw.mockResolvedValueOnce(null as never)
    await client.fundSlot(SLOT, 700n)
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  it('settles a stored record from the chain before the wallet is asked, and goes on when it is decided', async () => {
    const stored = record('f9')
    resumeRaw.mockImplementation(async () => { mocks.order.push('store asked'); return stored })
    for (const state of ['executed', 'void'] as const) {
      mocks.order.length = 0
      mocks.settle.mockClear()
      mocks.settle.mockImplementation(async () => { mocks.order.push('stored permit settled'); return {state, blockNumber: '500', blockHash: hash('e0')} })
      const client = writer({session, raw: rawStore, finality: 'safe'})
      await client.fundSlot(SLOT, 700n)
      expect(mocks.order.slice(0, 6), state).toEqual(['store asked', 'stored permit settled', 'call stands free', 'ready', 'block', 'permit signed'])
      // The record is read with the owner and token the store was asked for, at the relay's finality, within thirty seconds.
      expect(mocks.settle.mock.calls[0]!.slice(1), state).toEqual([stored, {token: TOKEN, owner: owner.address}, 30_000, 'safe'])
      expect(client.pendingRawRelayAttempt(), state).toBeUndefined()
    }
    // Decided once is decided: while the store still holds that record (no newer permit was stored), this client does not read it from the chain again.
    mocks.settle.mockClear()
    const client = writer()
    mocks.raw.ready.mockRejectedValueOnce(new Error('No approved relayer authenticated'))
    await expect(client.fundSlot(SLOT, 700n)).rejects.toThrow(/was not relayed/)
    expect(mocks.settle).toHaveBeenCalledTimes(1)
    mocks.order.length = 0
    await client.fundSlot(SLOT, 700n)
    expect(mocks.settle).toHaveBeenCalledTimes(1)
    expect(mocks.order.slice(0, 4)).toEqual(['store asked', 'call stands free', 'ready', 'block'])
    // Another record is read.
    resumeRaw.mockResolvedValue(record('fa'))
    await client.fundSlot(SLOT, 700n)
    expect(mocks.settle).toHaveBeenCalledTimes(2)
    // Without a finality of its own the record is read at latest.
    mocks.settle.mockClear()
    await writer().fundSlot(SLOT, 700n)
    expect(mocks.settle.mock.calls[0]![4]).toBe('latest')
  })

  it('signs nothing while a stored permit is undecided: the call ends with that request, and the application can ask again at any time', async () => {
    const stored = record('f9')
    resumeRaw.mockResolvedValue(stored)
    mocks.settle.mockResolvedValue({state: 'undecided', blockNumber: '500', blockHash: hash('e0')})
    const client = writer()
    const error = await client.fundSlot(SLOT, 700n).catch((e: unknown) => e) as RelayRawOutcomeUnknownError
    expect(error).toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(error.attempt).toBe(stored.attempt)
    expect(error.message).toMatch(/A stored permit of this owner can still run/)
    expect(mocks.raw.ready).not.toHaveBeenCalled()
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
    // Every section of this owner is held, whatever it would spend on.
    await expect(client.redeemTsra(5n)).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(client.pendingRawRelayAttempt()).toBe(stored.attempt)
    await expect(client.reconcileRawRelay()).resolves.toEqual({state: 'undecided', blockNumber: '500', blockHash: hash('e0')})
    expect(client.pendingRawRelayAttempt()).toBe(stored.attempt)
    // Decided: the holder is released, and the next call signs.
    mocks.settle.mockResolvedValue({state: 'void', blockNumber: '501', blockHash: hash('e1')})
    await expect(client.reconcileRawRelay()).resolves.toEqual({state: 'void', blockNumber: '501', blockHash: hash('e1')})
    expect(mocks.settle.mock.calls.at(-1)!.slice(1)).toEqual([stored, {token: TOKEN, owner: owner.address}, 30_000, 'latest'])
    expect(client.pendingRawRelayAttempt()).toBeUndefined()
    await expect(client.reconcileRawRelay()).resolves.toBeUndefined()
    const settled = mocks.settle.mock.calls.length
    await expect(client.fundSlot(SLOT, 700n)).resolves.toMatchObject({approveTx: PERMIT_TX})
    expect(mocks.settle).toHaveBeenCalledTimes(settled)
  })

  it('refuses a stored record that cannot be settled, by a typed error that says nothing was signed', async () => {
    resumeRaw.mockResolvedValue(record('f9'))
    mocks.settle.mockRejectedValue(new Error('The stored permit record is for another owner, token or chain'))
    const client = writer()
    const error = await client.fundSlot(SLOT, 700n).catch((e: unknown) => e) as TasraError
    expect(error).toBeInstanceOf(TasraError)
    expect(error.message).toBe('fundSlot: the stored permit record could not be settled (The stored permit record is for another owner, token or chain); nothing was signed or sent')
    expect((error.cause as Error).message).toBe('The stored permit record is for another owner, token or chain')
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(client.pendingRawRelayAttempt()).toBeUndefined()
    // The store's own failure is refused the same way; a typed error and a thrown value pass as they are.
    resumeRaw.mockRejectedValueOnce(new Error('store unreachable'))
    await expect(client.redeemTsra(5n)).rejects.toThrow('redeemTsra: the stored permit record could not be settled (store unreachable); nothing was signed or sent')
    const typed = Object.assign(new Error('aborted'), {name: 'AbortError'})
    resumeRaw.mockRejectedValueOnce(typed)
    await expect(client.fundSlot(SLOT, 700n)).rejects.toBe(typed)
    const thrown = {code: 1}
    resumeRaw.mockRejectedValueOnce(thrown)
    await expect(client.fundSlot(SLOT, 700n)).rejects.toBe(thrown)
    expect(mocks.sign).not.toHaveBeenCalled()
  })

  it('releases its own submitter with the proof of the permit it stored, once the store\'s record is decided', async () => {
    const attempt = {kind: 'raw', id: hash('f1'), fromBlock: '500', request: {to: TOKEN, data: '0xd505accf'}} as unknown as RelayRawAttempt
    const client = writer()
    // The request was stored and sent, and nothing is known.
    mocks.raw.submit.mockImplementationOnce(async () => { await (mocks.made[0]!.config as RawRelayConfig).persistAttempt!(attempt); throw new RelayRawOutcomeUnknownError(attempt) })
    await expect(client.fundSlot(SLOT, 700n)).rejects.toBeInstanceOf(RelayRawOutcomeUnknownError)
    const stored = persistRaw.mock.calls[0]![0]
    mocks.raw.pendingAttempt.mockReturnValue(attempt)
    expect(client.pendingRawRelayAttempt()).toBe(attempt)
    // The application asks: the stored record is read, and a decided one releases the submitter with that reading.
    resumeRaw.mockResolvedValue(stored)
    await expect(client.reconcileRawRelay()).resolves.toEqual({state: 'executed', blockNumber: '500', blockHash: hash('e0')})
    expect(mocks.settle.mock.calls.at(-1)![1]).toBe(stored)
    expect(mocks.raw.reconcile).toHaveBeenCalledTimes(1)
    await expect((mocks.raw.reconcile.mock.calls[0]![0] as () => Promise<unknown>)()).resolves.toEqual({state: 'executed', blockNumber: '500', blockHash: hash('e0')})
    // The next call releases the submitter itself when it still holds the request.
    mocks.order.length = 0
    mocks.raw.reconcile.mockClear()
    await client.fundSlot(SLOT, 700n)
    expect(mocks.order.slice(0, 3)).toEqual(['call stands free', 'reconcile', 'ready'])
    expect(mocks.raw.reconcile).toHaveBeenCalledTimes(1)
    // A submitter that holds nothing, or another request than the one this client stored, is not asked.
    mocks.raw.pendingAttempt.mockReturnValue({...attempt, id: hash('f7')})
    mocks.order.length = 0
    await client.fundSlot(SLOT, 700n)
    expect(mocks.order).not.toContain('reconcile')
    mocks.raw.pendingAttempt.mockReturnValue(undefined)
    await client.fundSlot(SLOT, 700n)
    expect(mocks.order).not.toContain('reconcile')
  })
})

describe('redeemTsra with relayed permits', () => {
  it('permits the curve for the exact amount and forwards the redeem with its slippage floor', async () => {
    const result = await writer().redeemTsra(900n, 40n)
    expect(permits()).toEqual([expect.objectContaining({token: TOKEN, spender: CURVE, value: 900n})])
    expect(forwarded(bondingCurveAbi)).toEqual([{to: CURVE, functionName: 'redeem', args: [900n, 40n]}])
    expect(result).toEqual({approveTx: PERMIT_TX, redeemTx: FORWARD_TX})
    expect(mocks.order).toEqual(['store asked', 'call stands free', 'ready', 'block', 'permit signed', 'permit relayed', expect.stringMatching(/^forwarded 0x/) as string])
    expect(direct()).toBe(0)
  })

  it('forwards no redeem when the permit was not relayed', async () => {
    mocks.raw.ready.mockRejectedValue(new Error('No approved relayer authenticated'))
    await expect(writer().redeemTsra(900n)).rejects.toThrow(/^redeemTsra: the TSRA permit for .* was not relayed/)
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })

  it('keeps the direct approve for a relay configuration without `raw`, and forwards the redeem', async () => {
    const result = await writer({session}).redeemTsra(900n, 40n)
    expect(mocks.order).toEqual(['call stands free', 'direct approve', expect.stringMatching(/^forwarded 0x/) as string])
    expect(result).toEqual({approveTx: hash('d1'), redeemTx: FORWARD_TX})
    expect(forwarded(bondingCurveAbi)).toEqual([{to: CURVE, functionName: 'redeem', args: [900n, 40n]}])
    expect(mocks.forward.mock.calls[0]![2]).toBe('redeem')
    expect(mocks.raw.submit).not.toHaveBeenCalled()
  })

  it('sends both from the wallet without a relay, exactly as before', async () => {
    const direct = createWalletClient({account: owner, chain, transport: http()})
    const sent: string[] = []
    vi.spyOn(direct, 'writeContract').mockImplementation((async (call: {functionName: string}) => { sent.push(call.functionName); return hash('d1') }) as never)
    const plain = createTasraWriteClient({rpcUrl: 'http://localhost:1', wallet: direct as never, addresses: {KeyRegistry: KEY_REGISTRY, TasraToken: TOKEN, BondingCurve: CURVE}})
    await plain.redeemTsra(900n, 40n)
    expect(sent).toEqual(['approve', 'redeem'])
    expect(mocks.forward).not.toHaveBeenCalled()
  })
})

describe('the creator\'s own calls with a relay', () => {
  it('forwards cancelSlot and setRulePolicy for the creator, and the wallet sends nothing', async () => {
    mocks.read.mockImplementation(async ({functionName}: {functionName: string}) => { if (functionName === 'MIN_RULE_TIMELOCK') return 60n; throw new Error(`Unexpected read ${functionName}`) })
    const client = writer({session})
    await expect(client.cancelSlot(SLOT)).resolves.toBe(FORWARD_TX)
    await expect(client.setRulePolicy(SLOT, {admin: at('41'), guardian: at('42'), timelockSecs: 60})).resolves.toBe(FORWARD_TX)
    expect(forwarded(keyRegistryAbi)).toEqual([{to: KEY_REGISTRY, functionName: 'cancelSlot', args: [SLOT]}, {to: KEY_REGISTRY, functionName: 'setRulePolicy', args: [SLOT, at('41'), at('42'), 60]}])
    expect(mocks.forward.mock.calls.map(call => call[2] as string)).toEqual(['cancelSlot', 'setRulePolicy'])
    expect(mocks.order.filter(step => step.startsWith('direct'))).toEqual([])
  })

  it('sends both from the wallet without a relay, exactly as before', async () => {
    mocks.read.mockImplementation(async ({functionName}: {functionName: string}) => { if (functionName === 'MIN_RULE_TIMELOCK') return 60n; throw new Error(`Unexpected read ${functionName}`) })
    const direct = createWalletClient({account: owner, chain, transport: http()})
    const sent: string[] = []
    vi.spyOn(direct, 'writeContract').mockImplementation((async (call: {functionName: string}) => { sent.push(call.functionName); return hash('d1') }) as never)
    const plain = createTasraWriteClient({rpcUrl: 'http://localhost:1', wallet: direct as never, addresses: {KeyRegistry: KEY_REGISTRY, TasraToken: TOKEN, BondingCurve: CURVE}})
    await plain.cancelSlot(SLOT)
    await plain.setRulePolicy(SLOT, {admin: at('41'), guardian: at('42'), timelockSecs: 60})
    expect(sent).toEqual(['cancelSlot', 'setRulePolicy'])
    expect(mocks.forward).not.toHaveBeenCalled()
  })
})

describe('the slot creation deposit with relayed permits', () => {
  const SEED_SIG = `0x${'5c'.repeat(64)}` as Hex, SEED_DIGEST = hash('aa')
  const args = () => ({slotId: hash('04'), salt: hash('05'), ruleSalt: hash('06'), rule: 'verify:demo', k: 2, n: 3, mode: 'frost' as const, accountantUrls: ['http://a']})
  beforeEach(() => {
    vi.stubGlobal('fetch', async () => ({ok: true, status: 200, headers: new Headers(), json: async () => ({commitment: hash('07'), digest: SEED_DIGEST, signature: SEED_SIG}), text: async () => ''}) as unknown as Response)
    mocks.read.mockImplementation(async ({address, functionName, args: a}: {address: string; functionName: string; args?: readonly unknown[]}) => {
      if (functionName === 'slotCreationDeposit') return state.deposit
      if (functionName === 'nodeRegistry') return NODE_REGISTRY
      // The registry pulls NodeRegistry.token(), which need not be the address book's.
      if (functionName === 'token' && address === NODE_REGISTRY) return DEPOSIT_TOKEN
      if (functionName === 'balanceOf' && address === DEPOSIT_TOKEN) return state.balance
      if (functionName === 'allowance' && address === DEPOSIT_TOKEN) return state.allowance
      if (functionName === 'computeCommitment') return a?.[5] === hash('05') ? hash('07') : hash('0d')
      if (functionName === 'slotCommits') return a?.[0] === hash('07') ? [2n, 5n, owner.address, false, 100, 2] : [0n, 0n, at('00'), false, 0, 0]
      if (functionName === 'epoch') return 2n
      if (functionName === 'randomBeacon') return KEY_REGISTRY
      if (functionName === 'commitSeedDigest') return SEED_DIGEST
      throw new Error(`Unexpected read ${functionName} at ${address}`)
    })
  })

  it('permits the registry for the exact deposit in the token the registry pulls, then forwards the commit', async () => {
    state.deposit = 10n ** 18n
    state.balance = 5n * 10n ** 18n
    const result = await writer().createSlotCommitReveal(args())
    expect(permits()).toEqual([expect.objectContaining({token: DEPOSIT_TOKEN, spender: KEY_REGISTRY, value: 10n ** 18n})])
    expect(mocks.order.slice(0, 6)).toEqual(['store asked', 'call stands free', 'ready', 'block', 'permit signed', 'permit relayed'])
    expect(resumeRaw).toHaveBeenCalledExactlyOnceWith({chainId: 31337, token: DEPOSIT_TOKEN, owner: owner.address})
    expect(forwarded(keyRegistryAbi).map(call => call.functionName)).toEqual(['commitKeySlotSeeded', 'revealKeySlotWithSeed'])
    expect(result.depositApproveTx).toBe(PERMIT_TX)
    expect(direct()).toBe(0)
  })

  it('signs no permit when the allowance already covers the deposit', async () => {
    state.deposit = 100n
    state.balance = 1_000n
    state.allowance = 100n
    const result = await writer().createSlotCommitReveal(args())
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.made).toHaveLength(0)
    expect(result.depositApproveTx).toBeUndefined()
    expect(direct()).toBe(0)
  })

  it('asks where the commit stands before the balance, the allowance and the wallet: a commit that cannot go on ends there, with nothing signed', async () => {
    state.deposit = 100n
    state.balance = 1_000n
    const busy = new RelaySignerBusyError({id: hash('09'), deadline: NOW + 300})
    mocks.standing.mockRejectedValue(busy)
    await expect(writer().createSlotCommitReveal(args())).rejects.toBe(busy)
    // The call asked about is the commit, under the label it is forwarded with.
    const [to, data, label] = mocks.standing.mock.calls[0] as [Address, Hex, string]
    expect({to, name: decodeFunctionData({abi: keyRegistryAbi, data}).functionName, label}).toEqual({to: KEY_REGISTRY, name: 'commitKeySlotSeeded', label: 'commitKeySlotSeeded'})
    expect(mocks.read.mock.calls.map(([q]) => (q as {functionName: string}).functionName).filter(name => name === 'balanceOf' || name === 'allowance')).toEqual([])
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })

  it('asks neither the balance nor a permit of a commit that already executed: its deposit is paid, and the creation goes on', async () => {
    state.deposit = 100n
    state.balance = 0n
    mocks.standing.mockResolvedValue({state: 'executed', receipt: {id: hash('08'), txHash: FORWARD_TX, blockNumber: '480'}})
    mocks.allowanceTx.mockResolvedValue(LOG_TX)
    const result = await writer().createSlotCommitReveal(args())
    expect(result.depositApproveTx).toBe(LOG_TX)
    expect(mocks.allowanceTx).toHaveBeenCalledExactlyOnceWith(expect.anything(), {token: DEPOSIT_TOKEN, owner: owner.address, spender: KEY_REGISTRY}, 100n, 480n)
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(forwarded(keyRegistryAbi).map(call => call.functionName)).toEqual(['commitKeySlotSeeded', 'revealKeySlotWithSeed'])
    // Its allowance transaction is reported when the token's log names it, and left out when it does not.
    mocks.allowanceTx.mockResolvedValue(undefined)
    expect((await writer().createSlotCommitReveal(args())).depositApproveTx).toBeUndefined()
    expect(mocks.sign).not.toHaveBeenCalled()
  })

  it('refuses a creator who cannot pay the deposit before the relay is even prepared', async () => {
    state.deposit = 100n
    state.balance = 99n
    await expect(writer().createSlotCommitReveal(args())).rejects.toBeInstanceOf(SlotCreationDepositError)
    expect(mocks.raw.ready).not.toHaveBeenCalled()
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.forward).not.toHaveBeenCalled()
  })

  it('commits nothing when the permit was not relayed, and hands the caller\'s signal to the permit signature', async () => {
    state.deposit = 100n
    state.balance = 1_000n
    const controller = new AbortController()
    await writer().createSlotCommitReveal({...args(), signal: controller.signal})
    // The permit signature ends with the caller's signal (and with its own limit).
    expect(permits()[0]!.signal!.aborted).toBe(false)
    controller.abort(new Error('the caller gave up'))
    expect(permits()[0]!.signal!.aborted).toBe(true)
    expect((permits()[0]!.signal!.reason as Error).message).toBe('the caller gave up')
    // A caller's signal does not take the limit away: a prompt nobody answers still ends, with the caller's signal untouched.
    vi.mocked(Date.now).mockRestore()
    vi.useFakeTimers({now: NOW * 1000, toFake: ['Date', 'setTimeout', 'clearTimeout']})
    try {
      mocks.sign.mockImplementationOnce(async (_chain: unknown, _wallet: unknown, params: PermitRelayParams) => new Promise((_, reject) => {
        params.signal!.addEventListener('abort', () => reject(params.signal!.reason as Error), {once: true})
      }))
      const patient = new AbortController()
      const asked = mocks.sign.mock.calls.length
      const created = writer().createSlotCommitReveal({...args(), slotId: hash('15'), signal: patient.signal}).then(() => new Error('created'), (e: unknown) => e as Error)
      while (mocks.sign.mock.calls.length === asked) await new Promise<void>(resolve => { setImmediate(resolve) })
      await vi.advanceTimersByTimeAsync(600_000)
      expect((await created).message).toMatch(/was not relayed \(The wallet did not sign the permit within its limit\)/)
      expect(patient.signal.aborted).toBe(false)
    } finally {
      vi.useRealTimers()
      vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000)
    }
    mocks.forward.mockClear()
    mocks.raw.ready.mockRejectedValue(new Error('No approved relayer authenticated'))
    await expect(writer().createSlotCommitReveal({...args(), slotId: hash('14')})).rejects.toThrow(/^createSlotCommitReveal: the TSRA permit for .* was not relayed/)
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })

  it('signs no permit once the caller has given up', async () => {
    state.deposit = 100n
    state.balance = 1_000n
    const controller = new AbortController(), reason = new Error('the caller gave up')
    // Given up while the relay was being prepared: the wallet is not asked, and the caller gets its own reason back.
    mocks.raw.ready.mockImplementation(async () => { controller.abort(reason) })
    await expect(writer().createSlotCommitReveal({...args(), signal: controller.signal})).rejects.toBe(reason)
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })
})

describe('where the forwarded call stands, before an allowance is signed for it', () => {
  const attempt = {id: hash('09'), request: {deadline: NOW + 300}} as unknown as RelayAttempt
  const executed = {id: hash('08'), txHash: FORWARD_TX, blockNumber: '480'}
  const allowance = (value: bigint) => mocks.read.mockImplementation(async ({functionName}: {functionName: string}) => {
    if (functionName === 'allowance') { mocks.order.push('allowance read'); return value }
    throw new Error(`Unexpected read ${functionName}`)
  })
  // What the token answers is each test's own: nothing, unless it says so.
  beforeEach(() => { mocks.read.mockReset() })
  const calls: [string, (relay?: Partial<RelayConfig>) => Promise<{approveTx: Hex}>, Address, string][] = [
    ['fundSlot', relay => writer(relay).fundSlot(SLOT, 700n), SETTLEMENT, 'fund'],
    ['redeemTsra', relay => writer(relay).redeemTsra(700n, 40n), CURVE, 'redeem'],
  ]

  it.each(calls)('%s asks about the exact call it forwards afterwards, under the same label', async (_name, run, spender, label) => {
    await run()
    expect(mocks.standing).toHaveBeenCalledTimes(1)
    expect(mocks.standing.mock.calls[0]).toEqual(mocks.forward.mock.calls[0])
    expect(mocks.standing.mock.calls[0]!.slice(0, 1).concat(mocks.standing.mock.calls[0]!.slice(2))).toEqual([spender, label])
  })

  it.each(calls.flatMap(call => ([
    ['its own signed request is undecided', () => new RelayOutcomeUnknownError(attempt)],
    ['another request of the signer can still run', () => new RelaySignerBusyError({id: attempt.id, deadline: NOW + 300})],
    ['its own signed request executed and its call reverted', () => new RelayExecutionRevertedError(attempt, executed as never)],
  ] as [string, () => Error][]).map(([what, make]) => [call[0], what, call[1], make] as const)))('%s signs no permit, sends no approve and forwards nothing when %s', async (_name, _what, run, make) => {
    const error = make()
    mocks.standing.mockRejectedValue(error)
    // With relayed permits, and with a relay that leaves the approve to the wallet.
    for (const relay of [undefined, {session}]) {
      await expect(run(relay)).rejects.toBe(error)
      expect(direct()).toBe(0)
    }
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.raw.ready).not.toHaveBeenCalled()
    expect(mocks.read).not.toHaveBeenCalled()
    expect(mocks.allowanceTx).not.toHaveBeenCalled()
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(mocks.order).toEqual(['store asked'])
  })

  it('passes on any other failure of that step with relayed permits: nothing is signed for a call nothing is known about', async () => {
    mocks.standing.mockRejectedValue(new Error('Relay chain mismatch'))
    await expect(writer().fundSlot(SLOT, 700n)).rejects.toThrow('Relay chain mismatch')
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.forward).not.toHaveBeenCalled()
  })

  it('leaves the wallet\'s approve in its place, for a relay without `raw`, when that step could not say where the call stands', async () => {
    mocks.standing.mockRejectedValue(new Error('Relay chain mismatch'))
    const result = await writer({session}).fundSlot(SLOT, 700n)
    expect(mocks.order).toEqual(['direct approve', expect.stringMatching(/^forwarded 0x/) as string])
    expect(result.approveTx).toBe(hash('d1'))
  })

  it.each(calls)('%s returns the result of a call that already executed, with the transaction of its own allowance: no permit is signed', async (name, run, spender) => {
    mocks.standing.mockResolvedValue({state: 'executed', receipt: executed})
    mocks.forward.mockResolvedValue(executed)
    mocks.allowanceTx.mockResolvedValue(LOG_TX)
    const result = await run()
    expect(result).toEqual(name === 'fundSlot' ? {approveTx: LOG_TX, fundTx: FORWARD_TX, relay: executed} : {approveTx: LOG_TX, redeemTx: FORWARD_TX})
    // The allowance of that call is looked for up to the block it executed in, and the current allowance is not asked.
    expect(mocks.allowanceTx).toHaveBeenCalledExactlyOnceWith(expect.anything(), {token: TOKEN, owner: owner.address, spender}, 700n, 480n)
    expect(mocks.read).not.toHaveBeenCalled()
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.made).toHaveLength(0)
    expect(direct()).toBe(0)
    // Without a block number in the receipt the search ends at the head.
    mocks.standing.mockResolvedValue({state: 'executed', receipt: {id: hash('08'), txHash: FORWARD_TX}})
    await run()
    expect(mocks.allowanceTx.mock.calls[1]![3]).toBe(500n)
    // The same for a relay that leaves the approve to the wallet: the wallet sends nothing for a call that has run.
    await run({session})
    expect(direct()).toBe(0)
  })

  it.each(calls)('%s goes on with a signed request that is sent again: its allowance is the one it was signed with, and no permit is signed', async (_name, run, spender) => {
    mocks.standing.mockImplementation(async () => { mocks.order.push('call is sent again'); return {state: 'resumes'} })
    mocks.allowanceTx.mockResolvedValue(LOG_TX)
    expect((await run()).approveTx).toBe(LOG_TX)
    expect(mocks.order).toEqual(['store asked', 'call is sent again', expect.stringMatching(/^forwarded 0x/) as string])
    expect(mocks.allowanceTx).toHaveBeenCalledExactlyOnceWith(expect.anything(), {token: TOKEN, owner: owner.address, spender}, 700n, 500n)
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('stops, retryable and with nothing signed, when the transaction of that allowance is not found: it never names another', async () => {
    mocks.standing.mockResolvedValue({state: 'executed', receipt: executed})
    const ran = await writer().fundSlot(SLOT, 700n).catch((e: unknown) => e) as TasraError
    expect(ran).toBeInstanceOf(TasraError)
    expect(ran).toMatchObject({retryable: true, message: `fundSlot: this call already executed in ${FORWARD_TX}, and the transaction of its allowance was not found in the token's log. Nothing was signed or sent; call again`})
    mocks.standing.mockResolvedValue({state: 'resumes'})
    const resumed = await writer().redeemTsra(700n, 40n).catch((e: unknown) => e) as TasraError
    expect(resumed).toMatchObject({retryable: true, message: 'redeemTsra: the signed request of this call is not decided yet, and the allowance it spends was not found in the token\'s log. Nothing was signed or sent; call again'})
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.forward).not.toHaveBeenCalled()
    expect(direct()).toBe(0)
  })

  it.each(calls)('%s uses an allowance that covers the amount, exactly or with more, when the token\'s log names its transaction: no permit is signed', async (_name, run, spender) => {
    mocks.allowanceTx.mockResolvedValue(LOG_TX)
    for (const value of [700n, 701n]) {
      mocks.order.length = 0
      allowance(value)
      expect((await run()).approveTx).toBe(LOG_TX)
      // Inside the owner's queue and behind the standing step.
      expect(mocks.order).toEqual(['store asked', 'call stands free', 'allowance read', expect.stringMatching(/^forwarded 0x/) as string])
    }
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({address: TOKEN, functionName: 'allowance', args: [owner.address, spender]}))
    expect(mocks.allowanceTx).toHaveBeenLastCalledWith(expect.anything(), {token: TOKEN, owner: owner.address, spender}, 700n, 500n)
    expect(mocks.sign).not.toHaveBeenCalled()
    expect(mocks.made).toHaveLength(0)
  })

  it.each(calls)('%s signs a permit when the allowance is one short, and when it covers the amount but the token\'s log does not name its transaction', async (_name, run) => {
    allowance(699n)
    expect((await run()).approveTx).toBe(PERMIT_TX)
    expect(mocks.allowanceTx).not.toHaveBeenCalled()
    allowance(700n)
    expect((await run()).approveTx).toBe(PERMIT_TX)
    expect(mocks.allowanceTx).toHaveBeenCalledTimes(1)
    expect(mocks.sign).toHaveBeenCalledTimes(2)
  })

  it('does not read the allowance for a relay without `raw`: the wallet approves the exact amount as before', async () => {
    allowance(10_000n)
    await writer({session}).fundSlot(SLOT, 700n)
    expect(mocks.order).toEqual(['call stands free', 'direct approve', expect.stringMatching(/^forwarded 0x/) as string])
  })
})
