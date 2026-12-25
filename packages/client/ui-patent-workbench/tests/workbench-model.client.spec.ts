import { describe, expect, it } from 'vitest'
import type {
  AnnotationPatchResult,
  CaseSummary,
  ComponentId,
  FigureCaseSnapshot,
  ProjectRef,
  ViewId,
  WorkbenchCapabilityName,
  WorkbenchErrorCode,
} from '@deepseek-ai/dsh-patent-workbench/types'
import {
  annotationPosition,
  applicationLabelKey,
  buildAnnotationPatchRequest,
  buildRevisionApprovalRequest,
  capabilityLabelKey,
  capabilityReasonKey,
  CHECK_ROWS,
  componentDisplayLabel,
  componentHighlightBox,
  editableAnchors,
  editableAnnotations,
  editableComponents,
  editableViews,
  errorCopyKey,
  figureResourceKey,
  figureSnapshotLoadKey,
  figureVersionKey,
  highlightBox,
  isSnapshotAwaitingApproval,
  mediaMatchesSnapshot,
  nextRevisionRequestId,
  pdirComponentTree,
  pdirFigureRelations,
  relationLabel,
  revisionErrorKey,
  revisionResultError,
  statusLabelKey,
  svgDataUrl,
  type WorkbenchClientError,
} from '../src/client/workbench-model.ts'
import {
  buildProjectAnnotationPatchRequest,
  buildProjectRevisionApprovalRequest,
  projectFigureResourceKey,
  projectSelectionKey,
} from '../src/client/project-workbench-model.ts'
import {
  ANNOTATION_1,
  COMPONENT_1,
  COMPONENT_2,
  FIGURE_ID,
  makeEditableSnapshot,
  makeMedia,
  makeSnapshot,
  RELATION_ID,
  VIEW_ID,
} from './workbench-test-fixtures.client.ts'

type Geometry = NonNullable<FigureCaseSnapshot['pdir']['geometry']>
type Component = FigureCaseSnapshot['pdir']['semantic']['document']['components'][number]
type Annotation = FigureCaseSnapshot['pdir']['semantic']['figures'][number]['annotations'][number]
type Figure = FigureCaseSnapshot['pdir']['semantic']['figures'][number]

function withFigure(snapshot: FigureCaseSnapshot, figures: readonly Figure[]): FigureCaseSnapshot {
  return {
    ...snapshot,
    pdir: {
      ...snapshot.pdir,
      semantic: { ...snapshot.pdir.semantic, figures },
    },
  }
}

function withComponents(snapshot: FigureCaseSnapshot, components: readonly Component[]): FigureCaseSnapshot {
  return {
    ...snapshot,
    pdir: {
      ...snapshot.pdir,
      semantic: {
        ...snapshot.pdir.semantic,
        document: { ...snapshot.pdir.semantic.document, components },
        figures: snapshot.pdir.semantic.figures.map(figure => ({
          ...figure,
          components: components.map(component => component.id),
        })),
      },
    },
  }
}

function withGeometry(snapshot: FigureCaseSnapshot, geometry: Geometry | undefined): FigureCaseSnapshot {
  const { geometry: _removed, ...rest } = snapshot.pdir
  return { ...snapshot, pdir: geometry === undefined ? rest : { ...rest, geometry } }
}

function geometryElement(
  id: string,
  componentId: Component['id'],
  shape: Geometry['elements'][number]['shape'],
  role: Geometry['elements'][number]['role'] = 'outline',
): Geometry['elements'][number] {
  return {
    id,
    owner: { kind: 'component', id: componentId },
    viewId: VIEW_ID,
    role,
    shape,
    appearance: { stylePointer: '/lineWidthsMm/outline' },
  }
}

function geometryWith(elements: readonly Geometry['elements'][number][], anchors: Geometry['anchors'] = []): FigureCaseSnapshot {
  const base = makeSnapshot()
  const geometry: Geometry = {
    figureId: FIGURE_ID,
    widthMm: 100,
    heightMm: 80,
    anchors,
    elements,
  }
  return withGeometry(base, geometry)
}

describe('workbench model pure helpers', () => {
  it('maps revision results and errors without losing codes', () => {
    expect(revisionResultError({ version: 2, requestId: 'r', status: 'applied' })).toEqual({
      code: 'INVALID_INPUT',
      message: '',
    })
    expect(revisionResultError({
      version: 2,
      requestId: 'r',
      status: 'conflict',
      error: { code: 'INVALID_INPUT', message: '' },
    })).toEqual({ code: 'INVALID_INPUT', message: '' })
    const result: AnnotationPatchResult = {
      version: 2,
      requestId: 'r',
      status: 'rejected',
      error: { code: 'EMPTY_NAME', message: 'empty' },
    }
    expect(revisionResultError(result)).toEqual({ code: 'EMPTY_NAME', message: 'empty' })
    expect(revisionErrorKey({
      code: 'INVALID_FIGURE_ID',
      message: '',
    })).toBe('error.invalidRequest')
    expect(nextRevisionRequestId('x')).toMatch(/^x-/u)
    expect(buildAnnotationPatchRequest(makeSnapshot(), [], 'id')).not.toHaveProperty('mode')
    expect(buildAnnotationPatchRequest(makeSnapshot(), [], 'id', 'full')).toMatchObject({ mode: 'full' })
    expect(buildRevisionApprovalRequest(makeSnapshot(), 'approve')).toMatchObject({ requestId: 'approve' })
    const project: ProjectRef = {
      matterId: `matter_${'a'.repeat(32)}` as ProjectRef['matterId'],
      projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'],
    }
    expect(buildProjectAnnotationPatchRequest(project, makeSnapshot(), [], 'project-patch')).toMatchObject({
      requestId: 'project-patch',
      project,
    })
    expect(buildProjectAnnotationPatchRequest(project, makeSnapshot(), [], 'project-patch', 'narrow'))
      .toMatchObject({ requestId: 'project-patch', project, mode: 'narrow' })
    expect(buildProjectRevisionApprovalRequest(project, makeSnapshot(), 'project-approve')).toMatchObject({
      requestId: 'project-approve',
      project,
    })
    expect(isSnapshotAwaitingApproval(makeSnapshot())).toBe(true)
    const confirmed = makeEditableSnapshot({
      pdir: {
        ...makeEditableSnapshot().pdir,
        semantic: {
          ...makeEditableSnapshot().pdir.semantic,
          document: {
            ...makeEditableSnapshot().pdir.semantic.document,
            semanticConfirmation: {
              status: 'approved',
              semanticDigest: 'd'.repeat(64),
              approvalReceiptRef: 'receipt',
            },
          },
        },
      },
    })
    expect(isSnapshotAwaitingApproval(confirmed)).toBe(false)
  })

  it('keys case resources and immutable versions without directory or display identity', () => {
    const first = makeSnapshot()
    const nextVersion = makeSnapshot({
      artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
      artifactDigest: 'e'.repeat(64),
      svgSha256: 'f'.repeat(64),
    })
    const otherCase = makeSnapshot({ caseId: 'matter_11111111111111111111111111111111' as CaseSummary['caseId'] })
    const projectA: ProjectRef = {
      matterId: `matter_${'a'.repeat(32)}` as ProjectRef['matterId'],
      projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'],
    }
    const projectB: ProjectRef = { ...projectA, projectId: `project_${'c'.repeat(32)}` as ProjectRef['projectId'] }
    expect(figureResourceKey(String(first.caseId), String(first.figureId)))
      .toBe(figureResourceKey(String(first.caseId), String(first.figureId)))
    expect(figureResourceKey(String(first.caseId), String(first.figureId)))
      .not.toBe(figureResourceKey(String(otherCase.caseId), String(first.figureId)))
    expect(projectFigureResourceKey(projectA, String(first.figureId)))
      .not.toBe(projectFigureResourceKey(projectB, String(first.figureId)))
    expect(projectSelectionKey(projectA)).not.toBe(projectSelectionKey(projectB))
    expect(figureVersionKey(first)).toBe(figureVersionKey({ ...first }))
    expect(figureVersionKey(first)).toBe(figureVersionKey(makeSnapshot({ figureNumber: 2 })))
    expect(figureVersionKey(first)).not.toBe(figureVersionKey(nextVersion))
    expect(figureVersionKey(first, projectA)).toBe(figureVersionKey({ ...first }, projectA))
    expect(figureVersionKey(first, projectA)).not.toBe(figureVersionKey(first, projectB))
    expect(figureSnapshotLoadKey({
      caseId: String(first.caseId),
      figureId: String(first.figureId),
      refreshKey: 0,
      retryKey: 0,
      requireVersionRef: false,
    })).not.toBe(figureSnapshotLoadKey({
      caseId: String(first.caseId),
      figureId: String(first.figureId),
      artifactRef: first.artifactRef,
      refreshKey: 0,
      retryKey: 0,
      requireVersionRef: false,
    }))
    const load = {
      caseId: String(first.caseId),
      figureId: String(first.figureId),
      refreshKey: 0,
      retryKey: 0,
      requireVersionRef: false,
    }
    expect(figureSnapshotLoadKey({ ...load, project: projectA }))
      .not.toBe(figureSnapshotLoadKey({ ...load, project: projectB }))
  })

  it('preserves managed error details and maps them to actionable copy keys', () => {
    const result: AnnotationPatchResult = {
      version: 2,
      requestId: 'r',
      status: 'rejected',
      error: {
        code: 'ARTIFACT_UNREADABLE',
        message: 'waiting',
        details: { patentCaseCode: 'CONTENT_WAITING' },
      },
    }
    expect(revisionResultError(result)).toEqual({
      code: 'ARTIFACT_UNREADABLE',
      message: 'waiting',
      details: { patentCaseCode: 'CONTENT_WAITING' },
    })
    const mappings: readonly [string, string][] = [
      ['SERVICE_UNAVAILABLE', 'error.serviceUnavailable'],
      ['AUTHORIZATION_DENIED', 'error.accessDenied'],
      ['AUTHENTICATION_REQUIRED', 'error.accessDenied'],
      ['CASE_NOT_ADOPTED', 'error.caseNotAdopted'],
      ['CONTENT_WAITING', 'error.contentWaiting'],
      ['FORMAT_UNSUPPORTED', 'error.formatUnsupported'],
      ['TOOL_NOT_ADAPTED', 'error.toolNotAdapted'],
    ]
    for (const [patentCaseCode, key] of mappings) {
      expect(errorCopyKey({
        code: 'ARTIFACT_UNREADABLE',
        message: '',
        details: { patentCaseCode },
      })).toBe(key)
    }
    expect(errorCopyKey({ code: 'PROJECT_REQUIRED', message: '' })).toBe('error.projectRequired')
    expect(errorCopyKey({ code: 'PROJECT_AMBIGUOUS', message: '' })).toBe('error.projectAmbiguous')
    expect(errorCopyKey({ code: 'PROJECT_NOT_FOUND', message: '' })).toBe('error.projectNotFound')
    expect(errorCopyKey({
      code: 'ARTIFACT_UNREADABLE',
      message: '',
      details: { patentCaseCode: 'FUTURE_CASE_CODE' },
    })).toBe('error.artifactCorrupt')
    expect(revisionErrorKey({
      code: 'OPERATION_NOT_ALLOWED',
      message: '',
      details: { patentCaseCode: 'SERVICE_UNAVAILABLE' },
    })).toBe('error.serviceUnavailable')
  })

  it('lists editable annotations, anchors, components, views, and numeral positions with fallbacks', () => {
    const snapshot = makeSnapshot()
    expect(editableAnnotations({ ...snapshot, figureId: 'missing' as FigureCaseSnapshot['figureId'] })).toEqual([])
    const figure = snapshot.pdir.semantic.figures[0]!
    const annotations: Annotation[] = [
      {
        id: 'text-annotation' as Annotation['id'],
        groupId: 'g-text' as Annotation['groupId'],
        kind: 'text',
        target: { kind: 'view', viewId: VIEW_ID },
        text: 'note',
        evidence: [],
      },
      {
        id: 'relation-annotation' as Annotation['id'],
        groupId: 'g-rel' as Annotation['groupId'],
        kind: 'numeral',
        target: { kind: 'relation', viewId: VIEW_ID, relationId: RELATION_ID },
        text: '2',
        evidence: [],
      },
      {
        id: 'missing-component' as Annotation['id'],
        groupId: 'g-missing' as Annotation['groupId'],
        kind: 'numeral',
        target: { kind: 'component', viewId: VIEW_ID, componentId: 'ghost' as ComponentId },
        text: '3',
        evidence: [],
      },
      {
        id: 'missing-component-no-text' as Annotation['id'],
        groupId: 'g-missing-empty' as Annotation['groupId'],
        kind: 'numeral',
        target: { kind: 'component', viewId: VIEW_ID, componentId: 'ghost-2' as ComponentId },
        evidence: [],
      },
      {
        id: 'no-numeral-component' as Annotation['id'],
        groupId: 'g-no-numeral' as Annotation['groupId'],
        kind: 'numeral',
        target: { kind: 'component', viewId: VIEW_ID, componentId: COMPONENT_2 },
        text: '9',
        evidence: [],
      },
    ]
    const annotated = withComponents(withFigure(snapshot, [{ ...figure, annotations }]), [
      ...snapshot.pdir.semantic.document.components,
      { id: 'plain' as ComponentId, name: '无标号件', kind: 'structure', evidence: [] },
    ])
    expect(editableAnnotations(annotated).map(item => [String(item.id), item.text, item.label])).toEqual([
      ['missing-component', '3', '3'],
      ['missing-component-no-text', '', ''],
      ['no-numeral-component', '9', '2 弹簧'],
    ])

    expect(editableAnchors(snapshot, String(ANNOTATION_1))).toEqual([])
    expect(editableAnchors(withGeometry(snapshot, undefined), String(ANNOTATION_1))).toEqual([])
    expect(editableAnchors(annotated, 'absent')).toEqual([])
    expect(editableAnchors(annotated, 'relation-annotation')).toEqual([])
    const edited = makeEditableSnapshot()
    const geometry = edited.pdir.geometry!
    const anchorGeometry: Geometry = {
      ...geometry,
      anchors: [
        ...geometry.anchors,
        {
          id: 'hidden' as Geometry['anchors'][number]['id'],
          componentId: COMPONENT_1,
          viewId: VIEW_ID,
          visibility: 'occluded',
          source: 'auto',
          point: { xMm: 1, yMm: 2 },
        },
        {
          id: 'other-view' as Geometry['anchors'][number]['id'],
          componentId: COMPONENT_1,
          viewId: 'view-2' as ViewId,
          visibility: 'visible',
          source: 'auto',
          point: { xMm: 1, yMm: 2 },
        },
        {
          id: 'other-component' as Geometry['anchors'][number]['id'],
          componentId: COMPONENT_2,
          viewId: VIEW_ID,
          visibility: 'visible',
          source: 'auto',
          point: { xMm: 1, yMm: 2 },
        },
      ],
    }
    const anchorSnapshot = withGeometry(edited, anchorGeometry)
    expect(editableAnchors(anchorSnapshot, String(ANNOTATION_1)).map(anchor => anchor.id)).toEqual(['anchor-1'])

    expect(editableComponents({ ...snapshot, figureId: 'missing' as FigureCaseSnapshot['figureId'] })).toEqual([])
    expect(editableComponents(snapshot).map(component => String(component.id))).toEqual([COMPONENT_1, COMPONENT_2])
    expect(editableViews({ ...snapshot, figureId: 'missing' as FigureCaseSnapshot['figureId'] })).toEqual([])
    expect(editableViews(snapshot).map(view => String(view.id))).toEqual([VIEW_ID])

    expect(annotationPosition(withGeometry(snapshot, undefined), String(ANNOTATION_1))).toBeUndefined()
    expect(annotationPosition(edited, 'missing')).toBeUndefined()
    const nonTextElement: Geometry['elements'][number] = {
      id: 'annotation-line',
      owner: { kind: 'annotation', id: ANNOTATION_1 },
      viewId: VIEW_ID,
      role: 'numeral',
      shape: { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 1, yMm: 1 } },
      appearance: { stylePointer: '/lineWidthsMm/outline' },
    }
    expect(annotationPosition(withGeometry(edited, { ...geometry, elements: [nonTextElement] }), String(ANNOTATION_1)))
      .toBeUndefined()
    const decimalElement: Geometry['elements'][number] = {
      id: 'annotation-decimal',
      owner: { kind: 'annotation', id: ANNOTATION_1 },
      viewId: VIEW_ID,
      role: 'numeral',
      shape: { kind: 'text', origin: { xMm: 10.06, yMm: 50.04 }, text: '1' },
      appearance: { stylePointer: '/fonts/bodyMm' },
    }
    const decimalSnapshot = withGeometry(edited, { ...geometry, elements: [decimalElement] })
    expect(annotationPosition(decimalSnapshot, String(ANNOTATION_1))).toEqual({ xMm: 10.1, yMm: 50 })
  })

  it('maps every client error code and capability/status key', () => {
    const codes: readonly [WorkbenchClientError['code'], string][] = [
      ['TIMEOUT', 'error.timeout'],
      ['NETWORK', 'error.network'],
      ['CASE_NOT_FOUND', 'error.caseNotFound'],
      ['FIGURE_NOT_FOUND', 'error.figureNotFound'],
      ['INVALID_CASE_ID', 'error.invalidRequest'],
      ['INVALID_FIGURE_ID', 'error.invalidRequest'],
      ['PATH_NOT_ALLOWED', 'error.invalidRequest'],
      ['CROSS_CASE_REFERENCE', 'error.invalidRequest'],
      ['INVALID_INPUT', 'error.invalidRequest'],
      ['INVALID_ANCHOR', 'error.invalidRequest'],
      ['ANCHOR_NOT_VISIBLE', 'error.invalidRequest'],
      ['EMPTY_NAME', 'error.invalidRequest'],
      ['OPERATION_NOT_ALLOWED', 'error.invalidRequest'],
      ['APPROVAL_REQUIRED', 'error.invalidRequest'],
      ['ARTIFACT_UNREADABLE', 'error.artifactCorrupt'],
      ['SVG_HASH_MISMATCH', 'error.artifactCorrupt'],
      ['STALE_VERSION', 'error.versionMismatch'],
      ['CONFLICT', 'error.versionMismatch'],
      ['UNKNOWN' as WorkbenchErrorCode, 'error.generic'],
    ]
    for (const [code, key] of codes) expect(errorCopyKey({ code, message: '' }), code).toBe(key)

    const capabilityNames: readonly WorkbenchCapabilityName[] = [
      'read-only',
      'cad-source-review-threads',
      'restricted-edit',
      'b3-reduced-copy-review',
      'b4-finished-document-review',
      'd4-coverage-matrix',
      'mechanical-structure',
      'mechanical-assembly',
      'electronic-delivery',
      'native-xml-delivery',
    ]
    for (const name of capabilityNames) {
      expect(capabilityLabelKey(name)).toMatch(/^capability\./u)
      expect(capabilityReasonKey(name)).toMatch(/^capability\./u)
    }
    expect(capabilityLabelKey('cad-source-review-threads')).toBe('capability.cad-source-review-threads')
    expect(capabilityLabelKey('unknown' as WorkbenchCapabilityName)).toBe('capability.reason.other')
    expect(capabilityReasonKey('read-only')).toBe('capability.reason.other')
    expect(capabilityReasonKey('electronic-delivery')).toBe('capability.reason.other')
    expect(capabilityReasonKey('d4-coverage-matrix')).toBe('capability.reason.d4')

    expect(statusLabelKey('passed')).toBe('status.passed')
    expect(statusLabelKey('failed')).toBe('status.failed')
    expect(statusLabelKey('not_assessed')).toBe('status.not_assessed')
    expect(statusLabelKey('not_applicable')).toBe('status.not_applicable')
    expect(statusLabelKey('not_recorded')).toBe('status.notRecorded')
    expect(statusLabelKey('unknown' as never)).toBe('status.notRecorded')
    expect(CHECK_ROWS.length).toBeGreaterThan(0)
  })

  it('orders PDIR component trees, relations, and display labels', () => {
    const snapshot = makeSnapshot()
    const base = snapshot.pdir.semantic.document.components
    const components: Component[] = [
      { id: 'b' as ComponentId, name: '乙', numeral: '10', kind: 'structure', evidence: [] },
      { id: 'a' as ComponentId, name: '甲', numeral: '2', kind: 'structure', evidence: [] },
      { id: 'd' as ComponentId, name: 'Alpha', numeral: '2', kind: 'moving', parent: 'a' as ComponentId, evidence: [] },
      { id: 'e' as ComponentId, name: 'Beta', numeral: '2', kind: 'moving', parent: 'a' as ComponentId, evidence: [] },
      { id: 'c' as ComponentId, name: '无号', kind: 'structure', parent: 'a' as ComponentId, evidence: [] },
      { id: 'self' as ComponentId, name: '自身', kind: 'structure', parent: 'self' as ComponentId, evidence: [] },
      { id: 'outside' as ComponentId, name: '外部父', kind: 'structure', parent: 'ghost-parent' as ComponentId, evidence: [] },
      ...base.map(component => ({ ...component, name: component.name.replace('壳体', '壳体').replace('弹簧', '弹簧') })),
    ]
    const treeSnapshot = withComponents(snapshot, components)
    const tree = pdirComponentTree(treeSnapshot)
    expect(tree.map(node => String(node.component.id))).toContain('a')
    const aNode = tree.find(node => String(node.component.id) === 'a')!
    expect(aNode.children.map(child => child.component.name)).toEqual(['无号', 'Alpha', 'Beta'])
    expect(tree.find(node => String(node.component.id) === 'self')).toBeTruthy()
    expect(tree.find(node => String(node.component.id) === 'outside')).toBeTruthy()
    expect(pdirComponentTree({ ...snapshot, figureId: 'missing' as FigureCaseSnapshot['figureId'] })).toEqual([])

    expect(pdirFigureRelations({ ...snapshot, figureId: 'missing' as FigureCaseSnapshot['figureId'] })).toEqual([])
    expect(pdirFigureRelations(snapshot).map(relation => String(relation.id))).toEqual([RELATION_ID])
    const relation = snapshot.pdir.semantic.document.relations[0]!
    expect(relationLabel(snapshot, relation)).toBe('1 壳体 → 2 弹簧 (supports)')
    const ghostRelation = { ...relation, source: 'ghost' as ComponentId, target: 'ghost-2' as ComponentId }
    expect(relationLabel(snapshot, ghostRelation)).toBe('? → ? (supports)')
    expect(componentDisplayLabel(undefined)).toBe('?')
    expect(componentDisplayLabel({ id: 'plain' as ComponentId, name: '件', kind: 'structure', evidence: [] })).toBe('件')
    expect(componentDisplayLabel(base[0])).toBe('1 壳体')
    expect(applicationLabelKey('utility_model')).toBe('application.utility_model')
    expect(applicationLabelKey('invention')).toBe('application.invention')
    expect(svgDataUrl('<svg/>')).toContain(encodeURIComponent('<svg/>'))
    const media = makeMedia(snapshot)
    expect(mediaMatchesSnapshot(snapshot, media)).toBe(true)
    expect(mediaMatchesSnapshot(snapshot, { ...media, artifactRef: 'other' })).toBe(false)
    expect(mediaMatchesSnapshot(snapshot, { ...media, artifactDigest: 'other' })).toBe(false)
    expect(mediaMatchesSnapshot(snapshot, { ...media, svgSha256: 'other' })).toBe(false)
  })

  it('clamps highlight boxes and computes component boxes for every shape kind', () => {
    const geometry = makeSnapshot().pdir.geometry!
    expect(highlightBox({ xMm: 10, yMm: 10, widthMm: 20, heightMm: 20 }, { ...geometry, widthMm: 0 })).toBeUndefined()
    expect(highlightBox({ xMm: 10, yMm: 10, widthMm: 20, heightMm: 20 }, { ...geometry, heightMm: 0 })).toBeUndefined()
    expect(highlightBox({ xMm: 0, yMm: 0, widthMm: 0, heightMm: 10 }, geometry)).toBeUndefined()
    expect(highlightBox({ xMm: 0, yMm: 0, widthMm: 10, heightMm: 0 }, geometry)).toBeUndefined()
    expect(highlightBox({ xMm: -5, yMm: -5, widthMm: 200, heightMm: 200 }, geometry)).toEqual({
      leftPercent: 0,
      topPercent: 0,
      widthPercent: 100,
      heightPercent: 100,
    })

    expect(componentHighlightBox(withGeometry(makeSnapshot(), undefined), String(COMPONENT_1))).toBeUndefined()
    expect(componentHighlightBox(geometryWith([]), String(COMPONENT_1))).toBeUndefined()

    const shapes: readonly Geometry['elements'][number]['shape'][] = [
      { kind: 'line', from: { xMm: 5, yMm: 6 }, to: { xMm: 15, yMm: 16 } },
      { kind: 'polyline', closed: false, points: [{ xMm: 2, yMm: 3 }, { xMm: 8, yMm: 9 }] },
      { kind: 'text', origin: { xMm: 20, yMm: 22 }, text: '1' },
      { kind: 'circle', center: { xMm: 40, yMm: 40 }, radiusMm: 5 },
      { kind: 'path', d: 'M 0 0 L 1 1' },
      { kind: 'raw', svg: '<svg/>' },
    ]
    for (const shape of shapes) {
      const snapshot = geometryWith([geometryElement('shape', COMPONENT_1, shape)])
      const box = componentHighlightBox(snapshot, String(COMPONENT_1))
      if (shape.kind === 'path' || shape.kind === 'raw') expect(box, shape.kind).toBeUndefined()
      else expect(box, shape.kind).toBeDefined()
    }
    const fallback = geometryWith([
      geometryElement('leader', COMPONENT_1, { kind: 'line', from: { xMm: 0, yMm: 0 }, to: { xMm: 4, yMm: 4 } }, 'leader'),
      geometryElement('numeral', COMPONENT_1, { kind: 'line', from: { xMm: 80, yMm: 80 }, to: { xMm: 90, yMm: 90 } }, 'numeral'),
      geometryElement('outline', COMPONENT_1, { kind: 'line', from: { xMm: 10, yMm: 10 }, to: { xMm: 20, yMm: 20 } }),
    ])
    const visibleBox = componentHighlightBox(fallback, String(COMPONENT_1))
    expect(visibleBox).toMatchObject({ leftPercent: 8.5, topPercent: 10.625 })

    const onlyHidden = geometryWith([
      geometryElement('leader-only', COMPONENT_1, { kind: 'line', from: { xMm: 10, yMm: 10 }, to: { xMm: 30, yMm: 30 } }, 'leader'),
    ], [{
      id: 'anchor' as Geometry['anchors'][number]['id'],
      componentId: COMPONENT_1,
      viewId: VIEW_ID,
      visibility: 'visible',
      source: 'auto',
      point: { xMm: 50, yMm: 50 },
    }, {
      id: 'anchor-other' as Geometry['anchors'][number]['id'],
      componentId: COMPONENT_2,
      viewId: VIEW_ID,
      visibility: 'visible',
      source: 'auto',
      point: { xMm: 0, yMm: 0 },
    }])
    expect(componentHighlightBox(onlyHidden, String(COMPONENT_1))).toBeDefined()

    const nanPoint = { xMm: Number.NaN, yMm: 0 }
    for (const shape of [
      { kind: 'line' as const, from: nanPoint, to: { xMm: 0, yMm: 0 } },
      { kind: 'line' as const, from: { xMm: 0, yMm: Number.NaN }, to: { xMm: 0, yMm: 0 } },
      { kind: 'line' as const, from: { xMm: 0, yMm: 0 }, to: nanPoint },
      { kind: 'line' as const, from: { xMm: 0, yMm: 0 }, to: { xMm: 0, yMm: Number.NaN } },
    ]) {
      expect(componentHighlightBox(geometryWith([geometryElement('nan', COMPONENT_1, shape)]), String(COMPONENT_1)))
        .toBeUndefined()
    }
  })
})
