// The node key client — `fetchMpk`, and how it fails.
//
// What `fetchMpk` does with a FAILURE is most of its value. A 200 with an EMPTY
// `group_public_key` is a known-but-unkeyed slot: the DKG has not finished. That is transient
// and must be marked retryable, unlike a 404 — a caller that treated it as a hard failure would
// give up on a slot that is seconds from being ready. The error carries what the node said, so a
// caller can tell a cold DKG from an unknown slot.
//
// Run: tsx test/keys.node-client.ts — exits non-zero on any failure.

import {bls12_381} from '@noble/curves/bls12-381'
import {fetchMpk} from '../src/keys/node-client.ts'
import {TasraError, isRetryable} from '../src/errors.ts'

let passed = 0
const failures: string[] = []
function ok(name: string, cond: boolean, detail = ''): void {
  if (cond) passed++
  else failures.push(name + (detail ? ` — ${detail}` : ''))
}
function eq(name: string, actual: unknown, expected: unknown): void {
  const json = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x))
  const a = json(actual)
  const b = json(expected)
  ok(name, a === b, `got ${a}, want ${b}`)
}
/** Run and return whatever was thrown, for inspecting an error's fields. */
async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
    return null
  } catch (error) {
    return error
  }
}

const G2 = bls12_381.G2.ProjectivePoint
const {Fr} = bls12_381.fields
const hex = (b: Uint8Array): string => Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('')

const SLOT_BARE = 'cd'.repeat(32)
const SLOT_0X = `0x${SLOT_BARE}`
const msk = Fr.create(BigInt('0x2b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfe'))
const mpkBytes = G2.BASE.multiply(msk).toRawBytes(true)

// ─── the node stub ────────────────────────────────────────────────────────────
interface Seen {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}
const seen: Seen[] = []
/** What /public answers with. */
let publicMode: 'serve' | 'no-key' | 'no-epoch' | 404 = 'serve'

const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const u = String(url)
  seen.push({
    url: u,
    method: String(init?.method ?? 'GET'),
    headers: (init?.headers ?? {}) as Record<string, string>,
    body: String(init?.body ?? ''),
  })
  const json = (o: unknown): Response => ({ok: true, status: 200, json: async () => o} as unknown as Response)
  const fail = (status: number, text: string): Response =>
    ({ok: false, status, text: async () => text, json: async () => ({error: text})} as unknown as Response)

  if (u.includes('/public')) {
    if (publicMode === 404) return fail(404, 'unknown key slot')
    // ⚠ A known-but-unkeyed slot answers 200 with an EMPTY key — the DKG has not finished.
    if (publicMode === 'no-key') return json({group_public_key: '', epoch: 0})
    if (publicMode === 'no-epoch') return json({group_public_key: `0x${hex(mpkBytes)}`})
    return json({group_public_key: `0x${hex(mpkBytes)}`, epoch: 7})
  }
  return fail(404, `no route ${u}`)
}) as typeof globalThis.fetch

try {
  // ─── fetchMpk ───────────────────────────────────────────────────────────────
  {
    seen.length = 0
    const withPrefix = await fetchMpk('http://node-0', SLOT_0X)
    eq('the group key is decoded', hex(withPrefix.mpkBytes), hex(mpkBytes))
    eq('the epoch comes back', withPrefix.epoch, 7)
    eq('the request path carries the 0x form', seen[0]?.url, `http://node-0/v1/keys/${SLOT_0X}/public`)

    // ⚠ A BARE slot id is accepted and normalised — the doc says "with or without the 0x
    // prefix", and both must produce the same URL or half the callers 404.
    seen.length = 0
    await fetchMpk('http://node-0', SLOT_BARE)
    eq('a bare slot id is normalised to the 0x form', seen[0]?.url, `http://node-0/v1/keys/${SLOT_0X}/public`)
    // A trailing slash on the node url must not double up.
    seen.length = 0
    await fetchMpk('http://node-0/', SLOT_0X)
    ok('a trailing slash on the node url is normalised', seen[0]?.url === `http://node-0/v1/keys/${SLOT_0X}/public`)

    // An absent epoch defaults to 0 rather than becoming undefined/NaN — it feeds an epoch
    // comparison, where NaN would read as "always stale".
    publicMode = 'no-epoch'
    eq('a reply with no epoch defaults to 0', (await fetchMpk('http://node-0', SLOT_0X)).epoch, 0)

    // ⚠ THE COLD-DKG CASE. 200 with an empty key is a slot that exists but has no key yet.
    // It must be RETRYABLE and say so, unlike a 404 — a caller that gave up here would give up
    // on a slot that is seconds from being ready.
    publicMode = 'no-key'
    const cold = await thrown(() => fetchMpk('http://node-0', SLOT_0X))
    ok('an unkeyed slot throws a TasraError', cold instanceof TasraError)
    ok('…marked retryable', isRetryable(cold))
    ok('…naming the node, the slot and the cause', /node-0 served slot 0xcdcdcdcd….*DKG has not completed/s.test(String(cold)), `message was ${String(cold)}`)

    // A 404 is a different thing: the slot is unknown, and the error carries what the node said.
    publicMode = 404
    const missing = await thrown(() => fetchMpk('http://node-0', SLOT_0X))
    ok('an unknown slot reports the status', /404/.test(String(missing)))
    ok('…and names the call with the slot prefix', /fetchMpk\(0xcdcdcdcd…\)/.test(String(missing)), `message was ${String(missing)}`)
    ok('…and is NOT retryable like the cold-DKG case', !isRetryable(missing))
    publicMode = 'serve'
  }

} finally {
  globalThis.fetch = realFetch
}

if (failures.length > 0) {
  console.error(`✗ keys.node-client: ${failures.length} failed of ${passed + failures.length}:`)
  for (const f of failures) console.error('   - ' + f)
  process.exit(1)
}
console.log(`✓ keys.node-client: ${passed} checks passed`)
