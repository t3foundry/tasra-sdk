// The whole chain of real parts: a write client configured with a relay, a relay session and
// `raw` funds a slot and redeems while its wallet SENDS NOTHING.
//
// Only the edges are under the test's control (test/support/relayWorld.ts): the chain (a public
// client that keeps a token, a forwarder and a settlement faithfully enough to refuse what the
// contracts refuse) and a relayer that verifies every signature it is given the way the network's
// does, and executes. The write client, both relay submitters, the relay session and the permit
// helper are the real ones.
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {authenticateApprovedService} from '../../src/chain/serviceIdentity.js'
import {createRelayWorld, FORWARDER, lower, owner, SETTLEMENT, SLOT, TOKEN, type RelayWorld} from '../support/relayWorld.js'

const holder = vi.hoisted(() => ({client: undefined as unknown}))
vi.mock('viem', async original => ({...await original<typeof import('viem')>(), createPublicClient: () => holder.client}))
vi.mock('../../src/chain/serviceIdentity.js', async original => ({...await original<typeof import('../../src/chain/serviceIdentity.js')>(), authenticateApprovedService: vi.fn()}))

let w: RelayWorld
beforeEach(() => { w = createRelayWorld(holder) })

describe('an application with a relay, a relay session and relayed permits', () => {
  it('funds a slot with two signatures for the permit, one for the fund, one presentation, and no transaction of its own', async () => {
    const c = w.retrying()
    const result = await c.writer.fundSlot(SLOT, 700n)
    // The chain holds the effect: the permit set the allowance, the forwarded fund used it up.
    expect(w.chain.credit).toBe(700n)
    expect(w.chain.allowance.get(lower(SETTLEMENT))).toBe(0n)
    expect(w.chain.permitNonce).toBe(8n)
    expect(w.chain.forwarderNonce).toBe(1n)
    // Both transactions are the relayer's, and they are the ones reported.
    expect(w.chain.txs.get(result.approveTx)).toMatchObject({to: TOKEN})
    expect(w.chain.txs.get(result.fundTx)).toMatchObject({to: FORWARDER})
    expect(result.relay).toMatchObject({txHash: result.fundTx})
    // The wallet signed (the permit and the forward request as typed data, the raw envelope as a message) and sent nothing.
    expect(c.signTypedData).toHaveBeenCalledTimes(2)
    expect(c.signMessage).toHaveBeenCalledTimes(1)
    expect(c.writeContract).not.toHaveBeenCalled()
    expect(c.sendTransaction).not.toHaveBeenCalled()
    // One presentation sponsored both requests: the same voucher, and a proof of its own for each.
    expect(c.authorize).toHaveBeenCalledTimes(1)
    const [raw] = w.posted('/v1/relay/raw'), [forward] = w.posted('/v1/relay/forward')
    expect(raw!.voucher).toEqual(forward!.voucher)
    expect(raw!.voucher_session).toBeTruthy()
    expect(raw!.voucher_session).not.toEqual(forward!.voucher_session)
    // Each signed request was durable before a relayer saw it, in its own store.
    expect(w.stored.order).toEqual(['raw request arrived after it was stored', 'forward request arrived after it was stored'])
    expect(w.stored.permits[0]).toMatchObject({attempt: {kind: 'raw', request: {to: TOKEN, label: 'permit', signer: owner.address}}, permit: {token: TOKEN, owner: owner.address, spender: SETTLEMENT, value: '700', nonce: '7'}})
    expect(w.stored.forward.at(-1)).toMatchObject({request: {to: SETTLEMENT, label: 'fund', from: owner.address}})
    expect(c.writer.pendingRawRelayAttempt()).toBeUndefined()
    expect(c.writer.pendingRelayAttempt()).toBeUndefined()
  })

  it('keeps one presentation across a fund, a second fund and a redeem, each with a fresh permit at the token\'s next nonce', async () => {
    const c = w.retrying()
    await c.writer.fundSlot(SLOT, 700n)
    await c.writer.fundSlot(SLOT, 50n)
    const redeemed = await c.writer.redeemTsra(300n, 0n)
    expect(w.chain.credit).toBe(750n)
    expect(w.chain.redeemed).toBe(300n)
    expect(w.chain.tsra).toBe(10_000n - 750n - 300n)
    expect(w.chain.permitNonce).toBe(10n)
    expect(w.chain.forwarderNonce).toBe(3n)
    expect(w.chain.txs.get(redeemed.approveTx)).toMatchObject({to: TOKEN})
    expect(w.chain.txs.get(redeemed.redeemTx)).toMatchObject({to: FORWARDER})
    expect(c.authorize).toHaveBeenCalledTimes(1)
    expect(w.posted('/v1/relay/voucher-session-intent')).toHaveLength(1)
    expect(c.writeContract).not.toHaveBeenCalled()
    expect(c.sendTransaction).not.toHaveBeenCalled()
  })

  it('sends nothing at all when the relayer refuses the permit: no direct approve, no fund', async () => {
    const c = w.retrying()
    w.relayer.refuse = 'policy: target not sponsored'
    await expect(c.writer.fundSlot(SLOT, 700n)).rejects.toThrow(/relayer refused: policy: target not sponsored/)
    expect(w.chain.credit).toBe(0n)
    expect(w.chain.permitNonce).toBe(7n)
    expect(w.posted('/v1/relay/forward')).toHaveLength(0)
    expect(c.writeContract).not.toHaveBeenCalled()
    expect(c.sendTransaction).not.toHaveBeenCalled()
  })

  it('signs nothing, stores nothing and sends nothing when no relayer authenticates', async () => {
    const c = w.retrying()
    vi.mocked(authenticateApprovedService).mockRejectedValue(new Error('registry record revoked'))
    await expect(c.writer.fundSlot(SLOT, 700n)).rejects.toThrow(/^fundSlot: the TSRA permit for .* was not relayed \(No approved relayer authenticated\); no approve transaction was sent in its place$/)
    expect(c.signTypedData).not.toHaveBeenCalled()
    expect(c.signMessage).not.toHaveBeenCalled()
    expect(c.authorize).not.toHaveBeenCalled()
    expect(w.stored.permits).toHaveLength(0)
    expect(w.relayer.posts).toHaveLength(0)
    expect(c.writeContract).not.toHaveBeenCalled()
  })

  it('presents before the wallet is asked for the permit, and signs nothing when the presentation fails', async () => {
    const c = w.retrying()
    c.authorize.mockRejectedValueOnce(new Error('the holder declined'))
    await expect(c.writer.fundSlot(SLOT, 700n)).rejects.toThrow(/the holder declined/)
    expect(c.signTypedData).not.toHaveBeenCalled()
    expect(c.signMessage).not.toHaveBeenCalled()
    expect(w.stored.permits).toHaveLength(0)
    expect(w.posted('/v1/relay/raw')).toHaveLength(0)
    // The next call presents and goes through.
    await c.writer.fundSlot(SLOT, 700n)
    expect(w.chain.credit).toBe(700n)
    expect(c.authorize).toHaveBeenCalledTimes(2)
    expect(c.writeContract).not.toHaveBeenCalled()
  })
})
