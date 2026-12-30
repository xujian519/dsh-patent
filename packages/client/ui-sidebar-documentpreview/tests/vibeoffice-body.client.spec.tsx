// @vitest-environment jsdom
/** VibeOffice body: iframe bridge handshake, loading, failure, and retry surfaces. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import {
  VibeOfficeBody, VIBEOFFICE_RENDER_TIMEOUT_MS, vibeOfficeFrameUrl, type VibeOfficeBodyProps,
} from '../src/client/vibeoffice/VibeOfficeBody.tsx'
import { parseChildMessage, VIBEOFFICE_MESSAGE_SOURCE } from '../src/client/vibeoffice/protocol.ts'
import { en } from '../src/client/vibeoffice/locales.ts'

const t = makeTranslate(en)

type BytesContent = Extract<VibeOfficeBodyProps['content'], { kind: 'bytes' }>

function bytesContent(version = 'v1'): BytesContent {
  return { kind: 'bytes', data: new Blob([new Uint8Array([1, 2, 3])]), version, absolutePath: '/work/claim.docx' }
}

function propsFor(content: BytesContent): VibeOfficeBodyProps {
  return {
    resourceAddress: 'dsh-resource://file/session/s/claim.docx',
    content,
    t,
    wrap: false,
  } as VibeOfficeBodyProps
}

function renderBody(content: BytesContent = bytesContent()) {
  return render(<VibeOfficeBody {...propsFor(content)} />)
}

interface FakeChild {
  readonly postMessage: ReturnType<typeof vi.fn>
}

function childOf(iframe: HTMLIFrameElement): FakeChild {
  const child: FakeChild = { postMessage: vi.fn() }
  Object.defineProperty(iframe, 'contentWindow', { value: child, configurable: true })
  return child
}

function reply(child: FakeChild, data: unknown, options: { origin?: string; source?: unknown } = {}): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', {
      data,
      origin: options.origin ?? window.location.origin,
      source: (options.source === undefined ? child : options.source) as never,
    }))
  })
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('VibeOffice body', () => {
  it('loads the vendored Quire page in a sandboxed iframe and opens document bytes after the handshake', async () => {
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    expect(iframe.getAttribute('src')).toBe(vibeOfficeFrameUrl(document.baseURI))
    expect(iframe.getAttribute('src')).toBe('http://localhost:3000/vibeoffice/quire/index.html')
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin')
    expect(iframe.getAttribute('allow')).toBe('focus-without-user-activation')
    expect(screen.getByRole('status', { name: en.loading })).toBeDefined()

    const child = childOf(iframe)
    fireEvent.load(iframe)
    expect(child.postMessage).toHaveBeenCalledWith({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'ping' }, window.location.origin)

    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(child.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'open' }),
      window.location.origin,
      expect.any(Array),
    ) })
    const open = child.postMessage.mock.calls.find(call => (call[0] as { type?: string }).type === 'open')
    expect(open).toBeDefined()
    const message = open![0] as { bytes: ArrayBuffer }
    expect(message.bytes).toBeInstanceOf(ArrayBuffer)
    expect(message.bytes.byteLength).toBe(3)
    expect(open![2]).toEqual([message.bytes])

    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 15 })
    expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
    expect(document.querySelector('[data-vibeoffice-preview]')?.getAttribute('data-vibeoffice-state')).toBe('ready')
  })

  it('ignores replies from another window, origin, or message source', async () => {
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(child.postMessage).toHaveBeenCalled() })

    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 'other window' }, { source: {} })
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 'other origin' }, { origin: 'https://evil.example' })
    reply(child, { source: 'someone-else', type: 'failed', message: 'foreign source' })
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 'x' })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeNull()
    expect(document.querySelector('[data-vibeoffice-preview]')?.getAttribute('data-vibeoffice-state')).toBe('loading')
    expect(screen.getByRole('status', { name: en.loading })).toBeDefined()
  })

  it('shows the failure view with the iframe message and retries with a fresh iframe', async () => {
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 'bad zip' })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined()
    expect(screen.getByText(en.failed.replace('{message}', 'bad zip'))).toBeDefined()
    expect(screen.queryByTitle(en.frame)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    const retried = screen.getByTitle(en.frame) as HTMLIFrameElement
    expect(retried).not.toBe(iframe)
    expect(screen.getByRole('status', { name: en.loading })).toBeDefined()
    const next = childOf(retried)
    fireEvent.load(retried)
    reply(next, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(next.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'open' }),
      window.location.origin,
      expect.any(Array),
    ) })
  })

  it('fails with the localized timeout when the iframe never reports a rendered revision', async () => {
    vi.useFakeTimers()
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('[data-vibeoffice-preview]')?.getAttribute('data-vibeoffice-state')).toBe('loading')
    act(() => { vi.advanceTimersByTime(VIBEOFFICE_RENDER_TIMEOUT_MS) })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined()
    expect(screen.getByText(en.failed.replace('{message}', en.timeout))).toBeDefined()
  })

  it('opens the new bytes when the document version changes', async () => {
    const first = bytesContent('v1')
    const { rerender } = render(<VibeOfficeBody {...propsFor(first)} />)
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(child.postMessage.mock.calls.filter(call => (call[0] as { type?: string }).type === 'open')).toHaveLength(1) })
    const second: BytesContent = { kind: 'bytes', data: new Blob([new Uint8Array([4, 5, 6, 7])]), version: 'v2', absolutePath: '/work/claim.docx' }
    rerender(<VibeOfficeBody {...propsFor(second)} />)
    await waitFor(() => { expect(child.postMessage.mock.calls.filter(call => (call[0] as { type?: string }).type === 'open')).toHaveLength(2) })
    const opens = child.postMessage.mock.calls.filter(call => (call[0] as { type?: string }).type === 'open')
    expect((opens[1]![0] as { bytes: ArrayBuffer }).bytes.byteLength).toBe(4)
  })

  it('parses only well-formed child messages', () => {
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })).toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 3 })).toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 3 })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 'x' })).toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 'x' })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed' })).toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: '' })
    expect(parseChildMessage(null)).toBeUndefined()
    expect(parseChildMessage('text')).toBeUndefined()
    expect(parseChildMessage({ source: 'other', type: 'hello' })).toBeUndefined()
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: -1 })).toBeUndefined()
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 1.5 })).toBeUndefined()
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'unknown' })).toBeUndefined()
  })
})
