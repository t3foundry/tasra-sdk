// The registered submitter for specs about what happens to ONE call on its way: signing, the
// relayers, the chain, time. In them a call is its own operation, so the same call made again is a
// retry, and the adapter gives it that name. What names mean is tested in chain.relay-operation.test.ts.
//
// It also turns the store into what these specs watch: every signed request as it is saved, and a
// request that an earlier process left in the store.
import {beforeEach} from 'vitest'
import {keccak256, toHex, type Address, type Hex} from 'viem'
import {createRegisteredRelaySubmitter, type RegisteredRelayConfig, type RelayAttempt} from '../../src/chain/registeredRelay.js'
import {relayOperationKey, type RelayCallRecord, type RelayStore} from '../../src/chain/relayOperation.js'

type Chain = Parameters<typeof createRegisteredRelaySubmitter>[0]
type Wallet = Parameters<typeof createRegisteredRelaySubmitter>[2]
export type SelfNamedConfig = Omit<RegisteredRelayConfig, 'store'> & {
  /** Sees every signed request when it is saved, before it is durable; a failure fails the save. */
  persistAttempt?: (attempt: RelayAttempt) => Promise<void>
  /** The request that the store holds for a call this test has not saved itself. */
  resumeAttempt?: (call: {chainId: number; forwarder: Address; from: Address; to: Address; data: Hex; label: string}) => Promise<RelayAttempt | undefined>
}

const records = new Map<string, RelayCallRecord | {claimed: true}>()
beforeEach(() => { records.clear() })
/** The application lost its store, or dropped what it held. */
export const forgetRecords = (): void => { records.clear() }
/** The name these specs give a call: its target and its calldata. */
export const nameOf = (to: string, data: string): string => keccak256(toHex(`${to}:${data}`.toLowerCase()))

export function createSelfNamedSubmitter(chain: Chain, config: SelfNamedConfig, wallet: Wallet) {
  const {persistAttempt, resumeAttempt, ...relay} = config
  const calls = new Map<string, {to: Address; data: Hex; label: string}>()
  const store: RelayStore = {
    async load(key) {
      const call = calls.get(key), saved = records.get(key)
      if (saved && 'kind' in saved) return structuredClone(saved)
      const attempt = call && await resumeAttempt?.({chainId: wallet.chain.id, forwarder: config.forwarder, from: wallet.account.address, ...call})
      return attempt === undefined ? structuredClone(saved) : {schemaVersion: 1, kind: 'call', operation: nameOf(call!.to, call!.data), attempt: structuredClone(attempt)}
    },
    async claim(key) {
      if (await store.load(key) !== undefined) return false
      records.set(key, {claimed: true})
      return true
    },
    async save(key, value) {
      const record = value as RelayCallRecord
      // Which operation a request belongs to is saved as well, before it is signed: no signed request in it.
      if (record.kind === 'call' && !record.receipt) await persistAttempt?.(record.attempt)
      records.set(key, JSON.parse(JSON.stringify(record)) as RelayCallRecord)
    },
  }
  const submitter = createRegisteredRelaySubmitter(chain, {...relay, store}, wallet)
  const named = (to: Address, data: Hex, label?: string) => {
    const operation = nameOf(to, data)
    calls.set(relayOperationKey(wallet.chain.id, wallet.account.address, {operation}), {to, data, label: label ?? config.label ?? ''})
    return {operation, ...(label !== undefined ? {label} : {})}
  }
  return {...submitter,
    submit: (to: Address, data: Hex, label?: string, journal?: () => Promise<void>) => submitter.submit(to, data, {...named(to, data, label), ...(journal ? {journal} : {})}),
    standing: (to: Address, data: Hex, label?: string) => submitter.standing(to, data, named(to, data, label))}
}
