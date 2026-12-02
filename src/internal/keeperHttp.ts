// Transport policy and bounded body reads for direct keeper requests made from chain-resolved URLs.

import {concatBytes} from '@noble/hashes/utils'

/**
 * Read a response body as UTF-8, refusing one larger than `maxBytes` before or while reading it.
 * @param response Response whose body is read.
 * @param signal Cancels the read.
 * @param maxBytes Largest accepted body.
 */
export async function readBoundedText(response: Response, signal: AbortSignal, maxBytes: number): Promise<string> {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void response.body?.cancel().catch(() => {})
    throw new Error(`reply exceeds ${maxBytes} bytes`)
  }
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, {once: true})
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      size += value.length
      if (size > maxBytes) { cancel(); throw new Error(`reply exceeds ${maxBytes} bytes`) }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', cancel)
  }
  return new TextDecoder('utf-8', {fatal: true}).decode(concatBytes(...chunks))
}

/**
 * Normalize a registered keeper URL, refusing anything but HTTPS without credentials, query or
 * fragment. Loopback HTTP is allowed only on the disposable local chain 43112 when the caller opts in.
 * @param url Keeper base URL.
 * @param chainId Chain the keeper serves.
 * @param allowLocalHttp Whether loopback HTTP is acceptable on chain 43112.
 */
export function keeperEndpoint(url: string, chainId: number, allowLocalHttp: boolean): string {
  const u = new URL(url)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  if (u.username || u.password || u.search || u.hash || (u.protocol !== 'https:' && !(u.protocol === 'http:' && allowLocalHttp && chainId === 43112 && local))) {
    throw new Error('keeper endpoint violates the transport policy (HTTPS only; loopback HTTP only on chain 43112 when allowed)')
  }
  return u.toString().replace(/\/$/, '')
}
