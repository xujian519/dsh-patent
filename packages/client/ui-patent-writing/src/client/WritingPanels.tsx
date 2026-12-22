/** Navigation sections and document/material detail panels for the writing view. */
import type { ReactNode } from 'react'
import type {
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingMaterialContent,
  WritingMaterialListResult,
} from '@deepseek-ai/dsh-patent-writing/types'
import { ErrorNotice, LoadingLine } from './WritingStatus.tsx'
import type { WritingLoadState, WritingResourceSelection } from './useWritingData.ts'
import {
  documentTypeKey,
  type WritingTranslate,
} from './writing-model.ts'
import css from './WritingView.module.css'

function selectionOfDocument(document: WritingDocumentInfo): WritingResourceSelection {
  return {
    resourceId: String(document.resourceId),
    revisionId: String(document.currentRevision),
  }
}

function selectionOfMaterial(material: WritingMaterialListResult['materials'][number]): WritingResourceSelection {
  return {
    resourceId: String(material.resourceId),
    revisionId: String(material.revisionId),
  }
}

/** Render the authorized case list with loading, empty, and retry states. */
export function CasesSection({
  matters, selectedMatterId, onSelect, t,
}: {
  readonly matters: WritingLoadState<readonly string[]>
  readonly selectedMatterId: string | undefined
  readonly onSelect: (matterId: string) => void
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <div className={css.section}>
      <div className={css.sectionHeader}>
        <h3 className={css.sectionTitle}>{t('cases.heading')}</h3>
      </div>
      {matters.loading ? <LoadingLine t={t} /> : null}
      {matters.error !== undefined ? <ErrorNotice error={matters.error} retry={matters.retry} t={t} /> : null}
      {!matters.loading && matters.error === undefined && matters.value?.length === 0
        ? <p className={css.muted}>{t('cases.empty')}</p>
        : null}
      {matters.value !== undefined && matters.value.length > 0 ? (
        <ul className={css.itemList}>
          {matters.value.map(matterId => (
            <li key={matterId}>
              <button
                type="button"
                className={selectedMatterId === matterId ? css.itemSelected : css.item}
                aria-pressed={selectedMatterId === matterId}
                title={matterId}
                onClick={() => { onSelect(matterId) }}
              >
                <span className={css.itemTitle}>{matterId}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {matters.value?.length === 0 ? null : selectedMatterId === undefined && !matters.loading
        ? <p className={css.muted}>{t('cases.selectHint')}</p>
        : null}
    </div>
  )
}

/** Render committed projects for the selected case. */
export function ProjectsSection({
  caseState, projects, selectedProjectId, onSelect, t,
}: {
  readonly caseState: WritingLoadState<WritingCaseDetail>
  readonly projects: WritingCaseDetail['projects']
  readonly selectedProjectId: string | undefined
  readonly onSelect: (projectId: string) => void
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <div className={css.section}>
      <h3 className={css.sectionTitle}>{t('projects.heading')}</h3>
      {caseState.loading ? <LoadingLine t={t} /> : null}
      {caseState.error !== undefined ? <ErrorNotice error={caseState.error} retry={caseState.retry} t={t} /> : null}
      {!caseState.loading && caseState.error === undefined && caseState.value !== undefined && projects.length === 0
        ? <p className={css.muted}>{t('projects.empty')}</p>
        : null}
      {projects.length > 0 ? (
        <ul className={css.itemList}>
          {projects.map((project) => {
            const projectId = String(project.projectId)
            const label = project.title ?? projectId
            return (
              <li key={projectId}>
                <button
                  type="button"
                  className={selectedProjectId === projectId ? css.itemSelected : css.item}
                  aria-pressed={selectedProjectId === projectId}
                  title={projectId}
                  onClick={() => { onSelect(projectId) }}
                >
                  <span className={css.itemTitle}>{label}</span>
                  <span className={css.itemMeta}>{projectId}</span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}

/** Render committed documents for the selected project. */
export function DocumentsSection({
  documents, selectedDocument, onSelect, t,
}: {
  readonly documents: WritingLoadState<readonly WritingDocumentInfo[]>
  readonly selectedDocument: WritingResourceSelection | undefined
  readonly onSelect: (selection: WritingResourceSelection) => void
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <div className={css.section}>
      <h3 className={css.sectionTitle}>{t('documents.heading')}</h3>
      {documents.loading ? <LoadingLine t={t} /> : null}
      {documents.error !== undefined ? <ErrorNotice error={documents.error} retry={documents.retry} t={t} /> : null}
      {!documents.loading && documents.error === undefined && documents.value?.length === 0
        ? <p className={css.muted}>{t('documents.empty')}</p>
        : null}
      {documents.value !== undefined && documents.value.length > 0 ? (
        <ul className={css.itemList}>
          {documents.value.map((document) => {
            const selection = selectionOfDocument(document)
            const selected = selectedDocument?.resourceId === selection.resourceId
              && selectedDocument.revisionId === selection.revisionId
            return (
              <li key={selection.resourceId}>
                <button
                  type="button"
                  className={selected ? css.itemSelected : css.item}
                  aria-pressed={selected}
                  title={document.relativePath}
                  onClick={() => { onSelect(selection) }}
                >
                  <span className={css.itemTitle}>
                    {t(documentTypeKey(document.documentType))} · {document.relativePath}
                  </span>
                  <span className={css.itemMeta}>{t(documentTypeKey(document.documentType))}</span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}

/** Render bounded PDF materials for the selected case. */
export function MaterialsSection({
  materials, selectedMaterial, onSelect, t,
}: {
  readonly materials: WritingLoadState<WritingMaterialListResult>
  readonly selectedMaterial: WritingResourceSelection | undefined
  readonly onSelect: (selection: WritingResourceSelection) => void
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <div className={css.section}>
      <h3 className={css.sectionTitle}>{t('materials.heading')}</h3>
      {materials.loading ? <LoadingLine t={t} /> : null}
      {materials.error !== undefined ? <ErrorNotice error={materials.error} retry={materials.retry} t={t} /> : null}
      {!materials.loading && materials.error === undefined && materials.value?.materials.length === 0
        ? <p className={css.muted}>{t('materials.empty')}</p>
        : null}
      {materials.value !== undefined && materials.value.materials.length > 0 ? (
        <>
          <ul className={css.itemList}>
            {materials.value.materials.map((material) => {
              const selection = selectionOfMaterial(material)
              const selected = selectedMaterial?.resourceId === selection.resourceId
                && selectedMaterial.revisionId === selection.revisionId
              return (
                <li key={selection.resourceId}>
                  <button
                    type="button"
                    className={selected ? css.itemSelected : css.item}
                    aria-pressed={selected}
                    title={material.relativePath}
                    onClick={() => { onSelect(selection) }}
                  >
                    <span className={css.itemTitle}>{material.fileName}</span>
                    <span className={css.itemMeta}>{material.relativePath}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          {materials.value.truncated ? <p className={css.muted}>{t('materials.truncated')}</p> : null}
        </>
      ) : null}
    </div>
  )
}

/** Render the selected document's committed text. */
export function DocumentPanel({
  selection, state, t,
}: {
  readonly selection: WritingResourceSelection | undefined
  readonly state: WritingLoadState<WritingDocumentContent>
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <section className={css.panel} aria-label={t('panel.document')}>
      <h2 className={css.panelTitle}>{t('document.heading')}</h2>
      {selection === undefined ? <p className={css.muted}>{t('document.selectHint')}</p> : null}
      {state.loading ? <LoadingLine t={t} /> : null}
      {state.error !== undefined ? <ErrorNotice error={state.error} retry={state.retry} t={t} /> : null}
      {state.value !== undefined ? (
        <article className={css.document}>
          <h3 className={css.sectionTitle}>{state.value.relativePath}</h3>
          <p className={css.muted}>
            {t('document.meta', {
              type: t(documentTypeKey(state.value.documentType)),
              revision: String(state.value.revisionId),
            })}
          </p>
          {state.value.content.trim().length === 0
            ? <p className={css.muted}>{t('document.empty')}</p>
            : <pre className={css.documentText}>{state.value.content}</pre>}
        </article>
      ) : null}
    </section>
  )
}

/** Render the selected material metadata and read-only PDF preview. */
export function MaterialPanel({
  selection, state, narrow, t,
}: {
  readonly selection: WritingResourceSelection | undefined
  readonly state: WritingLoadState<WritingMaterialContent>
  readonly narrow: boolean
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <section className={css.panel} aria-label={t('panel.material')}>
      <h2 className={css.panelTitle}>{t('material.heading')}</h2>
      {selection === undefined ? <p className={css.muted}>{t('material.selectHint')}</p> : null}
      {!narrow && selection === undefined ? <p className={css.muted}>{t('materials.pick')}</p> : null}
      {state.loading ? <LoadingLine t={t} /> : null}
      {state.error !== undefined ? <ErrorNotice error={state.error} retry={state.retry} t={t} /> : null}
      {state.value !== undefined ? (
        <article className={css.document}>
          <h3 className={css.sectionTitle}>{state.value.fileName}</h3>
          <dl className={css.metadata}>
            <dt>{t('material.file')}</dt><dd>{state.value.fileName}</dd>
            <dt>{t('material.path')}</dt><dd>{state.value.relativePath}</dd>
            <dt>{t('material.type')}</dt><dd>{state.value.mediaType}</dd>
            <dt>{t('material.size')}</dt><dd>{t('material.bytes', { bytes: String(state.value.byteLength) })}</dd>
            <dt>{t('material.revision')}</dt><dd>{String(state.value.revisionId)}</dd>
          </dl>
          <p className={css.muted}>{t('materials.previewHint')}</p>
          <iframe
            className={css.pdfFrame}
            title={t('material.preview')}
            src={`data:application/pdf;base64,${state.value.dataBase64}`}
          />
        </article>
      ) : null}
    </section>
  )
}
