// One lane for each (chain, forwarder, signer) in this process. A lane is the queue in which the
// forwarded requests of that signer are read, signed and sent one at a time, and it holds the fence:
// the one request of the signer that left this process and is not decided yet. Every submitter and
// write client of the signer shares the lane, so none of them signs the forwarder nonce of a
// request that can still run. Behind the fence it remembers the requests that cannot run again and
// whose caller does not know their result yet: they may have run, or they ran. They no longer stand
// in the way of other calls, only of the same call. It also keeps the store writes that are still
// running: a write that outlives its call must not replace the record of a later one.
//
// Internal: no entry point exports this module.

/** A write of a signed request to the application's store that has not ended. */
export interface RelayLaneWrite<A extends object> {attempt: A; ended: Promise<void>}

/** What a turn in a lane sees and may change. */
export interface RelayLane<F extends object> {
  /** The undecided request of the signer, if any. */
  fence: F | undefined
  /** Earlier fences whose nonce is spent and whose result nobody was told: the chain did not show it, or another call read it in passing. */
  readonly untold: Set<F>
  /** Store writes that are still running. */
  readonly writes: ReadonlySet<RelayLaneWrite<object>>
}

type Entry = {tail: Promise<void>; turns: number; fence: object | undefined; untold: Set<object>; writes: Set<RelayLaneWrite<object>>}
const lanes = new Map<string, Entry>()

/** A lane is kept only while a turn is queued or running in it, it holds a request whose result is owed, or a store write is still running. */
function drop(key: string, lane: Entry): void {
  if (lane.turns === 0 && lane.fence === undefined && lane.untold.size === 0 && lane.writes.size === 0 && lanes.get(key) === lane) lanes.delete(key)
}

/**
 * Run `work` in the lane `key`, after every turn taken before it has ended. The lane's fence is
 * `work`'s to read, set and take down.
 * @param key The lane: chain, forwarder and signer.
 * @param work One turn.
 */
export async function inRelayLane<F extends object, T>(key: string, work: (lane: RelayLane<F>) => Promise<T>): Promise<T> {
  let entry = lanes.get(key)
  if (!entry) lanes.set(key, entry = {tail: Promise.resolve(), turns: 0, fence: undefined, untold: new Set(), writes: new Set()})
  const lane = entry, previous = lane.tail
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
 * The fence of a lane, read outside a turn.
 * @param key The lane.
 */
export function relayLaneFence<F extends object>(key: string): F | undefined {
  return lanes.get(key)?.fence as F | undefined
}

/**
 * Forget a request the chain has decided, inside a turn or outside one, whether it is the lane's
 * fence or one remembered behind it. Another request's fence stays.
 * @param key The lane.
 * @param fence The fence that was decided.
 */
export function liftRelayLaneFence(key: string, fence: object): void {
  const lane = lanes.get(key)
  if (!lane) return
  if (lane.fence === fence) lane.fence = undefined
  lane.untold.delete(fence)
  drop(key, lane)
}

/**
 * Keep a store write in view until it ends, also when the call that started it gave up waiting.
 * Call it inside a turn.
 * @param key The lane.
 * @param attempt The signed request being written.
 * @param write The write, started now.
 */
export function inRelayLaneStore(key: string, attempt: object, write: () => Promise<void>): Promise<void> {
  const done = Promise.resolve().then(write), lane = lanes.get(key)
  if (!lane) return done
  const entry: RelayLaneWrite<object> = {attempt, ended: done.then(() => undefined, () => undefined).then(() => { lane.writes.delete(entry); drop(key, lane) })}
  lane.writes.add(entry)
  return done
}

/** How many lanes are kept: one for each signer with a turn queued or running, or an undecided request. */
export function relayLaneCount(): number {
  return lanes.size
}

/** Forget every lane. For a test harness, where each test stands for a process of its own. */
export function forgetRelayLanes(): void {
  lanes.clear()
}
