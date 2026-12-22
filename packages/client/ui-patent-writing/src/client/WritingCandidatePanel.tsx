/** Pending staged-candidate review and confirmed adoption controls. */
import type { ReactNode } from 'react'
import { ActionError } from './WritingStatus.tsx'
import type { WritingCandidateFlow } from './useWritingCandidate.ts'
import { candidateKindKey, type WritingTranslate } from './writing-model.ts'
import css from './WritingView.module.css'

/**
 * Render one staged candidate with explicit confirmation before adoption.
 * @param props - Candidate flow state, translator, and section label.
 * @returns Candidate panel, or null when no candidate is pending.
 */
export function WritingCandidatePanel({
  flow, t,
}: {
  readonly flow: WritingCandidateFlow
  readonly t: WritingTranslate
}): ReactNode {
  const pending = flow.candidate
  if (pending === undefined) return null
  return (
    <div className={css.candidateBox}>
      <p className={css.sectionTitle}>{t('candidate.heading')}</p>
      <p className={css.muted}>{t(candidateKindKey(pending.kind))}</p>
      <p className={css.muted}>{t('candidate.id', { id: String(pending.result.candidateId) })}</p>
      {flow.error === undefined ? null : <ActionError error={flow.error} t={t} />}
      {flow.confirming ? (
        <div className={css.confirmBox} role="group" aria-label={t('candidate.adopt')}>
          <p className={css.muted}>{t('candidate.confirm')}</p>
          <div className={css.inlineButtons}>
            <button
              type="button"
              className={css.smallButton}
              disabled={flow.adopting}
              onClick={() => { void flow.adopt(pending) }}
            >
              {t('candidate.confirmAdopt')}
            </button>
            <button type="button" className={css.smallButton} disabled={flow.adopting} onClick={flow.cancelAdopt}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className={css.inlineButtons}>
          <button type="button" className={css.smallButton} onClick={flow.requestAdopt}>
            {t('candidate.adopt')}
          </button>
          <button type="button" className={css.smallButton} onClick={flow.dismiss}>
            {t('candidate.dismiss')}
          </button>
        </div>
      )}
      {flow.adopting ? <p className={css.muted} role="status">{t('candidate.adopting')}</p> : null}
    </div>
  )
}
