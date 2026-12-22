/** Navigation column composing case, project, document, and material sections. */
import type { ReactNode } from 'react'
import type {
  WritingCaseDetail,
  WritingDocumentInfo,
  WritingMaterialListResult,
} from '@deepseek-ai/dsh-patent-writing/types'
import {
  CasesSection,
  DocumentsSection,
  MaterialsSection,
  ProjectsSection,
} from './WritingPanels.tsx'
import type { WritingLoadState, WritingResourceSelection } from './useWritingData.ts'
import type { WritingTranslate } from './writing-model.ts'
import css from './WritingView.module.css'

/**
 * Render the navigation column for the writing workbench.
 * @param props - Loaded navigation states, selections, callbacks, and translator.
 * @returns Navigation panel.
 */
export function WritingNavigationPanel({
  matters, caseState, projects, selectedMatterId, selectedProjectId, documents, selectedDocument,
  materials, selectedMaterial, onSelectMatter, onSelectProject, onSelectDocument, onSelectMaterial,
  onNew, t,
}: {
  readonly matters: WritingLoadState<readonly string[]>
  readonly caseState: WritingLoadState<WritingCaseDetail>
  readonly projects: WritingCaseDetail['projects']
  readonly selectedMatterId: string | undefined
  readonly selectedProjectId: string | undefined
  readonly documents: WritingLoadState<readonly WritingDocumentInfo[]>
  readonly selectedDocument: WritingResourceSelection | undefined
  readonly materials: WritingLoadState<WritingMaterialListResult>
  readonly selectedMaterial: WritingResourceSelection | undefined
  readonly onSelectMatter: (matterId: string) => void
  readonly onSelectProject: (projectId: string) => void
  readonly onSelectDocument: (selection: WritingResourceSelection) => void
  readonly onSelectMaterial: (selection: WritingResourceSelection) => void
  readonly onNew: (() => void) | undefined
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <section className={css.panel} aria-label={t('panel.navigation')}>
      <h2 className={css.panelTitle}>{t('panel.navigation')}</h2>
      <CasesSection
        matters={matters}
        selectedMatterId={selectedMatterId}
        onSelect={onSelectMatter}
        t={t}
      />
      <ProjectsSection
        caseState={caseState}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelect={onSelectProject}
        t={t}
      />
      <DocumentsSection
        documents={documents}
        selectedDocument={selectedDocument}
        onSelect={onSelectDocument}
        onNew={onNew}
        t={t}
      />
      <MaterialsSection
        key={selectedMatterId ?? 'no-matter'}
        materials={materials}
        selectedMaterial={selectedMaterial}
        onSelect={onSelectMaterial}
        t={t}
      />
    </section>
  )
}
