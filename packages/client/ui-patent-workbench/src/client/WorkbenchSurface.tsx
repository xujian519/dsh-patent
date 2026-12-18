/** Presentational three-column/narrow-panel surface for the workbench view. */
import type { ReactNode } from 'react'
import type {
  AnnotationPatchOp,
  CaseSummary,
  FigureCaseSnapshot,
  FigureIssue,
} from '@deepseek-ai/dsh-patent-workbench/types'
import { CaseList } from './CaseList.tsx'
import { FigureViewer, type FigureMode } from './FigureViewer.tsx'
import { IssuePanel } from './IssuePanel.tsx'
import type { RevisionFeedback, WorkbenchTranslate } from './workbench-model.ts'
import css from './WorkbenchView.module.css'

/** Narrow-screen panel selection. */
export type NarrowPanel = 'cases' | 'figure' | 'issues'

/** Props of the workbench surface. */
export type WorkbenchSurfaceProps = {
  readonly narrow: boolean
  readonly narrowPanel: NarrowPanel
  readonly onSelectNarrowPanel: (panel: NarrowPanel) => void
  readonly cases: readonly CaseSummary[]
  readonly selectedCaseId?: string | undefined
  readonly summary?: CaseSummary | undefined
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly selectedFigureId?: string | undefined
  readonly selectedComponentId?: string | undefined
  readonly casesLoading: boolean
  readonly casesError?: import('./workbench-model.ts').WorkbenchClientError | undefined
  readonly pdirExpanded: boolean
  readonly onTogglePdir: () => void
  readonly onSelectCase: (caseId: string) => void
  readonly onSelectFigure: (figureId: string) => void
  readonly onSelectComponent: (componentId: string) => void
  readonly onRetryCases: () => void
  readonly snapshotLoading: boolean
  readonly snapshotError?: import('./workbench-model.ts').WorkbenchClientError | undefined
  readonly media?: import('@deepseek-ai/dsh-patent-workbench/types').WorkbenchFigureMediaPayload | undefined
  readonly mediaLoading: boolean
  readonly mediaError?: import('./workbench-model.ts').WorkbenchClientError | undefined
  readonly versions: readonly import('@deepseek-ai/dsh-patent-workbench/types').WorkbenchFigureVersion[]
  readonly selectedArtifactRef?: string | undefined
  readonly onSelectVersion: (artifactRef: string | undefined) => void
  readonly comparedArtifactRef?: string | undefined
  readonly onSelectCompareVersion: (artifactRef: string | undefined) => void
  readonly comparedSnapshot?: FigureCaseSnapshot | undefined
  readonly comparedMedia?: import('@deepseek-ai/dsh-patent-workbench/types').WorkbenchFigureMediaPayload | undefined
  readonly comparedLoading: boolean
  readonly comparedError?: import('./workbench-model.ts').WorkbenchClientError | undefined
  readonly mode: FigureMode
  readonly onChangeMode: (mode: FigureMode) => void
  readonly zoom: number
  readonly onChangeZoom: (zoom: number) => void
  readonly highlight?: import('./workbench-model.ts').HighlightBox | undefined
  readonly highlightedComponentId?: string | undefined
  readonly highlightLabel?: string | undefined
  readonly activeIssue?: FigureIssue | undefined
  readonly onGoAbstract: () => void
  readonly onRetryFigure: () => void
  readonly selectedIssueIndex?: number | undefined
  readonly onSelectIssue: (index: number) => void
  readonly specParagraph?: import('@deepseek-ai/dsh-patent-workbench/types').WorkbenchSpecificationParagraph | undefined
  readonly specParagraphLoading: boolean
  readonly editAvailable: boolean
  readonly editBusy: boolean
  readonly editError?: import('./workbench-model.ts').WorkbenchClientError | undefined
  readonly editFeedback?: RevisionFeedback | undefined
  readonly onApplyEdit: (ops: readonly AnnotationPatchOp[]) => void
  readonly onApproveRevision: () => void
  readonly t: WorkbenchTranslate
}

/**
 * Render the mobile tabs and the desktop/narrow panel layout.
 * @param props - View model and callback inputs.
 * @returns The workbench surface.
 */
export function WorkbenchSurface(props: WorkbenchSurfaceProps): ReactNode {
  const {
    narrow, narrowPanel, onSelectNarrowPanel, t,
  } = props
  const panels: readonly (readonly [NarrowPanel, string])[] = [
    ['cases', t('panel.cases')],
    ['figure', t('panel.figure')],
    ['issues', t('panel.issues')],
  ]
  const renderCases = !narrow || narrowPanel === 'cases'
  const renderFigure = !narrow || narrowPanel === 'figure'
  const renderIssues = !narrow || narrowPanel === 'issues'
  return (
    <div className={css.root} data-testid="workbench-root">
      {narrow ? (
        <div className={css.mobileNav} role="tablist" aria-label={t('view.workbench')}>
          {panels.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              className={narrowPanel === key ? css.mobileTabActive : css.mobileTab}
              aria-selected={narrowPanel === key}
              data-testid={`mobile-panel-${key}`}
              onClick={() => { onSelectNarrowPanel(key) }}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      <div className={narrow ? css.layoutNarrow : css.layout}>
        {renderCases ? (
          <CaseList
            cases={props.cases}
            selectedCaseId={props.selectedCaseId}
            summary={props.summary}
            snapshot={props.snapshot}
            selectedFigureId={props.selectedFigureId}
            selectedComponentId={props.selectedComponentId}
            loading={props.casesLoading}
            error={props.casesError}
            pdirExpanded={props.pdirExpanded}
            onTogglePdir={props.onTogglePdir}
            onSelectCase={props.onSelectCase}
            onSelectFigure={props.onSelectFigure}
            onSelectComponent={props.onSelectComponent}
            onRetry={props.onRetryCases}
            t={t}
          />
        ) : null}
        {renderFigure ? (
          <FigureViewer
            summary={props.summary}
            snapshot={props.snapshot}
            snapshotLoading={props.snapshotLoading}
            snapshotError={props.snapshotError}
            media={props.media}
            mediaLoading={props.mediaLoading}
            mediaError={props.mediaError}
            versions={props.versions}
            selectedArtifactRef={props.selectedArtifactRef}
            onSelectVersion={props.onSelectVersion}
            comparedArtifactRef={props.comparedArtifactRef}
            onSelectCompareVersion={props.onSelectCompareVersion}
            comparedSnapshot={props.comparedSnapshot}
            comparedMedia={props.comparedMedia}
            comparedLoading={props.comparedLoading}
            comparedError={props.comparedError}
            mode={props.mode}
            onChangeMode={props.onChangeMode}
            zoom={props.zoom}
            onChangeZoom={props.onChangeZoom}
            highlight={props.highlight}
            highlightedComponentId={props.highlightedComponentId}
            highlightLabel={props.highlightLabel}
            activeIssue={props.activeIssue}
            onGoAbstract={props.onGoAbstract}
            onRetry={props.onRetryFigure}
            t={t}
          />
        ) : null}
        {renderIssues ? (
          <IssuePanel
            summary={props.summary}
            snapshot={props.snapshot}
            snapshotLoading={props.snapshotLoading}
            snapshotError={props.snapshotError}
            selectedIssueIndex={props.selectedIssueIndex}
            activeIssue={props.activeIssue}
            onSelectIssue={props.onSelectIssue}
            specParagraph={props.specParagraph}
            specParagraphLoading={props.specParagraphLoading}
            selectedComponentId={props.selectedComponentId}
            editAvailable={props.editAvailable}
            editBusy={props.editBusy}
            editError={props.editError}
            editFeedback={props.editFeedback}
            onApplyEdit={props.onApplyEdit}
            onApproveRevision={props.onApproveRevision}
            onRetry={props.onRetryFigure}
            t={t}
          />
        ) : null}
      </div>
    </div>
  )
}
