/** Lazy Rich Markdown editor body: codec gates, Tiptap mount, serialization, and slash commands. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import type { PropsLocale, PropsStore, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { fileSizeText, observeComposition } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DocumentPreviewProps } from '../contract/document.ts'
import type { RichInjected } from './index.ts'
import type { RichStore, RichTabState } from './store.ts'
import { useRichTabBinding } from './useTabBinding.ts'
import {
  composeMarkdownBytes,
  decodeMarkdown,
  MarkdownCodecError,
  originalBodyLf,
  restoreOriginalLineEndings,
  type DecodedMarkdown,
  type MarkdownCodecFailure,
} from './codec.ts'
import type {} from '@tiptap/markdown'
import { checkRichGate, checkRichSize, checkRichSyntax, type RichGateResult, type RichSyntaxReason } from './gate.ts'
import { reconcileBody } from './reconcile.ts'
import { canonicalizeMarkdown, proveRichMarkdown } from './proof.ts'
import { createRichExtensions } from './extensions.ts'
import { Toolbar } from './Toolbar.tsx'
import {
  buildSlashCommands,
  filterSlashCommands,
  SlashMenu,
  type SlashCommand,
  type SlashState,
} from './SlashMenu.tsx'
import type { RichController, RichSerializeInput, RichSerializeResult, RichSerializer } from './controller.ts'
import { hostFileOf } from '../rpc.ts'
import { LoadingIndicator } from '../LoadingIndicator.tsx'
import type {} from './locales.ts'
import css from './RichMarkdown.module.css'

/** Composed props for the Rich Markdown body entry. */
export type RichBodyProps =
  & DocumentPreviewProps
  & PropsLocale<'sidebarRichMarkdown'>
  & PropsStore<RichStore>
  & RichInjected

type NonOkGate = Exclude<RichGateResult, { readonly kind: 'ok' }>

type Prepared =
  | {
    readonly kind: 'editor'
    readonly document: DecodedMarkdown
    readonly baseCanonical: string
    readonly initialBody: string
    readonly generation: number
  }
  | { readonly kind: 'gate'; readonly gate: NonOkGate }
  | { readonly kind: 'codec-error'; readonly error: MarkdownCodecFailure }
  | { readonly kind: 'parse-failed' }
  | { readonly kind: 'conflict' }


/** Localized explanation for unsupported Markdown syntax. */
function syntaxMessage(reason: RichSyntaxReason, t: TranslateNS<'sidebarRichMarkdown'>): string {
  if (reason === 'html-or-jsx') return t('gate.unsupported.html')
  if (reason === 'footnotes') return t('gate.unsupported.footnotes')
  return t('gate.unsupported.referenceLinks')
}

/**
 * Serialize the live editor document into candidate bytes after syntax gate,
 * source-style reconciliation, byte limits, and round-trip proof.
 * @param editor - live Tiptap editor.
 * @param input - baseline bytes, canonical baseline, and limits.
 * @param t - localized copy for refusal details.
 * @returns candidate bytes or a fail-closed reason.
 */
export function serializeRichDraft(
  editor: Editor,
  input: RichSerializeInput,
  t: TranslateNS<'sidebarRichMarkdown'>,
): RichSerializeResult {
  let editedCanonical: string
  try {
    editedCanonical = editor.getMarkdown()
  } catch (error: unknown) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  const syntax = checkRichSyntax(editedCanonical)
  if (syntax !== null) {
    return { ok: false, message: syntaxMessage(syntax, t), draftBody: editedCanonical }
  }
  let document: DecodedMarkdown
  try {
    document = decodeMarkdown(input.baseBytes)
  } catch (error: unknown) {
    return {
      ok: false,
      draftBody: editedCanonical,
      message: error instanceof MarkdownCodecError && error.code === 'nul-byte'
        ? t('gate.nulByte')
        : t('gate.invalidUtf8'),
    }
  }
  const reconciled = reconcileBody({
    originalBodyLf: originalBodyLf(document),
    baseCanonical: input.baseCanonical,
    editedCanonical,
  })
  if (!reconciled.ok) {
    return { ok: false, message: t('error.mergeFailed'), draftBody: editedCanonical }
  }
  const body = restoreOriginalLineEndings(reconciled.bodyLf, document)
  const bytes = composeMarkdownBytes(document, body)
  const size = checkRichSize(bytes.byteLength, input.limits, input.sizeOverride)
  if (size.kind !== 'ok') {
    const message = size.kind === 'soft-size'
      ? t('gate.softSize', { limit: fileSizeText(size.limit) })
      : t('error.tooLarge', { limit: fileSizeText(size.limit) })
    return {
      ok: false,
      message,
      draftBody: editedCanonical,
      ...(size.kind === 'soft-size' ? { softLimit: size.limit } : {}),
    }
  }
  if (!proveRichMarkdown(body, editedCanonical)) {
    return { ok: false, message: t('error.proofFailed'), draftBody: editedCanonical }
  }
  return { ok: true, bytes, canonical: editedCanonical }
}

/**
 * Rich Markdown body: gates raw bytes before mounting Tiptap and restores a
 * retained draft when the tab remounts.
 * @param props - document owner inputs, store projection, and controller.
 * @returns the Rich editor or a localized gate panel.
 */
export function RichBody(props: RichBodyProps): ReactNode {
  const { useRichConfig } = props
  return useRichConfig === undefined
    ? <RichBodyContent {...props} />
    : <LiveRichBody {...props} useRichConfig={useRichConfig} />
}

type LiveRichBodyProps = Omit<RichBodyProps, 'useRichConfig'> & {
  readonly useRichConfig: NonNullable<RichBodyProps['useRichConfig']>
}

function LiveRichBody({ useRichConfig, ...props }: LiveRichBodyProps): ReactNode {
  const liveLimits = useRichConfig(value => value)
  return <RichBodyContent {...props} limits={liveLimits ?? props.limits} />
}

function RichBodyContent({
  content, resourceAddress, scrollportRef, setRefreshHeld, adoptBytes, reloadDocument,
  useTabInfo, useResource, useStore, controller, limits, t,
}: RichBodyProps): ReactNode {
  const { tab } = useTabInfo()
  const target = useMemo(() => hostFileOf(resourceAddress), [resourceAddress])
  const state = useStore(snapshot => snapshot.byTab[tab.id])
  const meta = useResource<'file'>(resourceAddress)
  const metaVersion = meta.value?.version
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const preparedRef = useRef<Prepared | null>(null)
  const lastKeyRef = useRef<string | null>(null)
  preparedRef.current = prepared
  const generationRef = useRef(0)

  useRichTabBinding(controller, tab, metaVersion, { adoptBytes, setRefreshHeld, reloadDocument })

  useEffect(() => {
    if (content.kind !== 'bytes') return
    let cancelled = false
    const blob = content.data
    void blob.arrayBuffer().then((buffer) => {
      if (cancelled) return
      const bytes = new Uint8Array(buffer)
      const key = `${content.version}:${content.absolutePath}:${blob.size}:${limits.maxBytes}:${limits.maxOverrideBytes}:${state?.sizeOverride === true}:${state?.resetEpoch ?? 0}`
      if (lastKeyRef.current === key) return
      let document: DecodedMarkdown
      try {
        document = decodeMarkdown(bytes)
      } catch (error: unknown) {
        lastKeyRef.current = key
        setPrepared({ kind: 'codec-error', error: error instanceof MarkdownCodecError ? error.code : 'invalid-utf8' })
        return
      }
      const gate = checkRichGate(bytes.byteLength, document.body, limits, state?.sizeOverride === true)
      if (gate.kind !== 'ok') {
        lastKeyRef.current = key
        setPrepared({ kind: 'gate', gate })
        return
      }
      const baseCanonical = canonicalizeMarkdown(document.body)
      if (baseCanonical === null) {
        lastKeyRef.current = key
        setPrepared({ kind: 'parse-failed' })
        return
      }
      const result = controller.openDocument(tab.id, target, {
        data: bytes, version: content.version, absolutePath: content.absolutePath,
      }, document, baseCanonical)
      lastKeyRef.current = key
      if (result === 'conflict') {
        setPrepared({ kind: 'conflict' })
        return
      }
      if (result === 'restored' && preparedRef.current?.kind === 'editor') return
      const initialBody = result === 'restored' ? (controller.draftBody(tab.id) ?? document.body) : document.body
      generationRef.current += 1
      setPrepared({ kind: 'editor', document, baseCanonical, initialBody, generation: generationRef.current })
    }).catch(() => {
      if (!cancelled) setPrepared({ kind: 'parse-failed' })
    })
    return () => { cancelled = true }
  }, [content, tab.id, target, controller, limits, state?.sizeOverride, state?.resetEpoch])

  if (content.kind !== 'bytes') {
    return <div className={css.panel} role="alert">{t('error.noDocument')}</div>
  }
  if (prepared === null) {
    return <div className={css.panel}><LoadingIndicator label={t('loading')} /></div>
  }
  if (prepared.kind === 'codec-error') {
    return <div className={css.panel} role="alert">{prepared.error === 'nul-byte' ? t('gate.nulByte') : t('gate.invalidUtf8')}</div>
  }
  if (prepared.kind === 'parse-failed') {
    return <div className={css.panel} role="alert">{t('loadFailed')}</div>
  }
  if (prepared.kind === 'conflict') {
    return <div className={css.panel} role="alert">{t('banner.conflict')}</div>
  }
  if (prepared.kind === 'gate') {
    const gate = prepared.gate
    if (gate.kind === 'soft-size') {
      return (
        <div className={css.panel} role="alert" data-rich-gate="soft-size">
          <span>{t('gate.softSize', { limit: fileSizeText(gate.limit) })}</span>
          <button type="button" className={css.primaryButton} onClick={() => { controller.setSizeOverride(tab.id) }}>
            {t('gate.openAnyway')}
          </button>
        </div>
      )
    }
    if (gate.kind === 'hard-size') {
      return <div className={css.panel} role="alert" data-rich-gate="hard-size">{t('gate.hardSize', { limit: fileSizeText(gate.limit) })}</div>
    }
    const message = syntaxMessage(gate.reason, t)
    return <div className={css.panel} role="alert" data-rich-gate="unsupported">{message}</div>
  }
  return (
    <RichEditorSurface
      key={prepared.generation}
      document={prepared.document}
      initialBody={prepared.initialBody}
      controller={controller}
      tabId={tab.id}
      t={t}
      state={state}
      scrollportRef={scrollportRef}
    />
  )
}

interface SurfaceProps {
  readonly document: DecodedMarkdown
  readonly initialBody: string
  readonly controller: RichController
  readonly tabId: import('@deepseek-ai/dsh-client-ui-dockkit/client').TabId
  readonly t: TranslateNS<'sidebarRichMarkdown'>
  readonly state: RichTabState | undefined
  readonly scrollportRef: DocumentPreviewProps['scrollportRef']
}

/** Mounted Tiptap editor with toolbar, slash menu, and serializer registration. */
function RichEditorSurface({
  document, initialBody, controller, tabId, t, state, scrollportRef,
}: SurfaceProps): ReactNode {
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const tRef = useRef(t)
  const controllerRef = useRef(controller)
  const tabIdRef = useRef(tabId)
  const placeholderRef = useRef(t('placeholder'))
  const readyRef = useRef(false)
  const slashRef = useRef<SlashState | null>(null)
  const selectedRef = useRef(0)
  const filteredRef = useRef<readonly SlashCommand[]>([])
  const compositionRef = useRef<ReturnType<typeof observeComposition> | null>(null)
  const [slash, setSlash] = useState<SlashState | null>(null)
  const [selectedIndex, setSelectedIndex] = useState(0)

  tRef.current = t
  controllerRef.current = controller
  tabIdRef.current = tabId
  placeholderRef.current = t('placeholder')
  slashRef.current = slash
  selectedRef.current = selectedIndex

  const pickImage = useCallback((): void => {
    const active = editorRef.current
    if (active === null) return
    const url = window.prompt(tRef.current('image.prompt'), '')
    if (url === null || url.trim() === '') return
    active.chain().focus().setImage({ src: url.trim() }).run()
  }, [])
  const commands = useMemo(
    () => buildSlashCommands(t, () => { pickImage() }),
    [t, pickImage],
  )
  const filteredCommands = useMemo(
    () => filterSlashCommands(commands, slash?.query ?? ''),
    [commands, slash?.query],
  )
  filteredRef.current = filteredCommands

  const serializer = useMemo<RichSerializer>(() => ({
    serialize: (input: RichSerializeInput): RichSerializeResult => {
      const active = editorRef.current
      if (active === null) return { ok: false, message: tRef.current('error.serializerUnavailable') }
      try {
        return serializeRichDraft(active, input, tRef.current)
      } catch (error: unknown) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    },
  }), [])

  useEffect(() => {
    const guard = observeComposition(window.document)
    compositionRef.current = guard
    return () => {
      guard.dispose()
      compositionRef.current = null
    }
  }, [])

  useLayoutEffect(() => () => {
    controller.flushSerialization(tabId)
  }, [controller, tabId])

  const syncSlash = useCallback((editor: Editor): void => {
    if (editor.view.composing) { setSlash(null); return }
    const { selection } = editor.state
    if (!selection.empty) { setSlash(null); return }
    const { $from } = selection
    if (!$from.parent.isTextblock) { setSlash(null); return }
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼')
    const match = /(?:^|\s)\/([^\s/]*)$/u.exec(textBefore)
    if (match === null) { setSlash(null); return }
    const query = match[1] as string
    const from = $from.pos - query.length - 1
    const to = $from.pos
    const current = slashRef.current
    if (current !== null && current.from === from && current.query === query) return
    const coords = editor.view.coordsAtPos(from)
    const rect = (wrapperRef.current as HTMLDivElement).getBoundingClientRect()
    const left = coords.left - rect.left
    const top = coords.bottom - rect.top + 4
    const next = { query, from, to, left, top }
    slashRef.current = next
    setSlash(next)
    setSelectedIndex(0)
  }, [])

  const extensions = useMemo(
    () => createRichExtensions({ includePlaceholder: true, placeholder: () => placeholderRef.current }),
    [],
  )
  const runSlash = useCallback((command: SlashCommand): void => {
    const active = editorRef.current as Editor
    const current = slashRef.current as SlashState
    slashRef.current = null
    setSlash(null)
    active.chain().focus().deleteRange({ from: current.from, to: current.to }).run()
    command.run(active)
  }, [])

  const handleKeyDown = useCallback((_view: unknown, event: KeyboardEvent): boolean => {
    if (compositionRef.current?.guards(event) === true) return false
    const mod = navigator.userAgent.includes('Mac')
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey
    if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void controllerRef.current.save(tabIdRef.current)
      return true
    }
    if (slashRef.current !== null) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSelectedIndex(index => Math.min(index + 1, Math.max(0, filteredRef.current.length - 1)))
        return true
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSelectedIndex(index => Math.max(0, index - 1))
        return true
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        const command = filteredRef.current[selectedRef.current]
        if (command !== undefined) runSlash(command)
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        slashRef.current = null
        setSlash(null)
        return true
      }
    }
    return false
  }, [runSlash])

  const editor = useEditor({
    extensions,
    content: initialBody,
    contentType: 'markdown',
    immediatelyRender: false,
    editorProps: {
      attributes: { class: css.editor as string, spellcheck: 'true' },
      handleKeyDown,
    },
    onCreate: () => {
      readyRef.current = true
    },
    onUpdate: ({ editor: next }) => {
      if (!readyRef.current) return
      controllerRef.current.editStarted(tabIdRef.current)
      syncSlash(next)
    },
    onSelectionUpdate: ({ editor: next }) => {
      if (!readyRef.current) return
      syncSlash(next)
    },
  })
  editorRef.current = editor ?? null

  useEffect(() => {
    const dispose = controller.registerSerializer(tabId, serializer)
    return () => {
      controller.flushSerialization(tabId)
      dispose()
    }
  }, [controller, tabId, serializer])

  const toggleLink = useCallback((): void => {
    const active = editorRef.current
    if (active === null) return
    const attributes = active.getAttributes('link') as { href?: unknown }
    const initial = typeof attributes.href === 'string' ? attributes.href : ''
    const url = window.prompt(tRef.current('link.prompt'), initial)
    if (url === null) return
    const trimmed = url.trim()
    if (trimmed === '') {
      active.chain().focus().extendMarkRange('link').unsetLink().run()
      return
    }
    active.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run()
  }, [])


  const save = useCallback((): void => {
    void controller.save(tabId)
  }, [controller, tabId])

  const bindScroll = useCallback((node: HTMLDivElement | null): void => {
    scrollportRef(node)
  }, [scrollportRef])

  return (
    <div className={css.root} data-rich-body>
      <Toolbar
        editor={editor ?? null}
        t={t}
        saving={state?.saving === true}
        onToggleLink={toggleLink}
        onImagePick={pickImage}
        onSave={save}
      />
      <div className={css.scroll} ref={bindScroll}>
        <div className={css.editorWrap} ref={wrapperRef}>
          <div className={css.column}>
            {document.frontmatter !== undefined ? (
              <pre className={css.frontmatter} contentEditable={false} data-rich-frontmatter>{document.frontmatter}</pre>
            ) : null}
            <EditorContent editor={editor ?? null} />
          </div>
          {slash !== null && editor != null ? (
            <SlashMenu
              commands={filteredCommands}
              selectedIndex={selectedIndex}
              state={slash}
              t={t}
              onSelect={runSlash}
              onHover={setSelectedIndex}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}
