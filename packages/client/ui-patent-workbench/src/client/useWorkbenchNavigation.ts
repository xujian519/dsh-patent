/** Case, project, figure, and immutable-version navigation for the workbench view. */

import { useCallback, useState } from 'react'
import type { ProjectRef } from '@deepseek-ai/dsh-patent-workbench/types'
import {
  useCaseList,
  useCaseSummary,
  useFigureSelection,
  useFigureSnapshot,
  useFigureVersions,
  useProjectCatalog,
} from './useWorkbenchData.ts'
import { type WorkbenchApi } from './workbench-model.ts'
import { projectSelectionKey } from './project-workbench-model.ts'

/**
 * Load case and project catalogs, explicit project selection, figure lists, and the selected snapshot.
 * @param api - Injected workbench API.
 * @returns Navigation state, refresh counter, and selection actions.
 */
export function useWorkbenchNavigation(api: WorkbenchApi) {
  const [refreshKey, setRefreshKey] = useState(0)
  const caseList = useCaseList(api)
  const projectCatalog = useProjectCatalog(api)
  const [selectedProject, setSelectedProject] = useState<ProjectRef>()
  const activeCaseId = selectedProject?.matterId ?? caseList.selectedCaseId
  const caseSummary = useCaseSummary(api, activeCaseId, refreshKey, selectedProject)
  const selectionIdentity = selectedProject === undefined
    ? caseList.selectedCaseId
    : projectSelectionKey(selectedProject)
  const selection = useFigureSelection(caseSummary.summary, selectionIdentity)
  const versions = useFigureVersions(api, activeCaseId, selection.selectedFigureId, refreshKey, selectedProject)
  const figure = useFigureSnapshot(
    api,
    activeCaseId,
    selection.selectedFigureId,
    selection.selectedArtifactRef,
    refreshKey,
    false,
    selectedProject,
  )
  const refresh = useCallback(() => { setRefreshKey(key => key + 1) }, [])
  const selectCase = useCallback((caseId: string) => {
    setSelectedProject(undefined)
    caseList.selectCase(caseId)
  }, [caseList.selectCase])
  return {
    refreshKey,
    refresh,
    caseList,
    projectCatalog,
    selectedProject,
    selectProject: setSelectedProject,
    selectCase,
    activeCaseId,
    caseSummary,
    selection,
    versions,
    figure,
  }
}
