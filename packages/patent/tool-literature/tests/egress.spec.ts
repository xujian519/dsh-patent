import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installProxyFromEnvironment } from '@deepseek-ai/dsh-http-proxy'
import { createPinnedFetch, type AddressPins } from '../src/tool/internal/pinned-transport.ts'

let seen: string[] = []
let proxy: Server
let proxyUrl: string

beforeAll(async () => {
  proxy = createServer((request, response) => {
    seen.push(`REQ ${request.url ?? ''}`)
    response.writeHead(502); response.end('fake-proxy')
  })
  proxy.on('connect', (request, socket) => {
    seen.push(`CONNECT ${request.url ?? ''}`)
    socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); socket.end()
  })
  const address = await new Promise<AddressInfo>((resolve) => {
    proxy.listen(0, '127.0.0.1', () => { resolve(proxy.address() as AddressInfo) })
  })
  proxyUrl = `http://127.0.0.1:${String(address.port)}`
})
afterAll(async () => { await new Promise<void>((resolve) => { proxy.close(() => { resolve() }) }) })

/** The launch environment of a user who exported one proxy for both schemes. */
function proxyEnv(): { get(name: string): { value: string } | undefined } {
  return { get: name => (name === 'HTTP_PROXY' || name === 'HTTPS_PROXY' ? { value: proxyUrl } : undefined) }
}

describe('paper_download pinned transport egress', () => {
  it('routes a proxied IP literal through the installed proxy policy', async () => {
    seen = []
    const pinned = await createPinnedFetch(new Map())
    const dispose = await installProxyFromEnvironment(proxyEnv(), () => undefined)
    try {
      await pinned.fetch('http://93.184.216.34/paper.pdf', { redirect: 'manual' }).catch(() => undefined)
    } finally {
      await dispose()
      await pinned.close()
    }
    expect(seen).toEqual(['REQ http://93.184.216.34/paper.pdf'])
  })

  it('refuses a proxied hostname before the proxy can resolve it', async () => {
    seen = []
    const pins: AddressPins = new Map([['proxied.example.org', [{ address: '93.184.216.34', family: 4 }]]])
    const pinned = await createPinnedFetch(pins)
    const dispose = await installProxyFromEnvironment(proxyEnv(), () => undefined)
    try {
      await expect(pinned.fetch('http://proxied.example.org/paper.pdf', { redirect: 'manual' }))
        .rejects.toThrow('拒绝通过代理下载未经地址固定的主机')
    } finally {
      await dispose()
      await pinned.close()
    }
    expect(seen).toEqual([])
  })

  it('connects a direct hop only to the pinned address instead of system DNS', async () => {
    const target = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/pdf' })
      response.end('%PDF-1.4')
    })
    await new Promise<void>((resolve) => { target.listen(0, '127.0.0.1', resolve) })
    const port = (target.address() as AddressInfo).port
    const pins: AddressPins = new Map([['direct.example.org', [{ address: '127.0.0.1', family: 4 }]]])
    const pinned = await createPinnedFetch(pins)
    try {
      const response = await pinned.fetch(`http://direct.example.org:${String(port)}/paper.pdf`, { redirect: 'manual' })
      expect(response.status).toBe(200)
      await response.arrayBuffer()
    } finally {
      await pinned.close()
      await new Promise<void>((resolve) => { target.close(() => { resolve() }) })
    }
  })
})
