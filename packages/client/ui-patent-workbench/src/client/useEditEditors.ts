/**
 * React form state for restricted annotation editing controls.
 *
 * The move editor selects one numeral annotation, its visible anchor, and a
 * millimetre position; the rename editor selects one component and one view.
 * Both return validated actions that emit the same hosted patch operations the
 * Host validates and applies through the annotation bridge and Solver.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/useEditEditors
 */

import { useEffect, useMemo, useState } from 'react'
import type { AnnotationPatchOp, FigureCaseSnapshot } from '@deepseek-ai/dsh-patent-workbench/types'
import {
  annotationPosition,
  editableAnchors,
  editableAnnotations,
  editableComponents,
  editableViews,
  type EditableAnchor,
  type EditableAnnotation,
  type WorkbenchComponent,
  type WorkbenchFigureView,
} from './workbench-model.ts'

/** State and actions for the numeral and leader editor. */
export type MoveEditorState = {
  readonly annotations: readonly EditableAnnotation[]
  readonly activeAnnotationId: string | undefined
  readonly setAnnotationId: (value: string) => void
  readonly anchors: readonly EditableAnchor[]
  readonly activeAnchorId: string | undefined
  readonly setAnchorId: (value: string) => void
  readonly positionX: string
  readonly setPositionX: (value: string) => void
  readonly positionY: string
  readonly setPositionY: (value: string) => void
  readonly positionValid: boolean
  readonly moveAnchor: () => void
  readonly movePosition: () => void
  readonly removeGroup: () => void
}

/**
 * Maintain the numeral selection, anchor selection, and millimetre position.
 * @param snapshot - Selected figure snapshot.
 * @param selectedComponentId - Currently selected tree or issue component.
 * @param onApply - Callback that submits patch operations to the Host.
 * @returns Move editor state and actions.
 */
export function useMoveEditor(
  snapshot: FigureCaseSnapshot | undefined,
  selectedComponentId: string | undefined,
  onApply: (ops: readonly AnnotationPatchOp[]) => void,
): MoveEditorState {
  const annotations = useMemo(() => snapshot === undefined ? [] : editableAnnotations(snapshot), [snapshot])
  const [annotationId, setAnnotationId] = useState<string>()
  useEffect(() => {
    if (annotations.length === 0) {
      setAnnotationId(undefined)
      return
    }
    const preferred = selectedComponentId === undefined
      ? undefined
      : annotations.find(annotation => String(annotation.componentId) === selectedComponentId)
    setAnnotationId((previous) => {
      const existing = previous === undefined ? undefined : annotations.find(annotation => String(annotation.id) === previous)
      if (preferred !== undefined && existing?.componentId !== preferred.componentId) return String(preferred.id)
      if (existing !== undefined) return String(existing.id)
      const target = (preferred ?? annotations[0]) as EditableAnnotation
      return String(target.id)
    })
  }, [annotations, selectedComponentId])
  const selectedAnnotation = annotations.find(annotation => String(annotation.id) === annotationId) ?? annotations[0]
  const activeAnnotationId = selectedAnnotation === undefined ? undefined : String(selectedAnnotation.id)
  const anchors = useMemo(
    () => snapshot === undefined || activeAnnotationId === undefined
      ? []
      : editableAnchors(snapshot, activeAnnotationId),
    [snapshot, activeAnnotationId],
  )
  const [anchorId, setAnchorId] = useState<string>()
  useEffect(() => {
    if (anchors.length === 0) {
      setAnchorId(undefined)
      return
    }
    setAnchorId(previous =>
      previous !== undefined && anchors.some(anchor => anchor.id === previous) ? previous : anchors[0]?.id)
  }, [anchors])
  const activeAnchorId = anchorId ?? anchors[0]?.id
  const position = useMemo(
    () => snapshot === undefined || activeAnnotationId === undefined
      ? undefined
      : annotationPosition(snapshot, activeAnnotationId),
    [snapshot, activeAnnotationId],
  )
  const [positionX, setPositionX] = useState('')
  const [positionY, setPositionY] = useState('')
  useEffect(() => {
    setPositionX(position === undefined ? '' : String(position.xMm))
    setPositionY(position === undefined ? '' : String(position.yMm))
  }, [position?.xMm, position?.yMm, activeAnnotationId])
  const numericX = Number(positionX)
  const numericY = Number(positionY)
  const positionValid = positionX.trim() !== '' && positionY.trim() !== ''
    && Number.isFinite(numericX) && Number.isFinite(numericY)
  function moveAnchor(): void {
    if (selectedAnnotation === undefined || activeAnchorId === undefined) return
    onApply([{
      op: 'move-annotation',
      annotationId: selectedAnnotation.id,
      to: { viewId: selectedAnnotation.viewId, anchorId: activeAnchorId },
    }])
  }
  function movePosition(): void {
    if (selectedAnnotation === undefined || !positionValid) return
    onApply([{
      op: 'move-annotation',
      annotationId: selectedAnnotation.id,
      to: { viewId: selectedAnnotation.viewId, positionHintMm: { xMm: numericX, yMm: numericY } },
    }])
  }
  function removeGroup(): void {
    if (selectedAnnotation === undefined) return
    onApply([{ op: 'remove-numeral', groupId: selectedAnnotation.groupId }])
  }
  return {
    annotations,
    activeAnnotationId,
    setAnnotationId,
    anchors,
    activeAnchorId,
    setAnchorId,
    positionX,
    setPositionX,
    positionY,
    setPositionY,
    positionValid,
    moveAnchor,
    movePosition,
    removeGroup,
  }
}

/** State and actions for the component and view rename editor. */
export type RenameEditorState = {
  readonly components: readonly WorkbenchComponent[]
  readonly activeComponentId: string
  readonly setComponentId: (value: string) => void
  readonly componentName: string
  readonly setComponentName: (value: string) => void
  readonly canRelabel: boolean
  readonly relabel: () => void
  readonly views: readonly WorkbenchFigureView[]
  readonly activeViewId: string
  readonly setViewId: (value: string) => void
  readonly viewName: string
  readonly setViewName: (value: string) => void
  readonly canRenameView: boolean
  readonly renameView: () => void
}

/**
 * Maintain the selected component and view names.
 * @param snapshot - Selected figure snapshot.
 * @param selectedComponentId - Currently selected tree or issue component.
 * @param onApply - Callback that submits patch operations to the Host.
 * @returns Rename editor state and actions.
 */
export function useRenameEditor(
  snapshot: FigureCaseSnapshot | undefined,
  selectedComponentId: string | undefined,
  onApply: (ops: readonly AnnotationPatchOp[]) => void,
): RenameEditorState {
  const components = useMemo(() => snapshot === undefined ? [] : editableComponents(snapshot), [snapshot])
  const [componentId, setComponentId] = useState<string>()
  useEffect(() => {
    if (components.length === 0) {
      setComponentId(undefined)
      return
    }
    const preferred = selectedComponentId === undefined
      ? undefined
      : components.find(component => String(component.id) === selectedComponentId)
    setComponentId((previous) => {
      if (preferred !== undefined && String(preferred.id) !== previous) return String(preferred.id)
      if (previous !== undefined && components.some(component => String(component.id) === previous)) return previous
      return String((components[0] as WorkbenchComponent).id)
    })
  }, [components, selectedComponentId])
  const activeComponentId = componentId ?? String(components[0]?.id ?? '')
  const selectedComponent = components.find(component => String(component.id) === activeComponentId) ?? components[0]
  const [componentName, setComponentName] = useState('')
  useEffect(() => {
    setComponentName(selectedComponent?.name ?? '')
  }, [activeComponentId, selectedComponent?.name])
  const views = useMemo(() => snapshot === undefined ? [] : editableViews(snapshot), [snapshot])
  const [viewId, setViewId] = useState<string>()
  useEffect(() => {
    if (views.length === 0) {
      setViewId(undefined)
      return
    }
    setViewId(previous =>
      previous !== undefined && views.some(view => String(view.id) === previous) ? previous : String((views[0] as WorkbenchFigureView).id))
  }, [views])
  const activeViewId = viewId ?? String(views[0]?.id ?? '')
  const selectedView = views.find(view => String(view.id) === activeViewId) ?? views[0]
  const [viewName, setViewName] = useState('')
  useEffect(() => {
    setViewName(selectedView?.name ?? '')
  }, [activeViewId, selectedView?.name])
  function relabel(): void {
    if (selectedComponent === undefined) return
    onApply([{ op: 'relabel', componentId: selectedComponent.id, name: componentName }])
  }
  function renameView(): void {
    if (selectedView === undefined) return
    onApply([{ op: 'set-view-name', viewId: selectedView.id, name: viewName }])
  }
  return {
    components,
    activeComponentId,
    setComponentId,
    componentName,
    setComponentName,
    canRelabel: selectedComponent !== undefined,
    relabel,
    views,
    activeViewId,
    setViewId,
    viewName,
    setViewName,
    canRenameView: selectedView !== undefined,
    renameView,
  }
}
