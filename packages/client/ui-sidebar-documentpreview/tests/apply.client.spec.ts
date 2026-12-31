/**
 * The plugin's registrations, and their removal when the plugin goes.
 *
 * The registry is real, because "registered" means what it says a type is; the
 * slot, locale, and Remote faces are recorders, because what matters here is
 * what was handed to them — one body seat under the type's kind with its store
 * and face — and that every registration is gone after dispose, which is what
 * makes a reload safe.
 */
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import { RemoteError, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import type { SyncedConfigValues } from '@deepseek-ai/dsh-client-config/types'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SidebarRightTabRegistry } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
import { TEXTPREVIEW_ID, TEXTPREVIEW_KIND } from '../src/client/definition.ts'
import { apply, inject } from '../src/client/index.ts'
import { apply as registerRich } from '../src/client/rich/index.ts'
import { OfficeFontAction } from '../src/client/office/OfficeFontAction.tsx'
import { OfficeBody } from '../src/client/office/OfficeBody.tsx'
import { SummaryPreview, SummaryTitle } from '../src/client/SummaryPreview.tsx'
import { TextPreview } from '../src/client/TextPreview.tsx'
import { TextTitle } from '../src/client/TextTitle.tsx'
import { MARKDOWN_BODY_ID, RICH_MARKDOWN_BODY_ID } from '../src/client/contract/ids.ts'
import { MarkdownBody } from '../src/client/markdown/MarkdownBody.tsx'
import { HtmlBody } from '../src/client/html/HtmlBody.tsx'
import { HTML_BODY_ID } from '../src/client/html/index.ts'
import { ImageBody } from '../src/client/image/ImageBody.tsx'
import { IMAGE_BODY_ID } from '../src/client/image/index.ts'
import { VIDEO_BODY_ID } from '../src/client/video/index.ts'
import { VideoBody } from '../src/client/video/VideoBody.tsx'
import { LazyPdfBody } from '../src/client/pdf/LazyPdfBody.tsx'
import { PdfPageNoticeAction } from '../src/client/pdf/PageNotice.tsx'
import { LazyExcelBody } from '../src/client/excel/LazyExcelBody.tsx'
import { PDF_BODY_ID } from '../src/client/pdf/index.ts'
import { VIBEOFFICE_BODY_ID } from '../src/client/vibeoffice/index.ts'
import { VibeOfficeBody } from '../src/client/vibeoffice/VibeOfficeBody.tsx'
import { CodeBody } from '../src/client/code/CodeBody.tsx'
import { LazyRichBody } from '../src/client/rich/LazyRichBody.tsx'
import { Banner } from '../src/client/rich/Banner.tsx'
import { en, ja, zh, es, fr, de, ru, pt } from '../src/client/locales.ts'
import type { textFace } from '../src/client/face.ts'
import type { TextPreviewInjected } from '../src/client/TextPreview.tsx'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TextStore } from '../src/client/store.ts'
import { EXCEL_DEFAULTS, MARKDOWN_PREVIEW_DEFAULTS, OFFICE_DEFAULTS } from '../src/defaults.ts'
import type { DocumentPreviewConfig } from '../src/types.ts'
import { FILE, SESSION, TAB_ID, byteResult, createResources, page, unservedConfigForms } from './fixtures.client.ts'

interface Recorded {
  name: string
  key: string
  locale?: string
  store?: unknown
  inject?: unknown
  component: unknown
  children?: Record<string, unknown>
}

async function boot(values: SyncedConfigValues = { office: OFFICE_DEFAULTS, excel: EXCEL_DEFAULTS, markdown: MARKDOWN_PREVIEW_DEFAULTS }) {
  const ctx = new Context()
  ctx.provide('fileDrag', { actions: { prepare: async () => ({ start: () => true, release: () => {} }), reportFailure: () => {} }, read: () => undefined } satisfies import('@deepseek-ai/cordis').Context['fileDrag'])
  ctx.provide('documentStaticHtml', { sanitize: (source: string) => source } as never)
  ctx.provide('contextMenus', { open: vi.fn() } as never)
  ctx.provide('resources', createResources())
  ctx.provide('configForms', unservedConfigForms())
  const tabs = new SidebarRightTabRegistry(ctx)
  const registered: Recorded[] = []
  const slots = {
    inject: vi.fn((_name: string, register: () => () => void) => register()),
    register: vi.fn((options: Omit<Recorded, 'component'>, component: unknown) => {
      const entry: Recorded = { ...options, component }
      registered.push(entry)
      return () => { registered.splice(registered.indexOf(entry), 1) }
    }),
  }
  const dictionaries = new Map<string, unknown>()
  const locale = {
    bind: () => (key: string) => key,
    register: vi.fn((ns: string, dicts: unknown) => {
      dictionaries.set(ns, dicts)
      return () => { dictionaries.delete(ns) }
    }),
  }
  const read = vi.fn().mockResolvedValue(page(1, ['first'], true))
  const readBytes = vi.fn<ClientRemote['workspaceFiles']['readBytes']>(async () => byteResult())
  const writeBytes = vi.fn<ClientRemote['workspaceFiles']['writeBytes']>(async () => ({ ok: true, value: { absolutePath: '/w/notes.md', version: 'v2', bytes: 1 } }))
  const stat = vi.fn(async () => ({ ok: true, value: { absolutePath: '/w/notes.md', version: 'v9' } }))
  const closeHandlers = new Map<string, (sessionId: SessionId, tab: { id: import('@deepseek-ai/dsh-client-ui-dockkit/client').TabId; kind: string }) => void>()
  ctx.provide('sidebarRight', { registerCloseHandler: vi.fn((kind: string, handler: (sessionId: SessionId, tab: { id: import('@deepseek-ai/dsh-client-ui-dockkit/client').TabId; kind: string }) => void) => {
    closeHandlers.set(kind, handler)
    return () => { closeHandlers.delete(kind) }
  }) } as never)
  ctx.provide('sidebarRightTabs', tabs as never)
  ctx.provide('slots', slots as never)
  ctx.provide('locale', locale as never)
  ctx.provide('remote', { workspaceFiles: { read, readBytes, writeBytes, stat } } as never)
  ctx.provide('remote:workspaceFiles', { read, readBytes, writeBytes, stat } as never)
  const fiber = ctx.use({ inject: [...inject], apply }, syncedConfig<DocumentPreviewConfig>(values))
  onTestFinished(async () => { await fiber.dispose() })
  await fiber.await()
  return { ctx, tabs, registered, dictionaries, fiber, read, readBytes, closeHandlers, writeBytes, stat }
}

async function richOnly(config: Parameters<typeof registerRich>[1]) {
  const ctx = new Context()
  const register = vi.fn((_options: unknown, _component: unknown) => () => {})
  const removeClose = vi.fn()
  ctx.provide('documentPreviews', { register: () => () => {} } as never)
  ctx.provide('locale', { register: () => () => {}, bind: () => (key: string) => key } as never)
  ctx.provide('slots', { inject: (_name: string, callback: () => () => void) => callback(), register } as never)
  ctx.provide('sidebarRight', { registerCloseHandler: () => removeClose } as never)
  ctx.provide('remote', { workspaceFiles: { writeBytes: vi.fn(), stat: vi.fn() } } as never)
  const fiber = ctx.use({ apply: (scope) => { registerRich(scope, config) } })
  await fiber.await()
  return { register, close: () => fiber.dispose() }
}

describe('ui-sidebar-documentpreview apply', () => {
  it('registers the type, its dictionaries, and the body and title seats under the type\'s id, the body with a store and a face', async () => {
    const { tabs, registered, dictionaries } = await boot()
    expect(tabs.get(TEXTPREVIEW_KIND)?.priority).toBe('fallback')
    expect(tabs.get(TEXTPREVIEW_KIND)?.id).toBe(TEXTPREVIEW_ID)
    expect(tabs.get('compaction-summary')?.title('')).toBe('summary.title')
    expect(dictionaries.get('sidebarDocumentPreview')).toEqual({ zh, en, ja, es, fr, de, ru, pt })
    // The seat key is the implementation's id, not the kind: an extension may
    // take the kind over, and the seat must still find this body.
    expect(registered.map(entry => [entry.name, entry.key, entry.locale, entry.component])).toEqual([
      ['sidebar.right.pane.tab', TEXTPREVIEW_ID, 'sidebarDocumentPreview', TextPreview],
      ['sidebar.right.pane.tab.title', TEXTPREVIEW_ID, undefined, TextTitle],
      ['sidebar.right.tab.document', RICH_MARKDOWN_BODY_ID, 'sidebarRichMarkdown', LazyRichBody],
      ['sidebar.right.tab.document.banner', undefined, 'sidebarRichMarkdown', Banner],
      ['sidebar.right.tab.document', MARKDOWN_BODY_ID, 'documentMarkdown', MarkdownBody],
      ['sidebar.right.tab.document', HTML_BODY_ID, 'documentHtml', HtmlBody],
      ['sidebar.right.tab.document', IMAGE_BODY_ID, 'sidebarImage', ImageBody],
      ['sidebar.right.tab.document', VIDEO_BODY_ID, 'sidebarVideo', VideoBody],
      ['sidebar.right.tab.document', PDF_BODY_ID, 'sidebarPdf', LazyPdfBody],
      ['sidebar.right.tab.document.action', PDF_BODY_ID, 'sidebarPdf', PdfPageNoticeAction],
      ['sidebar.right.tab.document', VIBEOFFICE_BODY_ID, 'sidebarVibeOffice', VibeOfficeBody],
      ['sidebar.right.tab.document.action', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarOffice', OfficeFontAction],
      ['sidebar.right.tab.document', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarOffice', OfficeBody],
      ['sidebar.right.tab.document.office.pdf', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarPdf', LazyPdfBody],
      ['sidebar.right.tab.document.office.pdf.action', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarPdf', PdfPageNoticeAction],
      ['sidebar.right.tab.document', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/excel', 'sidebarExcel', LazyExcelBody],
      ['sidebar.right.tab.document.office.spreadsheet', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', 'sidebarExcel', LazyExcelBody],
      ['sidebar.right.tab.document', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code', 'sidebarCodePreview', CodeBody],
      ['sidebar.right.pane.tab', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/compaction', 'documentMarkdown', SummaryPreview],
      ['sidebar.right.pane.tab.title', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/compaction', 'documentMarkdown', SummaryTitle],
    ])
    expect(Object.keys(registered[0]!.children!)).toEqual([
      'sidebar.right.tab.document', 'sidebar.right.tab.document.actions',
      'sidebar.right.tab.document.unpreviewable', 'sidebar.right.tab.document.action',
      'sidebar.right.tab.document.banner',
    ])
    expect(registered[0]?.store).toBeDefined()
    expect(typeof registered[0]?.inject).toBe('function')
  })

  it.each([true, false])('registers only the code body with legacy newFilePreview=%s', async (newFilePreview) => {
    const { registered } = await boot({ newFilePreview })
    expect(registered.filter(entry => entry.key === '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code')
      .map(entry => entry.component)).toEqual([CodeBody])
    expect(registered.some(entry => entry.name === 'settings.general.group.display.item')).toBe(false)
  })

  it('hands the synced Excel limits to the spreadsheet body, and the schema defaults while none arrived', async () => {
    const excel = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/excel'
    const limits = { ...EXCEL_DEFAULTS, maxCells: 7 }
    const synced = await boot({ office: { ...OFFICE_DEFAULTS, maxReaders: 2 }, excel: limits })
    const injected = synced.registered.find(entry => entry.key === excel)?.inject as
      (() => { limits: unknown; hooks: { excelConfig: unknown } })
    expect(injected().limits).toEqual(limits)
    expect(injected().hooks.excelConfig).toBeDefined()
    await synced.fiber.dispose()
    const absent = await boot({})
    const fallback = absent.registered.find(entry => entry.key === excel)?.inject as () => { limits: unknown }
    expect(fallback().limits).toEqual(EXCEL_DEFAULTS)
  })

  it('hands the synced Markdown image policy to the document body, defaulting offline', async () => {
    const online = await boot({ markdown: { allowRemoteImages: true } })
    const injected = online.registered.find(entry => entry.key === MARKDOWN_BODY_ID)?.inject as () => unknown
    expect(injected()).toEqual({ allowRemoteImages: true })
    await online.fiber.dispose()
    const absent = await boot({})
    const fallback = absent.registered.find(entry => entry.key === MARKDOWN_BODY_ID)?.inject as () => unknown
    expect(fallback()).toEqual({ allowRemoteImages: false })
  })

  it('publishes whether the file browser is registered to take a directory', async () => {
    const { tabs, registered } = await boot()
    const registration = registered.find(entry => entry.component === TextPreview)
    if (registration === undefined) throw new Error('missing preview registration')
    const instance = (registration.store as TextStore).create()
    const inject = registration.inject as (sessionId: SessionId, actions: typeof instance.actions) => TextPreviewInjected
    const { directoryPreviews } = inject(SESSION, instance.actions).hooks
    // Every panel reads one source, so the renderer binds one hook for all of them.
    expect(inject('s-other' as SessionId, instance.actions).hooks.directoryPreviews).toBe(directoryPreviews)
    const changes = vi.fn()
    const unsubscribe = directoryPreviews.subscribe(changes)
    // Nothing registers the page yet, so the preview keeps the folder and its failure line.
    expect(directoryPreviews.getSnapshot()).toBe(false)
    const unregister = tabs.register({ id: 'test-file-browser', kind: 'files', priority: 'builtin', title: () => 'Files' })
    expect(directoryPreviews.getSnapshot()).toBe(true)
    expect(changes).toHaveBeenCalledTimes(1)
    // A page that goes takes the handoff with it, and a mounted preview hears of it.
    unregister()
    expect(directoryPreviews.getSnapshot()).toBe(false)
    expect(changes).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('takes every registration back when the plugin is disposed', async () => {
    const { tabs, registered, dictionaries, fiber } = await boot()
    await fiber.dispose()
    expect(tabs.get(TEXTPREVIEW_KIND)).toBeUndefined()
    expect(tabs.get('compaction-summary')).toBeUndefined()
    expect(registered).toEqual([])
    expect(dictionaries.size).toBe(0)
  })

  it('keeps specialized previews first and offers Code for shared highlighting suffixes', async () => {
    const { ctx } = await boot()
    const previews = ctx.get('documentPreviews')
    if (previews === undefined) throw new Error('documentPreviews was not provided')
    const sharedHighlighter = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
    const owners = new Map<string, string>()
    for (const definition of previews.getSnapshot()) {
      for (const extension of new Set([...definition.extensions, ...definition.binaryExtensions ?? []])) {
        const winner = previews.candidates(`file.${extension}`)[0]
        const earlier = owners.get(extension)
        if (earlier === undefined) {
          expect(winner?.id, `${definition.id} declares .${extension}`).toBe(definition.id)
        } else if (earlier === VIBEOFFICE_BODY_ID && definition.id === '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office') {
          // Office stays registered as the explicit fallback for .docx behind the VibeOffice default.
          expect(winner?.id, `.${extension} keeps the VibeOffice default`).toBe(VIBEOFFICE_BODY_ID)
        } else {
          expect(winner?.id, `.${extension} must stay with the earlier ${earlier}`).toBe(earlier)
          expect([sharedHighlighter, MARKDOWN_BODY_ID], `later body ${definition.id} must not collide on .${extension}`)
            .toContain(definition.id)
        }
        owners.set(extension, earlier ?? definition.id)
      }
    }
    expect(previews.candidates('notes.md').map(candidate => candidate.id).slice(0, 2))
      .toEqual([RICH_MARKDOWN_BODY_ID, MARKDOWN_BODY_ID])
    expect(previews.candidates('notes.markdown')[0]?.id).toBe(RICH_MARKDOWN_BODY_ID)
    const excel = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/excel'
    expect(previews.candidates('table.csv').map(candidate => candidate.id)).toEqual([excel, sharedHighlighter])
    expect(previews.candidates('table.tsv')[0]?.id).toBe(excel)
  })

  it('enables the VibeOffice DOCX renderer by default, allows disabling it, and ranks it before Office', async () => {
    const officeId = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office'
    const defaults = await boot()
    const defaultPreviews = defaults.ctx.get('documentPreviews')
    if (defaultPreviews === undefined) throw new Error('documentPreviews was not provided')
    expect(defaultPreviews.candidates('claim.docx').map(candidate => candidate.id)).toEqual([VIBEOFFICE_BODY_ID, officeId])
    const off = await boot({
      office: OFFICE_DEFAULTS, excel: EXCEL_DEFAULTS, markdown: MARKDOWN_PREVIEW_DEFAULTS,
      vibeOfficePreview: { enabled: false, timeoutMs: 60_000 },
    })
    const offPreviews = off.ctx.get('documentPreviews')
    if (offPreviews === undefined) throw new Error('documentPreviews was not provided')
    expect(offPreviews.candidates('claim.docx').map(candidate => candidate.id)).toEqual([officeId])
    const on = await boot({
      office: OFFICE_DEFAULTS, excel: EXCEL_DEFAULTS, markdown: MARKDOWN_PREVIEW_DEFAULTS,
      vibeOfficePreview: { enabled: true, timeoutMs: 60_000 },
    })
    const onPreviews = on.ctx.get('documentPreviews')
    if (onPreviews === undefined) throw new Error('documentPreviews was not provided')
    expect(onPreviews.candidates('claim.docx').map(candidate => candidate.id)).toEqual([VIBEOFFICE_BODY_ID, officeId])
    expect(onPreviews.candidates('deck.pptx').map(candidate => candidate.id)).toEqual([officeId])
  })

  it('serves live Rich thresholds from a subscribed reference and falls back when absent', async () => {
    let current: { maxBytes: number; maxOverrideBytes: number } | undefined = { maxBytes: 100, maxOverrideBytes: 200 }
    const listeners = new Set<() => void>()
    const ref = {
      get: () => current,
      getSnapshot: () => current,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    const { register, close } = await richOnly({ richMarkdown: ref })
    try {
      const options = register.mock.calls[0]![0] as {
        inject: (sessionId: SessionId, actions: unknown) => {
          hooks: { richConfig: { getSnapshot: () => unknown; subscribe: (listener: () => void) => () => void } }
        }
      }
      const hooks = options.inject(SESSION, {}).hooks.richConfig
      expect(hooks.getSnapshot()).toEqual({ maxBytes: 100, maxOverrideBytes: 200 })
      expect(hooks.getSnapshot()).toEqual({ maxBytes: 100, maxOverrideBytes: 200 })
      let notified = 0
      const stop = hooks.subscribe(() => { notified += 1 })
      current = undefined
      for (const listener of listeners) listener()
      expect(notified).toBe(1)
      expect(hooks.getSnapshot()).toBeUndefined()
      expect(hooks.getSnapshot()).toBeUndefined()
      current = { maxBytes: 10, maxOverrideBytes: 20 }
      for (const listener of listeners) listener()
      expect(hooks.getSnapshot()).toEqual({ maxBytes: 10, maxOverrideBytes: 20 })
      stop()
    } finally {
      await close()
    }
  })

  it('falls back to no notification when Rich thresholds are not configured', async () => {
    const { registered } = await boot({
      office: OFFICE_DEFAULTS, excel: EXCEL_DEFAULTS, markdown: MARKDOWN_PREVIEW_DEFAULTS,
    })
    const entry = registered.find(item => item.component === LazyRichBody)
    if (entry === undefined) throw new Error('missing rich registration')
    const store = entry.store as import('../src/client/rich/store.ts').RichStore
    const instance = store.create()
    const injected = (entry.inject as (sessionId: SessionId, actions: typeof instance.actions) => {
      hooks: { richConfig: { getSnapshot: () => unknown; subscribe: (listener: () => void) => () => void } }
    })(SESSION, instance.actions)
    expect(injected.hooks.richConfig.getSnapshot()).toBeUndefined()
    const stop = injected.hooks.richConfig.subscribe(() => {})
    expect(stop).toBeTypeOf('function')
    stop()

    const direct = await richOnly({})
    try {
      const options = direct.register.mock.calls[0]![0] as {
        inject: (sessionId: SessionId, actions: unknown) => {
          hooks: { richConfig: { getSnapshot: () => unknown; subscribe: (listener: () => void) => () => void } }
        }
      }
      const hooks = options.inject(SESSION, {}).hooks.richConfig
      expect(hooks.getSnapshot()).toBeUndefined()
      const stopFallback = hooks.subscribe(() => {})
      expect(stopFallback).toBeTypeOf('function')
      stopFallback()
    } finally {
      await direct.close()
    }
  })

  it('injects the synced Rich thresholds and blocks closing while a draft is dirty', async () => {
    const { registered, closeHandlers, writeBytes, stat } = await boot({
      office: OFFICE_DEFAULTS, excel: EXCEL_DEFAULTS,
      richMarkdown: { maxBytes: 1234, maxOverrideBytes: 5678 },
    })
    const entry = registered.find(item => item.component === LazyRichBody)
    if (entry === undefined) throw new Error('missing rich registration')
    const store = entry.store as import('../src/client/rich/store.ts').RichStore
    const instance = store.create()
    const injected = (entry.inject as (sessionId: SessionId, actions: typeof instance.actions) => { controller: import('../src/client/rich/controller.ts').RichController; limits: { maxBytes: number; maxOverrideBytes: number } })(SESSION, instance.actions)
    expect(injected.limits).toEqual({ maxBytes: 1234, maxOverrideBytes: 5678 })
    const tabId = 'rich-tab' as import('@deepseek-ai/dsh-client-ui-dockkit/client').TabId
    const file = { data: new TextEncoder().encode('# Title\n'), version: 'v1', absolutePath: '/w/notes.md' }
    const document = (await import('../src/client/rich/codec.ts')).decodeMarkdown(file.data)
    injected.controller.openDocument(tabId, FILE, file, document, '# Title')
    const edited = new TextEncoder().encode('x')
    injected.controller.registerSerializer(tabId, { serialize: () => ({ ok: true, bytes: edited, canonical: 'x' }) })
    injected.controller.editStarted(tabId)
    await expect(injected.controller.save(tabId)).resolves.toEqual({ kind: 'saved', version: 'v2' })
    expect(writeBytes).toHaveBeenCalledWith(SESSION, { path: FILE.path }, 'eA==', 'v1', expect.any(AbortSignal))
    // A stale write enters conflict; overwrite uses the fresh stat version.
    injected.controller.editStarted(tabId)
    writeBytes.mockResolvedValueOnce({ ok: false, error: new RemoteError('workspace-file/conflict', 'stale', { path: FILE.path }) })
    await expect(injected.controller.save(tabId)).resolves.toEqual({ kind: 'conflict' })
    await expect(injected.controller.overwriteConflict(tabId)).resolves.toEqual({ kind: 'saved', version: 'v2' })
    expect(stat).toHaveBeenCalledWith(SESSION, { path: FILE.path }, undefined)
    expect(writeBytes).toHaveBeenLastCalledWith(SESSION, { path: FILE.path }, 'eA==', 'v9', expect.any(AbortSignal))
    injected.controller.editStarted(tabId)
    const handler = closeHandlers.get(TEXTPREVIEW_KIND)
    if (handler === undefined) throw new Error('missing close handler')
    expect(() => { handler(SESSION, { id: tabId, kind: TEXTPREVIEW_KIND }) }).toThrow(/unsaved changes/)
    expect(instance.getSnapshot().byTab[tabId]?.closeRequested).toBe(true)
    injected.controller.discardDraft(tabId)
    expect(() => { handler(SESSION, { id: tabId, kind: TEXTPREVIEW_KIND }) }).not.toThrow()
  })

  it('injects paged and byte Remote reads independently of resource metadata', async () => {
    const { registered, read, readBytes } = await boot()
    const registration = registered.find(entry => entry.component === TextPreview)
    if (registration === undefined) throw new Error('missing preview registration')
    const instance = (registration.store as TextStore).create()
    const face = (registration.inject as ReturnType<typeof textFace>)(SESSION, instance.actions)
    const controller = new AbortController()
    onTestFinished(() => { controller.abort() })
    face.loadPage(TAB_ID, FILE, 1, controller.signal, 'v1')
    await read.mock.results[0]?.value
    expect(read).toHaveBeenCalledExactlyOnceWith(FILE.sessionId, { path: FILE.path }, { offset: 1 }, controller.signal)
    expect(instance.getSnapshot().byTab[TAB_ID]?.pages[1]?.text).toBe('first')
    face.loadAll(TAB_ID, FILE, controller.signal, 'v1')
    await vi.waitFor(() => { expect(instance.getSnapshot().byTab[TAB_ID]?.complete).toBeDefined() })
    expect(readBytes).toHaveBeenCalledExactlyOnceWith(FILE.sessionId, { path: FILE.path }, {}, expect.any(AbortSignal))
    expect(await instance.getSnapshot().byTab[TAB_ID]?.complete?.data.bytes()).toEqual(new Uint8Array([0, 1, 255]))
    readBytes.mockResolvedValueOnce({ ok: false, error: new RemoteError('workspace-file/not-found', 'File missing', { path: FILE.path }) })
    face.reloadAll(TAB_ID, FILE, controller.signal, 'v2')
    await expect.poll(() => instance.getSnapshot().byTab[TAB_ID]?.failure).toMatchObject({ code: 'workspace-file/not-found', message: 'File missing' })
    expect(instance.getSnapshot().byTab[TAB_ID]?.complete).toBeUndefined()
  })
})
