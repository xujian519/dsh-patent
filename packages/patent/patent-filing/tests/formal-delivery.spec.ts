import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  FigureCapabilityError,
  buildFilingReviewReceipt,
  draftTextsDigest,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  type ApprovalVerificationRequest,
  type ApprovalVerificationResult,
  type CaseId,
  type FilingPreflightAuditRequest,
  type FilingPreflightReport,
  type FilingReviewReceipt,
  type FilingReviewReport,
  type FilingReviewVerificationRequest,
  type FigureAcceptanceRecord,
  type FigureCapabilityProviders,
  type FigureCheckReport,
  type FigureChecks,
  type LegacyDrawingArtifact,
  type SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import {
  buildFiling,
  contentFromDraft,
  defaultSpecPath,
  defaultTemplatePath,
  filingTextsFromDraft,
  verifyFiling,
  renderBuildResult,
} from '@deepseek-ai/dsh-patent-filing'
import type { BuildEngineOptions } from '@deepseek-ai/dsh-patent-filing'
import { readFigureDeliveryManifest } from '../src/filing/delivery-manifest.ts'
import { filingOutputStem } from '../src/filing/engine.ts'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'
import { fixtureDocx } from './docx-fixture.ts'

const SIGNAL = new AbortController().signal
const REVIEW_REF = `filing_review@${'a'.repeat(64)}`
const SIGN_REF = `figure_review@${'b'.repeat(64)}`
const ACCEPTANCE_REF = `figure_acceptance@${'c'.repeat(64)}`
const FIGURE_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><text font-size="4.5">1</text></svg>'

function passingState(): Record<string, unknown> {
  return {
    profile: 'filing',
    spec_check_passed: true,
    figure_consistency_status: 'pending-state',
    figure_consistency_findings: [],
    enablement_passed: true,
    claim_breadth_passed: true,
    draft_review_passed: true,
    revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 0, unclassified: 0 },
    legal_gaps_passed: true,
    draft_quality_matrix: {
      verdicts: [],
      passed: 7,
      failed: 0,
      unassessed: 0,
      assessed: 7,
      score: 100,
      passedAll: true,
      readiness: 'checks-clear',
    },
  }
}

function reviewState(): Record<string, unknown> {
  return {
    profile: 'filing',
    spec_check_passed: true,
    figure_consistency_status: 'not_applicable',
    figure_consistency_findings: [],
    enablement_passed: true,
    claim_breadth_passed: true,
    draft_review_passed: true,
    revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 0, unclassified: 0 },
    legal_gaps_passed: true,
    draft_quality_matrix: {
      verdicts: [],
      passed: 7,
      failed: 0,
      unassessed: 0,
      assessed: 7,
      score: 100,
      passedAll: true,
      readiness: 'checks-clear',
    },
  }
}

const DRAFT: SpecDraft = {
  meta: {
    caseNumber: 'CN-1',
    title: '一种检测装置',
    applicant: '待补录',
    inventor: '示例发明人',
    agent: '____',
    date: '2026-12-16',
  },
  claims: ['一种检测装置，其特征在于，包括壳体。'],
  abstract: ['本发明公开一种检测装置，包括壳体。'],
  figureFiles: [],
  sections: {
    technicalField: [{ kind: 'paragraph', text: '本发明涉及检测装置技术领域。' }],
    background: [{ kind: 'paragraph', text: '现有检测装置精度不足。' }],
    summary: [{ kind: 'paragraph', text: '本发明要解决的技术问题是现有检测装置精度不足。本发明提供一种检测装置，包括壳体。本发明的有益效果是：检测精度提高。' }],
    drawingDescriptions: [],
    embodiment: [{ kind: 'paragraph', text: '实施例1：包括壳体，检测精度提高。' }],
  },
}

function digestOf(draft: SpecDraft = DRAFT, figureEvidenceRefs: readonly string[] = []): string {
  const projection = filingDraftProjectionFromDraft(draft, filingTextsFromDraft(draft), { figureEvidenceRefs })
  return filingDraftProjectionDigest(projection)
}

type ProviderOptions = {
  readonly state?: Record<string, unknown>
  readonly completed?: boolean
  readonly degradedSteps?: readonly string[]
  readonly preflightReport?: FilingPreflightReport
  readonly reviewError?: Error
  readonly approvalError?: Error
  readonly missingApprovals?: boolean
  readonly missingPreflight?: boolean
  readonly missingFilingReview?: boolean
  readonly internalTraces?: readonly string[]
  readonly bodyPlaceholders?: readonly string[]
  readonly effectSourceHints?: readonly string[]
  readonly passed?: boolean
  readonly errors?: readonly string[]
  readonly onBuild?: () => void
  readonly hygieneProfile?: 'review' | 'formal'
  readonly hygieneDigest?: string
  readonly omitHygiene?: boolean
  readonly reviewReport?: (report: FilingReviewReport) => FilingReviewReport
  readonly approvalResult?: (result: ApprovalVerificationResult) => ApprovalVerificationResult
  readonly preflightDigest?: string
  readonly preflightBlockingPassed?: boolean
  readonly figureEvidence?: {
    readonly caseId: CaseId
    readonly svgSha256: string
    readonly deliveryStatus?: FigureCheckReport['status']
  }
  readonly figureMetrics?: readonly Record<string, unknown>[]
  readonly figures?: number
}

const CLEAN_PREFLIGHT: FilingPreflightReport = {
  violations: [],
  notAssessed: [],
  formalBlockingPassed: true,
  draftDigest: 'd'.repeat(64),
}

function buildSpawner(options: ProviderOptions) {
  const buildReport = JSON.stringify({
    status: 'ok',
    out: '/out/a.docx',
    sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
    numbering_total: 0,
    upstream_numbering_seen: 0,
    template_style: {
      section_count: 5,
      eastAsia: '宋体',
      ascii: 'Times New Roman',
      cs: 'Times New Roman',
      size_pt: 12,
      line_spacing: 1.5,
      first_line_indent: 0,
      sizes_pt: [12],
      line_spacings: [1.5],
    },
    ...(options.figureMetrics === undefined ? {} : { figure_metrics: options.figureMetrics }),
  })
  return fakeSubprocess((spec) => {
    const argv = argvOf(spec)
    const script = argv[1] ?? ''
    if (script.endsWith('render_figures.py')) {
      const outDir = argv[argv.indexOf('--out-dir') + 1]
      if (outDir !== undefined) {
        mkdirSync(outDir, { recursive: true })
        const rendered = join(outDir, 'rendered.png')
        writeFileSync(rendered, 'rendered')
        return stdoutHandle(JSON.stringify({ status: 'ok', figures: [rendered] }))
      }
      return stdoutHandle(JSON.stringify({ status: 'ok', figures: ['/tmp/rendered.png'] }))
    }
    if (script.endsWith('build.py')) {
      options.onBuild?.()
      const out = argv[argv.indexOf('--out') + 1]
      if (out !== undefined) {
        const contentPath = argv[argv.indexOf('--content') + 1]
        const content = contentPath === undefined
          ? { figures: [] }
          : JSON.parse(readFileSync(contentPath, 'utf8')) as { figures?: string[] }
        const abstractMetric = options.figureMetrics?.find(metric => metric['section'] === 'abstract_figure')
        writeFileSync(out, fixtureDocx({
          figures: (content.figures ?? []).map(figure => ({ bytes: new Uint8Array(readFileSync(figure)) })),
          ...(typeof abstractMetric?.['placed_width_mm'] === 'number'
            ? { abstractWidthMm: abstractMetric['placed_width_mm'] }
            : {}),
          ...(typeof abstractMetric?.['placed_height_mm'] === 'number'
            ? { abstractHeightMm: abstractMetric['placed_height_mm'] }
            : {}),
        }))
      }
      return stdoutHandle(buildReport)
    }
    if (script.endsWith('verify.py')) {
      const profile = argv[argv.indexOf('--delivery-profile') + 1] ?? 'review'
      const policyDigest = argv[argv.indexOf('--content-policy-sha256') + 1] ?? `sha256:${'e'.repeat(64)}`
      const report = {
        passed: options.passed ?? true,
        errors: [...(options.errors ?? [])],
        info: {
          sections: 5,
          headers: ['说明书摘要'],
          paragraphs: 10,
          claims: 1,
          numbering: '无',
          tables: 0,
          figures: options.figures ?? 0,
          layout: { abstract: { paragraphs: 1, figures: 0 } },
          template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
          ...(options.omitHygiene === true
            ? {}
            : {
              content_hygiene: {
                delivery_profile: options.hygieneProfile ?? profile,
                policy_digest: options.hygieneDigest ?? policyDigest,
                internalTraces: [...(options.internalTraces ?? [])],
                bodyPlaceholders: [...(options.bodyPlaceholders ?? [])],
                bibliographicPlaceholders: [],
                effectSourceHints: [...(options.effectSourceHints ?? [])],
              },
            }),
        },
      }
      return stdoutHandle(JSON.stringify(report))
    }
    throw new Error(`unexpected engine script: ${script}`)
  }).spawner
}

function evidenceFixture(
  caseId: CaseId,
  svgSha256: string,
  deliveryStatus: FigureCheckReport['status'] = 'passed',
): Pick<FigureCapabilityProviders, 'artifacts' | 'verification' | 'deliveries' | 'caseChecks'> {
  const report: FigureCheckReport = { status: 'passed', findings: [], assessmentIssues: [], summary: 'passed' }
  const delivery: FigureCheckReport = {
    status: deliveryStatus,
    findings: [],
    assessmentIssues: [],
    summary: `delivery ${deliveryStatus}`,
  }
  const checks: FigureChecks = {
    renderCheck: report,
    annotationCheck: report,
    analysisComparison: report,
    reproducibilityCheck: report,
    evidenceCheck: { ...report, objects: [] },
    deliveryReview: delivery,
  }
  const artifactDigest = '3'.repeat(64)
  const artifactRef = `drawing_artifact@${'7'.repeat(64)}`
  const artifact: LegacyDrawingArtifact = {
    version: 1,
    caseId,
    figureId: 'fig-1' as never,
    figureNumber: 1,
    inputContent: { ref: 'input.json', sha256: 'c'.repeat(64), mediaType: 'application/json' },
    supportingEvidence: [],
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'd'.repeat(64) },
    styleRef: { id: 'cnipa', version: 1, digest: 'e'.repeat(64), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    digests: {
      legacySemanticDigest: 'f'.repeat(64),
      figureSourceDigest: '0'.repeat(64),
      configDigest: '1'.repeat(64),
      environmentDigest: '2'.repeat(64),
      artifactDigest,
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: svgSha256, deliveredSvgSha256: svgSha256 },
  }
  const record: FigureAcceptanceRecord = {
    version: 2,
    scope: 'figure',
    recordDigest: '6'.repeat(64),
    generatedBy: { tool: 'fixture', version: '1' },
    artifactRef,
    artifactDigest,
    checks,
    evidenceGrade: 'basic',
    manualReview: { status: 'approved', approvalReceiptRef: SIGN_REF },
  }
  return {
    artifacts: {
      read: async request => ({
        acceptanceRef: request.acceptanceRef,
        acceptance: {} as never,
        record,
        artifactRef,
        artifact,
      }),
    },
    verification: {
      verify: async () => ({ checks, consistent: true, issues: [] }),
    },
    deliveries: {
      record: async () => ({
        artifactRef: `drawing_artifact@${'9'.repeat(64)}`,
        artifactDigest,
        manifestSha256: '8'.repeat(64),
      }),
      preview: () => ({
        artifactRef: `drawing_artifact@${'9'.repeat(64)}`,
        artifactDigest,
        manifestSha256: '8'.repeat(64),
      }),
    },
    caseChecks: {
      verify: async () => ({
        checks: {
          setConsistency: report,
          claimReferenceCheck: report,
          claimRelationCheck: report,
        },
        consistent: true,
        issues: [],
      }),
    },
  }
}

function providerOptions(options: ProviderOptions = {}) {
  const reviewRequests: FilingReviewVerificationRequest[] = []
  const approvalRequests: ApprovalVerificationRequest[] = []
  const preflightRequests: FilingPreflightAuditRequest[] = []
  const approvals: NonNullable<FigureCapabilityProviders['approvals']> = {
    verify: async (request) => {
      approvalRequests.push(request)
      if (options.approvalError !== undefined) throw options.approvalError
      const result: ApprovalVerificationResult = { receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }
      return options.approvalResult?.(result) ?? result
    },
  }
  const evidence = options.figureEvidence === undefined
    ? undefined
    : evidenceFixture(
      options.figureEvidence.caseId,
      options.figureEvidence.svgSha256,
      options.figureEvidence.deliveryStatus,
    )
  const providers: FigureCapabilityProviders = {
    verification: evidence?.verification ?? { verify: () => Promise.reject(new Error('unused')) },
    artifacts: evidence?.artifacts ?? { read: () => Promise.reject(new Error('unused')) },
    approvals,
    ...(evidence === undefined ? {} : { deliveries: evidence.deliveries }),
    ...(evidence === undefined ? {} : { caseChecks: evidence.caseChecks }),
    ...(options.missingPreflight === true
      ? {}
      : {
        filingPreflight: {
          resolveFigureInputs: async () => ({ figureAnalysis: [], numeralTable: [], missing: [] }),
          auditDraft: (request) => {
            preflightRequests.push(request)
            const base = options.preflightReport ?? CLEAN_PREFLIGHT
            const texts = filingTextsFromDraft(request.draft)
            return {
              ...base,
              draftDigest: options.preflightDigest ?? draftTextsDigest({
                text: texts.text,
                claims: texts.claims,
                abstract: texts.abstract,
                title: request.draft.meta.title,
              }),
              ...(options.preflightBlockingPassed === undefined
                ? {}
                : { formalBlockingPassed: options.preflightBlockingPassed }),
            }
          },
        },
      }),
    ...(options.missingFilingReview === true
      ? {}
      : {
        filingReview: {
          verify: async (request) => {
            reviewRequests.push(request)
            if (options.reviewError !== undefined) throw options.reviewError
            const receipt: FilingReviewReceipt = buildFilingReviewReceipt({
              caseId: request.caseId,
              draftDigest: request.draftDigest,
              projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
              completed: options.completed ?? true,
              degradedSteps: [...(options.degradedSteps ?? [])],
              state: options.state ?? reviewState(),
            })
            const report: FilingReviewReport = { receiptRef: request.receiptRef, receipt }
            return options.reviewReport?.(report) ?? report
          },
        },
      }),
  }
  if (options.missingApprovals === true) {
    delete (providers as { -readonly [K in keyof FigureCapabilityProviders]?: FigureCapabilityProviders[K] }).approvals
  }
  return { providers, reviewRequests, approvalRequests, preflightRequests }
}

function setup(options: ProviderOptions = {}) {
  const work = mkdtempSync(join(tmpdir(), 'dsh-formal-delivery-'))
  const caseDir = join(work, 'CN-1')
  mkdirSync(caseDir, { recursive: true })
  const fixture = providerOptions(options)
  const engineOptions: BuildEngineOptions = {
    subprocess: buildSpawner(options),
    pythonPath: '/usr/bin/python3',
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    outputRoot: work,
    workRoot: work,
    figureScale: 1,
    timeoutMs: 1_000,
    figureEvidenceGate: 'off',
    figureCapabilities: () => fixture.providers,
  }
  return { work, caseDir, fixture, engineOptions }
}

function formalInput(overrides: Record<string, unknown> = {}): Parameters<typeof buildFiling>[0] {
  return {
    content: contentFromDraft(DRAFT),
    draft: DRAFT,
    outputName: '申请文件',
    outputDir: '/placeholder',
    deliveryProfile: 'formal',
    caseId: 'CN-1',
    filingReviewRef: REVIEW_REF,
    signingReceiptRef: SIGN_REF,
    ...overrides,
  }
}

function figureDraft(figurePath: string): SpecDraft {
  return {
    ...DRAFT,
    figureFiles: [figurePath],
    sections: {
      ...DRAFT.sections,
      drawingDescriptions: [{ kind: 'list', items: ['整体结构示意图'] }],
    },
  }
}

function abstractMetric(figurePath: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    section: 'abstract_figure',
    figure_index: 0,
    figure_number: 1,
    width_basis: 'section-box',
    box_mm: [40, 60],
    placed_width_mm: 40,
    placed_height_mm: 56.57,
    placed_scale: 0.190476,
    scale_source: 'svg-viewport',
    source: {
      kind: 'svg',
      path: figurePath,
      width_mm: 210,
      height_mm: 297,
      pixel_width: 1260,
      pixel_height: 1782,
      dpi_x: 72,
      dpi_y: 72,
      text_count: 5,
      has_generation_metadata: false,
    },
    paper_font_size_mm: 0.8571,
    font_size_source: 'svg-text',
    paper_char_height_mm: null,
    char_height_source: 'not-measured',
    shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'below-minimum' },
    ...overrides,
  }
}

async function expectCode(run: Promise<unknown>, code: string): Promise<Error> {
  let failure: unknown
  try {
    await run
  } catch (error) {
    failure = error
  }
  expect(failure).toBeInstanceOf(Error)
  expect(failure).toMatchObject({ code })
  return failure as Error
}

describe('formal filing delivery', () => {
  it.each([
    [
      'below-minimum',
      (path: string) => abstractMetric(path),
      ['0.8571 mm', '低于下限 1 mm', '度量来源 svg-text', '源 SVG /in/fig1.svg', '请增大摘要附图中文字号'],
    ],
    [
      'not-measured',
      (path: string) => abstractMetric(path, {
        source: {
          kind: 'svg',
          path,
          width_mm: 210,
          height_mm: 297,
          text_count: 0,
          has_generation_metadata: false,
        },
        paper_font_size_mm: null,
        font_size_source: 'not-measured',
        shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'not-measured' },
      }),
      ['未量测', 'fontSizeSource=not-measured', 'textCount=0', '下限 1 mm', '请改用带可量测 <text> 字号的 SVG'],
    ],
  ] as const)('rejects formal when the abstract figure font is %s before publishing', async (_label, metricFor, snippets) => {
    const sha = createHash('sha256').update(FIGURE_SVG).digest('hex')
    const value = setup({
      figureEvidence: { caseId: 'CN-1' as CaseId, svgSha256: sha },
      figureMetrics: [metricFor('/in/fig1.svg')],
    })
    try {
      const figurePath = join(value.work, 'fig1.svg')
      writeFileSync(figurePath, FIGURE_SVG)
      const draft = figureDraft(figurePath)
      const digest = digestOf(draft, [ACCEPTANCE_REF])
      const failure = await expectCode(
        buildFiling(
          formalInput({
            content: contentFromDraft(draft),
            draft,
            outputDir: value.work,
            acceptanceRef: ACCEPTANCE_REF,
          }),
          value.engineOptions,
          value.work,
          SIGNAL,
        ),
        'filing_figure_font_rejected',
      )
      for (const snippet of snippets) expect(failure.message).toContain(snippet)
      expect(existsSync(join(value.work, `申请文件.formal-${digest.slice(7)}.docx`))).toBe(false)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('accepts formal when the abstract figure is text-less line art without applying the font floor', async () => {
    const sha = createHash('sha256').update(FIGURE_SVG).digest('hex')
    const lineArtMetric = abstractMetric('/in/fig1.svg', {
      source: {
        kind: 'svg',
        path: '/in/fig1.svg',
        width_mm: 210,
        height_mm: 297,
        text_count: 0,
        outlined_text: false,
        has_generation_metadata: false,
      },
      paper_font_size_mm: null,
      font_size_source: 'not-measured',
      shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'not-measured' },
    })
    const value = setup({
      figureEvidence: { caseId: 'CN-1' as CaseId, svgSha256: sha },
      figureMetrics: [lineArtMetric],
      figures: 1,
    })
    try {
      const figurePath = join(value.work, 'fig1.svg')
      writeFileSync(figurePath, FIGURE_SVG)
      const draft = figureDraft(figurePath)
      const result = await buildFiling(
        formalInput({
          content: contentFromDraft(draft),
          draft,
          outputDir: value.work,
          acceptanceRef: ACCEPTANCE_REF,
          captionInImage: [true],
        }),
        value.engineOptions,
        value.work,
        SIGNAL,
      )
      expect(result.deliveryProfile).toBe('formal')
      expect(result.figureMetrics?.[0]?.source.outlinedText).toBe(false)
      expect(result.warnings.some(warning => warning.includes('摘要附图字号'))).toBe(false)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('builds a formal filing with figures when the abstract font meets the threshold', async () => {
    const sha = createHash('sha256').update(FIGURE_SVG).digest('hex')
    const value = setup({
      figureEvidence: { caseId: 'CN-1' as CaseId, svgSha256: sha },
      figureMetrics: [abstractMetric('/in/fig1.svg', {
        paper_font_size_mm: 1.3333,
        shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'ok' },
      })],
      figures: 1,
    })
    try {
      const figurePath = join(value.work, 'fig1.svg')
      writeFileSync(figurePath, FIGURE_SVG)
      const draft = figureDraft(figurePath)
      const digest = digestOf(draft, [ACCEPTANCE_REF])
      const result = await buildFiling(
        formalInput({
          content: contentFromDraft(draft),
          draft,
          outputDir: value.work,
          acceptanceRef: ACCEPTANCE_REF,
          captionInImage: [true],
        }),
        value.engineOptions,
        value.work,
        SIGNAL,
      )
      expect(result.docxPath).toBe(join(value.work, `申请文件.formal-${digest.slice(7)}.docx`))
      expect(result.deliveryProfile).toBe('formal')
      expect(result.figureMetrics).toMatchObject([{
        section: 'abstract_figure',
        paperFontSizeMm: 1.3333,
        fontSizeSource: 'svg-text',
      }])
      expect(result.warnings.some(warning => warning.includes('摘要附图字号'))).toBe(false)
      const manifest = await readFigureDeliveryManifest(result.deliveryManifestPath)
      expect(manifest).toMatchObject({
        version: 3,
        deliveryProfile: 'formal',
        draftDigest: digest,
        figures: [{
          figureNumber: 1,
          acceptanceRef: ACCEPTANCE_REF,
          artifactRef: `drawing_artifact@${'7'.repeat(64)}`,
          sourceFigureKind: 'svg',
          evidenceGrade: 'basic',
        }],
        verification: { passed: true, errors: [] },
      })
      expect(existsSync(result.docxPath)).toBe(true)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects formal figures when a consistent delivery review failed', async () => {
    const sha = createHash('sha256').update(FIGURE_SVG).digest('hex')
    const value = setup({
      figureEvidence: { caseId: 'CN-1' as CaseId, svgSha256: sha, deliveryStatus: 'failed' },
      figureMetrics: [abstractMetric('/in/fig1.svg', {
        paper_font_size_mm: 1.3333,
        shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'ok' },
      })],
      figures: 1,
    })
    try {
      const figurePath = join(value.work, 'fig1.svg')
      writeFileSync(figurePath, FIGURE_SVG)
      const draft = figureDraft(figurePath)
      await expectCode(
        buildFiling(
          formalInput({
            content: contentFromDraft(draft),
            draft,
            outputDir: value.work,
            acceptanceRef: ACCEPTANCE_REF,
            captionInImage: [true],
          }),
          value.engineOptions,
          value.work,
          SIGNAL,
        ),
        'figure_evidence_rejected',
      )
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('builds a formal filing with verified review, signoff, digest filename and v3 manifest', async () => {
    const value = setup()
    try {
      const digest = digestOf()
      const result = await buildFiling(
        formalInput({ outputDir: value.work }),
        value.engineOptions,
        value.work,
        SIGNAL,
      )
      expect(result.deliveryProfile).toBe('formal')
      expect(result.docxPath).toBe(join(value.work, `申请文件.formal-${digest.slice(7)}.docx`))
      expect(result.draftDigest).toBe(digest)
      expect(result.signingReceiptRef).toBe(SIGN_REF)
      expect(result.pendingBibliographic).toEqual([
        { field: 'applicant', value: '待补录' },
        { field: 'agent', value: '____' },
      ])
      expect(value.fixture.reviewRequests[0]).toMatchObject({
        caseId: 'CN-1', receiptRef: REVIEW_REF, draftDigest: digest, projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
      })
      expect(value.fixture.approvalRequests[0]).toMatchObject({
        caseId: 'CN-1',
        receiptRef: SIGN_REF,
        expected: { scope: 'filing-formal', deliveryProfile: 'formal', draftDigest: digest },
      })
      expect(value.fixture.preflightRequests).toHaveLength(1)
      expect(result.figures).toEqual([])
      expect(result.figureEvidence).toBeUndefined()
      const manifest = await readFigureDeliveryManifest(result.deliveryManifestPath)
      expect(manifest).toMatchObject({
        version: 3,
        caseId: 'CN-1',
        deliveryProfile: 'formal',
        draftDigest: digest,
        filingReviewRef: REVIEW_REF,
        signingReceiptRef: SIGN_REF,
        figures: [],
        pendingBibliographic: [
          { field: 'applicant', value: '待补录' },
          { field: 'agent', value: '____' },
        ],
        verification: { passed: true, errors: [] },
      })
      const prose = renderBuildResult(result)
      expect(prose).toContain('交付档：formal（正式提交件）')
      expect(prose).toContain(`草案摘要：${digest}`)
      expect(prose).toContain(`签认 receipt：${SIGN_REF}`)
      expect(prose).toContain('待补录著录项：applicant=待补录、agent=____')
      expect(prose).toContain(result.deliveryManifestPath)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('defaults to review and marks filename, report and warnings', async () => {
    const value = setup({ internalTraces: ['内部复核稿'], bodyPlaceholders: ['待补录'], effectSourceHints: ['估算'] })
    try {
      const result = await buildFiling(
        formalInput({
          deliveryProfile: undefined,
          outputDir: value.work,
          filingReviewRef: undefined,
          signingReceiptRef: undefined,
        }),
        value.engineOptions,
        value.work,
        SIGNAL,
      )
      expect(result.deliveryProfile).toBe('review')
      expect(result.docxPath).toBe(join(value.work, '申请文件（待确认稿，非提交件）.docx'))
      expect(result.warnings).toEqual([
        '内容卫生（review 待确认稿）：内部痕迹未清除：内部复核稿',
        '内容卫生（review 待确认稿）：正文占位未清除：待补录',
        '效果来源提示：估算',
      ])
      const prose = renderBuildResult(result)
      expect(prose).toContain('交付档：review（待确认稿，非提交件）')
      const manifest = await readFigureDeliveryManifest(result.deliveryManifestPath)
      expect(manifest).toMatchObject({ version: 3, deliveryProfile: 'review' })
      expect(manifest.version === 3 && manifest.signingReceiptRef).toBeUndefined()
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('requires draft, caseId, filing_review_ref and signing_receipt_ref for formal', async () => {
    const value = setup()
    try {
      const base = formalInput({ outputDir: value.work })
      await expectCode(buildFiling({ ...base, draft: undefined } as never, value.engineOptions, value.work, SIGNAL), 'invalid_tool_input')
      await expectCode(buildFiling({ ...base, caseId: undefined } as never, value.engineOptions, value.work, SIGNAL), 'invalid_tool_input')
      await expectCode(buildFiling({ ...base, filingReviewRef: undefined } as never, value.engineOptions, value.work, SIGNAL), 'invalid_tool_input')
      const missingSignoff = await expectCode(
        buildFiling({ ...base, signingReceiptRef: undefined } as never, value.engineOptions, value.work, SIGNAL),
        'invalid_tool_input',
      )
      expect(missingSignoff.message).toContain('signing_receipt_ref')
      expect(missingSignoff.message).not.toContain('patentFigureCapabilities')
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports missing formal capability providers as setup gaps instead of missing signoff', async () => {
    for (const [key, expected] of [
      ['missingApprovals', 'patentFigureCapabilities.approvals'],
      ['missingPreflight', 'patentFigureCapabilities.filingPreflight'],
      ['missingFilingReview', 'patentFigureCapabilities.filingReview'],
    ] as const) {
      const value = setup({ [key]: true })
      try {
        const failure = await expectCode(
          buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
          'setup_required',
        )
        expect(failure.message).toContain(expected)
      } finally {
        rmSync(value.work, { recursive: true, force: true })
      }
    }
  })

  it.each([
    ['failed gates', { state: { ...passingState(), figure_consistency_status: 'failed' } }, '失败门'],
    ['unassessed gates', { state: { ...passingState(), figure_consistency_status: 'not_assessed' } }, '未评估门'],
    ['degraded stages', { completed: false, degradedSteps: ['enablement_report'], state: { ...passingState(), enablement_passed: null, figure_consistency_status: 'not_applicable' } }, '降级阶段'],
    ['uncleared revision ledger', { state: { ...passingState(), figure_consistency_status: 'not_applicable', revision_ledger_reconciliation: { roundCount: 1, persisting: 1, dismissed: 0, unclassified: 0 } } }, '修订账本'],
  ] as const)('rejects formal when the review receipt has %s', async (_label, receiptOptions, message) => {
    const value = setup(receiptOptions)
    try {
      const failure = await expectCode(
        buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
        'filing_review_rejected',
      )
      expect(failure.message).toContain(message)
      expect(existsSync(join(value.work, `申请文件.formal-${digestOf().slice(7)}.docx`))).toBe(false)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects formal when preflight fails or providers are missing', async () => {
    const bad = setup({
      preflightReport: {
        violations: [{
          rule: 'figure_number_spacing',
          family: 'figures',
          severity: 'error',
          blocking: true,
          message: '图号不得留空格',
        }],
        notAssessed: [],
        formalBlockingPassed: false,
        draftDigest: 'd'.repeat(64),
      },
    })
    try {
      const failure = await expectCode(
        buildFiling(formalInput({ outputDir: bad.work }), bad.engineOptions, bad.work, SIGNAL),
        'filing_preflight_rejected',
      )
      expect(failure.message).toContain('figure_number_spacing')
    } finally {
      rmSync(bad.work, { recursive: true, force: true })
    }
    for (const key of ['missingPreflight', 'missingFilingReview', 'missingApprovals'] as const) {
      const value = setup({ [key]: true })
      try {
        await expectCode(
          buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
          'setup_required',
        )
      } finally {
        rmSync(value.work, { recursive: true, force: true })
      }
    }
  })

  it('rejects preflight reports whose digest or blocking summary contradicts the draft', async () => {
    for (const [options, message] of [
      [{ preflightDigest: `sha256:${'f'.repeat(64)}` }, '草案摘要'],
      [{ preflightBlockingPassed: false }, 'formalBlockingPassed'],
    ] as const) {
      const value = setup(options)
      try {
        const failure = await expectCode(
          buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
          'filing_preflight_failed',
        )
        expect(failure.message).toContain(message)
      } finally {
        rmSync(value.work, { recursive: true, force: true })
      }
    }
  })

  it('rejects review reports whose receipt bindings do not match the request', async () => {
    const mismatches: [string, (report: FilingReviewReport) => FilingReviewReport][] = [
      ['receiptRef', report => ({ ...report, receiptRef: `filing_review@${'f'.repeat(64)}` })],
      ['caseId', report => ({ ...report, receipt: { ...report.receipt, caseId: 'OTHER-CASE' } })],
      ['draftDigest', report => ({ ...report, receipt: { ...report.receipt, draftDigest: `sha256:${'f'.repeat(64)}` } })],
      ['projectionVersion', report => ({ ...report, receipt: { ...report.receipt, projectionVersion: 2 as never } })],
    ]
    for (const [field, mutate] of mismatches) {
      const value = setup({ reviewReport: mutate })
      try {
        const failure = await expectCode(
          buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
          'filing_review_rejected',
        )
        expect(failure.message).toContain(field)
      } finally {
        rmSync(value.work, { recursive: true, force: true })
      }
    }
  })

  it('rejects signing results that do not confirm the requested approved receipt', async () => {
    const mismatches: [ApprovalVerificationResult, string][] = [
      [{ receiptRef: `figure_review@${'f'.repeat(64)}`, issuer: 'host', decision: 'approved' }, 'receiptRef'],
      [{ receiptRef: SIGN_REF, issuer: 'host', decision: 'rejected' }, 'decision'],
    ]
    for (const [result, field] of mismatches) {
      const value = setup({ approvalResult: () => result })
      try {
        const failure = await expectCode(
          buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
          'filing_signoff_rejected',
        )
        expect(failure.message).toContain(field)
      } finally {
        rmSync(value.work, { recursive: true, force: true })
      }
    }
  })

  it('rejects formal verification reports that omit or mismatch content hygiene', async () => {
    for (const [options, message] of [
      [{ omitHygiene: true }, '缺少内容卫生扫描结果'],
      [{ hygieneProfile: 'review' }, '内容卫生档位'],
      [{ hygieneDigest: `sha256:${'f'.repeat(64)}` }, '内容卫生策略摘要'],
    ] as const) {
      const value = setup(options)
      try {
        const failure = await expectCode(
          buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
          'filing_verification_failed',
        )
        expect(failure.message).toContain(message)
        expect(existsSync(join(value.work, `申请文件.formal-${digestOf().slice(7)}.docx`))).toBe(false)
      } finally {
        rmSync(value.work, { recursive: true, force: true })
      }
    }
    for (const options of [{ hygieneProfile: 'formal' }, { hygieneDigest: `sha256:${'f'.repeat(64)}` }] as const) {
      const value = setup(options)
      try {
        await expectCode(
          buildFiling(formalInput({
            deliveryProfile: undefined,
            outputDir: value.work,
            filingReviewRef: undefined,
            signingReceiptRef: undefined,
          }), value.engineOptions, value.work, SIGNAL),
          'filing_verification_failed',
        )
      } finally {
        rmSync(value.work, { recursive: true, force: true })
      }
    }
  })

  it('maps signing receipt verifier failures to stable codes', async () => {
    for (const [error, code] of [
      [new FigureCapabilityError('scope-mismatch', 'scope wrong'), 'scope-mismatch'],
      [new Error('store down'), 'filing_signoff_rejected'],
    ] as const) {
      const value = setup({ approvalError: error })
      try {
        await expectCode(
          buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
          code,
        )
      } finally {
        rmSync(value.work, { recursive: true, force: true })
      }
    }
  })

  it('rejects formal when the actual DOCX verification reports hygiene errors and keeps old artifacts', async () => {
    const value = setup({
      passed: false,
      errors: ["内部痕迹未清除：'内部复核稿'"],
    })
    try {
      const oldPath = join(value.work, `申请文件.formal-${'0'.repeat(64)}.docx`)
      writeFileSync(oldPath, 'old-formal')
      await expectCode(
        buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
        'filing_verification_failed',
      )
      expect(readFileSync(oldPath, 'utf8')).toBe('old-formal')
      expect(existsSync(join(value.work, `申请文件.formal-${digestOf().slice(7)}.docx`))).toBe(false)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('removes the new formal DOCX when the delivery manifest cannot be written', async () => {
    const value = setup()
    try {
      const docxPath = join(value.work, `申请文件.formal-${digestOf().slice(7)}.docx`)
      mkdirSync(`${docxPath.slice(0, -'.docx'.length)}.figure-delivery.json`, { recursive: true })
      const failure = await expectCode(
        buildFiling(formalInput({ outputDir: value.work }), value.engineOptions, value.work, SIGNAL),
        'filing_delivery_manifest_write_failed',
      )
      expect(failure.message).toContain('已删除本次成品')
      expect(existsSync(docxPath)).toBe(false)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('validates formal output stems, signing case resolution and content hygiene reports', async () => {
    const value = setup()
    try {
      expect(() => filingOutputStem('x', 'formal')).toThrow(/draftDigest/)
      expect(() => filingOutputStem('x', 'formal', 'sha256:abc')).toThrow(/draftDigest/)
      expect(filingOutputStem('x', 'formal', `sha256:${'a'.repeat(64)}`)).toBe(`x.formal-${'a'.repeat(64)}`)
      expect(filingOutputStem('x')).toBe('x（待确认稿，非提交件）')

      const { workRoot: _workRoot, ...withoutWorkRoot } = value.engineOptions
      const missingCase = await expectCode(
        buildFiling(formalInput({ outputDir: value.work, caseId: 'MISSING-CASE' }), withoutWorkRoot, value.work, SIGNAL),
        'invalid_tool_input',
      )
      expect(missingCase.message).toContain('案卷目录')

      const docxPath = join(value.work, 'a.docx')
      writeFileSync(docxPath, 'docx')
      const hygiene = {
        delivery_profile: 'review',
        policy_digest: `sha256:${'a'.repeat(64)}`,
        internalTraces: [],
        bodyPlaceholders: [],
        bibliographicPlaceholders: [],
        effectSourceHints: [],
      }
      const verifyWith = (contentHygiene: Record<string, unknown>) => verifyFiling(
        { docxPath },
        {
          subprocess: fakeSubprocess(() => stdoutHandle(JSON.stringify({
            passed: true,
            errors: [],
            info: {
              sections: 5,
              headers: [],
              paragraphs: 1,
              claims: 1,
              numbering: '无',
              tables: 0,
              figures: 0,
              layout: {},
              template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
              content_hygiene: contentHygiene,
            },
          }))).spawner,
          pythonPath: '/usr/bin/python3',
          specPath: defaultSpecPath(),
          templatePath: defaultTemplatePath(),
          timeoutMs: 1_000,
        },
        SIGNAL,
        value.work,
      )
      await expect(verifyWith({ ...hygiene, delivery_profile: 'draft' })).rejects.toThrow(/delivery_profile/)
      await expect(verifyWith({ ...hygiene, internalTraces: [1] })).rejects.toThrow(/internalTraces/)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('keeps an existing artifact when a review manifest write fails', async () => {
    const value = setup()
    try {
      const docxPath = join(value.work, '申请文件（待确认稿，非提交件）.docx')
      writeFileSync(docxPath, 'old-review')
      mkdirSync(join(value.work, '申请文件（待确认稿，非提交件）.figure-delivery.json'))
      const failure = await expectCode(
        buildFiling(formalInput({
          deliveryProfile: undefined,
          outputDir: value.work,
          filingReviewRef: undefined,
          signingReceiptRef: undefined,
        }), value.engineOptions, value.work, SIGNAL),
        'filing_delivery_manifest_write_failed',
      )
      expect(failure.message).toContain('已恢复旧成品')
      expect(readFileSync(docxPath, 'utf8')).toBe('old-review')
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects a delivered PDF that changes while the build runs', async () => {
    const value = setup()
    try {
      const pdfPath = join(value.work, '申请文件（待确认稿，非提交件）.pdf')
      writeFileSync(pdfPath, 'pdf-1')
      const engineOptions: BuildEngineOptions = {
        ...value.engineOptions,
        subprocess: buildSpawner({ onBuild: () => { writeFileSync(pdfPath, 'pdf-2') } }),
        figureCapabilities: () => providerOptions().providers,
      }
      await expectCode(
        buildFiling(formalInput({
          deliveryProfile: undefined,
          outputDir: value.work,
          deliveryPdf: pdfPath,
          filingReviewRef: undefined,
          signingReceiptRef: undefined,
        }), engineOptions, value.work, SIGNAL),
        'filing_verification_failed',
      )
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })
})
