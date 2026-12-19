/** Right-column restricted annotation editing: move, rename, delete, and re-approve. */
import type { ReactNode } from 'react'
import type { AnnotationPatchOp, FigureCaseSnapshot } from '@deepseek-ai/dsh-patent-workbench/types'
import { useMoveEditor, useRenameEditor } from './useEditEditors.ts'
import {
  editableAnnotations,
  isSnapshotAwaitingApproval,
  revisionErrorKey,
  type RevisionFeedback,
  type WorkbenchClientError,
  type WorkbenchTranslate,
} from './workbench-model.ts'
import css from './WorkbenchView.module.css'

/** Feedback copy helper without nested conditionals. */
function feedbackText(feedback: RevisionFeedback, t: WorkbenchTranslate): string {
  const digest = (feedback.artifactDigest ?? '').slice(0, 12)
  if (feedback.status === 'applied') return t('edit.feedbackApplied', { digest })
  return t('edit.feedbackAwaiting', { digest })
}

/** Props of the restricted edit panel. */
export type EditPanelProps = {
  readonly snapshot?: FigureCaseSnapshot | undefined
  readonly available: boolean
  readonly selectedComponentId?: string | undefined
  readonly busy: boolean
  readonly error?: WorkbenchClientError | undefined
  readonly feedback?: RevisionFeedback | undefined
  readonly onApply: (ops: readonly AnnotationPatchOp[]) => void
  readonly onApprove: () => void
  readonly t: WorkbenchTranslate
}

/** Moves numeral annotations or adjusts their leader anchors. */
function MoveSection({
  snapshot,
  selectedComponentId,
  busy,
  onApply,
  t,
}: {
  readonly snapshot: FigureCaseSnapshot
  readonly selectedComponentId: string | undefined
  readonly busy: boolean
  readonly onApply: (ops: readonly AnnotationPatchOp[]) => void
  readonly t: WorkbenchTranslate
}): ReactNode {
  const editor = useMoveEditor(snapshot, selectedComponentId, onApply)
  return (
    <fieldset className={css.editFieldset}>
      <legend className={css.subHeading}>{t('edit.moveHeading')}</legend>
      <label className={css.editField}>
        <span>{t('edit.annotationLabel')}</span>
        <select
          className={css.select}
          value={editor.activeAnnotationId ?? ''}
          data-testid="edit-annotation"
          onChange={(event) => { editor.setAnnotationId(event.target.value) }}
        >
          {editor.annotations.map(annotation => (
            <option key={String(annotation.id)} value={String(annotation.id)}>{annotation.label}</option>
          ))}
        </select>
      </label>
      <label className={css.editField}>
        <span>{t('edit.anchorLabel')}</span>
        <select
          className={css.select}
          value={editor.activeAnchorId ?? ''}
          disabled={editor.anchors.length === 0}
          data-testid="edit-anchor"
          onChange={(event) => { editor.setAnchorId(event.target.value) }}
        >
          {editor.anchors.map(anchor => (
            <option key={anchor.id} value={anchor.id}>{anchor.label}</option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className={css.smallButton}
        disabled={busy || editor.activeAnchorId === undefined}
        data-testid="edit-move-anchor"
        onClick={editor.moveAnchor}
      >
        {t('edit.moveToAnchor')}
      </button>
      <div className={css.editRow}>
        <label className={css.editField}>
          <span>{t('edit.xLabel')}</span>
          <input
            className={css.input}
            type="number"
            step="0.1"
            value={editor.positionX}
            data-testid="edit-x"
            onChange={(event) => { editor.setPositionX(event.target.value) }}
          />
        </label>
        <label className={css.editField}>
          <span>{t('edit.yLabel')}</span>
          <input
            className={css.input}
            type="number"
            step="0.1"
            value={editor.positionY}
            data-testid="edit-y"
            onChange={(event) => { editor.setPositionY(event.target.value) }}
          />
        </label>
        <button
          type="button"
          className={css.smallButton}
          disabled={busy || !editor.positionValid}
          data-testid="edit-move-position"
          onClick={editor.movePosition}
        >
          {t('edit.moveToPosition')}
        </button>
      </div>
      <button
        type="button"
        className={css.smallButton}
        disabled={busy}
        data-testid="edit-remove-group"
        onClick={editor.removeGroup}
      >
        {t('edit.removeGroup')}
      </button>
    </fieldset>
  )
}

/** Renames components and views within the restricted patch scope. */
function RenameSection({
  snapshot,
  selectedComponentId,
  busy,
  onApply,
  t,
}: {
  readonly snapshot: FigureCaseSnapshot
  readonly selectedComponentId: string | undefined
  readonly busy: boolean
  readonly onApply: (ops: readonly AnnotationPatchOp[]) => void
  readonly t: WorkbenchTranslate
}): ReactNode {
  const editor = useRenameEditor(snapshot, selectedComponentId, onApply)
  return (
    <fieldset className={css.editFieldset}>
      <legend className={css.subHeading}>{t('edit.renameHeading')}</legend>
      <label className={css.editField}>
        <span>{t('edit.componentLabel')}</span>
        <select
          className={css.select}
          value={editor.activeComponentId}
          data-testid="edit-component"
          onChange={(event) => { editor.setComponentId(event.target.value) }}
        >
          {editor.components.map(component => (
            <option key={String(component.id)} value={String(component.id)}>{component.name}</option>
          ))}
        </select>
      </label>
      <div className={css.editRow}>
        <label className={css.editField}>
          <span>{t('edit.componentNameLabel')}</span>
          <input
            className={css.input}
            value={editor.componentName}
            data-testid="edit-component-name"
            onChange={(event) => { editor.setComponentName(event.target.value) }}
          />
        </label>
        <button
          type="button"
          className={css.smallButton}
          disabled={busy || !editor.canRelabel}
          data-testid="edit-relabel"
          onClick={editor.relabel}
        >
          {t('edit.relabel')}
        </button>
      </div>
      <label className={css.editField}>
        <span>{t('edit.viewLabel')}</span>
        <select
          className={css.select}
          value={editor.activeViewId}
          data-testid="edit-view"
          onChange={(event) => { editor.setViewId(event.target.value) }}
        >
          {editor.views.map(view => (
            <option key={String(view.id)} value={String(view.id)}>{view.name ?? String(view.id)}</option>
          ))}
        </select>
      </label>
      <div className={css.editRow}>
        <label className={css.editField}>
          <span>{t('edit.viewNameLabel')}</span>
          <input
            className={css.input}
            value={editor.viewName}
            data-testid="edit-view-name"
            onChange={(event) => { editor.setViewName(event.target.value) }}
          />
        </label>
        <button
          type="button"
          className={css.smallButton}
          disabled={busy || !editor.canRenameView}
          data-testid="edit-view-rename"
          onClick={editor.renameView}
        >
          {t('edit.viewRename')}
        </button>
      </div>
    </fieldset>
  )
}

/**
 * Render the restricted edit controls and approval state for the selected snapshot.
 * @param props - Snapshot, capability, selection, command state, and callbacks.
 * @returns The edit section, or null when restricted editing is disabled.
 */
export function EditPanel({
  snapshot,
  available,
  selectedComponentId,
  busy,
  error,
  feedback,
  onApply,
  onApprove,
  t,
}: EditPanelProps): ReactNode {
  if (!available) return null
  if (snapshot === undefined) return null
  const geometryMissing = snapshot.pdir.geometry === undefined
  const noAnnotations = editableAnnotations(snapshot).length === 0
  const pending = isSnapshotAwaitingApproval(snapshot)
  let body: ReactNode
  if (geometryMissing) {
    body = <p className={css.notice} data-testid="edit-no-geometry">{t('edit.noGeometry')}</p>
  } else {
    body = (
      <>
        {noAnnotations
          ? <p className={css.notice} data-testid="edit-no-annotations">{t('edit.noAnnotations')}</p>
          : (
            <MoveSection
              snapshot={snapshot}
              selectedComponentId={selectedComponentId}
              busy={busy}
              onApply={onApply}
              t={t}
            />
          )}
        <RenameSection
          snapshot={snapshot}
          selectedComponentId={selectedComponentId}
          busy={busy}
          onApply={onApply}
          t={t}
        />
      </>
    )
  }
  return (
    <section aria-label={t('edit.heading')} data-testid="edit-panel">
      <h3 className={css.sectionTitle}>{t('edit.heading')}</h3>
      <p className={css.notice}>{t('edit.note')}</p>
      {error !== undefined && (
        <div className={css.errorBox} role="alert" data-testid="edit-error" data-code={error.code}>
          <p className={css.errorText}>{t(revisionErrorKey(error))}</p>
        </div>
      )}
      {feedback !== undefined && (
        <p className={css.noticeBox} data-testid="edit-feedback" data-status={feedback.status} role="status">
          {feedbackText(feedback, t)}
        </p>
      )}
      {pending ? (
        <div className={css.approvalBanner} data-testid="approval-pending" role="status">
          <p className={css.notice}>{t('edit.approvalPending')}</p>
          <button
            type="button"
            className={css.smallButton}
            disabled={busy}
            data-testid="approve-revision"
            onClick={onApprove}
          >
            {t('edit.approveButton')}
          </button>
        </div>
      ) : (
        <p className={css.approvedLine} data-testid="approval-current">{t('edit.approvalCurrent')}</p>
      )}
      {busy && <p className={css.muted}>{t('edit.working')}</p>}
      {body}
    </section>
  )
}
