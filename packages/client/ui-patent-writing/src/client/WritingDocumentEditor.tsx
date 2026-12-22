/** Editable committed document surface with find, recovery, and candidate controls. */
import { useMemo, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import type { WritingDocumentContent } from '@deepseek-ai/dsh-patent-writing/types'
import { WritingCandidatePanel } from './WritingCandidatePanel.tsx'
import { ActionError } from './WritingStatus.tsx'
import type { WritingEditorSession } from './useWritingEditorSession.ts'
import { documentTypeKey, findTextMatches, type WritingTranslate } from './writing-model.ts'
import css from './WritingView.module.css'

/**
 * Render one committed document in read or edit mode with its pending candidate flow.
 * @param props - Editor session, committed document, and translator.
 * @returns Document editor section content.
 */
export function WritingDocumentEditor({
  session, document, t,
}: {
  readonly session: WritingEditorSession
  readonly document: WritingDocumentContent
  readonly t: WritingTranslate
}): ReactNode {
  const [renamePath, setRenamePath] = useState(document.relativePath)
  const recoveryDraft = session.recoveryDraft
  return (
    <article className={css.document}>
      <h3 className={css.sectionTitle}>{document.relativePath}</h3>
      <p className={css.muted}>
        {t('document.meta', {
          type: t(documentTypeKey(document.documentType)),
          revision: String(document.revisionId),
        })}
      </p>
      <WritingCandidatePanel flow={session.candidate} t={t} />
      {session.actionError === undefined ? null : <ActionError error={session.actionError} t={t} />}
      {session.recoveryError === undefined ? null : <ActionError error={session.recoveryError} t={t} />}
      {session.editing ? (
        <>
          {recoveryDraft === undefined ? null : (
            <div className={css.recoveryBox} role="status">
              <p className={css.errorText}>{t('document.recoveryFound')}</p>
              <div className={css.inlineButtons}>
                <button
                  type="button"
                  className={css.smallButton}
                  disabled={session.recoveryBusy}
                  onClick={() => { session.loadRecoveryDraft(recoveryDraft) }}
                >
                  {t('document.recoveryLoad')}
                </button>
                <button
                  type="button"
                  className={css.smallButton}
                  disabled={session.recoveryBusy}
                  onClick={() => { void session.discardRecoveryDraft() }}
                >
                  {t('document.recoveryDiscard')}
                </button>
              </div>
            </div>
          )}
          {session.recoveryBusy ? <p className={css.muted} role="status">{t('common.loading')}</p> : null}
          {session.recoverySave === 'saved' ? <p className={css.muted} role="status">{t('document.recoverySaved')}</p> : null}
          {session.recoverySave === 'ignored' ? <p className={css.muted} role="status">{t('document.recoveryIgnored')}</p> : null}
          <WritingFindBar
            draftText={session.draftText}
            textareaRef={session.textareaRef}
            disabled={session.recoveryBusy}
            t={t}
          />
          <textarea
            ref={session.textareaRef}
            className={css.editorArea}
            aria-label={t('document.editorLabel')}
            value={session.draftText}
            disabled={session.recoveryBusy}
            onChange={(event) => { session.updateDraftText(event.target.value) }}
          />
          <div className={css.inlineButtons}>
            <button
              type="button"
              className={css.smallButton}
              disabled={session.actionBusy || session.recoveryBusy}
              onClick={() => { void session.stageSave() }}
            >
              {t('document.saveCandidate')}
            </button>
            <button type="button" className={css.smallButton} onClick={session.cancelEditing}>
              {t('document.cancelEdit')}
            </button>
          </div>
          <div className={css.formRow}>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t('document.renameLabel')}</span>
              <input
                className={css.textInput}
                value={renamePath}
                disabled={session.recoveryBusy}
                placeholder={t('document.renamePlaceholder')}
                onChange={(event) => { setRenamePath(event.target.value) }}
              />
            </label>
            <button
              type="button"
              className={css.smallButton}
              disabled={session.actionBusy || session.recoveryBusy}
              onClick={() => { void session.stageRename(renamePath) }}
            >
              {t('document.renameCandidate')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className={css.inlineButtons}>
            <button type="button" className={css.smallButton} onClick={session.beginEditing}>
              {t('document.edit')}
            </button>
          </div>
          {document.content.trim().length === 0
            ? <p className={css.muted}>{t('document.empty')}</p>
            : <pre className={css.documentText}>{document.content}</pre>}
        </>
      )}
    </article>
  )
}

/** Render find controls that select literal matches in the mounted editor textarea. */
function WritingFindBar({
  draftText, textareaRef, disabled, t,
}: {
  readonly draftText: string
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>
  readonly disabled: boolean
  readonly t: WritingTranslate
}): ReactNode {
  const [findQuery, setFindQuery] = useState('')
  const [findIndex, setFindIndex] = useState(0)
  const matches = useMemo(() => findTextMatches(draftText, findQuery), [draftText, findQuery])
  const activeIndex = matches.length === 0 ? 0 : findIndex % matches.length
  const selectMatch = (index: number): void => {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- Match buttons are disabled when the list is empty.
    const match = matches[index]!
    // oxlint-disable-next-line typescript/no-non-null-assertion -- Editing mode always mounts the textarea.
    const area = textareaRef.current!
    area.focus()
    area.setSelectionRange(match.start, match.end)
    setFindIndex(index)
  }
  const changeQuery = (value: string): void => {
    setFindQuery(value)
    setFindIndex(0)
    if (value.length === 0) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- Editing mode always mounts the textarea.
      textareaRef.current!.setSelectionRange(0, 0)
      return
    }
    const first = findTextMatches(draftText, value)[0]
    if (first === undefined) return
    // oxlint-disable-next-line typescript/no-non-null-assertion -- Editing mode always mounts the textarea.
    textareaRef.current!.setSelectionRange(first.start, first.end)
  }
  return (
    <div className={css.findRow}>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('document.findLabel')}</span>
        <input
          type="search"
          className={css.textInput}
          value={findQuery}
          disabled={disabled}
          placeholder={t('document.findPlaceholder')}
          onChange={(event) => { changeQuery(event.target.value) }}
        />
      </label>
      <button
        type="button"
        className={css.smallButton}
        disabled={disabled || matches.length === 0}
        onClick={() => { selectMatch((activeIndex - 1 + matches.length) % matches.length) }}
      >
        {t('document.findPrevious')}
      </button>
      <button
        type="button"
        className={css.smallButton}
        disabled={disabled || matches.length === 0}
        onClick={() => { selectMatch((activeIndex + 1) % matches.length) }}
      >
        {t('document.findNext')}
      </button>
      {findQuery.length === 0 ? null : matches.length === 0
        ? <span className={css.muted}>{t('document.findNone')}</span>
        : (
          <span className={css.muted} role="status">
            {t('document.findMatches', { index: String(activeIndex + 1), total: String(matches.length) })}
          </span>
        )}
    </div>
  )
}
