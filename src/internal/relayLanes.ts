// One lane for each (chain, forwarder, signer) in this process. A lane is the queue in which the
// forwarded requests of that signer are read, signed and sent one at a time, and it holds the fence:
// the one request of the signer that left this process and can still run. Every submitter and write
// client of the signer shares the lane, so none of them signs a forwarder nonce that such a request
// can still use. What became of a request is not kept here: the record of its operation says it.
//
// The calls of one operation have a lane of their own, by the key of its record: see `inRelayName`.
//
// It also keeps the store writes that are still running: a write that outlives its wait must not
// replace a later record under the same key.
//
// Internal: no entry point exports this module.

/** What a turn in a lane sees and may change. */
export interface RelayLane<F extends object> {
  /** The undecided request of the signer, if any. */
  fence: F | undefined
}

type Entry = {tail: Promise<void>; turns: number; fence: object | undefined}
const lanes = new Map<string, Entry>()
let writes = new WeakMap<object, Map<string, {ended: Promise<void>; last: unknown}>>()

/** A lane is kept only while a turn is queued or running in it, or it holds an undecided request. */
function drop(key: string, lane: Entry): void {
  if (lane.turns === 0 && lane.fence === undefined && lanes.get(key) === lane) lanes.delete(key)
}

/**
 * Run `work` in the lane `key`, after every turn taken before it has ended. The lane's fence is
 * `work`'s to read, set and take down.
 * @param key The lane: chain, forwarder and signer.
 * @param work One turn.
 */
export async function inRelayLane<F extends object, T>(key: string, work: (lane: RelayLane<F>) => Promise<T>): Promise<T> {
  let lane = lanes.get(key)
  if (!lane) lanes.set(key, lane = {tail: Promise.resolve(), turns: 0, fence: undefined})
  const previous = lane.tail
  let release = () => {}
  lane.tail = new Promise<void>(resolve => { release = resolve })
  lane.turns++
  // A turn ends by releasing the next one, whether it succeeded or not: `previous` never rejects.
  await previous
  try { return await work(lane as unknown as RelayLane<F>) } finally {
    release()
    lane.turns--
    drop(key, lane)
  }
}

/**
 * Run `work` after every other call of this process under the same name has ended. Whoever reads
 * what a name stands for and then writes it, or signs for it, does both in here: the name's record
 * is one, whichever forwarder, submitter or write client a call comes through. Taken before the
 * signer's lane, never inside it.
 * @param key The store key of the operation.
 * @param work What is done for the name.
 */
export const inRelayName = <T>(key: string, work: () => Promise<T>): Promise<T> => inRelayLane(key, work)

/**
 * The fence of a lane, read outside a turn.
 * @param key The lane.
 */
export function relayLaneFence<F extends object>(key: string): F | undefined {
  return lanes.get(key)?.fence as F | undefined
}

/**
 * Take down a fence the chain has decided, inside a turn or outside one. Another request's fence stays.
 * @param key The lane.
 * @param fence The fence that was decided.
 */
export function liftRelayLaneFence(key: string, fence: object): void {
  const lane = lanes.get(key)
  if (!lane || lane.fence !== fence) return
  lane.fence = undefined
  drop(key, lane)
}

/**
 * Start a store write after every earlier one to the same key, and keep it in view
 * until it ends, also when the call that started it gave up waiting.
 * @param among Which writes count as the same key: those of one store, or of every store of the process.
 * @param key The store key.
 * @param write The write.
 * @param last What is written, when nothing can follow it: whoever reads the key then need not wait for the store.
 */
export function trackRelayWrite(among: object, key: string, write: () => Promise<void>, last?: unknown): Promise<void> {
  const current = writes.get(among) ?? new Map<string, {ended: Promise<void>; last: unknown}>(), done = relayWriteEnded(among, key).then(write)
  writes.set(among, current)
  const ended = done.then(() => undefined, () => undefined)
  current.set(key, {ended, last})
  void ended.then(() => { if (current.get(key)?.ended === ended) current.delete(key) })
  return done
}

/**
 * Resolves once every write to a store key that this process started has ended, whether it succeeded or not.
 * @param among The writes it was started among.
 * @param key The store key.
 */
export function relayWriteEnded(among: object, key: string): Promise<void> { return writes.get(among)?.get(key)?.ended ?? Promise.resolve() }

/**
 * The last word on a store key while its write is still running, if there is one.
 * @param among The writes it was started among.
 * @param key The store key.
 */
export function relayLastWrite(among: object, key: string): unknown { return writes.get(among)?.get(key)?.last }

/** How many lanes are kept: one for each signer with a turn queued or running, or an undecided request. */
export function relayLaneCount(): number {
  return lanes.size
}

/** Forget every lane and every running write. For a test harness, where each test stands for a process of its own. */
export function forgetRelayLanes(): void {
  lanes.clear()
  writes = new WeakMap()
}
