import { describe, expect, it, vi } from 'vitest'
import {
  assertDownloadUrl,
  fetchFollowingSafeRedirects,
  isPrivateAddress,
  type DownloadHostResolver,
} from '../src/tool/internal/url-guard.ts'

/** Resolver returning one fixed address. */
const resolving = (address: string): DownloadHostResolver => async () => [{ address, family: address.includes(':') ? 6 : 4 }]

describe('isPrivateAddress', () => {
  it('rejects loopback, private, link-local, CGNAT and multicast IPv4', () => {
    for (const address of ['0.0.0.0', '10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '198.18.0.1', '224.0.0.1']) {
      expect(isPrivateAddress(address), address).toBe(true)
    }
    for (const address of ['192.0.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1']) {
      expect(isPrivateAddress(address), address).toBe(true)
    }
    expect(isPrivateAddress('8.8.8.8')).toBe(false)
    expect(isPrivateAddress('172.32.0.1')).toBe(false)
    expect(isPrivateAddress('198.50.100.1')).toBe(false)
    expect(isPrivateAddress('203.1.113.1')).toBe(false)
  })

  it('rejects loopback, unique-local, link-local and mapped private IPv6', () => {
    for (const address of ['::', '::1', 'fc00::1', 'fd12::1', 'fe80::1', 'febf::1', '::ffff:10.0.0.1', '::1%lo0']) {
      expect(isPrivateAddress(address), address).toBe(true)
    }
    expect(isPrivateAddress('::ffff:1.2.3')).toBe(true)
    expect(isPrivateAddress('::ffff:999.1.1.1')).toBe(true)
    expect(isPrivateAddress('2001:db8::1')).toBe(false)
    expect(isPrivateAddress('not-an-ip')).toBe(true)
  })
})

describe('assertDownloadUrl', () => {
  it('accepts http/https public literals and reserved test hosts', async () => {
    await expect(assertDownloadUrl('https://8.8.8.8/a.pdf', resolving('8.8.8.8'))).resolves.toBeInstanceOf(URL)
    await expect(assertDownloadUrl('http://[2001:db8::1]/a.pdf', resolving('2001:db8::1'))).resolves.toBeInstanceOf(URL)
    await expect(assertDownloadUrl('https://doc.example/a.pdf', resolving('10.0.0.1'))).resolves.toBeInstanceOf(URL)
  })

  it('rejects malformed URLs, other schemes, credentials and localhost', async () => {
    await expect(assertDownloadUrl('not a url', resolving('8.8.8.8'))).rejects.toThrow(/不是合法 URL/)
    await expect(assertDownloadUrl('ftp://8.8.8.8/a.pdf', resolving('8.8.8.8'))).rejects.toThrow(/只允许 http\/https/)
    await expect(assertDownloadUrl('https://user:pass@8.8.8.8/a.pdf', resolving('8.8.8.8'))).rejects.toThrow(/用户名或密码/)
    await expect(assertDownloadUrl('http://localhost/a.pdf', resolving('127.0.0.1'))).rejects.toThrow(/本机地址/)
    await expect(assertDownloadUrl('http://x.localhost/a.pdf', resolving('127.0.0.1'))).rejects.toThrow(/本机地址/)
    await expect(assertDownloadUrl('http://', resolving('8.8.8.8'))).rejects.toThrow(/不是合法 URL/)
  })

  it('rejects private literals and hostnames resolving to private addresses', async () => {
    await expect(assertDownloadUrl('http://127.0.0.1/a.pdf', resolving('127.0.0.1'))).rejects.toThrow(/私网地址/)
    await expect(assertDownloadUrl('https://internal.example.org/a.pdf', resolving('10.0.0.7'))).rejects.toThrow(/解析到私网地址/)
  })

  it('accepts a public DNS answer and treats a non-Error rejection as text', async () => {
    await expect(assertDownloadUrl('https://doc.example.com/a.pdf', resolving('8.8.8.8'))).resolves.toBeInstanceOf(URL)
    await expect(assertDownloadUrl('https://doc.example.com/a.pdf', async () => { throw 'offline' }))
      .rejects.toThrow(/无法解析主机 doc.example.com：offline/)
  })

  it('fails closed when the host cannot be resolved', async () => {
    await expect(assertDownloadUrl('https://unknown.example.com/a.pdf', async () => { throw new Error('ENOTFOUND') }))
      .rejects.toThrow(/无法解析主机/)
    await expect(assertDownloadUrl('https://empty.example.com/a.pdf', async () => [])).rejects.toThrow(/没有可用地址/)
  })
})

describe('fetchFollowingSafeRedirects', () => {
  const response = (status: number, location?: string): Response =>
    new Response(null, { status, headers: location === undefined ? {} : { location } })

  it('follows a public redirect and returns the final response', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response(302, 'https://cdn.example/b.pdf'))
      .mockResolvedValueOnce(response(200))
    const final = await fetchFollowingSafeRedirects('https://doc.example/a.pdf', {}, resolving('8.8.8.8'), fetchImpl)
    expect(final.status).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://cdn.example/b.pdf')
  })

  it('cancels a redirect response body before following the next hop and tolerates cancel failures', async () => {
    let cancelled = false
    const redirectWithBody = (): Response => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array([1])) },
      cancel() { cancelled = true; throw new Error('cancel failed') },
    }), { status: 302, headers: { location: 'https://cdn.example/b.pdf' } })
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(redirectWithBody())
      .mockResolvedValueOnce(response(200))
    const final = await fetchFollowingSafeRedirects('https://doc.example/a.pdf', {}, resolving('8.8.8.8'), fetchImpl)
    expect(final.status).toBe(200)
    expect(cancelled).toBe(true)
  })

  it('refuses a redirect to a private address', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(response(302, 'http://169.254.169.254/latest'))
    await expect(fetchFollowingSafeRedirects('https://doc.example/a.pdf', {}, resolving('8.8.8.8'), fetchImpl))
      .rejects.toThrow(/私网地址/)
  })

  it('returns a redirect without Location and refuses more than five hops', async () => {
    const noLocation = vi.fn<typeof fetch>().mockResolvedValueOnce(response(302))
    expect((await fetchFollowingSafeRedirects('https://doc.example/a.pdf', {}, resolving('8.8.8.8'), noLocation)).status).toBe(302)
    const emptyLocation = vi.fn<typeof fetch>().mockResolvedValueOnce(response(302, ''))
    expect((await fetchFollowingSafeRedirects('https://doc.example/a.pdf', {}, resolving('8.8.8.8'), emptyLocation)).status).toBe(302)

    const loop = vi.fn<typeof fetch>().mockResolvedValue(response(302, 'https://doc.example/next.pdf'))
    await expect(fetchFollowingSafeRedirects('https://doc.example/a.pdf', {}, resolving('8.8.8.8'), loop))
      .rejects.toThrow(/重定向超过/)
  })
})
