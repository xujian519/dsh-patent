// @vitest-environment jsdom
/** Rich body guards when the editor instance is not ready or selection is outside a textblock. */
import { describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore, type ComponentType } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import type { WorkspaceFileStat } from '@deepseek-ai/dsh-api-workspace-files/types'
import { RichController } from '../src/client/rich/controller.ts'
import { createRichStore } from '../src/client/rich/store.ts'
import { en } from '../src/client/rich/locales.ts'

interface CapturedOptions {
  onCreate?: () => void
  onUpdate?: (payload: { editor: unknown }) => void
  onSelectionUpdate?: (payload: { editor: unknown }) => void
  editorProps?: { handleKeyDown?: (view: unknown, event: unknown) => boolean }
}
const captured = vi.hoisted(() => ({ options: null as CapturedOptions | null }))

vi.mock('@tiptap/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tiptap/react')>()
  return {
    ...actual,
    EditorContent: () => null,
    useEditor: (options: typeof captured.options) => {
      captured.options = options
      return null
    },
  }
})

const { RichBody } = await import('../src/client/rich/RichBody.tsx')
const Body = RichBody as never as ComponentType<Record<string, unknown>>

const SESSION = brandString<SessionId>('s')
const TAB = brandString<TabId>('tab-no-editor')
const RESOURCE = 'dsh-resource://file/session/s/notes.md'
const t = ((key: keyof typeof en) => en[key]) as never

describe('RichBody without an editor', () => {
  it('guards toolbar commands, serialization, and early editor callbacks', async () => {
    const store = createRichStore().create()
    const controller = new RichController({
      actions: store.actions, write: vi.fn(), stat: vi.fn(),
      limits: { maxBytes: 100_000, maxOverrideBytes: 100_000 }, debounceMs: 100000,
    })
    const abort = new AbortController()
    const props = {
      resourceAddress: RESOURCE,
      content: { kind: 'bytes' as const, data: new Blob([new TextEncoder().encode('# Title\n')]), version: 'v1', absolutePath: '/w/notes.md' },
      wrap: false, scrollportRef: vi.fn(), addResource: vi.fn(), setResources: vi.fn(),
      setRefreshHeld: vi.fn(), adoptBytes: vi.fn(), reloadDocument: vi.fn(),
      useTabInfo: () => ({
        sidebar: { expanded: true, fullscreen: false }, panel: { id: 'pane', isFloating: false },
        tab: {
          id: TAB, kind: 'text', contentId: RESOURCE, title: 'notes.md', visible: true,
          navigation: { address: RESOURCE, params: undefined, revision: 1 }, signal: abort.signal,
          actions: { bindCommands: vi.fn(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() },
        },
      }),
      useResource: (): ResourceSnapshot<WorkspaceFileStat> => ({
        status: 'live', value: { absolutePath: '/w/notes.md', version: 'v1', bytes: 8 }, failure: undefined,
      }),
      useStore: <S,>(selector: (state: ReturnType<typeof store.getSnapshot>) => S): S =>
        selector(useSyncExternalStore(
          onChange => store.subscribe(onChange),
          () => store.getSnapshot(),
        )),
      sessionId: SESSION, controller, limits: { maxBytes: 100_000, maxOverrideBytes: 100_000 }, t,
    }
    const view = render(<Body {...props} />)
    try {
      const prompt = vi.spyOn(window, 'prompt')
      await waitFor(() => { expect(view.container.querySelector('[data-rich-toolbar="link"]')).not.toBeNull() })
      fireEvent.click(view.container.querySelector('[data-rich-toolbar="link"]')!)
      fireEvent.click(view.container.querySelector('[data-rich-toolbar="image"]')!)
      expect(prompt).not.toHaveBeenCalled()
      prompt.mockRestore()
      const options = captured.options!
      expect(options).not.toBeNull()
      controller.editStarted(TAB)
      expect(controller.flushSerialization(TAB)).toBe(false)
      expect(store.getSnapshot().byTab[TAB]?.serializationFailure).toBe(en['error.serializerUnavailable'])
      // Callbacks firing before onCreate are ignored.
      options.onUpdate?.({ editor: {} })
      options.onSelectionUpdate?.({ editor: {} })
      expect(store.getSnapshot().byTab[TAB]?.draftRevision).toBe(1)
      expect(options.editorProps?.handleKeyDown?.({}, { isComposing: true })).toBe(false)
      expect(options.editorProps?.handleKeyDown?.({}, { keyCode: 229 })).toBe(false)
      // Ready callbacks ignore non-textblock cursors while still marking edits.
      options.onCreate?.()
      const fake = {
        view: { composing: false, coordsAtPos: () => ({ left: 5, bottom: 6 }) },
        state: {
          selection: {
            empty: true,
            $from: {
              pos: 2, parentOffset: 2,
              parent: { isTextblock: false, textBetween: () => '/x' },
            },
          },
        },
      }
      options.onUpdate?.({ editor: fake })
      expect(store.getSnapshot().byTab[TAB]?.draftRevision).toBe(2)
    } finally {
      view.unmount()
      controller.dispose()
      cleanup()
    }
  })
})
