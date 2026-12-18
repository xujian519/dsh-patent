// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  CaseSummary,
  FigureCaseSnapshot,
  FigureIssue,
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
  highlightBox, type WorkbenchApi, type WorkbenchApiResult, type WorkbenchTranslate,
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

function makeSummary(overrides: Partial<CaseSummary> = {}): CaseSummary {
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

function makeSnapshot(overrides: Partial<FigureCaseSnapshot> = {}): FigureCaseSnapshot {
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

function makeMedia(snapshot: FigureCaseSnapshot): WorkbenchFigureMediaPayload {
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

function paragraphResult(ref: string): WorkbenchSpecificationParagraph {
  const found = ref === '具体实施方式#1'
  return {
    version: 1,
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
  const api: WorkbenchApi = {
    listCases: vi.fn(async () => ({ ok: true as const, value: [summary] })),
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
      version: 1,
      check: 'missing-mark',
      severity: 'blocking',
      status: 'failed',
      message: '同号图问题',
      location: { figureNumber: 1, figureId: FIGURE_ID },
      locatable: false,
      locationProblem: '存在同号图，无法唯一定位',
    }
    const issueMissingSpec: FigureIssue = {
      version: 1,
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

  it('switches panels on narrow screens instead of stacking all three columns', async () => {
    const api = makeApi()
    renderView(api, { narrow: true })
    await screen.findByTestId('figure-frame')
    expect(screen.queryByTestId('panel-cases')).toBeNull()
    expect(screen.getByTestId('panel-figure')).toBeTruthy()
    fireEvent.click(screen.getByTestId('mobile-panel-cases'))
    expect(screen.getByTestId('panel-cases')).toBeTruthy()
    expect(screen.queryByTestId('panel-figure')).toBeNull()
    fireEvent.click(screen.getByTestId('mobile-panel-issues'))
    expect(screen.getByTestId('panel-issues')).toBeTruthy()
    expect(screen.queryByTestId('panel-cases')).toBeNull()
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
})

describe('createWorkbenchApi', () => {
  it('maps workbench failures, non-domain failures, and timeouts onto client error codes', async () => {
    const remote: PatentWorkbenchRemoteFace = {
      listCases: (signal?: AbortSignal) => new Promise((resolve) => {
        signal?.addEventListener('abort', () => {
          resolve({ ok: false as const, error: new RemoteError('gateway/cancelled', 'cancelled', {}) })
        })
      }),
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
  })
})
