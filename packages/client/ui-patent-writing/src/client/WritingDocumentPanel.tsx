/** Selected-document panel composing editing, analysis, history, export, and DOCX tools. */
import type { ReactNode } from 'react'
import type { AdoptedDocumentResult, WritingDocumentContent } from '@deepseek-ai/dsh-patent-writing/types'
import { WritingCompareSection } from './WritingCompareSection.tsx'
import { WritingDocumentEditor } from './WritingDocumentEditor.tsx'
import {
  WritingAnalysisSection,
  WritingDocxSection,
  WritingExportSection,
  WritingHistorySection,
  WritingNewDocumentForm,
} from './WritingDocumentTools.tsx'
import { ErrorNotice, LoadingSpinner, SuccessNotice } from './WritingStatus.tsx'
import { useWritingAnalysis, useWritingSnapshots, useWritingVersions, type WritingLoadState, type WritingResourceSelection } from './useWritingData.ts'
import { useWritingEditorSession } from './useWritingEditorSession.ts'
import type { WritingApi, WritingTranslate } from './writing-model.ts'
import css from './WritingView.module.css'

/** Props of the selected-document panel. */
export interface DocumentPanelProps {
  readonly api: WritingApi
  readonly matterId: string
  readonly selection: WritingResourceSelection | undefined
  readonly state: WritingLoadState<WritingDocumentContent>
  readonly newDocument: { readonly matterId: string; readonly projectId: string } | undefined
  readonly onCancelNew: () => void
  readonly onCommitted: (result: AdoptedDocumentResult) => void
  readonly commitNotice: AdoptedDocumentResult | undefined
  readonly onDismissNotice: () => void
  readonly t: WritingTranslate
}

/**
 * Render the selected document or the new-document candidate workflow.
 * @param props - Selection, load states, API, commit notice, and actions.
 * @returns Document panel.
 */
export function DocumentPanel({
  api, matterId, selection, state, newDocument, onCancelNew, onCommitted,
  commitNotice, onDismissNotice, t,
}: DocumentPanelProps): ReactNode {
  return (
    <section className={css.panel} aria-label={t('panel.document')}>
      <h2 className={css.panelTitle}>{t('panel.document')}</h2>
      {commitNotice === undefined ? null : (
        <SuccessNotice
          message={t('document.committedNotice', {
            path: commitNotice.relativePath,
            materializedPath: commitNotice.materializedRelativePath,
          })}
          onDismiss={onDismissNotice}
          t={t}
        />
      )}
      {newDocument !== undefined
        ? (
          <WritingNewDocumentForm
            api={api}
            matterId={newDocument.matterId}
            projectId={newDocument.projectId}
            onCommitted={onCommitted}
            onCancel={onCancelNew}
            t={t}
          />
        )
        : selection === undefined
          ? <p className={css.muted}>{t('document.selectHint')}</p>
          : (
            <>
              {state.loading ? <LoadingSpinner t={t} /> : null}
              {state.error === undefined ? null : <ErrorNotice error={state.error} retry={state.retry} t={t} />}
              {state.value === undefined ? null : (
                <LoadedDocument
                  api={api}
                  matterId={matterId}
                  document={state.value}
                  onCommitted={onCommitted}
                  t={t}
                />
              )}
            </>
          )}
    </section>
  )
}

/** Render the loaded document and every document-scoped tool section. */
function LoadedDocument({
  api, matterId, document, onCommitted, t,
}: {
  readonly api: WritingApi
  readonly matterId: string
  readonly document: WritingDocumentContent
  readonly onCommitted: (result: AdoptedDocumentResult) => void
  readonly t: WritingTranslate
}): ReactNode {
  const selection = { resourceId: String(document.resourceId), revisionId: String(document.revisionId) }
  const editor = useWritingEditorSession(api, matterId, document, onCommitted)
  const analysis = useWritingAnalysis(api, matterId, selection)
  const versions = useWritingVersions(api, matterId, selection)
  const snapshots = useWritingSnapshots(api, matterId, selection)
  return (
    <>
      <WritingDocumentEditor session={editor} document={document} t={t} />
      <WritingAnalysisSection
        analysis={analysis}
        onLocate={editor.locate}
        locateDisabled={editor.editing && editor.draftText !== document.content}
        t={t}
      />
      <WritingHistorySection
        api={api}
        matterId={matterId}
        resourceId={selection.resourceId}
        baseRevisionId={selection.revisionId}
        versions={versions}
        snapshots={snapshots}
        onCommitted={onCommitted}
        t={t}
      />
      <WritingCompareSection
        api={api}
        matterId={matterId}
        resourceId={selection.resourceId}
        versions={versions}
        t={t}
      />
      <WritingExportSection
        api={api}
        matterId={matterId}
        resourceId={selection.resourceId}
        revisionId={selection.revisionId}
        t={t}
      />
      <WritingDocxSection api={api} matterId={matterId} defaultResourceId={selection.resourceId} t={t} />
    </>
  )
}
