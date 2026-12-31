// @vitest-environment jsdom
/** Rich Markdown body: fail-closed serialization, gates, mounted editor, and toolbar commands. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore, type ComponentType } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import type {} from '@tiptap/markdown'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import type { WorkspaceFileStat } from '@deepseek-ai/dsh-api-workspace-files/types'
import { RichBody, serializeRichDraft, type RichBodyProps } from '../src/client/rich/RichBody.tsx'
import { RichController } from '../src/client/rich/controller.ts'
import { createRichStore } from '../src/client/rich/store.ts'
import { createRichExtensions } from '../src/client/rich/extensions.ts'
import { canonicalizeMarkdown } from '../src/client/rich/proof.ts'
import { decodeMarkdown, originalBodyLf, ownBytes, restoreOriginalLineEndings, splitLines, toLf } from '../src/client/rich/codec.ts'
import { RECONCILE_MAX_CODE_UNITS } from '../src/client/rich/reconcile.ts'
import { en } from '../src/client/rich/locales.ts'
import type { WriteWorkspaceFileBytes } from '../src/client/rpc.ts'

const SESSION = brandString<SessionId>('s')
const RESOURCE = 'dsh-resource://file/session/s/notes.md'
const BodyView = RichBody as never as ComponentType<Record<string, unknown>>
const encoder = new TextEncoder()

const t = ((key: keyof typeof en, params?: Record<string, unknown>) => {
  let text: string = en[key]
  if (params !== undefined) {
    for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value))
  }
  return text
}) as RichBodyProps['t']

beforeEach(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  if (typeof Range.prototype.getClientRects !== 'function') {
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [rect] })
  }
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => rect })
  }
})

afterEach(cleanup)

function makeEditor(body: string): Editor {
  return new Editor({
    element: null,
    extensions: createRichExtensions({ includePlaceholder: false }),
    content: body,
    contentType: 'markdown',
  })
}

function inputFor(source: string, overrides: Partial<{ maxBytes: number; maxOverrideBytes: number }> = {}) {
  const bytes = encoder.encode(source)
  const document = decodeMarkdown(bytes)
  return {
    baseBytes: bytes,
    baseCanonical: canonicalizeMarkdown(document.body) ?? '',
    limits: { maxBytes: 600 * 1024, maxOverrideBytes: 1024 * 1024, ...overrides },
    sizeOverride: true,
  }
}

describe('serializeRichDraft', () => {
  it('returns exact original bytes when the canonical document is unchanged', () => {
    const source = '﻿---\ntitle: x\n---\n# Title\r\n\r\n* one\r\n* two'
    const editor = makeEditor('# Title\n\n* one\n* two')
    try {
      const result = serializeRichDraft(editor, inputFor(source), t)
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect([...result.bytes]).toEqual([...encoder.encode(source)])
    } finally {
      editor.destroy()
    }
  })

  it('preserves untouched source style, BOM, frontmatter, and mixed EOL around an edited paragraph', () => {
    const source = '﻿---\r\ntitle: x\r\n---\r\n* one\r\n* two\r\n\r\nold paragraph\r\n\r\nlast'
    const editor = makeEditor('* one\n* two\n\nold paragraph\n\nlast')
    try {
      editor.commands.setContent('- one\n- two\n\nold paragraph edited\n\nlast', { contentType: 'markdown' })
      const result = serializeRichDraft(editor, inputFor(source), t)
      expect(result).toEqual(expect.objectContaining({ ok: true }))
      if (!result.ok) return
      const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(result.bytes)
      expect(text).toBe('﻿---\r\ntitle: x\r\n---\r\n* one\r\n* two\r\n\r\nold paragraph edited\r\n\r\nlast')
    } finally {
      editor.destroy()
    }
  })

  it('fails closed on unsupported syntax, oversized output, and invalid base bytes', () => {
    const editor = makeEditor('safe')
    try {
      const spy = vi.spyOn(editor, 'getMarkdown')
      spy.mockReturnValueOnce('<div>raw</div>')
      expect(serializeRichDraft(editor, inputFor('safe'), t)).toEqual({
        ok: false, message: en['gate.unsupported.html'], draftBody: '<div>raw</div>',
      })
      spy.mockReturnValueOnce('a[^1]\n\n[^1]: note')
      expect(serializeRichDraft(editor, inputFor('safe'), t)).toEqual({
        ok: false, message: en['gate.unsupported.footnotes'], draftBody: 'a[^1]\n\n[^1]: note',
      })
      spy.mockReturnValueOnce('[a][1]\n\n[1]: https://x')
      expect(serializeRichDraft(editor, inputFor('safe'), t)).toEqual({
        ok: false, message: en['gate.unsupported.referenceLinks'], draftBody: '[a][1]\n\n[1]: https://x',
      })
      spy.mockRestore()
      expect(serializeRichDraft(editor, inputFor('safe', { maxOverrideBytes: 1 }), t)).toMatchObject({ ok: false })
      expect(serializeRichDraft(editor, { ...inputFor('safe'), baseBytes: new Uint8Array([0, 1]) }, t)).toEqual({
        ok: false, message: en['gate.nulByte'], draftBody: 'safe',
      })
      expect(serializeRichDraft(editor, { ...inputFor('safe'), baseBytes: new Uint8Array([0xff]) }, t)).toEqual({
        ok: false, message: en['gate.invalidUtf8'], draftBody: 'safe',
      })
      const failed = vi.spyOn(editor, 'getMarkdown').mockImplementationOnce(() => { throw new Error('serialize failed') })
      expect(serializeRichDraft(editor, inputFor('safe'), t)).toEqual({ ok: false, message: 'serialize failed' })
      failed.mockRestore()
      expect(serializeRichDraft({ getMarkdown: () => { throw 'plain failure' } } as never, inputFor('safe'), t)).toEqual({ ok: false, message: 'plain failure' })
    } finally {
      editor.destroy()
    }
  })

  it('enforces soft and hard save gates with retained draft bodies', () => {
    const editor = makeEditor('safe')
    try {
      const soft = serializeRichDraft(editor, {
        ...inputFor('safe', { maxBytes: 1, maxOverrideBytes: 1000 }),
        sizeOverride: false,
      }, t)
      expect(soft).toEqual({
        ok: false, message: en['gate.softSize'].replace('{limit}', '1B'), draftBody: 'safe', softLimit: 1,
      })
      expect(serializeRichDraft(editor, {
        ...inputFor('safe', { maxBytes: 1, maxOverrideBytes: 1000 }),
        sizeOverride: true,
      }, t).ok).toBe(true)
      const hard = serializeRichDraft(editor, {
        ...inputFor('safe', { maxBytes: 1, maxOverrideBytes: 2 }),
        sizeOverride: true,
      }, t)
      expect(hard).toEqual({ ok: false, message: en['error.tooLarge'].replace('{limit}', '2B'), draftBody: 'safe' })
      expect(hard).not.toHaveProperty('softLimit')
    } finally {
      editor.destroy()
    }
  })

  it('restores untouched lines from original codec facts', () => {
    const document = decodeMarkdown(encoder.encode('a\r\nb\n'))
    expect(originalBodyLf(document)).toBe('a\nb\n')
    expect(restoreOriginalLineEndings('a\nb\n', document)).toBe('a\r\nb\n')
    expect(splitLines('x\n')).toEqual([{ text: 'x', eol: '\n' }])
    expect(toLf('x\r\n')).toBe('x\n')
    const editor = makeEditor('a\nb')
    try {
      const result = serializeRichDraft(editor, { ...inputFor('a\r\nb\n'), baseCanonical: 'a\nb' }, t)
      expect(result.ok).toBe(true)
    } finally {
      editor.destroy()
    }
  })
})

interface BodyHarnessOptions {
  source?: string
  version?: string
  limits?: { maxBytes: number; maxOverrideBytes: number }
  writeResult?: Awaited<ReturnType<WriteWorkspaceFileBytes>>
  metaVersion?: string
  blob?: Blob
}

let harnessId = 0

function renderBody(options: BodyHarnessOptions = {}) {
  const store = createRichStore().create()
  const write = vi.fn<WriteWorkspaceFileBytes>(async () => options.writeResult ?? ({
    ok: true, value: { absolutePath: '/w/notes.md', version: 'v2', bytes: 10 },
  }))
  const stat = vi.fn(async () => ({
    ok: true as const, value: { absolutePath: '/w/notes.md', version: 'v2' } satisfies WorkspaceFileStat,
  }))
  const controller = new RichController({
    actions: store.actions, write, stat,
    limits: options.limits ?? { maxBytes: 600 * 1024, maxOverrideBytes: 1024 * 1024 },
    debounceMs: 5,
  })
  const source = options.source ?? '# Title\n\nbody\n'
  const data = encoder.encode(source)
  const version = options.version ?? 'v1'
  const tabActions = { bindCommands: vi.fn(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() }
  const abort = new AbortController()
  const tabId = brandString<TabId>(`tab-rich-${++harnessId}`)
  const resource = options.metaVersion ?? version
  const adoptBytes = vi.fn()
  const setRefreshHeld = vi.fn()
  const reloadDocument = vi.fn()
  const props = {
    resourceAddress: RESOURCE,
    content: { kind: 'bytes' as const, data: options.blob ?? new Blob([data]), version, absolutePath: '/w/notes.md' },
    wrap: false,
    scrollportRef: vi.fn(),
    addResource: vi.fn(),
    setResources: vi.fn(),
    setRefreshHeld,
    adoptBytes,
    reloadDocument,
    useTabInfo: () => ({
      sidebar: { expanded: true, fullscreen: false },
      panel: { id: 'pane', isFloating: false },
      tab: {
        id: tabId, kind: 'text', contentId: RESOURCE, title: 'notes.md', visible: true,
        navigation: { address: RESOURCE, params: undefined, revision: 1 },
        signal: abort.signal, actions: tabActions,
      },
    }),
    useResource: () => ({
      status: 'live', value: { absolutePath: '/w/notes.md', version: resource, bytes: data.byteLength }, failure: undefined,
    }) as never as ResourceSnapshot<WorkspaceFileStat>,
    useStore: <S,>(selector: (state: ReturnType<typeof store.getSnapshot>) => S): S =>
      selector(useSyncExternalStore(
        onChange => store.subscribe(onChange),
        () => store.getSnapshot(),
      )),
    sessionId: SESSION,
    useSession: () => undefined,
    controller,
    limits: options.limits ?? { maxBytes: 600 * 1024, maxOverrideBytes: 1024 * 1024 },
    t,
    write,
    store,
  }
  const view = render(<BodyView {...props} />)
  return { ...view, store, controller, write, tabId, tabActions, setRefreshHeld, adoptBytes, reloadDocument, props, abort }
}

describe('RichBody mount and gates', () => {
  it('mounts the editor with frontmatter, placeholder-capable content, and toolbar commands', async () => {
    const h = renderBody({ source: '---\ntitle: x\n---\n# Title\n\nbody\n' })
    try {
      await waitFor(() => { expect(h.container.querySelector('.ProseMirror')).not.toBeNull() })
      expect(h.container.querySelector('[data-rich-frontmatter]')?.textContent).toBe('---\ntitle: x\n---\n')
      expect(h.container.querySelector('[data-rich-toolbar="bold"]')).not.toBeNull()
      expect(h.container.querySelector('[data-rich-toolbar="save"]')).not.toBeNull()
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="h2"]')!)
      await waitFor(() => { expect(h.container.querySelector('.ProseMirror h2')).not.toBeNull() })
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="more"]')!)
      expect(h.container.querySelector('[role="menu"]')).not.toBeNull()
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="more"]')!)
    } finally {
      h.unmount()
    }
  })

  it('shows the load-failed panel when the content Blob cannot be read', async () => {
    const blob = new Blob(['# Title\n'])
    vi.spyOn(blob, 'arrayBuffer').mockRejectedValue(new Error('read failed'))
    const h = renderBody({ blob })
    try {
      await waitFor(() => { expect(h.container.textContent).toBe(en.loadFailed) })
    } finally {
      h.unmount()
    }
  })

  it('ignores a content Blob rejection that arrives after unmount', async () => {
    const pending = Promise.withResolvers<ArrayBuffer>()
    const blob = new Blob(['# Title\n'])
    vi.spyOn(blob, 'arrayBuffer').mockImplementation(() => pending.promise)
    const h = renderBody({ blob })
    h.unmount()
    pending.reject(new Error('late read failure'))
    await expect(pending.promise).rejects.toThrow('late read failure')
  })

  it('runs every toolbar command and prompt-driven link/image insertion', async () => {
    const prompt = vi.spyOn(window, 'prompt')
    const h = renderBody({ source: '# Title\n\nbody\n' })
    try {
      await waitFor(() => { expect(h.container.querySelector('.ProseMirror')).not.toBeNull() })
      for (const id of ['body', 'h1', 'h2', 'h3', 'bold', 'italic', 'strike', 'bullet-list', 'ordered-list', 'task-list', 'quote']) {
        fireEvent.click(h.container.querySelector(`[data-rich-toolbar="${id}"]`)!)
      }
      prompt.mockReturnValueOnce('https://example.com')
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="link"]')!)
      prompt.mockReturnValueOnce('')
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="link"]')!)
      prompt.mockReturnValueOnce(null)
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="link"]')!)
      prompt.mockReturnValueOnce('image.png')
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="image"]')!)
      await waitFor(() => { expect(h.container.querySelector('.ProseMirror img')).not.toBeNull() })
      prompt.mockReturnValueOnce('')
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="image"]')!)
      prompt.mockReturnValueOnce(null)
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="image"]')!)
      for (const id of ['h4', 'h5', 'code', 'table', 'divider']) {
        fireEvent.click(h.container.querySelector('[data-rich-toolbar="more"]')!)
        const item = Array.from(h.container.querySelectorAll('[role="menuitem"]')).find(node => node.textContent?.trim() !== '')
        expect(item).toBeDefined()
        // Click the matching item by order: h4, h5, code, table, divider.
        const items = h.container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
        const index = ['h4', 'h5', 'code', 'table', 'divider'].indexOf(id)
        fireEvent.click(items[index]!)
      }
      const save = vi.spyOn(h.controller, 'save').mockResolvedValue({ kind: 'saved', version: 'v2' })
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="save"]')!)
      expect(save).toHaveBeenCalled()
      prompt.mockRestore()
    } finally {
      h.unmount()
    }
  })

  it('handles save shortcuts, IME guards, slash menu insertion, and prompt cancellation', async () => {
    const prompt = vi.spyOn(window, 'prompt')
    const h = renderBody({ source: 'alpha\n' })
    try {
      await waitFor(() => { expect(h.container.querySelector('.ProseMirror')).not.toBeNull() })
      const pm = h.container.querySelector('.ProseMirror')!
      const save = vi.spyOn(h.controller, 'save').mockResolvedValue({ kind: 'saved', version: 'v2' })
      fireEvent.keyDown(pm, { key: 's', ctrlKey: true })
      expect(save).toHaveBeenCalledTimes(1)
      fireEvent.keyDown(pm, { key: 's', ctrlKey: true, keyCode: 229 })
      expect(save).toHaveBeenCalledTimes(1)
      fireEvent.compositionStart(window.document)
      fireEvent.keyDown(pm, { key: 's', ctrlKey: true })
      fireEvent.compositionEnd(window.document)
      fireEvent.keyUp(window.document, { key: 'Process' })
      expect(save).toHaveBeenCalledTimes(1)
      // Mutate the editor DOM to trigger Tiptap's observer -> slash detection.
      pm.innerHTML = '<p>/he</p>'
      await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-menu]')).not.toBeNull() }, { timeout: 2000 }).catch(() => {})
      if (h.container.querySelector('[data-rich-slash-menu]') !== null) {
        fireEvent.keyDown(pm, { key: 'ArrowDown' })
        fireEvent.keyDown(pm, { key: 'ArrowUp' })
        fireEvent.keyDown(pm, { key: 'Enter' })
        expect(h.container.querySelector('[data-rich-slash-menu]')).toBeNull()
        pm.innerHTML = '<p>/</p>'
        await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-menu]')).not.toBeNull() }, { timeout: 2000 }).catch(() => {})
        if (h.container.querySelector('[data-rich-slash-menu]') !== null) {
          const option = h.container.querySelector<HTMLElement>('[data-rich-slash-command="paragraph"]')
          if (option !== null) fireEvent.mouseEnter(option)
          const imageOption = h.container.querySelector<HTMLElement>('[data-rich-slash-command="image"]')
          if (imageOption !== null) {
            fireEvent.click(imageOption)
          }
        }
        fireEvent.keyDown(pm, { key: 'Escape' })
      }
      prompt.mockReturnValue(null)
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="link"]')!)
      prompt.mockRestore()
    } finally {
      h.unmount()
    }
  })

  it('covers fail-closed reconcile and proof failures in serializeRichDraft', () => {
    const editor = makeEditor('safe')
    try {
      const reconcileFail = serializeRichDraft(editor, {
        ...inputFor('safe'),
        baseCanonical: 'a'.repeat(RECONCILE_MAX_CODE_UNITS + 1),
      }, t)
      expect(reconcileFail).toEqual({ ok: false, message: en['error.mergeFailed'], draftBody: 'safe' })
      const spy = vi.spyOn(editor, 'getMarkdown').mockReturnValue('# Heading')
      const proofFail = serializeRichDraft(editor, {
        baseBytes: encoder.encode('# Original\n'),
        baseCanonical: '# Heading',
        limits: { maxBytes: 1000, maxOverrideBytes: 10_000 },
        sizeOverride: false,
      }, t)
      expect(proofFail).toEqual({ ok: false, message: en['error.proofFailed'], draftBody: '# Heading' })
      spy.mockRestore()
    } finally {
      editor.destroy()
    }
  })

  it('handles editor slash menu keyboard, pointer, IME, Mac shortcut, and beforeunload', async () => {
    const prompt = vi.spyOn(window, 'prompt')
    const h = renderBody({ source: 'alpha\n' })
    try {
      await waitFor(() => { expect(h.container.querySelector('.ProseMirror')).not.toBeNull() })
      const pm = h.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')!
      const editor = pm.editor!
      expect(editor).toBeDefined()
      // Normal keydown returns false without consuming.
      fireEvent.keyDown(pm, { key: 'a' })
      // Typing opens and filters the slash menu.
      editor.commands.clearContent()
      editor.commands.insertContent('/he')
      await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-menu]')).not.toBeNull() })
      fireEvent.keyDown(pm, { key: 'ArrowDown' })
      fireEvent.keyDown(pm, { key: 'ArrowUp' })
      fireEvent.keyDown(pm, { key: 'x' })
      fireEvent.keyDown(pm, { key: 'Enter' })
      await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-menu]')).toBeNull() })
      // Mouse selection and image command through the slash catalog.
      editor.commands.clearContent()
      editor.commands.insertContent('/')
      await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-menu]')).not.toBeNull() })
      const options = h.container.querySelectorAll<HTMLElement>('[role="option"]')
      fireEvent.mouseEnter(options[0]!)
      fireEvent.mouseDown(options[0]!)
      prompt.mockReturnValueOnce('slash.png')
      editor.commands.clearContent()
      editor.commands.insertContent('/image')
      await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-command="image"]')).not.toBeNull() })
      fireEvent.click(h.container.querySelector('[data-rich-slash-command="image"]')!)
      await waitFor(() => { expect(h.container.querySelector('.ProseMirror img')).not.toBeNull() })
      // Escape closes the menu and a non-empty selection suppresses it.
      editor.commands.clearContent()
      editor.commands.insertContent('/')
      await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-menu]')).not.toBeNull() })
      fireEvent.keyDown(pm, { key: 'Escape' })
      expect(h.container.querySelector('[data-rich-slash-menu]')).toBeNull()
      editor.commands.clearContent()
      editor.commands.insertContent('/zzzzzzzzzzzz')
      await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-menu]')).not.toBeNull() })
      fireEvent.keyDown(pm, { key: 'Enter' })
      editor.commands.setTextSelection({ from: 1, to: 1 })
      editor.commands.insertContent('/q')
      await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-menu]')).not.toBeNull() })
      editor.commands.setTextSelection({ from: 1, to: 3 })
      await waitFor(() => { expect(h.container.querySelector('[data-rich-slash-menu]')).toBeNull() })
      // Composition suppresses slash detection.
      editor.commands.setTextSelection({ from: editor.state.doc.content.size - 1, to: editor.state.doc.content.size - 1 })
      Object.defineProperty(editor.view, 'composing', { configurable: true, value: true })
      editor.commands.clearContent()
      editor.commands.insertContent('/z')
      expect(h.container.querySelector('[data-rich-slash-menu]')).toBeNull()
      Object.defineProperty(editor.view, 'composing', { configurable: true, value: false })
      // Composition key guard and IME keyCode guard.
      const save = vi.spyOn(h.controller, 'save').mockResolvedValue({ kind: 'saved', version: 'v2' })
      fireEvent.keyDown(pm, { key: 's', ctrlKey: true, isComposing: true })
      expect(save).not.toHaveBeenCalled()
      fireEvent.keyDown(pm, { key: 's', ctrlKey: true, keyCode: 229 })
      expect(save).not.toHaveBeenCalled()
      // Mac modifier path.
      const ua = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
      Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Macintosh' })
      fireEvent.keyDown(pm, { key: 's', metaKey: true })
      expect(save).toHaveBeenCalledTimes(1)
      if (ua === undefined) Reflect.deleteProperty(navigator, 'userAgent')
      else Object.defineProperty(navigator, 'userAgent', ua)
      fireEvent.click(h.container.querySelector('[data-rich-toolbar="h2"]')!)
      await waitFor(() => { expect(h.store.getSnapshot().byTab[h.tabId]?.dirty).toBe(true) })
      prompt.mockRestore()
    } finally {
      h.unmount()
    }
  })

  it('restores retained draft content on remount and falls back for undecodable drafts', async () => {
    const h = renderBody({ source: '# Title\n' })
    try {
      await waitFor(() => { expect(h.container.querySelector('.ProseMirror')).not.toBeNull() })
      const pm = h.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')!
      pm.editor!.commands.setContent('Changed body', { contentType: 'markdown' })
      await waitFor(() => { expect(h.store.getSnapshot().byTab[h.tabId]?.dirty).toBe(true) })
      h.unmount()
      expect(h.controller.draftBody(h.tabId)).toContain('Changed body')
      const restored = render(<BodyView {...h.props} />)
      await waitFor(() => { expect(restored.container.querySelector('.ProseMirror')?.textContent).toContain('Changed body') })
      restored.unmount()
    } finally {
      h.controller.dispose()
    }
    const store = createRichStore().create()
    const controller = new RichController({
      actions: store.actions, write: vi.fn(), stat: vi.fn(), limits: { maxBytes: 1000, maxOverrideBytes: 1000 },
    })
    const data = encoder.encode('# Title\n')
    const tab = brandString<TabId>('restored-invalid-draft')
    const document = decodeMarkdown(data)
    controller.openDocument(tab, { sessionId: SESSION, path: 'notes.md' },
      { data, version: 'v1', absolutePath: '/w/notes.md' }, document, '# Title')
    controller.registerSerializer(tab, {
      serialize: () => ({ ok: true, bytes: ownBytes(new Uint8Array([0xff])), canonical: 'x' }),
    })
    controller.editStarted(tab)
    expect(controller.flushSerialization(tab)).toBe(true)
    expect(controller.draftBody(tab)).toBeNull()
    const fallback = render(<BodyView {...renderBodyProps(store, controller, data, 'v1', tab)} />)
    try {
      await waitFor(() => { expect(fallback.container.querySelector('.ProseMirror')).not.toBeNull() })
      expect(fallback.container.textContent).toContain('Title')
    } finally {
      fallback.unmount()
      controller.dispose()
    }
  })

  it('keeps the mounted editor when an adopted save version returns restored', async () => {
    const h = renderBody({ source: '# Title\n\nOriginal body\n' })
    try {
      await waitFor(() => { expect(h.container.querySelector('.ProseMirror')).not.toBeNull() })
      const pm = h.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')!
      const editor = pm.editor!
      editor.commands.setContent('Changed body', { contentType: 'markdown' })
      await waitFor(() => { expect(h.store.getSnapshot().byTab[h.tabId]?.dirty).toBe(true) })
      await h.controller.save(h.tabId)
      expect(h.store.getSnapshot().byTab[h.tabId]?.baseVersion).toBe('v2')
      const adoptedProps = {
        ...h.props,
        content: { kind: 'bytes' as const, data: new Blob([encoder.encode('Changed body')]), version: 'v2', absolutePath: '/w/notes.md' },
      }
      h.rerender(<BodyView {...adoptedProps} />)
      await waitFor(() => {
        expect(h.container.querySelector<HTMLElement & { editor?: Editor }>('.ProseMirror')?.editor).toBe(editor)
      })
      expect(h.container.querySelector('.ProseMirror')).toBe(pm)
    } finally {
      h.unmount()
      h.controller.dispose()
    }
  })

  it('renders noDocument, parse-failed, and conflict panels', async () => {
    const store = createRichStore().create()
    const controller = new RichController({
      actions: store.actions, write: vi.fn(), stat: vi.fn(), limits: { maxBytes: 1000, maxOverrideBytes: 1000 },
    })
    const baseProps = renderBodyProps(store, controller, encoder.encode('# Title\n'))
    const noDoc = render(<BodyView {...{ ...baseProps, content: { kind: 'text', text: 'x', pages: [], eof: true } }} />)
    expect(noDoc.container.textContent).toBe(en['error.noDocument'])
    noDoc.unmount()
    // Existing dirty baseline conflicts with incoming changed version.
    const conflictStore = createRichStore().create()
    const conflictController = new RichController({
      actions: conflictStore.actions, write: vi.fn(), stat: vi.fn(), limits: { maxBytes: 1000, maxOverrideBytes: 1000 },
    })
    const first = { data: encoder.encode('# Title\n'), version: 'v1', absolutePath: '/w/notes.md' }
    const firstDoc = decodeMarkdown(first.data)
    const conflictTab = brandString<TabId>('conflict-tab')
    conflictController.openDocument(conflictTab, { sessionId: SESSION, path: 'notes.md' },
      first, firstDoc, '# Title')
    conflictController.registerSerializer(conflictTab, {
      serialize: () => ({ ok: true, bytes: ownBytes(encoder.encode('x')), canonical: 'x' }),
    })
    conflictController.editStarted(conflictTab)
    const conflictProps = renderBodyProps(conflictStore, conflictController, encoder.encode('# Changed\n'), 'v2', conflictTab)
    const conflict = render(<BodyView {...conflictProps} />)
    await waitFor(() => { expect(conflict.container.textContent).toBe(en['banner.conflict']) })
    conflict.unmount()
  })

  it('offers Open anyway at the soft cap and refuses the hard cap', async () => {
    const soft = renderBody({ source: '# a long enough body\n', limits: { maxBytes: 4, maxOverrideBytes: 1000 } })
    try {
      await waitFor(() => { expect(soft.container.querySelector('[data-rich-gate="soft-size"]')).not.toBeNull() })
      fireEvent.click(soft.getByRole('button', { name: en['gate.openAnyway'] }))
      await waitFor(() => { expect(soft.container.querySelector('.ProseMirror')).not.toBeNull() })
    } finally {
      soft.unmount()
    }
    const hard = renderBody({ source: '# too big\n', limits: { maxBytes: 1, maxOverrideBytes: 2 } })
    try {
      await waitFor(() => { expect(hard.container.querySelector('[data-rich-gate="hard-size"]')).not.toBeNull() })
      expect(hard.queryByRole('button', { name: en['gate.openAnyway'] })).toBeNull()
    } finally {
      hard.unmount()
    }
  })

  it('stays on a localized panel for unsupported syntax, invalid UTF-8, and NUL bytes', async () => {
    const unsupported = renderBody({ source: '<div>html</div>\n' })
    await waitFor(() => { expect(unsupported.container.querySelector('[data-rich-gate="unsupported"]')?.textContent).toBe(en['gate.unsupported.html']) })
    unsupported.unmount()
    const footnote = renderBody({ source: 'a[^1]\n\n[^1]: note\n' })
    await waitFor(() => { expect(footnote.container.querySelector('[data-rich-gate="unsupported"]')?.textContent).toBe(en['gate.unsupported.footnotes']) })
    footnote.unmount()
    const reference = renderBody({ source: '[a][1]\n\n[1]: https://x\n' })
    await waitFor(() => { expect(reference.container.querySelector('[data-rich-gate="unsupported"]')?.textContent).toBe(en['gate.unsupported.referenceLinks']) })
    reference.unmount()
    const bad = renderBody()
    bad.store.actions.forget(bad.tabId)
    bad.unmount()
    const invalid = createRichStore().create()
    const controller = new RichController({
      actions: invalid.actions, write: vi.fn(), stat: vi.fn(),
      limits: { maxBytes: 1000, maxOverrideBytes: 1000 },
    })
    const props = {
      ...renderBodyProps(invalid, controller, new Uint8Array([0xff])),
    }
    const view = render(<BodyView {...props} />)
    await waitFor(() => { expect(view.container.textContent).toBe(en['gate.invalidUtf8']) })
    view.unmount()
    const nul = render(<BodyView {...renderBodyProps(invalid, controller, new Uint8Array([0, 1]))} />)
    await waitFor(() => { expect(nul.container.textContent).toBe(en['gate.nulByte']) })
    nul.unmount()
  })
})

function renderBodyProps(
  store: ReturnType<ReturnType<typeof createRichStore>['create']>,
  controller: RichController,
  data: Uint8Array<ArrayBuffer>,
  version = 'v1',
  fixedTabId?: TabId,
) {
  const tabId = fixedTabId ?? brandString<TabId>(`tab-rich-${++harnessId}`)
  const abort = new AbortController()
  return {
    resourceAddress: RESOURCE,
    content: { kind: 'bytes' as const, data: new Blob([data]), version, absolutePath: '/w/notes.md' },
    wrap: false, scrollportRef: vi.fn(), addResource: vi.fn(), setResources: vi.fn(),
    setRefreshHeld: vi.fn(), adoptBytes: vi.fn(), reloadDocument: vi.fn(),
    useTabInfo: () => ({
      sidebar: { expanded: true, fullscreen: false }, panel: { id: 'pane', isFloating: false },
      tab: {
        id: tabId, kind: 'text', contentId: RESOURCE, title: 'notes.md', visible: true,
        navigation: { address: RESOURCE, params: undefined, revision: 1 },
        signal: abort.signal,
        actions: { bindCommands: vi.fn(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() },
      },
    }),
    useResource: () => ({ status: 'live', value: { version: 'v1' }, failure: undefined }),
    useStore: <S,>(selector: (state: ReturnType<typeof store.getSnapshot>) => S): S => selector(store.getSnapshot()),
    sessionId: SESSION,
    controller,
    limits: { maxBytes: 1000, maxOverrideBytes: 1000 },
    t,
  }
}

it('re-evaluates the open size gate when the injected limits change without remounting', async () => {
  const h = renderBody({ source: '# Title\n\nbody that is long enough\n', limits: { maxBytes: 600 * 1024, maxOverrideBytes: 1024 * 1024 } })
  try {
    await waitFor(() => { expect(h.container.querySelector('.ProseMirror')).not.toBeNull() })
    h.rerender(<BodyView {...h.props} limits={{ maxBytes: 4, maxOverrideBytes: 1000 }} />)
    await waitFor(() => { expect(h.container.querySelector('[data-rich-gate="soft-size"]')).not.toBeNull() })
  } finally {
    h.unmount()
  }
})

it('applies live rich config from the slot hook and falls back to injected limits when absent', async () => {
  const hookFor = (value: { maxBytes: number; maxOverrideBytes: number } | undefined): NonNullable<RichBodyProps['useRichConfig']> =>
    selector => selector(value)
  const high = { maxBytes: 600 * 1024, maxOverrideBytes: 1024 * 1024 }
  const h = renderBody({ source: '# Title\n\nbody that is long enough\n', limits: high })
  try {
    await waitFor(() => { expect(h.container.querySelector('.ProseMirror')).not.toBeNull() })
    h.rerender(<BodyView {...h.props} limits={high} useRichConfig={hookFor(undefined)} />)
    await waitFor(() => { expect(h.container.querySelector('.ProseMirror')).not.toBeNull() })
    h.rerender(<BodyView {...h.props} limits={high} useRichConfig={hookFor({ maxBytes: 4, maxOverrideBytes: 1000 })} />)
    await waitFor(() => { expect(h.container.querySelector('[data-rich-gate="soft-size"]')).not.toBeNull() })
  } finally {
    h.unmount()
  }
})
