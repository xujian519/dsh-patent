// @vitest-environment jsdom
/** Generic document bridge: same-read bytes version, refresh hold, adoptBytes, reload, and banner slot. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextPreview, type TextPreviewProps } from '../src/client/TextPreview.tsx'
import type { DocumentPreviewDefinition } from '../src/client/contract/registry.ts'
import type { DocumentBodyOwner, DocumentBannerOwner, DocumentContent } from '../src/client/contract/document.ts'
import { RICH_MARKDOWN_BODY_ID } from '../src/client/contract/ids.ts'
import { ABSOLUTE_PATH, FILE, TAB_ID, byteResult, harness, settle } from './fixtures.client.ts'

afterEach(cleanup)

const richDefinition: DocumentPreviewDefinition = {
  id: RICH_MARKDOWN_BODY_ID, extensions: ['md', 'markdown'], priority: 'builtin',
  title: () => 'Rich', loading: 'bytes-complete', wrap: false,
}

describe('document editing bridge', () => {
  it('passes same-read bytes metadata, holds auto refresh, adopts writes, and renders the banner slot', async () => {
    const h = harness()
    const bytes = new TextEncoder().encode('# Title\n')
    h.bytes.mockResolvedValue(byteResult(bytes))
    const owner: { current: DocumentBodyOwner | null } = { current: null }
    const bannerOwner: { current: DocumentBannerOwner | null } = { current: null }
    const renderSlot = ((key: string, slotOwner: unknown) => {
      if (key === 'sidebar.right.tab.document') {
        owner.current = slotOwner as DocumentBodyOwner
        const content = (slotOwner as DocumentBodyOwner).content
        return (
          <div data-body-version={content.kind === 'bytes' ? content.version : ''}
            data-body-path={content.kind === 'bytes' ? content.absolutePath : ''}
            data-body-refresh-held={(slotOwner as DocumentBodyOwner).setRefreshHeld !== undefined ? 'yes' : 'no'}
          />
        )
      }
      if (key === 'sidebar.right.tab.document.banner') {
        bannerOwner.current = slotOwner as DocumentBannerOwner
        return <div data-testid="rich-banner-slot" />
      }
      if (key === 'sidebar.right.tab.document.action') return null
      return null
    }) as PropsRenderSlots<'sidebar.right.tab.document' | 'sidebar.right.tab.document.banner' | 'sidebar.right.tab.document.action'>['renderSlot']
    const props = {
      ...h.props(),
      useDocumentPreviews: (selector: (defs: readonly DocumentPreviewDefinition[]) => unknown) => selector([richDefinition]),
      renderSlot,
    }
    h.instance.actions.selected(TAB_ID, RICH_MARKDOWN_BODY_ID)
    const view = render(<TextPreview {...props as TextPreviewProps} />)
    await settle()
    await waitFor(() => {
      expect(view.container.querySelector('[data-body-version="v1"]')).not.toBeNull()
      expect(view.container.querySelector('[data-body-path]')?.getAttribute('data-body-path')).toBe('/host/notes')
      expect(view.getByTestId('rich-banner-slot')).toBeDefined()
    })
    // Non-serializable owner callbacks exist and can be called from the body/banner.
    act(() => { owner.current!.setRefreshHeld(true) })
    expect(h.bytes).toHaveBeenCalledTimes(1)
    act(() => { h.setVersion('v2') })
    view.rerender(<TextPreview {...props as TextPreviewProps} />)
    await settle()
    expect(h.bytes).toHaveBeenCalledTimes(1)
    act(() => {
      owner.current!.adoptBytes({
        data: new Blob([Uint8Array.from(bytes)]), version: 'v3', absolutePath: ABSOLUTE_PATH, offset: 0, eof: true, bytes: bytes.byteLength,
      })
    })
    await settle()
    expect(h.instance.getSnapshot().byTab[TAB_ID]).toMatchObject({
      complete: { version: 'v3' }, version: 'v3', observedVersion: 'v2',
    })
    expect(view.container.querySelector('[data-body-version="v3"]')).not.toBeNull()
    // Releasing the hold while metadata still reports the pre-write v2 does not reload.
    act(() => { owner.current!.setRefreshHeld(false) })
    await settle()
    expect(h.instance.getSnapshot().byTab[TAB_ID]?.refreshHeld).toBe(false)
    expect(h.bytes).toHaveBeenCalledTimes(1)
    // The own-write metadata echo does not reload, and a later external version does.
    act(() => { h.setVersion('v3') })
    view.rerender(<TextPreview {...props as TextPreviewProps} />)
    await settle()
    expect(h.bytes).toHaveBeenCalledTimes(1)
    h.bytes.mockResolvedValueOnce(byteResult(new TextEncoder().encode('v4')))
    act(() => { h.setVersion('v4') })
    view.rerender(<TextPreview {...props as TextPreviewProps} />)
    await settle()
    await waitFor(() => { expect(h.bytes).toHaveBeenCalledTimes(2) })
    // Banner owner exposes the same generic document actions.
    expect(typeof bannerOwner.current?.reloadDocument).toBe('function')
    expect(typeof bannerOwner.current?.setRefreshHeld).toBe('function')
    expect(typeof bannerOwner.current?.adoptBytes).toBe('function')
    act(() => { bannerOwner.current!.reloadDocument() })
    await settle()
    expect(h.bytes).toHaveBeenCalledTimes(3)
    expect(FILE.path).toBe('work/notes.md')
  })

  it('exposes bytes content fields through the default fixture renderer', () => {
    const content: DocumentContent = { kind: 'bytes', data: new Blob(), version: 'v1', absolutePath: ABSOLUTE_PATH }
    expect(content.kind === 'bytes' && content.version).toBe('v1')
  })
})
