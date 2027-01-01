import { describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  recordDigest,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationGroupId,
  AnnotationId,
  CaseId,
  ComponentId,
  FigureAcceptanceRecord,
  FigureChecks,
  FigureId,
  PdirSemantic,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact, putContentAddressed, putApprovalReceipt, createApprovalReceiptVerifier } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  buildDrawingArtifactV2,
  buildLegacyDrawingArtifact,
  drawingArtifactRef,
  serializeLegacyArtifact,
  type LegacyArtifactBuildInput,
} from '../src/figure/artifact.ts'
import { buildFigureFormChecks, buildFigureAcceptanceFile, buildLegacyFigureChecks, notAssessedCheckReport } from '../src/figure/acceptance.ts'
import { draftComplianceReport } from '../src/figure/draft-evidence.ts'
import type { DraftFigureFacts } from '../src/figure/draft-evidence.ts'
import { checkFigureDelivery } from '../src/figure/delivery-review.ts'
import { buildEvidenceCheck } from '../src/figure/evidence/check.ts'
import { buildPdirFigureChecks } from '../src/figure/pdir-checks.ts'
import { caseSemanticDigest } from '../src/figure/pdir/expectation.ts'
import { checkFigureRendering, renderCheckReport } from '../src/figure/render-check.ts'
import { createFigureVerification } from '../src/figure/verification.ts'
import { createFigureCapabilityProviders } from '../src/figure/capabilities.ts'

/** `FigureVerification` 按 artifact 重算 legacy v1 检查，并拒绝手写状态。 */

const hex = (value: string): string => value.repeat(64)

/** 测试用复核提供方：信任 `host` 签发的语义 receipt。 */
function verification(options: { minFontMm?: number } = {}) {
  return createFigureVerification({
    ...options,
    approvals: createApprovalReceiptVerifier({ trustedIssuers: ['host'] }),
  })
}

function svg(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="30mm" viewBox="0 0 60 30">
  <rect x="1" y="1" width="58" height="28" fill="none" stroke="#000" stroke-width="0.35"/>
  ${body}
</svg>`
}

type SeedOptions = {
  readonly svgText?: string
  readonly writtenInput?: Record<string, unknown>
  /** Raw input text; replaces the serialized `writtenInput`. */
  readonly inputText?: string
  /** Store the input text as a `drawing_artifact@…` ref instead of writing a file. */
  readonly storeInput?: boolean
  /** Use this text's SHA-256 for the artifact chain instead of the input SVG. */
  readonly chainText?: string
  readonly numerals?: readonly { componentId: string; numeral: string }[]
  readonly renderOptions?: { readonly textClearanceMm?: number; readonly minFontMm?: number }
  readonly checks?: (
    artifact: ReturnType<typeof buildLegacyDrawingArtifact>,
    defaults: FigureChecks,
  ) => FigureChecks
}

async function seed(caseDir: string, options: SeedOptions = {}) {
  const svgText = options.svgText ?? svg('<text x="10" y="15" font-size="5">1</text>')
  const numerals = options.numerals ?? []
  const writtenInput = options.writtenInput ?? { svg: svgText, numerals }
  const inputText = options.inputText ?? JSON.stringify(writtenInput)
  let inputRef = 'figure-input.json'
  if (options.storeInput === true) {
    inputRef = (await putContentAddressed(caseDir, 'drawing_artifact', inputText)).ref
  } else {
    writeFileSync(join(caseDir, 'figure-input.json'), inputText)
  }
  const chainText = options.chainText ?? svgText
  const chainSha = sha256Hex(chainText)
  const buildInput: LegacyArtifactBuildInput = {
    caseId: caseDir as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: 1,
    inputContent: {
      ref: inputRef,
      sha256: sha256Hex(inputText),
      mediaType: 'application/json',
    },
    numerals,
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: hex('b') },
    styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    figureSourceDigest: chainSha,
    configDigest: hex('e'),
    ruleVersion: '1',
    checkedSvgSha256: chainSha,
    deliveredSvgSha256: chainSha,
  }
  const artifact = buildLegacyDrawingArtifact(buildInput)
  const stored = await putContentAddressed(caseDir, 'drawing_artifact', serializeLegacyArtifact(artifact).text)
  const defaults = buildLegacyFigureChecks(checkFigureRendering(svgText, options.renderOptions), artifact)
  const checks = options.checks?.(artifact, defaults) ?? defaults
  const recordBase = {
    version: 1 as const,
    scope: 'figure' as const,
    generatedBy: { tool: 'verify_patent_figure', version: '1' },
    artifactRef: stored.ref,
    artifactDigest: artifact.digests.artifactDigest,
    checks,
    manualReview: { status: 'pending' as const },
  }
  const record: FigureAcceptanceRecord = { ...recordBase, recordDigest: recordDigest(recordBase) }
  return { artifact, record, stored, svgText }
}

type PdirSeedOptions = {
  readonly svgText?: string
  /** Store the SVG as supporting evidence and match the chain hashes. */
  readonly withSvg?: boolean
  /** Add one specification-backed component and a semantic confirmation. */
  readonly confirmed?: boolean
  /** Where the SVG supporting evidence comes from. */
  readonly svgRef?: 'store' | 'file' | 'missing' | 'missing-file' | 'escape'
  /** Omit `geometryContent` from the artifact. */
  readonly withGeometry?: boolean
  /** Write this text as a file-backed PDIR-G while declaring the canonical hash. */
  readonly geometryFileText?: string
  /** Use a chain hash that does not match the SVG bytes. */
  readonly wrongSvgHash?: boolean
  /** Record one actual font file, making the environment reproducible. */
  readonly fonts?: boolean
  /** PDIR document application type (defaults to invention). */
  readonly applicationType?: 'invention' | 'utility_model'
}

/** Build a v2 artifact with one component, optional SVG evidence and a matching record. */
async function seedPdir(caseDir: string, options: PdirSeedOptions = {}) {
  const svgText = options.svgText ?? svg('<text x="10" y="15" font-size="5">1</text>')
  const svgSha = sha256Hex(svgText)
  const chainSha = options.wrongSvgHash === true ? hex('f') : svgSha
  const supportingEvidence: SourceContentRef[] = []
  if (options.withSvg !== false) {
    const ref = options.svgRef === 'missing'
      ? `drawing_artifact@${hex('9')}`
      : options.svgRef === 'missing-file'
        ? 'missing.svg'
        : options.svgRef === 'escape'
          ? '../outside.svg'
          : options.svgRef === 'file'
            ? 'figure.svg'
            : (await putContentAddressed(caseDir, 'drawing_artifact', svgText)).ref
    if (options.svgRef === 'file') writeFileSync(join(caseDir, 'figure.svg'), svgText)
    supportingEvidence.push({ ref, sha256: svgSha, mediaType: 'image/svg+xml' })
  }
  const hlrText = JSON.stringify({ version: 1, views: [] })
  supportingEvidence.push({
    ref: (await putContentAddressed(caseDir, 'drawing_artifact', hlrText)).ref,
    sha256: sha256Hex(hlrText),
    mediaType: 'application/json',
  })
  const annotationId = 'ann:1' as AnnotationId
  const geometryText = JSON.stringify({
    figureId: 'fig-1',
    widthMm: 100,
    heightMm: 100,
    elements: [{
      id: 'geom:numeral:1',
      owner: { kind: 'annotation', id: annotationId },
      role: 'numeral',
      shape: { kind: 'text', origin: { xMm: 10, yMm: 15 }, text: '1' },
      appearance: { stylePointer: '#/text' },
    }],
    anchors: [],
  })
  const geometryContent: SourceContentRef = options.geometryFileText === undefined
    ? {
      ref: (await putContentAddressed(caseDir, 'drawing_artifact', geometryText)).ref,
      sha256: sha256Hex(geometryText),
      mediaType: 'application/json',
    }
    : (() => {
      writeFileSync(join(caseDir, 'geometry.json'), options.geometryFileText)
      return {
        ref: 'geometry.json',
        sha256: sha256Hex(geometryText),
        mediaType: 'application/json',
      } as const
    })()
  const specText = '# 说明书\n\n壳体1与底座2固定连接。\n'
  const specSha = sha256Hex(specText)
  const specSource: SourceContentRef = {
    ref: (await putContentAddressed(caseDir, 'drawing_artifact', specText)).ref,
    sha256: specSha,
    mediaType: 'text/plain',
  }
  const evidence = {
    source: 'specification' as const,
    paragraph: '说明书#1',
    quote: '壳体1与底座2固定连接。',
    documentDigest: specSha,
    sourceContent: specSource,
  }
  const componentId = 'c1' as ComponentId
  const basePdir: PdirSemantic = {
    document: {
      version: 1,
      caseId: caseDir as CaseId,
      applicationType: options.applicationType ?? 'invention',
      components: [{
        id: componentId,
        name: '壳体',
        numeral: '1',
        kind: 'structure',
        evidence: [evidence],
      }],
      relations: [],
      sources: [specSource],
    },
    figures: [{
      id: 'fig-1' as FigureId,
      number: 1,
      typeId: 'dot.raw',
      views: [],
      components: [componentId],
      relations: [],
      payload: { version: 1, dot: 'digraph { c1 }' },
      annotations: [{
        id: annotationId,
        groupId: 'ann-group:1' as AnnotationGroupId,
        kind: 'numeral',
        target: { kind: 'figure', figureId: 'fig-1' as FigureId },
        text: '1',
        evidence: [evidence],
      }],
      constraints: [],
      issues: [],
    }],
  }
  const semanticDigest = caseSemanticDigest(basePdir)
  const confirmationRef = options.confirmed === true
    ? (await putApprovalReceipt(caseDir, {
      version: 1,
      caseId: caseDir as CaseId,
      scope: 'figure-semantic',
      decision: 'approved',
      reviewer: 'tester',
      reviewedAt: '2026-12-06T00:00:00.000Z',
      issuer: 'host',
      semanticDigest,
    })).receiptRef
    : undefined
  const pdir: PdirSemantic = options.confirmed === true
    ? {
      document: {
        ...basePdir.document,
        semanticConfirmation: {
          status: 'approved',
          semanticDigest,
          approvalReceiptRef: confirmationRef as string,
        },
      },
      figures: basePdir.figures,
    }
    : basePdir
  const engine = {
    renderer: 'svg-emitter' as const,
    version: '1',
    environment: {
      fontFiles: options.fonts === true ? [{ family: 'Noto Sans CJK', sha256: hex('a') }] : [],
      platform: 'darwin',
    },
  }
  const artifact = buildDrawingArtifactV2({
    pdir,
    figureId: 'fig-1' as FigureId,
    styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
    engine,
    configDigest: hex('e'),
    ruleVersion: '1',
    chain: { checkedSvgSha256: chainSha, deliveredSvgSha256: chainSha },
    supportingEvidence,
    ...(options.withGeometry === false ? {} : { geometryContent }),
  })
  const evidenceCheck = await buildEvidenceCheck({
    pdir,
    read: source => source.ref === specSource.ref ? specText : undefined,
    ...(options.confirmed === true
      ? {
        assessSemantics: () => Promise.resolve({
          semanticSupport: 'approved' as const,
          approvalReceiptRef: confirmationRef as string,
        }),
      }
      : {}),
  })
  const renderable = options.withSvg !== false
    && options.wrongSvgHash !== true
    && (options.svgRef === undefined || options.svgRef === 'store' || options.svgRef === 'file')
  const checks: FigureChecks = {
    renderCheck: renderable
      ? renderCheckReport(checkFigureRendering(svgText))
      : notAssessedCheckReport('render-check', 'artifact 的 supportingEvidence 没有与交付链哈希一致的 SVG，无法重算渲染检查。'),
    annotationCheck: options.withGeometry === false
      ? notAssessedCheckReport('annotation-check', 'artifact 没有可读的 geometryContent（PDIR-G），无法重算标注几何。')
      : {
        status: 'passed',
        findings: [],
        assessmentIssues: [],
        annotations: [{
          groupId: 'ann-group:1',
          annotationId: 'ann:1' as AnnotationId,
          numeral: '1',
          targetOwnership: 'not_applicable',
          targetVisibility: 'not_applicable',
          status: 'passed',
        }],
        summary: '标注检查：1 个标注，1 个通过、0 个失败、0 个未评估。',
      },
    analysisComparison: options.withGeometry === false
      ? notAssessedCheckReport('analysis-comparison', 'artifact 没有可读的 geometryContent（PDIR-G），无法比对图面标号。')
      : {
        status: 'passed',
        findings: [],
        assessmentIssues: [],
        summary: '分析比对：期望 1 个标号、图面 1 个标号，0 条差异。',
      },
    reproducibilityCheck: options.withGeometry === false
      ? notAssessedCheckReport('reproducibility-check', 'artifact 没有内容寻址的 PDIR-G，无法重放几何。')
      : options.fonts === true
        ? {
          status: 'passed',
          findings: [],
          assessmentIssues: [],
          summary: '可复现性：PDIR-G 已内容寻址，环境记录实际字体文件；验收阶段未重跑渲染。',
        }
        : notAssessedCheckReport('reproducibility-check', '环境未记录实际字体文件摘要，不能承诺字节级可复现。'),
    evidenceCheck,
  }
  const recordBase = {
    version: 1 as const,
    scope: 'figure' as const,
    generatedBy: { tool: 'verify_patent_figure', version: '1' },
    artifactRef: drawingArtifactRef(artifact),
    artifactDigest: artifact.digests.artifactDigest,
    checks,
    manualReview: { status: 'pending' as const },
  }
  const record: FigureAcceptanceRecord = { ...recordBase, recordDigest: recordDigest(recordBase) }
  return { artifact, record, pdir, specText, specSource }
}

/** Expect a verification rejection with a stable code. */
async function expectCode(
  run: Promise<unknown>,
  code: string,
): Promise<void> {
  let failure: unknown
  try {
    await run
  } catch (error) {
    failure = error
  }
  expect(failure).toMatchObject({ code })
}

const BASIC_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="30mm" height="60mm" viewBox="0 0 30 60">
  <rect x="5" y="5" width="20" height="30" fill="none" stroke="#000" stroke-width="0.35"/>
  <text x="10" y="15" font-size="5">1</text>
</svg>`

function basicChecks(svgText: string, artifact: Parameters<typeof buildLegacyFigureChecks>[1]): FigureChecks {
  return buildLegacyFigureChecks(
    checkFigureRendering(svgText),
    artifact,
    undefined,
    buildFigureFormChecks(checkFigureDelivery(svgText), true),
  )
}

describe('basic figure evidence verification', () => {
  it('recomputes renderCheck and deliveryReview for a basic legacy record', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-basic-'))
    try {
      const seeded = await seed(caseDir, {
        svgText: BASIC_SVG,
        checks: artifact => basicChecks(BASIC_SVG, artifact),
      })
      const record: FigureAcceptanceRecord = { ...seeded.record, version: 2, evidenceGrade: 'basic' }
      const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.issues).toEqual([])
      expect(result.checks.renderCheck.status).toBe('passed')
      expect(result.checks.deliveryReview?.status).toBe('passed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a basic record missing deliveryReview and one whose checks were altered', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-basic-'))
    try {
      const missing = await seed(caseDir, {
        svgText: BASIC_SVG,
        checks: artifact => buildLegacyFigureChecks(checkFigureRendering(BASIC_SVG), artifact),
      })
      const missingRecord: FigureAcceptanceRecord = { ...missing.record, version: 2, evidenceGrade: 'basic' }
      const missingResult = await verification().verify({ caseDir, artifact: missing.artifact, record: missingRecord })
      expect(missingResult.consistent).toBe(false)
      expect(missingResult.issues).toContainEqual(expect.objectContaining({
        code: 'content-mismatch',
        check: 'deliveryReview',
      }))

      const checks = basicChecks(BASIC_SVG, missing.artifact)
      const tampered: FigureAcceptanceRecord = {
        ...missingRecord,
        checks: {
          ...checks,
          renderCheck: { ...checks.renderCheck, summary: '手写通过' },
          deliveryReview: { ...checks.deliveryReview!, summary: '手写交付复核' },
        },
      }
      const altered = await verification().verify({ caseDir, artifact: missing.artifact, record: tampered })
      expect(altered.consistent).toBe(false)
      expect(altered.issues.map(issue => issue.check)).toEqual(expect.arrayContaining(['renderCheck', 'deliveryReview']))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects not-assessed and failed basic checks', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-basic-'))
    try {
      const noSvg = await seed(caseDir, {
        svgText: BASIC_SVG,
        writtenInput: { numerals: [] },
        checks: artifact => buildLegacyFigureChecks(undefined, artifact, undefined, buildFigureFormChecks([], false)),
      })
      const noSvgRecord: FigureAcceptanceRecord = { ...noSvg.record, version: 2, evidenceGrade: 'basic' }
      const noSvgResult = await verification().verify({ caseDir, artifact: noSvg.artifact, record: noSvgRecord })
      expect(noSvgResult.consistent).toBe(true)
      expect(noSvgResult.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'not-assessed', check: 'renderCheck' }),
        expect.objectContaining({ code: 'not-assessed', check: 'deliveryReview' }),
      ]))

      const landscape = svg('<text x="10" y="15" font-size="5">1</text>')
      const failed = await seed(caseDir, {
        svgText: landscape,
        checks: artifact => buildLegacyFigureChecks(
          checkFigureRendering(landscape),
          artifact,
          undefined,
          buildFigureFormChecks(checkFigureDelivery(landscape), true),
        ),
      })
      const failedRecord: FigureAcceptanceRecord = { ...failed.record, version: 2, evidenceGrade: 'basic' }
      const failedResult = await verification().verify({ caseDir, artifact: failed.artifact, record: failedRecord })
      expect(failedResult.consistent).toBe(true)
      expect(failedResult.issues).toContainEqual(expect.objectContaining({
        code: 'check-failed',
        check: 'deliveryReview',
      }))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('recomputes basic checks with the stored review criteria', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-basic-'))
    try {
      const landscape = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="30mm" viewBox="0 0 60 30">
  <rect x="5" y="5" width="20" height="15" fill="none" stroke="#000" stroke-width="0.35"/>
  <text x="10" y="15" font-size="5">1</text>
</svg>`
      const seeded = await seed(caseDir, { svgText: landscape })
      const checks = buildLegacyFigureChecks(
        checkFigureRendering(landscape, { textClearanceMm: 0 }),
        seeded.artifact,
        undefined,
        buildFigureFormChecks(checkFigureDelivery(landscape, { office: 'pct' }), true),
      )
      const record: FigureAcceptanceRecord = {
        ...seeded.record,
        version: 2,
        evidenceGrade: 'basic',
        checks,
        reviewCriteria: { render: { textClearanceMm: 0 }, delivery: { office: 'pct' } },
      }
      const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.issues).toEqual([])
      expect(result.checks.deliveryReview?.status).toBe('passed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps an unperformed delivery review consistent as not_assessed for a basic record', async () => {
    for (const variant of ['legacy', 'pdir'] as const) {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-basic-'))
      try {
        const form = buildFigureFormChecks([], false)
        const seeded = variant === 'legacy'
          ? await seed(caseDir, {
            svgText: BASIC_SVG,
            checks: artifact => buildLegacyFigureChecks(checkFigureRendering(BASIC_SVG), artifact, undefined, form),
          })
          : await seedPdir(caseDir, { svgText: BASIC_SVG })
        const checks = variant === 'legacy'
          ? seeded.record.checks
          : { ...seeded.record.checks, ...form }
        const record: FigureAcceptanceRecord = { ...seeded.record, version: 2, evidenceGrade: 'basic', checks }
        const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
        expect(result.consistent).toBe(true)
        expect(result.issues).not.toContainEqual(expect.objectContaining({ code: 'content-mismatch' }))
        expect(result.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed', check: 'deliveryReview' }))
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
  })

  it('rejects a tampered compliance report on a basic record', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-basic-'))
    try {
      const form = buildFigureFormChecks(checkFigureDelivery(BASIC_SVG), true)
      const seeded = await seed(caseDir, {
        svgText: BASIC_SVG,
        checks: artifact => buildLegacyFigureChecks(checkFigureRendering(BASIC_SVG), artifact, undefined, form),
      })
      const record: FigureAcceptanceRecord = {
        ...seeded.record,
        version: 2,
        evidenceGrade: 'basic',
        checks: {
          ...seeded.record.checks,
          compliance: { status: 'passed', findings: [], assessmentIssues: [], summary: '手写合规通过' },
        },
      }
      const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(false)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'content-mismatch', check: 'compliance' }))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('recomputes basic checks for a v2 artifact with and without a supporting SVG', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-basic-'))
    try {
      const seeded = await seedPdir(caseDir, { svgText: BASIC_SVG, confirmed: true })
      const delivery = buildFigureFormChecks(checkFigureDelivery(BASIC_SVG), true)
      const record: FigureAcceptanceRecord = {
        ...seeded.record,
        version: 2,
        evidenceGrade: 'basic',
        checks: { ...seeded.record.checks, ...delivery },
        reviewCriteria: {
          render: { minFontMm: 1 },
          delivery: { patentType: 'invention' },
        },
      }
      const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.issues).toEqual([])
      expect(result.checks.deliveryReview?.status).toBe('passed')
      const defaultFont: FigureAcceptanceRecord = {
        ...record,
        reviewCriteria: { render: {}, delivery: { patentType: 'invention' } },
      }
      const defaultFontResult = await verification().verify({
        caseDir,
        artifact: seeded.artifact,
        record: defaultFont,
      })
      expect(defaultFontResult.consistent).toBe(true)
      expect(defaultFontResult.issues).toEqual([])
      const withoutApprovals = await createFigureVerification().verify({
        caseDir,
        artifact: seeded.artifact,
        record,
      })
      expect(withoutApprovals.consistent).toBe(false)

      const missing = await seedPdir(caseDir, { svgText: BASIC_SVG, withSvg: false })
      const missingDelivery = buildFigureFormChecks([], false)
      const missingRecord: FigureAcceptanceRecord = {
        ...missing.record,
        version: 2,
        evidenceGrade: 'basic',
        checks: { ...missing.record.checks, ...missingDelivery },
      }
      const missingResult = await verification().verify({ caseDir, artifact: missing.artifact, record: missingRecord })
      expect(missingResult.consistent).toBe(true)
      expect(missingResult.checks.deliveryReview?.status).toBe('not_assessed')
      expect(missingResult.issues).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'not-assessed', check: 'renderCheck' }),
        expect.objectContaining({ code: 'not-assessed', check: 'deliveryReview' }),
      ]))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})

describe('pdir optional form reports', () => {
  it('recomputes recorded deliveryReview and compliance and flags tampering', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-pdir-form-'))
    try {
      const seeded = await seedPdir(caseDir, { svgText: BASIC_SVG })
      const delivery = buildFigureFormChecks(checkFigureDelivery(BASIC_SVG), true)
      const record: FigureAcceptanceRecord = {
        ...seeded.record,
        checks: { ...seeded.record.checks, ...delivery },
      }
      const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(true)
      const tampered: FigureAcceptanceRecord = {
        ...record,
        checks: {
          ...record.checks,
          compliance: { status: 'passed', findings: [], assessmentIssues: [], summary: '手写合规通过' },
        },
      }
      const mismatch = await verification().verify({ caseDir, artifact: seeded.artifact, record: tampered })
      expect(mismatch.consistent).toBe(false)
      expect(mismatch.issues).toContainEqual(expect.objectContaining({ code: 'content-mismatch', check: 'compliance' }))

      const disabled = buildFigureFormChecks([], false)
      const disabledRecord: FigureAcceptanceRecord = {
        ...seeded.record,
        checks: { ...seeded.record.checks, ...disabled },
      }
      const disabledResult = await verification().verify({ caseDir, artifact: seeded.artifact, record: disabledRecord })
      expect(disabledResult.consistent).toBe(true)

      const noSvg = await seedPdir(caseDir, { svgText: BASIC_SVG, withSvg: false })
      const noSvgRecord: FigureAcceptanceRecord = {
        ...noSvg.record,
        checks: { ...noSvg.record.checks, ...disabled },
      }
      const noSvgResult = await verification().verify({ caseDir, artifact: noSvg.artifact, record: noSvgRecord })
      expect(noSvgResult.consistent).toBe(true)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reports a consistently recorded failed PDIR delivery review as a blocking issue', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-pdir-form-'))
    try {
      const svgText = BASIC_SVG.replace(
        'x="5" y="5" width="20" height="30"',
        'x="1" y="1" width="28" height="58"',
      )
      const seeded = await seedPdir(caseDir, { svgText })
      const delivery = buildFigureFormChecks(checkFigureDelivery(svgText), true)
      expect(delivery.deliveryReview.status).toBe('failed')
      const record: FigureAcceptanceRecord = {
        ...seeded.record,
        checks: { ...seeded.record.checks, ...delivery },
      }
      const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.issues).toContainEqual(expect.objectContaining({
        code: 'check-failed',
        check: 'deliveryReview',
      }))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reports an unperformed PDIR delivery review as not assessed', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-pdir-form-'))
    try {
      const seeded = await seedPdir(caseDir, { svgText: BASIC_SVG })
      const delivery = buildFigureFormChecks([], false)
      const record: FigureAcceptanceRecord = {
        ...seeded.record,
        checks: { ...seeded.record.checks, ...delivery },
      }
      const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.issues).toContainEqual(expect.objectContaining({
        code: 'not-assessed',
        check: 'deliveryReview',
      }))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})

describe('legacy figure verification', () => {
  it('recomputes the render check from inputContent and reports consistent', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seed(caseDir)
      const result = await verification().verify({ caseDir, artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.checks.renderCheck.status).toBe('passed')
      expect(result.issues.map(issue => issue.code)).toEqual([
        'not-assessed',
        'not-assessed',
        'not-assessed',
        'not-assessed',
      ])
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a self-declared generatedBy and a check the artifact cannot support', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seed(caseDir, {
        checks: (_artifact, defaults) => ({
          ...defaults,
          annotationCheck: { status: 'passed', findings: [], assessmentIssues: [], summary: '手写通过' },
        }),
      })
      // generatedBy 只作展示：即使写着官方复核工具，检查仍按 artifact 重算。
      const forged = { ...record, generatedBy: { tool: 'verify_patent_figure', version: '9.9.9-forged' } }
      const result = await verification().verify({ caseDir, artifact, record: forged })
      expect(result.consistent).toBe(false)
      expect(result.issues).toContainEqual(expect.objectContaining({
        code: 'content-mismatch',
        check: 'annotationCheck',
      }))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects changed input bytes', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seed(caseDir)
      writeFileSync(join(caseDir, 'figure-input.json'), '{"svg":"changed"}')
      await expect(verification().verify({ caseDir, artifact, record }))
        .rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a legacySemanticDigest that does not cover the written numerals', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const svgText = svg('')
      const { artifact, record } = await seed(caseDir, {
        svgText,
        numerals: [{ componentId: 'a', numeral: '1' }],
        writtenInput: { svg: svgText, numerals: [] },
      })
      await expect(verification().verify({ caseDir, artifact, record }))
        .rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('leaves renderCheck not_assessed when inputContent carries no SVG', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seed(caseDir, {
        writtenInput: { numerals: [] },
        checks: artifact => buildLegacyFigureChecks(undefined, artifact),
      })
      const result = await verification().verify({ caseDir, artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.checks.renderCheck.status).toBe('not_assessed')
      expect(result.issues.map(issue => issue.check)).toContain('renderCheck')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('recomputes v2 render and evidence checks from the PDIR artifact', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { confirmed: true })
      const result = await verification().verify({ caseDir, artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.checks.renderCheck.status).toBe('passed')
      expect(result.checks.evidenceCheck.status).toBe('passed')
      expect(result.checks.evidenceCheck.objects).toHaveLength(2)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('leaves evidence not_assessed when no approval verifier is configured', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { confirmed: true })
      const result = await createFigureVerification().verify({ caseDir, artifact, record })
      expect(result.checks.evidenceCheck.status).toBe('not_assessed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a v2 artifact whose semantic receipt is not trusted', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { confirmed: true })
      await expect(createFigureVerification({
        approvals: createApprovalReceiptVerifier({ trustedIssuers: ['other-host'] }),
      }).verify({ caseDir, artifact, record })).rejects.toMatchObject({ code: 'receipt-untrusted-issuer' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a v2 artifact whose semantic digest is stale', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { confirmed: true })
      const stale = {
        ...artifact,
        pdir: {
          ...artifact.pdir,
          document: {
            ...artifact.pdir.document,
            components: artifact.pdir.document.components.map(component => ({ ...component, name: '改名' })),
          },
        },
      }
      await expectCode(
        verification().verify({ caseDir, artifact: stale, record }),
        'content-mismatch',
      )
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('leaves v2 checks not_assessed when the artifact has no supporting SVG', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { withSvg: false })
      const result = await verification().verify({ caseDir, artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.checks.renderCheck.status).toBe('not_assessed')
      expect(result.checks.evidenceCheck.status).toBe('not_assessed')
      expect(result.issues.map(issue => issue.check)).toContain('renderCheck')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reads a file-backed SVG and a recorded font environment', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { svgRef: 'file', fonts: true })
      const result = await verification().verify({ caseDir, artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.checks.renderCheck.status).toBe('passed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('leaves renderCheck not_assessed when the SVG hash does not match the chain', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { wrongSvgHash: true })
      const result = await verification().verify({ caseDir, artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.checks.renderCheck.status).toBe('not_assessed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('traces an unreadable supporting source to not_assessed instead of a crash', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { svgRef: 'missing' })
      const result = await verification().verify({ caseDir, artifact, record })
      expect(result.consistent).toBe(true)
      expect(result.checks.renderCheck.status).toBe('not_assessed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('omits geometryContent when the artifact has none', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { withGeometry: false })
      expect(artifact.geometryContent).toBeUndefined()
      const result = await verification().verify({ caseDir, artifact, record })
      expect(result.consistent).toBe(true)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('treats an escaping or missing supporting file as not_assessed', async () => {
    for (const svgRef of ['escape', 'missing-file'] as const) {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
      try {
        const { artifact, record } = await seedPdir(caseDir, { svgRef })
        const result = await verification().verify({ caseDir, artifact, record })
        expect(result.consistent).toBe(true)
        expect(result.checks.renderCheck.status).toBe('not_assessed')
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
  })

  it('rejects a malformed v2 artifact with a capability error', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      await expectCode(
        verification().verify({
          caseDir,
          artifact: { version: 2 } as never,
          record: {} as never,
        }),
        'content-mismatch',
      )
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects invalid input JSON, non-object JSON, and a non-string svg field', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const emptyChecks = () => buildLegacyFigureChecks(undefined)
      const invalid = await seed(caseDir, { inputText: '{', checks: emptyChecks })
      await expectCode(verification().verify({
        caseDir,
        artifact: invalid.artifact,
        record: invalid.record,
      }), 'content-mismatch')
      const array = await seed(caseDir, { inputText: '[]', checks: emptyChecks })
      await expectCode(verification().verify({
        caseDir,
        artifact: array.artifact,
        record: array.record,
      }), 'content-mismatch')
      const nonString = await seed(caseDir, {
        writtenInput: { svg: 1, numerals: [] },
        checks: emptyChecks,
      })
      await expectCode(verification().verify({
        caseDir,
        artifact: nonString.artifact,
        record: nonString.record,
      }), 'content-mismatch')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reads inputContent from the content-addressed store and rejects missing or tampered bytes', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seed(caseDir, { storeInput: true })
      const ok = await verification().verify({ caseDir, artifact, record })
      expect(ok.consistent).toBe(true)
      const storedPath = join(caseDir, 'artifacts', `${artifact.inputContent.ref}.json`)
      chmodSync(storedPath, 0o644)
      writeFileSync(storedPath, '{"tampered":true}')
      await expectCode(verification().verify({ caseDir, artifact, record }), 'content-mismatch')
      unlinkSync(storedPath)
      await expectCode(verification().verify({ caseDir, artifact, record }), 'artifact-unreadable')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects input paths outside the case and missing files', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const artifactWithInput = (ref: string) => buildLegacyDrawingArtifact({
        caseId: caseDir as CaseId,
        figureId: 'fig-1' as FigureId,
        figureNumber: 1,
        inputContent: { ref, sha256: hex('a'), mediaType: 'application/json' },
        typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: hex('b') },
        styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
        engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
        figureSourceDigest: hex('d'),
        configDigest: hex('e'),
        ruleVersion: '1',
        checkedSvgSha256: hex('1'),
        deliveredSvgSha256: hex('1'),
      })
      const outside = artifactWithInput('../outside.json')
      const missing = artifactWithInput('missing.json')
      await expectCode(verification().verify({
        caseDir,
        artifact: outside,
        record: {} as never,
      }), 'content-mismatch')
      await expectCode(verification().verify({
        caseDir,
        artifact: missing,
        record: {} as never,
      }), 'artifact-unreadable')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects malformed numerals and numeric options', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const emptyChecks = () => buildLegacyFigureChecks(undefined)
      for (const writtenInput of [
        { numerals: 'x' },
        { numerals: [1] },
        { numerals: [{ componentId: 'a' }] },
        { numerals: [{ componentId: '', numeral: '1' }] },
        { numerals: [], textClearanceMm: -1 },
        { numerals: [], minFontMm: 'x' },
      ]) {
        const seeded = await seed(caseDir, { writtenInput, checks: emptyChecks })
        await expectCode(verification().verify({
          caseDir,
          artifact: seeded.artifact,
          record: seeded.record,
        }), 'content-mismatch')
      }
      const infinite = await seed(caseDir, {
        inputText: '{"numerals":[],"minFontMm":1e999}',
        checks: emptyChecks,
      })
      await expectCode(verification().verify({
        caseDir,
        artifact: infinite.artifact,
        record: infinite.record,
      }), 'content-mismatch')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('accepts numeric options, unsorted numerals, and an omitted numerals field', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const svgText = svg('')
      const numerals = [
        { componentId: 'b', numeral: '2' },
        { componentId: 'a', numeral: '1' },
        { componentId: 'c', numeral: '3' },
      ]
      const withOptions = await seed(caseDir, {
        svgText,
        numerals,
        writtenInput: { svg: svgText, numerals, textClearanceMm: 1.5, minFontMm: 4 },
        renderOptions: { textClearanceMm: 1.5, minFontMm: 4 },
      })
      const result = await verification().verify({
        caseDir,
        artifact: withOptions.artifact,
        record: withOptions.record,
      })
      expect(result.consistent).toBe(true)

      const duplicateNumerals = [
        { componentId: 'a', numeral: '1' },
        { componentId: 'a', numeral: '2' },
      ]
      const duplicates = await seed(caseDir, {
        svgText,
        numerals: duplicateNumerals,
        writtenInput: { svg: svgText, numerals: duplicateNumerals },
        renderOptions: {},
      })
      const same = await verification().verify({
        caseDir,
        artifact: duplicates.artifact,
        record: duplicates.record,
      })
      expect(same.consistent).toBe(true)

      const noNumerals = await seed(caseDir, {
        writtenInput: {},
        checks: artifact => buildLegacyFigureChecks(undefined, artifact),
      })
      const other = await verification().verify({
        caseDir,
        artifact: noNumerals.artifact,
        record: noNumerals.record,
      })
      expect(other.consistent).toBe(true)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects an input SVG whose bytes differ from the artifact chain', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const seeded = await seed(caseDir, {
        chainText: svg('<text x="1" y="1">other</text>'),
        checks: () => buildLegacyFigureChecks(undefined),
      })
      await expectCode(verification().verify({
        caseDir,
        artifact: seeded.artifact,
        record: seeded.record,
      }), 'content-mismatch')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})

describe('figure capability providers', () => {
  it('exposes the seven providers', () => {
    const providers = createFigureCapabilityProviders({ trustedIssuers: ['host'] })
    const withFont = createFigureCapabilityProviders({ trustedIssuers: ['host'], minFontMm: 10 })
    const withSignature = createFigureCapabilityProviders({
      trustedIssuers: ['host'],
      signatureKey: 'deployment-secret',
    })
    expect(withFont.verification).toBeDefined()
    expect(withSignature.approvals).toBeDefined()
    expect(Object.keys(providers).sort()).toEqual(['approvals', 'artifacts', 'caseChecks', 'deliveries', 'filingPreflight', 'filingReview', 'verification'])
    expect(Object.keys(providers.caseChecks ?? {})).toEqual(['verify'])
    expect(Object.keys(providers.approvals)).toEqual(['verify'])
    expect(Object.keys(providers.artifacts)).toEqual(['read'])
    expect(Object.keys(providers.verification)).toEqual(['verify'])
    expect(Object.keys(providers.filingPreflight ?? {}).sort()).toEqual(['auditDraft', 'resolveFigureInputs'])
    expect(Object.keys(providers.deliveries ?? {}).sort()).toEqual(['preview', 'record'])
  })
})

describe('v2 PDIR check builder', () => {
  it('uses the supplied render options and cached SVG', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-pdir-checks-'))
    try {
      const svgText = svg('<text x="10" y="15" font-size="5">1</text>')
      const { artifact } = await seedPdir(caseDir, { confirmed: true, svgText })
      const checks = await buildPdirFigureChecks({
        caseDir,
        artifact,
        svgText,
        renderOptions: { minFontMm: 10, textClearanceMm: 0.5 },
      })
      expect(checks.renderCheck.status).toBe('failed')
      expect(checks.renderCheck.findings.map(finding => finding.check)).toContain('font-below-minimum')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a supplied SVG whose bytes do not match the delivery chain', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-pdir-checks-'))
    try {
      const { artifact } = await seedPdir(caseDir, { confirmed: true })
      const checks = await buildPdirFigureChecks({ caseDir, artifact, svgText: svg('') })
      expect(checks.renderCheck.status).toBe('not_assessed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a chain-matching SVG that is not persisted as supporting evidence', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-pdir-checks-'))
    try {
      const svgText = svg('<text x="10" y="15" font-size="5">1</text>')
      const { artifact } = await seedPdir(caseDir, { confirmed: true, svgText, withSvg: false })
      const checks = await buildPdirFigureChecks({ caseDir, artifact, svgText })
      expect(checks.renderCheck.status).toBe('not_assessed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('leaves geometry checks not_assessed when the geometry source is missing', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-pdir-checks-'))
    try {
      const { artifact } = await seedPdir(caseDir, { confirmed: true })
      const ref = artifact.geometryContent?.ref
      expect(ref).toBeDefined()
      unlinkSync(join(caseDir, 'artifacts', `${ref ?? ''}.json`))
      const checks = await buildPdirFigureChecks({ caseDir, artifact })
      expect(checks.annotationCheck.status).toBe('not_assessed')
      expect(checks.analysisComparison.status).toBe('not_assessed')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects a file-backed PDIR-G whose bytes do not match the declared hash', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, {
        geometryFileText: JSON.stringify({ figureId: 'fig-1', widthMm: 1, heightMm: 1, elements: [], anchors: [] }),
      })
      await expect(verification().verify({ caseDir, artifact, record }))
        .rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('maps malformed PDIR-G to a capability error', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-pdir-checks-'))
    try {
      const { artifact } = await seedPdir(caseDir, { confirmed: true })
      const text = 'not json'
      const stored = await putContentAddressed(caseDir, 'drawing_artifact', text)
      const broken = {
        ...artifact,
        geometryContent: { ref: stored.ref, sha256: sha256Hex(text), mediaType: 'application/json' as const },
      }
      await expect(buildPdirFigureChecks({ caseDir, artifact: broken }))
        .rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
  it('recomputes the v1 render check with the clearance the artifact recorded', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      // The line sits 1 mm below the text box: passing at the recorded 0 mm clearance,
      // but a review that fell back to the 1.5 mm default would report label-gap and
      // disagree with the record. The test fails if the recorded value is ignored.
      const svgText = svg('<text x="10" y="15" font-size="5">1</text><line x1="10" y1="16" x2="40" y2="16" stroke="#000" stroke-width="0.35"/>')
      const { artifact, record } = await seed(caseDir, {
        svgText,
        writtenInput: { svg: svgText, numerals: [], textClearanceMm: 0 },
        renderOptions: { textClearanceMm: 0 },
      })
      const result = await verification().verify({ caseDir, artifact, record })
      // Only the render check is recomputed from the SVG; the other four legacy checks stay
      // not-assessed, so the assertion is on the recomputation agreeing with the record.
      expect(result.consistent).toBe(true)
      expect(result.issues).not.toContainEqual(expect.objectContaining({ check: 'renderCheck' }))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('applies the deployment font minimum to the v2 render check', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const { artifact, record } = await seedPdir(caseDir, { confirmed: true })
      const result = await verification({ minFontMm: 10 }).verify({ caseDir, artifact, record })
      expect(result.checks.renderCheck.status).toBe('failed')
      expect(result.checks.renderCheck.findings.map(finding => finding.check)).toContain('font-below-minimum')
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('passes the managed source reader through recorded PDIR render criteria', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const seeded = await seedPdir(caseDir, { svgText: BASIC_SVG, confirmed: true })
      const record: FigureAcceptanceRecord = {
        ...seeded.record,
        reviewCriteria: { render: { minFontMm: 1 } },
      }
      const result = await createFigureVerification({
        approvals: createApprovalReceiptVerifier({ trustedIssuers: ['host'] }),
        readSource: async ref => (await getArtifact(caseDir, ref)).text,
      }).verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(true)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reports a consistently recorded failed check as a blocking issue', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      // 记录如实写下 failed、重算也得到同一个 failed：consistent 为 true，但交付消费方
      // 只按 issues 阻断，所以 failed 必须自己成为一条问题。
      const svgText = svg('<text x="10" y="15" font-size="5">1</text>')
      const { artifact, record } = await seed(caseDir, {
        svgText,
        writtenInput: { svg: svgText, numerals: [], minFontMm: 10 },
        renderOptions: { minFontMm: 10 },
      })
      const result = await verification({ minFontMm: 10 }).verify({ caseDir, artifact, record })
      expect(result.checks.renderCheck.status).toBe('failed')
      expect(result.consistent).toBe(true)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'check-failed', check: 'renderCheck' }))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

})
describe('buildFigureFormChecks finding mapping', () => {
  it('maps not-assessed findings to manual severity and records assessment issues', () => {
    const manualWithAdvisory = buildFigureFormChecks([
      { check: 'figure-raster-container', message: '位图容器需人工确认', notAssessed: true },
      { check: 'figure-wording', message: '非必需注释', advisory: true },
    ], true)
    expect(manualWithAdvisory.deliveryReview.status).toBe('not_assessed')
    expect(manualWithAdvisory.deliveryReview.findings).toEqual([
      expect.objectContaining({ check: 'figure-raster-container', severity: 'manual' }),
      expect.objectContaining({ check: 'figure-wording', severity: 'advisory' }),
    ])
    expect(manualWithAdvisory.deliveryReview.assessmentIssues).toEqual([
      expect.objectContaining({ code: 'not-assessed', check: 'figure-raster-container', message: '位图容器需人工确认' }),
    ])
    expect(manualWithAdvisory.deliveryReview.summary).toContain('1 项未评估')
    expect(manualWithAdvisory.deliveryReview.summary).toContain('1 条提示')

    const manualOnly = buildFigureFormChecks([
      { check: 'figure-raster-container', message: '位图容器需人工确认', notAssessed: true },
    ], true)
    expect(manualOnly.deliveryReview.summary).toContain('1 项未评估')
    expect(manualOnly.deliveryReview.summary).not.toContain('条提示')
  })
})
describe('application type and content criteria verification', () => {
  it('reports application type mismatches for record and delivery criteria and accepts a match', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const seeded = await seedPdir(caseDir, { svgText: BASIC_SVG, applicationType: 'utility_model' })
      const delivery = buildFigureFormChecks(checkFigureDelivery(BASIC_SVG), true)
      const base: FigureAcceptanceRecord = {
        ...seeded.record,
        checks: { ...seeded.record.checks, ...delivery },
        applicationType: 'invention',
      }
      const mismatched = await verification().verify({ caseDir, artifact: seeded.artifact, record: base })
      expect(mismatched.consistent).toBe(false)
      expect(mismatched.issues).toContainEqual(expect.objectContaining({
        code: 'content-mismatch',
        check: 'applicationType',
      }))

      const matched: FigureAcceptanceRecord = { ...base, applicationType: 'utility_model' }
      const matching = await verification().verify({ caseDir, artifact: seeded.artifact, record: matched })
      expect(matching.consistent).toBe(true)
      expect(matching.issues).not.toContainEqual(expect.objectContaining({ check: 'applicationType' }))

      const criteriaMismatch: FigureAcceptanceRecord = {
        ...matched,
        reviewCriteria: { delivery: { patentType: 'invention' } },
      }
      const criteria = await verification().verify({ caseDir, artifact: seeded.artifact, record: criteriaMismatch })
      expect(criteria.consistent).toBe(false)
      expect(criteria.issues).toContainEqual(expect.objectContaining({
        code: 'content-mismatch',
        check: 'deliveryReview',
      }))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('reports an application type mismatch on a basic v2 record', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const seeded = await seedPdir(caseDir, { svgText: BASIC_SVG, confirmed: true, applicationType: 'utility_model' })
      const delivery = buildFigureFormChecks(checkFigureDelivery(BASIC_SVG), true)
      const record: FigureAcceptanceRecord = {
        ...seeded.record,
        version: 2,
        evidenceGrade: 'basic',
        applicationType: 'invention',
        checks: { ...seeded.record.checks, ...delivery },
        reviewCriteria: { render: { minFontMm: 1 }, delivery: { patentType: 'invention' } },
      }
      const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(false)
      expect(result.issues).toContainEqual(expect.objectContaining({
        code: 'content-mismatch',
        check: 'applicationType',
      }))
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('passes recorded figure content into delivery verification', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
    try {
      const seeded = await seedPdir(caseDir, { svgText: BASIC_SVG })
      const delivery = buildFigureFormChecks(checkFigureDelivery(BASIC_SVG), true)
      const record: FigureAcceptanceRecord = {
        ...seeded.record,
        checks: { ...seeded.record.checks, ...delivery },
        content: { content: 'structure', source: 'vector', purpose: '结构示意图' },
      }
      const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
      expect(result.consistent).toBe(true)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects draft evidence whose draftFacts disagree with the artifact or record', async () => {
    const page = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="160mm" viewBox="0 0 120 160">',
      '<rect x="20" y="20" width="40" height="30" fill="none" stroke="#000000" stroke-width="0.5"/>',
      '</svg>',
    ].join('')
    const baseFacts: DraftFigureFacts = {
      version: 1,
      figureNumber: 1,
      typeId: 'mechanical.section',
      applicationType: 'invention',
      numerals: ['1'],
      components: [{ refNumber: '1' }],
      compliance: { figureCount: 1, hasCaption: true },
    }
    const variants: { facts: DraftFigureFacts; message: string }[] = [
      { facts: { ...baseFacts, figureNumber: 2 }, message: 'draftFacts.figureNumber' },
      { facts: { ...baseFacts, typeId: 'electrical.circuit' }, message: 'draftFacts.typeId' },
      { facts: { ...baseFacts, applicationType: 'utility_model' }, message: 'draftFacts.applicationType' },
    ]
    for (const variant of variants) {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
      try {
        const seeded = await seed(caseDir, {
          svgText: page,
          writtenInput: { svg: page, draftFacts: variant.facts },
        })
        const renderReport = checkFigureRendering(page, {})
        const delivery = buildFigureFormChecks(checkFigureDelivery(page), true)
        const compliance = draftComplianceReport({
          svg: page,
          facts: variant.facts,
          office: 'cnipa',
        })
        const acceptance = buildFigureAcceptanceFile({
          artifact: seeded.artifact,
          renderReport,
          formChecks: { deliveryReview: delivery.deliveryReview, compliance },
          generatedBy: { tool: 'finalize_patent_figure', version: '1' },
          reviewCriteria: { render: {}, delivery: { office: 'cnipa', patentType: 'invention' } },
          evidenceGrade: 'draft',
          applicationType: 'invention',
        })
        const record = acceptance.figures[0]
        if (record === undefined) throw new Error('missing record')
        await expect(verification().verify({ caseDir, artifact: seeded.artifact, record }))
          .rejects.toThrow(variant.message)
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
  })

  it('covers draft evidence branches: shape, review state, criteria, and managed reads', async () => {
    const page = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="160mm" viewBox="0 0 120 160">',
      '<rect x="20" y="20" width="40" height="30" fill="none" stroke="#000000" stroke-width="0.5"/>',
      '</svg>',
    ].join('')
    const facts: DraftFigureFacts = {
      version: 1,
      figureNumber: 1,
      typeId: 'mechanical.section',
      applicationType: 'invention',
      numerals: ['1'],
      components: [{ refNumber: '1' }],
      compliance: { figureCount: 1, hasCaption: true },
    }
    const draftRecordOf = (seeded: Awaited<ReturnType<typeof seed>>, options: {
      criteria?: FigureAcceptanceRecord['reviewCriteria']
      deliverReview?: boolean
      compliance?: boolean
    } = {}) => {
      const renderReport = checkFigureRendering(page, options.criteria?.render ?? {})
      const delivery = buildFigureFormChecks(checkFigureDelivery(page), true)
      const compliance = draftComplianceReport({ svg: page, facts, office: 'cnipa' })
      const acceptance = buildFigureAcceptanceFile({
        artifact: seeded.artifact,
        renderReport,
        formChecks: { deliveryReview: delivery.deliveryReview, compliance },
        generatedBy: { tool: 'finalize_patent_figure', version: '1' },
        ...(options.criteria === undefined ? {} : { reviewCriteria: options.criteria }),
        evidenceGrade: 'draft',
        applicationType: 'invention',
      })
      const base = acceptance.figures[0]
      if (base === undefined) throw new Error('missing record')
      let record: FigureAcceptanceRecord = { ...base, version: 2, evidenceGrade: 'draft', applicationType: 'invention' }
      if (options.deliverReview === false) {
        const { deliveryReview: _deliveryReview, ...rest } = record.checks
        record = { ...record, checks: rest }
      }
      if (options.compliance === false) {
        const { compliance: _compliance, ...rest } = record.checks
        record = { ...record, checks: rest }
      }
      return record
    }

    // v2 artifact under draft grade
    {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
      try {
        const seeded = await seedPdir(caseDir)
        const record: FigureAcceptanceRecord = { ...seeded.record, version: 2, evidenceGrade: 'draft' }
        await expect(verification().verify({ caseDir, artifact: seeded.artifact, record }))
          .rejects.toThrow('只接受 legacy v1')
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
    // draft input without svg or without draftFacts
    const malformedInputs: Record<string, unknown>[] = [{ draftFacts: facts }, { svg: page }]
    for (const input of malformedInputs) {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
      try {
        const seeded = await seed(caseDir, { svgText: page, writtenInput: input })
        const record: FigureAcceptanceRecord = { ...seeded.record, version: 2, evidenceGrade: 'draft' }
        await expect(verification().verify({ caseDir, artifact: seeded.artifact, record }))
          .rejects.toThrow(/缺少 svg|要求旧输入携带 draftFacts/)
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
    // consistent checks, both with fallback criteria, explicit label-gap criteria, and managed reads
    for (const criteria of [
      undefined,
      { render: { labelGapMm: 1.2, labelGapToleranceMm: 0.2 }, delivery: { office: 'cnipa' as const, patentType: 'invention' as const } },
    ]) {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
      try {
        const seeded = await seed(caseDir, { svgText: page, writtenInput: { svg: page, draftFacts: facts } })
        const record = draftRecordOf(seeded, criteria === undefined ? {} : { criteria })
        expect(await verification().verify({ caseDir, artifact: seeded.artifact, record })).toMatchObject({
          consistent: true,
          issues: [],
        })
        const managed = await seed(caseDir, { svgText: page, writtenInput: { svg: page, draftFacts: facts }, storeInput: true })
        const managedRecord = draftRecordOf(managed, criteria === undefined ? {} : { criteria })
        const read = await createFigureVerification({
          approvals: createApprovalReceiptVerifier({ trustedIssuers: ['host'] }),
          readSource: async ref => (await getArtifact(caseDir, ref)).text,
        }).verify({ caseDir, artifact: managed.artifact, record: managedRecord })
        expect(read.consistent).toBe(true)
        await expect(createFigureVerification({
          approvals: createApprovalReceiptVerifier({ trustedIssuers: ['host'] }),
          readSource: async () => undefined,
        }).verify({ caseDir, artifact: managed.artifact, record: managedRecord })).rejects.toThrow('不可读')
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
    // criteria type conflict
    {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
      try {
        const seeded = await seed(caseDir, { svgText: page, writtenInput: { svg: page, draftFacts: facts } })
        const record = draftRecordOf(seeded, {
          criteria: { render: {}, delivery: { office: 'cnipa', patentType: 'utility_model' } },
        })
        await expect(verification().verify({ caseDir, artifact: seeded.artifact, record }))
          .rejects.toThrow('与交付复核申请类型')
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
    // recorded deliveryReview and compliance missing
    for (const options of [{ deliverReview: false }, { compliance: false }]) {
      const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-verify-'))
      try {
        const seeded = await seed(caseDir, { svgText: page, writtenInput: { svg: page, draftFacts: facts } })
        const record = draftRecordOf(seeded, options)
        const result = await verification().verify({ caseDir, artifact: seeded.artifact, record })
        expect(result.consistent).toBe(false)
      } finally {
        rmSync(caseDir, { recursive: true, force: true })
      }
    }
  })
})
