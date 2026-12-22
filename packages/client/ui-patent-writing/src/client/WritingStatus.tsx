/** Shared loading and localized error notices for the writing view. */
import type { ReactNode } from 'react'
import { errorCopyKey, type WritingClientError, type WritingTranslate } from './writing-model.ts'
import css from './WritingView.module.css'

/**
 * Render one localized failure with a retry action.
 * @param props - Failure, retry callback, and translate function.
 * @returns In-place error notice.
 */
export function ErrorNotice({
  error, retry, t,
}: {
  readonly error: WritingClientError
  readonly retry: () => void
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <div className={css.errorBox} role="alert">
      <p className={css.errorText}>{t(errorCopyKey(error))}</p>
      <button type="button" className={css.smallButton} onClick={retry}>{t('common.retry')}</button>
    </div>
  )
}

/**
 * Render the localized loading line.
 * @param props - Translate function.
 * @returns Status line.
 */
export function LoadingLine({ t }: { readonly t: WritingTranslate }): ReactNode {
  return <p className={css.muted} role="status">{t('common.loading')}</p>
}
