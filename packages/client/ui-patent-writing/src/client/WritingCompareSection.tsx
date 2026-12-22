/** Read-only exact-revision comparison over committed public versions. */
import { useState } from 'react'
import type { ReactNode } from 'react'
import type { WritingDocumentVersion } from '@deepseek-ai/dsh-patent-writing/types'
import { ErrorNotice, ListSkeleton } from './WritingStatus.tsx'
import { useWritingRevisionDocument, type WritingLoadState } from './useWritingData.ts'
import type { WritingApi, WritingTranslate } from './writing-model.ts'
import css from './WritingView.module.css'

/** Choose a still-present explicit revision, otherwise the computed fallback. */
function selectedRevision(
  versions: readonly WritingDocumentVersion[],
  choice: string | undefined,
  fallback: string,
): string {
  return choice !== undefined && versions.some(version => String(version.revisionId) === choice)
    ? choice
    : fallback
}

/**
 * Render two committed revisions side by side and report whether their text matches.
 * @param props - API, case/document identity, versions state, and translator.
 * @returns Comparison section.
 */
export function WritingCompareSection({
  api, matterId, resourceId, versions, t,
}: {
  readonly api: WritingApi
  readonly matterId: string
  readonly resourceId: string
  readonly versions: WritingLoadState<readonly WritingDocumentVersion[]>
  readonly t: WritingTranslate
}): ReactNode {
  const [leftChoice, setLeftChoice] = useState<string>()
  const [rightChoice, setRightChoice] = useState<string>()
  const list = versions.value
  if (list === undefined) return null
  const current = list.find(version => version.isCurrent) ?? list.at(-1)
  const defaultLeft = current === undefined ? '' : String(current.revisionId)
  const previous = list.filter(version => String(version.revisionId) !== defaultLeft).at(-1)
  const defaultRight = previous === undefined ? '' : String(previous.revisionId)
  const leftId = selectedRevision(list, leftChoice, defaultLeft)
  const rightId = selectedRevision(list, rightChoice, defaultRight)
  return (
    <div className={css.sectionBlock}>
      <h3 className={css.sectionTitle}>{t('compare.heading')}</h3>
      {list.length < 2
        ? <p className={css.muted}>{t('compare.noVersions')}</p>
        : null}
      {list.length >= 2 ? (
        <>
          <div className={css.formRow}>
            <RevisionSelect label={t('compare.left')} value={leftId} versions={list} onChange={setLeftChoice} t={t} />
            <RevisionSelect label={t('compare.right')} value={rightId} versions={list} onChange={setRightChoice} t={t} />
          </div>
          <RevisionPair api={api} matterId={matterId} resourceId={resourceId} leftId={leftId} rightId={rightId} t={t} />
        </>
      ) : null}
    </div>
  )
}

function RevisionSelect({
  label, value, versions, onChange, t,
}: {
  readonly label: string
  readonly value: string
  readonly versions: readonly WritingDocumentVersion[]
  readonly onChange: (revisionId: string) => void
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <label className={css.field}>
      <span className={css.fieldLabel}>{label}</span>
      <select className={css.selectInput} value={value} onChange={(event) => { onChange(event.target.value) }}>
        {versions.map(version => (
          <option key={String(version.revisionId)} value={String(version.revisionId)}>
            {String(version.revisionId)}{version.isCurrent ? ` · ${t('history.current')}` : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

function RevisionPair({
  api, matterId, resourceId, leftId, rightId, t,
}: {
  readonly api: WritingApi
  readonly matterId: string
  readonly resourceId: string
  readonly leftId: string
  readonly rightId: string
  readonly t: WritingTranslate
}): ReactNode {
  const left = useWritingRevisionDocument(api, matterId, resourceId, leftId)
  const right = useWritingRevisionDocument(api, matterId, resourceId, rightId)
  let comparison: string | undefined
  if (left.value !== undefined && right.value !== undefined) {
    comparison = left.value.content === right.value.content ? t('compare.same') : t('compare.different')
  }
  return (
    <>
      <div className={css.compareGrid}>
        <RevisionText label={t('compare.left')} state={left} t={t} />
        <RevisionText label={t('compare.right')} state={right} t={t} />
      </div>
      {comparison === undefined ? null : (
        <p className={css.muted} role="status">
          {comparison}
        </p>
      )}
    </>
  )
}

function RevisionText({
  label, state, t,
}: {
  readonly label: string
  readonly state: WritingLoadState<{ readonly content: string }>
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <div className={css.compareColumn}>
      <h4 className={css.subTitle}>{label}</h4>
      {state.loading ? <ListSkeleton t={t} /> : null}
      {state.error === undefined ? null : <ErrorNotice error={state.error} retry={state.retry} t={t} />}
      {state.value === undefined ? null : <pre className={css.compareText}>{state.value.content}</pre>}
    </div>
  )
}
