// @vitest-environment jsdom
/** VibeOffice body: iframe bridge handshake, watchdog, failure recovery, and retry surfaces. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import {
  VibeOfficeBody, vibeOfficeFrameUrl, type VibeOfficeBodyProps,
} from '../src/client/vibeoffice/VibeOfficeBody.tsx'
import { parseChildMessage, VIBEOFFICE_MESSAGE_SOURCE } from '../src/client/vibeoffice/protocol.ts'
import { en } from '../src/client/vibeoffice/locales.ts'

const t = makeTranslate(en)
const TIMEOUT_MS = 15_000

type BodyContent = VibeOfficeBodyProps['content']

function bytesContent(version = 'v1', data = new Blob([new Uint8Array([1, 2, 3])])): Extract<BodyContent, { kind: 'bytes' }> {
  return { kind: 'bytes', data, version, absolutePath: '/work/claim.docx' }
}

function propsFor(content: BodyContent = bytesContent()): VibeOfficeBodyProps {
  return {
    resourceAddress: 'dsh-resource://file/session/s/claim.docx',
    content,
    t,
    timeoutMs: TIMEOUT_MS,
    wrap: false,
  } as VibeOfficeBodyProps
}

function renderBody(content: BodyContent = bytesContent()) {
  return render(<VibeOfficeBody {...propsFor(content)} />)
}

function blobWithArrayBuffer(read: () => Promise<ArrayBuffer>): Blob {
  const blob = new Blob([new Uint8Array([1, 2, 3])])
  Object.defineProperty(blob, 'arrayBuffer', { value: read, configurable: true })
  return blob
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

function openCalls(child: FakeChild): Array<{ message: { bytes: ArrayBuffer }; transfer: readonly unknown[] }> {
  const opens: Array<{ message: { bytes: ArrayBuffer }; transfer: readonly unknown[] }> = []
  for (const call of child.postMessage.mock.calls) {
    if ((call[0] as { type?: string }).type !== 'open') continue
    opens.push({ message: call[0] as { bytes: ArrayBuffer }, transfer: call[2] as readonly unknown[] })
  }
  return opens
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => { await Promise.resolve() })
  await act(async () => { await Promise.resolve() })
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
    await waitFor(() => { expect(openCalls(child)).toHaveLength(1) })
    const [open] = openCalls(child)
    expect(open!.message.bytes).toBeInstanceOf(ArrayBuffer)
    expect(open!.message.bytes.byteLength).toBe(3)
    expect(open!.transfer).toEqual([open!.message.bytes])

    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 15 })
    expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
    expect(document.querySelector('[data-vibeoffice-preview]')?.getAttribute('data-vibeoffice-state')).toBe('ready')
  })

  it('opens only after both the iframe load and the child hello arrive', async () => {
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    // hello before load: the document is not loaded yet
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await flushMicrotasks()
    expect(openCalls(child)).toHaveLength(0)
    fireEvent.load(iframe)
    await waitFor(() => { expect(openCalls(child)).toHaveLength(1) })
  })

  it('does not open while the iframe is loaded but the child has not greeted', async () => {
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    await flushMicrotasks()
    expect(openCalls(child)).toHaveLength(0)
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
    // A late reply from the retired iframe cannot move the failure view.
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    const retried = screen.getByTitle(en.frame) as HTMLIFrameElement
    expect(retried).not.toBe(iframe)
    expect(screen.getByRole('status', { name: en.loading })).toBeDefined()
    const next = childOf(retried)
    fireEvent.load(retried)
    reply(next, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(openCalls(next)).toHaveLength(1) })
  })

  it('uses the generic failure copy when the child reports an empty failure message', () => {
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed' })
    expect(screen.getByText(en.failed.replace('{message}', en.failedGeneric))).toBeDefined()
  })

  it.each([
    ['engine-not-ready', en.failedEngineNotReady],
    ['unreadable', en.failedUnreadable],
    ['missing-bytes', en.failedMissingBytes],
  ] as const)('maps the %s failure code to localized copy', (code, detail) => {
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', code })
    expect(screen.getByText(en.failed.replace('{message}', detail))).toBeDefined()
  })

  it('times out when the iframe page never greets', () => {
    vi.useFakeTimers()
    renderBody()
    expect(document.querySelector('[data-vibeoffice-preview]')?.getAttribute('data-vibeoffice-state')).toBe('loading')
    act(() => { vi.advanceTimersByTime(TIMEOUT_MS) })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined()
    expect(screen.getByText(en.failed.replace('{message}', en.timeout))).toBeDefined()
  })

  it('uses the injected render timeout', () => {
    vi.useFakeTimers()
    render(<VibeOfficeBody {...{ ...propsFor(), timeoutMs: 5000 }} />)
    act(() => { vi.advanceTimersByTime(4999) })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined()
  })

  it('times out when the iframe loads but the child never greets', () => {
    vi.useFakeTimers()
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    act(() => { vi.advanceTimersByTime(TIMEOUT_MS) })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined()
    expect(openCalls(child)).toHaveLength(0)
  })

  it('fails with the localized timeout when the iframe never reports a rendered revision', async () => {
    vi.useFakeTimers()
    renderBody()
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await flushMicrotasks()
    expect(document.querySelector('[data-vibeoffice-preview]')?.getAttribute('data-vibeoffice-state')).toBe('loading')
    act(() => { vi.advanceTimersByTime(TIMEOUT_MS) })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined()
    expect(screen.getByText(en.failed.replace('{message}', en.timeout))).toBeDefined()
  })

  it('opens the new bytes when the document version changes and does not resend on duplicate hello', async () => {
    const first = bytesContent('v1')
    const { rerender } = render(<VibeOfficeBody {...propsFor(first)} />)
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(openCalls(child)).toHaveLength(1) })
    // A repeated greeting for the same revision keeps the single open message.
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await flushMicrotasks()
    expect(openCalls(child)).toHaveLength(1)

    const second = bytesContent('v2', new Blob([new Uint8Array([4, 5, 6, 7])]))
    rerender(<VibeOfficeBody {...propsFor(second)} />)
    await waitFor(() => { expect(openCalls(child)).toHaveLength(2) })
    expect(openCalls(child)[1]!.message.bytes.byteLength).toBe(4)
  })

  it('restarts the handshake with new bytes after a failed revision', async () => {
    const first = bytesContent('v1')
    const { rerender } = render(<VibeOfficeBody {...propsFor(first)} />)
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(openCalls(child)).toHaveLength(1) })
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 'bad zip' })
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined()

    const second = bytesContent('v2', new Blob([new Uint8Array([4, 5, 6, 7])]))
    rerender(<VibeOfficeBody {...propsFor(second)} />)
    const fresh = screen.getByTitle(en.frame) as HTMLIFrameElement
    expect(fresh).not.toBe(iframe)
    expect(screen.getByRole('status', { name: en.loading })).toBeDefined()
    const next = childOf(fresh)
    await flushMicrotasks()
    expect(openCalls(next)).toHaveLength(0)
    fireEvent.load(fresh)
    reply(next, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(openCalls(next)).toHaveLength(1) })
    expect(openCalls(next)[0]!.message.bytes.byteLength).toBe(4)
    reply(next, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 2 })
    expect(document.querySelector('[data-vibeoffice-preview]')?.getAttribute('data-vibeoffice-state')).toBe('ready')
  })

  it('drops a pending read when another hello restarts the handshake', async () => {
    const deferred = Promise.withResolvers<ArrayBuffer>()
    const content = bytesContent('v1', blobWithArrayBuffer(() => deferred.promise))
    renderBody(content)
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await flushMicrotasks()
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await flushMicrotasks()
    deferred.resolve(new ArrayBuffer(3))
    await flushMicrotasks()
    expect(openCalls(child)).toHaveLength(1)
    expect(openCalls(child)[0]!.message.bytes.byteLength).toBe(3)
  })

  it('ignores a read rejection after another hello restarted the handshake', async () => {
    const deferreds: Array<PromiseWithResolvers<ArrayBuffer>> = []
    const blob = blobWithArrayBuffer(() => {
      const deferred = Promise.withResolvers<ArrayBuffer>()
      deferreds.push(deferred)
      return deferred.promise
    })
    renderBody(bytesContent('v1', blob))
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await flushMicrotasks()
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await flushMicrotasks()
    expect(deferreds).toHaveLength(2)
    deferreds[0]!.reject(new Error('late failure'))
    await flushMicrotasks()
    expect(document.querySelector('[data-vibeoffice-failed]')).toBeNull()
    expect(document.querySelector('[data-vibeoffice-preview]')?.getAttribute('data-vibeoffice-state')).toBe('loading')
  })

  it('reports a read rejection as the failure message', async () => {
    const content = bytesContent('v1', blobWithArrayBuffer(() => Promise.reject(new Error('read failed'))))
    renderBody(content)
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined() })
    expect(screen.getByText(en.failed.replace('{message}', 'read failed'))).toBeDefined()
  })

  it('stringifies a non-Error read rejection and falls back to the generic copy for an empty message', async () => {
    const content = bytesContent('v1', blobWithArrayBuffer(() => {
      const deferred = Promise.withResolvers<ArrayBuffer>()
      deferred.reject('raw failure')
      return deferred.promise
    }))
    renderBody(content)
    const iframe = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child = childOf(iframe)
    fireEvent.load(iframe)
    reply(child, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined() })
    expect(screen.getByText(en.failed.replace('{message}', 'raw failure'))).toBeDefined()

    cleanup()
    const empty = bytesContent('v1', blobWithArrayBuffer(() => Promise.reject(new Error(''))))
    renderBody(empty)
    const iframe2 = screen.getByTitle(en.frame) as HTMLIFrameElement
    const child2 = childOf(iframe2)
    fireEvent.load(iframe2)
    reply(child2, { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    await waitFor(() => { expect(document.querySelector('[data-vibeoffice-failed]')).toBeDefined() })
    expect(screen.getByText(en.failed.replace('{message}', en.failedGeneric))).toBeDefined()
  })

  it('renders nothing for non-byte content', () => {
    const content: BodyContent = { kind: 'text', text: 'plain', pages: [], eof: true }
    const { container } = render(<VibeOfficeBody {...propsFor(content)} />)
    expect(container.firstChild).toBeNull()
    expect(screen.queryByTitle(en.frame)).toBeNull()
  })

  it('parses only well-formed child messages', () => {
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })).toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'hello' })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 3 })).toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 3 })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 'x' })).toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 'x' })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed' })).toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: '' })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 7 })).toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: '' })
    expect(parseChildMessage(null)).toBeUndefined()
    expect(parseChildMessage('text')).toBeUndefined()
    expect(parseChildMessage({ source: 'other', type: 'hello' })).toBeUndefined()
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE })).toBeUndefined()
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered' })).toBeUndefined()
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: -1 })).toBeUndefined()
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'rendered', pages: 1.5 })).toBeUndefined()
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'unknown' })).toBeUndefined()
  })

  it('keeps the first 500 characters of a failure reply', () => {
    const exact = 'a'.repeat(500)
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: exact }))
      .toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: exact })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: `${exact}b` }))
      .toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: exact })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: '汉'.repeat(501) }))
      .toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: '汉'.repeat(500) })
  })

  it('parses known failure codes and drops unknown ones', () => {
    const codes = ['engine-not-ready', 'unreadable', 'missing-bytes'] as const
    for (const code of codes) {
      expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', code }))
        .toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', code, message: '' })
    }
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', code: 'other', message: 'x' }))
      .toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: 'x' })
    expect(parseChildMessage({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', code: 7 }))
      .toEqual({ source: VIBEOFFICE_MESSAGE_SOURCE, type: 'failed', message: '' })
  })
})
