/**
 * Patent figure workbench conversation view.
 *
 * Selection and load ordering live in the data hooks; revision commands live in
 * the revision hook; this component binds one snapshot to its media digest,
 * highlights issue or component regions, and renders the three-column or narrow
 * single-panel surface with capability-gated edit controls.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/WorkbenchView
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { FigureCaseSnapshot, FigureIssue } from '@deepseek-ai/dsh-patent-workbench/types'
import type { FigureMode } from './FigureViewer.tsx'
import { WorkbenchSurface, type NarrowPanel } from './WorkbenchSurface.tsx'
import { useRevisionCommands } from './useRevisionCommands.ts'
import {
  useCaseList, useCaseSummary, useFigureSelection, useFigureSnapshot, useFigureVersions, useSpecParagraph,
} from './useWorkbenchData.ts'
import {
  componentDisplayLabel,
  componentHighlightBox,
  figureResourceKey,
  highlightBox,
  type WorkbenchApi,
  type WorkbenchTranslate,
} from './workbench-model.ts'

/** Injected dependencies of the workbench view. */
export type WorkbenchViewInjected = {
  readonly api: WorkbenchApi
}

/** Props of the workbench conversation view; the slot runtime supplies the locale and responsive seats. */
export type WorkbenchViewProps = PropsLocale<'patentWorkbench'>
  & WorkbenchViewInjected
  & {
    /** Page width media-query seat used to select the single-panel narrow layout. */
    readonly useMediaQuery: (query: string) => boolean
  }


/** Resolve the highlight rectangle for the selected issue or component. */
function resolveHighlight(
  snapshot: FigureCaseSnapshot | undefined,
  activeIssue: FigureIssue | undefined,
  selectedComponentId: string | undefined,
): ReturnType<typeof highlightBox> {
  if (snapshot === undefined) return undefined
  const geometry = snapshot.pdir.geometry
  if (activeIssue?.locatable === true && activeIssue.location.region !== undefined && geometry !== undefined) {
    return highlightBox(activeIssue.location.region, geometry)
  }
  if (activeIssue?.locatable === false) return undefined
  if (activeIssue?.location.componentId !== undefined) {
    return componentHighlightBox(snapshot, String(activeIssue.location.componentId))
  }
  if (selectedComponentId !== undefined) return componentHighlightBox(snapshot, selectedComponentId)
  return undefined
}

type IssueSelectionState = {
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly issueIndex?: number | undefined
  readonly componentId?: string | undefined
}

/**
 * Render the workbench with cases, PDIR tree, previews, checks, located issues, and restricted edits.
 * @param props - Injected API, media-query seat, and locale translate function.
 * @returns The workbench view.
 */
export function WorkbenchView({ api, useMediaQuery, t }: WorkbenchViewProps): ReactNode {
  const narrow = useMediaQuery('(max-width: 767px)')
  const [refreshKey, setRefreshKey] = useState(0)
  const caseList = useCaseList(api)
  const caseSummary = useCaseSummary(api, caseList.selectedCaseId, refreshKey)
  const selection = useFigureSelection(caseSummary.summary)
  const versions = useFigureVersions(api, caseList.selectedCaseId, selection.selectedFigureId, refreshKey)
  const figure = useFigureSnapshot(api, caseList.selectedCaseId, selection.selectedFigureId, selection.selectedArtifactRef, refreshKey)
  const [selectionState, setSelectionState] = useState<IssueSelectionState>({})
  const currentSelection = selectionState.snapshot === figure.snapshot ? selectionState : undefined
  const selectedIssueIndex = currentSelection?.issueIndex
  const selectedComponentId = currentSelection?.componentId
  const [pdirExpanded, setPdirExpanded] = useState(true)
  const [mode, setMode] = useState<FigureMode>('original')
  const [zoom, setZoom] = useState(100)
  const [narrowPanel, setNarrowPanel] = useState<NarrowPanel>('figure')
  const refresh = useCallback(() => { setRefreshKey(key => key + 1) }, [])
  const capabilities = caseSummary.summary?.capabilities ?? figure.snapshot?.capabilities ?? []
  const restrictedEditAvailable = capabilities.some(capability =>
    capability.name === 'restricted-edit' && capability.available)
  const revisions = useRevisionCommands({
    api,
    snapshot: figure.snapshot,
    selectionKey: figureResourceKey(caseList.selectedCaseId ?? '', selection.selectedFigureId ?? ''),
    restrictedEditAvailable,
    selectVersion: selection.selectVersion,
    onRefresh: refresh,
  })
  const compared = useFigureSnapshot(
    api,
    caseList.selectedCaseId,
    selection.selectedFigureId,
    revisions.comparedArtifactRef,
    refreshKey,
    true,
  )

  useEffect(() => {
    revisions.selectCompareVersion(undefined)
  }, [caseList.selectedCaseId, selection.selectedFigureId, revisions.selectCompareVersion])

  const activeIssue = figure.snapshot !== undefined && selectedIssueIndex !== undefined
    ? figure.snapshot.issues[selectedIssueIndex]
    : undefined
  const spec = useSpecParagraph(api, caseList.selectedCaseId, activeIssue?.location.specParagraph)

  const highlight = useMemo(
    () => resolveHighlight(figure.snapshot, activeIssue, selectedComponentId),
    [figure.snapshot, activeIssue, selectedComponentId],
  )

  const highlightedComponentId = activeIssue?.location.componentId === undefined
    ? selectedComponentId
    : String(activeIssue.location.componentId)
  const highlightedComponent = highlightedComponentId === undefined
    ? undefined
    : figure.snapshot?.pdir.semantic.document.components.find(component => String(component.id) === highlightedComponentId)
  const highlightLabel = highlightedComponent === undefined ? undefined : componentDisplayLabel(highlightedComponent)

  const handleSelectFigure = useCallback((figureId: string) => {
    selection.selectFigure(figureId)
    setMode('original')
    setZoom(100)
    setNarrowPanel('figure')
  }, [selection])

  const handleSelectAbstract = useCallback(() => {
    selection.selectAbstractFigure()
    setZoom(100)
  }, [selection])

  const handleSelectComponent = useCallback((componentId: string) => {
    const index = (figure.snapshot as FigureCaseSnapshot).issues.findIndex(issue => issue.location.componentId !== undefined
      && String(issue.location.componentId) === componentId)
    setSelectionState({ snapshot: figure.snapshot, issueIndex: index < 0 ? undefined : index, componentId })
  }, [figure.snapshot])

  const handleTogglePdir = useCallback(() => { setPdirExpanded(value => !value) }, [])

  const handleSelectIssue = useCallback((index: number) => {
    const issue = figure.snapshot?.issues[index]
    setSelectionState({
      snapshot: figure.snapshot,
      issueIndex: index,
      componentId: issue?.location.componentId === undefined ? undefined : String(issue.location.componentId),
    })
  }, [figure.snapshot])

  const snapshotError = caseSummary.error ?? figure.snapshotError
  const retryFigure = caseSummary.error === undefined ? figure.retry : caseSummary.retry
  return (
    <WorkbenchSurface
      narrow={narrow}
      narrowPanel={narrowPanel}
      onSelectNarrowPanel={setNarrowPanel}
      cases={caseList.cases}
      selectedCaseId={caseList.selectedCaseId}
      summary={caseSummary.summary}
      snapshot={figure.snapshot}
      selectedFigureId={selection.selectedFigureId}
      selectedComponentId={selectedComponentId}
      casesLoading={caseList.loading || caseSummary.loading}
      casesError={caseList.error ?? caseSummary.error}
      pdirExpanded={pdirExpanded}
      onTogglePdir={handleTogglePdir}
      onSelectCase={caseList.selectCase}
      onSelectFigure={handleSelectFigure}
      onSelectComponent={handleSelectComponent}
      onRetryCases={caseList.error === undefined ? caseSummary.retry : caseList.retry}
      snapshotLoading={figure.snapshotLoading || caseSummary.loading}
      snapshotError={snapshotError}
      media={figure.media}
      mediaLoading={figure.mediaLoading}
      mediaError={figure.mediaError}
      versions={versions}
      selectedArtifactRef={selection.selectedArtifactRef}
      onSelectVersion={selection.selectVersion}
      comparedArtifactRef={revisions.comparedArtifactRef}
      onSelectCompareVersion={revisions.selectCompareVersion}
      comparedSnapshot={compared.snapshot}
      comparedMedia={compared.media}
      comparedLoading={compared.snapshotLoading || compared.mediaLoading}
      comparedError={compared.snapshotError ?? compared.mediaError}
      mode={mode}
      onChangeMode={setMode}
      zoom={zoom}
      onChangeZoom={setZoom}
      highlight={highlight}
      highlightedComponentId={highlightedComponentId}
      highlightLabel={highlightLabel}
      activeIssue={activeIssue}
      onGoAbstract={handleSelectAbstract}
      onRetryFigure={retryFigure}
      selectedIssueIndex={selectedIssueIndex}
      onSelectIssue={handleSelectIssue}
      specParagraph={spec.paragraph}
      specParagraphLoading={spec.loading}
      editAvailable={restrictedEditAvailable && selection.selectedArtifactRef === undefined}
      editBusy={revisions.busy}
      editError={revisions.error}
      editFeedback={revisions.feedback}
      onApplyEdit={revisions.apply}
      onApproveRevision={revisions.approve}
      t={t}
    />
  )
}

/** Keep the translate type reachable for consumers of the view props. */
export type { WorkbenchTranslate }
