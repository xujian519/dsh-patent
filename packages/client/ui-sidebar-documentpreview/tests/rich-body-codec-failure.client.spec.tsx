// @vitest-environment jsdom
/** Rich body handles unexpected codec failures without throwing out of effects or serializers. */
import type { ComponentType } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import type { WorkspaceFileStat } from '@deepseek-ai/dsh-api-workspace-files/types'
import { RichController } from '../src/client/rich/controller.ts'
import { createRichStore } from '../src/client/rich/store.ts'
import { en } from '../src/client/rich/locales.ts'

const flags = vi.hoisted(() => ({ decodeError: false, originalError: false, originalErrorIsError: false }))

vi.mock('../src/client/rich/codec.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/rich/codec.ts')>()
  return {
    ...actual,
    decodeMarkdown: (...args: Parameters<typeof actual.decodeMarkdown>) => {
      if (flags.decodeError) throw new Error('unexpected decode failure')
      return actual.decodeMarkdown(...args)
    },
    originalBodyLf: (...args: Parameters<typeof actual.originalBodyLf>) => {
      if (flags.originalError) throw flags.originalErrorIsError ? new Error('unexpected codec error') : 'unexpected codec failure'
      return actual.originalBodyLf(...args)
    },
  }
})

const { RichBody } = await import('../src/client/rich/RichBody.tsx')
const Body = RichBody as never as ComponentType<Record<string, unknown>>

const SESSION = brandString<SessionId>('s')
const RESOURCE = 'dsh-resource://file/session/s/notes.md'
const encoder = new TextEncoder()
const t = ((key: keyof typeof en) => en[key]) as never

function setup(tabId: TabId) {
  const store = createRichStore().create()
  const controller = new RichController({
    actions: store.actions, write: vi.fn(), stat: vi.fn(),
    limits: { maxBytes: 100_000, maxOverrideBytes: 100_000 }, debounceMs: 100000,
  })
  const abort = new AbortController()
  const data = new Uint8Array([0xef]) // invalid UTF-8 placeholder; replaced for real mounts
  return { store, controller, tabId, abort, data }
}

function propsFor(harness: ReturnType<typeof setup>, data: Uint8Array<ArrayBuffer>) {
  return {
    resourceAddress: RESOURCE,
    content: { kind: 'bytes' as const, data: new Blob([data]), version: 'v1', absolutePath: '/w/notes.md' },
    wrap: false, scrollportRef: vi.fn(), addResource: vi.fn(), setResources: vi.fn(),
    setRefreshHeld: vi.fn(), adoptBytes: vi.fn(), reloadDocument: vi.fn(),
    useTabInfo: () => ({
      sidebar: { expanded: true, fullscreen: false }, panel: { id: 'pane', isFloating: false },
      tab: {
        id: harness.tabId, kind: 'text', contentId: RESOURCE, title: 'notes.md', visible: true,
        navigation: { address: RESOURCE, params: undefined, revision: 1 }, signal: harness.abort.signal,
        actions: { bindCommands: vi.fn(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() },
      },
    }),
    useResource: (): ResourceSnapshot<WorkspaceFileStat> => ({
      status: 'live', value: { absolutePath: '/w/notes.md', version: 'v1', bytes: data.byteLength }, failure: undefined,
    }),
    useStore: <S,>(selector: (state: ReturnType<typeof harness.store.getSnapshot>) => S): S =>
      selector(useSyncExternalStore(
        onChange => harness.store.subscribe(onChange),
        () => harness.store.getSnapshot(),
      )),
    sessionId: SESSION, controller: harness.controller, limits: { maxBytes: 100_000, maxOverrideBytes: 100_000 }, t,
  }
}

describe('RichBody unexpected codec failures', () => {
  it('shows invalid UTF-8 for an untyped decode failure', async () => {
    flags.decodeError = true
    try {
      const harness = setup(brandString<TabId>('tab-decode-failure'))
      harness.data[0] = 0xef
      const view = render(<Body {...propsFor(harness, harness.data)} />)
      await waitFor(() => { expect(view.container.textContent).toBe(en['gate.invalidUtf8']) })
      view.unmount()
      harness.controller.dispose()
    } finally {
      flags.decodeError = false
      cleanup()
    }
  })

  it('reports an untyped serialization throw from the live serializer', async () => {
    const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
    if (typeof Range.prototype.getClientRects !== 'function') {
      Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [rect] })
    }
    if (typeof Range.prototype.getBoundingClientRect !== 'function') {
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => rect })
    }
    const harness = setup(brandString<TabId>('tab-serialize-failure'))
    flags.originalError = true
    try {
      const view = render(<Body {...propsFor(harness, encoder.encode('# Title\n'))} />)
      await waitFor(() => { expect(view.container.querySelector('.ProseMirror')).not.toBeNull() })
      act(() => {
        harness.controller.editStarted(harness.tabId)
        harness.controller.flushSerialization(harness.tabId)
      })
      expect(harness.store.getSnapshot().byTab[harness.tabId]?.serializationFailure).toBe('unexpected codec failure')
      flags.originalErrorIsError = true
      act(() => {
        harness.controller.editStarted(harness.tabId)
        harness.controller.flushSerialization(harness.tabId)
      })
      expect(harness.store.getSnapshot().byTab[harness.tabId]?.serializationFailure).toBe('unexpected codec error')
      view.unmount()
      harness.controller.dispose()
    } finally {
      flags.originalError = false
      flags.originalErrorIsError = false
      cleanup()
    }
  })
})
