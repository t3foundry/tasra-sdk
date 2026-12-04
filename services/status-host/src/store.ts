// File storage for status lists: <dataDir>/lists/<issuerKey>/<name>.jwt plus <name>.meta.json.
//
// The JWT file is the source of truth (the ordering `iat` is read back from it, never from the
// metadata), written atomically (temp file in the same directory, fsync, rename, directory
// fsync). Paths are built ONLY from components that already matched the route grammar
// (32 hex characters, [a-z0-9-]); a raw request path is never joined.
import {mkdir, open, readdir, readFile, rename} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'

const ISSUER_KEY = /^[0-9a-f]{32}$/
const LIST_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/

/** One stored list. */
export interface StoredList {
  /** The compact JWT exactly as published. */
  jwt: string
}

function checked(issuerKey: string, name: string) {
  if (!ISSUER_KEY.test(issuerKey) || !LIST_NAME.test(name)) throw new Error('Invalid list identity')
}

async function atomicWrite(directory: string, file: string, bytes: string) {
  const temporary = join(directory, `.tmp-${randomUUID()}`)
  const handle = await open(temporary, 'wx', 0o640)
  try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
  await rename(temporary, join(directory, file))
  const dir = await open(directory, 'r')
  try { await dir.sync() } finally { await dir.close() }
}

/** File-backed list store rooted at `dataDir`. */
export class ListStore {
  readonly #root: string
  #count = 0
  readonly #perIssuer = new Map<string, number>()

  /** @param dataDir Directory on the mounted volume. */
  constructor(dataDir: string) { this.#root = join(dataDir, 'lists') }

  /** Create the root and count existing lists. */
  async init(): Promise<void> {
    await mkdir(this.#root, {recursive: true, mode: 0o750})
    for (const issuer of await readdir(this.#root)) {
      if (!ISSUER_KEY.test(issuer)) continue
      const lists = (await readdir(join(this.#root, issuer))).filter(file => file.endsWith('.jwt') && LIST_NAME.test(file.slice(0, -4)))
      if (lists.length) this.#perIssuer.set(issuer, lists.length)
      this.#count += lists.length
    }
  }

  /** Number of stored lists. */
  get count(): number { return this.#count }

  /**
   * Number of lists an issuer key holds (0 = an issuer this host has never stored).
   * @param issuerKey Issuer path key.
   */
  listsOf(issuerKey: string): number { return this.#perIssuer.get(issuerKey) ?? 0 }

  /**
   * Read a stored list, or undefined.
   * @param issuerKey Issuer path key.
   * @param name List name.
   */
  async get(issuerKey: string, name: string): Promise<StoredList | undefined> {
    checked(issuerKey, name)
    try { return {jwt: await readFile(join(this.#root, issuerKey, `${name}.jwt`), 'utf8')} }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error }
  }

  /**
   * Store a verified list, replacing the previous version.
   * @param issuerKey Issuer path key.
   * @param name List name.
   * @param jwt Verified compact JWT.
   * @param meta Informative metadata (never used for ordering).
   * @param created Whether this list is new.
   */
  async put(issuerKey: string, name: string, jwt: string, meta: Record<string, unknown>, created: boolean): Promise<void> {
    checked(issuerKey, name)
    const directory = join(this.#root, issuerKey)
    await mkdir(directory, {recursive: true, mode: 0o750})
    await atomicWrite(directory, `${name}.jwt`, jwt)
    await atomicWrite(directory, `${name}.meta.json`, JSON.stringify(meta) + '\n')
    if (created) {
      this.#count++
      this.#perIssuer.set(issuerKey, this.listsOf(issuerKey) + 1)
    }
  }
}
