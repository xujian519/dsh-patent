// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  AnnotationPatchRequest,
  CaseSummary,
  FigureCaseSnapshot,
  FigureIssue,
  ProjectFigureCaseSnapshot,
  ProjectRef,
  RevisionApprovalRequest,
  WorkbenchFigureChecks,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from '@deepseek-ai/dsh-patent-workbench/types'

type FigureCheckReport = WorkbenchFigureChecks['renderCheck']
type FigureCheckStatus = FigureCheckReport['status']
import { WorkbenchView, type WorkbenchViewProps } from '../src/client/WorkbenchView.tsx'
import { createWorkbenchApi, type PatentWorkbenchRemoteFace } from '../src/client/remote-api.ts'
import { zh } from '../src/client/locales.ts'
import type {} from '../src/client/index.ts'
import {
  capabilityReasonKey,
  editableAnchors,
  editableAnnotations,
  annotationPosition,
  buildAnnotationPatchRequest,
  buildRevisionApprovalRequest,
  highlightBox,
  isSnapshotAwaitingApproval,
  revisionErrorKey,
  revisionResultError,
  type WorkbenchApi,
  type WorkbenchApiResult,
  type WorkbenchTranslate,
} from '../src/client/workbench-model.ts'

afterEach(cleanup)

const CASE_ID = 'case-a' as CaseSummary['caseId']
const FIGURE_ID = 'fig-1' as FigureCaseSnapshot['figureId']
const COMPONENT_1 = 'part-1' as FigureCaseSnapshot['pdir']['semantic']['document']['components'][number]['id']
const COMPONENT_2 = 'part-2' as FigureCaseSnapshot['pdir']['semantic']['document']['components'][number]['id']
const RELATION_ID = 'rel-1' as FigureCaseSnapshot['pdir']['semantic']['document']['relations'][number]['id']
const VIEW_ID = 'view-1' as NonNullable<FigureCaseSnapshot['pdir']['semantic']['figures'][number]['views'][number]['id']>

function report(status: FigureCheckStatus): FigureCheckReport {
  return { status, findings: [], assessmentIssues: [], summary: `${status} summary` }
}

function makeChecks(overrides: Partial<WorkbenchFigureChecks> = {}): WorkbenchFigureChecks {
  return {
    renderCheck: report('failed'),
    annotationCheck: report('passed'),
    analysisComparison: report('failed'),
    reproducibilityCheck: report('passed'),
    evidenceCheck: report('not_assessed'),
    ...overrides,
  }
}

function makeIssues(): FigureIssue[] {
  return [
    {
      version: 2,
      check: 'missing-mark',
      severity: 'blocking',
      status: 'failed',
      message: '标号 1（壳体） 在期望中出现，但图面没有对应文字',
      measured: { value: 1.4, unit: 'mm' },
      ruleSource: { ruleId: 'missing-mark', version: '1', citation: 'GB/T 4457.2-2003' },
      location: {
        figureNumber: 1,
        figureId: FIGURE_ID,
        viewId: VIEW_ID,
        componentId: COMPONENT_1,
        numeral: '1',
        specParagraph: '具体实施方式#1',
        region: { xMm: 10, yMm: 10, widthMm: 20, heightMm: 20 },
      },
      locatable: true,
    },
    {
      version: 2,
      check: 'render-check',
      severity: 'advisory',
      status: 'failed',
      message: '仅定位到图号的发现',
      ruleSource: { ruleId: 'render-check', version: '1' },
      location: { figureNumber: 1, figureId: FIGURE_ID },
      locatable: true,
    },
    {
      version: 2,
      check: 'analysis-comparison',
      severity: 'blocking',
      status: 'failed',
      message: '存在同号图',
      location: { figureNumber: 1, figureId: FIGURE_ID },
      locatable: false,
      locationProblem: '存在同号图，无法唯一定位',
    },
  ]
}

function makeSummary(overrides: Partial<CaseSummary> = {}): CaseSummary {
  return {
    version: 2,
    caseId: CASE_ID,
    title: '一种弹簧限位装置',
    applicationType: 'utility_model',
    figureNumbers: [1],
    abstractFigureNumber: 1,
    currentVersions: [{
      figureNumber: 1,
      figureId: FIGURE_ID,
      artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
      artifactDigest: 'b'.repeat(64),
    }],
    capabilities: [
      { name: 'read-only', available: true },
      { name: 'restricted-edit', available: false, reason: '受限标注编辑尚未上线' },
      { name: 'b3-reduced-copy-review', available: false, reason: '仅预览' },
      { name: 'b4-finished-document-review', available: false, reason: '未复核' },
      { name: 'd4-coverage-matrix', available: false, reason: '未实现' },
    ],
    limitations: ['仅预览'],
    ...overrides,
  }
}

function makeSnapshot(overrides: Partial<FigureCaseSnapshot> = {}): FigureCaseSnapshot {
  const snapshot: FigureCaseSnapshot = {
    version: 2,
    caseId: CASE_ID,
    figureId: FIGURE_ID,
    figureNumber: 1,
    artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
    artifactDigest: 'b'.repeat(64),
    evidenceGrade: 'pdir',
    abstractFigure: true,
    pdir: {
      semantic: {
        document: {
          version: 1,
          caseId: CASE_ID,
          applicationType: 'utility_model',
          sources: [],
          components: [
            {
              id: COMPONENT_1,
              name: '壳体',
              numeral: '1',
              kind: 'structure',
              evidence: [],
            },
            {
              id: COMPONENT_2,
              name: '弹簧',
              numeral: '2',
              kind: 'structure',
              parent: COMPONENT_1,
              evidence: [],
            },
          ],
          relations: [{
            id: RELATION_ID,
            source: COMPONENT_1,
            target: COMPONENT_2,
            kind: 'supports',
            direction: 'directed',
            evidence: [],
          }],
        },
        figures: [{
          id: FIGURE_ID,
          number: 1,
          typeId: 'mechanical.section',
          views: [{
            id: VIEW_ID,
            kind: 'primary',
            name: '主视图',
            projection: 'first-angle',
            evidence: [],
          }],
          components: [COMPONENT_1, COMPONENT_2],
          relations: [RELATION_ID],
          payload: { version: 1, dot: '' },
          annotations: [],
          constraints: [],
          issues: [],
        }],
      },
      geometry: {
        figureId: FIGURE_ID,
        widthMm: 100,
        heightMm: 80,
        anchors: [],
        elements: [
          {
            id: 'outline-1',
            owner: { kind: 'component', id: COMPONENT_1 },
            viewId: VIEW_ID,
            role: 'outline',
            shape: {
              kind: 'polyline',
              closed: true,
              points: [{ xMm: 10, yMm: 10 }, { xMm: 30, yMm: 10 }, { xMm: 30, yMm: 30 }, { xMm: 10, yMm: 30 }],
            },
            appearance: { stylePointer: '/lineWidthsMm/outline' },
          },
          {
            id: 'outline-2',
            owner: { kind: 'component', id: COMPONENT_2 },
            viewId: VIEW_ID,
            role: 'outline',
            shape: {
              kind: 'polyline',
              closed: true,
              points: [{ xMm: 45, yMm: 10 }, { xMm: 65, yMm: 10 }, { xMm: 65, yMm: 30 }, { xMm: 45, yMm: 30 }],
            },
            appearance: { stylePointer: '/lineWidthsMm/outline' },
          },
        ],
      },
      semanticDigest: 'd'.repeat(64),
      sourceDigest: 'e'.repeat(64),
      figureSourceDigest: 'f'.repeat(64),
    },
    svgSha256: 'c'.repeat(64),
    checkedSvgSha256: 'c'.repeat(64),
    media: { kind: 'svg', mediaType: 'image/svg+xml', sha256: 'c'.repeat(64), bytes: 100 },
    checks: makeChecks(),
    issues: makeIssues(),
    sourceDigests: [
      { role: 'input', mediaType: 'application/json', sha256: '1'.repeat(64), present: true },
    ],
    capabilities: [
      { name: 'read-only', available: true },
      { name: 'b3-reduced-copy-review', available: false, reason: '仅预览' },
    ],
    ...overrides,
  }
  return snapshot
}

const ANNOTATION_1 = 'ann-1' as FigureCaseSnapshot['pdir']['semantic']['figures'][number]['annotations'][number]['id']
const ANNOTATION_GROUP_1 = 'ann-group-1' as FigureCaseSnapshot['pdir']['semantic']['figures'][number]['annotations'][number]['groupId']
const ANCHOR_1 = 'anchor-1'

function editableSummary(): CaseSummary {
  return makeSummary({
    capabilities: [
      { name: 'read-only', available: true },
      { name: 'restricted-edit', available: true },
      { name: 'b3-reduced-copy-review', available: false, reason: '仅预览' },
    ],
  })
}

function makeEditableSnapshot(overrides: Partial<FigureCaseSnapshot> = {}): FigureCaseSnapshot {
  const base = makeSnapshot()
  const figure = base.pdir.semantic.figures[0]!
  const semantic = {
    ...base.pdir.semantic,
    figures: [{
      ...figure,
      annotations: [{
        id: ANNOTATION_1,
        groupId: ANNOTATION_GROUP_1,
        kind: 'numeral' as const,
        target: { kind: 'component' as const, viewId: VIEW_ID, componentId: COMPONENT_1 },
        text: '1',
        evidence: [],
      }],
    }],
  }
  const baseGeometry = base.pdir.geometry
  if (baseGeometry === undefined) throw new Error('fixture geometry missing')
  const geometry: NonNullable<FigureCaseSnapshot['pdir']['geometry']> = {
    ...baseGeometry,
    anchors: [{
      id: ANCHOR_1 as NonNullable<FigureCaseSnapshot['pdir']['geometry']>['anchors'][number]['id'],
      componentId: COMPONENT_1,
      viewId: VIEW_ID,
      visibility: 'visible' as const,
      source: 'auto' as const,
      point: { xMm: 12, yMm: 12 },
    }],
    elements: [
      ...baseGeometry.elements,
      {
        id: 'annotation-1-numeral',
        owner: { kind: 'annotation' as const, id: ANNOTATION_1 },
        viewId: VIEW_ID,
        role: 'numeral' as const,
        shape: { kind: 'text' as const, origin: { xMm: 10, yMm: 50 }, text: '1' },
        appearance: { stylePointer: '/fonts/bodyMm' },
      },
    ],
  }
  return makeSnapshot({
    pdir: {
      semantic,
      geometry,
      semanticDigest: base.pdir.semanticDigest,
      sourceDigest: base.pdir.sourceDigest,
      figureSourceDigest: base.pdir.figureSourceDigest,
    },
    capabilities: [
      { name: 'read-only', available: true },
      { name: 'restricted-edit', available: true },
    ],
    ...overrides,
  })
}

function makeMedia(snapshot: FigureCaseSnapshot): WorkbenchFigureMediaPayload {
  return {
    version: 2,
    caseId: CASE_ID,
    figureId: snapshot.figureId,
    figureNumber: snapshot.figureNumber,
    artifactRef: snapshot.artifactRef,
    artifactDigest: snapshot.artifactDigest,
    svgSha256: snapshot.svgSha256,
    mediaType: 'image/svg+xml',
    svgText: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80" viewBox="0 0 100 80"><rect x="10" y="10" width="20" height="20" fill="none" stroke="#000"/></svg>',
    bytes: 168,
  }
}

function paragraphResult(ref: string): WorkbenchSpecificationParagraph {
  const found = ref === '具体实施方式#1'
  return {
    version: 2,
    caseId: CASE_ID,
    paragraphRef: ref,
    found,
    ...(found ? { text: '壳体1支撑所述弹簧2。限位套3与弹簧2抵靠。' } : {}),
  }
}

function makeApi(options: {
  readonly summary?: CaseSummary
  readonly snapshot?: FigureCaseSnapshot
  readonly versions?: readonly WorkbenchFigureVersion[]
  readonly overrides?: Partial<WorkbenchApi>
} = {}): WorkbenchApi {
  const summary = options.summary ?? makeSummary()
  const snapshot = options.snapshot ?? makeSnapshot()
  const media = makeMedia(snapshot)
  const versions = options.versions ?? [{
    artifactRef: snapshot.artifactRef,
    artifactDigest: snapshot.artifactDigest,
    evidenceGrade: 'pdir',
    current: true,
  }]
  const project: ProjectRef = {
    matterId: `matter_${'a'.repeat(32)}` as ProjectRef['matterId'],
    projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'],
  }
  const api: WorkbenchApi = {
    listCases: vi.fn(async () => ({ ok: true as const, value: [summary] })),
    listProjects: vi.fn(async () => ({ ok: true as const, value: { supported: false, projects: [] } })),
    readCaseSummary: vi.fn(async () => ({ ok: true as const, value: summary })),
    listFigureVersions: vi.fn(async () => ({ ok: true as const, value: versions })),
    readFigureSnapshot: vi.fn(async () => ({ ok: true as const, value: snapshot })),
    readFigureVersionSnapshot: vi.fn(async () => ({ ok: true as const, value: snapshot })),
    readFigureMedia: vi.fn(async () => ({ ok: true as const, value: media })),
    readFigureVersionMedia: vi.fn(async () => ({ ok: true as const, value: media })),
    readSpecificationParagraph: vi.fn(async (_caseId: string, ref: string) => ({
      ok: true as const,
      value: paragraphResult(ref),
    })),
    applyAnnotationPatch: vi.fn(async () => ({
      ok: true as const,
      value: {
        version: 2 as const,
        requestId: 'patch-test',
        status: 'awaiting-approval' as const,
        approvalRequired: true,
        invalidatesApproval: true,
      },
    })),
    approveRevision: vi.fn(async () => ({
      ok: true as const,
      value: {
        version: 2 as const,
        requestId: 'approve-test',
        status: 'applied' as const,
        approvalRequired: false,
        invalidatesApproval: false,
      },
    })),
    readProjectCaseSummary: vi.fn(async () => ({
      ok: true as const,
      value: { ...summary, projectId: project.projectId },
    })),
    listProjectFigureVersions: vi.fn(async () => ({
      ok: true as const,
      value: versions.map(version => ({ ...version, projectId: project.projectId })),
    })),
    readProjectFigureSnapshot: vi.fn(async () => ({
      ok: true as const,
      value: { ...snapshot, projectId: project.projectId },
    })),
    readProjectFigureVersionSnapshot: vi.fn(async () => ({
      ok: true as const,
      value: { ...snapshot, projectId: project.projectId },
    })),
    readProjectFigureMedia: vi.fn(async () => ({
      ok: true as const,
      value: { ...media, projectId: project.projectId },
    })),
    readProjectFigureVersionMedia: vi.fn(async () => ({
      ok: true as const,
      value: { ...media, projectId: project.projectId },
    })),
    readProjectSpecificationParagraph: vi.fn(async (_ref: ProjectRef, ref: string) => ({
      ok: true as const,
      value: { ...paragraphResult(ref), projectId: project.projectId },
    })),
    applyProjectAnnotationPatch: vi.fn(async () => ({
      ok: true as const,
      value: {
        version: 2 as const,
        requestId: 'project-patch-test',
        projectId: project.projectId,
        status: 'awaiting-approval' as const,
        approvalRequired: true,
        invalidatesApproval: true,
      },
    })),
    approveProjectRevision: vi.fn(async () => ({
      ok: true as const,
      value: {
        version: 2 as const,
        requestId: 'project-approve-test',
        projectId: project.projectId,
        status: 'applied' as const,
        approvalRequired: false,
        invalidatesApproval: false,
      },
    })),
    ...options.overrides,
  }
  return api
}

function renderView(api: WorkbenchApi, options: {
  readonly narrow?: boolean
  readonly t?: WorkbenchTranslate
} = {}): void {
  const props: WorkbenchViewProps = {
    api,
    useMediaQuery: () => options.narrow === true,
    t: options.t ?? makeTranslate(zh),
  }
  render(<WorkbenchView {...props} />)
}

describe('WorkbenchView', () => {
  it('opens the case, renders PDIR/checks/capabilities, and locates a clicked issue on figure and specification', async () => {
    const api = makeApi({
      summary: makeSummary({
        capabilities: [
          { name: 'read-only', available: true },
          { name: 'restricted-edit', available: false },
          { name: 'b3-reduced-copy-review', available: false },
          { name: 'b4-finished-document-review', available: false },
          { name: 'd4-coverage-matrix', available: false },
        ],
      }),
    })
    renderView(api)
    await screen.findByTestId('case-case-a')
    await screen.findByTestId('figure-frame')
    expect(screen.getByTestId('pdir-parts').textContent).toContain('壳体')
    expect(screen.getByTestId('pdir-relations').textContent).toContain('supports')
    expect(screen.getByTestId('check-renderCheck').getAttribute('data-status')).toBe('failed')
    expect(screen.getByTestId('check-annotationCheck').getAttribute('data-status')).toBe('passed')
    expect(screen.getByTestId('check-deliveryReview').getAttribute('data-status')).toBe('not_assessed')
    expect(screen.getByTestId('capabilities').textContent).toContain('B3')
    expect(screen.getByTestId('capabilities').querySelector('[data-capability="b3-reduced-copy-review"]')
      ?.getAttribute('data-available')).toBe('false')
    expect(screen.getByTestId('capabilities').querySelector('[data-capability="read-only"]')
      ?.getAttribute('data-available')).toBe('true')

    fireEvent.click(screen.getByTestId('issue-0'))
    await waitFor(() => { expect(screen.getByTestId('highlighted-part')).toBeTruthy() })
    expect(screen.getByTestId('highlighted-part').getAttribute('data-component-id')).toBe('part-1')
    expect(await screen.findByTestId('spec-reference')).toBeTruthy()
    expect(screen.getByTestId('spec-reference').textContent).toBe('[具体实施方式#1]')
    expect(screen.getByTestId('spec-text').textContent).toContain('壳体1支撑所述弹簧2')
    expect(screen.getByTestId('issue-detail').textContent).toContain('实测值：1.4 mm')
    expect(screen.getByTestId('issue-detail').textContent).toContain('GB/T 4457.2-2003')
    expect(screen.getByTestId('pdir-component-part-1').getAttribute('aria-pressed')).toBe('true')
    expect(api.readSpecificationParagraph).toHaveBeenCalledWith('case-a', '具体实施方式#1', expect.any(AbortSignal))
  })

  it('supports original, abstract, and reduced previews with the same SVG bytes and zoom controls', async () => {
    const api = makeApi()
    renderView(api)
    await screen.findByTestId('figure-frame')
    const originalSrc = screen.getByRole('img').getAttribute('src')
    fireEvent.click(screen.getByTestId('figure-mode-abstract'))
    expect(screen.getByTestId('abstract-preview')).toBeTruthy()
    expect(screen.getByRole('img').getAttribute('src')).toBe(originalSrc)
    fireEvent.click(screen.getByTestId('figure-mode-reduced'))
    expect(screen.getByTestId('reduced-preview')).toBeTruthy()
    expect(screen.getByText(/缩印预览仅作视觉辅助/)).toBeTruthy()
    expect(screen.getByRole('img').getAttribute('src')).toBe(originalSrc)
    fireEvent.click(screen.getByTestId('zoom-in'))
    fireEvent.click(screen.getByTestId('zoom-in'))
    expect(screen.getByTestId('zoom-value').textContent).toBe('150%')
    fireEvent.click(screen.getByTestId('zoom-reset'))
    expect(screen.getByTestId('zoom-value').textContent).toBe('100%')
  })

  it('opens the designated abstract figure from the non-current notice and loads historical versions', async () => {
    const current = makeSnapshot({ abstractFigure: false })
    const secondFigure = 'fig-2' as FigureCaseSnapshot['figureId']
    const abstractSnapshot = makeSnapshot({
      figureId: secondFigure,
      figureNumber: 2,
      artifactRef: `drawing_artifact@${'2'.repeat(64)}`,
      artifactDigest: '3'.repeat(64),
      svgSha256: '4'.repeat(64),
      checkedSvgSha256: '4'.repeat(64),
      media: { kind: 'svg', mediaType: 'image/svg+xml', sha256: '4'.repeat(64), bytes: 100 },
    })
    const abstractMedia = makeMedia(abstractSnapshot)
    const summary = makeSummary({
      figureNumbers: [1, 2],
      abstractFigureNumber: 2,
      currentVersions: [
        ...makeSummary().currentVersions,
        {
          figureNumber: 2,
          figureId: secondFigure,
          artifactRef: abstractSnapshot.artifactRef,
          artifactDigest: abstractSnapshot.artifactDigest,
        },
      ],
    })
    const api = makeApi({
      summary,
      snapshot: current,
      overrides: {
        readFigureSnapshot: vi.fn(async (_caseId: string, figureId: string) => {
          if (figureId === 'fig-2') return { ok: true as const, value: abstractSnapshot }
          return { ok: true as const, value: current }
        }),
        readFigureMedia: vi.fn(async (_caseId: string, figureId: string) => {
          if (figureId === 'fig-2') return { ok: true as const, value: abstractMedia }
          return { ok: true as const, value: makeMedia(current) }
        }),
      },
    })
    renderView(api)
    await screen.findByTestId('figure-frame')
    fireEvent.click(screen.getByTestId('figure-mode-abstract'))
    expect(screen.getByTestId('abstract-not-current').textContent).toContain('图 2')
    fireEvent.click(screen.getByRole('button', { name: '查看摘要图' }))
    await waitFor(() => {
      expect(api.readFigureSnapshot).toHaveBeenCalledWith('case-a', 'fig-2', expect.any(AbortSignal))
    })
    await screen.findByTestId('abstract-preview')
  })

  it('loads an older immutable version from the version selector', async () => {
    const current = makeSnapshot()
    const oldRef = `drawing_artifact@${'9'.repeat(64)}`
    const oldSnapshot = makeSnapshot({
      artifactRef: oldRef,
      artifactDigest: '8'.repeat(64),
      svgSha256: '7'.repeat(64),
      checkedSvgSha256: '7'.repeat(64),
      media: { kind: 'svg', mediaType: 'image/svg+xml', sha256: '7'.repeat(64), bytes: 100 },
    })
    const oldMedia = makeMedia(oldSnapshot)
    const api = makeApi({
      snapshot: current,
      versions: [
        { artifactRef: current.artifactRef, artifactDigest: current.artifactDigest, evidenceGrade: 'pdir', current: true },
        { artifactRef: oldRef, artifactDigest: oldSnapshot.artifactDigest, evidenceGrade: 'pdir', current: false },
      ],
      overrides: {
        readFigureVersionSnapshot: vi.fn(async () => ({ ok: true as const, value: oldSnapshot })),
        readFigureVersionMedia: vi.fn(async () => ({ ok: true as const, value: oldMedia })),
      },
    })
    renderView(api)
    await screen.findByTestId('figure-frame')
    fireEvent.change(screen.getByTestId('version-select'), { target: { value: oldRef } })
    await waitFor(() => {
      expect(api.readFigureVersionSnapshot).toHaveBeenCalledWith('case-a', 'fig-1', oldRef, expect.any(AbortSignal))
      expect(api.readFigureVersionMedia).toHaveBeenCalledWith('case-a', 'fig-1', oldRef, expect.any(AbortSignal))
    })
  })

  it('reports missing geometry and non-locatable or specification-less issues without fake references', async () => {
    const issueNotLocatable: FigureIssue = {
      version: 2,
      check: 'missing-mark',
      severity: 'blocking',
      status: 'failed',
      message: '同号图问题',
      location: { figureNumber: 1, figureId: FIGURE_ID },
      locatable: false,
      locationProblem: '存在同号图，无法唯一定位',
    }
    const issueMissingSpec: FigureIssue = {
      version: 2,
      check: 'missing-mark',
      severity: 'blocking',
      status: 'failed',
      message: '正文定位缺失的问题',
      location: { figureNumber: 1, figureId: FIGURE_ID, specParagraph: '具体实施方式#99' },
      locatable: true,
    }
    const snapshot = makeSnapshot({
      pdir: {
        semantic: makeSnapshot().pdir.semantic,
        semanticDigest: 'd'.repeat(64),
        sourceDigest: 'e'.repeat(64),
        figureSourceDigest: 'f'.repeat(64),
      },
      issues: [issueNotLocatable, issueMissingSpec],
    })
    const api = makeApi({ snapshot })
    renderView(api)
    await screen.findByTestId('figure-frame')
    expect(screen.getByTestId('geometry-missing')).toBeTruthy()
    fireEvent.click(screen.getByTestId('issue-0'))
    expect(screen.getByTestId('issue-not-locatable').textContent).toContain('存在同号图，无法唯一定位')
    expect(screen.queryByTestId('highlighted-part')).toBeNull()
    fireEvent.click(screen.getByTestId('issue-1'))
    await waitFor(() => {
      expect(screen.getByTestId('issue-spec-unavailable')).toBeTruthy()
    })
    expect(screen.queryByTestId('spec-reference')).toBeNull()
    expect(screen.getByTestId('figure-only-location')).toBeTruthy()
  })

  it('shows localized timeout, network, case-not-found, and version-mismatch errors without false passes', async () => {
    const timeoutApi = makeApi({
      overrides: {
        listCases: vi.fn(async () => ({ ok: false as const, error: { code: 'TIMEOUT' as const, message: 'timeout' } })),
      },
    })
    renderView(timeoutApi)
    expect(await screen.findByText('加载超时，请重试')).toBeTruthy()
    expect(screen.queryByTestId('checks')).toBeNull()
    cleanup()

    const networkApi = makeApi({
      overrides: {
        readFigureSnapshot: vi.fn(async () => ({ ok: false as const, error: { code: 'NETWORK' as const, message: '500' } })),
      },
    })
    renderView(networkApi)
    expect(await screen.findByTestId('figure-error')).toBeTruthy()
    expect(screen.getByTestId('figure-error').textContent).toContain('网络或接口错误，请重试')
    expect(screen.getByTestId('issues-error').textContent).toContain('网络或接口错误，请重试')
    expect(screen.queryByTestId('checks')).toBeNull()
    cleanup()

    const missingCaseApi = makeApi({
      overrides: {
        readCaseSummary: vi.fn(async () => ({ ok: false as const, error: { code: 'CASE_NOT_FOUND' as const, message: 'missing' } })),
      },
    })
    renderView(missingCaseApi)
    expect((await screen.findAllByText('案件未找到')).length).toBeGreaterThan(0)
    cleanup()

    const snapshot = makeSnapshot()
    const mismatched = { ...makeMedia(snapshot), artifactRef: `drawing_artifact@${'f'.repeat(64)}` }
    const mismatchApi = makeApi({
      overrides: {
        readFigureMedia: vi.fn(async () => ({ ok: true as const, value: mismatched })),
      },
    })
    renderView(mismatchApi)
    expect(await screen.findByTestId('figure-media-error')).toBeTruthy()
    expect(screen.getByTestId('figure-media-error').textContent).toContain('版本不一致，请重新生成')
  })

  it('shows actionable managed-case errors from protocol details', async () => {
    const waiting = makeApi({
      overrides: {
        readFigureSnapshot: vi.fn(async () => ({
          ok: false as const,
          error: {
            code: 'ARTIFACT_UNREADABLE' as const,
            message: 'waiting',
            details: { patentCaseCode: 'CONTENT_WAITING' },
          },
        })),
      },
    })
    renderView(waiting)
    expect(await screen.findByTestId('figure-error')).toBeTruthy()
    expect(screen.getByTestId('figure-error').textContent).toContain(zh['error.contentWaiting'])
    cleanup()

    const denied = makeApi({
      overrides: {
        readCaseSummary: vi.fn(async () => ({
          ok: false as const,
          error: {
            code: 'OPERATION_NOT_ALLOWED' as const,
            message: 'denied',
            details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
          },
        })),
      },
    })
    renderView(denied)
    expect((await screen.findAllByText(zh['error.accessDenied'])).length).toBeGreaterThan(0)
  })

  it('sends a position move, anchor move, relabel, view rename, and numeral-group removal through the restricted API', async () => {
    const snapshot = makeEditableSnapshot()
    const apply = vi.fn(async (_request: AnnotationPatchRequest) => ({
      ok: true as const,
      value: {
        version: 2 as const,
        requestId: 'patch-test',
        status: 'awaiting-approval' as const,
        artifactRef: snapshot.artifactRef,
        artifactDigest: snapshot.artifactDigest,
        approvalRequired: true,
        invalidatesApproval: true,
      },
    }))
    const api = makeApi({
      summary: editableSummary(),
      snapshot,
      overrides: { applyAnnotationPatch: apply },
    })
    renderView(api)
    await screen.findByTestId('edit-panel')
    expect(screen.getByTestId('approval-pending')).toBeTruthy()
    expect(screen.getByTestId<HTMLSelectElement>('edit-annotation').value).toBe(String(ANNOTATION_1))
    expect(screen.getByTestId<HTMLSelectElement>('edit-anchor').value).toBe(ANCHOR_1)
    await waitFor(() => {
      expect(screen.getByTestId<HTMLInputElement>('edit-x').value).toBe('10')
      expect(screen.getByTestId<HTMLInputElement>('edit-y').value).toBe('50')
    })

    fireEvent.change(screen.getByTestId('edit-x'), { target: { value: '20' } })
    fireEvent.change(screen.getByTestId('edit-y'), { target: { value: '62' } })
    fireEvent.click(screen.getByTestId('edit-move-position'))
    await waitFor(() => { expect(apply).toHaveBeenCalledTimes(1) })
    expect(apply.mock.calls[0]?.[0]).toMatchObject({
      version: 2,
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      artifactRef: snapshot.artifactRef,
      artifactDigest: snapshot.artifactDigest,
      svgSha256: snapshot.svgSha256,
      patch: {
        version: 1,
        artifactRef: snapshot.artifactRef,
        artifactDigest: snapshot.artifactDigest,
        unresolved: [],
        ops: [{
          op: 'move-annotation',
          annotationId: ANNOTATION_1,
          to: { viewId: VIEW_ID, positionHintMm: { xMm: 20, yMm: 62 } },
        }],
      },
    })

    await screen.findByTestId('edit-feedback')
    fireEvent.click(screen.getByTestId('edit-move-anchor'))
    await waitFor(() => { expect(apply).toHaveBeenCalledTimes(2) })
    expect(apply.mock.calls[1]?.[0]).toMatchObject({
      patch: {
        ops: [{
          op: 'move-annotation',
          annotationId: ANNOTATION_1,
          to: { viewId: VIEW_ID, anchorId: ANCHOR_1 },
        }],
      },
    })

    await waitFor(() => {
      expect(screen.getByTestId<HTMLButtonElement>('edit-relabel').disabled).toBe(false)
    })
    fireEvent.change(screen.getByTestId('edit-component-name'), { target: { value: '外壳' } })
    fireEvent.click(screen.getByTestId('edit-relabel'))
    await waitFor(() => { expect(apply).toHaveBeenCalledTimes(3) })
    expect(apply.mock.calls[2]?.[0]).toMatchObject({
      patch: { ops: [{ op: 'relabel', componentId: COMPONENT_1, name: '外壳' }] },
    })

    await waitFor(() => {
      expect(screen.getByTestId<HTMLButtonElement>('edit-view-rename').disabled).toBe(false)
    })
    fireEvent.change(screen.getByTestId('edit-view-name'), { target: { value: '整体外观图' } })
    fireEvent.click(screen.getByTestId('edit-view-rename'))
    await waitFor(() => { expect(apply).toHaveBeenCalledTimes(4) })
    expect(apply.mock.calls[3]?.[0]).toMatchObject({
      patch: { ops: [{ op: 'set-view-name', viewId: VIEW_ID, name: '整体外观图' }] },
    })

    await waitFor(() => {
      expect(screen.getByTestId<HTMLButtonElement>('edit-remove-group').disabled).toBe(false)
    })
    fireEvent.click(screen.getByTestId('edit-remove-group'))
    await waitFor(() => { expect(apply).toHaveBeenCalledTimes(5) })
    expect(apply.mock.calls[4]?.[0]).toMatchObject({
      patch: { ops: [{ op: 'remove-numeral', groupId: ANNOTATION_GROUP_1 }] },
    })
    expect(await screen.findAllByTestId('edit-feedback')).not.toHaveLength(0)
  })

  it('clears the previous snapshot while another figure loads and aborts its in-flight edit command', async () => {
    const first = makeEditableSnapshot()
    const secondId = 'fig-2' as FigureCaseSnapshot['figureId']
    const second = makeEditableSnapshot({
      figureId: secondId,
      figureNumber: 2,
      abstractFigure: false,
    })
    const baseSummary = editableSummary()
    const summary = {
      ...baseSummary,
      currentVersions: [
        ...baseSummary.currentVersions,
        {
          figureNumber: 2,
          figureId: secondId,
          artifactRef: second.artifactRef,
          artifactDigest: second.artifactDigest,
        },
      ],
    }
    let resolveSecond: ((result: Awaited<ReturnType<WorkbenchApi['readFigureSnapshot']>>) => void) | undefined
    let resolveApply: ((result: Awaited<ReturnType<WorkbenchApi['applyAnnotationPatch']>>) => void) | undefined
    const apply = vi.fn((_request: AnnotationPatchRequest, _signal?: AbortSignal) =>
      new Promise<Awaited<ReturnType<WorkbenchApi['applyAnnotationPatch']>>>((resolve) => { resolveApply = resolve }))
    const api = makeApi({
      summary,
      snapshot: first,
      overrides: {
        readFigureSnapshot: vi.fn((_caseId: string, figureId: string) => {
          if (figureId === secondId) {
            return new Promise<Awaited<ReturnType<WorkbenchApi['readFigureSnapshot']>>>((resolve) => {
              resolveSecond = resolve
            })
          }
          return Promise.resolve({ ok: true as const, value: first })
        }),
        readFigureMedia: vi.fn(async (_caseId: string, figureId: string) => ({
          ok: true as const,
          value: makeMedia(figureId === secondId ? second : first),
        })),
        applyAnnotationPatch: apply,
      },
    })
    renderView(api)
    await screen.findByTestId('edit-panel')
    fireEvent.click(screen.getByTestId('edit-move-anchor'))
    await waitFor(() => { expect(apply).toHaveBeenCalledTimes(1) })
    const signal = apply.mock.calls[0]?.[1]
    expect(signal?.aborted).toBe(false)
    fireEvent.click(screen.getByTestId('figure-2'))
    await waitFor(() => { expect(screen.queryByTestId('edit-panel')).toBeNull() })
    expect(signal?.aborted).toBe(true)
    expect(screen.getAllByText(zh['figure.loading']).length).toBeGreaterThan(0)
    resolveApply?.({
      ok: true as const,
      value: {
        version: 2 as const,
        requestId: 'aborted-test',
        status: 'awaiting-approval' as const,
        approvalRequired: true,
        invalidatesApproval: true,
      },
    })
    resolveSecond?.({ ok: true as const, value: second })
    await waitFor(() => { expect(screen.getByTestId('figure-frame')).toBeTruthy() })
    expect(screen.queryByTestId('edit-feedback')).toBeNull()
  })

  it('ignores stale snapshot and media responses after switching figures', async () => {
    const first = makeEditableSnapshot()
    const secondId = 'fig-2' as FigureCaseSnapshot['figureId']
    const second = makeEditableSnapshot({
      figureId: secondId,
      figureNumber: 2,
      abstractFigure: false,
    })
    const baseSummary = editableSummary()
    const summary = {
      ...baseSummary,
      currentVersions: [
        ...baseSummary.currentVersions,
        {
          figureNumber: 2,
          figureId: secondId,
          artifactRef: second.artifactRef,
          artifactDigest: second.artifactDigest,
        },
      ],
    }
    let resolveFirstSnapshot: ((result: Awaited<ReturnType<WorkbenchApi['readFigureSnapshot']>>) => void) | undefined
    let resolveFirstMedia: ((result: Awaited<ReturnType<WorkbenchApi['readFigureMedia']>>) => void) | undefined
    const api = makeApi({
      summary,
      snapshot: first,
      overrides: {
        readFigureSnapshot: vi.fn((_caseId: string, figureId: string) =>
          figureId === secondId
            ? Promise.resolve({ ok: true as const, value: second })
            : new Promise<Awaited<ReturnType<WorkbenchApi['readFigureSnapshot']>>>((resolve) => {
              resolveFirstSnapshot = resolve
            })),
        readFigureMedia: vi.fn((_caseId: string, figureId: string) =>
          figureId === secondId
            ? Promise.resolve({ ok: true as const, value: makeMedia(second) })
            : new Promise<Awaited<ReturnType<WorkbenchApi['readFigureMedia']>>>((resolve) => {
              resolveFirstMedia = resolve
            })),
      },
    })
    renderView(api)
    await waitFor(() => {
      expect(api.readFigureSnapshot).toHaveBeenCalledWith(CASE_ID, FIGURE_ID, expect.any(AbortSignal))
    })
    fireEvent.click(screen.getByTestId('figure-2'))
    await waitFor(() => {
      expect(screen.getByTestId('figure-frame').getAttribute('aria-label')).toBe('图 2')
    })
    resolveFirstSnapshot?.({ ok: true as const, value: first })
    resolveFirstMedia?.({ ok: true as const, value: makeMedia(first) })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('figure-frame').getAttribute('aria-label')).toBe('图 2')
  })

  it('ignores a media response aborted after switching figures', async () => {
    const first = makeEditableSnapshot()
    const secondId = 'fig-2' as FigureCaseSnapshot['figureId']
    const second = makeEditableSnapshot({
      figureId: secondId,
      figureNumber: 2,
      abstractFigure: false,
    })
    const baseSummary = editableSummary()
    const summary = {
      ...baseSummary,
      currentVersions: [
        ...baseSummary.currentVersions,
        {
          figureNumber: 2,
          figureId: secondId,
          artifactRef: second.artifactRef,
          artifactDigest: second.artifactDigest,
        },
      ],
    }
    let resolveFirstMedia: ((result: Awaited<ReturnType<WorkbenchApi['readFigureMedia']>>) => void) | undefined
    const api = makeApi({
      summary,
      snapshot: first,
      overrides: {
        readFigureSnapshot: vi.fn(async (_caseId: string, figureId: string) => ({
          ok: true as const,
          value: figureId === secondId ? second : first,
        })),
        readFigureMedia: vi.fn((_caseId: string, figureId: string) =>
          figureId === secondId
            ? Promise.resolve({ ok: true as const, value: makeMedia(second) })
            : new Promise<Awaited<ReturnType<WorkbenchApi['readFigureMedia']>>>((resolve) => {
              resolveFirstMedia = resolve
            })),
      },
    })
    renderView(api)
    await waitFor(() => {
      expect(api.readFigureMedia).toHaveBeenCalledWith(CASE_ID, FIGURE_ID, expect.any(AbortSignal))
    })
    fireEvent.click(screen.getByTestId('figure-2'))
    await waitFor(() => {
      expect(screen.getByTestId('figure-frame').getAttribute('aria-label')).toBe('图 2')
    })
    resolveFirstMedia?.({ ok: true as const, value: makeMedia(first) })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('figure-frame').getAttribute('aria-label')).toBe('图 2')
  })

  it('shows the edit panel geometry notice when geometry is unavailable', async () => {
    const editable = makeEditableSnapshot()
    const snapshot = makeEditableSnapshot({
      pdir: {
        semantic: editable.pdir.semantic,
        semanticDigest: editable.pdir.semanticDigest,
        sourceDigest: editable.pdir.sourceDigest,
        figureSourceDigest: editable.pdir.figureSourceDigest,
      },
    })
    const api = makeApi({ summary: editableSummary(), snapshot })
    renderView(api)
    expect(await screen.findByTestId('edit-no-geometry')).toBeTruthy()
  })

  it('ignores an aborted approval result and tolerates media errors with retry', async () => {
    const pending = makeEditableSnapshot()
    const secondId = 'fig-2' as FigureCaseSnapshot['figureId']
    const second = makeEditableSnapshot({
      figureId: secondId,
      figureNumber: 2,
      abstractFigure: false,
    })
    const baseSummary = editableSummary()
    const summary = {
      ...baseSummary,
      currentVersions: [
        ...baseSummary.currentVersions,
        {
          figureNumber: 2,
          figureId: secondId,
          artifactRef: second.artifactRef,
          artifactDigest: second.artifactDigest,
        },
      ],
    }
    let resolveApprove: ((result: Awaited<ReturnType<WorkbenchApi['approveRevision']>>) => void) | undefined
    const approve = vi.fn((_request: RevisionApprovalRequest, _signal?: AbortSignal) =>
      new Promise<Awaited<ReturnType<WorkbenchApi['approveRevision']>>>((resolve) => { resolveApprove = resolve }))
    const api = makeApi({
      summary,
      snapshot: pending,
      overrides: {
        approveRevision: approve,
        readFigureSnapshot: vi.fn(async (_caseId: string, figureId: string) => ({
          ok: true as const,
          value: figureId === secondId ? second : pending,
        })),
        readFigureMedia: vi.fn(async (_caseId: string, figureId: string) => ({
          ok: true as const,
          value: makeMedia(figureId === secondId ? second : pending),
        })),
      },
    })
    renderView(api)
    await screen.findByTestId('approve-revision')
    fireEvent.click(screen.getByTestId('approve-revision'))
    await waitFor(() => { expect(approve).toHaveBeenCalledTimes(1) })
    const signal = approve.mock.calls[0]?.[1]
    expect(signal?.aborted).toBe(false)
    fireEvent.click(screen.getByTestId('figure-2'))
    await waitFor(() => {
      expect(screen.getByTestId('figure-frame').getAttribute('aria-label')).toBe('图 2')
    })
    expect(signal?.aborted).toBe(true)
    resolveApprove?.({
      ok: true as const,
      value: {
        version: 2 as const,
        requestId: 'aborted-approval',
        status: 'applied' as const,
        approvalRequired: false,
        invalidatesApproval: false,
      },
    })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByTestId('edit-feedback')).toBeNull()
    cleanup()

    const mediaError = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'NETWORK' as const, message: '500' },
    }))
    const mediaApi = makeApi({
      overrides: { readFigureMedia: mediaError },
    })
    renderView(mediaApi)
    expect(await screen.findByTestId('figure-media-error')).toBeTruthy()
    const retries = screen.getAllByRole('button', { name: zh['common.retry'] })
    fireEvent.click(retries[0]!)
    await waitFor(() => { expect(mediaError.mock.calls.length).toBeGreaterThan(1) })
  })

  it('re-approves the pending shadow version and reports stale conflicts with a refresh', async () => {
    const pending = makeEditableSnapshot()
    const approve = vi.fn(async (_request: RevisionApprovalRequest) => ({
      ok: true as const,
      value: {
        version: 2 as const,
        requestId: 'approve-test',
        status: 'applied' as const,
        artifactRef: pending.artifactRef,
        artifactDigest: pending.artifactDigest,
        approvalRequired: false,
        invalidatesApproval: false,
      },
    }))
    const api = makeApi({
      summary: editableSummary(),
      snapshot: pending,
      overrides: { approveRevision: approve },
    })
    renderView(api)
    await screen.findByTestId('approve-revision')
    fireEvent.click(screen.getByTestId('approve-revision'))
    await waitFor(() => { expect(approve).toHaveBeenCalledTimes(1) })
    expect(approve.mock.calls[0]?.[0]).toMatchObject({
      version: 2,
      caseId: CASE_ID,
      figureId: FIGURE_ID,
      artifactRef: pending.artifactRef,
      artifactDigest: pending.artifactDigest,
      semanticDigest: pending.pdir.semanticDigest,
    })
    expect(approve.mock.calls[0]?.[0]?.requestId).toMatch(/^approve-/u)
    const feedback = await screen.findByTestId('edit-feedback', undefined, { timeout: 5_000 })
    expect(feedback.getAttribute('data-status')).toBe('applied')
    cleanup()

    const staleApi = makeApi({
      summary: editableSummary(),
      snapshot: pending,
      overrides: {
        applyAnnotationPatch: vi.fn(async () => ({
          ok: true as const,
          value: {
            version: 2 as const,
            requestId: 'stale-test',
            status: 'stale' as const,
            error: { code: 'STALE_VERSION' as const, message: 'old' },
          },
        })),
      },
    })
    renderView(staleApi)
    await screen.findByTestId('edit-panel')
    fireEvent.click(screen.getByTestId('edit-move-anchor'))
    // The stale result refreshes the snapshot before the panel remounts with the error.
    const error = await screen.findByTestId('edit-error', undefined, { timeout: 5_000 })
    expect(error.getAttribute('data-code')).toBe('STALE_VERSION')
    expect(error.textContent).toContain('当前版本已变化')
    await waitFor(() => { expect(staleApi.readCaseSummary).toHaveBeenCalledTimes(2) })
  })

  it('shows a historical version side by side with the current version', async () => {
    const current = makeEditableSnapshot()
    const oldRef = `drawing_artifact@${'9'.repeat(64)}`
    const oldSnapshot = makeEditableSnapshot({
      artifactRef: oldRef,
      artifactDigest: '8'.repeat(64),
      svgSha256: '7'.repeat(64),
      checkedSvgSha256: '7'.repeat(64),
      media: { kind: 'svg', mediaType: 'image/svg+xml', sha256: '7'.repeat(64), bytes: 100 },
    })
    const oldMedia = makeMedia(oldSnapshot)
    const api = makeApi({
      summary: editableSummary(),
      snapshot: current,
      versions: [
        { artifactRef: current.artifactRef, artifactDigest: current.artifactDigest, evidenceGrade: 'pdir', current: true },
        { artifactRef: oldRef, artifactDigest: oldSnapshot.artifactDigest, evidenceGrade: 'pdir', current: false },
      ],
      overrides: {
        readFigureVersionSnapshot: vi.fn(async () => ({ ok: true as const, value: oldSnapshot })),
        readFigureVersionMedia: vi.fn(async () => ({ ok: true as const, value: oldMedia })),
      },
    })
    renderView(api)
    await screen.findByTestId('figure-frame')
    fireEvent.change(screen.getByTestId('compare-version-select'), { target: { value: oldRef } })
    await waitFor(() => {
      expect(api.readFigureVersionSnapshot).toHaveBeenCalledWith(CASE_ID, FIGURE_ID, oldRef, expect.any(AbortSignal))
    })
    expect(await screen.findByTestId('compare-frame')).toBeTruthy()
    expect(screen.getByTestId('compare-frame').textContent).toContain('8'.repeat(12))
    expect(screen.getByTestId('figure-frame')).toBeTruthy()
    fireEvent.change(screen.getByTestId('version-select'), { target: { value: oldRef } })
    await waitFor(() => {
      expect(screen.queryByTestId('edit-panel')).toBeNull()
    })
  })

  it('keeps component and view rename available when a figure has no numeral annotations', async () => {
    const snapshot = makeEditableSnapshot()
    const semantic = {
      ...snapshot.pdir.semantic,
      figures: snapshot.pdir.semantic.figures.map(figure => ({ ...figure, annotations: [] })),
    }
    const noAnnotations = {
      ...snapshot,
      pdir: { ...snapshot.pdir, semantic },
    }
    const apply = vi.fn(async (_request: AnnotationPatchRequest) => ({
      ok: true as const,
      value: {
        version: 2 as const,
        requestId: 'relabel-test',
        status: 'awaiting-approval' as const,
        approvalRequired: true,
        invalidatesApproval: true,
      },
    }))
    const api = makeApi({
      summary: editableSummary(),
      snapshot: noAnnotations,
      overrides: { applyAnnotationPatch: apply },
    })
    renderView(api)
    expect(await screen.findByTestId('edit-no-annotations')).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByTestId<HTMLInputElement>('edit-component-name').value).toBe('壳体')
    })
    const relabel = screen.getByTestId<HTMLButtonElement>('edit-relabel')
    expect(relabel.disabled).toBe(false)
    fireEvent.click(relabel)
    await waitFor(() => { expect(apply).toHaveBeenCalledTimes(1) })
    expect(apply.mock.calls[0]?.[0]?.patch.ops[0]).toMatchObject({ op: 'relabel', name: '壳体' })
  })

  it('keeps the edit controls reachable in the narrow issues panel and hides them when editing is unavailable', async () => {
    const editable = makeApi({ summary: editableSummary(), snapshot: makeEditableSnapshot() })
    renderView(editable, { narrow: true })
    await screen.findByTestId('figure-frame')
    fireEvent.click(screen.getByTestId('mobile-panel-issues'))
    expect(await screen.findByTestId('edit-panel')).toBeTruthy()
    cleanup()

    const readOnly = makeApi({ snapshot: makeSnapshot() })
    renderView(readOnly)
    await screen.findByTestId('figure-frame')
    expect(screen.queryByTestId('edit-panel')).toBeNull()
  })

  it('switches panels on narrow screens instead of stacking all three columns', async () => {
    const api = makeApi()
    renderView(api, { narrow: true })
    await screen.findByTestId('figure-frame')
    expect(screen.queryByTestId('panel-cases')).toBeNull()
    expect(screen.getByTestId('panel-figure')).toBeTruthy()
    expect(screen.getByTestId('mobile-panel-figure').getAttribute('aria-controls')).toBe('workbench-panel-figure')
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe('workbench-tab-figure')
    fireEvent.click(screen.getByTestId('mobile-panel-cases'))
    expect(screen.getByTestId('panel-cases')).toBeTruthy()
    expect(screen.queryByTestId('panel-figure')).toBeNull()
    fireEvent.click(screen.getByTestId('mobile-panel-issues'))
    expect(screen.getByTestId('panel-issues')).toBeTruthy()
    expect(screen.queryByTestId('panel-cases')).toBeNull()
    fireEvent.keyDown(screen.getByTestId('mobile-panel-issues'), { key: 'ArrowLeft' })
    expect(screen.getByTestId('panel-figure')).toBeTruthy()
    fireEvent.keyDown(screen.getByTestId('mobile-panel-figure'), { key: 'End' })
    expect(screen.getByTestId('panel-issues')).toBeTruthy()
    fireEvent.keyDown(screen.getByTestId('mobile-panel-issues'), { key: 'Home' })
    expect(screen.getByTestId('panel-cases')).toBeTruthy()
    fireEvent.keyDown(screen.getByTestId('mobile-panel-cases'), { key: 'ArrowRight' })
    expect(screen.getByTestId('panel-figure')).toBeTruthy()
    fireEvent.keyDown(screen.getByTestId('mobile-panel-figure'), { key: 'Tab' })
    expect(screen.getByTestId('panel-figure')).toBeTruthy()
    fireEvent.click(screen.getByTestId('mobile-panel-figure'))
    expect(screen.getByTestId('panel-figure')).toBeTruthy()
  })

  it('ignores a stale case response when another case is selected first', async () => {
    let resolveFirst: (value: WorkbenchApiResult<CaseSummary>) => void = () => {}
    const firstSummary = makeSummary({ caseId: 'case-a' as CaseSummary['caseId'], title: '案件甲' })
    const secondSummary = makeSummary({ caseId: 'case-b' as CaseSummary['caseId'], title: '案件乙' })
    const secondSnapshot = makeSnapshot({ caseId: 'case-b' as CaseSummary['caseId'] })
    const api = makeApi({
      overrides: {
        listCases: vi.fn(async () => ({ ok: true as const, value: [firstSummary, secondSummary] })),
        readCaseSummary: vi.fn((caseId: string) => {
          if (caseId === 'case-a') {
            return new Promise<WorkbenchApiResult<CaseSummary>>((resolve) => { resolveFirst = resolve })
          }
          return Promise.resolve({ ok: true as const, value: secondSummary })
        }),
        readFigureSnapshot: vi.fn(async () => ({ ok: true as const, value: secondSnapshot })),
        readFigureMedia: vi.fn(async () => ({ ok: true as const, value: makeMedia(secondSnapshot) })),
      },
    })
    renderView(api)
    await screen.findByTestId('case-case-b')
    fireEvent.click(screen.getByTestId('case-case-b'))
    await waitFor(() => {
      expect(screen.getByTestId('figure-frame')).toBeTruthy()
    })
    await act(async () => {
      resolveFirst({ ok: true, value: firstSummary })
      await Promise.resolve()
    })
    expect(screen.getByTestId('case-case-b').getAttribute('aria-pressed')).toBe('true')
    expect(api.readCaseSummary).toHaveBeenCalledWith('case-b', expect.any(AbortSignal))
    expect(api.readFigureSnapshot).toHaveBeenCalledWith('case-b', 'fig-1', expect.any(AbortSignal))
  })

  it('fits highlight rectangles into geometry percentages', () => {
    const geometry = makeSnapshot().pdir.geometry!
    expect(highlightBox({ xMm: 10, yMm: 10, widthMm: 20, heightMm: 20 }, geometry)).toEqual({
      leftPercent: 10,
      topPercent: 12.5,
      widthPercent: 20,
      heightPercent: 25,
    })
    expect(highlightBox({ xMm: 200, yMm: 200, widthMm: 10, heightMm: 10 }, geometry)).toBeUndefined()
  })

  it('requires an explicit project choice and opens the selected project through project Remote methods', async () => {
    const matterId = `matter_${'d'.repeat(32)}` as ProjectRef['matterId']
    const clientMatterId = brandString<CaseSummary['caseId']>(matterId)
    const projectA: ProjectRef = { matterId, projectId: `project_${'a'.repeat(32)}` as ProjectRef['projectId'] }
    const projectB: ProjectRef = { matterId, projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'] }
    const snapshot = makeSnapshot({ artifactDigest: 'e'.repeat(64), svgSha256: 'f'.repeat(64) })
    const summary = {
      ...makeSummary({ title: '项目 A' }),
      caseId: clientMatterId,
    }
    const api = makeApi({ overrides: {
      listCases: vi.fn(async () => ({ ok: true as const, value: [
        makeSummary({ caseId: brandString<CaseSummary['caseId']>('case-other'), title: '其他案件' }),
        { ...makeSummary({ title: '项目 A' }), caseId: clientMatterId },
      ] })),
      listProjects: vi.fn(async () => ({ ok: true as const, value: {
        supported: true,
        projects: [
          { ref: projectA, title: '项目 A', applicationType: 'invention' as const },
          { ref: projectB, title: '项目 B', applicationType: 'invention' as const },
        ],
      } })),
      readProjectCaseSummary: vi.fn(async (ref: ProjectRef) => ({ ok: true as const, value: {
        ...summary,
        title: ref.projectId === projectA.projectId ? '项目 A' : '项目 B',
        projectId: ref.projectId,
      } })),
      readProjectFigureSnapshot: vi.fn(async (ref: ProjectRef) => ({ ok: true as const, value: {
        ...snapshot,
        projectId: ref.projectId,
      } })),
      readProjectFigureMedia: vi.fn(async (ref: ProjectRef) => ({ ok: true as const, value: {
        ...makeMedia(snapshot),
        projectId: ref.projectId,
      } })),
    } })
    renderView(api)
    const buttonA = await screen.findByTestId(`project-${String(matterId)}-${String(projectA.projectId)}`)
    const buttonB = screen.getByTestId(`project-${String(matterId)}-${String(projectB.projectId)}`)
    expect(buttonA.getAttribute('aria-pressed')).toBe('false')
    expect(buttonB.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByTestId('case-case-other').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId(`case-${String(matterId)}`).getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(zh['projects.selectHint'])).toBeTruthy()
    expect(api.readProjectCaseSummary).not.toHaveBeenCalled()
    await screen.findByTestId('figure-frame')
    const legacySnapshotCalls = vi.mocked(api.readFigureSnapshot).mock.calls.length

    fireEvent.click(buttonA)
    await waitFor(() => {
      expect(api.readProjectCaseSummary).toHaveBeenCalledWith(projectA, expect.any(AbortSignal))
      expect(api.readProjectFigureSnapshot).toHaveBeenCalledWith(projectA, FIGURE_ID, expect.any(AbortSignal))
    })
    expect(vi.mocked(api.readFigureSnapshot).mock.calls).toHaveLength(legacySnapshotCalls)
    expect(screen.getByTestId(`project-${String(matterId)}-${String(projectA.projectId)}`).getAttribute('aria-pressed'))
      .toBe('true')
    expect(screen.getByTestId(`case-${String(matterId)}`).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('case-case-other').getAttribute('aria-pressed')).toBe('false')
  })

  it('shows an initial project catalog error and recovers on retry', async () => {
    const matterId = `matter_${'d'.repeat(32)}` as ProjectRef['matterId']
    const project: ProjectRef = { matterId, projectId: `project_${'a'.repeat(32)}` as ProjectRef['projectId'] }
    const retry = Promise.withResolvers<Awaited<ReturnType<WorkbenchApi['listProjects']>>>()
    const listProjects = vi.fn<WorkbenchApi['listProjects']>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', message: 'offline' } })
      .mockReturnValueOnce(retry.promise)
    const api = makeApi({ overrides: {
      listCases: vi.fn(async () => ({ ok: true as const, value: [] })),
      listProjects,
    } })
    renderView(api)
    expect(await screen.findByTestId('projects-error')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['common.retry'] }))
    expect(screen.getByText(zh['common.loading'])).toBeTruthy()
    act(() => {
      retry.resolve({ ok: true, value: {
        supported: true,
        projects: [{ ref: project, title: '项目 A', applicationType: 'invention' }],
      } })
    })
    expect(await screen.findByTestId(`project-${String(matterId)}-${String(project.projectId)}`)).toBeTruthy()
    expect(screen.queryByTestId('projects-error')).toBeNull()
  })

  it('aborts the previous project request and ignores its late snapshot response', async () => {
    const matterId = `matter_${'d'.repeat(32)}` as ProjectRef['matterId']
    const clientMatterId = brandString<CaseSummary['caseId']>(matterId)
    const projectA: ProjectRef = { matterId, projectId: `project_${'a'.repeat(32)}` as ProjectRef['projectId'] }
    const projectB: ProjectRef = { matterId, projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'] }
    const snapshotA = makeSnapshot({ artifactDigest: 'e'.repeat(64), svgSha256: 'f'.repeat(64) })
    const snapshotB = makeSnapshot({
      artifactRef: `drawing_artifact@${'d'.repeat(64)}`,
      artifactDigest: '1'.repeat(64),
      svgSha256: '2'.repeat(64),
    })
    let resolveA!: (value: WorkbenchApiResult<ProjectFigureCaseSnapshot>) => void
    const pendingA = new Promise<WorkbenchApiResult<ProjectFigureCaseSnapshot>>((resolve) => { resolveA = resolve })
    const api = makeApi({ overrides: {
      listCases: vi.fn(async () => ({ ok: true as const, value: [] })),
      listProjects: vi.fn(async () => ({ ok: true as const, value: {
        supported: true,
        projects: [
          { ref: projectA, title: '项目 A', applicationType: 'invention' as const },
          { ref: projectB, title: '项目 B', applicationType: 'invention' as const },
        ],
      } })),
      readProjectCaseSummary: vi.fn(async (ref: ProjectRef) => ({ ok: true as const, value: {
        ...makeSummary(),
        caseId: clientMatterId,
        projectId: ref.projectId,
        currentVersions: [{
          figureNumber: 1,
          figureId: FIGURE_ID,
          artifactRef: (ref.projectId === projectA.projectId ? snapshotA : snapshotB).artifactRef,
          artifactDigest: (ref.projectId === projectA.projectId ? snapshotA : snapshotB).artifactDigest,
        }],
      } })),
      readProjectFigureSnapshot: vi.fn((ref: ProjectRef) => ref.projectId === projectA.projectId
        ? pendingA
        : Promise.resolve({ ok: true as const, value: { ...snapshotB, projectId: ref.projectId } })),
      readProjectFigureMedia: vi.fn(async (ref: ProjectRef) => ({ ok: true as const, value: {
        ...makeMedia(ref.projectId === projectA.projectId ? snapshotA : snapshotB),
        projectId: ref.projectId,
      } })),
    } })
    renderView(api, { narrow: true })
    fireEvent.click(screen.getByTestId('mobile-panel-cases'))
    fireEvent.click(await screen.findByTestId(`project-${String(matterId)}-${String(projectA.projectId)}`))
    await waitFor(() => { expect(api.readProjectFigureSnapshot).toHaveBeenCalledTimes(1) })
    const firstSignal = vi.mocked(api.readProjectFigureSnapshot).mock.calls[0]?.[2] as AbortSignal
    expect(firstSignal.aborted).toBe(false)
    fireEvent.click(screen.getByTestId('mobile-panel-cases'))
    fireEvent.click(screen.getByTestId(`project-${String(matterId)}-${String(projectB.projectId)}`))
    await waitFor(() => { expect(api.readProjectFigureSnapshot).toHaveBeenCalledTimes(2) })
    expect(firstSignal.aborted).toBe(true)
    expect(await screen.findByTestId('artifact-digest')).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByTestId('artifact-digest').textContent).toContain(snapshotB.artifactDigest.slice(0, 12))
    })
    await act(async () => {
      resolveA({ ok: true, value: { ...snapshotA, projectId: projectA.projectId } })
      await pendingA
    })
    expect(screen.getByTestId('artifact-digest').textContent).toContain(snapshotB.artifactDigest.slice(0, 12))
    expect(screen.getByTestId('mobile-panel-figure').getAttribute('aria-selected')).toBe('true')
  })
})

describe('createWorkbenchApi', () => {
  it('maps workbench failures, non-domain failures, and timeouts onto client error codes', async () => {
    const project: ProjectRef = {
      matterId: `matter_${'a'.repeat(32)}` as ProjectRef['matterId'],
      projectId: `project_${'b'.repeat(32)}` as ProjectRef['projectId'],
    }
    const projectSummary = makeSummary()
    const projectSnapshot = makeSnapshot()
    const projectMedia = makeMedia(projectSnapshot)
    const remote: PatentWorkbenchRemoteFace = {
      listCases: (signal?: AbortSignal) => new Promise((resolve) => {
        signal?.addEventListener('abort', () => {
          resolve({ ok: false as const, error: new RemoteError('gateway/cancelled', 'cancelled', {}) })
        })
      }),
      listProjects: () => Promise.resolve({ ok: true as const, value: { supported: false, projects: [] } }),
      readCaseSummary: () => Promise.resolve({
        ok: false as const,
        error: new RemoteError('workbench/request-failed', 'no case', {
          workbenchError: { code: 'CASE_NOT_FOUND', message: 'no case' },
        }),
      }),
      listFigureVersions: () => Promise.resolve({ ok: true as const, value: [] }),
      readFigureSnapshot: () => Promise.resolve({
        ok: false as const,
        error: new RemoteError('gateway/internal', 'boom', {}),
      }),
      readFigureVersionSnapshot: () => Promise.resolve({
        ok: false as const,
        error: new RemoteError('gateway/internal', 'boom', {}),
      }),
      readFigureMedia: () => Promise.resolve({
        ok: false as const,
        error: new RemoteError('gateway/internal', 'boom', {}),
      }),
      readFigureVersionMedia: () => Promise.resolve({
        ok: false as const,
        error: new RemoteError('gateway/internal', 'boom', {}),
      }),
      readSpecificationParagraph: () => Promise.resolve({
        ok: false as const,
        error: new RemoteError('gateway/internal', 'boom', {}),
      }),
      applyAnnotationPatch: () => Promise.resolve({
        ok: false as const,
        error: new RemoteError('workbench/request-failed', 'bad anchor', {
          workbenchError: { code: 'INVALID_ANCHOR', message: 'bad anchor' },
        }),
      }),
      approveRevision: () => Promise.resolve({
        ok: true as const,
        value: { version: 2 as const, requestId: 'approve-r', status: 'applied' as const },
      }),
      readProjectCaseSummary: () => Promise.resolve({
        ok: true as const,
        value: { ...projectSummary, projectId: project.projectId },
      }),
      listProjectFigureVersions: () => Promise.resolve({ ok: true as const, value: [] }),
      readProjectFigureSnapshot: () => Promise.resolve({
        ok: true as const,
        value: { ...projectSnapshot, projectId: project.projectId },
      }),
      readProjectFigureVersionSnapshot: () => Promise.resolve({
        ok: true as const,
        value: { ...projectSnapshot, projectId: project.projectId },
      }),
      readProjectFigureMedia: () => Promise.resolve({
        ok: true as const,
        value: { ...projectMedia, projectId: project.projectId },
      }),
      readProjectFigureVersionMedia: () => Promise.resolve({
        ok: true as const,
        value: { ...projectMedia, projectId: project.projectId },
      }),
      readProjectSpecificationParagraph: () => Promise.resolve({
        ok: true as const,
        value: { ...paragraphResult('p'), projectId: project.projectId },
      }),
      applyProjectAnnotationPatch: () => Promise.resolve({
        ok: true as const,
        value: {
          version: 2 as const,
          requestId: 'project-patch-r',
          projectId: project.projectId,
          status: 'awaiting-approval' as const,
        },
      }),
      approveProjectRevision: () => Promise.resolve({
        ok: true as const,
        value: {
          version: 2 as const,
          requestId: 'project-approve-r',
          projectId: project.projectId,
          status: 'applied' as const,
        },
      }),
    }
    const api = createWorkbenchApi(remote, { timeoutMs: 10 })
    await expect(api.readCaseSummary('case-a')).resolves.toEqual({
      ok: false,
      error: { code: 'CASE_NOT_FOUND', message: 'no case' },
    })
    await expect(api.readFigureSnapshot('case-a', 'fig-1')).resolves.toEqual({
      ok: false,
      error: { code: 'NETWORK', message: 'boom' },
    })
    await expect(api.listCases()).resolves.toEqual({
      ok: false,
      error: { code: 'TIMEOUT', message: 'cancelled' },
    })
    const snapshot = makeEditableSnapshot()
    const patchRequest = buildAnnotationPatchRequest(snapshot, [], 'patch-r')
    await expect(api.applyAnnotationPatch(patchRequest)).resolves.toEqual({
      ok: false,
      error: { code: 'INVALID_ANCHOR', message: 'bad anchor' },
    })
    const approvalRequest = buildRevisionApprovalRequest(snapshot, 'approve-r')
    await expect(api.approveRevision(approvalRequest)).resolves.toEqual({
      ok: true,
      value: { version: 2, requestId: 'approve-r', status: 'applied' },
    })
  })

  it('exposes edit helpers for labels, anchors, positions, requests, and error mapping', () => {
    const snapshot = makeEditableSnapshot()
    const annotations = editableAnnotations(snapshot)
    expect(annotations).toEqual([{
      id: ANNOTATION_1,
      groupId: ANNOTATION_GROUP_1,
      text: '1',
      label: '1 壳体',
      viewId: VIEW_ID,
      componentId: COMPONENT_1,
    }])
    expect(editableAnchors(snapshot, String(ANNOTATION_1))).toEqual([{
      id: ANCHOR_1,
      label: '12.0 / 12.0 mm',
      xMm: 12,
      yMm: 12,
    }])
    expect(annotationPosition(snapshot, String(ANNOTATION_1))).toEqual({ xMm: 10, yMm: 50 })
    expect(isSnapshotAwaitingApproval(snapshot)).toBe(true)
    expect(buildAnnotationPatchRequest(snapshot, [], 'req-1', 'narrow')).toMatchObject({
      version: 2,
      requestId: 'req-1',
      mode: 'narrow',
      patch: { artifactRef: snapshot.artifactRef, artifactDigest: snapshot.artifactDigest },
    })
    expect(buildRevisionApprovalRequest(snapshot, 'approve-1')).toMatchObject({
      version: 2,
      requestId: 'approve-1',
      semanticDigest: snapshot.pdir.semanticDigest,
    })
    expect(revisionErrorKey({ code: 'STALE_VERSION', message: '' })).toBe('edit.error.stale')
    expect(revisionErrorKey({ code: 'CONFLICT', message: '' })).toBe('edit.error.conflict')
    expect(revisionErrorKey({ code: 'INVALID_ANCHOR', message: '' })).toBe('edit.error.invalidAnchor')
    expect(revisionErrorKey({ code: 'ANCHOR_NOT_VISIBLE', message: '' })).toBe('edit.error.anchorNotVisible')
    expect(revisionErrorKey({ code: 'EMPTY_NAME', message: '' })).toBe('edit.error.emptyName')
    expect(revisionErrorKey({ code: 'OPERATION_NOT_ALLOWED', message: '' })).toBe('edit.error.operationNotAllowed')
    expect(revisionErrorKey({ code: 'APPROVAL_REQUIRED', message: '' })).toBe('edit.error.approvalRequired')
    expect(revisionErrorKey({ code: 'TIMEOUT', message: '' })).toBe('error.timeout')
    expect(revisionErrorKey({ code: 'NETWORK', message: '' })).toBe('error.network')
    expect(revisionErrorKey({ code: 'INVALID_INPUT', message: '' })).toBe('error.invalidRequest')
    expect(revisionResultError({
      version: 2,
      requestId: 'r',
      status: 'stale',
    })).toEqual({ code: 'STALE_VERSION', message: '' })
    expect(revisionResultError({
      version: 2,
      requestId: 'r',
      status: 'conflict',
    })).toEqual({ code: 'CONFLICT', message: '' })
    expect(revisionResultError({
      version: 2,
      requestId: 'r',
      status: 'rejected',
      error: { code: 'EMPTY_NAME', message: 'empty' },
    })).toEqual({ code: 'EMPTY_NAME', message: 'empty' })
    const annotationRequest: AnnotationPatchRequest = buildAnnotationPatchRequest(snapshot, [], 'patch-r')
    const approvalRequest: RevisionApprovalRequest = buildRevisionApprovalRequest(snapshot, 'approve-r')
    expect(annotationRequest.patch.unresolved).toEqual([])
    expect(approvalRequest.artifactRef).toBe(snapshot.artifactRef)
    expect(capabilityReasonKey('mechanical-structure')).toBe('capability.reason.mechanical-structure')
    expect(capabilityReasonKey('mechanical-assembly')).toBe('capability.reason.mechanical-assembly')
    expect(capabilityReasonKey('unknown-capability' as never)).toBe('capability.reason.other')
  })
})
