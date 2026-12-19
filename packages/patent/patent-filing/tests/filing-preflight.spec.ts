/**
 * 成文预检的 strict/review 两档、同案 artifact 输入与成文工具接线。
 */

import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  filingTextsFromDraft,
  buildFiling,
  createBuildPatentFilingTool,
  DEFAULT_ENGINE_TIMEOUT_MS,
  defaultSpecPath,
  defaultTemplatePath,
  PatentFilingError,
  renderBuildResult,
} from '@deepseek-ai/dsh-patent-filing'
import type { BuildEngineOptions, FilingBuildResult, FilingContent } from '@deepseek-ai/dsh-patent-filing'
import type {
  AcceptanceArtifactResult,
  CaseId,
  FilingReviewReceipt,
  FilingReviewReceiptVerifier,
  FilingReviewReport,
  FigureAcceptanceRecord,
  FigureCapabilityProviders,
  FigureCheckReport,
  FigureChecks,
  FigureId,
  FigureVerificationResult,
  FilingPreflightProvider,
  FilingPreflightReport,
  FilingPreflightResolveRequest,
  FilingPreflightAuditRequest,
  LegacyDrawingArtifact,
  SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  FigureCapabilityError,
  buildFilingReviewReceipt,
  draftTextsDigest,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  filingReviewReceiptRef,
  validateSpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'
import { fixtureDocx } from './docx-fixture.ts'

function buildReport(): string {
  return JSON.stringify({
    status: 'ok',
    out: '/out/a.docx',
    sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
    numbering_total: 7,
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
  })
}

function verifyReport(): string {
  return JSON.stringify({
    passed: true,
    errors: [],
    info: {
      sections: 5,
      headers: ['说明书摘要'],
      paragraphs: 10,
      claims: 2,
      numbering: '1..7',
      tables: 0,
      figures: 1,
      layout: { abstract: { paragraphs: 1, figures: 0 } },
      template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
    },
  })
}

function report(status: FigureCheckReport['status']): FigureCheckReport {
  return { status, findings: [], assessmentIssues: [], summary: status }
}

const CONTENT: FilingContent = {
  abstract: ['摘要正文。'],
  claims: ['1. 一种装置，其特征在于，包括本体。'],
  specification: [{ kind: 'p', text: '本发明属于机械领域。' }],
  figures: ['/tmp/fig1.png'],
}

function draftFixture(figure: string, withFigure = true): SpecDraft {
  return validateSpecDraft({
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-16',
    },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['本发明公开一种装置，包括本体。'],
    figureFiles: withFigure ? [figure] : [],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: withFigure ? [{ kind: 'list', items: ['整体结构示意图'] }] : [],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  })
}

function preflightDigestOf(draft: SpecDraft): string {
  const texts = filingTextsFromDraft(draft)
  return draftTextsDigest({ text: texts.text, claims: texts.claims, abstract: texts.abstract, title: draft.meta.title })
}

function buildOptions(
  spawner: BuildEngineOptions['subprocess'],
  overrides: Partial<BuildEngineOptions> = {},
): BuildEngineOptions {
  return {
    subprocess: spawner,
    pythonPath: '/usr/bin/python3',
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    figureScale: 3,
    figureEvidenceGate: 'off',
    timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    ...overrides,
  }
}

function answering(): {
  spawner: BuildEngineOptions['subprocess']
  calls: ReturnType<typeof fakeSubprocess>['calls']
} {
  return fakeSubprocess((spec) => {
    const argv = argvOf(spec)
    const script = argv[1] ?? ''
    if (script.endsWith('build.py')) {
      const out = argv[argv.indexOf('--out') + 1]
      if (out !== undefined) {
        const contentPath = argv[argv.indexOf('--content') + 1]
        const figures = contentPath === undefined
          ? []
          : (JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }).figures
            .map(figure => ({ bytes: new Uint8Array(readFileSync(figure)) }))
        writeFileSync(out, fixtureDocx({ figures }))
      }
      return stdoutHandle(buildReport())
    }
    if (script.endsWith('verify.py')) return stdoutHandle(verifyReport())
    throw new Error(`unexpected engine script: ${script}`)
  })
}

const CLEAN_REPORT: FilingPreflightReport = {
  violations: [
    {
      rule: 'clarity',
      family: 'description',
      severity: 'warning',
      blocking: false,
      message: '模糊表述',
    },
  ],
  notAssessed: [
    { id: 'enablement', label: '充分公开', reason: '待实体判断', blocking: false },
  ],
  formalBlockingPassed: true,
  draftDigest: preflightDigestOf(draftFixture('fig1.png')),
}

const BAD_REPORT: FilingPreflightReport = {
  violations: [
    {
      rule: 'figure_number_spacing',
      family: 'figures',
      severity: 'error',
      blocking: true,
      message: '图号不得留空格',
      matchedSentence: '如图 1 所示',
      suggestion: '写作图1',
    },
    {
      rule: 'clarity',
      family: 'description',
      severity: 'warning',
      blocking: false,
      message: '模糊表述',
    },
  ],
  notAssessed: [
    { id: 'numeral-table', label: '附图标记表', reason: '未提供标号表', blocking: true },
    { id: 'enablement', label: '充分公开', reason: '待实体判断', blocking: false },
  ],
  formalBlockingPassed: false,
  draftDigest: preflightDigestOf(draftFixture('fig1.png')),
}

function captureProvider(
  report: FilingPreflightReport = CLEAN_REPORT,
): {
  readonly provider: FilingPreflightProvider
  readonly resolveRequests: FilingPreflightResolveRequest[]
  readonly auditRequests: FilingPreflightAuditRequest[]
} {
  const resolveRequests: FilingPreflightResolveRequest[] = []
  const auditRequests: FilingPreflightAuditRequest[] = []
  const provider: FilingPreflightProvider = {
    async resolveFigureInputs(request) {
      resolveRequests.push(request)
      return {
        figureAnalysis: [{ figureNumber: 1, usable: true, components: [] }],
        numeralTable: [],
        missing: [],
      }
    },
    auditDraft(request) {
      auditRequests.push(request)
      return { ...report, draftDigest: preflightDigestOf(request.draft) }
    },
  }
  return { provider, resolveRequests, auditRequests }
}

function providersWith(preflight: FilingPreflightProvider): FigureCapabilityProviders {
  return {
    verification: { verify: () => Promise.reject(new Error('unused')) },
    artifacts: { read: () => Promise.reject(new Error('unused')) },
    approvals: { verify: () => Promise.reject(new Error('unused')) },
    filingPreflight: preflight,
  }
}

async function expectCode(run: Promise<unknown>, code: string): Promise<PatentFilingError> {
  let failure: unknown
  try {
    await run
  } catch (error) {
    failure = error
  }
  expect(failure).toBeInstanceOf(PatentFilingError)
  expect(failure).toMatchObject({ code })
  return failure as PatentFilingError
}

function withTemp<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-preflight-'))
  return run(dir).finally(() => { rmSync(dir, { recursive: true, force: true }) })
}

function contentFor(dir: string): { readonly figure: string; readonly content: FilingContent } {
  const figure = join(dir, 'fig1.png')
  writeFileSync(figure, 'png')
  return { figure, content: { ...CONTENT, figures: [figure] } }
}

describe('buildFiling 成文预检', () => {
  it('草案与内容模型申请类型冲突时直接拒绝，不静默采用较宽松者', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner } = answering()
    await expectCode(buildFiling(
      {
        content: { ...content, patentType: 'invention' },
        draft: { ...draftFixture(figure), patentType: 'utility_model' },
        outputName: 'x',
        outputDir: dir,
        caseId: 'CN-1',
      },
      buildOptions(spawner, { workRoot: dir }),
      dir,
      new AbortController().signal,
    ), 'filing_application_type_conflict')
  }))

  it('review 档把阻断项写入 warnings 与结构化摘要并继续成文', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner } = answering()
    const captured = captureProvider(BAD_REPORT)
    const result = await buildFiling(
      {
        content,
        draft: draftFixture(figure),
        outputName: 'x',
        outputDir: dir,
        caseId: 'CN-1',
      },
      buildOptions(spawner, {
        workRoot: dir,
        figureCapabilities: () => providersWith(captured.provider),
      }),
      dir,
      new AbortController().signal,
    )
    expect(result.verification.passed).toBe(true)
    expect(result.filingPreflight).toEqual({
      formalBlockingPassed: false,
      draftDigest: BAD_REPORT.draftDigest,
      blockingViolations: [BAD_REPORT.violations[0]],
      blockingNotAssessed: [BAD_REPORT.notAssessed[0]],
    })
    expect(result.warnings).toContain('正式提交预检：figure_number_spacing：图号不得留空格')
    expect(result.warnings).toContain('正式提交预检未评估：附图标记表——未提供标号表')
    expect(result.warnings.join('\n')).not.toContain('模糊表述')
    expect(result.warnings.join('\n')).not.toContain('待实体判断')
    const rendered = renderBuildResult(result)
    expect(rendered).toContain('正式提交预检：未通过（2 项阻断）')
    expect(rendered).toContain(`draft ${preflightDigestOf(draftFixture(figure)).slice(0, 23)}…`)
    expect(captured.resolveRequests).toHaveLength(1)
    expect(captured.resolveRequests[0]).toMatchObject({
      caseDir: join(dir, 'CN-1'),
      figureCount: 1,
      bindings: [],
    })
    expect(captured.auditRequests[0]?.inputs.figureAnalysis).toEqual([
      { figureNumber: 1, usable: true, components: [] },
    ])
  }))

  it('strict 档放行合法草案并省略未解析案卷目录', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner } = answering()
    const captured = captureProvider(CLEAN_REPORT)
    const result = await buildFiling(
      {
        content,
        draft: draftFixture(figure),
        outputName: 'x',
        outputDir: dir,
      },
      buildOptions(spawner, {
        filingPreflightGate: 'error',
        figureCapabilities: () => providersWith(captured.provider),
      }),
      dir,
      new AbortController().signal,
    )
    expect(result.filingPreflight).toEqual({
      formalBlockingPassed: true,
      draftDigest: CLEAN_REPORT.draftDigest,
      blockingViolations: [],
      blockingNotAssessed: [],
    })
    expect(result.warnings.join('\n')).not.toContain('正式提交预检')
    expect(renderBuildResult(result)).toContain('正式提交预检：通过')
    expect(captured.resolveRequests[0]).not.toHaveProperty('caseDir')
  }))

  it('strict 档在写出 DOCX 前拒绝阻断项', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner, calls } = answering()
    const captured = captureProvider(BAD_REPORT)
    const failure = await expectCode(buildFiling(
      {
        content,
        draft: draftFixture(figure),
        outputName: 'blocked',
        outputDir: dir,
      },
      buildOptions(spawner, {
        filingPreflightGate: 'error',
        figureCapabilities: () => providersWith(captured.provider),
      }),
      dir,
      new AbortController().signal,
    ), 'filing_preflight_rejected')
    expect(failure.message).toContain('figure_number_spacing')
    expect(failure.message).toContain('命中句：如图 1 所示')
    expect(failure.message).toContain('修法：写作图1')
    expect(failure.message).toContain('未评估 numeral-table：附图标记表——未提供标号表')
    expect(failure.message).toContain('不会写出 docx')
    expect(failure.message).not.toContain('模糊表述')
    expect(failure.message).not.toContain('enablement')
    expect(existsSync(join(dir, 'blocked.docx'))).toBe(false)
    expect(calls).toHaveLength(0)
  }))

  it('strict 档拒绝无命中句与修法的阻断违规', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner } = answering()
    const captured = captureProvider({
      violations: [{
        rule: 'placeholder_content',
        family: 'structure',
        severity: 'error',
        blocking: true,
        message: '正文仍是占位内容',
      }],
      notAssessed: [],
      formalBlockingPassed: false,
      draftDigest: 'f'.repeat(64),
    })
    const failure = await expectCode(buildFiling(
      {
        content,
        draft: draftFixture(figure),
        outputName: 'blocked',
        outputDir: dir,
      },
      buildOptions(spawner, {
        filingPreflightGate: 'error',
        figureCapabilities: () => providersWith(captured.provider),
      }),
      dir,
      new AbortController().signal,
    ), 'filing_preflight_rejected')
    expect(failure.message).toContain('- placeholder_content：正文仍是占位内容')
    expect(failure.message).not.toContain('命中句：')
    expect(failure.message).not.toContain('修法：')
  }))

  it('legacy v1 缺图面分析时 strict 预检拒绝并在 review 档列出阻断未评估项', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner } = answering()
    const draft = draftFixture(figure)
    const reason = '图 1 的 legacy v1 制品只有标号分配表，没有图面标号分析结果，无法核验图面标号一致性；请改用 v2 PDIR 制品'
    const provider: FilingPreflightProvider = {
      resolveFigureInputs: async () => ({
        numeralTable: [{ numeral: '1' }],
        missing: [{ id: 'figure-analysis', label: '图面标号一致性', reason }],
      }),
      auditDraft: request => ({
        violations: [],
        notAssessed: [{ id: 'figure-analysis', label: '图面标号一致性', reason, blocking: true }],
        formalBlockingPassed: false,
        draftDigest: preflightDigestOf(request.draft),
      }),
    }
    const failure = await expectCode(buildFiling(
      { content, draft, outputName: 'legacy-strict', outputDir: dir },
      buildOptions(spawner, {
        filingPreflightGate: 'error',
        figureCapabilities: () => providersWith(provider),
      }),
      dir,
      new AbortController().signal,
    ), 'filing_preflight_rejected')
    expect(failure.message).toContain('legacy v1 制品')
    expect(failure.message).toContain('图 1')
    expect(existsSync(join(dir, 'legacy-strict.docx'))).toBe(false)

    const review = await buildFiling(
      { content, draft, outputName: 'legacy-review', outputDir: dir },
      buildOptions(spawner, {
        filingPreflightGate: 'warning',
        figureCapabilities: () => providersWith(provider),
      }),
      dir,
      new AbortController().signal,
    )
    expect(review.filingPreflight?.formalBlockingPassed).toBe(false)
    expect(review.filingPreflight?.blockingNotAssessed).toEqual([
      expect.objectContaining({ id: 'figure-analysis', reason }),
    ])
  }))

  it('部署未接线预检提供方时 strict 拒绝、review 跳过', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner } = answering()
    const draft = draftFixture(figure)
    await expectCode(buildFiling(
      { content, draft, outputName: 'strict', outputDir: dir },
      buildOptions(spawner, { filingPreflightGate: 'error' }),
      dir,
      new AbortController().signal,
    ), 'setup_required')
    await expectCode(buildFiling(
      { content, draft, outputName: 'strict', outputDir: dir },
      buildOptions(spawner, {
        filingPreflightGate: 'error',
        figureCapabilities: () => undefined,
      }),
      dir,
      new AbortController().signal,
    ), 'setup_required')

    const review = await buildFiling(
      { content, draft, outputName: 'review', outputDir: dir },
      buildOptions(spawner, { filingPreflightGate: 'warning' }),
      dir,
      new AbortController().signal,
    )
    expect(review.filingPreflight).toBeUndefined()
    expect(review.warnings.join('\n')).not.toContain('正式提交预检')
  }))

  it('缺少 draft 时 strict 拒绝、review 跳过预检', () => withTemp(async (dir) => {
    const { content } = contentFor(dir)
    const { spawner } = answering()
    await expectCode(buildFiling(
      { content, outputName: 'strict', outputDir: dir },
      buildOptions(spawner, { filingPreflightGate: 'error' }),
      dir,
      new AbortController().signal,
    ), 'invalid_tool_input')
    const review = await buildFiling(
      { content, outputName: 'review', outputDir: dir },
      buildOptions(spawner, { filingPreflightGate: 'warning' }),
      dir,
      new AbortController().signal,
    )
    expect(review.filingPreflight).toBeUndefined()
  }))

  it('预检提供方抛出非领域错误时包装为 filing_preflight_failed', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner } = answering()
    const provider: FilingPreflightProvider = {
      resolveFigureInputs: () => Promise.reject(new Error('disk down')),
      auditDraft: () => CLEAN_REPORT,
    }
    const failure = await expectCode(buildFiling(
      {
        content,
        draft: draftFixture(figure),
        outputName: 'x',
        outputDir: dir,
      },
      buildOptions(spawner, { figureCapabilities: () => providersWith(provider) }),
      dir,
      new AbortController().signal,
    ), 'filing_preflight_failed')
    expect(failure.message).toContain('disk down')
    expect(failure.cause).toBeInstanceOf(Error)
  }))

  it('预检提供方抛出 PatentFilingError 时原样透出', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner } = answering()
    const provider: FilingPreflightProvider = {
      resolveFigureInputs: () => Promise.resolve({ missing: [] }),
      auditDraft: () => { throw new PatentFilingError('自定义拒绝', 'custom_code') },
    }
    const failure = await expectCode(buildFiling(
      {
        content,
        draft: draftFixture(figure),
        outputName: 'x',
        outputDir: dir,
      },
      buildOptions(spawner, { figureCapabilities: () => providersWith(provider) }),
      dir,
      new AbortController().signal,
    ), 'custom_code')
    expect(failure.message).toBe('自定义拒绝')
  }))

  it('按同案验收绑定把 artifact 的图号、引用与 digest 传给预检', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const figureSha = createHash('sha256').update('png').digest('hex')
    const artifact: LegacyDrawingArtifact = {
      version: 1,
      caseId: 'CN-1' as CaseId,
      figureId: 'fig-1' as FigureId,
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
        artifactDigest: '3'.repeat(64),
        ruleVersion: '1',
      },
      chain: {
        checkedSvgSha256: '4'.repeat(64),
        deliveredSvgSha256: '5'.repeat(64),
        rasterSha256: figureSha,
      },
    }
    const checks: FigureChecks = {
      renderCheck: report('passed'),
      annotationCheck: report('passed'),
      analysisComparison: report('passed'),
      reproducibilityCheck: report('passed'),
      evidenceCheck: { ...report('passed'), objects: [] },
    }
    const artifactRef = `drawing_artifact@${'7'.repeat(64)}`
    const acceptanceRef = `figure_acceptance@${'a'.repeat(64)}`
    const record: FigureAcceptanceRecord = {
      version: 1,
      scope: 'figure',
      recordDigest: '6'.repeat(64),
      generatedBy: { tool: 'fixture', version: '1' },
      artifactRef,
      artifactDigest: artifact.digests.artifactDigest,
      checks,
      manualReview: { status: 'pending' },
    }
    const read: AcceptanceArtifactResult = {
      acceptanceRef,
      acceptance: {} as never,
      record,
      artifactRef,
      artifact,
    }
    const captured = captureProvider(CLEAN_REPORT)
    const providers: FigureCapabilityProviders = {
      artifacts: { read: () => Promise.resolve(read) },
      verification: {
        verify: () => Promise.resolve({
          checks,
          consistent: true,
          issues: [],
        } satisfies FigureVerificationResult),
      },
      approvals: { verify: () => Promise.reject(new Error('unused')) },
      filingPreflight: captured.provider,
    }
    const { spawner } = answering()
    const workRoot = join(dir, 'cases')
    await buildFiling(
      {
        content,
        draft: draftFixture(figure),
        outputName: 'x',
        outputDir: dir,
        caseId: 'CN-1',
        acceptanceRef,
      },
      buildOptions(spawner, {
        workRoot,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => providers,
      }),
      dir,
      new AbortController().signal,
    )
    expect(captured.resolveRequests[0]).toEqual({
      caseDir: join(workRoot, 'CN-1'),
      figureCount: 1,
      bindings: [{
        figureNumber: 1,
        artifactRef,
        artifactDigest: artifact.digests.artifactDigest,
      }],
    })
  }))

  it('把验收记录声明的申请类型传给成文预检', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const figureSha = createHash('sha256').update('png').digest('hex')
    const artifact: LegacyDrawingArtifact = {
      version: 1,
      caseId: 'CN-1' as CaseId,
      figureId: 'fig-1' as FigureId,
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
        artifactDigest: '3'.repeat(64),
        ruleVersion: '1',
      },
      chain: {
        checkedSvgSha256: '4'.repeat(64),
        deliveredSvgSha256: '5'.repeat(64),
        rasterSha256: figureSha,
      },
    }
    const checks: FigureChecks = {
      renderCheck: report('passed'),
      annotationCheck: report('passed'),
      analysisComparison: report('passed'),
      reproducibilityCheck: report('passed'),
      evidenceCheck: { ...report('passed'), objects: [] },
    }
    const artifactRef = `drawing_artifact@${'7'.repeat(64)}`
    const acceptanceRef = `figure_acceptance@${'a'.repeat(64)}`
    const read: AcceptanceArtifactResult = {
      acceptanceRef,
      acceptance: {
        figures: [
          { applicationType: 'invention' },
          { reviewCriteria: { delivery: { patentType: 'invention' } } },
          { reviewCriteria: {} },
          { reviewCriteria: { delivery: {} } },
        ],
      } as never,
      record: {
        version: 1,
        scope: 'figure',
        recordDigest: '6'.repeat(64),
        generatedBy: { tool: 'fixture', version: '1' },
        artifactRef,
        artifactDigest: artifact.digests.artifactDigest,
        checks,
        manualReview: { status: 'pending' },
      },
      artifactRef,
      artifact,
    }
    const captured = captureProvider(CLEAN_REPORT)
    const providers: FigureCapabilityProviders = {
      artifacts: { read: () => Promise.resolve(read) },
      verification: {
        verify: () => Promise.resolve({
          checks,
          consistent: true,
          issues: [],
        } satisfies FigureVerificationResult),
      },
      approvals: { verify: () => Promise.reject(new Error('unused')) },
      filingPreflight: captured.provider,
    }
    const { spawner } = answering()
    await buildFiling(
      {
        content,
        draft: draftFixture(figure),
        outputName: 'acceptance-type',
        outputDir: dir,
        caseId: 'CN-1',
        acceptanceRef,
      },
      buildOptions(spawner, {
        workRoot: dir,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => providers,
      }),
      dir,
      new AbortController().signal,
    )
    expect(captured.auditRequests[0]?.inputs.acceptanceApplicationType).toBe('invention')
  }))
})

describe('build_patent_filing 工具预检接线', () => {
  it('把受控草案传给引擎并渲染预检摘要', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const { spawner } = answering()
    const captured = captureProvider(BAD_REPORT)
    const tool = createBuildPatentFilingTool({
      ...buildOptions(spawner, {
        workRoot: dir,
        figureCapabilities: () => providersWith(captured.provider),
      }),
      outputRoot: dir,
    })
    const value = await tool.execute({
      draft: {
        meta: {
          caseNumber: 'CN2026-0001',
          title: '一种装置',
          applicant: '示例申请人',
          inventor: '示例发明人',
          agent: '示例代理',
          date: '2026-12-16',
        },
        claims: ['一种装置，其特征在于，包括本体。'],
        abstract: ['本发明公开一种装置，包括本体。'],
        figureFiles: [figure],
        sections: {
          technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
          background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
          summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
          drawingDescriptions: [{ kind: 'list', items: ['整体结构示意图'] }],
          embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
        },
      },
      outputName: 'tool-preflight',
    }, { signal: new AbortController().signal } as never) as FilingBuildResult
    expect(value.filingPreflight?.formalBlockingPassed).toBe(false)
    expect(value.warnings).toContain('正式提交预检：figure_number_spacing：图号不得留空格')
    const blocks = tool.output.render({}, value as never)
    expect(blocks[0]).toMatchObject({ type: 'text' })
    const text = (blocks[0] as { text: string }).text
    expect(text).toContain('正式提交预检：未通过（2 项阻断）')
    expect(content.figures).toEqual([figure])
    expect(captured.auditRequests).toHaveLength(1)
  }))
})


/** 提交前审核 receipt 的通过态执行态（仅测试使用）。 */
function passingReviewState(): Record<string, unknown> {
  return {
    profile: 'filing',
    spec_check_passed: true,
    figure_consistency_status: 'passed',
    figure_consistency_findings: [],
    enablement_passed: true,
    claim_breadth_passed: true,
    draft_review_passed: true,
    revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 0, unclassified: 0 },
    legal_gaps_passed: true,
    draft_quality_matrix: { passedAll: true, failed: 0, unassessed: 0 },
  }
}

function reviewReceiptFor(
  draft: SpecDraft,
  caseId: string,
  figureEvidenceRefs: string[] = [],
  emptyFigureInputs = false,
): FilingReviewReceipt {
  const projection = filingDraftProjectionFromDraft(draft, filingTextsFromDraft(draft), {
    ...(emptyFigureInputs
      ? {}
      : { figureAnalysis: [{ figureNumber: 1, usable: true, components: [] }], numeralTable: [] }),
    figureEvidenceRefs,
  })
  return buildFilingReviewReceipt({
    caseId,
    draftDigest: filingDraftProjectionDigest(projection),
    projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    completed: true,
    degradedSteps: [],
    state: passingReviewState(),
  })
}

describe('buildFiling 提交前审核 receipt 重读', () => {
  it('按引用校验 receipt，核对案件与当前草案摘要并渲染结果', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const draft = draftFixture(figure)
    const receipt = reviewReceiptFor(draft, 'CN-1')
    const ref = filingReviewReceiptRef(receipt)
    const requests: Parameters<FilingReviewReceiptVerifier['verify']>[0][] = []
    const verifier: FilingReviewReceiptVerifier = {
      async verify(request) {
        requests.push(request)
        return { receiptRef: ref, receipt }
      },
    }
    const { spawner } = answering()
    const captured = captureProvider(CLEAN_REPORT)
    const result = await buildFiling(
      {
        content,
        draft,
        outputName: 'reviewed',
        outputDir: dir,
        caseId: 'CN-1',
        filingReviewRef: ref,
      },
      buildOptions(spawner, {
        workRoot: dir,
        figureCapabilities: () => ({ ...providersWith(captured.provider), filingReview: verifier }),
      }),
      dir,
      new AbortController().signal,
    )
    expect(result.filingReview).toEqual({ receiptRef: ref, receipt })
    expect(requests).toEqual([{
      caseDir: join(dir, 'CN-1'),
      receiptRef: ref,
      caseId: 'CN-1',
      draftDigest: receipt.draftDigest,
      projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    }])
    expect(renderBuildResult(result)).toContain('申请文件审核：')
    expect(renderBuildResult(result)).toContain('处置 checks-clear')
  }))

  it('拒绝缺少草案、案号、目录、提供方或校验结果不匹配的请求', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const draft = draftFixture(figure)
    const receipt = reviewReceiptFor(draft, 'CN-1')
    const ref = filingReviewReceiptRef(receipt)
    const { spawner } = answering()
    const captured = captureProvider(CLEAN_REPORT)
    const provider = { ...providersWith(captured.provider), filingReview: createVerifier(receipt, ref) }
    const base = {
      content,
      outputName: 'x',
      outputDir: dir,
      caseId: 'CN-1',
      filingReviewRef: ref,
      draft,
    }
    const options = buildOptions(spawner, {
      workRoot: dir,
      figureCapabilities: () => provider,
    })
    const signal = new AbortController().signal
    const noDraft = { content, outputName: 'x', outputDir: dir, caseId: 'CN-1', filingReviewRef: ref }
    await expectCode(buildFiling(noDraft, options, dir, signal), 'invalid_tool_input')
    const noCaseId = { content, outputName: 'x', outputDir: dir, filingReviewRef: ref, draft }
    await expectCode(buildFiling(noCaseId, options, dir, signal), 'invalid_tool_input')
    await expectCode(buildFiling(
      { ...base, caseId: 'NO-SUCH-CASE' },
      buildOptions(spawner, { figureCapabilities: () => provider }),
      dir,
      signal,
    ), 'invalid_tool_input')
    await expectCode(buildFiling(
      base,
      buildOptions(spawner, { workRoot: dir, figureCapabilities: () => undefined }),
      dir,
      signal,
    ), 'setup_required')
    await expectCode(buildFiling(
      base,
      buildOptions(spawner, { workRoot: dir, figureCapabilities: () => providersWith(captured.provider) }),
      dir,
      signal,
    ), 'setup_required')
    await expectCode(buildFiling(
      base,
      buildOptions(spawner, {
        workRoot: dir,
        figureCapabilities: () => ({
          ...providersWith(captured.provider),
          filingReview: { verify: () => Promise.reject(new FigureCapabilityError('digest-mismatch', '旧稿据')) },
        }),
      }),
      dir,
      signal,
    ), 'digest-mismatch')
    const generic = await expectCode(buildFiling(
      base,
      buildOptions(spawner, {
        workRoot: dir,
        figureCapabilities: () => ({
          ...providersWith(captured.provider),
          filingReview: { verify: () => Promise.reject(new Error('boom')) },
        }),
      }),
      dir,
      signal,
    ), 'filing_review_rejected')
    expect(generic.message).toContain('boom')
  }))

  it('预检未解析出附图输入时按空数组计算投影摘要', () => withTemp(async (dir) => {
    const { figure, content } = contentFor(dir)
    const draft = draftFixture(figure)
    const { spawner } = answering()
    const provider: FilingPreflightProvider = {
      resolveFigureInputs: () => Promise.resolve({ missing: [] }),
      auditDraft: () => CLEAN_REPORT,
    }
    const receipt = reviewReceiptFor(draft, 'CN-1', [], true)
    const ref = filingReviewReceiptRef(receipt)
    const result = await buildFiling(
      { content, draft, outputName: 'empty-inputs', outputDir: dir, caseId: 'CN-1', filingReviewRef: ref },
      buildOptions(spawner, {
        workRoot: dir,
        figureCapabilities: () => ({
          ...providersWith(provider),
          filingReview: createVerifier(receipt, ref),
        }),
      }),
      dir,
      new AbortController().signal,
    )
    expect(result.filingReview?.receiptRef).toBe(ref)
  }))

  it('build_patent_filing 工具透传 filing_review_ref 并输出 filingReview', () => withTemp(async (dir) => {
    const { figure } = contentFor(dir)
    const draft = draftFixture(figure)
    const receipt = reviewReceiptFor(draft, 'CN-1')
    const ref = filingReviewReceiptRef(receipt)
    const { spawner } = answering()
    const captured = captureProvider(CLEAN_REPORT)
    const providers = {
      ...providersWith(captured.provider),
      filingReview: createVerifier(receipt, ref),
    }
    const tool = createBuildPatentFilingTool({
      ...buildOptions(spawner, {
        workRoot: dir,
        figureCapabilities: () => providers,
      }),
      outputRoot: dir,
    })
    const value = await tool.execute({
      draft,
      outputName: 'tool-reviewed',
      caseId: 'CN-1',
      filing_review_ref: ref,
    }, { signal: new AbortController().signal } as never) as FilingBuildResult
    expect(value.filingReview).toEqual({ receiptRef: ref, receipt })
    const blocks = tool.output.render({}, value as never)
    const text = (blocks[0] as { text: string }).text
    expect(text).toContain('申请文件审核：')
    expect(text).toContain(ref)
  }))
})

/** 构造与 receipt 精确匹配的校验器替身。 */
function createVerifier(receipt: FilingReviewReceipt, ref: string): FilingReviewReceiptVerifier {
  return {
    async verify(request): Promise<FilingReviewReport> {
      if (request.receiptRef !== ref || request.caseId !== receipt.caseId
        || request.draftDigest !== receipt.draftDigest || request.projectionVersion !== receipt.projectionVersion) {
        throw new FigureCapabilityError('digest-mismatch', 'receipt 与请求不一致')
      }
      return { receiptRef: ref, receipt }
    },
  }
}
