import { vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CaseSummary,
  FigureCaseSnapshot,
  FigureIssue,
  ProjectRef,
  WorkbenchFigureChecks,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from '@deepseek-ai/dsh-patent-workbench/types'
import { zh } from '../src/client/locales.ts'
import type { WorkbenchApi, WorkbenchTranslate } from '../src/client/workbench-model.ts'

export const CASE_ID = 'case-a' as CaseSummary['caseId']
export const FIGURE_ID = 'fig-1' as FigureCaseSnapshot['figureId']
export const COMPONENT_1 = 'part-1' as FigureCaseSnapshot['pdir']['semantic']['document']['components'][number]['id']
export const COMPONENT_2 = 'part-2' as FigureCaseSnapshot['pdir']['semantic']['document']['components'][number]['id']
export const RELATION_ID = 'rel-1' as FigureCaseSnapshot['pdir']['semantic']['document']['relations'][number]['id']
export const VIEW_ID = 'view-1' as NonNullable<FigureCaseSnapshot['pdir']['semantic']['figures'][number]['views'][number]['id']>
export const ANNOTATION_1 = 'ann-1' as FigureCaseSnapshot['pdir']['semantic']['figures'][number]['annotations'][number]['id']
export const ANNOTATION_GROUP_1 = 'ann-group-1' as FigureCaseSnapshot['pdir']['semantic']['figures'][number]['annotations'][number]['groupId']
export const ANCHOR_1 = 'anchor-1' as NonNullable<FigureCaseSnapshot['pdir']['geometry']>['anchors'][number]['id']

type FigureCheckStatus = WorkbenchFigureChecks['renderCheck']['status']

export function makeTranslator(): WorkbenchTranslate {
  return makeTranslate(zh)
}

export function report(status: FigureCheckStatus): WorkbenchFigureChecks['renderCheck'] {
  return { status, findings: [], assessmentIssues: [], summary: `${status} summary` }
}

export function makeChecks(overrides: Partial<WorkbenchFigureChecks> = {}): WorkbenchFigureChecks {
  return {
    renderCheck: report('failed'),
    annotationCheck: report('passed'),
    analysisComparison: report('failed'),
    reproducibilityCheck: report('passed'),
    evidenceCheck: report('not_assessed'),
    ...overrides,
  }
}

export function makeIssues(): FigureIssue[] {
  return [
    {
      version: 1,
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
      version: 1,
      check: 'render-check',
      severity: 'advisory',
      status: 'failed',
      message: '仅定位到图号的发现',
      ruleSource: { ruleId: 'render-check', version: '1' },
      location: { figureNumber: 1, figureId: FIGURE_ID },
      locatable: true,
    },
    {
      version: 1,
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

export function makeSummary(overrides: Partial<CaseSummary> = {}): CaseSummary {
  return {
    version: 1,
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

export function makeSnapshot(overrides: Partial<FigureCaseSnapshot> = {}): FigureCaseSnapshot {
  const snapshot: FigureCaseSnapshot = {
    version: 1,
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

export function editableSummary(): CaseSummary {
  return makeSummary({
    capabilities: [
      { name: 'read-only', available: true },
      { name: 'restricted-edit', available: true },
      { name: 'b3-reduced-copy-review', available: false, reason: '仅预览' },
    ],
  })
}

export function makeEditableSnapshot(overrides: Partial<FigureCaseSnapshot> = {}): FigureCaseSnapshot {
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
      id: ANCHOR_1,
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

export function makeMedia(snapshot: FigureCaseSnapshot): WorkbenchFigureMediaPayload {
  return {
    version: 1,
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

export function paragraphResult(ref: string): WorkbenchSpecificationParagraph {
  const found = ref === '具体实施方式#1'
  return {
    version: 1,
    caseId: CASE_ID,
    paragraphRef: ref,
    found,
    ...(found ? { text: '壳体1支撑所述弹簧2。限位套3与弹簧2抵靠。' } : {}),
  }
}

export function makeApi(options: {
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
    applyAnnotationPatch: vi.fn(async (_request: AnnotationPatchRequest) => ({
      ok: true as const,
      value: {
        version: 1 as const,
        requestId: 'patch-test',
        status: 'awaiting-approval' as const,
        approvalRequired: true,
        invalidatesApproval: true,
      } satisfies AnnotationPatchResult,
    })),
    approveRevision: vi.fn(async () => ({
      ok: true as const,
      value: {
        version: 1 as const,
        requestId: 'approve-test',
        status: 'applied' as const,
        approvalRequired: false,
        invalidatesApproval: false,
      } satisfies AnnotationPatchResult,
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
        version: 1 as const,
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
        version: 1 as const,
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
