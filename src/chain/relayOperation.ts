// The durable record of a named relayed operation.
//
// Two equal calls look the same whether the second is a retry or a new payment: only the
// application knows which. So every relayed call carries a name the application chose, and the
// record kept under that name says what became of it. The SDK decides from the record and the
// chain, never from what it remembers, and the same holds after a restart.

import {keccak256, toHex, type Address, type Hex} from 'viem'
import {TasraError} from '../errors.js'
import {relayLastWrite, relayWriteEnded, trackRelayWrite} from '../internal/relayLanes.js'
import type {RelayAttempt, RelayReceipt} from './registeredRelay.js'

/**
 * The application's private durable store for relayed operations. An `ApplicationStore` is one.
 *
 * The records are the SDK's: keep them as they are, JSON-safe, for as long as a name may be used
 * again. They hold signed requests and, for a slot creation, its secret `ruleSalt`: never publish
 * or log them. `save` must have made the record durable before it resolves, and `load` must return
 * the last one saved, from the copy that `save` writes to and not from a replica or a cache that may
 * be behind. The SDK reads each signed request back before it sends it, and sends nothing when the
 * store does not return it.
 *
 * "Nothing" means that nothing was ever saved. A `load` that cannot read must reject: a record that
 * reads as nothing would make a retry a second payment. `claim` is what catches it: the SDK signs
 * for a name without a record only after the store has created one for it, and refuses when the store
 * says that the key exists.
 *
 * Processes that sign for the same account must hold a lock of your own around every call. A call
 * ends only when its writes have ended, so `save` must come to an end: give it a time limit in your
 * store. A `save` that has failed must not take effect later, nor one whose process has ended.
 */
export interface RelayStore {
  /** Return the record last saved under this key, or nothing when there never was one. Reject when it cannot be read. */
  load(key: string): Promise<unknown>
  /**
   * Atomically and durably create the record `{claimed: true}` under this key only if the key does
   * not exist. Resolve `true` for the one call that created it, and `false` when the key exists.
   */
  claim(key: string): Promise<boolean>
  /** Durably save the record under this key, in place of an earlier one, before resolving. */
  save(key: string, record: unknown): Promise<void>
}

/** The application's name for one relayed operation. */
export interface RelayOperation {
  /**
   * Your own id of this operation, 1 to 128 printable ASCII characters without spaces; the id of
   * the row that asks for it is a good one. Choose it before the first call and use it again for
   * every retry: the same name is the same operation and runs once, and a new name is a new
   * operation. It is private to your store: no relayer receives it.
   */
  operation: string
  /** One call of an operation that makes several, such as the commit and the reveal of a slot creation. */
  step?: string
}

/**
 * The name already belongs to another call: this call signed and sent nothing. The call the name was
 * first used for may have run, or may still run. Repeat that one with its original arguments to learn
 * what became of it: the same work under a new name could be done twice.
 */
export class RelayOperationConflictError extends TasraError {
  constructor(/** The name that is taken. */ readonly operation: string, detail: string) {
    super(`Relayed operation "${operation}" ${detail}. This call signed and sent nothing, but the call the name was first used for may have run or may still run: repeat it with its original arguments to learn its outcome before you do the same work under a new name`)
  }
}

/** What is stored for one forwarded call: its signed request, and its verified result once it ran. */
export interface RelayCallRecord {
  schemaVersion: 1
  kind: 'call'
  operation: string
  step?: string
  /** The last signed request of this call. */
  attempt: RelayAttempt
  /** Facts kept with the request, for the caller that made it. */
  context?: Record<string, string>
  /** Verified receipt, once the request ran. */
  receipt?: RelayReceipt
}

/** Ids of a named slot creation, saved before anything of it is signed. */
export interface RelayCreationRecord {
  schemaVersion: 1
  kind: 'creation'
  operation: string
  method: string
  slotId: Hex
  salt: Hex
  ruleSalt: Hex
  /** Digest of every other argument: the commitment leaves out the rule policy and the authorization family. */
  args: Hex
}

/**
 * The call an operation was first made for, saved before anything is signed for it. An allowance is
 * signed first, and the name must not be free for another amount from then on.
 */
export interface RelayIntentRecord {
  schemaVersion: 1
  kind: 'intent'
  operation: string
  step?: string
  to: Address
  data: Hex
}

const NAME = /^[\x21-\x7e]{1,128}$/
const WORD = /^0x[0-9a-fA-F]{64}$/
type Run = <T>(work: () => Promise<T>) => Promise<T>
/**
 * The writes of every store of this process. A record of a call is written in this order whichever
 * store object an application passes: it may wrap one database anew for each call, and a late write
 * of a request that was never sent must not replace the record of the one that was. The record of a
 * permit is ordered within its own store only: it authorizes no payment, and every spending call of
 * the owner reads it, so a store that hangs must not hold up the clients that use another.
 */
const EVERY_STORE = {}

/** Refuse anything but a name, before anything else is done for the call. */
export function assertRelayOperation(of: unknown, what: string): asserts of is RelayOperation {
  const {operation, step} = (of && typeof of === 'object' ? of : {}) as {operation?: unknown; step?: unknown}
  if (operation === undefined) {
    throw new TasraError(`${what}: a relayed call needs \`operation\`, your own id of this operation, the same for every retry. Without it a retry cannot be told from a second payment. Nothing was signed or sent`)
  }
  if (typeof operation !== 'string' || !NAME.test(operation) || step !== undefined && (typeof step !== 'string' || !NAME.test(step))) {
    throw new TasraError(`${what}: \`operation\` must be 1 to 128 printable ASCII characters without spaces. Nothing was signed or sent`)
  }
}

/** Refuse a configuration without a store. */
export function assertRelayStore(store: unknown): asserts store is RelayStore {
  if (!store || typeof store !== 'object' || (['load', 'save', 'claim'] as const).some(method => typeof (store as RelayStore)[method] !== 'function')) {
    throw new TasraError('A relay needs `store` with `load`, `save` and `claim`: without the record of a signed request, a retry after a restart could pay twice')
  }
}

/** An application's store as the relay needs it; refused when it lacks a method. */
export function relayStoreOf(store: unknown): RelayStore {
  assertRelayStore(store)
  return store
}

/** Whether a key was claimed and nothing was saved under it yet: nothing was signed for it. */
const onlyClaimed = (record: unknown): boolean => sameJson(record, {claimed: true})
/** Whether the store holds no record of a call yet. */
export const isRelayNameFree = (record: unknown): boolean => record === undefined || onlyClaimed(record)

const keyOf = (...parts: readonly (string | number)[]): string => `relay-${keccak256(toHex(JSON.stringify(parts))).slice(2)}`
/** The store key of a forwarded call or a creation. The forwarder is not part of it: a name stays taken when the deployment changes its forwarder. */
export const relayOperationKey = (chainId: number, from: Address, of: RelayOperation): string => keyOf('operation', chainId, from.toLowerCase(), of.operation, of.step ?? '')
/** The store key that says which operation a forward request belongs to, by the request's digest. */
const requestKey = (chainId: number, forwarder: Address, id: Hex): string => keyOf('request', chainId, forwarder.toLowerCase(), id.toLowerCase())
/** The store key of an owner's last relayed permit on one token. */
export const relayPermitKey = (chainId: number, token: Address, owner: Address): string => keyOf('permit', chainId, token.toLowerCase(), owner.toLowerCase())

/** Read what a store holds under a key, after every write to it that this process started. */
export async function readRelayRecord(store: Pick<RelayStore, 'load'>, key: string, run: Run, among: object = EVERY_STORE): Promise<unknown> {
  // The result of an operation is the last word on it, whether the store has answered or not.
  const last = relayLastWrite(among, key)
  if (last !== undefined) return structuredClone(last)
  // A write that outlived its call would otherwise replace the record of what is signed next.
  await run(() => relayWriteEnded(among, key))
  return await run(async () => store.load(key)) ?? undefined
}

/** Save a record. The write stays in view until it ends, also when its call gave up waiting. */
export function saveRelayRecord(store: Pick<RelayStore, 'save'>, key: string, record: object, run: Run, among: object = EVERY_STORE): Promise<void> {
  return run(() => trackRelayWrite(among, key, async () => store.save(key, structuredClone(record)), 'receipt' in record ? record : undefined))
}

/**
 * The application's store, with the writes each operation still has running in it. The application
 * holds a lock between its processes until a call ends. A write that landed after that would replace
 * the record another process made meanwhile, and the next retry would pay again. So a call that fails
 * waits for the writes of its own operation before it says so, however long the store takes, and for
 * nobody else's. The result of a request that ran is the exception: nothing follows it, and it says
 * the same whenever it lands.
 */
export class SettlingRelayStore implements RelayStore {
  private readonly running = new Map<string, Set<Promise<void>>>()
  constructor(private readonly store: RelayStore) {}
  load(key: string): Promise<unknown> { return this.store.load(key) }
  // Not held: a claim that lands late creates a record only where there is none, and replaces nothing.
  claim(key: string): Promise<boolean> { return this.store.claim(key) }
  save(key: string, record: unknown): Promise<void> { return this.saveFor((record as {operation?: string}).operation, key, record) }
  /** Save a record that does not name the operation it is written for. */
  saveFor(operation: string | undefined, key: string, record: unknown): Promise<void> {
    const write = (async () => this.store.save(key, record))()
    return operation === undefined || 'receipt' in (record as object) ? write : this.hold(operation, write)
  }
  /** Keep a write of an operation in view until it has ended. */
  hold(operation: string, write: Promise<void>): Promise<void> {
    const writes = this.running.get(operation) ?? new Set(), ended = write.then(() => undefined, () => undefined)
    this.running.set(operation, writes.add(ended))
    void ended.then(() => { if (writes.delete(ended) && !writes.size && this.running.get(operation) === writes) this.running.delete(operation) })
    return write
  }
  /** Run a call of this operation; it fails only once the operation's writes have ended. */
  async around<T>(operation: string | undefined, call: () => Promise<T>): Promise<T> {
    try { return await call() } catch (e) {
      for (let writes; operation !== undefined && (writes = this.running.get(operation));) await Promise.all(writes)
      throw e
    }
  }
  /** The same object, each of whose calls that names an operation fails only once the writes of that operation have ended. */
  aroundAll<T extends object>(client: T): T {
    const named = (args: unknown[]) => args.map(arg => (arg as {operation?: unknown} | null | undefined)?.operation).find(name => typeof name === 'string')
    return Object.fromEntries(Object.entries(client).map(([name, member]: [string, unknown]) => [name, typeof member !== 'function' ? member : (...args: unknown[]): unknown => {
      const result = (member as (...given: unknown[]) => unknown)(...args)
      return result instanceof Promise ? this.around(named(args), () => result) : result
    }])) as T
  }
}

/** Whether two JSON values are the same; the order of their fields is the store's own affair. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b
  const left = Object.keys(a)
  return Array.isArray(a) === Array.isArray(b) && left.length === Object.keys(b).length &&
    left.every(name => Object.hasOwn(b, name) && sameJson((a as Record<string, unknown>)[name], (b as Record<string, unknown>)[name]))
}

/**
 * Take a name that the store returned nothing for, before anything is signed for it. A store that
 * could not read, or read an old copy, also returns nothing; the claim shows that the key exists.
 * @param read What the store returned for the key when the call was decided.
 */
export async function claimRelayName(store: RelayStore, key: string, read: unknown, of: RelayOperation, run: Run): Promise<void> {
  if (read !== undefined || await run(async () => store.claim(key)) === true || onlyClaimed(await readRelayRecord(store, key, run))) return
  throw new TasraError(`The relay store returned no record of operation "${of.operation}", but it holds one. Nothing was signed or sent: \`load\` must reject when it cannot read, and must read the copy that \`save\` writes to. Call again under the same name`)
}

/** Save a record that must be there before anything is sent, and make sure that it is. */
export async function keepRelayRecord(store: Pick<RelayStore, 'load' | 'save'>, key: string, record: object, run: Run, among: object = EVERY_STORE): Promise<void> {
  await saveRelayRecord(store, key, record, run, among)
  const read = await readRelayRecord(store, key, run, among)
  if (!sameJson(read, JSON.parse(JSON.stringify(record)))) throw new TasraError('The relay store did not return the record it had just saved. Nothing was sent: a retry after a restart could not have found it')
}

/**
 * Give a request that is about to be signed to one operation. Two requests with equal fields have
 * one digest, and the chain would show the execution of one as the execution of both: of two equal
 * payments under two names, one would never be made and nobody would be told.
 * @returns Whether the request is this operation's. When it is not, it must not be signed.
 */
export async function claimRelayRequest(store: RelayStore, at: {chainId: number; forwarder: Address; id: Hex}, of: RelayOperation, run: Run): Promise<boolean> {
  const key = requestKey(at.chainId, at.forwarder, at.id), claim = {schemaVersion: 1, kind: 'request', operation: of.operation, ...(of.step === undefined ? {} : {step: of.step})}
  const found = await readRelayRecord(store, key, run)
  // A request that was claimed and not given to anyone is nobody's: the caller makes another one.
  if (found !== undefined) return sameJson(found, claim)
  if (await run(async () => store.claim(key)) !== true) return false
  await keepRelayRecord(store, key, claim, run)
  return true
}

type Stored = Omit<Partial<RelayCallRecord & Omit<RelayCreationRecord, 'kind'> & Omit<RelayIntentRecord, 'kind'>>, 'kind'> & {kind?: string}
const owned = (record: unknown, of: RelayOperation): Stored => {
  const read = record as Stored | null
  if (!read || typeof read !== 'object' || read.schemaVersion !== 1 || read.operation !== of.operation || read.step !== of.step) {
    throw new TasraError(`The relay store returned something else than the record of operation "${of.operation}". Nothing was signed or sent`)
  }
  return read
}

/** Refuse a name that a stored record, of whatever kind, gives to another call. */
export function assertRecordedCall(record: unknown, of: RelayOperation, call: {to: Address; data: Hex}): void {
  if (isRelayNameFree(record)) return
  const read = owned(record, of), named = read.kind === 'call' ? read.attempt?.request : read.kind === 'intent' ? read : undefined
  if (named && (String(named.to).toLowerCase() !== call.to.toLowerCase() || String(named.data).toLowerCase() !== call.data.toLowerCase())) {
    throw new RelayOperationConflictError(of.operation, 'already names a call with another target or calldata')
  }
}

/** Check the shape of a stored call record; its signed request is checked by whoever decides from it. */
export function relayCallRecord(record: unknown, of: RelayOperation): RelayCallRecord | undefined {
  if (isRelayNameFree(record)) return undefined
  const read = owned(record, of)
  // Nothing of the call was signed yet.
  if (read.kind === 'intent') return undefined
  if (read.kind !== 'call') throw new RelayOperationConflictError(of.operation, 'already names a slot creation')
  const {attempt, receipt, context} = read
  if (!attempt || typeof attempt !== 'object' || typeof attempt.request?.data !== 'string' || receipt !== undefined && (!receipt || typeof receipt !== 'object' || receipt.id !== attempt.id || typeof receipt.txHash !== 'string' || !WORD.test(receipt.txHash)) ||
      context !== undefined && (!context || typeof context !== 'object')) throw new TasraError(`The stored record of relayed operation "${of.operation}" is damaged. Nothing was signed or sent`)
  return read as RelayCallRecord
}

/** Check a stored creation record against the creation that asks for it. */
export function relayCreationRecord(record: unknown, of: RelayOperation, method: string, args: Hex, given: {slotId?: Hex; salt?: Hex; ruleSalt?: Hex}): RelayCreationRecord | undefined {
  if (isRelayNameFree(record)) return undefined
  const read = owned(record, of)
  if (read.kind !== 'creation' || read.method !== method) throw new RelayOperationConflictError(of.operation, 'already names another call')
  for (const name of ['slotId', 'salt', 'ruleSalt'] as const) {
    const saved = read[name]
    if (typeof saved !== 'string' || !WORD.test(saved)) throw new TasraError(`The stored record of relayed operation "${of.operation}" is damaged. Nothing was signed or sent`)
    if (given[name] !== undefined && given[name].toLowerCase() !== saved.toLowerCase()) throw new RelayOperationConflictError(of.operation, `already names a creation with another ${name}`)
  }
  if (read.args !== args) throw new RelayOperationConflictError(of.operation, 'already names a creation with other arguments')
  return read as RelayCreationRecord
}
