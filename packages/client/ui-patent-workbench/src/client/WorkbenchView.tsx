/**
 * Patent figure workbench conversation view.
 *
 * Selection and load ordering live in the data hooks; revision commands live in
 * the revision hook; this component binds one snapshot to its media digest,
 * highlights issue or component regions, and renders the three-column or narrow
 * single-panel surface with capability-gated edit controls.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/WorkbenchView
 */

import { useCallback, useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { FigureCaseSnapshot, FigureIssue, ProjectRef } from '@deepseek-ai/dsh-patent-workbench/types'
import { WorkbenchSurface } from './WorkbenchSurface.tsx'
import { useRevisionCommands } from './useRevisionCommands.ts'
import { useFigureSnapshot, useSpecParagraph } from './useWorkbenchData.ts'
import { useWorkbenchFigureState } from './useWorkbenchFigureState.ts'
import { useWorkbenchNavigation } from './useWorkbenchNavigation.ts'
import {
  componentDisplayLabel,
  componentHighlightBox,
  figureResourceKey,
  highlightBox,
  type WorkbenchApi,
  type WorkbenchTranslate,
} from './workbench-model.ts'
import { projectFigureResourceKey } from './project-workbench-model.ts'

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

function resolveFigureHighlights(
  snapshot: FigureCaseSnapshot | undefined,
  activeIssue: FigureIssue | undefined,
  selectedComponentId: string | undefined,
): {
  readonly highlight?: ReturnType<typeof highlightBox>
  readonly highlightedComponentId?: string
  readonly highlightLabel?: string
} {
  const highlightedComponentId = activeIssue?.location.componentId === undefined
    ? selectedComponentId
    : String(activeIssue.location.componentId)
  const component = highlightedComponentId === undefined
    ? undefined
    : snapshot?.pdir.semantic.document.components.find(item => String(item.id) === highlightedComponentId)
  const highlight = resolveHighlight(snapshot, activeIssue, selectedComponentId)
  return {
    ...(highlight === undefined ? {} : { highlight }),
    ...(highlightedComponentId === undefined ? {} : { highlightedComponentId }),
    ...(component === undefined ? {} : { highlightLabel: componentDisplayLabel(component) }),
  }
}

/**
 * Render the workbench with cases, PDIR tree, previews, checks, located issues, and restricted edits.
 * @param props - Injected API, media-query seat, and locale translate function.
 * @returns The workbench view.
 */
export function WorkbenchView({ api, useMediaQuery, t }: WorkbenchViewProps): ReactNode {
  const narrow = useMediaQuery('(max-width: 767px)')
  const {
    refreshKey, refresh, caseList, projectCatalog, selectedProject, selectProject, selectCase,
    activeCaseId, caseSummary, selection, versions, figure,
  } = useWorkbenchNavigation(api)
  const {
    selectedIssueIndex, selectedComponentId, pdirExpanded, mode, zoom, narrowPanel,
    setMode, setZoom, setNarrowPanel, handleSelectFigure, handleSelectAbstract,
    handleSelectComponent, handleTogglePdir, handleSelectIssue, resetForProject,
  } = useWorkbenchFigureState({ snapshot: figure.snapshot, selection })
  const capabilities = caseSummary.summary?.capabilities ?? figure.snapshot?.capabilities ?? []
  const restrictedEditAvailable = capabilities.some(capability =>
    capability.name === 'restricted-edit' && capability.available)
  const revisions = useRevisionCommands({
    api,
    snapshot: figure.snapshot,
    selectionKey: selectedProject === undefined
      ? figureResourceKey(caseList.selectedCaseId ?? '', selection.selectedFigureId ?? '')
      : projectFigureResourceKey(selectedProject, selection.selectedFigureId ?? ''),
    restrictedEditAvailable,
    project: selectedProject,
    selectVersion: selection.selectVersion,
    onRefresh: refresh,
  })
  const compared = useFigureSnapshot(
    api,
    activeCaseId,
    selection.selectedFigureId,
    revisions.comparedArtifactRef,
    refreshKey,
    true,
    selectedProject,
  )

  useEffect(() => {
    revisions.selectCompareVersion(undefined)
  }, [caseList.selectedCaseId, selectedProject, selection.selectedFigureId, revisions.selectCompareVersion])

  const activeIssue = figure.snapshot !== undefined && selectedIssueIndex !== undefined
    ? figure.snapshot.issues[selectedIssueIndex]
    : undefined
  const spec = useSpecParagraph(api, activeCaseId, activeIssue?.location.specParagraph, selectedProject)

  const highlights = useMemo(
    () => resolveFigureHighlights(figure.snapshot, activeIssue, selectedComponentId),
    [figure.snapshot, activeIssue, selectedComponentId],
  )
  const { highlight, highlightedComponentId, highlightLabel } = highlights

  const handleSelectCase = useCallback((caseId: string) => {
    selectCase(caseId)
  }, [selectCase])
  const handleSelectProject = useCallback((project: ProjectRef) => {
    selectProject(project)
    resetForProject()
  }, [resetForProject, selectProject])

  const snapshotError = caseSummary.error ?? figure.snapshotError
  const retryFigure = caseSummary.error === undefined ? figure.retry : caseSummary.retry
  return (
    <WorkbenchSurface
      narrow={narrow}
      narrowPanel={narrowPanel}
      onSelectNarrowPanel={setNarrowPanel}
      cases={caseList.cases}
      selectedCaseId={activeCaseId}
      summary={caseSummary.summary}
      snapshot={figure.snapshot}
      selectedFigureId={selection.selectedFigureId}
      selectedComponentId={selectedComponentId}
      casesLoading={caseList.loading || caseSummary.loading}
      casesError={caseList.error ?? caseSummary.error}
      pdirExpanded={pdirExpanded}
      onTogglePdir={handleTogglePdir}
      onSelectCase={handleSelectCase}
      projectCatalog={projectCatalog.catalog}
      projectsLoading={projectCatalog.loading}
      projectsSettled={projectCatalog.settled}
      projectsError={projectCatalog.error}
      selectedProject={selectedProject}
      onSelectProject={handleSelectProject}
      onRetryProjects={projectCatalog.retry}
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
