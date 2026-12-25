import { describe, expect, it, vi } from 'vitest'
import {
  assertDownloadUrl,
  fetchFollowingSafeRedirects,
  isPrivateAddress,
  resolveDownloadTarget,
  type DownloadHostResolver,
  type DownloadTarget,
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
    for (const address of ['192.88.99.1', '240.0.0.1', '255.255.255.255']) {
      expect(isPrivateAddress(address), address).toBe(true)
    }
  })

  it('rejects loopback, unique-local, link-local and mapped private IPv6', () => {
    for (const address of ['::', '::1', 'fc00::1', 'fd12::1', 'fe80::1', 'febf::1', '::ffff:10.0.0.1', '::1%lo0']) {
      expect(isPrivateAddress(address), address).toBe(true)
    }
    expect(isPrivateAddress('::ffff:1.2.3')).toBe(true)
    expect(isPrivateAddress('::ffff:999.1.1.1')).toBe(true)
    expect(isPrivateAddress('not-an-ip')).toBe(true)
  })

  it('classifies normalized, compressed and expanded IPv6 forms by range', () => {
    for (const address of [
      '0:0:0:0:0:0:0:0',
      '0:0:0:0:0:0:0:1',
      'fec0::1',
      'ff02::1',
      '::ffff:7f00:1',
      '[::ffff:7f00:1]',
      '0:0:0:0:0:ffff:7f00:1',
      '::FFFF:7F00:1',
      '::ffff:a00:1',
      '::7f00:1',
      '::a00:1',
      '::808:808',
      '64:ff9b::7f00:1',
      '64:ff9b:1::a00:1',
      '2002:7f00:1::',
      '2002:a00:1::',
      '2001::1',
      '2001:2::1',
      '2001:db8::1',
      '3fff::1',
      '100::1',
    ]) {
      expect(isPrivateAddress(address), address).toBe(true)
    }
    for (const address of [
      '2606:4700:4700::1111',
      '2001:4860:4860::8888',
      '::ffff:808:808',
      '64:ff9b::808:808',
      '2002:808:808::',
    ]) {
      expect(isPrivateAddress(address), address).toBe(false)
    }
  })
})

describe('assertDownloadUrl', () => {
  it('accepts http/https public literals and reserved test hosts', async () => {
    await expect(assertDownloadUrl('https://8.8.8.8/a.pdf', resolving('8.8.8.8'))).resolves.toBeInstanceOf(URL)
    await expect(assertDownloadUrl('http://[2606:4700:4700::1111]/a.pdf', resolving('2606:4700:4700::1111'))).resolves.toBeInstanceOf(URL)
    await expect(assertDownloadUrl('https://doc.example/a.pdf', resolving('10.0.0.1'))).resolves.toBeInstanceOf(URL)
  })

  it('rejects URL-normalized IPv4-mapped, compatible and reserved IPv6 literals', async () => {
    for (const url of [
      'http://[::ffff:127.0.0.1]/x.pdf',
      'http://[::ffff:10.0.0.1]/x.pdf',
      'http://[::7f00:1]/x.pdf',
      'http://[64:ff9b::7f00:1]/x.pdf',
      'http://[2002:7f00:1::]/x.pdf',
      'http://[2001:db8::1]/x.pdf',
    ]) {
      await expect(assertDownloadUrl(url, resolving('8.8.8.8')), url).rejects.toThrow(/私网地址/)
    }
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

  it('returns the validated addresses for a resolved hostname and none for literals', async () => {
    const addresses = [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }]
    const target = await resolveDownloadTarget('https://docs.example.org/a.pdf', async () => addresses)
    expect(target.url.hostname).toBe('docs.example.org')
    expect(target.addresses).toEqual(addresses)
    const literal = await resolveDownloadTarget('https://8.8.8.8/a.pdf', async () => [{ address: '10.0.0.1', family: 4 }])
    expect(literal.addresses).toEqual([])
  })

  it('reports each validated hop with its pinned addresses before the fetch runs', async () => {
    const targets: DownloadTarget[] = []
    const resolver = vi.fn<DownloadHostResolver>()
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }])
      .mockResolvedValueOnce([{ address: '2606:4700:4700::1111', family: 6 }])
    const fetchImpl = vi.fn()
      .mockImplementationOnce(async () => {
        expect(targets).toHaveLength(1)
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.org/b.pdf' } })
      })
      .mockImplementationOnce(async () => {
        expect(targets).toHaveLength(2)
        return new Response(null, { status: 200 })
      })
    await fetchFollowingSafeRedirects('https://docs.example.org/a.pdf', {}, resolver, fetchImpl, (target) => { targets.push(target) })
    expect(resolver).toHaveBeenCalledTimes(2)
    expect(targets.map(target => [target.url.hostname, target.addresses])).toEqual([
      ['docs.example.org', [{ address: '93.184.216.34', family: 4 }]],
      ['cdn.example.org', [{ address: '2606:4700:4700::1111', family: 6 }]],
    ])
  })
})

describe('fetchFollowingSafeRedirects', () => {
  const response = (status: number, location?: string): Response =>
    new Response(null, { status, headers: location === undefined ? {} : { location } })

  it('follows a public redirect and returns the final response', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response(302, 'https://cdn.example.org/b.pdf'))
      .mockResolvedValueOnce(response(200))
    const final = await fetchFollowingSafeRedirects('https://docs.example.org/a.pdf', {}, resolving('8.8.8.8'), fetchImpl)
    expect(final.status).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://cdn.example.org/b.pdf')
  })

  it('cancels a redirect response body before following the next hop and tolerates cancel failures', async () => {
    let cancelled = false
    const redirectWithBody = (): Response => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array([1])) },
      cancel() { cancelled = true; throw new Error('cancel failed') },
    }), { status: 302, headers: { location: 'https://cdn.example.org/b.pdf' } })
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(redirectWithBody())
      .mockResolvedValueOnce(response(200))
    const final = await fetchFollowingSafeRedirects('https://docs.example.org/a.pdf', {}, resolving('8.8.8.8'), fetchImpl)
    expect(final.status).toBe(200)
    expect(cancelled).toBe(true)
  })

  it('refuses a redirect to a private address', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(response(302, 'http://169.254.169.254/latest'))
    await expect(fetchFollowingSafeRedirects('https://docs.example.org/a.pdf', {}, resolving('8.8.8.8'), fetchImpl))
      .rejects.toThrow(/私网地址/)
  })

  it('returns a redirect without Location and refuses more than five hops', async () => {
    const noLocation = vi.fn<typeof fetch>().mockResolvedValueOnce(response(302))
    expect((await fetchFollowingSafeRedirects('https://docs.example.org/a.pdf', {}, resolving('8.8.8.8'), noLocation)).status).toBe(302)
    const emptyLocation = vi.fn<typeof fetch>().mockResolvedValueOnce(response(302, ''))
    expect((await fetchFollowingSafeRedirects('https://docs.example.org/a.pdf', {}, resolving('8.8.8.8'), emptyLocation)).status).toBe(302)

    const loop = vi.fn<typeof fetch>().mockResolvedValue(response(302, 'https://doc.example/next.pdf'))
    await expect(fetchFollowingSafeRedirects('https://docs.example.org/a.pdf', {}, resolving('8.8.8.8'), loop))
      .rejects.toThrow(/重定向超过/)
  })
})
