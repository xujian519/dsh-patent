import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import {
  createPinnedFetch,
  createPinnedLookup,
  pinTarget,
  type AddressPins,
} from '../src/tool/internal/pinned-transport.ts'
import { resolveDownloadTarget } from '../src/tool/internal/url-guard.ts'

type PinnedLookup = ReturnType<typeof createPinnedLookup>
type LookupOptions = Parameters<PinnedLookup>[1]
type LookupCallback = Parameters<PinnedLookup>[2]

/** Run one custom lookup and capture its callback. */
function lookup(lookupFn: PinnedLookup, hostname: string, options: LookupOptions): Promise<{
  error: NodeJS.ErrnoException | null
  address: Parameters<LookupCallback>[1]
  family: number | undefined
}> {
  return new Promise((resolve) => {
    lookupFn(hostname, options, (error, address, family) => {
      resolve({ error, address, family })
    })
  })
}

describe('pinned download transport', () => {
  it('resolves only from the validated pin map in single and all modes', async () => {
    const pins: AddressPins = new Map([
      ['public.test', [
        { address: '93.184.216.34', family: 4 },
        { address: '2606:4700:4700::1111', family: 6 },
      ]],
    ])
    const pinned = createPinnedLookup(pins)
    const one = await lookup(pinned, 'Public.test', {})
    expect(one.error).toBeNull()
    expect(one.address).toBe('93.184.216.34')
    expect(one.family).toBe(4)
    const all = await lookup(pinned, 'public.test', { all: true })
    expect(all.error).toBeNull()
    expect(all.address).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ])

    const missing = await lookup(pinned, 'rebind.test', {})
    expect(missing.error?.code).toBe('ENOTFOUND')
    expect(String(missing.error?.message)).toContain('rebind.test')
  })

  it('pins the first validated resolution even when a later DNS answer would be private', async () => {
    const pins: AddressPins = new Map()
    let lookups = 0
    const resolver = async () => {
      lookups += 1
      return lookups === 1
        ? [{ address: '93.184.216.34', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }]
    }
    pinTarget(pins, await resolveDownloadTarget('https://rebind.example.org/a.pdf', resolver))
    const answer = await lookup(createPinnedLookup(pins), 'rebind.example.org', {})
    expect(answer.error).toBeNull()
    expect(answer.address).toBe('93.184.216.34')
    expect(lookups).toBe(1)
  })

  it('connects to the pinned address without resolving the hostname and preserves the Host header', async () => {
    let seenHost: string | undefined
    let requests = 0
    const server = createServer((request, response) => {
      requests += 1
      seenHost = request.headers.host
      response.writeHead(200, { 'content-type': 'application/pdf' })
      response.end('%PDF-1.4')
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const port = (server.address() as AddressInfo).port
    const pins: AddressPins = new Map([['rebind.test', [{ address: '127.0.0.1', family: 4 }]]])
    const pinned = await createPinnedFetch(pins)
    try {
      const response = await pinned.fetch(`http://rebind.test:${port}/paper.pdf`, { redirect: 'manual' })
      expect(response.status).toBe(200)
      await response.arrayBuffer()
      expect(seenHost).toBe(`rebind.test:${port}`)

      const viaUrl = await pinned.fetch(new URL(`http://rebind.test:${port}/paper.pdf`), { redirect: 'manual' })
      expect(viaUrl.status).toBe(200)
      await viaUrl.arrayBuffer()
      const viaRequest = await pinned.fetch(new Request(`http://rebind.test:${port}/paper.pdf`), { redirect: 'manual' })
      expect(viaRequest.status).toBe(200)
      await viaRequest.arrayBuffer()
      expect(requests).toBe(3)

      await expect(pinned.fetch(`http://unpinned.test:${port}/paper.pdf`, { redirect: 'manual' })).rejects.toThrow()
      expect(requests).toBe(3)
    } finally {
      await pinned.close()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    }
  })
})
