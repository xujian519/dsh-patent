import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import {
  FigureCapabilityError,
  approvalCaseId,
  artifactRef as drawingArtifactRef,
  sha256Hex,
  type AcceptanceArtifactResult,
  type FigureAcceptanceRecordV1,
  type FigureAcceptanceRecordV2,
  type FigureCapabilityProviders,
  type FigureCheckReport,
  type FigureChecks,
  type FigureVerificationResult,
  type LegacyDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import {
  buildFigureDeliveryManifest,
  figureDeliveryManifestPath,
  readFigureDeliveryManifest,
  serializeFigureDeliveryManifest,
  writeFigureDeliveryManifest,
} from '../src/filing/delivery-manifest.ts'
import type { FigureDeliveryManifest } from '../src/filing/delivery-manifest.ts'
import { verifyFigureDelivery } from '../src/filing/delivery-verification.ts'
import type { FigureDeliveryVerificationInput } from '../src/filing/delivery-verification.ts'
import { deliveryExpectation } from '../src/filing/figure-evidence.ts'

const sha = (value: string): string => createHash('sha256').update(value).digest('hex')
const acceptanceRef = `figure_acceptance@${sha('acceptance')}`
const artifactRef = `drawing_artifact@${sha('artifact')}`
const signal = new AbortController().signal

function report(status: FigureCheckReport['status']): FigureCheckReport {
  return { status, findings: [], assessmentIssues: [], summary: status }
}

function checks(status: FigureCheckReport['status'] = 'passed'): FigureChecks {
  return {
    renderCheck: report(status),
    annotationCheck: report(status),
    analysisComparison: report(status),
    reproducibilityCheck: report(status),
    evidenceCheck: { ...report(status), objects: [] },
  }
}

function artifact(overrides: Partial<LegacyDrawingArtifact> = {}): LegacyDrawingArtifact {
  return {
    version: 1,
    caseId: 'case-1' as never,
    figureId: 'fig-1' as never,
    figureNumber: 1,
    inputContent: { ref: 'input.json', sha256: sha('input'), mediaType: 'application/json' },
    supportingEvidence: [],
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: sha('type') },
    styleRef: { id: 'cnipa', version: 1, digest: sha('style'), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    digests: {
      legacySemanticDigest: sha('semantic'),
      figureSourceDigest: sha('source'),
      configDigest: sha('config'),
      environmentDigest: sha('env'),
      artifactDigest: sha('artifact-digest'),
      ruleVersion: '1',
    },
    chain: {
      checkedSvgSha256: sha('svg'),
      deliveredSvgSha256: sha('svg'),
      rasterSha256: sha('raster'),
    },
    ...overrides,
  }
}

function record(overrides: Partial<FigureAcceptanceRecordV1> = {}): FigureAcceptanceRecordV1 {
  return {
    version: 1,
    scope: 'figure',
    recordDigest: sha('record'),
    generatedBy: { tool: 'fixture', version: '1' },
    artifactRef,
    artifactDigest: artifact().digests.artifactDigest,
    checks: checks(),
    manualReview: { status: 'approved', approvalReceiptRef: `figure_review@${sha('receipt')}` },
    ...overrides,
  }
}

function readResult(drawing = artifact()): AcceptanceArtifactResult {
  const value = record({ artifactDigest: drawing.digests.artifactDigest })
  return {
    acceptanceRef,
    acceptance: {} as never,
    record: value,
    artifactRef,
    artifact: drawing,
  }
}

function providers(overrides: {
  read?: FigureCapabilityProviders['artifacts']['read']
  verify?: FigureCapabilityProviders['verification']['verify']
  approvals?: FigureCapabilityProviders['approvals']
} = {}): FigureCapabilityProviders {
  return {
    artifacts: { read: overrides.read ?? (() => Promise.resolve(readResult())) },
    verification: {
      verify: overrides.verify ?? (() => Promise.resolve({
        checks: checks(),
        consistent: true,
        issues: [],
      } satisfies FigureVerificationResult)),
    },
    approvals: overrides.approvals ?? {
      verify: (request) => {
        const expected = deliveryExpectation(artifact())
        const matches = request.caseDir === '/abs/case-1'
          && request.receiptRef === `figure_review@${sha('receipt')}`
          && request.caseId === 'case-1'
          && expected.scope === 'figure-delivery'
          && request.expected.scope === 'figure-delivery'
          && request.expected.artifactDigest === expected.artifactDigest
          && request.expected.semanticDigest === expected.semanticDigest
          && request.expected.deliveredSvgSha256 === expected.deliveredSvgSha256
        if (!matches) {
          return Promise.reject(new FigureCapabilityError('approval-rejected', '审批请求与当前 artifact 不匹配'))
        }
        return Promise.resolve({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' as const })
      },
    },
  }
}

/** A temp directory with a DOCX whose media is `raster` and a matching delivery manifest. */
type ManifestOverrides = {
  caseId?: string
  figureNumber?: number
  acceptanceRef?: string
  artifactRef?: string
  artifactDigest?: string
  sourceFigureSha256?: string
  sourceFigureKind?: 'svg' | 'raster'
  preparedRasterSha256?: string
  pdfSha256?: string
  media?: readonly { name: string; sha256: string }[]
}

function fixture(manifestOverrides: ManifestOverrides = {}): {
  readonly work: string
  readonly docxPath: string
  readonly manifest: FigureDeliveryManifest
} {
  const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-verify-'))
  const docxPath = join(work, 'a.docx')
  const delivery = {
    docxSha256: '',
    media: [{ name: 'word/media/image1.png', sha256: sha('raster') }],
  }
  writeFileSync(docxPath, zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/media/image1.png': strToU8('raster'),
  }))
  delivery.docxSha256 = createHash('sha256')
    .update(readFileSync(docxPath))
    .digest('hex')
  const base = buildFigureDeliveryManifest({
    caseId: 'case-1',
    figures: [{
      figureNumber: 1,
      acceptanceRef,
      artifactRef,
      artifactDigest: artifact().digests.artifactDigest,
      sourceFigureSha256: sha('svg'),
      sourceFigureKind: 'svg',
      preparedRasterSha256: sha('raster'),
    }],
    delivery,
  })
  const first = base.figures[0]
  let figures = base.figures
  /* v8 ignore if -- buildFigureDeliveryManifest 要求至少一个绑定，base.figures 不会为空。 */
  if (first !== undefined) {
    const overridden = {
      ...first,
      ...(manifestOverrides.figureNumber === undefined ? {} : { figureNumber: manifestOverrides.figureNumber }),
      ...(manifestOverrides.acceptanceRef === undefined ? {} : { acceptanceRef: manifestOverrides.acceptanceRef }),
      ...(manifestOverrides.artifactRef === undefined ? {} : { artifactRef: manifestOverrides.artifactRef }),
      ...(manifestOverrides.artifactDigest === undefined ? {} : { artifactDigest: manifestOverrides.artifactDigest }),
      ...(manifestOverrides.sourceFigureKind === undefined ? {} : { sourceFigureKind: manifestOverrides.sourceFigureKind }),
      ...(manifestOverrides.sourceFigureSha256 === undefined ? {} : { sourceFigureSha256: manifestOverrides.sourceFigureSha256 }),
      ...(manifestOverrides.preparedRasterSha256 === undefined ? {} : { preparedRasterSha256: manifestOverrides.preparedRasterSha256 }),
    }
    figures = [overridden, ...base.figures.slice(1)]
  }
  const manifest = {
    ...base,
    ...(manifestOverrides.caseId === undefined ? {} : { caseId: manifestOverrides.caseId }),
    ...(manifestOverrides.pdfSha256 === undefined ? {} : { pdfSha256: manifestOverrides.pdfSha256 }),
    ...(manifestOverrides.media === undefined ? {} : { media: manifestOverrides.media }),
    figures,
  }
  return { work, docxPath, manifest }
}

/** Write the fixture's manifest and return the verification input. */
async function setup(overrides: {
  manifest?: ManifestOverrides
  input?: Partial<FigureDeliveryVerificationInput>
} = {}): Promise<{ work: string; docxPath: string; input: FigureDeliveryVerificationInput }> {
  const value = fixture(overrides.manifest)
  await writeFigureDeliveryManifest(figureDeliveryManifestPath(value.docxPath), value.manifest)
  const drawing = artifact()
  const expectedDeliveryRef = drawingArtifactRef({
    ...drawing,
    chain: {
      ...drawing.chain,
      docxSha256: value.manifest.docxSha256,
      deliveryManifestSha256: sha256Hex(serializeFigureDeliveryManifest(value.manifest)),
      ...(value.manifest.pdfSha256 === undefined ? {} : { pdfSha256: value.manifest.pdfSha256 }),
    },
  })
  return {
    work: value.work,
    docxPath: value.docxPath,
    input: {
      docxPath: value.docxPath,
      acceptanceRef,
      caseId: '/abs/case-1',
      cwd: '/tmp',
      allowCasePath: true,
      gate: 'warning',
      expectedDeliveryRef,
      figureCapabilities: () => providers(),
      ...overrides.input,
    },
  }
}

describe('verifyFigureDelivery basic grade', () => {
  const deliveryReview = report('passed')
  const basicChecks = (): FigureChecks => ({ ...checks(), deliveryReview })

  function basicRecord(overrides: Partial<FigureAcceptanceRecordV2> = {}): FigureAcceptanceRecordV2 {
    return {
      ...record(),
      version: 2,
      evidenceGrade: 'basic',
      checks: basicChecks(),
      ...overrides,
    }
  }

  function basicResult(overrides: Partial<FigureAcceptanceRecordV2> = {}): AcceptanceArtifactResult {
    return { ...readResult(), record: basicRecord(overrides) }
  }

  function basicProviders(
    options: {
      checks?: FigureChecks
      overrides?: Partial<FigureAcceptanceRecordV2>
      issues?: FigureVerificationResult['issues']
    } = {},
  ): FigureCapabilityProviders {
    const value = options.checks ?? basicChecks()
    return providers({
      read: () => Promise.resolve(basicResult(options.overrides)),
      verify: () => Promise.resolve({
        checks: value,
        consistent: true,
        issues: options.issues ?? [],
      }),
    })
  }

  it('verifies a basic-grade delivery and reports its evidence grade', async () => {
    const value = await setup({
      input: { gate: 'error', figureCapabilities: () => basicProviders() },
    })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('verified')
      expect(result.evidenceGrade).toBe('basic')
      expect(result.issues).toEqual([])
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects a basic record missing deliveryReview and one with failed checks', async () => {
    const missingChecks = checks()
    const missing = await setup({
      input: {
        gate: 'error',
        figureCapabilities: () => basicProviders({ checks: missingChecks }),
      },
    })
    try {
      await expect(verifyFigureDelivery(missing.input, signal)).rejects.toThrow(/存在未评估的检查/)
    } finally {
      rmSync(missing.work, { recursive: true, force: true })
    }

    const failedChecks: FigureChecks = { ...basicChecks(), renderCheck: report('failed') }
    const failed = await setup({
      input: {
        gate: 'error',
        figureCapabilities: () => basicProviders({
          checks: failedChecks,
          issues: [{ code: 'not-assessed', check: 'renderCheck', message: '未评估' }],
        }),
      },
    })
    try {
      await expect(verifyFigureDelivery(failed.input, signal)).rejects.toThrow(/基础图证据检查未通过/)
    } finally {
      rmSync(failed.work, { recursive: true, force: true })
    }
  })

  it('rejects replaced media and a cross-case approval under the basic grade', async () => {
    const replaced = await setup({
      input: { gate: 'error', figureCapabilities: () => basicProviders() },
    })
    try {
      writeFileSync(replaced.docxPath, zipSync({
        '[Content_Types].xml': strToU8('<Types/>'),
        'word/media/image1.png': strToU8('replaced'),
      }))
      await expect(verifyFigureDelivery(replaced.input, signal))
        .rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(replaced.work, { recursive: true, force: true })
    }

    const crossCase = await setup({
      input: {
        gate: 'error',
        figureCapabilities: () => providers({
          read: () => Promise.resolve(basicResult()),
          verify: () => Promise.resolve({ checks: basicChecks(), consistent: true, issues: [] }),
          approvals: {
            verify: () => Promise.reject(new FigureCapabilityError('case-mismatch', '审批 receipt 属于案件 other')),
          },
        }),
      },
    })
    try {
      await expect(verifyFigureDelivery(crossCase.input, signal))
        .rejects.toThrow(/审批 receipt 属于案件 other/)
    } finally {
      rmSync(crossCase.work, { recursive: true, force: true })
    }
  })
})

describe('verifyFigureDelivery', () => {
  it('resolves a single-segment case id under a work root without allowCasePath', async () => {
    const value = await setup()
    const result = await verifyFigureDelivery({
      ...value.input,
      caseId: 'case-1',
      workRoot: '/abs',
      allowCasePath: undefined,
    }, signal)
    expect(result.status).toBe('verified')
  })

  it('verifies a matching acceptance, artifact, manifest, and DOCX', async () => {
    const value = await setup()
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('verified')
      expect(result.artifactRef).toBe(artifactRef)
      expect(result.docxSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(result.mediaCount).toBe(1)
      expect(result.issues).toEqual([])
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('passes the resolved case, receipt, and delivery expectation to approvals', async () => {
    const requests: Parameters<FigureCapabilityProviders['approvals']['verify']>[0][] = []
    const value = await setup({
      input: {
        figureCapabilities: () => providers({
          approvals: {
            verify: (request) => {
              requests.push(request)
              return Promise.resolve({
                receiptRef: request.receiptRef,
                issuer: 'host',
                decision: 'approved' as const,
              })
            },
          },
        }),
      },
    })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('verified')
      expect(requests).toEqual([{
        caseDir: '/abs/case-1',
        receiptRef: `figure_review@${sha('receipt')}`,
        caseId: 'case-1',
        expected: {
          scope: 'figure-delivery',
          artifactDigest: artifact().digests.artifactDigest,
          semanticDigest: sha('semantic'),
          deliveredSvgSha256: sha('svg'),
        },
      }])
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects an approval request whose expectation drifts from the artifact', async () => {
    await expect(providers().approvals.verify({
      caseDir: '/abs/case-1',
      receiptRef: `figure_review@${sha('receipt')}`,
      caseId: approvalCaseId('case-1'),
      expected: {
        scope: 'figure-delivery',
        artifactDigest: sha('other'),
        semanticDigest: sha('semantic'),
        deliveredSvgSha256: sha('svg'),
      },
    })).rejects.toMatchObject({ code: 'approval-rejected' })
  })

  it('records recomputation issues and reports not assessed under the warning gate', async () => {
    const value = await setup({
      input: {
        figureCapabilities: () => providers({
          verify: () => Promise.resolve({
            checks: checks('not_assessed'),
            consistent: true,
            issues: [{ code: 'not-assessed', check: 'evidenceCheck', message: '无法重算' }],
          } satisfies FigureVerificationResult),
        }),
      },
    })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('not_assessed')
      expect(result.issues).toContainEqual(expect.objectContaining({ message: 'evidenceCheck: 无法重算' }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('treats an aggregate not_assessed check as blocking under the error gate', async () => {
    const value = await setup({
      input: {
        gate: 'error',
        figureCapabilities: () => providers({
          verify: () => Promise.resolve({
            checks: checks('not_assessed'),
            consistent: true,
            issues: [],
          } satisfies FigureVerificationResult),
        }),
      },
    })
    try {
      await expect(verifyFigureDelivery(value.input, signal)).rejects.toThrow(/存在未评估的检查/)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a pending manual review as not assessed', async () => {
    const pending = (): AcceptanceArtifactResult => {
      const base = readResult()
      return { ...base, record: { ...base.record, manualReview: { status: 'pending' } } }
    }
    const value = await setup({ input: { figureCapabilities: () => providers({ read: () => Promise.resolve(pending()) }) } })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('not_assessed')
      expect(result.issues).toContainEqual(expect.objectContaining({ message: 'manual-review: 人工复核尚未完成' }))
      await expect(verifyFigureDelivery({ ...value.input, gate: 'error' }, signal))
        .rejects.toThrow(/人工复核尚未完成/)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a rejected manual review as a mismatch', async () => {
    const rejected = (): AcceptanceArtifactResult => {
      const base = readResult()
      return { ...base, record: { ...base.record, manualReview: { status: 'rejected' } } }
    }
    const value = await setup({ input: { figureCapabilities: () => providers({ read: () => Promise.resolve(rejected()) }) } })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('mismatch')
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'approval-rejected' }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects an approved review without a receipt and a failing approval', async () => {
    const unapproved = (): AcceptanceArtifactResult => {
      const base = readResult()
      return { ...base, record: { ...base.record, manualReview: { status: 'approved' } } }
    }
    const missing = await setup({ input: { figureCapabilities: () => providers({ read: () => Promise.resolve(unapproved()) }) } })
    try {
      const result = await verifyFigureDelivery(missing.input, signal)
      expect(result.status).toBe('mismatch')
      expect(result.issues.some(issue => issue.message.includes('没有 approvalReceiptRef'))).toBe(true)
    } finally {
      rmSync(missing.work, { recursive: true, force: true })
    }

    const failing = await setup({
      input: {
        figureCapabilities: () => providers({
          approvals: { verify: () => Promise.reject(new FigureCapabilityError('approval-rejected', '签名不符')) },
        }),
      },
    })
    try {
      await expect(verifyFigureDelivery(failing.input, signal)).resolves.toMatchObject({ status: 'mismatch' })
    } finally {
      rmSync(failing.work, { recursive: true, force: true })
    }
  })

  it('reports a delivery ref that does not match the built chain', async () => {
    const value = await setup()
    try {
      const result = await verifyFigureDelivery({
        ...value.input,
        expectedDeliveryRef: `drawing_artifact@${sha('other')}`,
      }, signal)
      expect(result.status).toBe('mismatch')
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'reference-mismatch' }))
      await expect(verifyFigureDelivery({
        ...value.input,
        gate: 'error',
        expectedDeliveryRef: undefined,
      }, signal)).rejects.toMatchObject({ code: 'reference-missing' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports replaced DOCX media and rejects under the error gate', async () => {
    const value = await setup()
    try {
      writeFileSync(value.docxPath, zipSync({
        '[Content_Types].xml': strToU8('<Types/>'),
        'word/media/image1.png': strToU8('replaced'),
      }))
      const warning = await verifyFigureDelivery(value.input, signal)
      expect(warning.status).toBe('mismatch')
      expect(warning.issues).toContainEqual(expect.objectContaining({ code: 'content-mismatch' }))
      await expect(verifyFigureDelivery({ ...value.input, gate: 'error' }, signal))
        .rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports an artifact chain that already records a different DOCX digest', async () => {
    const conflict = artifact({
      chain: {
        checkedSvgSha256: sha('svg'),
        deliveredSvgSha256: sha('svg'),
        rasterSha256: sha('raster'),
        docxSha256: sha('other-docx'),
      },
    })
    const value = await setup({
      input: {
        figureCapabilities: () => providers({ read: () => Promise.resolve(readResult(conflict)) }),
      },
    })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('mismatch')
      expect(result.issues.some(issue =>
        issue.code === 'content-mismatch' && issue.message.includes('交付链 docxSha256'))).toBe(true)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a PDF recorded in the manifest but absent on disk', async () => {
    const value = await setup({ manifest: { pdfSha256: sha('pdf') } })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('mismatch')
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'filing_pdf_unreadable' }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a PDF whose bytes differ from the manifest', async () => {
    const value = await setup({ manifest: { pdfSha256: sha('expected-pdf') } })
    try {
      writeFileSync(join(value.work, 'a.pdf'), 'replaced')
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('mismatch')
      expect(result.issues.some(issue =>
        issue.code === 'content-mismatch' && issue.message.includes('PDF'))).toBe(true)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('derives the manifest and PDF names from a DOCX path without the .docx suffix', async () => {
    const value = await setup({ manifest: { pdfSha256: sha('pdf-bytes') } })
    try {
      const stemless = join(value.work, 'a')
      writeFileSync(stemless, readFileSync(value.docxPath))
      writeFileSync(join(value.work, 'a.pdf'), 'pdf-bytes')
      const manifest = JSON.parse(readFileSync(figureDeliveryManifestPath(value.docxPath), 'utf8')) as FigureDeliveryManifest
      await writeFigureDeliveryManifest(figureDeliveryManifestPath(stemless), manifest)
      const result = await verifyFigureDelivery({ ...value.input, docxPath: stemless, figureNumber: 1 }, signal)
      expect(result.status).toBe('verified')
      expect(result.pdfSha256).toBe(sha('pdf-bytes'))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a replaced whole DOCX', async () => {
    const value = await setup()
    try {
      writeFileSync(value.docxPath, zipSync({
        '[Content_Types].xml': strToU8('<Types/>'),
        'word/document.xml': strToU8('<w:document>replaced</w:document>'),
        'word/media/image1.png': strToU8('raster'),
      }))
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('mismatch')
      expect(result.issues.some(issue => issue.message.includes('DOCX 的 sha256'))).toBe(true)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports missing and unreadable manifests', async () => {
    const missing = await setup()
    try {
      rmSync(figureDeliveryManifestPath(missing.docxPath), { force: true })
      const result = await verifyFigureDelivery(missing.input, signal)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'filing_delivery_manifest_unreadable' }))
    } finally {
      rmSync(missing.work, { recursive: true, force: true })
    }
    const invalid = await setup()
    try {
      writeFileSync(figureDeliveryManifestPath(invalid.docxPath), '{')
      const result = await verifyFigureDelivery(invalid.input, signal)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'filing_delivery_manifest_invalid' }))
    } finally {
      rmSync(invalid.work, { recursive: true, force: true })
    }
  })

  it('reports an unreadable DOCX', async () => {
    const value = await setup()
    try {
      writeFileSync(value.docxPath, 'not a zip')
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('mismatch')
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'filing_docx_unreadable' }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports case, figure, reference, and digest mismatches', async () => {
    const cases: [string, ManifestOverrides][] = [
      ['case-mismatch', { caseId: 'other' }],
      ['reference-mismatch', { figureNumber: 2 }],
      ['reference-mismatch', { artifactRef: `drawing_artifact@${sha('other')}` }],
      ['digest-mismatch', { artifactDigest: sha('other') }],
      ['content-mismatch', { sourceFigureSha256: sha('other') }],
      ['content-mismatch', { media: [] }],
      ['content-mismatch', { preparedRasterSha256: sha('other') }],
    ]
    for (const [code, manifest] of cases) {
      const value = await setup({ manifest })
      try {
        const result = await verifyFigureDelivery(value.input, signal)
        expect(result.status).toBe('mismatch')
        expect(result.issues).toContainEqual(expect.objectContaining({ code }))
      } finally {
        rmSync(value.work, { recursive: true, force: true })
      }
    }
  })

  it('treats a raster artifact without a recorded raster digest as not assessed', async () => {
    const raster = artifact({ chain: { checkedSvgSha256: sha('svg'), deliveredSvgSha256: sha('svg') } })
    const value = await setup({
      manifest: { sourceFigureKind: 'raster' },
      input: {
        figureCapabilities: () => providers({ read: () => Promise.resolve(readResult(raster)) }),
        expectedDeliveryRef: undefined,
      },
    })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('not_assessed')
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed' }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('checks a raster source digest against the artifact', async () => {
    const value = await setup({ manifest: { sourceFigureKind: 'raster', sourceFigureSha256: sha('raster') } })
    try {
      await expect(verifyFigureDelivery(value.input, signal)).resolves.toMatchObject({ status: 'verified' })
      const wrong = await setup({ manifest: { sourceFigureKind: 'raster', sourceFigureSha256: sha('other') } })
      try {
        const result = await verifyFigureDelivery(wrong.input, signal)
        expect(result.status).toBe('mismatch')
        expect(result.issues).toContainEqual(expect.objectContaining({ code: 'content-mismatch' }))
      } finally {
        rmSync(wrong.work, { recursive: true, force: true })
      }
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports missing providers and rejects under the error gate', async () => {
    const value = await setup({ input: { figureCapabilities: undefined } })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('mismatch')
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'setup_required' }))
      await expect(verifyFigureDelivery({ ...value.input, gate: 'error' }, signal))
        .rejects.toMatchObject({ code: 'setup_required' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports an unresolved case directory', async () => {
    const value = await setup({ input: { caseId: undefined, cwd: '/tmp' } })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'invalid-input' }))
      await expect(verifyFigureDelivery({ ...value.input, gate: 'error' }, signal))
        .rejects.toMatchObject({ code: 'invalid-input' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('maps reader and verification failures', async () => {
    const capability = await setup({
      input: {
        figureCapabilities: () => providers({
          read: () => Promise.reject(new FigureCapabilityError('artifact-unreadable', 'gone')),
        }),
      },
    })
    try {
      const result = await verifyFigureDelivery(capability.input, signal)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'artifact-unreadable' }))
    } finally {
      rmSync(capability.work, { recursive: true, force: true })
    }
    const generic = await setup({
      input: {
        figureCapabilities: () => providers({
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises the non-Error reader branch
          read: () => Promise.reject('reader-boom'),
        }),
      },
    })
    try {
      const result = await verifyFigureDelivery(generic.input, signal)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'artifact-unreadable', message: 'reader-boom' }))
    } finally {
      rmSync(generic.work, { recursive: true, force: true })
    }
    const failed = await setup({
      input: {
        figureCapabilities: () => providers({
          verify: () => Promise.reject(new Error('verify-boom')),
        }),
      },
    })
    try {
      const result = await verifyFigureDelivery(failed.input, signal)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'figure_verification_failed', message: 'verify-boom' }))
    } finally {
      rmSync(failed.work, { recursive: true, force: true })
    }
    const inconsistent = await setup({
      input: {
        figureCapabilities: () => providers({
          verify: () => Promise.resolve({ checks: checks(), consistent: false, issues: [] }),
        }),
      },
    })
    try {
      const result = await verifyFigureDelivery(inconsistent.input, signal)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'content-mismatch' }))
    } finally {
      rmSync(inconsistent.work, { recursive: true, force: true })
    }
  })

  it('does nothing under the off gate', async () => {
    const value = await setup({ input: { gate: 'off' } })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.status).toBe('not_assessed')
      expect(result.issues).toEqual([{ code: 'not-assessed', message: '附图证据门禁已关闭，未核验交付记录' }])
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('verifies a version 1 record without a figure number', async () => {
    const value = await setup()
    try {
      const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(value.docxPath))
      const first = manifest.version !== 1 ? manifest.figures[0] : undefined
      if (first === undefined) throw new Error('fixture is missing the figure binding')
      await writeFigureDeliveryManifest(figureDeliveryManifestPath(value.docxPath), {
        version: 1,
        caseId: manifest.caseId,
        ...first,
        docxSha256: manifest.docxSha256,
        media: manifest.media,
        generatedBy: manifest.generatedBy,
      })
      const input: FigureDeliveryVerificationInput = { ...value.input, expectedDeliveryRef: undefined }
      const result = await verifyFigureDelivery(input, signal)
      expect(result.status).toBe('verified')
      expect(result.issues).toEqual([])
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a version 1 record that lacks the requested figure number', async () => {
    const value = await setup()
    try {
      const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(value.docxPath))
      const first = manifest.version !== 1 ? manifest.figures[0] : undefined
      if (first === undefined) throw new Error('fixture is missing the figure binding')
      await writeFigureDeliveryManifest(figureDeliveryManifestPath(value.docxPath), {
        version: 1,
        caseId: manifest.caseId,
        ...first,
        docxSha256: manifest.docxSha256,
        media: manifest.media,
        generatedBy: manifest.generatedBy,
      })
      const input: FigureDeliveryVerificationInput = {
        ...value.input,
        expectedDeliveryRef: undefined,
        figureNumber: 2,
      }
      const result = await verifyFigureDelivery(input, signal)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'reference-mismatch' }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a version 2 record that lacks the requested figure number', async () => {
    const value = await setup({ input: { figureNumber: 2 } })
    try {
      const result = await verifyFigureDelivery(value.input, signal)
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'reference-mismatch' }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('selects the requested figure from a reordered manifest and reports unsynchronized figure numbers', async () => {
    const value = await setup({ input: { figureNumber: 2, expectedDeliveryRef: undefined } })
    try {
      const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(value.docxPath))
      if (manifest.version !== 3) throw new Error('expected a version 3 manifest')
      const first = manifest.figures[0]
      if (first === undefined) throw new Error('expected one figure binding')
      await writeFigureDeliveryManifest(figureDeliveryManifestPath(value.docxPath), {
        ...manifest,
        figures: [{ ...first, figureNumber: 2 }, first],
      })
      const synced = await verifyFigureDelivery({
        ...value.input,
        figureCapabilities: () => providers({
          read: request => Promise.resolve(readResult({
            ...artifact(),
            figureNumber: request.figureNumber ?? 1,
          })),
        }),
      }, signal)
      expect(synced.status).toBe('verified')
      expect(synced.issues).toEqual([])

      const unsynced = await verifyFigureDelivery({
        ...value.input,
        figureCapabilities: () => providers({
          read: () => Promise.resolve(readResult({ ...artifact(), figureNumber: 1 })),
        }),
      }, signal)
      expect(unsynced.status).toBe('mismatch')
      expect(unsynced.issues).toContainEqual(expect.objectContaining({
        code: 'reference-mismatch',
        message: '交付记录的图号 2 与 artifact 1 不一致',
      }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })
})
