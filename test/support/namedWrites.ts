// A write client for specs about what ONE relayed call encodes, refuses or returns: each call is a
// new operation, so it gets a new name. What names do is tested in chain.relay-operation.test.ts,
// which also shows that the client refuses a relayed call without one.
import {keccak256, toHex} from 'viem'
import {createTasraWriteClient, type TasraWriteClient} from '../../src/chain/write.js'
import type {RelayStore} from '../../src/chain/relayOperation.js'

type Config = Parameters<typeof createTasraWriteClient>[0]
type Relay = NonNullable<Config['relay']>
export type UnnamedWriteConfig = Omit<Config, 'relay'> & {relay?: Omit<Relay, 'store'> & {store?: RelayStore}}

/** A durable store for one test. */
export function memoryRelayStore(): RelayStore {
  const records = new Map<string, string>()
  return {
    load: async key => { const found = records.get(key); return found === undefined ? undefined : JSON.parse(found) as unknown },
    claim: async key => !records.has(key) && !!records.set(key, '{"claimed":true}'),
    save: async (key, record) => { records.set(key, JSON.stringify(record)) },
  }
}

/** Methods whose last parameter holds the name, with that parameter's position. */
const POSITION: Partial<Record<keyof TasraWriteClient, number>> = {
  fundSlot: 2, redeemTsra: 2, buyTsra: 2, cancelSlot: 1, renewSlot: 1, setVerifierPolicy: 4, setRulePolicy: 2, proposeRuleUpdate: 1, endorseRuleUpdate: 1, vetoRuleUpdate: 1,
  activateRuleUpdate: 1, proposeSlotTransfer: 2, withdrawSlotTransfer: 1, acceptSlotTransfer: 1, proposeRuleAdminTransfer: 2, withdrawRuleAdminTransfer: 1, acceptRuleAdminTransfer: 1, lockKeyRotation: 1,
}
type Naming = (method: string, args: readonly unknown[]) => string
let names = 0
/** Every call is an operation of its own. */
export const eachCall: Naming = () => `call-${++names}`
/** Every call with the same arguments is the same operation, so making it again is a retry. */
export const sameCall: Naming = (method, args) => keccak256(toHex(JSON.stringify([method, args], (_, value: unknown) => typeof value === 'bigint' ? String(value) : value)))

/** The same client, which names the relayed calls that do not carry a name. */
export function nameWrites(client: TasraWriteClient, naming: Naming): TasraWriteClient {
  if (!client.relayEnabled) return client
  const methods = client as unknown as Record<string, (...args: unknown[]) => unknown>
  const wrapped = {...client} as unknown as Record<string, unknown>
  for (const [method, at] of Object.entries(POSITION)) {
    wrapped[method] = (...args: unknown[]) => {
      const all = [...args]
      while (all.length < at) all.push(undefined)
      all[at] ??= {operation: naming(method, args)}
      return methods[method]!(...all)
    }
  }
  for (const method of ['createSlot', 'createSlotCommitReveal']) wrapped[method] = (args: object) => methods[method]!({operation: naming(method, [args]), ...args})
  return wrapped as unknown as TasraWriteClient
}

export function createNamedWriteClient(config: UnnamedWriteConfig): TasraWriteClient {
  return nameWrites(createTasraWriteClient((config.relay ? {...config, relay: {store: memoryRelayStore(), ...config.relay}} : config) as Config), eachCall)
}
