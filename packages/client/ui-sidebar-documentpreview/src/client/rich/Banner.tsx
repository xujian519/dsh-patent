/** Document-wide Rich Markdown banner: serialization/save failures, conflicts, and close protection. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import { fileSizeText, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RichInjected } from './index.ts'
import type { RichStore } from './store.ts'
import type {} from './locales.ts'
import css from './RichMarkdown.module.css'

/** Composed props for the Rich Markdown banner entry. */
export type RichBannerProps =
  & PropsRuntime<'sidebar.right.tab.document.banner'>
  & PropsLocale<'sidebarRichMarkdown'>
  & PropsStore<RichStore>
  & RichInjected

type ConfirmAction = 'reload' | 'overwrite' | 'discard'

/**
 * Show save, serialization, conflict, and close-request actions in every viewer.
 * @param props - tab owner callbacks, store projection, and controller.
 * @returns the banner rows, or null when nothing needs attention.
 */
export function Banner({
  useTabInfo, useResource, useStore, controller, t, adoptBytes, setRefreshHeld, reloadDocument,
}: RichBannerProps): ReactNode {
  const { tab } = useTabInfo()
  const state = useStore(snapshot => snapshot.byTab[tab.id])
  const meta = useResource<'file'>(tab.contentId)
  const metaVersion = meta.value?.version
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => controller.attachBridge(tab.id, { adoptBytes, setRefreshHeld, reloadDocument }),
    [controller, tab.id, adoptBytes, setRefreshHeld, reloadDocument])
  useEffect(() => { controller.retain(tab.id, tab.signal) }, [controller, tab.id, tab.signal])
  useEffect(() => { controller.observeMeta(tab.id, metaVersion) }, [controller, tab.id, metaVersion])

  const blocking = state?.ready === true
    && (state.dirty || state.saving || state.serializationFailure !== null || state.conflict !== null || state.closeRequested)
  useEffect(() => {
    if (!blocking) return
    const handler = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      // oxlint-disable-next-line typescript/no-deprecated -- legacy browsers require returnValue for beforeunload prompts.
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => { window.removeEventListener('beforeunload', handler) }
  }, [blocking])

  const copyDraft = useCallback((): void => {
    void writeClipboard(controller.draftText(tab.id)).then((ok) => {
      if (ok) {
        setCopied(true)
        window.setTimeout(() => { setCopied(false) }, 1500)
      }
    })
  }, [controller, tab.id])

  if (state === undefined || !state.ready) return null
  const hasError = state.serializationFailure !== null || state.saveFailure !== null
  if (!state.closeRequested && state.conflict === null && !hasError) return null

  let failureMessage: string | null = null
  if (state.serializationFailure !== null) {
    failureMessage = t('error.serializationFailed', { message: state.serializationFailure })
  } else if (state.saveFailure !== null) {
    const failure = state.saveFailure
    failureMessage = failure.limit !== undefined && failure.code === 'workspace-file/too-large'
      ? t('error.tooLarge', { limit: fileSizeText(failure.limit) })
      : t('error.saveFailed', { message: failure.message })
  }

  const closeAndSave = (): void => {
    void controller.saveAndClose(tab.id).then((ok) => {
      if (ok) tab.actions.close()
    })
  }
  const discardAndClose = (): void => {
    controller.discardDraft(tab.id)
    tab.actions.close()
  }

  const copyLabel = copied ? t('banner.copied') : t('banner.copyDraft')
  const overrideSizeButton = state.serializationSoftLimit !== null
    ? (
      <button type="button" className={css.bannerButton} onClick={() => { controller.setSizeOverride(tab.id) }} data-rich-override-size>
        {t('gate.openAnyway')}
      </button>
    )
    : null
  let closeActions: ReactNode
  if (confirm === 'discard') {
    closeActions = (
      <>
        <button type="button" className={css.bannerButton} onClick={discardAndClose} data-rich-confirm-discard>
          {t('banner.confirmDiscard')}
        </button>
        <button type="button" className={css.bannerButton} onClick={() => { setConfirm(null) }}>
          {t('banner.cancel')}
        </button>
      </>
    )
  } else {
    closeActions = (
      <>
        <button type="button" className={css.bannerButton} onClick={closeAndSave} data-rich-save-close>
          {t('banner.saveAndClose')}
        </button>
        <button type="button" className={css.bannerButton} onClick={() => { setConfirm('discard') }}>
          {t('banner.discardAndClose')}
        </button>
        <button type="button" className={css.bannerButton} onClick={() => { controller.cancelClose(tab.id) }}>
          {t('banner.dismiss')}
        </button>
      </>
    )
  }
  let conflictActions: ReactNode
  if (confirm === 'reload') {
    conflictActions = (
      <>
        <button type="button" className={css.bannerButton} onClick={() => { setConfirm(null); controller.reloadAndDiscard(tab.id) }}>
          {t('banner.reloadConfirm')}
        </button>
        <button type="button" className={css.bannerButton} onClick={() => { setConfirm(null) }}>
          {t('banner.cancel')}
        </button>
      </>
    )
  } else if (confirm === 'overwrite') {
    conflictActions = (
      <>
        <button type="button" className={css.bannerButton} onClick={() => {
          setConfirm(null)
          void controller.overwriteConflict(tab.id)
        }} data-rich-confirm-overwrite>
          {t('banner.confirmOverwrite')}
        </button>
        <button type="button" className={css.bannerButton} onClick={() => { setConfirm(null) }}>
          {t('banner.cancel')}
        </button>
      </>
    )
  } else {
    conflictActions = (
      <>
        <button type="button" className={css.bannerButton} onClick={() => { setConfirm('reload') }}>
          {t('banner.reloadDiscard')}
        </button>
        <button type="button" className={css.bannerButton} onClick={copyDraft}>
          {copyLabel}
        </button>
        <button type="button" className={css.bannerButton} onClick={() => { setConfirm('overwrite') }}>
          {t('banner.overwrite')}
        </button>
      </>
    )
  }

  return (
    <div className={css.banners} data-rich-banner>
      {state.closeRequested ? (
        <div className={css.banner} role="alert" data-rich-banner-close>
          <span className={css.bannerText}>{t('banner.closeRequested')}</span>
          <span className={css.bannerActions}>{closeActions}</span>
        </div>
      ) : null}
      {failureMessage !== null ? (
        <div className={css.banner} role="alert" data-rich-banner-error>
          <span className={css.bannerText}>{failureMessage}</span>
          <span className={css.bannerActions}>
            {overrideSizeButton}
            <button type="button" className={css.bannerButton} onClick={copyDraft}>
              {copyLabel}
            </button>
          </span>
        </div>
      ) : null}
      {state.conflict !== null ? (
        <div className={css.banner} role="alert" data-rich-banner-conflict>
          <span className={css.bannerText}>{t('banner.conflict')}</span>
          <span className={css.bannerActions}>{conflictActions}</span>
        </div>
      ) : null}
    </div>
  )
}
