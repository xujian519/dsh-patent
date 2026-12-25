/**
 * Pinned transport for `paper_download`: the approved DNS answers from
 * {@link resolveDownloadTarget} are installed as the connection's only lookup
 * result, so the socket cannot land on a different address if the resolver
 * changes between validation and connect. Host, TLS SNI and certificate checks
 * still use the original URL hostname.
 * @module @deepseek-ai/dsh-tool-literature/tool/internal/pinned-transport
 */

import { isIP, type LookupFunction } from 'node:net'
import type { RequestInit as UndiciRequestInit } from 'undici'
import { proxyRouteFor } from '@deepseek-ai/dsh-http-proxy'
import type { DownloadTarget, ResolvedAddress } from './url-guard.ts'

/** Validated addresses keyed by lower-case hostname for one download call. */
export type AddressPins = Map<string, readonly ResolvedAddress[]>

/**
 * Record the addresses approved for a validated target, replacing any previous
 * entry for the same hostname.
 * @param pins - the call's pin map.
 * @param target - the target returned by URL validation.
 */
export function pinTarget(pins: AddressPins, target: DownloadTarget): void {
  if (target.addresses.length === 0) return
  pins.set(target.url.hostname.toLowerCase(), target.addresses)
}

/**
 * Build a Node lookup function that answers only from the validated pin map
 * and fails closed for any hostname that was never validated.
 * @param pins - the call's pin map.
 * @returns a lookup function for the pinned connection.
 */
export function createPinnedLookup(pins: AddressPins): LookupFunction {
  return (hostname, options, callback) => {
    const addresses = pins.get(hostname.toLowerCase())
    const first = addresses?.[0]
    if (addresses === undefined || first === undefined) {
      callback(unpinnedHostError(hostname), options.all === true ? [] : '', 4)
      return
    }
    if (options.all === true) {
      callback(null, addresses.map(entry => ({ address: entry.address, family: entry.family })))
      return
    }
    callback(null, first.address, first.family)
  }
}

/** Create the fail-closed error for a hostname that never passed URL validation. */
function unpinnedHostError(hostname: string): NodeJS.ErrnoException {
  const error = /* plain-error: Node DNS lookup callback requires an errno-coded failure */ new Error(`拒绝连接未经校验的主机：${hostname}`) as NodeJS.ErrnoException
  error.code = 'ENOTFOUND'
  return error
}

/** A fetch bound to one call's pin map, plus the disposal that closes its transport. */
export type PinnedFetch = {
  readonly fetch: typeof fetch
  close(): Promise<void>
}

/**
 * Build a fetch whose direct connections use only the call's validated
 * addresses. A hop the process proxy policy routes through a proxy keeps using
 * that route's dispatcher, since the proxy owns the target connection.
 * @param pins - the call's pin map, filled before each fetch by the URL guard.
 * @returns the pinned fetch and its disposer.
 */
export async function createPinnedFetch(pins: AddressPins): Promise<PinnedFetch> {
  const { Agent, fetch: undiciFetch } = await import('undici')
  // proxy-exempt: per-request address pinning requires a dedicated lookup; proxied hops use proxyRouteFor instead.
  const agent = new Agent({ connect: { lookup: createPinnedLookup(pins) } })
  const pinnedFetch: typeof fetch = async (input, init) => {
    let href: string
    if (typeof input === 'string') href = input
    else if (input instanceof URL) href = input.href
    else href = input.url
    const url = new URL(href)
    const route = proxyRouteFor(url)
    const request = init as UndiciRequestInit | undefined
    if (route.proxied) {
      // A proxy resolves a hostname independently of the addresses pinned here.
      if (isIP(url.hostname.replace(/^\[|\]$/g, '')) === 0) {
        throw /* plain-error: transport rejects a hostname whose destination cannot be pinned through a proxy */ new Error(`拒绝通过代理下载未经地址固定的主机：${url.hostname}`)
      }
      // proxy-exempt: proxied IP-literal hops use the policy-installed route dispatcher, not the direct pinned agent.
      return await undiciFetch(href, { ...request, dispatcher: route.dispatcher }) as Response
    }
    // proxy-exempt: direct hops must connect only to the validated addresses through the pinned agent.
    return await undiciFetch(href, { ...request, dispatcher: agent }) as Response
  }
  return {
    fetch: pinnedFetch,
    close: async () => {
      await agent.close()
    },
  }
}
