/** Right column: four-state checks, located issues, specification text, and capabilities. */
import type { ReactNode } from 'react'
import type { PatentWorkbenchKey } from './locales.ts'
import type {
  AnnotationPatchOp,
  CaseSummary,
  FigureCaseSnapshot,
  FigureIssue,
  WorkbenchFigureChecks,
  WorkbenchSpecificationParagraph,
} from '@deepseek-ai/dsh-patent-workbench/types'
import { EditPanel } from './EditPanel.tsx'
import {
  CHECK_ROWS,
  capabilityLabelKey,
  capabilityReasonKey,
  componentDisplayLabel,
  errorCopyKey,
  statusLabelKey,
  type RevisionFeedback,
  type WorkbenchClientError,
  type WorkbenchTranslate,
} from './workbench-model.ts'
import css from './WorkbenchView.module.css'

/** Props of the checks and issues column. */
export type IssuePanelProps = {
  readonly summary?: CaseSummary | undefined
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly snapshotLoading: boolean
  readonly snapshotError?: WorkbenchClientError | undefined
  readonly selectedIssueIndex?: number | undefined
  readonly activeIssue?: FigureIssue | undefined
  readonly onSelectIssue: (index: number) => void
  readonly specParagraph?: WorkbenchSpecificationParagraph | undefined
  readonly specParagraphLoading: boolean
  readonly selectedComponentId?: string | undefined
  readonly editAvailable: boolean
  readonly editBusy: boolean
  readonly editError?: WorkbenchClientError | undefined
  readonly editFeedback?: RevisionFeedback | undefined
  readonly onApplyEdit: (ops: readonly AnnotationPatchOp[]) => void
  readonly onApproveRevision: () => void
  readonly onRetry: () => void
  readonly t: WorkbenchTranslate
}

/** Status badge class without nested conditionals. */
function statusClass(status: string): string {
  if (status === 'failed') return `${css.statusBadge} ${css.statusFailed}`
  if (status === 'passed') return `${css.statusBadge} ${css.statusPassed}`
  return `${css.statusBadge} ${css.statusNeutral}`
}

/** Render one check status row. */
function CheckRow({ name, label, checks, t }: {
  readonly name: keyof WorkbenchFigureChecks
  readonly label: PatentWorkbenchKey
  readonly checks?: WorkbenchFigureChecks | undefined
  readonly t: WorkbenchTranslate
}): ReactNode {
  const report = checks?.[name]
  const status = report?.status ?? 'not_assessed'
  return (
    <li className={css.checkRow} data-testid={`check-${name}`} data-status={status}>
      <span className={css.checkLabel}>{t(label)}</span>
      <span className={statusClass(status)}>{t(statusLabelKey(status))}</span>
      {report !== undefined && <span className={css.checkSummary}>{report.summary}</span>}
    </li>
  )
}

/** Render the checks list. */
function Checks({ checks, t }: { readonly checks: WorkbenchFigureChecks; readonly t: WorkbenchTranslate }): ReactNode {
  return (
    <ul className={css.checkList} data-testid="checks">
      {CHECK_ROWS.map(([name, label]) => (
        <CheckRow key={name} name={name} label={label} checks={checks} t={t} />
      ))}
    </ul>
  )
}

/** Render one selected issue's location, measurements, rule source, and specification excerpt. */
function IssueDetail({ snapshot, issue, specParagraph, specParagraphLoading, t }: {
  readonly snapshot: FigureCaseSnapshot
  readonly issue: FigureIssue
  readonly specParagraph?: WorkbenchSpecificationParagraph | undefined
  readonly specParagraphLoading: boolean
  readonly t: WorkbenchTranslate
}): ReactNode {
  const figure = snapshot.pdir.semantic.figures.find(candidate => candidate.id === snapshot.figureId)
  const component = issue.location.componentId === undefined
    ? undefined
    : snapshot.pdir.semantic.document.components.find(candidate => candidate.id === issue.location.componentId)
  const view = issue.location.viewId === undefined
    ? undefined
    : figure?.views.find(candidate => candidate.id === issue.location.viewId)
  const locationParts: string[] = [t('figure.label', { number: issue.location.figureNumber ?? snapshot.figureNumber })]
  if (view !== undefined) locationParts.push(t('issues.view', { name: view.name ?? String(view.id) }))
  if (component !== undefined) locationParts.push(t('issues.part', { name: componentDisplayLabel(component) }))
  const onlyFigure = issue.locatable && issue.location.region === undefined && component === undefined && view === undefined
  let ruleText: string | undefined
  if (issue.ruleSource !== undefined) {
    const ruleId = issue.ruleSource.ruleId ?? issue.check
    const rule = issue.ruleSource.citation === undefined ? ruleId : `${ruleId} ${issue.ruleSource.citation}`
    ruleText = t('issues.ruleSource', { rule, version: issue.ruleSource.version ?? '' })
  }
  let specNode: ReactNode = null
  if (issue.location.specParagraph !== undefined) {
    if (specParagraphLoading) {
      specNode = <p className={css.muted}>{t('common.loading')}</p>
    } else if (specParagraph?.found === true && specParagraph.text !== undefined) {
      specNode = (
        <div className={css.specBlock}>
          <span className={css.specRef} data-testid="spec-reference">[{specParagraph.paragraphRef}]</span>
          <blockquote className={css.specText} data-testid="spec-text">{specParagraph.text}</blockquote>
        </div>
      )
    } else {
      specNode = <p className={css.notice} data-testid="issue-spec-unavailable">{t('issues.specUnavailable')}</p>
    }
  }
  return (
    <article className={css.issueDetail} data-testid="issue-detail">
      <div className={css.detailHeader}>
        <span className={css.statusBadge}>{t(statusLabelKey(issue.status))}</span>
        <span className={css.checkSummary}>{issue.check}</span>
      </div>
      <p className={css.issueMessage}>{issue.message}</p>
      {issue.locatable && <p className={css.locationLine}>{locationParts.join(' · ')}</p>}
      {!issue.locatable && (
        <p className={css.notice} data-testid="issue-not-locatable">
          {t('issues.notLocatable', { reason: issue.locationProblem ?? '' })}
        </p>
      )}
      {onlyFigure && <p className={css.notice}>{t('issues.onlyFigure')}</p>}
      {issue.measured !== undefined && (
        <p className={css.detailMeta}>
          {t('issues.measured', { value: String(issue.measured.value), unit: issue.measured.unit ?? '' })}
        </p>
      )}
      {ruleText !== undefined && <p className={css.detailMeta}>{ruleText}</p>}
      {specNode}
    </article>
  )
}

/** Render the issue detail hint and issue list. */
function IssueSection({
  snapshot,
  selectedIssueIndex,
  activeIssue,
  onSelectIssue,
  specParagraph,
  specParagraphLoading,
  t,
}: Pick<IssuePanelProps, 'snapshot' | 'selectedIssueIndex' | 'activeIssue' | 'onSelectIssue'
  | 'specParagraph' | 'specParagraphLoading' | 't'> & { readonly snapshot: FigureCaseSnapshot }): ReactNode {
  const hintText = snapshot.issues.length === 0 ? t('issues.empty') : t('issues.selectHint')
  return (
    <section aria-label={t('issues.heading')}>
      <div className={css.sectionHeader}>
        <h3 className={css.sectionTitle}>{t('issues.heading')}</h3>
        <span className={css.metaLine}>{t('issues.count', { count: snapshot.issues.length })}</span>
      </div>
      {activeIssue !== undefined ? (
        <IssueDetail
          snapshot={snapshot}
          issue={activeIssue}
          specParagraph={specParagraph}
          specParagraphLoading={specParagraphLoading}
          t={t}
        />
      ) : (
        <p className={css.muted} data-testid="issue-detail-hint">{hintText}</p>
      )}
      <ul className={css.issueList} data-testid="issue-list">
        {snapshot.issues.map((issue, index) => (
          <li key={`${issue.check}-${issue.message}-${String(index)}`}>
            <button
              type="button"
              className={selectedIssueIndex === index ? css.issueRowSelected : css.issueRow}
              onClick={() => { onSelectIssue(index) }}
              aria-pressed={selectedIssueIndex === index}
              data-testid={`issue-${index}`}
              data-locatable={issue.locatable}
              data-status={issue.status}
            >
              <span className={css.issueBadge} data-severity={issue.severity}>{issue.check}</span>
              <span className={css.issueRowMessage}>{issue.message}</span>
              {!issue.locatable && (
                <span className={css.issueLocationProblem}>
                  {t('issues.notLocatable', { reason: issue.locationProblem ?? '' })}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Render capability rows with localized status and reason. */
function Capabilities({
  capabilities,
  t,
}: {
  readonly capabilities: readonly CaseSummary['capabilities'][number][]
  readonly t: WorkbenchTranslate
}): ReactNode {
  return (
    <section aria-label={t('capabilities.heading')} data-testid="capabilities">
      <h3 className={css.sectionTitle}>{t('capabilities.heading')}</h3>
      <ul className={css.capabilityList}>
        {capabilities.map((capability) => {
          const stateClass = capability.available ? css.statusPassed : css.statusNeutral
          const stateKey = capability.available ? 'capability.available' : 'capability.unavailable'
          return (
            <li key={capability.name} className={css.capabilityRow} data-capability={capability.name} data-available={capability.available}>
              <span className={css.capabilityLabel}>{t(capabilityLabelKey(capability.name))}</span>
              <span className={stateClass}>{t(stateKey)}</span>
              {!capability.available && (
                <span className={css.capabilityReason}>{t(capabilityReasonKey(capability.name))}</span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Render the checks, selected issue details, issue list, and capability rows. */
export function IssuePanel({
  summary,
  snapshot,
  snapshotLoading,
  snapshotError,
  selectedIssueIndex,
  activeIssue,
  onSelectIssue,
  specParagraph,
  specParagraphLoading,
  selectedComponentId,
  editAvailable,
  editBusy,
  editError,
  editFeedback,
  onApplyEdit,
  onApproveRevision,
  onRetry,
  t,
}: IssuePanelProps): ReactNode {
  const capabilities = summary?.capabilities ?? snapshot?.capabilities ?? []
  return (
    <div className={css.panel} data-testid="panel-issues">
      <section aria-label={t('checks.heading')}>
        <h2 className={css.panelTitle}>{t('checks.heading')}</h2>
        {snapshotLoading && <p className={css.muted}>{t('common.loading')}</p>}
        {snapshotError !== undefined && (
          <div className={css.errorBox} role="alert" data-testid="issues-error">
            <p className={css.errorText}>{t(errorCopyKey(snapshotError))}</p>
            <button type="button" className={css.smallButton} onClick={onRetry}>{t('common.retry')}</button>
          </div>
        )}
        {snapshot !== undefined && snapshotError === undefined && <Checks checks={snapshot.checks} t={t} />}
      </section>
      {snapshot !== undefined && snapshotError === undefined && (
        <IssueSection
          snapshot={snapshot}
          selectedIssueIndex={selectedIssueIndex}
          activeIssue={activeIssue}
          onSelectIssue={onSelectIssue}
          specParagraph={specParagraph}
          specParagraphLoading={specParagraphLoading}
          t={t}
        />
      )}
      {snapshot !== undefined && snapshotError === undefined && (
        <EditPanel
          snapshot={snapshot}
          available={editAvailable}
          selectedComponentId={selectedComponentId}
          busy={editBusy}
          error={editError}
          feedback={editFeedback}
          onApply={onApplyEdit}
          onApprove={onApproveRevision}
          t={t}
        />
      )}
      <Capabilities capabilities={capabilities} t={t} />
    </div>
  )
}
