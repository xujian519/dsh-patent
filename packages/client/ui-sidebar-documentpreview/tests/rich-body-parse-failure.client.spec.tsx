// @vitest-environment jsdom
/** Render the parse-failure panel when canonicalization fails closed. */
import type { ComponentType } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

vi.mock('../src/client/rich/proof.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/rich/proof.ts')>()
  return { ...actual, canonicalizeMarkdown: () => null }
})

const { RichBody } = await import('../src/client/rich/RichBody.tsx')
const Body = RichBody as never as ComponentType<Record<string, unknown>>
const { RichController } = await import('../src/client/rich/controller.ts')
const { createRichStore } = await import('../src/client/rich/store.ts')
const { en } = await import('../src/client/rich/locales.ts')

describe('RichBody parse failure', () => {
  it('renders the localized load-failure panel when canonicalization returns null', async () => {
    const store = createRichStore().create()
    const controller = new RichController({
      actions: store.actions, write: vi.fn(), stat: vi.fn(), limits: { maxBytes: 1000, maxOverrideBytes: 1000 },
    })
    const tabId = brandString<TabId>('tab-parse-fail')
    const data = new TextEncoder().encode('# Title\n')
    const props = {
      resourceAddress: 'dsh-resource://file/session/s/notes.md',
      content: { kind: 'bytes' as const, data: new Blob([data]), version: 'v1', absolutePath: '/w/notes.md' },
      wrap: false, scrollportRef: vi.fn(), addResource: vi.fn(), setResources: vi.fn(),
      setRefreshHeld: vi.fn(), adoptBytes: vi.fn(), reloadDocument: vi.fn(),
      useTabInfo: () => ({
        sidebar: { expanded: true, fullscreen: false }, panel: { id: 'pane', isFloating: false },
        tab: {
          id: tabId, kind: 'text', contentId: 'dsh-resource://file/session/s/notes.md', title: 'notes.md', visible: true,
          navigation: { address: 'dsh-resource://file/session/s/notes.md', params: undefined, revision: 1 },
          signal: new AbortController().signal,
          actions: { bindCommands: vi.fn(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() },
        },
      }),
      useResource: () => ({ status: 'live', value: { version: 'v1' }, failure: undefined }),
      useStore: (selector: (state: ReturnType<typeof store.getSnapshot>) => unknown) => selector(store.getSnapshot()),
      sessionId: brandString<SessionId>('s'),
      controller,
      limits: { maxBytes: 1000, maxOverrideBytes: 1000 },
      t: (key: keyof typeof en) => en[key],
    }
    const view = render(<Body {...props} />)
    await waitFor(() => { expect(view.container.textContent).toBe(en['loadFailed']) })
    view.unmount()
  })
})
