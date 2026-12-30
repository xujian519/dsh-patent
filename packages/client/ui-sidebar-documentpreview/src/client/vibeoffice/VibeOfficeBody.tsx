/** VibeOffice (Quire) read-only DOCX preview hosted in a sandboxed same-origin iframe. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DocumentPreviewProps } from '../contract/document.ts'
import { LoadingIndicator } from '../LoadingIndicator.tsx'
import { parseChildMessage, VIBEOFFICE_MESSAGE_SOURCE, type VibeOfficeParentMessage } from './protocol.ts'
import type {} from './locales.ts'
import common from '../TextPreview.module.css'
import css from './VibeOfficeBody.module.css'

/** Inputs injected from the renderer registration. */
export interface VibeOfficeBodyInjected {
  /** Milliseconds one DOCX revision may take from iframe mount until the timeout failure view. */
  readonly timeoutMs: number
}

/** Standard document inputs, the renderer dictionary, and its registration inputs. */
export type VibeOfficeBodyProps = DocumentPreviewProps & PropsLocale<'sidebarVibeOffice'> & InjectFace<VibeOfficeBodyInjected>

/**
 * Resolve the vendored Quire page against the application base URL, including any deployment prefix.
 * @param base - `document.baseURI` captured at render time.
 * @returns the same-origin URL of the vendored preview page.
 */
export function vibeOfficeFrameUrl(base: string): string {
  return new URL('vibeoffice/quire/index.html', base).href
}

/**
 * Present DOCX bytes through the vendored Quire page without exposing edit, save, open, or print paths.
 * @param props - document bytes, tab hooks, dictionary, and render timeout.
 * @returns the read-only iframe, its loading cover, or a retryable failure view.
 */
export function VibeOfficeBody(props: VibeOfficeBodyProps): ReactNode {
  const { content, t, timeoutMs } = props
  const frame = useRef<HTMLIFrameElement | null>(null)
  const [frameKey, setFrameKey] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [hello, setHello] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [failure, setFailure] = useState('')
  const sent = useRef<string | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const clearTimer = useCallback(() => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current)
      timer.current = undefined
    }
  }, [])

  const fail = useCallback((message: string) => {
    clearTimer()
    sent.current = undefined
    setLoaded(false)
    setHello(0)
    setStatus('failed')
    setFailure(message)
  }, [clearTimer])

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const target = frame.current
      if (target === null || event.source !== target.contentWindow) return
      if (event.origin !== window.location.origin) return
      const message = parseChildMessage(event.data)
      if (message === undefined) return
      if (message.type === 'hello') {
        setHello(count => count + 1)
        return
      }
      if (message.type === 'rendered') {
        clearTimer()
        setFailure('')
        setStatus('ready')
        return
      }
      let detail: string
      switch (message.code) {
        case 'engine-not-ready':
          detail = t('failedEngineNotReady')
          break
        case 'unreadable':
          detail = t('failedUnreadable')
          break
        case 'missing-bytes':
          detail = t('failedMissingBytes')
          break
        default:
          detail = message.message !== '' ? message.message : t('failedGeneric')
      }
      fail(detail)
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [clearTimer, fail, t])

  // Watchdog for one revision: it starts with the iframe so a page that never answers the handshake still fails.
  useEffect(() => {
    if (content.kind !== 'bytes' || status !== 'loading') return
    clearTimer()
    timer.current = setTimeout(() => { fail(t('timeout')) }, timeoutMs)
    return () => { clearTimer() }
  }, [content, frameKey, status, timeoutMs, clearTimer, fail, t])

  // New bytes replace a failed revision with a fresh loading attempt; failure has reset the handshake.
  useEffect(() => {
    if (content.kind !== 'bytes') return
    setStatus(previous => previous === 'failed' ? 'loading' : previous)
    setFailure('')
  }, [content])

  useEffect(() => {
    if (content.kind !== 'bytes') return
    if (!loaded || hello === 0) return
    const token = `${frameKey}:${content.version}`
    if (sent.current === token) return
    setStatus('loading')
    setFailure('')
    let cancelled = false
    content.data.arrayBuffer().then((buffer) => {
      if (cancelled) return
      sent.current = token
      const message: VibeOfficeParentMessage = { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'open', bytes: buffer }
      frame.current?.contentWindow?.postMessage(message, window.location.origin, [buffer])
    }, (error: unknown) => {
      if (!cancelled) fail(error instanceof Error ? error.message : String(error))
    })
    return () => { cancelled = true }
  }, [content, loaded, hello, frameKey, clearTimer, fail, t])

  useEffect(() => clearTimer, [clearTimer])

  const retry = useCallback(() => {
    clearTimer()
    sent.current = undefined
    setLoaded(false)
    setHello(0)
    setFailure('')
    setStatus('loading')
    setFrameKey(key => key + 1)
  }, [clearTimer])

  if (content.kind !== 'bytes') return null
  if (status === 'failed') {
    return <div className={common.empty} role="alert" data-vibeoffice-failed>
      <p className={common.emptyLine}>{t('failed', { message: failure !== '' ? failure : t('failedGeneric') })}</p>
      <Button size="sm" onClick={retry}>{t('retry')}</Button>
    </div>
  }
  const ping: VibeOfficeParentMessage = { source: VIBEOFFICE_MESSAGE_SOURCE, type: 'ping' }
  return <div className={css.wrap} data-vibeoffice-preview data-vibeoffice-state={status}>
    <iframe
      key={frameKey}
      ref={frame}
      className={css.frame}
      src={vibeOfficeFrameUrl(document.baseURI)}
      sandbox="allow-scripts allow-same-origin"
      allow="focus-without-user-activation"
      title={t('frame')}
      onLoad={() => {
        setLoaded(true)
        frame.current?.contentWindow?.postMessage(ping, window.location.origin)
      }}
    />
    {status === 'loading' && <div className={css.loading}><LoadingIndicator label={t('loading')} /></div>}
  </div>
}
