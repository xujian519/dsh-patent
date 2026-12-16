/**
 * Download URL guard for `paper_download`.
 *
 * The model supplies the PDF link (directly or through a connector record), so
 * the download path must not become a request forwarder: only http/https, no
 * loopback or private addresses, and every redirect hop re-checked. Hostnames
 * are resolved before the request so a public name pointing at 127.0.0.1 or
 * 10.0.0.0/8 is refused as well.
 * @module @deepseek-ai/dsh-tool-literature/tool/internal/url-guard
 */

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/** One resolved address; the subset of `dns.lookup` this guard reads. */
export type ResolvedAddress = { readonly address: string; readonly family: number }

/** Resolve a hostname to every address the runtime would try. */
export type DownloadHostResolver = (hostname: string) => Promise<readonly ResolvedAddress[]>

/**
 * Default resolver: every address from `dns.lookup`.
 * @param hostname - host to resolve.
 * @returns every address the runtime would try.
 */
/* v8 ignore next 2 -- the real resolver is the network call itself; tests inject a resolver. */
export const defaultResolveHost: DownloadHostResolver = async hostname =>
  lookup(hostname, { all: true })

/** Maximum redirect hops followed before refusing the chain. */
const MAX_REDIRECTS = 5

/** Reserved documentation/test TLDs never resolve publicly; skip their DNS lookup. */
const RESERVED_HOST_SUFFIX = /(?:^|\.)(?:example|test|invalid)$/i

/**
 * The four octets of a dotted quad. Callers only pass strings `isIP` already
 * accepted as IPv4, so the split always yields four numeric parts.
 * @param address - a validated IPv4 literal.
 * @returns the octets.
 */
function ipv4Parts(address: string): number[] {
  return address.split('.').map(Number)
}

/** Whether an IPv4 address is loopback, private, link-local, CGNAT or otherwise non-public. */
function isPrivateIpv4(parts: readonly number[]): boolean {
  const [a = 0, b = 0, c = 0] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  // Documentation and benchmark blocks (TEST-NET-1/2/3, 192.0.0.0/24) are not public destinations.
  if (a === 192 && b === 0) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

/**
 * Whether a resolved address (IPv4 or IPv6) is not a public destination.
 * @param address - an IP literal.
 * @returns true for loopback, private, link-local, documentation and multicast ranges.
 */
export function isPrivateAddress(address: string): boolean {
  /* v8 ignore next -- split always yields at least one element. */
  const bare = address.replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  const version = isIP(bare)
  if (version === 4) return isPrivateIpv4(ipv4Parts(bare))
  if (version !== 6) return true
  const value = bare.toLowerCase()
  if (value === '::' || value === '::1') return true
  if (value.startsWith('fc') || value.startsWith('fd')) return true
  if (/^fe[89ab]/.test(value)) return true
  if (value.startsWith('::ffff:')) return isPrivateIpv4(ipv4Parts(value.slice('::ffff:'.length)))
  return false
}

/**
 * Validate one URL before it is fetched.
 * @param raw - the candidate URL.
 * @param resolveHost - host resolver (injected for tests).
 * @returns the parsed URL.
 * @throws Error when the scheme, host or resolved address is not allowed.
 */
export async function assertDownloadUrl(raw: string, resolveHost: DownloadHostResolver): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`不是合法 URL：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`只允许 http/https 链接：${url.protocol}`)
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('链接不得携带用户名或密码')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  /* v8 ignore next -- http(s) URLs always carry a hostname. */
  if (hostname.length === 0) throw new Error('链接缺少主机名')
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new Error(`拒绝访问本机地址：${hostname}`)
  }
  if (isIP(hostname) !== 0) {
    if (isPrivateAddress(hostname)) throw new Error(`拒绝访问私网地址：${hostname}`)
    return url
  }
  if (RESERVED_HOST_SUFFIX.test(hostname)) return url
  let addresses: readonly ResolvedAddress[]
  try {
    addresses = await resolveHost(hostname)
  } catch (error) {
    throw new Error(`无法解析主机 ${hostname}：${error instanceof Error ? error.message : String(error)}`)
  }
  if (addresses.length === 0) throw new Error(`主机 ${hostname} 没有可用地址`)
  const blocked = addresses.find(entry => isPrivateAddress(entry.address))
  if (blocked !== undefined) {
    throw new Error(`主机 ${hostname} 解析到私网地址 ${blocked.address}`)
  }
  return url
}

/**
 * Fetch a URL with manual redirects, validating every hop.
 * @param url - the initial URL.
 * @param init - fetch options (the guard overrides `redirect`).
 * @param resolveHost - host resolver.
 * @param fetchImpl - fetch implementation.
 * @returns the final non-redirect response.
 * @throws Error when a hop is refused or the chain exceeds {@link MAX_REDIRECTS}.
 */
export async function fetchFollowingSafeRedirects(
  url: string,
  init: RequestInit,
  resolveHost: DownloadHostResolver,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const checked = await assertDownloadUrl(current, resolveHost)
    const response = await fetchImpl(checked.toString(), { ...init, redirect: 'manual' })
    if (response.status < 300 || response.status >= 400) return response
    const location = response.headers.get('location')
    if (location === null || location.length === 0) return response
    if (response.body !== null) {
      await response.body.cancel().catch(() => undefined)
    }
    current = new URL(location, checked).toString()
  }
  throw new Error(`重定向超过 ${MAX_REDIRECTS} 次`)
}
