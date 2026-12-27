import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FigureCapabilityError, artifactRef as computeArtifactRef, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type {
  AcceptanceArtifactResult,
  CaseCheckName,
  DrawingArtifact,
  FigureAcceptanceRecord,
  FigureCapabilityProviders,
  FigureCheckReport,
  FigureChecks,
  FigureDeliveryRecordRequest,
  FigureVerificationResult,
  PdirSemantic,
} from '@deepseek-ai/dsh-patent-core'
import {
  buildFiling,
  defaultSpecPath,
  defaultTemplatePath,
  verifyFiling,
} from '@deepseek-ai/dsh-patent-filing'
import type { BuildEngineOptions, BuildFilingInput, FilingContent } from '@deepseek-ai/dsh-patent-filing'
import {
  figureDeliveryManifestPath,
  readFigureDeliveryManifest,
  writeFigureDeliveryManifest,
} from '../src/filing/delivery-manifest.ts'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'
import { fixtureDocx } from './docx-fixture.ts'

const sha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

/** 去掉可选的交付门禁设置，让引擎按缺省档位运行。 */
function withoutGate<T extends { figureEvidenceGate?: string }>(options: T): Omit<T, 'figureEvidenceGate'> {
  const { figureEvidenceGate: _omit, ...rest } = options
  return rest
}
const acceptanceRef = `figure_acceptance@${sha('acceptance')}`
const artifactRef = `drawing_artifact@${sha('artifact')}`
const receiptRef = `figure_review@${sha('receipt')}`
const SIGNAL = new AbortController().signal

function report(status: FigureCheckReport['status']): FigureCheckReport {
  return { status, findings: [], assessmentIssues: [], summary: status }
}

function caseChecks(status: FigureCheckReport['status'] = 'passed'): Record<CaseCheckName, FigureCheckReport> {
  return {
    setConsistency: report(status),
    claimReferenceCheck: report(status),
    claimRelationCheck: report(status),
  }
}

function checks(): FigureChecks {
  return {
    renderCheck: report('passed'),
    annotationCheck: report('passed'),
    analysisComparison: report('passed'),
    reproducibilityCheck: report('passed'),
    evidenceCheck: { ...report('passed'), objects: [] },
  }
}

function artifact(svgSha256: string): DrawingArtifact {
  const pdir: PdirSemantic = {
    document: {
      version: 1,
      caseId: 'case-1' as never,
      applicationType: 'invention',
      components: [],
      relations: [],
      sources: [],
    },
    figures: [{
      id: 'fig-1' as never,
      number: 1,
      typeId: 'dot.raw',
      views: [],
      components: [],
      relations: [],
      payload: { version: 1, dot: 'digraph {}' },
      annotations: [],
      constraints: [],
      issues: [],
    }],
  }
  return {
    version: 2,
    caseId: 'case-1' as never,
    figureId: 'fig-1' as never,
    figureNumber: 1,
    pdir,
    supportingEvidence: [{ ref: 'figure.svg', sha256: svgSha256, mediaType: 'image/svg+xml' }],
    typeRef: { id: 'dot.raw', version: 1, registryVersion: 1, digest: sha('type') },
    styleRef: { id: 'cnipa', version: 1, digest: sha('style'), chain: [], overrides: [] },
    engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
    digests: {
      caseSourceDigest: sha('case-source'),
      caseSemanticDigest: sha('case-semantic'),
      figureSourceDigest: sha('source'),
      configDigest: sha('config'),
      environmentDigest: sha('env'),
      artifactDigest: sha('artifact-digest'),
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: svgSha256, deliveredSvgSha256: svgSha256 },
  }
}

function record(drawing: DrawingArtifact): FigureAcceptanceRecord {
  return {
    version: 1,
    scope: 'figure',
    recordDigest: sha('record'),
    generatedBy: { tool: 'fixture', version: '1' },
    artifactRef,
    artifactDigest: drawing.digests.artifactDigest,
    checks: checks(),
    manualReview: { status: 'approved', approvalReceiptRef: receiptRef },
  }
}

function readResult(drawing: DrawingArtifact): AcceptanceArtifactResult {
  return {
    acceptanceRef,
    acceptance: {} as never,
    record: record(drawing),
    artifactRef,
    artifact: drawing,
  }
}

function providers(drawing: DrawingArtifact): FigureCapabilityProviders {
  const delivered = (request: FigureDeliveryRecordRequest) => {
    const chain = {
      ...drawing.chain,
      docxSha256: request.docxSha256,
      deliveryManifestSha256: sha256Hex(request.manifestText),
      ...(request.pdfSha256 === undefined ? {} : { pdfSha256: request.pdfSha256 }),
    }
    return {
      artifactRef: computeArtifactRef({ ...drawing, chain }),
      artifactDigest: drawing.digests.artifactDigest,
      manifestSha256: sha256Hex(request.manifestText),
      ...(request.pdfSha256 === undefined ? {} : { pdfSha256: request.pdfSha256 }),
    }
  }
  return {
    artifacts: { read: () => Promise.resolve(readResult(drawing)) },
    verification: {
      verify: () => Promise.resolve({
        checks: checks(),
        consistent: true,
        issues: [],
      } satisfies FigureVerificationResult),
    },
    approvals: {
      verify: () => Promise.resolve({ receiptRef, issuer: 'host', decision: 'approved' as const }),
    },
    deliveries: {
      preview: delivered,
      record: request => Promise.resolve(delivered(request)),
    },
    caseChecks: {
      verify: () => Promise.resolve({
        checks: caseChecks(),
        consistent: true,
        issues: [],
      }),
    },
  }
}

/** 按图号分派的提供方：`special` 图返回 pending 记录或读取失败，其余图正常。 */
function providersByFigure(special: number, mode: 'pending' | 'unreadable' | 'ok'): FigureCapabilityProviders {
  const drawing = artifact(sha('<svg/>'))
  return {
    ...providers(drawing),
    artifacts: {
      read: (request) => {
        const number = request.figureNumber ?? 1
        if (mode === 'unreadable' && number === special) {
          return Promise.reject(new FigureCapabilityError('artifact-unreadable', '验收文件缺失'))
        }
        const value = { ...drawing, figureNumber: number }
        return Promise.resolve({
          acceptanceRef,
          acceptance: {} as never,
          record: mode === 'pending' && number === special
            ? { ...record(value), manualReview: { status: 'pending' as const } }
            : record(value),
          artifactRef,
          artifact: value,
        })
      },
    },
  }
}

const BUILD_REPORT = JSON.stringify({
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

const VERIFY_REPORT = JSON.stringify({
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

/** 成文与验收替身：渲染写出位图，成文按内容写出携带媒体的 ZIP。 */
function deliverySpawner(
  mode: 'match' | 'mismatch' | 'text' = 'match',
  extraReport: Record<string, unknown> = {},
) {
  return fakeSubprocess((spec) => {
    const argv = argvOf(spec)
    const script = argv[1] ?? ''
    if (script.endsWith('render_figures.py')) {
      const outDir = argv[argv.indexOf('--out-dir') + 1] ?? ''
      mkdirSync(outDir, { recursive: true })
      const count = Math.max(1, argv.filter(arg => arg === '--svg-file').length)
      const figures = Array.from({ length: count }, (_, index) => {
        const raster = join(outDir, `raster${String(index)}.png`)
        writeFileSync(raster, 'raster')
        return raster
      })
      return stdoutHandle(JSON.stringify({ status: 'ok', figures }))
    }
    if (script.endsWith('verify.py')) return stdoutHandle(VERIFY_REPORT)
    if (script.endsWith('build.py')) {
      const out = argv[argv.indexOf('--out') + 1] ?? ''
      const contentPath = argv[argv.indexOf('--content') + 1] ?? ''
      if (mode === 'text') {
        writeFileSync(out, 'docx')
        return stdoutHandle(BUILD_REPORT)
      }
      const content = JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }
      const figures = content.figures.map(figure => ({
        bytes: mode === 'mismatch' ? 'other' : new Uint8Array(readFileSync(figure)),
      }))
      writeFileSync(out, fixtureDocx({ figures }))
      return stdoutHandle(Object.keys(extraReport).length === 0
        ? BUILD_REPORT
        : JSON.stringify({ ...(JSON.parse(BUILD_REPORT) as Record<string, unknown>), ...extraReport }))
    }
    throw new Error(`unexpected engine script: ${script}`)
  })
}

describe('build delivery read-back', () => {
  /** 一次带验收引用的成文设置。 */
  function setup(mode: 'match' | 'mismatch' | 'text' = 'match', figureCount = 1): {
    readonly work: string
    readonly root: string
    readonly outDir: string
    readonly svg: string
    readonly options: BuildEngineOptions
    readonly input: BuildFilingInput
  } {
    const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-build-'))
    const root = join(work, 'cases')
    const outDir = join(work, 'out')
    mkdirSync(root, { recursive: true })
    mkdirSync(outDir, { recursive: true })
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const figures = Array.from({ length: figureCount }, (_, index) => {
      const path = join(work, `fig${String(index + 1)}.svg`)
      writeFileSync(path, '<svg/>')
      return path
    })
    const drawing = artifact(sha('<svg/>'))
    const options: BuildEngineOptions = {
      subprocess: deliverySpawner(mode).spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      outputRoot: outDir,
      workRoot: root,
      figureScale: 1,
      timeoutMs: 1_000,
      figureEvidenceGate: 'error',
      figureCapabilities: () => figureCount > 1 ? providersByFigure(0, 'ok') : providers(drawing),
    }
    const input = {
      content: {
        abstract: ['摘要正文。'],
        claims: ['1. 一种装置，其特征在于，包括本体。'],
        specification: [{ kind: 'p' as const, text: '本发明属于机械领域。' }],
        figures,
      },
      outputName: '案卷_申请文件',
      caseId: 'case-1',
      outputDir: outDir,
      acceptanceRef,
      figureNumber: 1,
    }
    return { work, root, outDir, svg, options, input }
  }

  it('writes a delivery manifest from the actual DOCX and media', async () => {
    const value = setup()
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      expect(result.figureEvidence?.status).toBe('passed')
      const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(result.docxPath))
      expect(manifest).toMatchObject({
        version: 3,
        caseId: 'case-1',
        deliveryProfile: 'review',
        figures: [{
          figureNumber: 1,
          acceptanceRef,
          artifactRef,
          artifactDigest: sha('artifact-digest'),
          sourceFigureSha256: sha('<svg/>'),
          sourceFigureKind: 'svg',
          preparedRasterSha256: sha('raster'),
        }],
      })
      expect(manifest.docxSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(manifest.media).toEqual([{ name: 'word/media/image1.png', sha256: sha('raster') }])
      expect(result.figureDeliveryRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
      expect(result.figureDeliveryManifestSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(result.pdfSha256).toBeUndefined()
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('records a delivered PDF in the manifest, artifact chain and final verification', async () => {
    const value = setup()
    try {
      const pdfPath = join(value.outDir, '案卷_申请文件（待确认稿，非提交件）.pdf')
      writeFileSync(pdfPath, '%PDF-1.4 delivery')
      const result = await buildFiling({ ...value.input, deliveryPdf: pdfPath }, value.options, value.work, SIGNAL)
      expect(result.pdfSha256).toBe(sha('%PDF-1.4 delivery'))
      const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(result.docxPath))
      expect(manifest.pdfSha256).toBe(sha('%PDF-1.4 delivery'))
      const verified = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
        figureNumber: 1,
        ...(result.figureDeliveryRef === undefined ? {} : { figureDeliveryRef: result.figureDeliveryRef }),
      }, value.options, SIGNAL)
      expect(verified.figureDelivery?.status).toBe('verified')
      expect(verified.figureDelivery?.pdfSha256).toBe(sha('%PDF-1.4 delivery'))
      expect(verified.figureDelivery?.deliveryArtifactRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
      expect(verified.figureDelivery?.deliveryManifestSha256).toMatch(/^[0-9a-f]{64}$/)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects a PDF whose bytes no longer match the manifest', async () => {
    const value = setup()
    try {
      const pdfPath = join(value.outDir, '案卷_申请文件（待确认稿，非提交件）.pdf')
      writeFileSync(pdfPath, '%PDF-1.4 delivery')
      const result = await buildFiling({ ...value.input, deliveryPdf: pdfPath }, value.options, value.work, SIGNAL)
      writeFileSync(result.docxPath.replace(/\.docx$/u, '.pdf'), '%PDF-1.4 replaced')
      await expect(verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
        figureNumber: 1,
        ...(result.figureDeliveryRef === undefined ? {} : { figureDeliveryRef: result.figureDeliveryRef }),
      }, value.options, SIGNAL)).rejects.toMatchObject({ code: 'content-mismatch' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects acceptance bindings whose artifact figure number disagrees with draft order', async () => {
    const value = setup()
    try {
      const second = join(value.work, 'fig2.svg')
      writeFileSync(second, '<svg/>')
      const base = providers(artifact(sha('<svg/>')))
      const input: BuildFilingInput = {
        ...value.input,
        content: {
          ...value.input.content,
          figures: [value.svg, second],
        },
        captionInImage: [false, false],
      }
      await expect(buildFiling(input, {
        ...value.options,
        figureEvidenceGate: 'warning',
        captionGate: 'off',
        figureCapabilities: () => ({
          ...base,
          artifacts: { read: () => Promise.resolve(readResult(artifact(sha('<svg/>')))) },
        }),
      }, value.work, SIGNAL)).rejects.toMatchObject({ code: 'filing_figure_binding_failed' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('aggregates every figure in the delivery manifest and prefixes their issues', async () => {
    const value = setup()
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      const path = figureDeliveryManifestPath(result.docxPath)
      const manifest = await readFigureDeliveryManifest(path)
      if (manifest.version !== 3) throw new Error('expected a version 3 manifest')
      const first = manifest.figures[0]
      if (first === undefined) throw new Error('expected one figure binding')
      await writeFigureDeliveryManifest(path, {
        ...manifest,
        figures: [first, { ...first, figureNumber: 2 }],
      })
      const verified = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, { ...value.options, figureEvidenceGate: 'warning' }, SIGNAL)
      expect(verified.figureDelivery?.figureNumbers).toEqual([1, 2])
      expect(verified.figureDelivery?.status).toBe('mismatch')
      expect(verified.figureDelivery?.issues.some(issue => issue.message.startsWith('图 2：'))).toBe(true)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('sorts reordered manifest figures by figure number and locates unsynchronized figures', async () => {
    const value = setup('match', 2)
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      const path = figureDeliveryManifestPath(result.docxPath)
      const manifest = await readFigureDeliveryManifest(path)
      if (manifest.version !== 3) throw new Error('expected a version 3 manifest')
      const first = manifest.figures[0]
      const second = manifest.figures[1]
      if (first === undefined || second === undefined) throw new Error('expected two figure bindings')
      await writeFigureDeliveryManifest(path, { ...manifest, figures: [second, first] })
      const synced = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => providersByFigure(0, 'ok'),
      }, SIGNAL)
      expect(synced.figureDelivery?.figureNumbers).toEqual([1, 2])
      expect(synced.figureDelivery?.status).toBe('verified')

      const base = providersByFigure(0, 'ok')
      const unsynced = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => ({
          ...base,
          artifacts: {
            read: (request) => {
              const number = request.figureNumber ?? 1
              const swapped = number === 1 ? 2 : 1
              return Promise.resolve({
                acceptanceRef,
                acceptance: {} as never,
                record: record({ ...artifact(sha('<svg/>')), figureNumber: swapped }),
                artifactRef,
                artifact: { ...artifact(sha('<svg/>')), figureNumber: swapped },
              })
            },
          },
        }),
      }, SIGNAL)
      expect(unsynced.figureDelivery?.status).toBe('mismatch')
      expect(unsynced.figureDelivery?.issues.some(issue => issue.message.startsWith('图 1：'))).toBe(true)
      expect(unsynced.figureDelivery?.issues.some(issue => issue.message.startsWith('图 2：'))).toBe(true)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('aggregates a basic evidence grade across the manifest', async () => {
    const value = setup('match', 2)
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      const drawing = artifact(sha('<svg/>'))
      const deliveryReview = report('passed')
      const basicChecks: FigureChecks = { ...checks(), deliveryReview }
      const basicRecord = {
        ...record(drawing),
        version: 2 as const,
        evidenceGrade: 'basic' as const,
        checks: basicChecks,
      }
      const base = providers(drawing)
      const capabilities: FigureCapabilityProviders = {
        ...base,
        artifacts: {
          read: (request) => {
            const number = request.figureNumber ?? 1
            const figureArtifact = { ...drawing, figureNumber: number }
            return Promise.resolve({
              acceptanceRef,
              acceptance: {} as never,
              record: { ...basicRecord, artifactDigest: figureArtifact.digests.artifactDigest },
              artifactRef,
              artifact: figureArtifact,
            })
          },
        },
        verification: {
          verify: () => Promise.resolve({
            checks: basicChecks,
            consistent: true,
            issues: [],
          } satisfies FigureVerificationResult),
        },
      }
      const verified = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => capabilities,
      }, SIGNAL)
      expect(verified.figureDelivery?.status).toBe('verified')
      expect(verified.figureDelivery?.evidenceGrade).toBe('basic')

      const mixed: FigureCapabilityProviders = {
        ...base,
        artifacts: {
          read: (request) => {
            const number = request.figureNumber ?? 1
            const figureArtifact = { ...drawing, figureNumber: number }
            return Promise.resolve({
              acceptanceRef,
              acceptance: {} as never,
              record: {
                ...basicRecord,
                ...(number === 1 ? {} : { evidenceGrade: 'pdir' as const }),
                artifactDigest: figureArtifact.digests.artifactDigest,
              },
              artifactRef,
              artifact: figureArtifact,
            })
          },
        },
        verification: {
          verify: () => Promise.resolve({
            checks: basicChecks,
            consistent: true,
            issues: [],
          } satisfies FigureVerificationResult),
        },
      }
      const mixedResult = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => mixed,
      }, SIGNAL)
      expect(mixedResult.figureDelivery?.status).toBe('verified')
      expect(mixedResult.figureDelivery?.evidenceGrade).toBeUndefined()
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('aggregates a not assessed figure across the manifest', async () => {
    const value = setup('match', 2)
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      const verified = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => providersByFigure(2, 'pending'),
      }, SIGNAL)
      expect(verified.figureDelivery?.status).toBe('not_assessed')
      expect(verified.figureDelivery?.figureNumbers).toEqual([1, 2])
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('aggregates an unreadable first figure without its delivery fields', async () => {
    const value = setup()
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      const path = figureDeliveryManifestPath(result.docxPath)
      const manifest = await readFigureDeliveryManifest(path)
      if (manifest.version !== 3) throw new Error('expected a version 3 manifest')
      const first = manifest.figures[0]
      if (first === undefined) throw new Error('expected one figure binding')
      await writeFigureDeliveryManifest(path, {
        ...manifest,
        figures: [first, { ...first, figureNumber: 2 }],
      })
      const verified = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => providersByFigure(1, 'unreadable'),
      }, SIGNAL)
      expect(verified.figureDelivery?.status).toBe('mismatch')
      expect(verified.figureDelivery?.issues.some(issue => issue.message.startsWith('图 1：'))).toBe(true)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('verifies every figure and carries the PDF digest across the manifest', async () => {
    const value = setup('match', 2)
    try {
      const pdfPath = join(value.outDir, '案卷_申请文件（待确认稿，非提交件）.pdf')
      writeFileSync(pdfPath, '%PDF-1.4 delivery')
      const result = await buildFiling({ ...value.input, deliveryPdf: pdfPath }, value.options, value.work, SIGNAL)
      const verified = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => providersByFigure(0, 'ok'),
      }, SIGNAL)
      expect(verified.figureDelivery?.status).toBe('verified')
      expect(verified.figureDelivery?.pdfSha256).toBe(sha('%PDF-1.4 delivery'))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('requires a delivery recorder under the default gate when none is configured', async () => {
    const value = setup()
    try {
      const { deliveries: _omit, ...withoutRecorder } = providers(artifact(sha('<svg/>')))
      await expect(buildFiling(value.input, {
        ...withoutGate(value.options),
        figureCapabilities: () => withoutRecorder,
      }, value.work, SIGNAL)).rejects.toMatchObject({ code: 'setup_required' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('writes the filing without a delivery recorder under the warning gate', async () => {
    const value = setup()
    try {
      const { deliveries: _omit, ...withoutRecorder } = providers(artifact(sha('<svg/>')))
      const result = await buildFiling(value.input, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => withoutRecorder,
      }, value.work, SIGNAL)
      expect(result.figureDeliveryRef).toBeUndefined()
      expect(result.figureDeliveryRefs).toBeUndefined()
      expect(existsSync(result.docxPath)).toBe(true)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('verifies a version 1 delivery manifest through the engine', async () => {
    const value = setup()
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      const path = figureDeliveryManifestPath(result.docxPath)
      const manifest = await readFigureDeliveryManifest(path)
      if (manifest.version !== 3) throw new Error('expected a version 3 manifest')
      const first = manifest.figures[0]
      if (first === undefined) throw new Error('expected one figure binding')
      await writeFigureDeliveryManifest(path, {
        version: 1,
        caseId: manifest.caseId,
        ...first,
        docxSha256: manifest.docxSha256,
        media: manifest.media,
        generatedBy: manifest.generatedBy,
      })
      const verified = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, { ...value.options, figureEvidenceGate: 'warning' }, SIGNAL)
      expect(verified.figureDelivery?.status).toBe('not_assessed')
      expect(verified.figureDelivery?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed' }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a missing delivery manifest before verification', async () => {
    const value = setup()
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      rmSync(figureDeliveryManifestPath(result.docxPath))
      await expect(verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, withoutGate(value.options), SIGNAL)).rejects.toThrow(/附图交付未通过核验/u)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects an unreadable delivery PDF before writing', async () => {
    const value = setup()
    try {
      await expect(buildFiling({
        ...value.input,
        deliveryPdf: join(value.work, 'missing.pdf'),
      }, value.options, value.work, SIGNAL)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      expect(existsSync(join(value.outDir, '案卷_申请文件（待确认稿，非提交件）.docx'))).toBe(false)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('requires a delivery recorder under the formal gate', async () => {
    const value = setup()
    try {
      const { deliveries: _deliveries, ...withoutRecorder } = providers(artifact(sha('<svg/>')))
      await expect(buildFiling(value.input, {
        ...value.options,
        figureCapabilities: () => withoutRecorder,
      }, value.work, SIGNAL)).rejects.toMatchObject({ code: 'setup_required' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('skips the delivery recorder under the warning gate', async () => {
    const value = setup()
    try {
      const { deliveries: _deliveries, ...withoutRecorder } = providers(artifact(sha('<svg/>')))
      const result = await buildFiling(value.input, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => withoutRecorder,
      }, value.work, SIGNAL)
      expect(result.figureDeliveryRef).toBeUndefined()
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a generic delivery recorder failure', async () => {
    const value = setup()
    try {
      const drawing = artifact(sha('<svg/>'))
      const base = providers(drawing)
      const recorder = base.deliveries
      if (recorder === undefined) throw new Error('fixture must provide a recorder')
      await expect(buildFiling(value.input, {
        ...value.options,
        figureCapabilities: () => ({
          ...base,
          deliveries: {
            preview: request => recorder.preview(request),
            record: () => Promise.reject(new Error('store down')),
          },
        }),
      }, value.work, SIGNAL)).rejects.toMatchObject({ code: 'filing_delivery_manifest_write_failed' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a delivery recorder failure with the capability code', async () => {
    const value = setup()
    try {
      const drawing = artifact(sha('<svg/>'))
      const base = providers(drawing)
      const recorder = base.deliveries
      if (recorder === undefined) throw new Error('fixture must provide a recorder')
      await expect(buildFiling(value.input, {
        ...value.options,
        figureCapabilities: () => ({
          ...base,
          deliveries: {
            preview: request => recorder.preview(request),
            record: () => Promise.reject(new FigureCapabilityError('artifact-unreadable', 'store down')),
          },
        }),
      }, value.work, SIGNAL)).rejects.toMatchObject({ code: 'artifact-unreadable' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reads back the DOCX without a manifest when evidence has no binding', async () => {
    const value = setup()
    try {
      const result = await buildFiling(value.input, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => ({
          ...providers(artifact(sha('<svg/>'))),
          artifacts: { read: () => Promise.reject(new Error('unreadable')) },
        }),
      }, value.work, SIGNAL)
      expect(result.figureEvidence).toBeUndefined()
      const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(result.docxPath))
      expect(manifest).toMatchObject({ version: 3, figures: [], deliveryProfile: 'review' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects a DOCX whose embedded media differs from the prepared figures', async () => {
    const value = setup('mismatch')
    try {
      await expect(buildFiling(value.input, value.options, value.work, SIGNAL))
        .rejects.toMatchObject({ code: 'filing_docx_media_mismatch' })
      expect(existsSync(join(value.outDir, '案卷_申请文件（待确认稿，非提交件）.docx'))).toBe(false)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('rejects a DOCX that is not a ZIP container', async () => {
    const value = setup('text')
    try {
      await expect(buildFiling(value.input, value.options, value.work, SIGNAL))
        .rejects.toMatchObject({ code: 'filing_docx_readback_failed' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('reports a delivery manifest that cannot be written', async () => {
    const value = setup()
    try {
      mkdirSync(figureDeliveryManifestPath(join(value.outDir, '案卷_申请文件（待确认稿，非提交件）.docx')), { recursive: true })
      await expect(buildFiling(value.input, value.options, value.work, SIGNAL))
        .rejects.toMatchObject({ code: 'filing_delivery_manifest_write_failed' })
      expect(existsSync(join(value.outDir, '案卷_申请文件（待确认稿，非提交件）.docx'))).toBe(false)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })
  it('rejects a finished DOCX whose figures are swapped before publishing any record', async () => {
    const value = setup()
    try {
      const fig1 = join(value.work, 'swap1.png')
      const fig2 = join(value.work, 'swap2.png')
      writeFileSync(fig1, 'one')
      writeFileSync(fig2, 'two')
      const spawner = fakeSubprocess((spec) => {
        const argv = argvOf(spec)
        const script = argv[1] ?? ''
        if (script.endsWith('build.py')) {
          const out = argv[argv.indexOf('--out') + 1]
          const contentPath = argv[argv.indexOf('--content') + 1]
          if (out === undefined || contentPath === undefined) throw new Error('missing args')
          const content = JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }
          writeFileSync(out, fixtureDocx({
            figures: [...content.figures].reverse().map(path => ({ bytes: new Uint8Array(readFileSync(path)) })),
          }))
          return stdoutHandle(BUILD_REPORT)
        }
        return stdoutHandle(VERIFY_REPORT)
      }).spawner
      const input: BuildFilingInput = {
        ...value.input,
        content: { ...value.input.content, figures: [fig1, fig2] },
        outputName: 'swapped',
        outputDir: value.work,
      }
      await expect(buildFiling(input, {
        ...value.options,
        subprocess: spawner,
        figureEvidenceGate: 'off',
        captionGate: 'off',
      }, value.work, SIGNAL)).rejects.toMatchObject({ code: 'filing_docx_figures_invalid' })
      expect(existsSync(join(value.work, 'swapped（待确认稿，非提交件）.docx'))).toBe(false)
      expect(existsSync(join(value.work, 'swapped（待确认稿，非提交件）.figure-delivery.json'))).toBe(false)
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('accepts embedded media re-encoded with identical pixels', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-transcode-'))
    try {
      const original = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
        'base64',
      )
      const png = join(work, 'fig1.png')
      writeFileSync(png, original)
      const iend = original.indexOf(Buffer.from('IEND', 'ascii')) - 4
      const variant = Buffer.concat([
        original.subarray(0, iend),
        Buffer.from([0, 0, 0, 4]),
        Buffer.from('tEXt', 'ascii'),
        Buffer.from('test', 'ascii'),
        Buffer.from([0, 0, 0, 0]),
        original.subarray(iend),
      ])
      const spawner = fakeSubprocess((spec) => {
        const argv = argvOf(spec)
        const script = argv[1] ?? ''
        if (script.endsWith('build.py')) {
          const out = argv[argv.indexOf('--out') + 1]
          if (out === undefined) throw new Error('missing out')
          writeFileSync(out, fixtureDocx({ figures: [{ bytes: variant }] }))
          return stdoutHandle(BUILD_REPORT)
        }
        return stdoutHandle(VERIFY_REPORT)
      }).spawner
      const result = await buildFiling({
        content: {
          abstract: ['摘要正文。'],
          claims: ['1. 一种装置，其特征在于，包括本体。'],
          specification: [{ kind: 'p', text: '本发明属于机械领域。' }],
          figures: [png],
        },
        outputName: '转码',
        outputDir: work,
      }, {
        subprocess: spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: work,
        figureScale: 1,
        figureEvidenceGate: 'off',
        captionGate: 'off',
        timeoutMs: 1_000,
      }, work, SIGNAL)
      expect(result.verification.passed).toBe(true)
      const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(result.docxPath))
      expect(manifest.media[0]?.sha256).toBe(sha(variant))
      expect(manifest.media[0]?.sha256).not.toBe(sha(original))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('records placements, prepared image identity and engine version in the manifest', async () => {
    const value = setup()
    try {
      const layout = (role: 'abstract-view' | 'main-page') => ({
        role,
        page_policy: role === 'abstract-view' ? 'abstract-box' : 'document-one-per-page',
        rotation_deg: 0,
        caption_role: 'none',
        page_width_mm: role === 'abstract-view' ? 40 : 210,
        page_height_mm: role === 'abstract-view' ? 60 : 297,
        area_width_mm: role === 'abstract-view' ? 40 : 100,
        area_height_mm: role === 'abstract-view' ? 60 : 100,
        source_width_mm: 40,
        source_height_mm: 60,
        placed_width_mm: role === 'abstract-view' ? 40 : 100,
        placed_height_mm: role === 'abstract-view' ? 60 : 100,
        scale: 1,
        translate_x_mm: 0,
        translate_y_mm: 0,
        source_ref: `sha256:${'a'.repeat(64)}`,
        layout_digest: `sha256:${role === 'abstract-view' ? 'b' : 'c'}`.padEnd(7 + 64, role === 'abstract-view' ? 'b' : 'c'),
      })
      const metric = (role: 'abstract-view' | 'main-page') => ({
        section: role === 'abstract-view' ? 'abstract_figure' : 'figures',
        figure_index: 0,
        figure_number: 1,
        width_basis: role === 'abstract-view' ? 'section-box' : 'template-width',
        ...(role === 'abstract-view' ? { box_mm: [40, 60] } : {}),
        placed_width_mm: role === 'abstract-view' ? 40 : 100,
        placed_height_mm: role === 'abstract-view' ? 60 : 100,
        placed_scale: 1,
        scale_source: 'raster-dpi',
        source: {
          kind: 'raster',
          path: value.svg,
          width_mm: 40,
          height_mm: 60,
          pixel_width: 400,
          pixel_height: 600,
          dpi_x: 254,
          dpi_y: 254,
          has_generation_metadata: true,
        },
        paper_font_size_mm: role === 'abstract-view' ? 2 : undefined,
        font_size_source: role === 'abstract-view' ? 'figure-input-json' : 'not-measured',
        paper_char_height_mm: null,
        char_height_source: 'not-measured',
        ...(role === 'abstract-view'
          ? { shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'ok' } }
          : {}),
        layout: layout(role),
      })
      const result = await buildFiling(value.input, {
        ...value.options,
        subprocess: deliverySpawner('match', {
          figure_metrics: [metric('abstract-view'), metric('main-page')],
          engine_version: '0.3.0',
        }).spawner,
      }, value.work, SIGNAL)
      expect(result.engineVersion).toBe('0.3.0')
      const manifest = await readFigureDeliveryManifest(figureDeliveryManifestPath(result.docxPath))
      expect(manifest).toMatchObject({
        engineVersion: '0.3.0',
        abstractFigureNumber: 1,
        placements: [
          { order: 0, figureNumber: 1, section: 'abstract_figure', role: 'abstract-view', widthMm: 40, heightMm: 60 },
          { order: 1, figureNumber: 1, section: 'figures', role: 'main-page', widthMm: 100, heightMm: 100 },
        ],
      })
      expect(manifest.version === 3 ? manifest.figures[0]?.preparedImage : undefined)
        .toMatchObject({ format: 'other', unmeasuredReason: 'unsupported-image-format' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })


  it('rejects blocking document-level mismatches for multi-figure deliveries under the error gate', async () => {
    const value = setup('match', 2)
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      const path = figureDeliveryManifestPath(result.docxPath)
      const manifest = await readFigureDeliveryManifest(path)
      if (manifest.version !== 3) throw new Error('expected a version 3 manifest')
      await writeFigureDeliveryManifest(path, {
        ...manifest,
        placements: [
          { order: 0, figureNumber: 1, section: 'abstract_figure', role: 'abstract-view', widthMm: 40, heightMm: 60, areaWidthMm: 40, areaHeightMm: 60 },
          { order: 1, figureNumber: 1, section: 'figures', role: 'main-page', widthMm: 90, heightMm: 100, areaWidthMm: 90, areaHeightMm: 100 },
          { order: 2, figureNumber: 2, section: 'figures', role: 'main-page', widthMm: 100, heightMm: 100, areaWidthMm: 100, areaHeightMm: 100 },
        ],
      })
      const capabilities = providersByFigure(0, 'ok')
      const refs: string[] = []
      for (const figureNumber of [1, 2]) {
        const single = await verifyFiling({
          docxPath: result.docxPath,
          acceptanceRef,
          caseId: 'case-1',
          figureNumber,
        }, {
          ...value.options,
          figureEvidenceGate: 'warning',
          figureCapabilities: () => capabilities,
        }, SIGNAL)
        expect(single.figureDelivery?.deliveryArtifactRef).toBeTypeOf('string')
        refs.push(single.figureDelivery?.deliveryArtifactRef ?? '')
      }
      await expect(verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
        figureDeliveryRefs: refs,
      }, {
        ...value.options,
        figureCapabilities: () => capabilities,
      }, SIGNAL)).rejects.toMatchObject({ code: 'figure-size-mismatch' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('propagates PatentFilingError from the multi-figure document check', async () => {
    const value = setup('match', 2)
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      writeFileSync(result.docxPath, 'not a zip')
      await expect(verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => providersByFigure(0, 'ok'),
      }, SIGNAL)).rejects.toMatchObject({ code: 'filing_docx_unreadable' })
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })

  it('marks a multi-figure record without document expectations as not assessed', async () => {
    const value = setup('match', 2)
    try {
      const result = await buildFiling(value.input, value.options, value.work, SIGNAL)
      const path = figureDeliveryManifestPath(result.docxPath)
      const manifest = await readFigureDeliveryManifest(path)
      if (manifest.version !== 3) throw new Error('expected a version 3 manifest')
      await writeFigureDeliveryManifest(path, {
        version: 2,
        caseId: manifest.caseId,
        figures: manifest.figures,
        docxSha256: manifest.docxSha256,
        media: manifest.media,
        generatedBy: manifest.generatedBy,
      })
      const verified = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
      }, {
        ...value.options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => providersByFigure(0, 'ok'),
      }, SIGNAL)
      expect(verified.figureDelivery?.status).toBe('not_assessed')
      expect(verified.figureDelivery?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed' }))

      const capabilities = providersByFigure(0, 'ok')
      const refs: string[] = []
      for (const figureNumber of [1, 2]) {
        const single = await verifyFiling({
          docxPath: result.docxPath,
          acceptanceRef,
          caseId: 'case-1',
          figureNumber,
        }, {
          ...value.options,
          figureEvidenceGate: 'warning',
          figureCapabilities: () => capabilities,
        }, SIGNAL)
        refs.push(single.figureDelivery?.deliveryArtifactRef ?? '')
      }
      const defaultGate = await verifyFiling({
        docxPath: result.docxPath,
        acceptanceRef,
        caseId: 'case-1',
        figureDeliveryRefs: refs,
      }, {
        ...withoutGate(value.options),
        figureCapabilities: () => capabilities,
      }, SIGNAL)
      expect(defaultGate.figureDelivery?.status).toBe('not_assessed')
      expect(defaultGate.figureDelivery?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed' }))
    } finally {
      rmSync(value.work, { recursive: true, force: true })
    }
  })
})

describe('verify final delivery path', () => {
  it('verifies the built DOCX and rejects replaced media under the error gate', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-verify-'))
    const root = join(work, 'cases')
    const outDir = join(work, 'out')
    mkdirSync(root, { recursive: true })
    mkdirSync(outDir, { recursive: true })
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const drawing = artifact(sha('<svg/>'))
    const options: BuildEngineOptions = {
      subprocess: deliverySpawner().spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      outputRoot: outDir,
      workRoot: root,
      figureScale: 1,
      timeoutMs: 1_000,
      figureEvidenceGate: 'error',
      figureCapabilities: () => providers(drawing),
    }
    try {
      const content: FilingContent = {
        abstract: ['摘要正文。'],
        claims: ['1. 一种装置，其特征在于，包括本体。'],
        specification: [{ kind: 'p', text: '本发明属于机械领域。' }],
        figures: [svg],
      }
      const built = await buildFiling({
        content,
        outputName: '案卷_申请文件',
        caseId: 'case-1',
        acceptanceRef,
        figureNumber: 1,
      }, options, work, SIGNAL)
      const verified = await verifyFiling({
        docxPath: built.docxPath,
        acceptanceRef,
        caseId: 'case-1',
        figureNumber: 1,
        ...(built.figureDeliveryRef === undefined ? {} : { figureDeliveryRef: built.figureDeliveryRef }),
      }, options, SIGNAL)
      expect(verified.passed).toBe(true)
      expect(verified.figureDelivery).toMatchObject({ status: 'verified', artifactRef, mediaCount: 1 })

      writeFileSync(built.docxPath, fixtureDocx({ figures: [{ bytes: 'replaced' }] }))
      await expect(verifyFiling({
        docxPath: built.docxPath,
        acceptanceRef,
        caseId: 'case-1',
        ...(built.figureDeliveryRef === undefined ? {} : { figureDeliveryRef: built.figureDeliveryRef }),
      }, options, SIGNAL)).rejects.toMatchObject({ code: 'content-mismatch' })

      const unattached = await verifyFiling({ docxPath: built.docxPath, acceptanceRef }, {
        subprocess: deliverySpawner().spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        figureEvidenceGate: 'warning',
        timeoutMs: 1_000,
      }, SIGNAL)
      expect(unattached.figureDelivery).toMatchObject({
        status: 'mismatch',
        issues: [expect.objectContaining({ code: 'invalid-input' })],
      })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects verify_patent_filing when case checks fail under the error gate', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-case-check-'))
    const root = join(work, 'cases')
    const outDir = join(work, 'out')
    mkdirSync(root, { recursive: true })
    mkdirSync(outDir, { recursive: true })
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const drawing = artifact(sha('<svg/>'))
    const options: BuildEngineOptions = {
      subprocess: deliverySpawner().spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      outputRoot: outDir,
      workRoot: root,
      figureScale: 1,
      timeoutMs: 1_000,
      figureEvidenceGate: 'error',
      figureCapabilities: () => providers(drawing),
    }
    try {
      const built = await buildFiling({
        content: {
          abstract: ['摘要正文。'],
          claims: ['1. 一种装置，其特征在于，包括本体。'],
          specification: [{ kind: 'p', text: '本发明属于机械领域。' }],
          figures: [svg],
        },
        outputName: '案卷_申请文件',
        caseId: 'case-1',
        acceptanceRef,
        figureNumber: 1,
      }, options, work, SIGNAL)
      const failing = {
        ...providers(drawing),
        caseChecks: {
          verify: () => Promise.resolve({
            checks: caseChecks('failed'),
            consistent: true,
            issues: [{ code: 'check-failed' as const, check: 'setConsistency', message: '跨图一致性未通过' }],
          }),
        },
      }
      await expect(verifyFiling({
        docxPath: built.docxPath,
        acceptanceRef,
        caseId: 'case-1',
        figureNumber: 1,
        ...(built.figureDeliveryRef === undefined ? {} : { figureDeliveryRef: built.figureDeliveryRef }),
      }, { ...options, figureCapabilities: () => failing }, SIGNAL)).rejects.toMatchObject({ code: 'check-failed' })

      const inconsistent = {
        ...providers(drawing),
        caseChecks: {
          verify: () => Promise.resolve({
            checks: caseChecks(),
            consistent: false,
            issues: [],
          }),
        },
      }
      await expect(verifyFiling({
        docxPath: built.docxPath,
        acceptanceRef,
        caseId: 'case-1',
        figureNumber: 1,
        ...(built.figureDeliveryRef === undefined ? {} : { figureDeliveryRef: built.figureDeliveryRef }),
      }, { ...options, figureCapabilities: () => inconsistent }, SIGNAL))
        .rejects.toMatchObject({ code: 'content-mismatch' })
      const warned = await verifyFiling({
        docxPath: built.docxPath,
        acceptanceRef,
        caseId: 'case-1',
        figureNumber: 1,
        ...(built.figureDeliveryRef === undefined ? {} : { figureDeliveryRef: built.figureDeliveryRef }),
      }, {
        ...options,
        figureEvidenceGate: 'warning',
        figureCapabilities: () => inconsistent,
      }, SIGNAL)
      expect(warned.figureDelivery?.status).toBe('mismatch')
      const mismatchIssue = warned.figureDelivery?.issues.find(item => item.code === 'content-mismatch')
      expect(mismatchIssue?.message).toContain('重算的案级检查与验收记录不一致')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('leaves the result unchanged without an acceptance ref', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-verify-'))
    const docx = join(work, 'a.docx')
    writeFileSync(docx, 'docx')
    try {
      const result = await verifyFiling({ docxPath: docx }, {
        subprocess: deliverySpawner().spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: 1_000,
      }, SIGNAL)
      expect(result.figureDelivery).toBeUndefined()
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

})
