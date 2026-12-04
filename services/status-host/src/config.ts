// Status host configuration: environment variables only, each validated at startup.

/** Validated status host settings. */
export interface StatusHostConfig {
  /** Public HTTPS base URL; list identities (`vc.id`) must equal `<publicUrl>/v1/lists/<key>/<name>`. */
  publicUrl: string
  /** Directory on the mounted volume holding every stored list. */
  dataDir: string
  /** TCP port inside the container. */
  port: number
  /** Largest accepted request body, in bytes. */
  maxBodyBytes: number
  /** Longest accepted remaining list validity (`exp - now`), in seconds. */
  maxValiditySecs: number
  /** Largest number of stored lists, all issuers together. */
  maxLists: number
  /** Largest number of lists one issuer may store. */
  maxListsPerIssuer: number
  /** New issuers one client address may introduce per UTC day. */
  newIssuersPerIpPerDay: number
  /** PUT requests per client address per minute. */
  putsPerMinute: number
  /** GET requests per client address per minute. */
  getsPerMinute: number
  /** Take the client address from `X-Real-IP` (set by the reverse proxy). Only safe when the proxy is the sole way in. */
  trustProxy: boolean
}

function number(env: Record<string, string | undefined>, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]
  const value = raw === undefined || raw === '' ? fallback : Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}`)
  return value
}

/**
 * Read the configuration from environment variables.
 * @param env Environment, normally `process.env`.
 * @returns Validated configuration.
 */
export function loadConfig(env: Record<string, string | undefined>): StatusHostConfig {
  const raw = env.STATUS_HOST_PUBLIC_URL
  if (!raw) throw new Error('STATUS_HOST_PUBLIC_URL is required')
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('STATUS_HOST_PUBLIC_URL must be an HTTPS origin without a path, credentials, query or fragment')
  }
  const trust = env.STATUS_HOST_TRUST_PROXY ?? 'false'
  if (trust !== 'true' && trust !== 'false') throw new Error('STATUS_HOST_TRUST_PROXY must be true or false')
  return {
    publicUrl: url.origin,
    dataDir: env.STATUS_HOST_DATA_DIR || '/data',
    port: number(env, 'STATUS_HOST_PORT', 8080, 1, 65535),
    maxBodyBytes: number(env, 'STATUS_HOST_MAX_BODY_BYTES', 256 * 1024, 1024, 256 * 1024),
    maxValiditySecs: number(env, 'STATUS_HOST_MAX_VALIDITY_SECS', 7 * 86_400, 60, 7 * 86_400),
    maxLists: number(env, 'STATUS_HOST_MAX_LISTS', 10_000, 1, 1_000_000),
    maxListsPerIssuer: number(env, 'STATUS_HOST_MAX_LISTS_PER_ISSUER', 16, 1, 10_000),
    newIssuersPerIpPerDay: number(env, 'STATUS_HOST_NEW_ISSUERS_PER_IP_PER_DAY', 20, 1, 100_000),
    putsPerMinute: number(env, 'STATUS_HOST_PUTS_PER_MINUTE', 60, 1, 100_000),
    getsPerMinute: number(env, 'STATUS_HOST_GETS_PER_MINUTE', 1200, 1, 1_000_000),
    trustProxy: trust === 'true',
  }
}
