/** Left column: case list, figure list, and the PDIR-S tree. */
import type { ReactNode } from 'react'
import type { CaseSummary, FigureCaseSnapshot } from '@deepseek-ai/dsh-patent-workbench/types'
import {
  applicationLabelKey, errorCopyKey, type WorkbenchClientError, type WorkbenchTranslate,
} from './workbench-model.ts'
import { PdirTree } from './PdirTree.tsx'
import css from './WorkbenchView.module.css'

/** Props of the case/figure/PDIR column. */
export type CaseListProps = {
  readonly cases: readonly CaseSummary[]
  readonly selectedCaseId?: string | undefined
  readonly summary?: CaseSummary | undefined
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly selectedFigureId?: string | undefined
  readonly selectedComponentId?: string | undefined
  readonly loading: boolean
  readonly error?: WorkbenchClientError | undefined
  readonly pdirExpanded: boolean
  readonly onTogglePdir: () => void
  readonly onSelectCase: (caseId: string) => void
  readonly onSelectFigure: (figureId: string) => void
  readonly onSelectComponent: (componentId: string) => void
  readonly onRetry: () => void
  readonly t: WorkbenchTranslate
}

/** Locate the abstract-figure summary line without nested conditionals. */
function abstractSummaryText(summary: CaseSummary, t: WorkbenchTranslate): string {
  if (summary.abstractFigureNumber === undefined) return t('abstract.none')
  return t('abstract.assigned', { number: summary.abstractFigureNumber })
}

/**
 * Render the cases, figures, and PDIR tree panel.
 * @param props - Case, figure, tree, and callback inputs.
 * @returns The left column.
 */
export function CaseList({
  cases,
  selectedCaseId,
  summary,
  snapshot,
  selectedFigureId,
  selectedComponentId,
  loading,
  error,
  pdirExpanded,
  onTogglePdir,
  onSelectCase,
  onSelectFigure,
  onSelectComponent,
  onRetry,
  t,
}: CaseListProps): ReactNode {
  return (
    <div className={css.panel} data-testid="panel-cases">
      <h2 className={css.panelTitle}>{t('cases.heading')}</h2>
      {loading ? <p className={css.muted}>{t('common.loading')}</p> : null}
      {error !== undefined ? (
        <div className={css.errorBox} role="alert">
          <p className={css.errorText}>{t(errorCopyKey(error))}</p>
          <button type="button" className={css.smallButton} onClick={onRetry}>{t('common.retry')}</button>
        </div>
      ) : null}
      {!loading && error === undefined && cases.length === 0 ? (
        <p className={css.muted}>{t('cases.empty')}</p>
      ) : null}
      {cases.length > 0 ? (
        <ul className={css.itemList}>
          {cases.map(item => (
            <li key={String(item.caseId)}>
              <button
                type="button"
                className={selectedCaseId === String(item.caseId) ? css.itemSelected : css.item}
                onClick={() => { onSelectCase(String(item.caseId)) }}
                aria-pressed={selectedCaseId === String(item.caseId)}
                data-testid={`case-${String(item.caseId)}`}
              >
                <span className={css.itemTitle}>{item.title ?? String(item.caseId)}</span>
                <span className={css.itemMeta}>{t(applicationLabelKey(item.applicationType))}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {summary !== undefined && (
        <section className={css.section} aria-label={t('figures.heading')}>
          <h3 className={css.sectionTitle}>{t('figures.heading')}</h3>
          <p className={css.metaLine}>{abstractSummaryText(summary, t)}</p>
          {summary.currentVersions.length === 0 ? (
            <p className={css.muted}>{t('figures.empty')}</p>
          ) : (
            <ul className={css.itemList}>
              {summary.currentVersions.map((version) => {
                const isSelected = selectedFigureId === String(version.figureId)
                const isAbstract = summary.abstractFigureNumber === version.figureNumber
                return (
                  <li key={String(version.figureId)}>
                    <button
                      type="button"
                      className={isSelected ? css.itemSelected : css.item}
                      onClick={() => { onSelectFigure(String(version.figureId)) }}
                      aria-pressed={isSelected}
                      data-testid={`figure-${String(version.figureNumber)}`}
                    >
                      <span className={css.itemTitle}>{t('figure.label', { number: version.figureNumber })}</span>
                      {isAbstract ? <span className={css.badge}>{t('figure.abstractBadge')}</span> : null}
                      <span className={css.itemMeta}>{version.artifactDigest.slice(0, 10)}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          <PdirTree
            snapshot={snapshot}
            selectedComponentId={selectedComponentId}
            expanded={pdirExpanded}
            onToggle={onTogglePdir}
            onSelectComponent={onSelectComponent}
            t={t}
          />
        </section>
      )}
    </div>
  )
}
