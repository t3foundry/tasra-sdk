// `tasra.slots.create` with a relay configuration: the creation receives it, from the client or
// from the one call, and receives none when the application configured none.
import {afterEach, describe, expect, it, vi} from 'vitest'
import {TasraClient, type TasraClientOptions} from '../../src/app/tasra-client.js'
import {createLocalWallet} from '../../src/app/wallet.js'
import type {ApplicationDeployment} from '../../src/app/manifest.js'
import type {ApplicationStore} from '../../src/app/ready-slot.js'
import type {ApplicationRelayConfig} from '../../src/app/ready-slot.js'

const mocks = vi.hoisted(() => ({create: vi.fn()}))
vi.mock('../../src/app/ready-slot.js', () => ({createApplicationSlot: mocks.create}))
const slotId = `0x${'ab'.repeat(32)}` as const
const address = `0x${'12'.repeat(20)}` as const
const manifest: ApplicationDeployment = {schemaVersion: 1, name: 'local', chainId: 43112, coordinator: 'lowest-operator-id',
  rpcUrl: 'http://localhost:9650', addresses: {KeyRegistry: address, NodeRegistry: address}}
const request = {name: 'team', mode: 'frost' as const, policy: 'explicit policy', threshold: {k: 2, n: 3}, verifiers: {committee: 3, quorum: 2}}
const store: ApplicationStore = {load: async () => undefined, save: async () => {}, withLock: async (_key, action) => action()}
const chain = {addresses: manifest.addresses, client: {getChainId: vi.fn(async () => 43112)}, readers: {keyRegistry: {
  getKeySlot: vi.fn(async () => ({exists: true, cancelled: false, mode: 0, epoch: 1, threshold: {k: 2, n: 3}, publicKey: '0x12'})),
}}} as unknown as NonNullable<TasraClientOptions['chain']>
const relayOf = (forwarder: string): ApplicationRelayConfig => ({forwarder: `0x${forwarder.repeat(20)}`, approvals: [], transport: {request: vi.fn(), relayRequest: vi.fn()}})
afterEach(() => { mocks.create.mockReset() })

describe('slot creation through the application client with a relay', () => {
  it('hands the creation the client\'s relay configuration', async () => {
    const relay = relayOf('66')
    mocks.create.mockResolvedValue(slotId)
    await new TasraClient({manifest, chain, wallet: createLocalWallet(manifest), store, relay}).slots.create(request)
    expect(mocks.create.mock.calls[0]![2].relay).toBe(relay)
  })

  it('prefers the relay configuration of the one call', async () => {
    const relay = relayOf('66'), own = relayOf('67')
    mocks.create.mockResolvedValue(slotId)
    await new TasraClient({manifest, chain, wallet: createLocalWallet(manifest), store, relay}).slots.create(request, {relay: own})
    expect(mocks.create.mock.calls[0]![2].relay).toBe(own)
    // A call can bring one to a client that has none.
    await new TasraClient({manifest, chain, wallet: createLocalWallet(manifest), store}).slots.create(request, {relay: own})
    expect(mocks.create.mock.calls[1]![2].relay).toBe(own)
  })

  it('hands the creation no relay member when the application configured none', async () => {
    mocks.create.mockResolvedValue(slotId)
    await new TasraClient({manifest, chain, wallet: createLocalWallet(manifest), store}).slots.create(request)
    expect(mocks.create.mock.calls[0]![2]).not.toHaveProperty('relay')
  })
})
