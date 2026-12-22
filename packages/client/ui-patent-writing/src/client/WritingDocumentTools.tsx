/** Analysis, history, export, DOCX extraction, and new-document tools for one writing case. */
import { useState } from 'react'
import type { ReactNode } from 'react'
import type {
  AdoptedDocumentResult,
  DocumentAnalysisResult,
  DocumentExportFormat,
  DocumentNumberIssue,
  DocumentType,
  ExportedDocumentResult,
  WritingDocumentSnapshotInfo,
  WritingDocumentVersion,
  WritingDocxContent,
} from '@deepseek-ai/dsh-patent-writing/types'
import { WritingCandidatePanel } from './WritingCandidatePanel.tsx'
import { ActionError, ErrorNotice, ListSkeleton } from './WritingStatus.tsx'
import { useWritingCandidate, useWritingOperation } from './useWritingCandidate.ts'
import type { WritingLoadState } from './useWritingData.ts'
import {
  EXPORT_FORMATS,
  documentSectionKindKey,
  documentTypeKey,
  exportFormatKey,
  type WritingApi,
  type WritingClientError,
} from './writing-model.ts'
import type { WritingTranslate } from './writing-model.ts'
import type { PatentWritingKey } from './locales.ts'
import css from './WritingView.module.css'

const ISSUE_KEYS: Readonly<Record<DocumentNumberIssue['kind'], PatentWritingKey>> = {
  duplicate: 'analysis.issue.duplicate',
  'out-of-order': 'analysis.issue.outOfOrder',
  gap: 'analysis.issue.gap',
  malformed: 'analysis.issue.malformed',
}

/**
 * Render deterministic sections, claims, and numbering findings with source location controls.
 * @param props - Analysis load state, locate callback, and translator.
 * @returns Analysis section.
 */
export function WritingAnalysisSection({
  analysis, onLocate, locateDisabled, t,
}: {
  readonly analysis: WritingLoadState<DocumentAnalysisResult>
  readonly onLocate: (start: number, end: number) => void
  readonly locateDisabled: boolean
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <div className={css.sectionBlock}>
      <h3 className={css.sectionTitle}>{t('analysis.heading')}</h3>
      {locateDisabled ? <p className={css.muted}>{t('analysis.staleDraftHint')}</p> : null}
      {analysis.loading ? <ListSkeleton t={t} /> : null}
      {analysis.error === undefined ? null : <ErrorNotice error={analysis.error} retry={analysis.retry} t={t} />}
      {analysis.value === undefined ? null : (
        <>
          <h4 className={css.subTitle}>{t('analysis.sections')}</h4>
          <ul className={css.linkList}>
            {analysis.value.sections.map(section => (
              <li key={`${section.kind}:${section.start}`}>
                <button
                  type="button"
                  className={css.item}
                  disabled={locateDisabled}
                  onClick={() => { onLocate(section.start, section.end) }}
                >
                  <span className={css.itemTitle}>
                    {t(documentSectionKindKey(section.kind))}{section.heading === undefined ? '' : ` · ${section.heading}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <h4 className={css.subTitle}>{t('analysis.claims')}</h4>
          {analysis.value.claims.length === 0
            ? <p className={css.muted}>{t('analysis.noClaims')}</p>
            : (
              <ul className={css.linkList}>
                {analysis.value.claims.map(claim => (
                  <li key={claim.number}>
                    <button
                      type="button"
                      className={css.item}
                      disabled={locateDisabled}
                      onClick={() => { onLocate(claim.start, claim.end) }}
                    >
                      <span className={css.itemTitle}>
                        {t('analysis.claimLine', {
                          number: String(claim.number),
                          type: t(claim.type === 'independent' ? 'analysis.claimIndependent' : 'analysis.claimDependent'),
                          references: claim.references.length === 0
                            ? t('analysis.claimRefsNone')
                            : claim.references.join(', '),
                        })}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          <h4 className={css.subTitle}>{t('analysis.issues')}</h4>
          {analysis.value.numberingIssues.length === 0
            ? <p className={css.muted}>{t('analysis.noIssues')}</p>
            : (
              <ul className={css.issueList}>
                {analysis.value.numberingIssues.map(issue => (
                  <li key={`${issue.kind}:${issue.offset}`} className={css.muted}>
                    {t('analysis.issueLine', {
                      target: t(issue.target === 'claim' ? 'analysis.targetClaim' : 'analysis.targetParagraph'),
                      issue: t(ISSUE_KEYS[issue.kind], { value: issue.value }),
                      offset: String(issue.offset),
                    })}
                  </li>
                ))}
              </ul>
            )}
        </>
      )}
    </div>
  )
}

/**
 * Render committed versions, named snapshots, and their candidate restore actions.
 * @param props - API, case/document identity, history states, commit callback, and translator.
 * @returns History section.
 */
export function WritingHistorySection({
  api, matterId, resourceId, baseRevisionId, versions, snapshots, onCommitted, t,
}: {
  readonly api: WritingApi
  readonly matterId: string
  readonly resourceId: string
  readonly baseRevisionId: string
  readonly versions: WritingLoadState<readonly WritingDocumentVersion[]>
  readonly snapshots: WritingLoadState<readonly WritingDocumentSnapshotInfo[]>
  readonly onCommitted: (result: AdoptedDocumentResult) => void
  readonly t: WritingTranslate
}): ReactNode {
  const flow = useWritingCandidate(api, matterId, onCommitted)
  const operation = useWritingOperation()
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<WritingClientError>()
  const [snapshotName, setSnapshotName] = useState('')
  const [snapshotCreated, setSnapshotCreated] = useState<string>()
  const runStage = async (key: string, call: (operationId: string) => ReturnType<WritingApi['restoreDocumentCandidate']>, kind: 'restore' | 'snapshot') => {
    setBusy(true)
    setActionError(undefined)
    const result = await call(operation.idFor(key))
    setBusy(false)
    if (!result.ok) {
      setActionError(result.error)
      return
    }
    operation.complete()
    flow.stage(kind, result.value)
  }
  const createSnapshot = async () => {
    setBusy(true)
    setActionError(undefined)
    setSnapshotCreated(undefined)
    const key = `snapshot:${resourceId}:${baseRevisionId}:${snapshotName}`
    const result = await api.createDocumentSnapshot(matterId, {
      operationId: operation.idFor(key),
      resourceId,
      revisionId: baseRevisionId,
      name: snapshotName,
    })
    setBusy(false)
    if (!result.ok) {
      setActionError(result.error)
      return
    }
    operation.complete()
    setSnapshotName('')
    setSnapshotCreated(result.value.snapshot.name)
    snapshots.retry()
  }
  return (
    <div className={css.sectionBlock}>
      <h3 className={css.sectionTitle}>{t('history.heading')}</h3>
      {actionError === undefined ? null : <ActionError error={actionError} t={t} />}
      <WritingCandidatePanel flow={flow} t={t} />
      <h4 className={css.subTitle}>{t('history.versions')}</h4>
      {versions.loading ? <ListSkeleton t={t} /> : null}
      {versions.error === undefined ? null : <ErrorNotice error={versions.error} retry={versions.retry} t={t} />}
      {versions.value !== undefined && versions.value.length === 0
        ? <p className={css.muted}>{t('history.noVersions')}</p>
        : null}
      {versions.value !== undefined && versions.value.length > 0 ? (
        <ul className={css.linkList}>
          {versions.value.map(version => (
            <li key={String(version.revisionId)} className={css.rowItem}>
              <span className={css.itemTitle}>{String(version.revisionId)}</span>
              <span className={css.itemMeta}>
                {version.createdAt} · {t('material.bytes', { bytes: String(version.byteLength) })}
              </span>
              {version.isCurrent
                ? <span className={css.badge}>{t('history.current')}</span>
                : (
                  <button
                    type="button"
                    className={css.smallButton}
                    disabled={busy}
                    onClick={() => { void runStage(
                      `restore:${resourceId}:${baseRevisionId}:${String(version.revisionId)}`,
                      operationId => api.restoreDocumentCandidate(matterId, {
                        operationId,
                        resourceId,
                        baseRevisionId,
                        sourceRevisionId: String(version.revisionId),
                      }),
                      'restore',
                    ) }}
                  >
                    {t('history.restoreVersion')}
                  </button>
                )}
            </li>
          ))}
        </ul>
      ) : null}
      <h4 className={css.subTitle}>{t('history.snapshots')}</h4>
      {renderSnapshotList({
        snapshots,
        busy,
        t,
        onRestore: (snapshot) => {
          void runStage(
            `snapshot-restore:${resourceId}:${baseRevisionId}:${String(snapshot.recordId)}`,
            operationId => api.restoreDocumentSnapshotCandidate(matterId, {
              operationId,
              resourceId,
              baseRevisionId,
              snapshotRecordId: String(snapshot.recordId),
            }),
            'snapshot',
          )
        },
      })}
      <div className={css.formRow}>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('history.snapshotName')}</span>
          <input
            className={css.textInput}
            value={snapshotName}
            onChange={(event) => { setSnapshotName(event.target.value) }}
          />
        </label>
        <button
          type="button"
          className={css.smallButton}
          disabled={busy || snapshotName.trim().length === 0}
          onClick={() => { void createSnapshot() }}
        >
          {t('history.createSnapshot')}
        </button>
      </div>
      {snapshotCreated === undefined
        ? null
        : <p className={css.muted} role="status">{t('history.snapshotCreated', { name: snapshotCreated })}</p>}
    </div>
  )
}

function renderSnapshotList({
  snapshots, busy, onRestore, t,
}: {
  readonly snapshots: WritingLoadState<readonly WritingDocumentSnapshotInfo[]>
  readonly busy: boolean
  readonly onRestore: (snapshot: WritingDocumentSnapshotInfo) => void
  readonly t: WritingTranslate
}): ReactNode {
  return (
    <>
      {snapshots.loading ? <ListSkeleton t={t} /> : null}
      {snapshots.error === undefined ? null : <ErrorNotice error={snapshots.error} retry={snapshots.retry} t={t} />}
      {snapshots.value !== undefined && snapshots.value.length === 0
        ? <p className={css.muted}>{t('history.noSnapshots')}</p>
        : null}
      {snapshots.value !== undefined && snapshots.value.length > 0 ? (
        <ul className={css.linkList}>
          {snapshots.value.map(snapshot => (
            <li key={String(snapshot.recordId)} className={css.rowItem}>
              <span className={css.itemTitle}>{snapshot.name}</span>
              <span className={css.itemMeta}>{snapshot.createdAt}</span>
              <button
                type="button"
                className={css.smallButton}
                disabled={busy}
                onClick={() => { onRestore(snapshot) }}
              >
                {t('history.restoreSnapshot')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  )
}

/**
 * Render one committed revision export form.
 * @param props - API, case/document identity, created document text, and translator.
 * @returns Export section.
 */
export function WritingExportSection({
  api, matterId, resourceId, revisionId, t,
}: {
  readonly api: WritingApi
  readonly matterId: string
  readonly resourceId: string
  readonly revisionId: string
  readonly t: WritingTranslate
}): ReactNode {
  const [format, setFormat] = useState<DocumentExportFormat>('txt')
  const [relativePath, setRelativePath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<WritingClientError>()
  const [result, setResult] = useState<ExportedDocumentResult>()
  const submit = async () => {
    setBusy(true)
    setError(undefined)
    setResult(undefined)
    const response = await api.exportDocument(matterId, {
      resourceId,
      revisionId,
      format,
      relativePath,
    })
    setBusy(false)
    if (!response.ok) {
      setError(response.error)
      return
    }
    setResult(response.value)
  }
  return (
    <div className={css.sectionBlock}>
      <h3 className={css.sectionTitle}>{t('export.heading')}</h3>
      {error === undefined ? null : <ActionError error={error} t={t} />}
      <div className={css.formRow}>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('export.format')}</span>
          <select
            className={css.selectInput}
            value={format}
            onChange={(event) => {
              setFormat(event.target.value as DocumentExportFormat)
              setError(undefined)
              setResult(undefined)
            }}
          >
            {EXPORT_FORMATS.map(item => <option key={item} value={item}>{t(exportFormatKey(item))}</option>)}
          </select>
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('export.path')}</span>
          <input
            className={css.textInput}
            value={relativePath}
            placeholder={t('export.pathPlaceholder')}
            onChange={(event) => {
              setRelativePath(event.target.value)
              setError(undefined)
              setResult(undefined)
            }}
          />
        </label>
        <button
          type="button"
          className={css.smallButton}
          disabled={busy || relativePath.trim().length === 0}
          onClick={() => { void submit() }}
        >
          {busy ? t('export.exporting') : t('export.action')}
        </button>
      </div>
      {result === undefined ? null : (
        <p className={css.muted} role="status">
          {t('export.success', { path: result.relativePath, bytes: String(result.byteLength) })}
        </p>
      )}
    </div>
  )
}

/**
 * Render committed DOCX text projection with recoverable extraction problems.
 * @param props - API, case identity, default resource id, and translator.
 * @returns DOCX extraction section.
 */
export function WritingDocxSection({
  api, matterId, defaultResourceId, t,
}: {
  readonly api: WritingApi
  readonly matterId: string
  readonly defaultResourceId: string
  readonly t: WritingTranslate
}): ReactNode {
  const [resourceId, setResourceId] = useState(defaultResourceId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<WritingClientError>()
  const [result, setResult] = useState<WritingDocxContent>()
  const extract = async () => {
    setBusy(true)
    setError(undefined)
    setResult(undefined)
    const response = await api.extractDocxDocument(
      matterId,
      resourceId.trim(),
      null,
    )
    setBusy(false)
    if (!response.ok) {
      setError(response.error)
      return
    }
    setResult(response.value)
  }
  return (
    <div className={css.sectionBlock}>
      <h3 className={css.sectionTitle}>{t('docx.heading')}</h3>
      {error === undefined ? null : <ActionError error={error} t={t} />}
      <div className={css.formRow}>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('docx.resourceId')}</span>
          <input
            className={css.textInput}
            value={resourceId}
            onChange={(event) => { setResourceId(event.target.value) }}
          />
        </label>
        <button
          type="button"
          className={css.smallButton}
          disabled={busy || resourceId.trim().length === 0}
          onClick={() => { void extract() }}
        >
          {busy ? t('docx.extracting') : t('docx.action')}
        </button>
      </div>
      {result === undefined ? null : (
        <div className={css.document}>
          <p className={css.muted}>{result.relativePath}</p>
          <h4 className={css.subTitle}>{t('docx.problems')}</h4>
          {result.problems.length === 0
            ? <p className={css.muted}>{t('docx.noProblems')}</p>
            : (
              <ul className={css.issueList}>
                {result.problems.map((problem, index) => (
                  <li key={`${problem.code}:${index}`} className={css.muted}>
                    {t('docx.problemLine', { code: problem.code, detail: problem.detail })}
                  </li>
                ))}
              </ul>
            )}
          <h4 className={css.subTitle}>{t('docx.text')}</h4>
          {result.text.trim().length === 0
            ? <p className={css.muted}>{t('docx.empty')}</p>
            : <pre className={css.documentText}>{result.text}</pre>}
        </div>
      )}
    </div>
  )
}

/**
 * Render the new-document candidate form and its adoption controls.
 * @param props - API, case/project identity, commit/cancel callbacks, and translator.
 * @returns New document workflow.
 */
export function WritingNewDocumentForm({
  api, matterId, projectId, onCommitted, onCancel, t,
}: {
  readonly api: WritingApi
  readonly matterId: string
  readonly projectId: string
  readonly onCommitted: (result: AdoptedDocumentResult) => void
  readonly onCancel: () => void
  readonly t: WritingTranslate
}): ReactNode {
  const flow = useWritingCandidate(api, matterId, onCommitted)
  const operation = useWritingOperation()
  const [relativePath, setRelativePath] = useState('')
  const [documentType, setDocumentType] = useState<DocumentType>('spec')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<WritingClientError>()
  const stage = async () => {
    setBusy(true)
    setError(undefined)
    const key = `create:${projectId}:${relativePath}:${documentType}:${content}`
    const response = await api.createDocumentCandidate(matterId, {
      operationId: operation.idFor(key),
      projectId,
      relativePath,
      documentType,
      content,
    })
    setBusy(false)
    if (!response.ok) {
      setError(response.error)
      return
    }
    operation.complete()
    flow.stage('create', response.value)
  }
  return (
    <div className={css.document}>
      <h3 className={css.sectionTitle}>{t('newDocument.heading')}</h3>
      {error === undefined ? null : <ActionError error={error} t={t} />}
      <WritingCandidatePanel flow={flow} t={t} />
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('newDocument.path')}</span>
        <input
          className={css.textInput}
          value={relativePath}
          placeholder={t('document.renamePlaceholder')}
          onChange={(event) => { setRelativePath(event.target.value) }}
        />
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('document.type')}</span>
        <select
          className={css.selectInput}
          value={documentType}
          onChange={(event) => { setDocumentType(event.target.value as DocumentType) }}
        >
          {(['claims', 'spec', 'response', 'other'] as const).map(type => (
            <option key={type} value={type}>{t(documentTypeKey(type))}</option>
          ))}
        </select>
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('newDocument.content')}</span>
        <textarea
          className={css.editorArea}
          value={content}
          onChange={(event) => { setContent(event.target.value) }}
        />
      </label>
      <div className={css.inlineButtons}>
        <button
          type="button"
          className={css.smallButton}
          disabled={busy || relativePath.trim().length === 0}
          onClick={() => { void stage() }}
        >
          {t('newDocument.stage')}
        </button>
        <button type="button" className={css.smallButton} onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  )
}
