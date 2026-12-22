/**
 * Managed patent-writing conversation view.
 *
 * The view lists authorized cases, committed projects and documents, and PDF
 * materials through the injected read-only API. Selection and load ordering are
 * keyed by stable identities; all copy comes from the `patentWriting` locale
 * namespace.
 * @module @deepseek-ai/dsh-client-ui-patent-writing/client/WritingView
 */

import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {
  CasesSection,
  DocumentPanel,
  DocumentsSection,
  MaterialPanel,
  MaterialsSection,
  ProjectsSection,
} from './WritingPanels.tsx'
import {
  useWritingCase,
  useWritingDocument,
  useWritingDocuments,
  useWritingMaterial,
  useWritingMaterials,
  useWritingMatters,
  type WritingResourceSelection,
} from './useWritingData.ts'
import type { WritingApi } from './writing-model.ts'
import css from './WritingView.module.css'

/** Injected dependencies of the writing view. */
export type WritingViewInjected = {
  readonly api: WritingApi
}

/** Props of the writing conversation view; the slot runtime supplies locale and responsive seats. */
export type WritingViewProps = PropsLocale<'patentWriting'>
  & WritingViewInjected
  & {
    readonly useMediaQuery: (query: string) => boolean
  }

type NarrowPanel = 'navigation' | 'document' | 'material'

function sameSelection(
  current: WritingResourceSelection | undefined,
  next: WritingResourceSelection,
): boolean {
  return current?.resourceId === next.resourceId && current.revisionId === next.revisionId
}

/**
 * Render the read-only writing workbench with case, project, document, and material navigation.
 * @param props - Injected API, media-query seat, and locale translate function.
 * @returns The writing view.
 */
export function WritingView({ api, useMediaQuery, t }: WritingViewProps): ReactNode {
  const narrow = useMediaQuery('(max-width: 767px)')
  const [narrowPanel, setNarrowPanel] = useState<NarrowPanel>('navigation')
  const matters = useWritingMatters(api)
  const [selectedMatterId, setSelectedMatterId] = useState<string>()

  useEffect(() => {
    if (matters.value === undefined) return
    setSelectedMatterId(matters.value[0])
  }, [matters.value])

  const caseState = useWritingCase(api, selectedMatterId)
  const projects = caseState.value?.projects ?? []
  const [selectedProjectId, setSelectedProjectId] = useState<string>()

  useEffect(() => {
    const first = caseState.value?.projects[0]
    setSelectedProjectId(first === undefined ? undefined : String(first.projectId))
  }, [caseState.value])

  const documents = useWritingDocuments(api, selectedMatterId, selectedProjectId)
  const [selectedDocument, setSelectedDocument] = useState<WritingResourceSelection>()

  useEffect(() => {
    const first = documents.value?.[0]
    setSelectedDocument(first === undefined
      ? undefined
      : { resourceId: String(first.resourceId), revisionId: String(first.currentRevision) })
  }, [documents.value])

  const documentState = useWritingDocument(api, selectedMatterId, selectedDocument)
  const materials = useWritingMaterials(api, selectedMatterId)
  const [selectedMaterial, setSelectedMaterial] = useState<WritingResourceSelection>()

  useEffect(() => {
    setSelectedMaterial(undefined)
  }, [selectedMatterId])

  const materialState = useWritingMaterial(api, selectedMatterId, selectedMaterial)
  const selectMatter = useCallback((matterId: string) => {
    if (matterId === selectedMatterId) return
    setSelectedMatterId(matterId)
    setSelectedProjectId(undefined)
    setSelectedDocument(undefined)
    setSelectedMaterial(undefined)
  }, [selectedMatterId])
  const selectProject = useCallback((projectId: string) => {
    if (projectId === selectedProjectId) return
    setSelectedProjectId(projectId)
    setSelectedDocument(undefined)
  }, [selectedProjectId])
  const selectDocument = useCallback((selection: WritingResourceSelection) => {
    setSelectedDocument(current => sameSelection(current, selection) ? current : selection)
    setNarrowPanel('document')
  }, [])
  const selectMaterial = useCallback((selection: WritingResourceSelection) => {
    setSelectedMaterial(current => sameSelection(current, selection) ? current : selection)
    setNarrowPanel('material')
  }, [])

  const navigationPanel = (
    <section className={css.panel} aria-label={t('panel.navigation')}>
      <h2 className={css.panelTitle}>{t('panel.navigation')}</h2>
      <CasesSection
        matters={matters}
        selectedMatterId={selectedMatterId}
        onSelect={selectMatter}
        t={t}
      />
      <ProjectsSection
        caseState={caseState}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelect={selectProject}
        t={t}
      />
      <DocumentsSection
        documents={documents}
        selectedDocument={selectedDocument}
        onSelect={selectDocument}
        t={t}
      />
      <MaterialsSection
        materials={materials}
        selectedMaterial={selectedMaterial}
        onSelect={selectMaterial}
        t={t}
      />
    </section>
  )

  const panels = narrow ? (
    narrowPanel === 'navigation'
      ? navigationPanel
      : narrowPanel === 'document'
        ? <DocumentPanel selection={selectedDocument} state={documentState} t={t} />
        : <MaterialPanel selection={selectedMaterial} state={materialState} t={t} />
  ) : (
    <>
      {navigationPanel}
      <DocumentPanel selection={selectedDocument} state={documentState} t={t} />
      <MaterialPanel selection={selectedMaterial} state={materialState} t={t} />
    </>
  )

  return (
    <div className={css.root} data-testid="writing-view">
      {narrow ? (
        <div className={css.mobileNav} role="tablist" aria-label={t('view.writing')}>
          {(['navigation', 'document', 'material'] as const).map(panel => (
            <button
              key={panel}
              type="button"
              role="tab"
              aria-selected={narrowPanel === panel}
              className={narrowPanel === panel ? css.mobileTabActive : css.mobileTab}
              onClick={() => { setNarrowPanel(panel) }}
            >
              {t(panel === 'navigation' ? 'panel.navigation' : panel === 'document' ? 'panel.document' : 'panel.material')}
            </button>
          ))}
        </div>
      ) : null}
      <div className={narrow ? css.layoutNarrow : css.layout}>{panels}</div>
    </div>
  )
}
