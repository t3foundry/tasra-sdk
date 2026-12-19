/** What each combined signal was made of, for as long as the combined signal itself lives. */
const sourcesOf = new WeakMap<AbortSignal, readonly AbortSignal[]>()

/**
 * `AbortSignal.any`, with its sources kept alive by the signal it returns.
 *
 * Node 22.12, the oldest version this SDK supports, refers to the sources weakly. One that nothing
 * else holds, as an `AbortSignal.timeout()` written in place, is collected with its timer: the
 * deadline never fires and the call it was to end waits for ever. The caller's own signal can be
 * such a timeout too. A combined signal nobody uses any more is collected with its sources.
 * @param sources The signals; the first that aborts ends the returned one, with its reason.
 */
export function anySignal(sources: readonly AbortSignal[]): AbortSignal {
  const kept = [...sources]
  // eslint-disable-next-line no-restricted-properties -- the one place that keeps the sources.
  const signal = AbortSignal.any(kept)
  sourcesOf.set(signal, kept)
  return signal
}
