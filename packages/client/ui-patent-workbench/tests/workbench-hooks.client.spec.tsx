// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AnnotationPatchOp,
  AnnotationPatchResult,
  CaseSummary,
  FigureCaseSnapshot,
  ProjectRef,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from '@deepseek-ai/dsh-patent-workbench/types'
import { useMoveEditor, useRenameEditor } from '../src/client/useEditEditors.ts'
import { useRevisionCommands } from '../src/client/useRevisionCommands.ts'
import { useWorkbenchFigureState } from '../src/client/useWorkbenchFigureState.ts'
import {
  useCaseList,
  useCaseSummary,
  useFigureSelection,
  useFigureSnapshot,
  useFigureVersions,
  useProjectCatalog,
  useSpecParagraph,
} from '../src/client/useWorkbenchData.ts'
import { type WorkbenchApi, type WorkbenchApiResult } from '../src/client/workbench-model.ts'
import { projectFigureResourceKey } from '../src/client/project-workbench-model.ts'
import {
  ANCHOR_1,
  ANNOTATION_GROUP_1,
  CASE_ID,
  COMPONENT_1,
  COMPONENT_2,
  FIGURE_ID,
  makeApi,
  makeEditableSnapshot,
  makeMedia,
  makeSnapshot,
  makeSummary,
  VIEW_ID,
} from './workbench-test-fixtures.client.ts'

afterEach(cleanup)

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

function cloneViews(snapshot: FigureCaseSnapshot): FigureCaseSnapshot {
  return {
    ...snapshot,
    pdir: {
      ...snapshot.pdir,
      semantic: {
        ...snapshot.pdir.semantic,
        figures: snapshot.pdir.semantic.figures.map(figure => ({ ...figure, views: [...figure.views] })),
      },
    },
  }
}

function snapshotWithNoAnchors(): FigureCaseSnapshot {
  const snapshot = makeEditableSnapshot()
  const geometry = snapshot.pdir.geometry!
  return {
    ...snapshot,
    pdir: { ...snapshot.pdir, geometry: { ...geometry, anchors: [] } },
  }
}

function snapshotWithTwoAnnotations(): FigureCaseSnapshot {
  const base = makeEditableSnapshot()
  const figure = base.pdir.semantic.figures[0]!
  return {
    ...base,
    pdir: {
      ...base.pdir,
      semantic: {
        ...base.pdir.semantic,
        figures: [{
          ...figure,
          annotations: [
            ...figure.annotations,
            {
              id: 'ann-2' as typeof figure.annotations[number]['id'],
              groupId: 'ann-group-2' as typeof figure.annotations[number]['groupId'],
              kind: 'numeral',
              target: { kind: 'component', viewId: VIEW_ID, componentId: COMPONENT_2 },
              text: '2',
              evidence: [],
            },
          ],
        }],
      },
    },
  }
}

describe('useMoveEditor and useRenameEditor', () => {
  it('handles no snapshot, empty annotations/anchors, and all selection transitions', async () => {
    const onApply = vi.fn()
    const { result, rerender } = renderHook(
      ({ snapshot, selected }: { snapshot?: FigureCaseSnapshot; selected?: string }) =>
        useMoveEditor(snapshot, selected, onApply),
      { initialProps: {} },
    )
    expect(result.current.annotations).toEqual([])
    expect(result.current.activeAnnotationId).toBeUndefined()
    expect(result.current.anchors).toEqual([])
    expect(result.current.activeAnchorId).toBeUndefined()
    expect(result.current.positionValid).toBe(false)
    result.current.moveAnchor()
    result.current.movePosition()
    result.current.removeGroup()
    expect(onApply).not.toHaveBeenCalled()

    const two = snapshotWithTwoAnnotations()
    rerender({ snapshot: two })
    await waitFor(() => { expect(result.current.activeAnnotationId).toBe('ann-1') })
    rerender({ snapshot: { ...two }, selected: String(COMPONENT_2) })
    await waitFor(() => { expect(result.current.activeAnnotationId).toBe('ann-2') })
    rerender({ snapshot: { ...two }, selected: String(COMPONENT_2) })
    await waitFor(() => { expect(result.current.activeAnnotationId).toBe('ann-2') })
    rerender({ snapshot: { ...two }, selected: String(COMPONENT_1) })
    await waitFor(() => { expect(result.current.activeAnnotationId).toBe('ann-1') })

    rerender({ snapshot: snapshotWithNoAnchors(), selected: String(COMPONENT_1) })
    await waitFor(() => { expect(result.current.activeAnchorId).toBeUndefined() })
    result.current.moveAnchor()

    const editable = makeEditableSnapshot()
    rerender({ snapshot: editable, selected: undefined })
    await waitFor(() => { expect(result.current.activeAnchorId).toBe(ANCHOR_1) })
    act(() => { result.current.setAnchorId('missing-anchor') })
    rerender({ snapshot: { ...editable }, selected: undefined })
    await waitFor(() => { expect(result.current.activeAnchorId).toBe(ANCHOR_1) })
    rerender({ snapshot: snapshotWithNoAnchors(), selected: undefined })
    await waitFor(() => { expect(result.current.activeAnchorId).toBeUndefined() })

    rerender({ snapshot: editable, selected: undefined })
    await waitFor(() => { expect(result.current.positionX).toBe('10') })
    expect(result.current.positionY).toBe('50')
    act(() => { result.current.setPositionX('') })
    expect(result.current.positionValid).toBe(false)
    result.current.movePosition()
    act(() => { result.current.setPositionX('not-a-number') })
    expect(result.current.positionValid).toBe(false)
    act(() => {
      result.current.setPositionX('12')
      result.current.setPositionY('34')
    })
    expect(result.current.positionValid).toBe(true)
    act(() => { result.current.movePosition() })
    expect(onApply).toHaveBeenCalledWith([{
      op: 'move-annotation',
      annotationId: result.current.activeAnnotationId,
      to: { viewId: VIEW_ID, positionHintMm: { xMm: 12, yMm: 34 } },
    }])
    onApply.mockClear()
    act(() => { result.current.moveAnchor() })
    expect(onApply).toHaveBeenCalledWith([{
      op: 'move-annotation',
      annotationId: result.current.activeAnnotationId,
      to: { viewId: VIEW_ID, anchorId: ANCHOR_1 },
    }])
    onApply.mockClear()
    act(() => { result.current.removeGroup() })
    expect(onApply).toHaveBeenCalledWith([{ op: 'remove-numeral', groupId: ANNOTATION_GROUP_1 }])
  })

  it('handles rename editor with no snapshot, selections, and missing views', async () => {
    const onApply = vi.fn()
    const { result, rerender } = renderHook(
      ({ snapshot, selected }: { snapshot?: FigureCaseSnapshot; selected?: string }) =>
        useRenameEditor(snapshot, selected, onApply),
      { initialProps: {} },
    )
    expect(result.current.components).toEqual([])
    expect(result.current.activeComponentId).toBe('')
    expect(result.current.componentName).toBe('')
    expect(result.current.canRelabel).toBe(false)
    expect(result.current.views).toEqual([])
    expect(result.current.activeViewId).toBe('')
    expect(result.current.canRenameView).toBe(false)
    result.current.relabel()
    result.current.renameView()
    expect(onApply).not.toHaveBeenCalled()

    const editable = makeEditableSnapshot()
    rerender({ snapshot: editable, selected: String(COMPONENT_2) })
    await waitFor(() => { expect(result.current.activeComponentId).toBe(String(COMPONENT_2)) })
    expect(result.current.componentName).toBe('弹簧')
    rerender({ snapshot: { ...editable }, selected: String(COMPONENT_2) })
    await waitFor(() => { expect(result.current.activeComponentId).toBe(String(COMPONENT_2)) })
    rerender({ snapshot: { ...editable }, selected: undefined })
    await waitFor(() => { expect(result.current.activeComponentId).toBe(String(COMPONENT_2)) })
    act(() => { result.current.setComponentId('missing-component') })
    rerender({ snapshot: { ...editable }, selected: undefined })
    await waitFor(() => { expect(result.current.activeComponentId).toBe(String(COMPONENT_1)) })
    act(() => { result.current.setComponentName('外壳') })
    act(() => { result.current.relabel() })
    expect(onApply).toHaveBeenCalledWith([{ op: 'relabel', componentId: COMPONENT_1, name: '外壳' }])

    rerender({ snapshot: cloneViews(editable), selected: undefined })
    await waitFor(() => { expect(result.current.activeViewId).toBe(String(VIEW_ID)) })
    act(() => { result.current.setViewId('missing-view') })
    rerender({ snapshot: cloneViews(editable), selected: undefined })
    await waitFor(() => { expect(result.current.activeViewId).toBe(String(VIEW_ID)) })
    act(() => { result.current.setViewName('整体外观图') })
    act(() => { result.current.renameView() })
    expect(onApply).toHaveBeenCalledWith([{ op: 'set-view-name', viewId: VIEW_ID, name: '整体外观图' }])

    const noViews: FigureCaseSnapshot = {
      ...editable,
      pdir: {
        ...editable.pdir,
        semantic: {
          ...editable.pdir.semantic,
          figures: editable.pdir.semantic.figures.map(figure => ({ ...figure, views: [] })),
        },
      },
    }
    rerender({ snapshot: noViews, selected: undefined })
    await waitFor(() => { expect(result.current.canRenameView).toBe(false) })
    act(() => { result.current.setViewId('x') })
    rerender({ snapshot: cloneViews(noViews), selected: undefined })
    await waitFor(() => { expect(result.current.activeViewId).toBe('') })
    result.current.renameView()

    const noComponents: FigureCaseSnapshot = {
      ...editable,
      pdir: {
        ...editable.pdir,
        semantic: {
          ...editable.pdir.semantic,
          figures: editable.pdir.semantic.figures.map(figure => ({ ...figure, components: [] })),
        },
      },
    }
    rerender({ snapshot: noComponents, selected: undefined })
    await waitFor(() => { expect(result.current.canRelabel).toBe(false) })
    expect(result.current.componentName).toBe('')
    result.current.relabel()
  })
})

function patchResult(overrides: Partial<AnnotationPatchResult> = {}): AnnotationPatchResult {
  return { version: 2, requestId: 'r', status: 'awaiting-approval', ...overrides }
}

describe('useRevisionCommands', () => {
  it('sends project-bound patch and approval requests through project Remote methods', async () => {
    const snapshot = makeEditableSnapshot()
    const project: ProjectRef = {
      matterId: `matter_${'a'.repeat(32)}` as ProjectRef['matterId'],
      projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'],
    }
    const applyProject = vi.fn<WorkbenchApi['applyProjectAnnotationPatch']>(async () => ({
      ok: true,
      value: {
        version: 2,
        requestId: 'project-patch',
        projectId: project.projectId,
        status: 'awaiting-approval',
        artifactDigest: 'e'.repeat(64),
      },
    }))
    const approveProject = vi.fn<WorkbenchApi['approveProjectRevision']>(async () => ({
      ok: true,
      value: {
        version: 2,
        requestId: 'project-approve',
        projectId: project.projectId,
        status: 'applied',
        artifactDigest: 'f'.repeat(64),
      },
    }))
    const api = makeApi({ overrides: { applyProjectAnnotationPatch: applyProject, approveProjectRevision: approveProject } })
    const selectVersion = vi.fn()
    const onRefresh = vi.fn()
    const { result, unmount } = renderHook(() => useRevisionCommands({
      api,
      snapshot,
      selectionKey: projectFigureResourceKey(project, String(snapshot.figureId)),
      restrictedEditAvailable: true,
      project,
      selectVersion,
      onRefresh,
    }))
    act(() => { result.current.apply([]) })
    await waitFor(() => { expect(result.current.feedback?.artifactDigest).toBe('e'.repeat(64)) })
    expect(applyProject).toHaveBeenCalledWith(expect.objectContaining({
      project,
      figureId: snapshot.figureId,
      artifactRef: snapshot.artifactRef,
    }), expect.any(AbortSignal))
    expect(applyProject.mock.calls[0]?.[0]).not.toHaveProperty('caseId')
    expect(api.applyAnnotationPatch).not.toHaveBeenCalled()
    expect(onRefresh).toHaveBeenCalledTimes(1)

    act(() => { result.current.approve() })
    await waitFor(() => { expect(result.current.feedback?.artifactDigest).toBe('f'.repeat(64)) })
    expect(approveProject).toHaveBeenCalledWith(expect.objectContaining({
      project,
      figureId: snapshot.figureId,
      semanticDigest: snapshot.pdir.semanticDigest,
    }), expect.any(AbortSignal))
    expect(approveProject.mock.calls[0]?.[0]).not.toHaveProperty('caseId')
    expect(api.approveRevision).not.toHaveBeenCalled()
    unmount()
  })

  it('ignores command results that settle after unmount aborts the controller', async () => {
    const snapshot = makeEditableSnapshot()
    const applyPending = deferred<WorkbenchApiResult<AnnotationPatchResult>>()
    const applyApi = makeApi({ overrides: { applyAnnotationPatch: vi.fn(() => applyPending.promise) } })
    const applyHook = renderHook(() => useRevisionCommands({
      api: applyApi,
      snapshot,
      selectionKey: 'a\0f1',
      restrictedEditAvailable: true,
      selectVersion: vi.fn(),
      onRefresh: vi.fn(),
    }))
    act(() => { applyHook.result.current.apply([]) })
    await waitFor(() => { expect(applyHook.result.current.busy).toBe(true) })
    applyHook.unmount()
    applyPending.resolve({ ok: true, value: patchResult({ status: 'awaiting-approval' }) })
    await act(async () => { await Promise.resolve() })

    const approvePending = deferred<WorkbenchApiResult<AnnotationPatchResult>>()
    const approveApi = makeApi({ overrides: { approveRevision: vi.fn(() => approvePending.promise) } })
    const approveHook = renderHook(() => useRevisionCommands({
      api: approveApi,
      snapshot,
      selectionKey: 'a\0f1',
      restrictedEditAvailable: true,
      selectVersion: vi.fn(),
      onRefresh: vi.fn(),
    }))
    act(() => { approveHook.result.current.approve() })
    await waitFor(() => { expect(approveHook.result.current.busy).toBe(true) })
    approveHook.unmount()
    approvePending.resolve({ ok: true, value: patchResult({ status: 'applied' }) })
    await act(async () => { await Promise.resolve() })
  })

  it('guards disabled or missing snapshot commands and resets when selection key changes', async () => {
    const selectVersion = vi.fn()
    const onRefresh = vi.fn()
    const pending = deferred<WorkbenchApiResult<AnnotationPatchResult>>()
    const api = makeApi({ overrides: { applyAnnotationPatch: vi.fn(() => pending.promise) } })
    type RevisionProps = { snapshot?: FigureCaseSnapshot | undefined; selectionKey: string; restricted: boolean }
    const initialRevisionProps: RevisionProps = { selectionKey: 'a\0f1', restricted: false }
    const { result, rerender, unmount } = renderHook(
      (props: RevisionProps) =>
        useRevisionCommands({
          api,
          snapshot: props.snapshot,
          selectionKey: props.selectionKey,
          restrictedEditAvailable: props.restricted,
          selectVersion,
          onRefresh,
        }),
      { initialProps: initialRevisionProps },
    )
    result.current.apply([])
    result.current.approve()
    expect(api.applyAnnotationPatch).not.toHaveBeenCalled()
    expect(api.approveRevision).not.toHaveBeenCalled()
    act(() => { result.current.selectCompareVersion('ref-1') })
    expect(result.current.comparedArtifactRef).toBe('ref-1')
    act(() => { result.current.selectCompareVersion(undefined) })
    expect(result.current.comparedArtifactRef).toBeUndefined()

    const snapshot = makeEditableSnapshot()
    rerender({ snapshot, selectionKey: 'a\0f1', restricted: true })
    act(() => { result.current.apply([]) })
    expect(api.applyAnnotationPatch).toHaveBeenCalledTimes(1)
    await waitFor(() => { expect(result.current.busy).toBe(true) })
    act(() => { result.current.apply([]) })
    act(() => { result.current.approve() })
    expect(api.applyAnnotationPatch).toHaveBeenCalledTimes(1)
    expect(api.approveRevision).not.toHaveBeenCalled()
    rerender({ snapshot, selectionKey: 'a\0f2', restricted: true })
    await waitFor(() => { expect(result.current.busy).toBe(false) })
    pending.resolve({ ok: true, value: patchResult() })
    await act(async () => { await Promise.resolve() })
    unmount()
  })

  it('aborts an in-flight edit when the same figure advances to a new immutable version', async () => {
    const first = makeEditableSnapshot()
    const second = makeEditableSnapshot({
      artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
      artifactDigest: 'e'.repeat(64),
      svgSha256: 'f'.repeat(64),
    })
    const pending = deferred<WorkbenchApiResult<AnnotationPatchResult>>()
    const apply = vi.fn<WorkbenchApi['applyAnnotationPatch']>(() => pending.promise)
    const api = makeApi({ overrides: { applyAnnotationPatch: apply } })
    const selectVersion = vi.fn()
    const onRefresh = vi.fn()
    const { result, rerender, unmount } = renderHook(
      ({ snapshot }: { snapshot: FigureCaseSnapshot }) => useRevisionCommands({
        api,
        snapshot,
        selectionKey: `${String(snapshot.caseId)}\0${String(snapshot.figureId)}`,
        restrictedEditAvailable: true,
        selectVersion,
        onRefresh,
      }),
      { initialProps: { snapshot: first } },
    )
    act(() => { result.current.apply([]) })
    await waitFor(() => { expect(result.current.busy).toBe(true) })
    const signal = apply.mock.calls[0]?.[1]
    expect(signal?.aborted).toBe(false)
    rerender({ snapshot: second })
    await waitFor(() => { expect(result.current.busy).toBe(false) })
    expect(signal?.aborted).toBe(true)
    pending.resolve({ ok: true, value: patchResult({ status: 'awaiting-approval', artifactDigest: first.artifactDigest }) })
    await act(async () => { await Promise.resolve() })
    expect(result.current.feedback).toBeUndefined()
    expect(onRefresh).not.toHaveBeenCalled()

    apply.mockResolvedValueOnce({ ok: true, value: patchResult({ status: 'awaiting-approval', artifactDigest: second.artifactDigest }) })
    act(() => { result.current.apply([]) })
    await waitFor(() => { expect(result.current.feedback?.artifactDigest).toBe(second.artifactDigest) })
    expect(apply.mock.calls[1]?.[0]).toMatchObject({
      artifactRef: second.artifactRef,
      artifactDigest: second.artifactDigest,
      svgSha256: second.svgSha256,
    })
    unmount()
  })

  it('ignores an approval response aborted by a selection-key change', async () => {
    const snapshot = makeEditableSnapshot()
    const pending = deferred<WorkbenchApiResult<AnnotationPatchResult>>()
    const approve = vi.fn<WorkbenchApi['approveRevision']>(() => pending.promise)
    const api = makeApi({ overrides: { approveRevision: approve } })
    const selectVersion = vi.fn()
    const onRefresh = vi.fn()
    const { result, rerender, unmount } = renderHook(
      ({ selectionKey }: { selectionKey: string }) => useRevisionCommands({
        api,
        snapshot,
        selectionKey,
        restrictedEditAvailable: true,
        selectVersion,
        onRefresh,
      }),
      { initialProps: { selectionKey: 'case-a\0fig-1' } },
    )
    act(() => { result.current.approve() })
    await waitFor(() => { expect(result.current.busy).toBe(true) })
    const signal = approve.mock.calls[0]?.[1]
    expect(signal?.aborted).toBe(false)
    rerender({ selectionKey: 'case-a\0fig-2' })
    await waitFor(() => { expect(result.current.busy).toBe(false) })
    expect(signal?.aborted).toBe(true)
    pending.resolve({ ok: true, value: patchResult({ status: 'applied', artifactDigest: snapshot.artifactDigest }) })
    await act(async () => { await Promise.resolve() })
    expect(result.current.feedback).toBeUndefined()
    expect(onRefresh).not.toHaveBeenCalled()
    unmount()
  })

  it('clears revision feedback when the selection moves to another figure', async () => {
    const snapshot = makeEditableSnapshot()
    const api = makeApi({
      overrides: {
        applyAnnotationPatch: vi.fn(async () => ({
          ok: true as const,
          value: patchResult({ status: 'applied', artifactDigest: snapshot.artifactDigest }),
        })),
      },
    })
    const { result, rerender, unmount } = renderHook(
      ({ selectionKey }: { selectionKey: string }) => useRevisionCommands({
        api,
        snapshot,
        selectionKey,
        restrictedEditAvailable: true,
        selectVersion: vi.fn(),
        onRefresh: vi.fn(),
      }),
      { initialProps: { selectionKey: 'a\0f1' } },
    )
    act(() => { result.current.apply([]) })
    await waitFor(() => { expect(result.current.feedback?.status).toBe('applied') })
    rerender({ selectionKey: 'a\0f2' })
    await waitFor(() => { expect(result.current.feedback).toBeUndefined() })
    rerender({ selectionKey: 'a\0f1' })
    expect(result.current.feedback).toBeUndefined()
    unmount()
  })

  it('reports patch failures, rejections, stale results, and successful feedback', async () => {
    const snapshot = makeEditableSnapshot()
    const selectVersion = vi.fn()
    const onRefresh = vi.fn()
    const makeHook = (applyResult: () => Promise<WorkbenchApiResult<AnnotationPatchResult>>) => {
      const api = makeApi({ overrides: { applyAnnotationPatch: vi.fn(applyResult) } })
      return {
        api,
        hook: renderHook(() => useRevisionCommands({
          api,
          snapshot,
          selectionKey: 'a\0f1',
          restrictedEditAvailable: true,
          selectVersion,
          onRefresh,
        })),
      }
    }

    const rejected = makeHook(async () => ({
      ok: true,
      value: patchResult({ status: 'rejected', error: { code: 'EMPTY_NAME', message: 'empty' } }),
    }))
    const rejectedOps: AnnotationPatchOp[] = [{ op: 'relabel', componentId: COMPONENT_1, name: '' }]
    act(() => { rejected.hook.result.current.apply(rejectedOps) })
    await waitFor(() => { expect(rejected.hook.result.current.error?.code).toBe('EMPTY_NAME') })
    expect(selectVersion).not.toHaveBeenCalled()
    expect(onRefresh).not.toHaveBeenCalled()
    rejected.hook.unmount()

    selectVersion.mockClear()
    onRefresh.mockClear()
    const stale = makeHook(async () => ({
      ok: true,
      value: patchResult({ status: 'stale' }),
    }))
    act(() => { stale.hook.result.current.apply([]) })
    await waitFor(() => { expect(stale.hook.result.current.error?.code).toBe('STALE_VERSION') })
    expect(selectVersion).toHaveBeenCalledWith(undefined)
    expect(onRefresh).toHaveBeenCalledTimes(1)
    stale.hook.unmount()

    selectVersion.mockClear()
    onRefresh.mockClear()
    const conflict = makeHook(async () => ({
      ok: true,
      value: patchResult({ status: 'conflict' }),
    }))
    act(() => { conflict.hook.result.current.apply([]) })
    await waitFor(() => { expect(conflict.hook.result.current.error?.code).toBe('CONFLICT') })
    conflict.hook.unmount()

    selectVersion.mockClear()
    onRefresh.mockClear()
    const failed = makeHook(async () => ({
      ok: false,
      error: { code: 'NETWORK', message: 'down' },
    }))
    act(() => { failed.hook.result.current.apply([]) })
    await waitFor(() => { expect(failed.hook.result.current.error?.code).toBe('NETWORK') })
    expect(failed.hook.result.current.busy).toBe(false)
    failed.hook.unmount()

    selectVersion.mockClear()
    onRefresh.mockClear()
    const success = makeHook(async () => ({
      ok: true,
      value: patchResult({
        status: 'applied',
        artifactDigest: 'digest-1234567890',
      }),
    }))
    act(() => { success.hook.result.current.apply([]) })
    await waitFor(() => { expect(success.hook.result.current.feedback?.status).toBe('applied') })
    expect(success.hook.result.current.feedback?.artifactDigest).toBe('digest-1234567890')
    expect(success.hook.result.current.comparedArtifactRef).toBe(snapshot.artifactRef)
    expect(selectVersion).toHaveBeenCalledWith(undefined)
    expect(onRefresh).toHaveBeenCalledTimes(1)
    success.hook.unmount()

    const noDigest = makeHook(async () => ({
      ok: true,
      value: patchResult({ status: 'awaiting-approval' }),
    }))
    act(() => { noDigest.hook.result.current.apply([]) })
    await waitFor(() => { expect(noDigest.hook.result.current.feedback?.status).toBe('awaiting-approval') })
    expect(noDigest.hook.result.current.feedback?.artifactDigest).toBeUndefined()
    noDigest.hook.unmount()
  })

  it('covers approval guard, failure, stale, conflict, and success paths', async () => {
    const snapshot = makeEditableSnapshot()
    const selectVersion = vi.fn()
    const onRefresh = vi.fn()
    const pending = deferred<WorkbenchApiResult<AnnotationPatchResult>>()
    const api = makeApi({ overrides: { approveRevision: vi.fn(() => pending.promise) } })
    const disabled = renderHook(() => useRevisionCommands({
      api,
      snapshot,
      selectionKey: 'a\0f1',
      restrictedEditAvailable: false,
      selectVersion,
      onRefresh,
    }))
    disabled.result.current.approve()
    expect(api.approveRevision).not.toHaveBeenCalled()
    disabled.unmount()

    const guarded = renderHook(() => useRevisionCommands({
      api,
      snapshot: undefined,
      selectionKey: 'a\0f1',
      restrictedEditAvailable: true,
      selectVersion,
      onRefresh,
    }))
    guarded.result.current.approve()
    expect(api.approveRevision).not.toHaveBeenCalled()
    guarded.unmount()

    const failedApi = makeApi({
      overrides: {
        approveRevision: vi.fn(async () => ({ ok: false as const, error: { code: 'NETWORK' as const, message: 'down' } })),
      },
    })
    const failedHook = renderHook(() => useRevisionCommands({
      api: failedApi,
      snapshot,
      selectionKey: 'a\0f1',
      restrictedEditAvailable: true,
      selectVersion,
      onRefresh,
    }))
    act(() => { failedHook.result.current.approve() })
    await waitFor(() => { expect(failedHook.result.current.error?.code).toBe('NETWORK') })
    failedHook.unmount()

    const pendingHook = renderHook(() => useRevisionCommands({
      api,
      snapshot,
      selectionKey: 'a\0f1',
      restrictedEditAvailable: true,
      selectVersion,
      onRefresh,
    }))
    act(() => { pendingHook.result.current.approve() })
    await waitFor(() => { expect(pendingHook.result.current.busy).toBe(true) })
    act(() => { pendingHook.result.current.approve() })
    expect(api.approveRevision).toHaveBeenCalledTimes(1)
    pending.resolve({ ok: true, value: patchResult({ status: 'applied' }) })
    await waitFor(() => { expect(pendingHook.result.current.feedback?.status).toBe('applied') })
    pendingHook.unmount()

    for (const scenario of [
      { status: 'rejected' as const, error: { code: 'EMPTY_NAME' as const, message: 'empty' }, expectRefresh: false },
      { status: 'stale' as const, error: undefined, expectRefresh: true },
      { status: 'conflict' as const, error: undefined, expectRefresh: true },
    ]) {
      const failSelect = vi.fn()
      const failRefresh = vi.fn()
      const failApi = makeApi({
        overrides: {
          approveRevision: vi.fn(async () => ({
            ok: true as const,
            value: patchResult({ status: scenario.status, ...(scenario.error === undefined ? {} : { error: scenario.error }) }),
          })),
        },
      })
      const hook = renderHook(() => useRevisionCommands({
        api: failApi,
        snapshot,
        selectionKey: 'a\0f1',
        restrictedEditAvailable: true,
        selectVersion: failSelect,
        onRefresh: failRefresh,
      }))
      act(() => { hook.result.current.approve() })
      await waitFor(() => { expect(hook.result.current.error).toBeDefined() })
      expect(failRefresh).toHaveBeenCalledTimes(scenario.expectRefresh ? 1 : 0)
      hook.unmount()
    }

    const appliedSelect = vi.fn()
    const appliedRefresh = vi.fn()
    const appliedApi = makeApi({
      overrides: {
        approveRevision: vi.fn(async () => ({
          ok: true as const,
          value: patchResult({ status: 'applied', artifactDigest: 'digest-approval' }),
        })),
      },
    })
    const appliedHook = renderHook(() => useRevisionCommands({
      api: appliedApi,
      snapshot,
      selectionKey: 'a\0f1',
      restrictedEditAvailable: true,
      selectVersion: appliedSelect,
      onRefresh: appliedRefresh,
    }))
    act(() => { appliedHook.result.current.approve() })
    await waitFor(() => { expect(appliedHook.result.current.feedback?.artifactDigest).toBe('digest-approval') })
    expect(appliedSelect).toHaveBeenCalledWith(undefined)
    expect(appliedRefresh).toHaveBeenCalledTimes(1)
    appliedHook.unmount()
  })
})

describe('useWorkbenchData hooks', () => {
  it('ignores component selection when no immutable snapshot is loaded', () => {
    const { result } = renderHook(() => useWorkbenchFigureState({
      snapshot: undefined,
      selection: {
        selectFigure: vi.fn(),
        selectVersion: vi.fn(),
        selectAbstractFigure: vi.fn(),
      },
    }))
    act(() => { result.current.handleSelectComponent('part-1') })
    expect(result.current.selectedComponentId).toBeUndefined()
  })

  it('covers case list errors, retries, stale responses, retention, and empty first', async () => {
    const summary = makeSummary()
    const listCases = vi.fn<WorkbenchApi['listCases']>()
    const deferredList = deferred<WorkbenchApiResult<readonly CaseSummary[]>>()
    listCases.mockReturnValueOnce(deferredList.promise)
    const api = makeApi({ overrides: { listCases } })
    const { result, unmount } = renderHook(() => useCaseList(api))
    expect(result.current.loading).toBe(true)
    deferredList.resolve({ ok: true, value: [summary] })
    await waitFor(() => { expect(result.current.selectedCaseId).toBe(String(CASE_ID)) })
    act(() => { result.current.selectCase('case-b') })
    listCases.mockResolvedValueOnce({ ok: true, value: [makeSummary({ caseId: 'case-b' as CaseSummary['caseId'] })] })
    act(() => { result.current.retry() })
    await waitFor(() => { expect(result.current.selectedCaseId).toBe('case-b') })
    listCases.mockResolvedValueOnce({ ok: true, value: [] })
    act(() => { result.current.retry() })
    await waitFor(() => { expect(result.current.selectedCaseId).toBeUndefined() })
    listCases.mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', message: 'down' } })
    act(() => { result.current.retry() })
    await waitFor(() => { expect(result.current.error?.code).toBe('NETWORK') })
    const staleDeferred = deferred<WorkbenchApiResult<readonly CaseSummary[]>>()
    listCases.mockReturnValueOnce(staleDeferred.promise)
    act(() => { result.current.retry() })
    unmount()
    staleDeferred.resolve({ ok: true, value: [summary] })
    await act(async () => { await Promise.resolve() })
  })

  it('loads the project catalog with retry, error, and stale cancellation states', async () => {
    const pending = deferred<WorkbenchApiResult<{ readonly supported: boolean; readonly projects: readonly never[] }>>()
    const listProjects = vi.fn<WorkbenchApi['listProjects']>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', message: 'offline' } })
      .mockResolvedValueOnce({ ok: true, value: { supported: true, projects: [] } })
    const api = makeApi({ overrides: { listProjects } })
    const stale = renderHook(() => useProjectCatalog(api))
    stale.unmount()
    pending.resolve({ ok: true, value: { supported: false, projects: [] } })
    await act(async () => { await Promise.resolve() })

    const { result } = renderHook(() => useProjectCatalog(api))
    expect(result.current.loading).toBe(true)
    await waitFor(() => { expect(result.current.error?.code).toBe('NETWORK') })
    act(() => { result.current.retry() })
    await waitFor(() => { expect(result.current.catalog).toEqual({ supported: true, projects: [] }) })
    expect(result.current.loading).toBe(false)
    expect(result.current.error).toBeUndefined()
  })

  it('covers summary loading, same-case refresh, errors, and stale cancellation', async () => {
    const summary = makeSummary()
    const readCaseSummary = vi.fn<WorkbenchApi['readCaseSummary']>(async () => ({ ok: true as const, value: summary }))
    const api = makeApi({ overrides: { readCaseSummary } })
    const { result, rerender, unmount } = renderHook(
      ({ caseId, refreshKey }: { caseId: string | undefined; refreshKey: number }) =>
        useCaseSummary(api, caseId, refreshKey),
      { initialProps: { caseId: undefined as string | undefined, refreshKey: 0 } },
    )
    expect(result.current.summary).toBeUndefined()
    expect(result.current.loading).toBe(false)
    rerender({ caseId: CASE_ID, refreshKey: 0 })
    await waitFor(() => { expect(result.current.summary).toBe(summary) })
    rerender({ caseId: CASE_ID, refreshKey: 1 })
    await waitFor(() => { expect(readCaseSummary).toHaveBeenCalledTimes(2) })
    readCaseSummary.mockResolvedValueOnce({ ok: false, error: { code: 'CASE_NOT_FOUND', message: 'missing' } })
    act(() => { result.current.retry() })
    await waitFor(() => { expect(result.current.error?.code).toBe('CASE_NOT_FOUND') })
    const stale = deferred<WorkbenchApiResult<CaseSummary>>()
    readCaseSummary.mockReturnValueOnce(stale.promise)
    rerender({ caseId: 'case-b', refreshKey: 1 })
    unmount()
    stale.resolve({ ok: true, value: summary })
    await act(async () => { await Promise.resolve() })
    readCaseSummary.mockResolvedValueOnce({ ok: true, value: summary })
    const other = renderHook(() => useCaseSummary(api, CASE_ID, 0))
    await waitFor(() => { expect(other.result.current.summary).toBe(summary) })
    act(() => { other.rerender() })
    other.unmount()
    expect(readCaseSummary).toHaveBeenCalled()
  })

  it('covers figure selection retention, fallback, and abstract selection', () => {
    const fig2 = 'fig-2' as CaseSummary['currentVersions'][number]['figureId']
    const base = makeSummary({
      abstractFigureNumber: 2,
      currentVersions: [
        makeSummary().currentVersions[0]!,
        { figureNumber: 2, figureId: fig2, artifactRef: 'ref-2', artifactDigest: 'digest-2' },
      ],
    })
    const { result, rerender } = renderHook(
      ({ summary }: { summary?: CaseSummary | undefined }) => useFigureSelection(summary),
      { initialProps: { summary: undefined as CaseSummary | undefined } },
    )
    expect(result.current.selectedFigureId).toBeUndefined()
    act(() => { result.current.selectAbstractFigure() })
    rerender({ summary: base })
    expect(result.current.selectedFigureId).toBe(String(FIGURE_ID))
    act(() => { result.current.selectFigure(String(fig2)) })
    act(() => { result.current.selectVersion('ref-old') })
    expect(result.current.selectedFigureId).toBe(String(fig2))
    expect(result.current.selectedArtifactRef).toBe('ref-old')
    rerender({ summary: { ...base } })
    expect(result.current.selectedFigureId).toBe(String(fig2))
    rerender({ summary: { ...base, currentVersions: [base.currentVersions[0]!], abstractFigureNumber: 9 } })
    expect(result.current.selectedFigureId).toBe(String(FIGURE_ID))
    rerender({ summary: { ...base, currentVersions: [], abstractFigureNumber: 9 } })
    expect(result.current.selectedFigureId).toBeUndefined()
    act(() => { result.current.selectAbstractFigure() })
    expect(result.current.selectedFigureId).toBeUndefined()
    rerender({ summary: base })
    act(() => { result.current.selectAbstractFigure() })
    expect(result.current.selectedFigureId).toBe(String(fig2))
  })

  it('keeps figure and version selection scoped to the current project identity', () => {
    const base = makeSummary()
    const { result, rerender } = renderHook(
      ({ summary, identity }: { summary?: CaseSummary | undefined; identity?: string | undefined }) =>
        useFigureSelection(summary, identity),
      { initialProps: { summary: undefined as CaseSummary | undefined, identity: undefined as string | undefined } },
    )
    act(() => { result.current.selectFigure('ignored') })
    act(() => { result.current.selectVersion('ignored') })
    expect(result.current.selectedFigureId).toBeUndefined()

    rerender({ summary: undefined, identity: 'project-a' })
    act(() => { result.current.selectVersion('ignored') })
    rerender({ summary: base, identity: 'project-a' })
    expect(result.current.selectedFigureId).toBe(String(FIGURE_ID))
    const staleSelectVersion = result.current.selectVersion
    rerender({ summary: base, identity: 'project-b' })
    expect(result.current.selectedFigureId).toBe(String(FIGURE_ID))
    act(() => { staleSelectVersion('project-a-old') })
    expect(result.current.selectedArtifactRef).toBeUndefined()
    rerender({ summary: { ...base, currentVersions: [] }, identity: 'project-c' })
    act(() => { result.current.selectVersion('no-figure') })
    expect(result.current.selectedArtifactRef).toBe('no-figure')
  })

  it('covers figure versions success/failure and inactive inputs', async () => {
    const snapshot = makeSnapshot()
    const versions = [{
      artifactRef: snapshot.artifactRef,
      artifactDigest: snapshot.artifactDigest,
      evidenceGrade: 'pdir' as const,
      current: true,
    }]
    const listFigureVersions = vi.fn<WorkbenchApi['listFigureVersions']>(async () => ({ ok: true as const, value: versions }))
    const api = makeApi({ overrides: { listFigureVersions } })
    const { result, rerender } = renderHook(
      ({ caseId, figureId }: { caseId: string | undefined; figureId: string | undefined }) =>
        useFigureVersions(api, caseId, figureId),
      { initialProps: { caseId: undefined as string | undefined, figureId: undefined as string | undefined } },
    )
    expect(result.current).toEqual([])
    rerender({ caseId: CASE_ID, figureId: FIGURE_ID })
    await waitFor(() => { expect(result.current).toHaveLength(1) })
    listFigureVersions.mockResolvedValueOnce({ ok: false, error: { code: 'FIGURE_NOT_FOUND', message: 'missing' } })
    rerender({ caseId: CASE_ID, figureId: FIGURE_ID })
    act(() => { rerender({ caseId: CASE_ID, figureId: 'fig-2' }) })
    await waitFor(() => { expect(listFigureVersions).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(result.current).toEqual([]) })
    rerender({ caseId: undefined, figureId: FIGURE_ID })
    expect(result.current).toEqual([])
    const stale = deferred<WorkbenchApiResult<readonly WorkbenchFigureVersion[]>>()
    listFigureVersions.mockReturnValueOnce(stale.promise)
    rerender({ caseId: CASE_ID, figureId: FIGURE_ID })
    await waitFor(() => { expect(listFigureVersions).toHaveBeenCalledTimes(3) })
    rerender({ caseId: undefined, figureId: FIGURE_ID })
    stale.resolve({ ok: true, value: versions })
    await act(async () => { await Promise.resolve() })
    expect(result.current).toEqual([])
  })

  it('hides the previous figure versions immediately when the resource key changes', async () => {
    const snapshot = makeSnapshot()
    const firstVersions: readonly WorkbenchFigureVersion[] = [{
      artifactRef: snapshot.artifactRef,
      artifactDigest: snapshot.artifactDigest,
      evidenceGrade: 'pdir',
      current: true,
    }]
    const secondId = 'fig-2' as FigureCaseSnapshot['figureId']
    const secondVersions: readonly WorkbenchFigureVersion[] = [{
      artifactRef: `drawing_artifact@${'e'.repeat(64)}`,
      artifactDigest: 'f'.repeat(64),
      evidenceGrade: 'pdir',
      current: true,
    }]
    const pending = deferred<WorkbenchApiResult<readonly WorkbenchFigureVersion[]>>()
    const listFigureVersions = vi.fn<WorkbenchApi['listFigureVersions']>()
      .mockResolvedValueOnce({ ok: true as const, value: firstVersions })
      .mockReturnValueOnce(pending.promise)
    const api = makeApi({ overrides: { listFigureVersions } })
    const { result, rerender } = renderHook(
      ({ caseId, figureId }: { caseId: string; figureId: string }) =>
        useFigureVersions(api, caseId, figureId),
      { initialProps: { caseId: CASE_ID, figureId: FIGURE_ID } },
    )
    await waitFor(() => { expect(result.current).toEqual(firstVersions) })
    rerender({ caseId: CASE_ID, figureId: secondId })
    expect(result.current).toEqual([])
    pending.resolve({ ok: true, value: secondVersions })
    await waitFor(() => { expect(result.current).toEqual(secondVersions) })
  })

  it('covers spec paragraph success, failure, inactive, and stale cancellation', async () => {
    const readSpecificationParagraph = vi.fn<WorkbenchApi['readSpecificationParagraph']>()
    const api = makeApi({ overrides: { readSpecificationParagraph } })
    const { result, rerender, unmount } = renderHook(
      ({ caseId, ref }: { caseId: string | undefined; ref: string | undefined }) =>
        useSpecParagraph(api, caseId, ref),
      { initialProps: { caseId: undefined as string | undefined, ref: undefined as string | undefined } },
    )
    expect(result.current).toEqual({ paragraph: undefined, loading: false })
    const pending = deferred<WorkbenchApiResult<WorkbenchSpecificationParagraph>>()
    readSpecificationParagraph.mockReturnValueOnce(pending.promise)
    rerender({ caseId: CASE_ID, ref: 'p1' })
    expect(result.current.loading).toBe(true)
    pending.resolve({ ok: true, value: { version: 2, caseId: CASE_ID, paragraphRef: 'p1', found: true, text: 't' } })
    await waitFor(() => { expect(result.current.paragraph?.text).toBe('t') })
    readSpecificationParagraph.mockResolvedValueOnce({ ok: false, error: { code: 'INVALID_INPUT', message: 'bad' } })
    rerender({ caseId: CASE_ID, ref: 'p2' })
    await waitFor(() => { expect(result.current.loading).toBe(false) })
    expect(result.current.paragraph).toBeUndefined()
    const stale = deferred<WorkbenchApiResult<WorkbenchSpecificationParagraph>>()
    readSpecificationParagraph.mockReturnValueOnce(stale.promise)
    rerender({ caseId: CASE_ID, ref: 'p3' })
    unmount()
    stale.resolve({ ok: true, value: { version: 2, caseId: CASE_ID, paragraphRef: 'p3', found: true, text: 'late' } })
    await act(async () => { await Promise.resolve() })
  })

  it('loads project specification text and historical project snapshot/media by full reference', async () => {
    const project: ProjectRef = {
      matterId: `matter_${'a'.repeat(32)}` as ProjectRef['matterId'],
      projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'],
    }
    const snapshot = makeSnapshot({ artifactRef: 'historical', artifactDigest: 'd'.repeat(64), svgSha256: 's'.repeat(64) })
    const media = makeMedia(snapshot)
    const readProjectFigureVersionSnapshot = vi.fn<WorkbenchApi['readProjectFigureVersionSnapshot']>(async () => ({
      ok: true as const,
      value: { ...snapshot, projectId: project.projectId },
    }))
    const readProjectFigureVersionMedia = vi.fn<WorkbenchApi['readProjectFigureVersionMedia']>(async () => ({
      ok: true as const,
      value: { ...media, projectId: project.projectId },
    }))
    const readProjectSpecificationParagraph = vi.fn<WorkbenchApi['readProjectSpecificationParagraph']>(async () => ({
      ok: true as const,
      value: {
        version: 2 as const,
        caseId: CASE_ID,
        paragraphRef: 'p1',
        found: true,
        text: 'project text',
        projectId: project.projectId,
      },
    }))
    const api = makeApi({ overrides: {
      readProjectFigureVersionSnapshot,
      readProjectFigureVersionMedia,
      readProjectSpecificationParagraph,
    } })
    const snapshotHook = renderHook(() => useFigureSnapshot(
      api,
      String(project.matterId),
      String(snapshot.figureId),
      snapshot.artifactRef,
      0,
      false,
      project,
    ))
    await waitFor(() => { expect(snapshotHook.result.current.snapshot?.artifactRef).toBe(snapshot.artifactRef) })
    await waitFor(() => { expect(snapshotHook.result.current.media?.artifactRef).toBe(media.artifactRef) })
    expect(readProjectFigureVersionSnapshot).toHaveBeenCalledWith(project, snapshot.figureId, snapshot.artifactRef, expect.any(AbortSignal))
    expect(readProjectFigureVersionMedia).toHaveBeenCalledWith(project, snapshot.figureId, snapshot.artifactRef, expect.any(AbortSignal))
    snapshotHook.unmount()

    const specHook = renderHook(() => useSpecParagraph(api, String(project.matterId), 'p1', project))
    await waitFor(() => { expect(specHook.result.current.paragraph?.projectId).toBe(project.projectId) })
    expect(readProjectSpecificationParagraph).toHaveBeenCalledWith(project, 'p1', expect.any(AbortSignal))
    specHook.unmount()
  })

  it('covers figure snapshot version refs, errors, media failures, retries, and cancellation', async () => {
    const snapshot = makeSnap()
    const media = makeMedia(snapshot)
    const api = makeApi()
    const inactive = renderHook(() => useFigureSnapshot(api, CASE_ID, FIGURE_ID, undefined, 0, true))
    expect(inactive.result.current.snapshotLoading).toBe(false)
    expect(inactive.result.current.mediaLoading).toBe(false)
    inactive.unmount()

    const inactive2 = renderHook(() => useFigureSnapshot(api, undefined, FigureId(), undefined))
    expect(inactive2.result.current.snapshotLoading).toBe(false)
    inactive2.unmount()

    const versionSnapshot = makeSnap({ artifactRef: 'v1', artifactDigest: 'dd', svgSha256: 'ss' })
    const versionMedia = makeMedia(versionSnapshot)
    const versionApi = makeApi({
      overrides: {
        readFigureVersionSnapshot: vi.fn(async () => ({ ok: true as const, value: versionSnapshot })),
        readFigureVersionMedia: vi.fn(async () => ({ ok: true as const, value: versionMedia })),
      },
    })
    const versionHook = renderHook(() => useFigureSnapshot(versionApi, CASE_ID, FIGURE_ID, 'v1'))
    await waitFor(() => { expect(versionHook.result.current.snapshot?.artifactRef).toBe('v1') })
    await waitFor(() => { expect(versionHook.result.current.media?.artifactRef).toBe('v1') })
    expect(versionApi.readFigureVersionSnapshot).toHaveBeenCalled()
    expect(versionApi.readFigureVersionMedia).toHaveBeenCalled()
    versionHook.unmount()

    const snapshotErrorApi = makeApi({
      overrides: {
        readFigureSnapshot: vi.fn(async () => ({ ok: false as const, error: { code: 'NETWORK' as const, message: 'down' } })),
      },
    })
    const errorHook = renderHook(() => useFigureSnapshot(snapshotErrorApi, CASE_ID, FIGURE_ID, undefined))
    await waitFor(() => { expect(errorHook.result.current.snapshotError?.code).toBe('NETWORK') })
    expect(errorHook.result.current.snapshotLoading).toBe(false)
    expect(errorHook.result.current.mediaLoading).toBe(false)
    errorHook.unmount()

    const mediaErrorApi = makeApi({
      overrides: {
        readFigureMedia: vi.fn(async () => ({ ok: false as const, error: { code: 'ARTIFACT_UNREADABLE' as const, message: 'bad' } })),
      },
    })
    const mediaErrorHook = renderHook(() => useFigureSnapshot(mediaErrorApi, CASE_ID, FIGURE_ID, undefined))
    await waitFor(() => { expect(mediaErrorHook.result.current.mediaError?.code).toBe('ARTIFACT_UNREADABLE') })
    mediaErrorHook.unmount()

    const mismatchApi = makeApi({
      overrides: {
        readFigureMedia: vi.fn(async () => ({ ok: true as const, value: { ...media, svgSha256: 'different' } })),
      },
    })
    const mismatchHook = renderHook(() => useFigureSnapshot(mismatchApi, CASE_ID, FIGURE_ID, undefined))
    await waitFor(() => { expect(mismatchHook.result.current.mediaError?.code).toBe('STALE_VERSION') })
    mismatchHook.unmount()

    const retryApi = makeApi({
      overrides: {
        readFigureSnapshot: vi.fn(async () => ({ ok: true as const, value: snapshot })),
        readFigureMedia: vi.fn(async () => ({ ok: true as const, value: media })),
      },
    })
    const retryHook = renderHook(() => useFigureSnapshot(retryApi, CASE_ID, FIGURE_ID, undefined))
    await waitFor(() => { expect(retryHook.result.current.media?.svgText).toContain('<svg') })
    act(() => { retryHook.result.current.retry() })
    await waitFor(() => { expect(retryApi.readFigureSnapshot).toHaveBeenCalledTimes(2) })
    retryHook.unmount()

    const pendingSnapshot = deferred<WorkbenchApiResult<FigureCaseSnapshot>>()
    const pendingApi = makeApi({ overrides: { readFigureSnapshot: vi.fn(() => pendingSnapshot.promise) } })
    const pendingHook = renderHook(() => useFigureSnapshot(pendingApi, CASE_ID, FIGURE_ID, undefined))
    pendingHook.unmount()
    pendingSnapshot.resolve({ ok: true, value: snapshot })
    await act(async () => { await Promise.resolve() })

    const pendingMedia = deferred<WorkbenchApiResult<ReturnType<typeof makeMedia>>>()
    const pendingMediaApi = makeApi({
      overrides: {
        readFigureSnapshot: vi.fn(async () => ({ ok: true as const, value: snapshot })),
        readFigureMedia: vi.fn(() => pendingMedia.promise),
      },
    })
    const pendingMediaHook = renderHook(() => useFigureSnapshot(pendingMediaApi, CASE_ID, FIGURE_ID, undefined))
    await waitFor(() => { expect(pendingMediaHook.result.current.snapshot).toBeDefined() })
    pendingMediaHook.unmount()
    pendingMedia.resolve({ ok: true, value: media })
    await act(async () => { await Promise.resolve() })
  })
})

function makeSnap(overrides: Partial<FigureCaseSnapshot> = {}): FigureCaseSnapshot {
  return makeSnapshot(overrides)
}

function FigureId(): FigureCaseSnapshot['figureId'] {
  return 'fig-other' as FigureCaseSnapshot['figureId']
}
