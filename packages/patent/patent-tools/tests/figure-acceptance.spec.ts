import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CaseId, FigureId } from '@deepseek-ai/dsh-patent-core'
import { assertFigureAcceptanceChain, recordDigest } from '@deepseek-ai/dsh-patent-core'
import {
  appendArtifactChain,
  assertLegacyArtifact,
  buildDrawingArtifactV2,
  buildLegacyDrawingArtifact,
  environmentDigest,
  fontDigestState,
  legacyArtifactRef,
  parseLegacyArtifactJson,
  recomputeLegacyArtifactDigest,
} from '../src/figure/artifact.ts'
import type { LegacyArtifactBuildInput } from '../src/figure/artifact.ts'
import {
  appendFigureAcceptanceVersion,
  applyApprovalReceipt,
  assertFigureAcceptanceFile,
  buildFigureAcceptanceFile,
  parseFigureAcceptanceJson,
  writeFigureAcceptanceFile,
} from '../src/figure/acceptance.ts'
import type {
  FigureAcceptanceFileV1,
  FigureAcceptanceFileV2,
  FigureAcceptanceRecordV1,
  FigureAcceptanceRecordV2,
} from '@deepseek-ai/dsh-patent-core'
import type { RenderCheckReport } from '../src/figure/render-check.ts'
import { judgePaperLabelGaps } from '../src/figure/submission-sheet.ts'

/** legacy artifact v1 与验收文件的构造、摘要与拒绝语义。 */

const hex = (value: string): string => value.repeat(64)

function buildInput(overrides: Partial<LegacyArtifactBuildInput> = {}): LegacyArtifactBuildInput {
  return {
    caseId: 'case-1' as CaseId,
    figureId: 'fig-1' as FigureId,
    figureNumber: 1,
    inputContent: {
      ref: 'artifact://figure-input/1',
      sha256: hex('a'),
      mediaType: 'application/json',
    },
    typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: hex('b') },
    styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
    engine: { renderer: 'freecad-techdraw', version: '1.1.3', environment: { fontFiles: [], platform: 'darwin' } },
    figureSourceDigest: hex('d'),
    configDigest: hex('e'),
    ruleVersion: '1',
    checkedSvgSha256: hex('1'),
    deliveredSvgSha256: hex('2'),
    ...overrides,
  }
}

function artifact(numerals: readonly { componentId: string; numeral: string }[] = []) {
  return buildLegacyDrawingArtifact(buildInput({ numerals }))
}

/** 版本 1 验收文件，用于兼容读取、追加与审批回填路径。 */
function v1Acceptance(): FigureAcceptanceFileV1 {
  const generatedBy = { tool: 'verify_patent_figure', version: '1' }
  const current = buildFigureAcceptanceFile({ artifact: artifact(), renderReport: cleanReport, generatedBy })
  const { evidenceGrade: _grade, ...recordFields } = current.figures[0]!
  const recordBase = { ...recordFields, version: 1 as const }
  const record: FigureAcceptanceRecordV1 = { ...recordBase, recordDigest: recordDigest(recordBase) }
  const caseBase = {
    ...current.case,
    version: 1 as const,
    figures: [{ figureNumber: 1, artifactDigest: record.artifactDigest, recordDigest: record.recordDigest }],
  }
  const fileBase = { version: 1 as const, generatedBy, figures: [record], case: caseBase }
  return { ...fileBase, recordDigest: recordDigest(fileBase) }
}

/** 把两图版本 2 验收文件降为版本 1，覆盖多图兼容链路径。 */
function toV1Acceptance(file: FigureAcceptanceFileV2): FigureAcceptanceFileV1 {
  const figures: FigureAcceptanceRecordV1[] = file.figures.map((record) => {
    const { evidenceGrade: _grade, ...fields } = record
    const recordBase = { ...fields, version: 1 as const }
    return { ...recordBase, recordDigest: recordDigest(recordBase) }
  })
  const caseBase = {
    ...file.case,
    version: 1 as const,
    figures: file.case.figures.map((entry, index) => ({
      ...entry,
      recordDigest: figures[index]!.recordDigest,
    })),
  }
  const fileBase = { version: 1 as const, generatedBy: file.generatedBy, figures, case: caseBase }
  return { ...fileBase, recordDigest: recordDigest(fileBase) }
}

/** 两图验收文件，用于选择与拒绝路径。 */
function multiFigureAcceptance(): FigureAcceptanceFileV2 {
  const generatedBy = { tool: 'verify_patent_figure', version: '1' }
  const first = buildFigureAcceptanceFile({ artifact: artifact(), renderReport: cleanReport, generatedBy })
  const secondArtifact = buildLegacyDrawingArtifact(buildInput({
    figureId: 'fig-2' as FigureId,
    figureNumber: 2,
    inputContent: { ref: 'artifact://figure-input/2', sha256: hex('8'), mediaType: 'application/json' },
    deliveredSvgSha256: hex('3'),
  }))
  const second = buildFigureAcceptanceFile({ artifact: secondArtifact, renderReport: cleanReport, generatedBy })
  const firstRecord = first.figures[0]!
  const secondRecord = second.figures[0]!
  const base = {
    version: 2 as const,
    generatedBy,
    figures: [firstRecord, secondRecord],
    case: {
      ...first.case,
      figures: [
        { figureNumber: 1, artifactDigest: firstRecord.artifactDigest, recordDigest: firstRecord.recordDigest },
        { figureNumber: 2, artifactDigest: secondRecord.artifactDigest, recordDigest: secondRecord.recordDigest },
      ],
      summary: '两图草稿证据链。',
    },
  }
  return { ...base, recordDigest: recordDigest(base) }
}

const cleanReport: RenderCheckReport = {
  widthMm: 120,
  heightMm: 40,
  textCount: 1,
  labelGaps: [],
  strokeWidthMm: [],
  orientationDeg: [],
  findings: [],
}

describe('LegacyDrawingArtifact v1', () => {
  it('constructs a v1 artifact without pdir and with a full artifactRef', () => {
    const value = artifact()
    expect(value.version).toBe(1)
    expect('pdir' in value).toBe(false)
    expect(value.digests.artifactDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(recomputeLegacyArtifactDigest(value)).toBe(value.digests.artifactDigest)
    expect(legacyArtifactRef(value)).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
    expect(legacyArtifactRef(value)).toBe(legacyArtifactRef(artifact()))
  })

  it('changes artifactRef when the chain changes and keeps artifactDigest stable', () => {
    const base = artifact()
    const delivered = buildLegacyDrawingArtifact(buildInput({ deliveredSvgSha256: hex('3') }))
    expect(delivered.digests.artifactDigest).toBe(base.digests.artifactDigest)
    expect(legacyArtifactRef(delivered)).not.toBe(legacyArtifactRef(base))
  })

  it('sorts committed numerals so input order does not change the semantic digest', () => {
    const first = artifact([{ componentId: 'b', numeral: '2' }, { componentId: 'a', numeral: '1' }])
    const second = artifact([{ componentId: 'a', numeral: '1' }, { componentId: 'b', numeral: '2' }])
    expect(first.digests.legacySemanticDigest).toBe(second.digests.legacySemanticDigest)
    const changed = artifact([{ componentId: 'a', numeral: '1' }])
    expect(changed.digests.legacySemanticDigest).not.toBe(first.digests.legacySemanticDigest)
  })

  it('round-trips through JSON and rejects tampered digests or pdir', () => {
    const value = artifact([{ componentId: 'a', numeral: '1' }])
    expect(parseLegacyArtifactJson(JSON.stringify(value))).toEqual(value)
    const tampered = { ...value, digests: { ...value.digests, figureSourceDigest: hex('9') } }
    expect(() => { assertLegacyArtifact(tampered) }).toThrow(/artifactDigest/)
    const withPdir = { ...value, pdir: {} }
    expect(() => { assertLegacyArtifact(withPdir) }).toThrow(/不得包含 pdir/)
    expect(() => { parseLegacyArtifactJson(JSON.stringify({ ...value, version: 2 })) }).toThrow(/只接受 version 1/)
  })

  it('rejects short digest inputs', () => {
    expect(() => {
      buildLegacyDrawingArtifact(buildInput({
        inputContent: { ref: 'x', sha256: 'abc', mediaType: 'application/json' },
      }))
    }).toThrow(/inputContent\.sha256/)
    expect(() => { assertLegacyArtifact({ ...artifact(), inputContent: { ...artifact().inputContent, sha256: 'abc' } }) })
      .toThrow(/inputContent\.sha256/)
  })

  it('rejects malformed artifact JSON and unsupported versions', () => {
    expect(() => parseLegacyArtifactJson('{')).toThrow(/合法 JSON/)
    expect(() => parseLegacyArtifactJson('[]')).toThrow(/JSON 对象/)
    expect(() => parseLegacyArtifactJson(JSON.stringify({ version: 2 }))).toThrow(/只接受 version 1/)
    expect(() => parseLegacyArtifactJson(JSON.stringify({ version: 3 }))).toThrow(/只接受 1/)
  })

  it('derives environmentDigest from engine and distinguishes font files of the same family', () => {
    const engine = (sha256: string, fontFiles = [{ family: 'Noto Sans CJK SC', sha256 }]) => ({
      renderer: 'freecad-techdraw' as const,
      version: '1.1.3',
      environment: { fontFiles, platform: 'darwin' },
    })
    const first = environmentDigest(engine(hex('4')))
    const second = environmentDigest(engine(hex('5')))
    expect(first).not.toBe(second)
    expect(environmentDigest(engine(hex('4')))).toBe(first)
    expect(environmentDigest(engine('', []))).not.toBe(first)
    const reversed = environmentDigest(engine('', [
      { family: 'Arial', sha256: hex('6') },
      { family: 'Noto Sans CJK SC', sha256: hex('4') },
    ]))
    const ordered = environmentDigest(engine('', [
      { family: 'Noto Sans CJK SC', sha256: hex('4') },
      { family: 'Arial', sha256: hex('6') },
    ]))
    expect(reversed).toBe(ordered)
    expect(environmentDigest({ ...engine(hex('4')), flavor: 'cli' })).not.toBe(first)
    expect(environmentDigest({ ...engine(hex('4')), postProcessors: [{ id: 'trim', version: '1' }] })).not.toBe(first)
    const executable = environmentDigest({
      ...engine(hex('4')),
      environment: {
        fontFiles: [{ family: 'Noto Sans CJK SC', sha256: hex('4') }],
        rendererExecutableSha256: hex('7'),
        platform: 'darwin',
      },
    })
    expect(executable).not.toBe(first)
    expect(fontDigestState(engine(hex('4')))).toBe('recorded')
    expect(fontDigestState(engine('', []))).toBe('missing')
    expect(fontDigestState(engine('short'))).toBe('missing')
  })

  it('includes renderer flavor and post-processors in the artifact digests', () => {
    const base = artifact()
    const extended = buildLegacyDrawingArtifact(buildInput({
      engine: {
        renderer: 'freecad-techdraw',
        flavor: 'cli',
        version: '1.1.3',
        postProcessors: [{ id: 'trim', version: '1' }],
        environment: { fontFiles: [], platform: 'darwin' },
      },
    }))
    expect(extended.engine.flavor).toBe('cli')
    expect(extended.digests.environmentDigest).not.toBe(base.digests.environmentDigest)
    expect(extended.digests.artifactDigest).not.toBe(base.digests.artifactDigest)
    expect(recomputeLegacyArtifactDigest(extended)).toBe(extended.digests.artifactDigest)
  })

  it('rejects an environmentDigest that does not match the engine', () => {
    const value = buildLegacyDrawingArtifact(buildInput({
      engine: {
        renderer: 'freecad-techdraw',
        version: '1.1.3',
        environment: { fontFiles: [{ family: 'Noto Sans CJK SC', sha256: hex('4') }], platform: 'darwin' },
      },
    }))
    const tampered = {
      ...value,
      engine: { ...value.engine, environment: { ...value.engine.environment, platform: 'linux' } },
    }
    expect(() => { assertLegacyArtifact(tampered) }).toThrow(/environmentDigest/)
  })
})

describe('figure acceptance file', () => {
  it('records render checks and leaves the rest not_assessed', () => {
    const file = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })
    const record = file.figures[0]!
    expect(record.checks.renderCheck.status).toBe('passed')
    expect(record.checks.annotationCheck.status).toBe('not_assessed')
    expect(record.checks.analysisComparison.status).toBe('not_assessed')
    expect(record.checks.reproducibilityCheck.status).toBe('not_assessed')
    expect(record.checks.evidenceCheck.status).toBe('not_assessed')
    expect(record.manualReview.status).toBe('pending')
    expect(file.case.checks.setConsistency.status).toBe('not_assessed')
    expect(record.artifactRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
    expect(file.recordDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(() => { assertFigureAcceptanceFile(file) }).not.toThrow()
  })

  it('appends a delivery hash to a legacy artifact and changes only its ref', () => {
    const base = artifact()
    const next = appendArtifactChain(base, { docxSha256: hex('9') })
    expect(next.version).toBe(1)
    expect(next.digests.artifactDigest).toBe(base.digests.artifactDigest)
    expect(legacyArtifactRef(next)).not.toBe(legacyArtifactRef(base))
    expect(next.chain.docxSha256).toBe(hex('9'))
    expect(base.chain.docxSha256).toBeUndefined()
  })

  it('builds a parented acceptance version that points at the previous file and record', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const parent = buildFigureAcceptanceFile({ artifact: artifact(), renderReport: cleanReport, generatedBy })
    const delivered = appendArtifactChain(artifact(), { docxSha256: hex('9') })
    const child = buildFigureAcceptanceFile({ artifact: delivered, renderReport: cleanReport, generatedBy, parent })
    expect(child.parentRecordDigest).toBe(parent.recordDigest)
    expect(child.figures[0]!.parentRecordDigest).toBe(parent.figures[0]!.recordDigest)
    expect(child.figures[0]!.artifactRef).toBe(legacyArtifactRef(delivered))
    expect(child.figures[0]!.artifactRef).not.toBe(parent.figures[0]!.artifactRef)
    expect(child.recordDigest).not.toBe(parent.recordDigest)
    expect(parent.parentRecordDigest).toBeUndefined()
    expect(parent.figures[0]!.parentRecordDigest).toBeUndefined()
    expect(() => { assertFigureAcceptanceChain(parent, child) }).not.toThrow()
  })

  it('appends a delivery version while carrying checks and manual review forward', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const parent = buildFigureAcceptanceFile({ artifact: artifact(), renderReport: cleanReport, generatedBy })
    const delivered = appendArtifactChain(artifact(), { rasterSha256: hex('8'), docxSha256: hex('9') })
    const child = appendFigureAcceptanceVersion({ parent, artifact: delivered, generatedBy })
    expect(child.figures[0]!.checks).toEqual(parent.figures[0]!.checks)
    expect(child.figures[0]!.manualReview).toEqual(parent.figures[0]!.manualReview)
    expect(child.figures[0]!.artifactRef).toBe(legacyArtifactRef(delivered))
    expect(() => { assertFigureAcceptanceChain(parent, child) }).not.toThrow()

    const third = appendFigureAcceptanceVersion({
      parent: child,
      artifact: appendArtifactChain(delivered, { pdfSha256: hex('7') }),
      generatedBy,
    })
    expect(third.parentRecordDigest).toBe(child.recordDigest)
    expect(third.figures[0]!.parentRecordDigest).toBe(child.figures[0]!.recordDigest)
    expect(() => { assertFigureAcceptanceChain(child, third) }).not.toThrow()
    expect(parent.parentRecordDigest).toBeUndefined()
    expect(child.parentRecordDigest).toBe(parent.recordDigest)
  })

  it('rejects a case switch, a missing record parent, a foreign parent and a wrong figure', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const parent = buildFigureAcceptanceFile({ artifact: artifact(), renderReport: cleanReport, generatedBy })
    const delivered = appendArtifactChain(artifact(), { docxSha256: hex('9') })
    const child = buildFigureAcceptanceFile({ artifact: delivered, renderReport: cleanReport, generatedBy, parent })

    /** 改写唯一图记录并重算记录、案件图号表与文件摘要。 */
    const rewrite = (patch: Partial<FigureAcceptanceRecordV2>): FigureAcceptanceFileV2 => {
      const recordBase = { ...child.figures[0]!, ...patch }
      const record: FigureAcceptanceRecordV2 = { ...recordBase, recordDigest: recordDigest(recordBase) }
      const caseFigures = [{ ...child.case.figures[0]!, recordDigest: record.recordDigest }]
      const fileBase = { ...child, figures: [record], case: { ...child.case, figures: caseFigures } }
      return { ...fileBase, recordDigest: recordDigest(fileBase) }
    }

    const otherCaseBase = { ...child, case: { ...child.case, caseId: 'case-2' as CaseId } }
    const otherCase = { ...otherCaseBase, recordDigest: recordDigest(otherCaseBase) }
    expect(() => { assertFigureAcceptanceChain(parent, otherCase) }).toThrow(/另一案件/)

    const withoutParent = { ...child.figures[0]! }
    delete withoutParent.parentRecordDigest
    const noParent = rewrite(withoutParent)
    expect(() => { assertFigureAcceptanceChain(parent, noParent) }).not.toThrow()

    expect(() => { assertFigureAcceptanceChain(parent, rewrite({ parentRecordDigest: hex('0') })) })
      .toThrow(/未指向上一版的同一图号/)

    const secondFigure = buildLegacyDrawingArtifact(buildInput({ figureNumber: 2 }))
    const secondParent = buildFigureAcceptanceFile({ artifact: secondFigure, renderReport: cleanReport, generatedBy })
    const wrongFigureBase = {
      ...rewrite({ parentRecordDigest: secondParent.figures[0]!.recordDigest }),
      parentRecordDigest: secondParent.recordDigest,
    }
    const wrongFigure = { ...wrongFigureBase, recordDigest: recordDigest(wrongFigureBase) }
    expect(() => { assertFigureAcceptanceChain(secondParent, wrongFigure) })
      .toThrow(/未指向上一版的同一图号/)
  })

  it('rejects a broken parent link and merges a new figure into the parent file', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const firstArtifact = artifact()
    const parent = buildFigureAcceptanceFile({ artifact: firstArtifact, renderReport: cleanReport, generatedBy })
    const delivered = appendArtifactChain(artifact(), { docxSha256: hex('9') })
    const child = buildFigureAcceptanceFile({ artifact: delivered, renderReport: cleanReport, generatedBy, parent })

    const brokenBase = { ...child, parentRecordDigest: hex('0') }
    const broken = { ...brokenBase, recordDigest: recordDigest(brokenBase) }
    expect(() => { assertFigureAcceptanceChain(parent, broken) }).toThrow(/parentRecordDigest/)

    const otherCase = buildLegacyDrawingArtifact(buildInput({ caseId: 'case-2' as CaseId }))
    expect(() => buildFigureAcceptanceFile({
      artifact: otherCase, renderReport: cleanReport, generatedBy, parent,
    })).toThrow(/属于案件/)

    const secondFigure = buildLegacyDrawingArtifact(buildInput({
      figureId: 'fig-2' as FigureId,
      figureNumber: 2,
    }))
    const secondParent = buildFigureAcceptanceFile({ artifact: secondFigure, renderReport: cleanReport, generatedBy })
    const merged = buildFigureAcceptanceFile({
      artifact: firstArtifact, renderReport: cleanReport, generatedBy, parent: secondParent,
    })
    expect(merged.figures).toHaveLength(2)
    expect(merged.case.figures.map(entry => entry.figureNumber)).toEqual([1, 2])
    expect(merged.figures[0]!.artifactRef).toBe(legacyArtifactRef(firstArtifact))
    expect(merged.figures[1]!.artifactRef).toBe(legacyArtifactRef(secondFigure))
    expect(merged.figures[0]!.parentRecordDigest).toBeUndefined()
    expect(merged.parentRecordDigest).toBe(secondParent.recordDigest)
    expect(() => { assertFigureAcceptanceChain(secondParent, merged) }).not.toThrow()
  })

  it('rejects dropping a parent figure or replacing a figure without a record parent link', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const first = buildFigureAcceptanceFile({ artifact: artifact(), renderReport: cleanReport, generatedBy })
    const secondArtifact = buildLegacyDrawingArtifact(buildInput({
      figureId: 'fig-2' as FigureId,
      figureNumber: 2,
    }))
    const twoFigures = buildFigureAcceptanceFile({
      artifact: secondArtifact, renderReport: cleanReport, generatedBy, parent: first,
    })

    const droppedBase = {
      ...twoFigures,
      figures: [twoFigures.figures[1]!],
      case: {
        ...twoFigures.case,
        figures: twoFigures.case.figures.filter(entry => entry.figureNumber === 2),
      },
    }
    const dropped = { ...droppedBase, recordDigest: recordDigest(droppedBase) }
    expect(() => { assertFigureAcceptanceChain(first, dropped) }).toThrow(/缺少上一版已有图 1/)

    const replacement = buildLegacyDrawingArtifact(buildInput({ deliveredSvgSha256: hex('3') }))
    const orphan = buildFigureAcceptanceFile({
      artifact: replacement, renderReport: cleanReport, generatedBy,
    }).figures[0]!
    const forgedBase = {
      ...twoFigures,
      figures: [orphan, twoFigures.figures[1]!],
      case: {
        ...twoFigures.case,
        figures: [
          { figureNumber: 1, artifactDigest: orphan.artifactDigest, recordDigest: orphan.recordDigest },
          twoFigures.case.figures[1]!,
        ],
      },
    }
    const forged = { ...forgedBase, recordDigest: recordDigest(forgedBase) }
    expect(() => { assertFigureAcceptanceChain(first, forged) }).toThrow(/缺少 parentRecordDigest/)
  })

  it('appends and approves a version 1 acceptance without adding a grade', () => {
    const parent = v1Acceptance()
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const delivered = appendArtifactChain(artifact(), { docxSha256: hex('9') })
    const child = appendFigureAcceptanceVersion({ parent, artifact: delivered, generatedBy })
    expect(child.version).toBe(1)
    expect(child.figures[0]?.version).toBe(1)
    expect(child.figures[0] !== undefined && 'evidenceGrade' in child.figures[0]).toBe(false)
    expect(() => { assertFigureAcceptanceChain(parent, child) }).not.toThrow()
    const approved = applyApprovalReceipt({
      file: child,
      approvalReceiptRef: `figure_review@${hex('a')}`,
      expectedArtifactDigest: delivered.digests.artifactDigest,
    })
    expect(approved.version).toBe(1)
    expect(approved.figures[0]?.version).toBe(1)
    expect(approved.figures[0]?.manualReview.status).toBe('approved')
    expect(() => { assertFigureAcceptanceFile(approved) }).not.toThrow()
    expect(() => { assertFigureAcceptanceChain(child, approved) }).not.toThrow()
  })

  it('carries unrelated figures forward in multi-figure version 1 chains', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const parent = toV1Acceptance(multiFigureAcceptance())
    const delivered = appendArtifactChain(artifact(), { docxSha256: hex('8') })
    const child = appendFigureAcceptanceVersion({ parent, artifact: delivered, generatedBy })
    expect(child.version).toBe(1)
    expect(child.figures).toHaveLength(2)
    expect(child.figures[1]).toBe(parent.figures[1])
    const approved = applyApprovalReceipt({
      file: child,
      figureNumber: 1,
      approvalReceiptRef: `figure_review@${hex('b')}`,
    })
    expect(approved.version).toBe(1)
    expect(approved.figures[1]).toBe(child.figures[1])
    expect(() => { assertFigureAcceptanceChain(child, approved) }).not.toThrow()
  })

  it('maps blocking findings to failed and keeps advisory findings out of the status', () => {
    const failed = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: { ...cleanReport, findings: [{ check: 'text-crossed-by-line', message: '标号被线条贯穿' }] },
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })
    expect(failed.figures[0]!.checks.renderCheck.status).toBe('failed')
    expect(failed.figures[0]!.checks.renderCheck.findings[0]!.severity).toBe('blocking')

    const advisory = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: { ...cleanReport, findings: [{ check: 'sheet-underfill', message: '版面偏空', advisory: true }] },
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })
    expect(advisory.figures[0]!.checks.renderCheck.status).toBe('passed')
  })

  it('maps not-measured facts to not_assessed without turning them into blocking findings', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const unmeasuredFinding = { check: 'not-measured' as const, message: '文档含 `<style>` 样式表，CSS 类规则决定的外观未量测' }

    const unmeasured = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: { ...cleanReport, findings: [unmeasuredFinding] },
      generatedBy,
    })
    const check = unmeasured.figures[0]!.checks.renderCheck
    expect(check.status).toBe('not_assessed')
    expect(check.findings).toEqual([])
    expect(check.assessmentIssues).toEqual([{ code: 'not-measured', check: 'not-measured', message: unmeasuredFinding.message }])
    expect(check.summary).toContain('未量测')

    const mixed = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: {
        ...cleanReport,
        findings: [
          unmeasuredFinding,
          { check: 'text-crossed-by-line', message: '标号被线条贯穿' },
          { check: 'sheet-underfill', message: '版面偏空', advisory: true },
        ],
      },
      generatedBy,
    })
    const mixedCheck = mixed.figures[0]!.checks.renderCheck
    expect(mixedCheck.status).toBe('failed')
    expect(mixedCheck.findings.map(finding => finding.severity)).toEqual(['blocking', 'advisory'])
    expect(mixedCheck.summary).toContain('阻断级')
    expect(mixedCheck.summary).toContain('未量测')
  })

  it('maps paper-gap findings by layout: main-sheet blocks, abstract advises', () => {
    const gaps = [{ text: '1', sourceMm: 0.5, pageScale: 1, paperMm: 0.5 }]
    const generatedBy = { tool: 'assemble_patent_figures', version: '1' }

    const main = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      paperGapCheck: judgePaperLabelGaps(gaps, 'main-sheet', 0.8)!,
      generatedBy,
    })
    expect(main.figures[0]!.checks.annotationCheck.status).toBe('failed')
    expect(main.figures[0]!.checks.annotationCheck.findings[0]!.severity).toBe('blocking')
    expect(main.figures[0]!.checks.annotationCheck.summary).toContain('主附图')

    const abstract = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      paperGapCheck: judgePaperLabelGaps(gaps, 'abstract-figure', 0.8)!,
      generatedBy,
    })
    expect(abstract.figures[0]!.checks.annotationCheck.status).toBe('not_assessed')
    expect(abstract.figures[0]!.checks.annotationCheck.findings[0]!.severity).toBe('advisory')
    expect(abstract.figures[0]!.checks.annotationCheck.summary).toContain('摘要附图')

    const unmeasured = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      paperGapCheck: judgePaperLabelGaps([], 'main-sheet', 0.8)!,
      generatedBy,
    })
    expect(unmeasured.figures[0]!.checks.annotationCheck.status).toBe('not_assessed')
    expect(unmeasured.figures[0]!.checks.annotationCheck.findings).toEqual([])
    expect(unmeasured.figures[0]!.checks.annotationCheck.summary).toContain('没有可判定')

    const passing = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      paperGapCheck: judgePaperLabelGaps(
        [{ text: '1', sourceMm: 1, pageScale: 1, paperMm: 1 }],
        'main-sheet',
        0.8,
      )!,
      generatedBy,
    })
    expect(passing.figures[0]!.checks.annotationCheck.findings).toEqual([])
    expect(passing.figures[0]!.checks.annotationCheck.summary).toContain('达到下限')
  })

  it('keeps reproducibility not_assessed and names missing font digests', () => {
    const file = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })
    const check = file.figures[0]!.checks.reproducibilityCheck
    expect(check.status).toBe('not_assessed')
    expect(check.summary).toMatch(/实际字体文件摘要/)
    expect(check.findings).toEqual([])
  })

  it('records a full font environment and still leaves reproducibility not_assessed', () => {
    const value = buildLegacyDrawingArtifact(buildInput({
      engine: {
        renderer: 'freecad-techdraw',
        version: '1.1.3',
        environment: { fontFiles: [{ family: 'Noto Sans CJK SC', sha256: hex('4') }], platform: 'darwin' },
      },
    }))
    const file = buildFigureAcceptanceFile({
      artifact: value,
      renderReport: cleanReport,
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })
    const check = file.figures[0]!.checks.reproducibilityCheck
    expect(check.status).toBe('not_assessed')
    expect(check.summary).toMatch(/已记录实际字体文件/)
  })

  it('rejects a tampered recordDigest or a short artifactRef', () => {
    const file = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })
    expect(() => { assertFigureAcceptanceFile({ ...file, recordDigest: hex('0') }) }).toThrow(/recordDigest/)
    const shortRecordBase = {
      ...file.figures[0]!,
      artifactRef: `drawing_artifact@${'a'.repeat(12)}`,
    }
    const shortRecord = { ...shortRecordBase, recordDigest: recordDigest(shortRecordBase) }
    const shortFileBase = { ...file, figures: [shortRecord] }
    const shortFile = { ...shortFileBase, recordDigest: recordDigest(shortFileBase) }
    expect(() => { assertFigureAcceptanceFile(shortFile) }).toThrow(/64 位/)
    expect(() => { parseFigureAcceptanceJson(JSON.stringify({ version: 3 })) }).toThrow(/只接受 1 或 2/)
  })

  it('applies a receipt to the selected figure of a multi-figure file', () => {
    const file = multiFigureAcceptance()
    const ref = `figure_review@${hex('a')}`
    const next = applyApprovalReceipt({ file, figureNumber: 2, approvalReceiptRef: ref, note: '复核通过' })
    expect(next.figures[1]!.manualReview).toEqual({ status: 'approved', approvalReceiptRef: ref, note: '复核通过' })
    expect(next.figures[0]).toBe(file.figures[0])
    expect(next.case.figures[1]!.recordDigest).toBe(next.figures[1]!.recordDigest)
    expect(next.parentRecordDigest).toBe(file.recordDigest)
    expect(next.figures[1]!.parentRecordDigest).toBe(file.figures[1]!.recordDigest)
    expect(() => { assertFigureAcceptanceFile(next) }).not.toThrow()
    expect(() => { assertFigureAcceptanceChain(file, next) }).not.toThrow()
  })

  it('requires a figure number for a multi-figure file', () => {
    expect(() => applyApprovalReceipt({
      file: multiFigureAcceptance(),
      approvalReceiptRef: `figure_review@${hex('a')}`,
    })).toThrow(/必须给出 figure_number/)
  })

  it('rejects an unknown figure number and a case entry without a matching record', () => {
    const ref = `figure_review@${hex('a')}`
    expect(() => applyApprovalReceipt({ file: multiFigureAcceptance(), figureNumber: 3, approvalReceiptRef: ref }))
      .toThrow(/没有图 3/)
    const file = multiFigureAcceptance()
    const brokenCase = {
      ...file.case,
      figures: file.case.figures.map((entry, index) => index === 1 ? { ...entry, recordDigest: hex('9') } : entry),
    }
    const broken = { ...file, case: brokenCase }
    expect(() => applyApprovalReceipt({
      file: { ...broken, recordDigest: recordDigest(broken) },
      figureNumber: 2,
      approvalReceiptRef: ref,
    })).toThrow(/没有图 2/)
  })

  it('rejects a single-figure file whose record is not registered in the case table', () => {
    const file = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })
    const broken = {
      ...file,
      case: {
        ...file.case,
        figures: [{ ...file.case.figures[0]!, recordDigest: hex('9') }],
      },
    }
    expect(() => applyApprovalReceipt({
      file: { ...broken, recordDigest: recordDigest(broken) },
      approvalReceiptRef: `figure_review@${hex('a')}`,
    })).toThrow(/未登记到案件图号表/)
  })

  it('writes canonical JSON ending with one newline and reads it back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-acceptance-'))
    try {
      const path = join(dir, 'figure-acceptance.json')
      const file = buildFigureAcceptanceFile({
        artifact: artifact(),
        renderReport: cleanReport,
        generatedBy: { tool: 'verify_patent_figure', version: '1' },
      })
      await writeFigureAcceptanceFile(path, file)
      const text = readFileSync(path, 'utf8')
      expect(text.endsWith('\n')).toBe(true)
      expect(parseFigureAcceptanceJson(text)).toEqual(file)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('rejects an approval whose expected artifact digest does not match', () => {
    expect(() => applyApprovalReceipt({
      file: multiFigureAcceptance(),
      figureNumber: 1,
      approvalReceiptRef: `figure_review@${hex('a')}`,
      expectedArtifactDigest: hex('9'),
    })).toThrow(/artifactDigest/)
  })

  it('applies an approval without a note', () => {
    const next = applyApprovalReceipt({
      file: multiFigureAcceptance(),
      figureNumber: 1,
      approvalReceiptRef: `figure_review@${hex('a')}`,
    })
    expect(next.figures[0]!.manualReview).toEqual({
      status: 'approved',
      approvalReceiptRef: `figure_review@${hex('a')}`,
    })
  })

  it('carries unrelated figures forward when appending a version', () => {
    const parent = multiFigureAcceptance()
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const child = appendFigureAcceptanceVersion({
      parent,
      artifact: appendArtifactChain(artifact(), { docxSha256: hex('9') }),
      generatedBy,
    })
    expect(child.figures).toHaveLength(2)
    expect(child.figures[1]).toBe(parent.figures[1])
    expect(child.case.figures[1]).toEqual(parent.case.figures[1])
  })

  it('applies an approval to a single-figure file', () => {
    const file = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })
    const next = applyApprovalReceipt({
      file,
      approvalReceiptRef: `figure_review@${hex('a')}`,
    })
    expect(next.figures[0]!.manualReview.status).toBe('approved')
    expect(next.case.figures[0]!.recordDigest).toBe(next.figures[0]!.recordDigest)
  })

  it('records only the form reports it is given', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const deliveryReview = {
      status: 'passed' as const,
      findings: [],
      assessmentIssues: [],
      summary: '交付复核无阻断项。',
    }
    const withOne = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      generatedBy,
      formChecks: { deliveryReview },
    })
    expect(withOne.figures[0]?.checks.deliveryReview).toEqual(deliveryReview)
    expect(withOne.figures[0]?.checks.compliance).toBeUndefined()
    const withNone = buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      generatedBy,
      formChecks: {},
    })
    expect(withNone.figures[0]?.checks.deliveryReview).toBeUndefined()
    expect(withNone.figures[0]?.checks.compliance).toBeUndefined()
  })

  it('rejects a version 1 parent and a parent pointing at a missing record', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    expect(() => buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      generatedBy,
      parent: v1Acceptance(),
    })).toThrow(/版本 1/)

    const parent = buildFigureAcceptanceFile({ artifact: artifact(), renderReport: cleanReport, generatedBy })
    const brokenBase = {
      ...parent,
      case: {
        ...parent.case,
        figures: parent.case.figures.map(entry => ({ ...entry, recordDigest: hex('9') })),
      },
    }
    const broken = { ...brokenBase, recordDigest: recordDigest(brokenBase) }
    expect(() => buildFigureAcceptanceFile({
      artifact: appendArtifactChain(artifact(), { docxSha256: hex('9') }),
      renderReport: cleanReport,
      generatedBy,
      parent: broken,
    })).toThrow(/缺少图 1 的记录/)
  })

  it('rejects appending when the parent case table lacks the figure record', () => {
    const file = multiFigureAcceptance()
    const brokenCase = {
      ...file.case,
      figures: file.case.figures.map((entry, index) =>
        index === 0 ? { ...entry, recordDigest: hex('9') } : entry),
    }
    const brokenBase = { ...file, case: brokenCase }
    const broken = { ...brokenBase, recordDigest: recordDigest(brokenBase) }
    expect(() => appendFigureAcceptanceVersion({
      parent: broken,
      artifact: appendArtifactChain(artifact(), { docxSha256: hex('9') }),
      generatedBy: { tool: 'verify_patent_figure', version: '1' },
    })).toThrow(/没有图 1 的记录/)
  })

  it('replaces one figure record while carrying the others and adding a new figure', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const parent = multiFigureAcceptance()
    const child = buildFigureAcceptanceFile({
      artifact: appendArtifactChain(artifact(), { docxSha256: hex('9') }),
      renderReport: cleanReport,
      generatedBy,
      parent,
    })
    expect(child.figures).toHaveLength(2)
    expect(child.figures[1]).toBe(parent.figures[1])
    expect(child.case.figures[0]!.recordDigest).toBe(child.figures[0]!.recordDigest)

    const third = buildLegacyDrawingArtifact(buildInput({
      figureId: 'fig-3' as FigureId,
      figureNumber: 3,
    }))
    const added = buildFigureAcceptanceFile({
      artifact: third,
      renderReport: cleanReport,
      generatedBy,
      parent: child,
    })
    expect(added.case.figures.map(entry => entry.figureNumber)).toEqual([1, 2, 3])
  })

  it('sorts carried records whose digests are absent from the case table', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const first = buildFigureAcceptanceFile({ artifact: artifact(), renderReport: cleanReport, generatedBy })
    const extra = (figureNumber: number) => buildLegacyDrawingArtifact(buildInput({
      figureId: `fig-${String(figureNumber)}` as FigureId,
      figureNumber,
      inputContent: {
        ref: `artifact://figure-input/${String(figureNumber)}`,
        sha256: hex(String(figureNumber)),
        mediaType: 'application/json',
      },
      deliveredSvgSha256: hex(String(figureNumber)),
    }))
    const second = buildFigureAcceptanceFile({ artifact: extra(2), renderReport: cleanReport, generatedBy })
    const third = buildFigureAcceptanceFile({ artifact: extra(3), renderReport: cleanReport, generatedBy })
    const orphanBase = {
      ...first,
      figures: [first.figures[0]!, second.figures[0]!, third.figures[0]!],
      case: {
        ...first.case,
        figures: [
          ...first.case.figures,
          ...second.case.figures,
          ...third.case.figures,
        ],
      },
    }
    const orphanParent = { ...orphanBase, recordDigest: recordDigest(orphanBase) }
    const child = buildFigureAcceptanceFile({
      artifact: extra(4),
      renderReport: cleanReport,
      generatedBy,
      parent: orphanParent,
    })
    expect(child.figures).toHaveLength(4)
    expect(child.case.figures.map(entry => entry.figureNumber)).toEqual([1, 2, 3, 4])
  })

  it('sorts orphan parent records before rejecting the inconsistent case table', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const parent = multiFigureAcceptance()
    const orphanBase = {
      ...parent,
      case: { ...parent.case, figures: [] },
    }
    const orphan = { ...orphanBase, recordDigest: recordDigest(orphanBase) }
    expect(() => buildFigureAcceptanceFile({
      artifact: artifact(),
      renderReport: cleanReport,
      generatedBy,
      parent: orphan,
    })).toThrow(/case.figures 与 figures 数量不一致/)
  })

  it('rejects a draft evidence grade on a v2 PDIR artifact', () => {
    const generatedBy = { tool: 'verify_patent_figure', version: '1' }
    const legacy = buildFigureAcceptanceFile({ artifact: artifact(), renderReport: cleanReport, generatedBy })
    const pdir = {
      document: {
        version: 1 as const,
        caseId: 'case-1' as CaseId,
        applicationType: 'invention' as const,
        components: [],
        relations: [],
        sources: [],
      },
      figures: [{
        id: 'fig-1' as FigureId,
        number: 1,
        typeId: 'dot.raw',
        views: [],
        components: [],
        relations: [],
        payload: { version: 1 as const, dot: 'digraph {}' },
        annotations: [],
        constraints: [],
        issues: [],
      }],
    }
    const v2 = buildDrawingArtifactV2({
      pdir,
      figureId: 'fig-1' as FigureId,
      styleRef: { id: 'cnipa', version: 1, digest: hex('c'), chain: [], overrides: [] },
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      configDigest: hex('e'),
      ruleVersion: '1',
      chain: { checkedSvgSha256: hex('1'), deliveredSvgSha256: hex('2') },
    })
    expect(() => buildFigureAcceptanceFile({
      artifact: v2,
      checks: legacy.figures[0]!.checks,
      generatedBy,
      evidenceGrade: 'draft',
    })).toThrow(/draft 证据等级只用于 legacy v1/)
  })

})
