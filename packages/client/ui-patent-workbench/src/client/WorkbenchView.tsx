/**
 * Read-only patent figure workbench conversation view.
 *
 * Selection and load ordering live in the data hooks; this component binds
 * one artifact snapshot to its media digest, highlights issue or component
 * regions, and renders the three-column or narrow single-panel surface. It
 * never calls a write command.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/WorkbenchView
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { FigureMode } from './FigureViewer.tsx'
import { WorkbenchSurface, type NarrowPanel } from './WorkbenchSurface.tsx'
import {
  useCaseList, useCaseSummary, useFigureSelection, useFigureSnapshot, useFigureVersions, useSpecParagraph,
} from './useWorkbenchData.ts'
import {
  componentDisplayLabel,
  componentHighlightBox,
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


/**
 * Render the read-only workbench with cases, PDIR tree, previews, checks, and located issues.
 * @param props - Injected API, media-query seat, and locale translate function.
 * @returns The workbench view.
 */
export function WorkbenchView({ api, useMediaQuery, t }: WorkbenchViewProps): ReactNode {
  const narrow = useMediaQuery('(max-width: 767px)')
  const caseList = useCaseList(api)
  const caseSummary = useCaseSummary(api, caseList.selectedCaseId)
  const selection = useFigureSelection(caseSummary.summary)
  const versions = useFigureVersions(api, caseList.selectedCaseId, selection.selectedFigureId)
  const figure = useFigureSnapshot(api, caseList.selectedCaseId, selection.selectedFigureId, selection.selectedArtifactRef)
  const [selectedIssueIndex, setSelectedIssueIndex] = useState<number>()
  const [selectedComponentId, setSelectedComponentId] = useState<string>()
  const [pdirExpanded, setPdirExpanded] = useState(true)
  const [mode, setMode] = useState<FigureMode>('original')
  const [zoom, setZoom] = useState(100)
  const [narrowPanel, setNarrowPanel] = useState<NarrowPanel>('figure')

  useEffect(() => {
    setSelectedIssueIndex(undefined)
    setSelectedComponentId(undefined)
  }, [figure.snapshot])

  const activeIssue = figure.snapshot !== undefined && selectedIssueIndex !== undefined
    ? figure.snapshot.issues[selectedIssueIndex]
    : undefined
  const spec = useSpecParagraph(api, caseList.selectedCaseId, activeIssue?.location.specParagraph)

  const highlight = useMemo(() => {
    if (figure.snapshot === undefined) return undefined
    const geometry = figure.snapshot.pdir.geometry
    if (activeIssue?.locatable === true && activeIssue.location.region !== undefined && geometry !== undefined) {
      return highlightBox(activeIssue.location.region, geometry)
    }
    if (activeIssue?.locatable === false) return undefined
    if (activeIssue?.location.componentId !== undefined) {
      return componentHighlightBox(figure.snapshot, String(activeIssue.location.componentId))
    }
    if (selectedComponentId !== undefined) return componentHighlightBox(figure.snapshot, selectedComponentId)
    return undefined
  }, [figure.snapshot, activeIssue, selectedComponentId])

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
    setSelectedComponentId(componentId)
    const index = figure.snapshot?.issues.findIndex(issue => issue.location.componentId !== undefined
      && String(issue.location.componentId) === componentId) ?? -1
    setSelectedIssueIndex(index < 0 ? undefined : index)
  }, [figure.snapshot])

  const handleTogglePdir = useCallback(() => { setPdirExpanded(value => !value) }, [])

  const handleSelectIssue = useCallback((index: number) => {
    setSelectedIssueIndex(index)
    const issue = figure.snapshot?.issues[index]
    setSelectedComponentId(issue?.location.componentId === undefined ? undefined : String(issue.location.componentId))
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
      t={t}
    />
  )
}

/** Keep the translate type reachable for consumers of the view props. */
export type { WorkbenchTranslate }
