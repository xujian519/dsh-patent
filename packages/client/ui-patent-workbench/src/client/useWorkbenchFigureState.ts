/** Local figure-view selection, preview mode, and reading-panel state. */

import { useCallback, useState } from 'react'
import type { FigureCaseSnapshot } from '@deepseek-ai/dsh-patent-workbench/types'
import type { FigureMode } from './FigureViewer.tsx'
import type { NarrowPanel } from './WorkbenchSurface.tsx'
import type { FigureSelectionState } from './useWorkbenchData.ts'

type IssueSelectionState = {
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly issueIndex?: number | undefined
  readonly componentId?: string | undefined
}

/**
 * Manage issue/component selection and preview controls for the current immutable snapshot.
 * @param input - Current snapshot and figure-navigation actions.
 * @returns Current selection, preview settings, and reset handlers.
 */
export function useWorkbenchFigureState(input: {
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly selection: FigureSelectionState
}) {
  const { snapshot, selection } = input
  const [selectionState, setSelectionState] = useState<IssueSelectionState>({})
  const currentSelection = selectionState.snapshot === snapshot ? selectionState : undefined
  const selectedIssueIndex = currentSelection?.issueIndex
  const selectedComponentId = currentSelection?.componentId
  const [pdirExpanded, setPdirExpanded] = useState(true)
  const [mode, setMode] = useState<FigureMode>('original')
  const [zoom, setZoom] = useState(100)
  const [narrowPanel, setNarrowPanel] = useState<NarrowPanel>('figure')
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
  const resetForProject = useCallback(() => {
    setSelectionState({})
    setMode('original')
    setZoom(100)
    setNarrowPanel('figure')
  }, [])
  const handleSelectComponent = useCallback((componentId: string) => {
    if (snapshot === undefined) return
    const index = snapshot.issues.findIndex(issue => issue.location.componentId !== undefined
      && String(issue.location.componentId) === componentId)
    setSelectionState({ snapshot, issueIndex: index < 0 ? undefined : index, componentId })
  }, [snapshot])
  const handleTogglePdir = useCallback(() => { setPdirExpanded(value => !value) }, [])
  const handleSelectIssue = useCallback((index: number) => {
    const issue = snapshot?.issues[index]
    setSelectionState({
      snapshot,
      issueIndex: index,
      componentId: issue?.location.componentId === undefined ? undefined : String(issue.location.componentId),
    })
  }, [snapshot])
  return {
    selectedIssueIndex, selectedComponentId, pdirExpanded, mode, zoom, narrowPanel,
    setMode, setZoom, setNarrowPanel, handleSelectFigure, handleSelectAbstract,
    handleSelectComponent, handleTogglePdir, handleSelectIssue, resetForProject,
  }
}
