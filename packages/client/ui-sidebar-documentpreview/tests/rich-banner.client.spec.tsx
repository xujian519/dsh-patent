// @vitest-environment jsdom
/** Rich conflict, save-failure, and close-request banner actions. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useSyncExternalStore, type ComponentType } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import type { WorkspaceFileStat } from '@deepseek-ai/dsh-api-workspace-files/types'
import { Banner, type RichBannerProps } from '../src/client/rich/Banner.tsx'
import { RichController } from '../src/client/rich/controller.ts'
import { createRichStore } from '../src/client/rich/store.ts'
import { decodeMarkdown, ownBytes } from '../src/client/rich/codec.ts'
import { canonicalizeMarkdown } from '../src/client/rich/proof.ts'
import { en } from '../src/client/rich/locales.ts'
import type { WriteWorkspaceFileBytes } from '../src/client/rpc.ts'

const SESSION = brandString<SessionId>('s')
const TAB = brandString<TabId>('tab-banner')
const RESOURCE = 'dsh-resource://file/session/s/notes.md'
const encoder = new TextEncoder()
const t = ((key: keyof typeof en, params?: Record<string, unknown>) => {
  let text: string = en[key]
  if (params !== undefined) for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value))
  return text
}) as RichBannerProps['t']

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn(async () => {}) },
  })
})
afterEach(cleanup)

function setup() {
  const store = createRichStore().create()
  const subscribe = (onChange: () => void): (() => void) => store.subscribe(onChange)
  const getSnapshot = (): ReturnType<typeof store.getSnapshot> => store.getSnapshot()
  const write = vi.fn<WriteWorkspaceFileBytes>(async () => ({
    ok: true, value: { absolutePath: '/w/notes.md', version: 'v2', bytes: 1 },
  }))
  const stat = vi.fn(async () => ({
    ok: true as const, value: { absolutePath: '/w/notes.md', version: 'v9' } satisfies WorkspaceFileStat,
  }))
  const controller = new RichController({
    actions: store.actions, write, stat, limits: { maxBytes: 100_000, maxOverrideBytes: 100_000 }, debounceMs: 1000,
  })
  const abort = new AbortController()
  const close = vi.fn()
  const adoptBytes = vi.fn()
  const setRefreshHeld = vi.fn()
  const reloadDocument = vi.fn()
  const meta = { version: 'v1' as string | undefined }
  const props = {
    useTabInfo: () => ({
      sidebar: { expanded: true, fullscreen: false },
      panel: { id: 'pane', isFloating: false },
      tab: {
        id: TAB, kind: 'text', contentId: RESOURCE, title: 'notes.md', visible: true,
        navigation: { address: RESOURCE, params: undefined, revision: 1 },
        signal: abort.signal,
        actions: { bindCommands: vi.fn(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close },
      },
    }),
    useResource: (): ResourceSnapshot<WorkspaceFileStat> => ({
      status: 'live',
      value: { absolutePath: '/w/notes.md', version: meta.version ?? 'v1', bytes: 10 },
      failure: undefined,
    }),
    useStore: <S,>(selector: (state: ReturnType<typeof store.getSnapshot>) => S): S =>
      selector(useSyncExternalStore(subscribe, getSnapshot)),
    controller,
    limits: { maxBytes: 100_000, maxOverrideBytes: 100_000 },
    t,
    adoptBytes,
    setRefreshHeld,
    reloadDocument,
  }
  const open = () => {
    const file = { data: encoder.encode('# Title\n'), version: 'v1', absolutePath: '/w/notes.md' }
    const document = decodeMarkdown(file.data)
    controller.openDocument(TAB, { sessionId: SESSION, path: 'notes.md' }, file, document, canonicalizeMarkdown(document.body) ?? '')
    controller.registerSerializer(TAB, {
      serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('# Edited\n')), canonical: '# Edited' }),
    })
    controller.editStarted(TAB)
    controller.flushSerialization(TAB)
  }
  const BannerView = Banner as never as ComponentType<Record<string, unknown>>
  const renderBanner = () => render(<BannerView {...props} />)
  return { store, controller, write, stat, props, open, renderBanner, close, adoptBytes, setRefreshHeld, reloadDocument, meta }
}

describe('Rich Markdown banner', () => {
  it('stays hidden for clean tabs and handles save-and-close, cancel, and confirmed discard', async () => {
    const h = setup()
    const view = h.renderBanner()
    expect(view.container.querySelector('[data-rich-banner]')).toBeNull()
    h.open()
    h.controller.requestClose(TAB)
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-close]')).not.toBeNull() })
    fireEvent.click(view.getByRole('button', { name: en['banner.dismiss'] }))
    expect(view.container.querySelector('[data-rich-banner-close]')).toBeNull()
    act(() => { h.controller.requestClose(TAB) })
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-close]')).not.toBeNull() })
    fireEvent.click(view.getByRole('button', { name: en['banner.discardAndClose'] }))
    fireEvent.click(view.getByRole('button', { name: en['banner.cancel'] }))
    expect(view.container.querySelector('[data-rich-banner-close]')).not.toBeNull()
    fireEvent.click(view.getByRole('button', { name: en['banner.discardAndClose'] }))
    fireEvent.click(view.getByRole('button', { name: en['banner.confirmDiscard'] }))
    expect(h.close).toHaveBeenCalledTimes(1)
    expect(h.store.getSnapshot().byTab[TAB]?.dirty).toBe(false)
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-close]')).toBeNull() })
  })

  it('save-and-close calls the writer and closes only after saving succeeds', async () => {
    const h = setup()
    const view = h.renderBanner()
    h.open()
    h.controller.requestClose(TAB)
    await waitFor(() => { expect(view.container.querySelector('[data-rich-save-close]')).not.toBeNull() })
    fireEvent.click(view.getByRole('button', { name: en['banner.saveAndClose'] }))
    await waitFor(() => { expect(h.close).toHaveBeenCalledTimes(1) })
    expect(h.write).toHaveBeenCalledTimes(1)
    expect(h.close).toHaveBeenCalledTimes(1)
  })

  it('shows serialization and save failures with copy-draft feedback', async () => {
    const h = setup()
    h.open()
    h.controller.registerSerializer(TAB, { serialize: () => ({ ok: false, message: 'proof-failed' }) })
    h.controller.editStarted(TAB)
    h.controller.flushSerialization(TAB)
    const view = h.renderBanner()
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-error]')).not.toBeNull() })
    expect(view.container.textContent).toContain('proof-failed')
    fireEvent.click(view.getByRole('button', { name: en['banner.copyDraft'] }))
    await waitFor(() => { expect(view.getByRole('button', { name: en['banner.copied'] })).toBeDefined() })
    await waitFor(() => { expect(view.getByRole('button', { name: en['banner.copyDraft'] })).toBeDefined() }, { timeout: 2500 })
    view.unmount()
    const h2 = setup()
    h2.open()
    h2.write.mockResolvedValueOnce({
      ok: false, error: { code: 'workspace-file/too-large', message: 'too big', details: { path: 'notes.md', limit: 10 } } as never,
    })
    await act(async () => { await h2.controller.save(TAB) })
    const view2 = h2.renderBanner()
    await waitFor(() => { expect(view2.container.querySelector('[data-rich-banner-error]')?.textContent).toContain('10B') })
  })

  it('offers conflict reload, copy, and confirmed overwrite using a fresh stat', async () => {
    const h = setup()
    h.open()
    h.write.mockResolvedValueOnce({
      ok: false, error: { code: 'workspace-file/conflict', message: 'stale', details: { path: 'notes.md' } } as never,
    })
    await act(async () => { await h.controller.save(TAB) })
    const view = h.renderBanner()
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-conflict]')).not.toBeNull() })
    fireEvent.click(view.getByRole('button', { name: en['banner.copyDraft'] }))
    await waitFor(() => { expect(view.getByRole('button', { name: en['banner.copied'] })).toBeDefined() })
    fireEvent.click(view.getByRole('button', { name: en['banner.reloadDiscard'] }))
    fireEvent.click(view.getByRole('button', { name: en['banner.cancel'] }))
    fireEvent.click(view.getByRole('button', { name: en['banner.reloadDiscard'] }))
    fireEvent.click(view.getByRole('button', { name: en['banner.reloadConfirm'] }))
    expect(h.reloadDocument).toHaveBeenCalledTimes(1)
    expect(h.store.getSnapshot().byTab[TAB]?.conflict).toBeNull()
  })

  it('shows generic save failures, reports clipboard failure, and skips close on failed save-and-close', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => { throw new Error('denied') }) } })
    const h = setup()
    h.open()
    h.write.mockResolvedValueOnce({
      ok: false, error: { code: 'workspace-file/write-failed', message: 'disk full', details: { path: 'notes.md' } } as never,
    })
    await act(async () => { await h.controller.save(TAB) })
    const view = h.renderBanner()
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-error]')?.textContent).toContain('disk full') })
    fireEvent.click(view.getByRole('button', { name: en['banner.copyDraft'] }))
    await act(async () => { await Promise.resolve() })
    expect(view.queryByRole('button', { name: en['banner.copied'] })).toBeNull()
    h.controller.requestClose(TAB)
    await waitFor(() => { expect(view.container.querySelector('[data-rich-save-close]')).not.toBeNull() })
    h.write.mockResolvedValueOnce({
      ok: false, error: { code: 'workspace-file/write-failed', message: 'still failing', details: { path: 'notes.md' } } as never,
    })
    fireEvent.click(view.getByRole('button', { name: en['banner.saveAndClose'] }))
    await waitFor(() => { expect(h.write).toHaveBeenCalledTimes(2) })
    await act(async () => { await Promise.resolve() })
    expect(h.close).not.toHaveBeenCalled()
    view.unmount()
  })

  it('guards browser unload while blocking and offers the soft-size override', async () => {
    const clean = setup()
    const cleanView = clean.renderBanner()
    const cleanEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(cleanEvent)
    expect(cleanEvent.defaultPrevented).toBe(false)
    cleanView.unmount()
    const h = setup()
    h.open()
    h.controller.registerSerializer(TAB, {
      serialize: () => ({ ok: false, message: 'soft', softLimit: 10, draftBody: 'draft' }),
    })
    h.controller.editStarted(TAB)
    h.controller.flushSerialization(TAB)
    const view = h.renderBanner()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    await waitFor(() => { expect(view.container.querySelector('[data-rich-override-size]')).not.toBeNull() })
    h.controller.registerSerializer(TAB, {
      serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('draft')), canonical: 'draft' }),
    })
    fireEvent.click(view.getByRole('button', { name: en['gate.openAnyway'] }))
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-error]')).toBeNull() })
    expect(h.store.getSnapshot().byTab[TAB]?.sizeOverride).toBe(true)
    view.unmount()
    const afterUnmount = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(afterUnmount)
    expect(afterUnmount.defaultPrevented).toBe(false)
  })

  it('confirms overwrite and keeps the conflict when the overwrite fails again', async () => {
    const h = setup()
    h.open()
    h.write.mockResolvedValueOnce({
      ok: false, error: { code: 'workspace-file/conflict', message: 'stale', details: { path: 'notes.md' } } as never,
    })
    await act(async () => { await h.controller.save(TAB) })
    const view = h.renderBanner()
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-conflict]')).not.toBeNull() })
    h.write.mockResolvedValueOnce({
      ok: false, error: { code: 'workspace-file/conflict', message: 'again', details: { path: 'notes.md' } } as never,
    })
    fireEvent.click(view.getByRole('button', { name: en['banner.overwrite'] }))
    fireEvent.click(view.getByRole('button', { name: en['banner.cancel'] }))
    fireEvent.click(view.getByRole('button', { name: en['banner.overwrite'] }))
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: en['banner.confirmOverwrite'] }))
      await Promise.resolve()
    })
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-conflict]')).not.toBeNull() })
    expect(h.stat).toHaveBeenCalledTimes(1)
    expect(h.write).toHaveBeenLastCalledWith(expect.anything(), expect.any(Uint8Array), 'v9', expect.any(AbortSignal))
    h.write.mockResolvedValueOnce({ ok: true, value: { absolutePath: '/w/notes.md', version: 'v10', bytes: 9 } })
    fireEvent.click(view.getByRole('button', { name: en['banner.overwrite'] }))
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: en['banner.confirmOverwrite'] }))
      await Promise.resolve()
    })
    await waitFor(() => { expect(view.container.querySelector('[data-rich-banner-conflict]')).toBeNull() })
  })
})
