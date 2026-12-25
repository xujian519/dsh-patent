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
 * Parse a validated IPv4 literal into its four octets.
 * @param address - an IPv4 literal that `isIP` accepted.
 * @returns the octets, or `undefined` when the text does not parse.
 */
function parseIpv4(address: string): readonly number[] | undefined {
  if (isIP(address) !== 4) return undefined
  const parts = address.split('.').map(Number)
  return parts.length === 4 && parts.every(part => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : undefined
}

/**
 * Parse an IPv6 literal into eight 16-bit groups, expanding `::` and the
 * dotted-quad tail. Browser URL normalization rewrites IPv4-mapped literals to
 * hex groups, so classification cannot inspect the original spelling.
 * @param address - an IPv6 literal that `isIP` accepted.
 * @returns the eight groups, or `undefined` when the text does not parse.
 */
function parseIpv6(address: string): readonly number[] | undefined {
  if (isIP(address) !== 6) return undefined
  let text = address.toLowerCase()
  const lastColon = text.lastIndexOf(':')
  const tail = text.slice(lastColon + 1)
  if (tail.includes('.')) {
    const octets = tail.split('.').map(Number)
    if (octets.length !== 4) return undefined
    const high = ((octets[0] ?? 0) << 8) | (octets[1] ?? 0)
    const low = ((octets[2] ?? 0) << 8) | (octets[3] ?? 0)
    text = `${text.slice(0, lastColon)}:${high.toString(16)}:${low.toString(16)}`
  }
  const compressed = text.split('::')
  if (compressed.length > 2) return undefined
  const left = compressed[0] === '' || compressed[0] === undefined ? [] : compressed[0].split(':')
  const right = compressed.length === 2 && compressed[1] !== undefined && compressed[1] !== ''
    ? compressed[1].split(':')
    : []
  if (compressed.length === 1 && left.length !== 8) return undefined
  if (compressed.length === 2 && left.length + right.length > 7) return undefined
  const fill = compressed.length === 2 ? 8 - left.length - right.length : 0
  const parts = [...left, ...Array.from({ length: fill }, () => '0'), ...right]
  if (parts.length !== 8) return undefined
  const groups: number[] = []
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return undefined
    groups.push(Number.parseInt(part, 16))
  }
  return groups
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
  // Documentation, benchmark and deprecated relay blocks are not public destinations.
  if (a === 192 && b === 0) return true
  if (a === 192 && b === 88 && c === 99) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

/** Rebuild an IPv4 address from its two high and low 16-bit groups. */
function ipv4FromGroups(high: number, low: number): readonly number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff]
}

/** Whether a parsed IPv6 address belongs to any non-public or translation range. */
function isPrivateIpv6(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups
  // Unspecified :: and loopback ::1, plus the deprecated IPv4-compatible ::/96 block.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true
  // IPv4-mapped ::ffff:0:0/96 is classified by the embedded IPv4 destination.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateIpv4(ipv4FromGroups(g6, g7))
  }
  // NAT64 well-known 64:ff9b::/96 maps its embedded IPv4; local-use and unknown layouts fail closed.
  if (g0 === 0x64 && g1 === 0xff9b) {
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateIpv4(ipv4FromGroups(g6, g7))
    return true
  }
  // 6to4 2002::/16 embeds the IPv4 destination in groups 1 and 2.
  if (g0 === 0x2002) return isPrivateIpv4(ipv4FromGroups(g1, g2))
  // IETF protocol assignments 2001::/23 (Teredo, benchmarking, ORCHID and related) and documentation 2001:db8::/32.
  if (g0 === 0x2001 && (g1 <= 0x01ff || g1 === 0x0db8)) return true
  // Discard-only 100::/64 and documentation 3fff::/20.
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return true
  // Unique-local fc00::/7, link-local fe80::/10, deprecated site-local fec0::/10 and multicast ff00::/8.
  if ((g0 & 0xfe00) === 0xfc00) return true
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true
  if ((g0 & 0xff00) === 0xff00) return true
  // Only global unicast 2000::/3 is a public destination; reserved prefixes fail closed.
  return (g0 & 0xe000) !== 0x2000
}

/**
 * Whether a resolved address (IPv4 or IPv6) is not a public destination.
 * @param address - an IP literal, optionally bracketed or with a zone id.
 * @returns true for loopback, private, link-local, documentation, translation, multicast and unparseable addresses.
 */
export function isPrivateAddress(address: string): boolean {
  /* v8 ignore next -- split always yields at least one element. */
  const bare = address.replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  const version = isIP(bare)
  if (version === 4) {
    const octets = parseIpv4(bare)
    return octets === undefined || isPrivateIpv4(octets)
  }
  if (version === 6) {
    const groups = parseIpv6(bare)
    return groups === undefined || isPrivateIpv6(groups)
  }
  return true
}

/**
 * A validated URL plus the addresses a connection may use for it. Hostnames
 * carry every approved resolution so the transport can pin its socket to them;
 * IP literals and reserved test hosts skip resolution and carry none.
 */
export type DownloadTarget = {
  readonly url: URL
  readonly addresses: readonly ResolvedAddress[]
}

/**
 * Validate one URL and retain the addresses approved for its connection.
 * @param raw - the candidate URL.
 * @param resolveHost - host resolver (injected for tests).
 * @returns the parsed URL and its validated addresses.
 * @throws Error when the scheme, host or resolved address is not allowed.
 */
export async function resolveDownloadTarget(raw: string, resolveHost: DownloadHostResolver): Promise<DownloadTarget> {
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
    return { url, addresses: [] }
  }
  if (RESERVED_HOST_SUFFIX.test(hostname)) return { url, addresses: [] }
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
  return { url, addresses: [...addresses] }
}

/**
 * Validate one URL before it is fetched.
 * @param raw - the candidate URL.
 * @param resolveHost - host resolver (injected for tests).
 * @returns the parsed URL.
 * @throws Error when the scheme, host or resolved address is not allowed.
 */
export async function assertDownloadUrl(raw: string, resolveHost: DownloadHostResolver): Promise<URL> {
  return (await resolveDownloadTarget(raw, resolveHost)).url
}

/**
 * Fetch a URL with manual redirects, validating every hop.
 * @param url - the initial URL.
 * @param init - fetch options (the guard overrides `redirect`).
 * @param resolveHost - host resolver.
 * @param fetchImpl - fetch implementation.
 * @param onTarget - receives each validated hop before its fetch starts so
 *   the transport can pin the connection to the addresses just approved.
 * @returns the final non-redirect response.
 * @throws Error when a hop is refused or the chain exceeds {@link MAX_REDIRECTS}.
 */
export async function fetchFollowingSafeRedirects(
  url: string,
  init: RequestInit,
  resolveHost: DownloadHostResolver,
  fetchImpl: typeof fetch = globalThis.fetch,
  onTarget?: (target: DownloadTarget) => void,
): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const target = await resolveDownloadTarget(current, resolveHost)
    onTarget?.(target)
    const checked = target.url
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
