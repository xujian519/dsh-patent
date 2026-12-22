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
 * Render list-loading placeholders with one accessible status label.
 * @param props - Translate function.
 * @returns Skeleton rows.
 */
export function ListSkeleton({ t }: { readonly t: WritingTranslate }): ReactNode {
  return (
    <div className={css.skeletonList} role="status" aria-label={t('common.loading')} aria-busy="true">
      {[0, 1, 2].map(index => (
        <span key={index} className={css.skeletonItem} aria-hidden="true">
          <span className={css.skeletonBar} />
          <span className={`${css.skeletonBar} ${css.skeletonBarShort}`} />
        </span>
      ))}
    </div>
  )
}

/**
 * Render the centered spinner for a detail-panel load.
 * @param props - Translate function.
 * @returns Spinner status indicator.
 */
export function LoadingSpinner({ t }: { readonly t: WritingTranslate }): ReactNode {
  return (
    <div className={css.loadingCenter} role="status" aria-label={t('common.loading')} aria-busy="true">
      <span className={css.spinner} aria-hidden="true" />
    </div>
  )
}
