import { describe, expect, it } from 'vitest'
import {
  FigureArtifactError,
  isDrawingArtifactV2,
  isLegacyDrawingArtifact,
  readDrawingArtifactVersion,
} from '../src/figure/artifact.ts'
import type {
  DrawingArtifact,
  LegacyDrawingArtifact,
  VersionedDrawingArtifact,
} from '../src/figure/artifact.ts'
import {
  assertFigureAcceptanceChain,
  assertFigureAcceptanceFile,
  FigureAcceptanceError,
  figureAcceptanceEvidenceGrade,
  evidenceDigest,
  parseFigureAcceptanceJson,
  readFigureAcceptanceVersion,
} from '../src/figure/acceptance.ts'
import type {
  FigureAcceptanceFile,
  FigureAcceptanceFileV1,
  FigureAcceptanceFileV2,
  FigureAcceptanceRecord,
  FigureAcceptanceRecordV1,
  FigureAcceptanceRecordV2,
  FigureChecks,
} from '../src/figure/acceptance.ts'
import { recordDigest } from '../src/figure/digest.ts'
import { aggregateFigureStatus, isNotMeasuredOnlyReport } from '../src/figure/status.ts'
import type { FigureCheckReport } from '../src/figure/status.ts'
import { FigureCapabilityError } from '../src/figure/verification.ts'
import type {
  AcceptanceArtifactReader,
  FigureCapabilityProviders,
} from '../src/figure/verification.ts'
import type { CaseId, FigureId, PdirSemantic } from '../src/figure/pdir.ts'

/** 版本分派与三项能力 seam 的类型级可用性。 */

describe('figure acceptance shape', () => {
  const versioned = (value: Record<string, unknown>): string => JSON.stringify({ version: 1, ...value })

  it('rejects missing or non-array containers without throwing TypeError', () => {
    expect(() => parseFigureAcceptanceJson(versioned({}))).toThrow(/figures 必须是数组/)
    expect(() => parseFigureAcceptanceJson(versioned({ figures: {} }))).toThrow(/figures 必须是数组/)
    expect(() => parseFigureAcceptanceJson(versioned({ figures: [] }))).toThrow(/case 必须是对象/)
    expect(() => parseFigureAcceptanceJson(versioned({ figures: [], case: {} })))
      .toThrow(/case.figures 必须是数组/)
  })

  it('rejects non-object figure records and missing identity fields', () => {
    expect(() => parseFigureAcceptanceJson(versioned({ figures: [1], case: { figures: [] } })))
      .toThrow(/figures\[0\] 必须是对象/)
    expect(() => parseFigureAcceptanceJson(versioned({ figures: [{}], case: { figures: [] } })))
      .toThrow(/artifactRef 与 recordDigest/)
    expect(() => parseFigureAcceptanceJson(versioned({ figures: [], case: { figures: [{}] } })))
      .toThrow(/figureNumber 与 recordDigest/)
  })
})

const sourceRef = { ref: 'artifact://x', sha256: 'a'.repeat(64), mediaType: 'application/json' } as const

const valueUnassessed: FigureChecks['renderCheck'] = {
  status: 'not_assessed',
  findings: [],
  assessmentIssues: [],
  summary: '未评估',
}

const checks: FigureChecks = {
  renderCheck: valueUnassessed,
  annotationCheck: valueUnassessed,
  analysisComparison: valueUnassessed,
  reproducibilityCheck: valueUnassessed,
  evidenceCheck: { ...valueUnassessed, objects: [] },
}

const legacy: LegacyDrawingArtifact = {
  version: 1,
  caseId: 'case-1' as CaseId,
  figureId: 'fig-1' as FigureId,
  figureNumber: 1,
  inputContent: sourceRef,
  supportingEvidence: [],
  typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
  styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
  engine: { renderer: 'freecad-techdraw', version: '1.1.3', environment: { fontFiles: [], platform: 'darwin' } },
  digests: {
    figureSourceDigest: 'd'.repeat(64),
    configDigest: 'e'.repeat(64),
    environmentDigest: 'f'.repeat(64),
    artifactDigest: '0'.repeat(64),
    ruleVersion: '1',
    legacySemanticDigest: '1'.repeat(64),
  },
  chain: { checkedSvgSha256: '2'.repeat(64), deliveredSvgSha256: '3'.repeat(64) },
}

const pdir: PdirSemantic = {
  document: {
    version: 1,
    caseId: 'case-1' as CaseId,
    applicationType: 'invention',
    components: [],
    relations: [],
    sources: [],
  },
  figures: [],
}

const v2: DrawingArtifact = {
  ...legacy,
  version: 2,
  pdir,
  geometryContent: sourceRef,
  digests: {
    caseSourceDigest: '4'.repeat(64),
    caseSemanticDigest: '5'.repeat(64),
    figureSourceDigest: 'd'.repeat(64),
    configDigest: 'e'.repeat(64),
    environmentDigest: 'f'.repeat(64),
    artifactDigest: '0'.repeat(64),
    ruleVersion: '1',
  },
}

const record: FigureAcceptanceRecord = {
  version: 1,
  scope: 'figure',
  recordDigest: '6'.repeat(64),
  generatedBy: { tool: 'verify_patent_figure', version: '0.2.3' },
  artifactRef: `drawing_artifact@${'7'.repeat(64)}`,
  artifactDigest: '0'.repeat(64),
  checks,
  manualReview: { status: 'pending' },
}

const acceptance: FigureAcceptanceFile = {
  version: 1,
  recordDigest: '8'.repeat(64),
  generatedBy: { tool: 'verify_patent_figure', version: '0.2.3' },
  figures: [record],
  case: {
    version: 1,
    scope: 'case',
    caseId: 'case-1' as CaseId,
    figures: [{ figureNumber: 1, artifactDigest: '0'.repeat(64), recordDigest: record.recordDigest }],
    checks: { setConsistency: valueUnassessed, claimReferenceCheck: valueUnassessed, claimRelationCheck: valueUnassessed },
    summary: '草稿',
  },
}

describe('artifact version dispatch', () => {
  it('accepts published versions and narrows by version', () => {
    expect(readDrawingArtifactVersion(legacy)).toBe(1)
    expect(readDrawingArtifactVersion(v2)).toBe(2)
    expect(isLegacyDrawingArtifact(legacy)).toBe(true)
    expect(isDrawingArtifactV2(v2)).toBe(true)
    const versioned: VersionedDrawingArtifact = v2
    expect(isDrawingArtifactV2(versioned)).toBe(true)
  })

  it('rejects unknown versions instead of guessing', () => {
    for (const value of [{ version: 3 }, { version: '2' }, {}]) {
      expect(() => readDrawingArtifactVersion(value)).toThrow(FigureArtifactError)
      expect(() => readDrawingArtifactVersion(value)).toThrow(/不支持的附图 artifact 版本/)
    }
  })
})

describe('acceptance version dispatch', () => {
  it('accepts version 1 and 2 and rejects unknown versions', () => {
    expect(readFigureAcceptanceVersion(acceptance)).toBe(1)
    expect(readFigureAcceptanceVersion({ version: 2 })).toBe(2)
    expect(() => readFigureAcceptanceVersion({ version: 3 })).toThrow(FigureAcceptanceError)
  })

  it('routes v2 grades and keeps v1 ungraded without defaulting to basic', () => {
    expect(figureAcceptanceEvidenceGrade({ ...record, version: 2, evidenceGrade: 'basic' })).toBe('basic')
    expect(figureAcceptanceEvidenceGrade({ ...record, version: 2, evidenceGrade: 'pdir' })).toBe('pdir')
    expect(figureAcceptanceEvidenceGrade(record)).toBeUndefined()
  })
})

describe('capability seam', () => {
  it('three providers satisfy the injected bundle', async () => {
    const artifacts: AcceptanceArtifactReader = {
      async read() {
        return {
          acceptanceRef: `figure_acceptance@${'9'.repeat(64)}`,
          acceptance,
          record,
          artifactRef: record.artifactRef,
          artifact: legacy,
        }
      },
    }
    const providers: FigureCapabilityProviders = {
      artifacts,
      verification: {
        async verify(request) {
          expect(request.record).toBe(record)
          return { checks, consistent: true, issues: [] }
        },
      },
      approvals: {
        async verify() {
          return { receiptRef: `figure_review@${'9'.repeat(64)}`, issuer: 'host', decision: 'approved' }
        },
      },
    }
    const read = await providers.artifacts.read({ caseDir: '/tmp/case', acceptanceRef: record.artifactRef })
    const result = await providers.verification.verify({ caseDir: '/tmp/case', artifact: read.artifact, record: read.record })
    expect(result.consistent).toBe(true)
    await expect(providers.approvals.verify({
      caseDir: '/tmp/case',
      receiptRef: `figure_review@${'9'.repeat(64)}`,
      caseId: 'case-1' as CaseId,
      expected: { scope: 'figure-semantic', semanticDigest: 'a'.repeat(64) },
    })).resolves.toMatchObject({ decision: 'approved' })
  })

  it('exposes a stable error code for setup_required', () => {
    const error = new FigureCapabilityError('provider-unavailable', '缺少 FigureVerification')
    expect(error.code).toBe('provider-unavailable')
  })
})

describe('figure acceptance validation', () => {
  const recordBase = {
    version: 1 as const,
    scope: 'figure' as const,
    generatedBy: { tool: 'fixture', version: '1' },
    artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
    artifactDigest: 'b'.repeat(64),
    checks,
    manualReview: { status: 'pending' as const },
  }

  function acceptanceFixture(): FigureAcceptanceFileV1 {
    const record: FigureAcceptanceRecordV1 = { ...recordBase, recordDigest: recordDigest(recordBase) }
    const caseBase = {
      version: 1 as const,
      scope: 'case' as const,
      caseId: 'case-1' as CaseId,
      figures: [{ figureNumber: 1, artifactDigest: record.artifactDigest, recordDigest: record.recordDigest }],
      checks: {
        setConsistency: valueUnassessed,
        claimReferenceCheck: valueUnassessed,
        claimRelationCheck: valueUnassessed,
      },
      summary: '验收汇总',
    }
    const fileBase = {
      version: 1 as const,
      generatedBy: record.generatedBy,
      figures: [record],
      case: caseBase,
    }
    return { ...fileBase, recordDigest: recordDigest(fileBase) }
  }

  it('accepts a complete file and rejects a mismatched figure digest', () => {
    const file = acceptanceFixture()
    expect(() => { assertFigureAcceptanceFile(file) }).not.toThrow()
    const badRecord = { ...file.figures[0]!, recordDigest: '0'.repeat(64) }
    const badBase = { ...file, figures: [badRecord] }
    expect(() => { assertFigureAcceptanceFile({ ...badBase, recordDigest: recordDigest(badBase) }) })
      .toThrow(/recordDigest 与内容不符/)
  })

  it('rejects case.figures that do not match figure records one-to-one', () => {
    const file = acceptanceFixture()
    const rewrite = (caseFigures: FigureAcceptanceFile['case']['figures']) => {
      const base = { ...file, case: { ...file.case, figures: caseFigures } }
      return { ...base, recordDigest: recordDigest(base) }
    }
    expect(() => { assertFigureAcceptanceFile(rewrite([
      { ...file.case.figures[0]!, artifactDigest: 'c'.repeat(64) },
    ])) }).toThrow(/artifactDigest 与验收记录不一致/)
    expect(() => { assertFigureAcceptanceFile(rewrite([
      { ...file.case.figures[0]!, recordDigest: 'd'.repeat(64) },
    ])) }).toThrow(/不存在的验收记录/)
    expect(() => { assertFigureAcceptanceFile(rewrite([
      file.case.figures[0]!,
      { ...file.case.figures[0]!, figureNumber: 2 },
    ])) }).toThrow(/数量不一致/)
    expect(() => { assertFigureAcceptanceFile(rewrite([
      file.case.figures[0]!,
      { ...file.case.figures[0]!, recordDigest: 'e'.repeat(64) },
    ])) }).toThrow(/数量不一致/)
    const secondBase = { ...recordBase, artifactDigest: 'c'.repeat(64) }
    const second: FigureAcceptanceRecordV1 = { ...secondBase, recordDigest: recordDigest(secondBase) }
    const duplicateBase = {
      ...file,
      figures: [file.figures[0]!, second],
      case: {
        ...file.case,
        figures: [
          file.case.figures[0]!,
          { figureNumber: 1, artifactDigest: second.artifactDigest, recordDigest: second.recordDigest },
        ],
      },
    }
    expect(() => { assertFigureAcceptanceFile({ ...duplicateBase, recordDigest: recordDigest(duplicateBase) }) })
      .toThrow(/figureNumber 重复/)
  })

  it('accepts delivery and compliance reports and includes them in the record digest', () => {
    const withForm: FigureChecks = {
      ...checks,
      deliveryReview: {
        status: 'failed',
        findings: [{ check: 'figure-photo', severity: 'blocking', message: '图面含位图' }],
        assessmentIssues: [],
        summary: '交付复核有 1 条阻断项。',
      },
      compliance: valueUnassessed,
    }
    const base = { ...recordBase, checks: withForm }
    const record: FigureAcceptanceRecordV1 = { ...base, recordDigest: recordDigest(base) }
    const baseFile = acceptanceFixture()
    const nextCase = {
      ...baseFile.case,
      figures: [{ figureNumber: 1, artifactDigest: record.artifactDigest, recordDigest: record.recordDigest }],
    }
    const fileBase = {
      version: 1 as const,
      generatedBy: record.generatedBy,
      figures: [record],
      case: nextCase,
    }
    expect(() => { assertFigureAcceptanceFile({ ...fileBase, recordDigest: recordDigest(fileBase) }) }).not.toThrow()
    expect(record.recordDigest).not.toBe(baseFile.figures[0]?.recordDigest)
  })

  it('rejects non-object containers at the exported assert', () => {
    expect(() => { assertFigureAcceptanceFile(null as never) }).toThrow(/必须是 JSON 对象/)
    expect(() => parseFigureAcceptanceJson('[]')).toThrow(/必须是 JSON 对象/)
    expect(() => parseFigureAcceptanceJson('{')).toThrow(/不是合法 JSON/)
    expect(() => parseFigureAcceptanceJson(JSON.stringify({ version: 3, figures: [], case: { figures: [] } })))
      .toThrow(/只接受 1 或 2/)
    expect(() => parseFigureAcceptanceJson(JSON.stringify({ version: 1, figures: [], case: { figures: [1] } })))
      .toThrow(/case.figures\[0\] 必须是对象/)
  })

  it('validates v2 versions and evidence grades explicitly', () => {
    const v2RecordBase = {
      ...recordBase,
      version: 2 as const,
      evidenceGrade: 'basic' as const,
    }
    const v2Record: FigureAcceptanceRecordV2 = { ...v2RecordBase, recordDigest: recordDigest(v2RecordBase) }
    const caseBase = {
      ...acceptanceFixture().case,
      version: 2 as const,
      figures: [{ figureNumber: 1, artifactDigest: v2Record.artifactDigest, recordDigest: v2Record.recordDigest }],
    }
    const fileBase = {
      version: 2 as const,
      generatedBy: v2Record.generatedBy,
      figures: [v2Record],
      case: caseBase,
    }
    const file: FigureAcceptanceFileV2 = { ...fileBase, recordDigest: recordDigest(fileBase) }
    expect(() => { assertFigureAcceptanceFile(file) }).not.toThrow()

    const criteriaRecordBase = {
      ...v2Record,
      reviewCriteria: {
        render: { textClearanceMm: 0, minFontMm: 1 },
        delivery: { office: 'pct' as const, patentType: 'utility_model' as const },
      },
    }
    const criteriaRecord: FigureAcceptanceRecordV2 = {
      ...criteriaRecordBase,
      recordDigest: recordDigest(criteriaRecordBase),
    }
    const withCriteriaBase = {
      ...file,
      figures: [criteriaRecord],
      case: {
        ...file.case,
        figures: [{ figureNumber: 1, artifactDigest: criteriaRecord.artifactDigest, recordDigest: criteriaRecord.recordDigest }],
      },
    }
    expect(() => {
      assertFigureAcceptanceFile({ ...withCriteriaBase, recordDigest: recordDigest(withCriteriaBase) })
    }).not.toThrow()

    for (const [criteria, message] of [
      ['x', /reviewCriteria 必须是对象/],
      [{ render: 'x' }, /reviewCriteria\.render 必须是对象/],
      [{ render: { textClearanceMm: 'x' } }, /textClearanceMm 必须是非负有限数字/],
      [{ render: { textClearanceMm: Number.NaN } }, /textClearanceMm 必须是非负有限数字/],
      [{ render: { textClearanceMm: -1 } }, /textClearanceMm 必须是非负有限数字/],
      [{ render: { minFontMm: 'x' } }, /minFontMm 必须是正有限数字/],
      [{ render: { minFontMm: Number.NaN } }, /minFontMm 必须是正有限数字/],
      [{ render: { minFontMm: 0 } }, /minFontMm 必须是正有限数字/],
      [{ render: { labelGapMm: 'x' } }, /labelGapMm 必须是正有限数字/],
      [{ render: { labelGapMm: 0 } }, /labelGapMm 必须是正有限数字/],
      [{ render: { labelGapToleranceMm: 'x' } }, /labelGapToleranceMm 必须是非负有限数字/],
      [{ render: { labelGapToleranceMm: -1 } }, /labelGapToleranceMm 必须是非负有限数字/],
      [{ delivery: 'x' }, /reviewCriteria\.delivery 必须是对象/],
      [{ delivery: { office: 'epo' } }, /delivery\.office 非法/],
      [{ delivery: { patentType: 'design' } }, /delivery\.patentType 非法/],
    ] as const) {
      const invalidBase = {
        ...file,
        figures: [{ ...v2Record, reviewCriteria: criteria }],
      }
      expect(() => { assertFigureAcceptanceFile(invalidBase as never) }).toThrow(message)
    }
    const pdirBase = { ...v2RecordBase, evidenceGrade: 'pdir' as const }
    expect(recordDigest(pdirBase)).not.toBe(v2Record.recordDigest)

    const badCase = { ...file, case: { ...file.case, version: 1 as const } }
    const badCaseBase = { ...badCase, recordDigest: recordDigest(badCase) }
    expect(() => { assertFigureAcceptanceFile(badCaseBase as never) }).toThrow(/case.version 1 不一致/)

    const oldRecord = { ...v2Record, version: 1 as const }
    const oldRecordBase = { ...file, figures: [oldRecord] }
    expect(() => { assertFigureAcceptanceFile({ ...oldRecordBase, recordDigest: recordDigest(oldRecordBase) } as never) })
      .toThrow(/figures\[0\]\.version 必须是 2/)

    const { evidenceGrade: _grade, ...withoutGrade } = v2Record
    const gradedRecord = { ...withoutGrade }
    const gradedBase = { ...file, figures: [gradedRecord] }
    expect(() => { assertFigureAcceptanceFile({ ...gradedBase, recordDigest: recordDigest(gradedBase) } as never) })
      .toThrow(/evidenceGrade 必须是 pdir、basic 或 draft/)

    const badV1Case = { ...acceptanceFixture(), case: { ...acceptanceFixture().case, version: 2 as const } }
    expect(() => { assertFigureAcceptanceFile({ ...badV1Case, recordDigest: recordDigest(badV1Case) } as never) })
      .toThrow(/version 1 与 case.version 2 不一致/)

    const badV1RecordBase = { ...acceptanceFixture(), figures: [{ ...record, version: 2 as const }] }
    expect(() => { assertFigureAcceptanceFile({ ...badV1RecordBase, recordDigest: recordDigest(badV1RecordBase) } as never) })
      .toThrow(/figures\[0\]\.version 必须是 1/)
  })

  it('recognises not-measured-only reports and handles empty status outcomes', () => {
    expect(aggregateFigureStatus([])).toBe('not_assessed')
    const report = (findings: FigureCheckReport['findings']): FigureCheckReport => ({
      status: 'not_assessed',
      summary: '未量测',
      findings,
      assessmentIssues: [{ code: 'not-measured', check: 'not-measured', message: '未量测' }],
    })
    expect(isNotMeasuredOnlyReport(report([]))).toBe(true)
    expect(isNotMeasuredOnlyReport(report([{ check: 'leader-gap', severity: 'advisory', message: '提示' }]))).toBe(true)
    expect(isNotMeasuredOnlyReport(report([{ check: 'ink', severity: 'blocking', message: '越界' }]))).toBe(false)
    expect(isNotMeasuredOnlyReport({
      status: 'passed',
      summary: '通过',
      findings: [],
      assessmentIssues: [],
    })).toBe(false)
    expect(isNotMeasuredOnlyReport({
      status: 'not_assessed',
      summary: '其他缺口',
      findings: [],
      assessmentIssues: [{ code: 'not-assessed', check: 'x', message: '缺口' }],
    })).toBe(false)
  })

  it('rejects invalid application type and figure content fields', () => {
    const base = acceptanceFixture()
    const withFigure = (overrides: Record<string, unknown>): FigureAcceptanceFile =>
      ({ ...base, figures: [{ ...base.figures[0], ...overrides }] }) as never
    expect(() => { assertFigureAcceptanceFile(withFigure({ applicationType: 'design' })) })
      .toThrow(/figures\[0\]\.applicationType 非法/)
    expect(() => { assertFigureAcceptanceFile(withFigure({ content: 'text' })) })
      .toThrow(/figures\[0\]\.content 必须是对象/)
    expect(() => { assertFigureAcceptanceFile(withFigure({ content: { content: 'bad', source: 'line-art', purpose: '图' } })) })
      .toThrow(/figures\[0\]\.content\.content 非法/)
    expect(() => { assertFigureAcceptanceFile(withFigure({ content: { content: 'structure', source: 'bad', purpose: '图' } })) })
      .toThrow(/figures\[0\]\.content\.source 非法/)
    expect(() => { assertFigureAcceptanceFile(withFigure({ content: { content: 'structure', source: 'line-art', purpose: '  ' } })) })
      .toThrow(/figures\[0\]\.content\.purpose 必须是非空字符串/)
    expect(() => {
      assertFigureAcceptanceFile(withFigure({
        content: { content: 'structure', source: 'line-art', purpose: '图', photoExceptionConfirmed: 'yes' },
      }))
    }).toThrow(/figures\[0\]\.content\.photoExceptionConfirmed 必须是布尔值/)

    const validRecordFields = {
      ...base.figures[0]!,
      applicationType: 'utility_model' as const,
      content: { content: 'structure' as const, source: 'line-art' as const, purpose: '图', photoExceptionConfirmed: true },
    }
    const validRecord = { ...validRecordFields, recordDigest: recordDigest(validRecordFields) }
    const validCase = {
      ...base.case,
      figures: [{ ...base.case.figures[0]!, recordDigest: validRecord.recordDigest }],
    }
    const validFileFields = { ...base, figures: [validRecord], case: validCase }
    expect(() => {
      assertFigureAcceptanceFile({ ...validFileFields, recordDigest: recordDigest(validFileFields) })
    }).not.toThrow()

    expect(() => { assertFigureAcceptanceFile({ ...base, recordDigest: '0'.repeat(64) }) })
      .toThrow(/figure-acceptance\.json 的 recordDigest 与内容不符/)
    const badRefBase = { ...base, figures: [{ ...base.figures[0]!, artifactRef: 'drawing_artifact@bad' }] }
    expect(() => {
      assertFigureAcceptanceFile({ ...badRefBase, recordDigest: recordDigest(badRefBase) })
    }).toThrow(/artifactRef 必须是完整 64 位摘要/)

    const renderOnlyRecordFields = {
      ...base.figures[0]!,
      reviewCriteria: { render: { minFontMm: 1 } },
    }
    const renderOnlyRecord = { ...renderOnlyRecordFields, recordDigest: recordDigest(renderOnlyRecordFields) }
    const renderOnlyCase = {
      ...base.case,
      figures: [{ ...base.case.figures[0]!, recordDigest: renderOnlyRecord.recordDigest }],
    }
    const renderOnlyFileFields = { ...base, figures: [renderOnlyRecord], case: renderOnlyCase }
    expect(() => {
      assertFigureAcceptanceFile({ ...renderOnlyFileFields, recordDigest: recordDigest(renderOnlyFileFields) })
    }).not.toThrow()
  })

  it('evidenceDigest excludes the confirmation receipt and covers the other fields', () => {
    const base = {
      source: 'user-confirmed' as const,
      quote: '壳体1为塑料',
      documentDigest: 'a'.repeat(64),
      sourceContent: { ref: 'spec.md', sha256: 'b'.repeat(64), mediaType: 'text/plain' as const },
      confirmedBy: 'user',
      confirmedAt: '2026-01-01T00:00:00.000Z',
      basis: 'drawing review',
    }
    const first = { ...base, confirmationReceiptRef: `figure_review@${'c'.repeat(64)}` }
    const second = { ...base, confirmationReceiptRef: `figure_review@${'d'.repeat(64)}` }
    expect(evidenceDigest(first)).toBe(evidenceDigest(second))
    expect(evidenceDigest({ ...first, quote: '壳体1为金属' })).not.toBe(evidenceDigest(first))
  })

  it('walks appended records and verifies a rewritten record parent pointer', () => {
    const parent = acceptanceFixture()
    const parentRecord = parent.figures[0]!
    const extraBase = {
      ...recordBase,
      artifactDigest: 'c'.repeat(64),
    }
    const extra: FigureAcceptanceRecord = { ...extraBase, recordDigest: recordDigest(extraBase) }
    const rewriteBase = {
      ...recordBase,
      artifactDigest: 'd'.repeat(64),
      parentRecordDigest: parentRecord.recordDigest,
    }
    const rewrite: FigureAcceptanceRecord = { ...rewriteBase, recordDigest: recordDigest(rewriteBase) }
    const childBase = {
      ...parent,
      parentRecordDigest: parent.recordDigest,
      figures: [extra, rewrite],
      case: {
        ...parent.case,
        figures: [
          { figureNumber: 1, artifactDigest: rewrite.artifactDigest, recordDigest: rewrite.recordDigest },
          { figureNumber: 2, artifactDigest: extra.artifactDigest, recordDigest: extra.recordDigest },
        ],
      },
    }
    const child: FigureAcceptanceFile = { ...childBase, recordDigest: recordDigest(childBase) }
    expect(() => { assertFigureAcceptanceChain(parent, child) }).not.toThrow()

    const replaceBase = {
      ...recordBase,
      artifactDigest: '8'.repeat(64),
      parentRecordDigest: parentRecord.recordDigest,
    }
    const replacement: FigureAcceptanceRecord = { ...replaceBase, recordDigest: recordDigest(replaceBase) }
    const replacedChildBase = {
      ...parent,
      parentRecordDigest: parent.recordDigest,
      figures: [replacement],
      case: {
        ...parent.case,
        figures: [{ figureNumber: 1, artifactDigest: replacement.artifactDigest, recordDigest: replacement.recordDigest }],
      },
    }
    const replacedChild: FigureAcceptanceFile = {
      ...replacedChildBase,
      recordDigest: recordDigest(replacedChildBase),
    }
    expect(() => { assertFigureAcceptanceChain(parent, replacedChild) }).not.toThrow()
  })

  it('rejects chain mismatches: parent digest, case, and record figure number', () => {
    const parent = acceptanceFixture()

    const wrongParentBase = { ...parent, parentRecordDigest: '0'.repeat(64) }
    const wrongParent: FigureAcceptanceFile = {
      ...wrongParentBase,
      recordDigest: recordDigest(wrongParentBase),
    }
    expect(() => { assertFigureAcceptanceChain(parent, wrongParent) })
      .toThrow(/parentRecordDigest 0{64} 与上一版/)

    const otherCaseBase = {
      ...parent,
      parentRecordDigest: parent.recordDigest,
      case: { ...parent.case, caseId: 'case-2' as CaseId },
    }
    const otherCase: FigureAcceptanceFile = {
      ...otherCaseBase,
      recordDigest: recordDigest(otherCaseBase),
    }
    expect(() => { assertFigureAcceptanceChain(parent, otherCase) }).toThrow(/另一案件/)

    const secondBase = { ...recordBase, artifactDigest: 'e'.repeat(64) }
    const second: FigureAcceptanceRecord = { ...secondBase, recordDigest: recordDigest(secondBase) }
    const wrongFigureBase = {
      ...recordBase,
      artifactDigest: 'f'.repeat(64),
      parentRecordDigest: second.recordDigest,
    }
    const wrongFigure: FigureAcceptanceRecord = {
      ...wrongFigureBase,
      recordDigest: recordDigest(wrongFigureBase),
    }
    const mismatchBase = {
      ...parent,
      parentRecordDigest: parent.recordDigest,
      figures: [second, wrongFigure],
      case: {
        ...parent.case,
        figures: [
          { figureNumber: 1, artifactDigest: wrongFigure.artifactDigest, recordDigest: wrongFigure.recordDigest },
          { figureNumber: 2, artifactDigest: second.artifactDigest, recordDigest: second.recordDigest },
        ],
      },
    }
    const mismatch: FigureAcceptanceFile = {
      ...mismatchBase,
      recordDigest: recordDigest(mismatchBase),
    }
    expect(() => { assertFigureAcceptanceChain(parent, mismatch) })
      .toThrow(/未指向上一版的同一图号/)

    const orphanBase = { ...recordBase, artifactDigest: '9'.repeat(64) }
    const orphan: FigureAcceptanceRecord = { ...orphanBase, recordDigest: recordDigest(orphanBase) }
    const orphanChildBase = {
      ...parent,
      parentRecordDigest: parent.recordDigest,
      figures: [orphan],
      case: {
        ...parent.case,
        figures: [{ figureNumber: 1, artifactDigest: orphan.artifactDigest, recordDigest: orphan.recordDigest }],
      },
    }
    const orphanChild: FigureAcceptanceFile = { ...orphanChildBase, recordDigest: recordDigest(orphanChildBase) }
    expect(() => { assertFigureAcceptanceChain(parent, orphanChild) })
      .toThrow(/缺少 parentRecordDigest，且不是新增图号/)

    const droppedChildBase = {
      ...parent,
      parentRecordDigest: parent.recordDigest,
      figures: [],
      case: { ...parent.case, figures: [] },
    }
    const droppedChild: FigureAcceptanceFile = { ...droppedChildBase, recordDigest: recordDigest(droppedChildBase) }
    expect(() => { assertFigureAcceptanceChain(parent, droppedChild) })
      .toThrow(/子文件缺少上一版已有图 1 的记录/)
  })

  it('rejects a child case entry whose updated record is missing from the file', () => {
    const parent = acceptanceFixture()
    const childBase = {
      ...parent,
      parentRecordDigest: parent.recordDigest,
      case: {
        ...parent.case,
        figures: [{ ...parent.case.figures[0]!, recordDigest: '9'.repeat(64) }],
      },
    }
    const child: FigureAcceptanceFile = { ...childBase, recordDigest: recordDigest(childBase) }
    expect(() => { assertFigureAcceptanceChain(parent, child) })
      .toThrow(/不存在的验收记录/)
  })

  it('rejects duplicate figure record digests before summary cross-checks', () => {
    const base = acceptanceFixture()
    const duplicatedBase = {
      ...base,
      figures: [base.figures[0]!, { ...base.figures[0]! }],
    }
    expect(() => {
      assertFigureAcceptanceFile({ ...duplicatedBase, recordDigest: recordDigest(duplicatedBase) })
    }).toThrow(/验收记录摘要重复/)
  })

  it('rejects non-positive or non-integer case figure numbers', () => {
    const base = acceptanceFixture()
    const rewrite = (figureNumber: number): FigureAcceptanceFile => {
      const body = {
        ...base,
        case: {
          ...base.case,
          figures: [{ ...base.case.figures[0]!, figureNumber }],
        },
      }
      return { ...body, recordDigest: recordDigest(body) }
    }
    expect(() => { assertFigureAcceptanceFile(rewrite(0)) }).toThrow(/figureNumber 必须是正整数/)
    expect(() => { assertFigureAcceptanceFile(rewrite(1.5)) }).toThrow(/figureNumber 必须是正整数/)
  })

  it('rejects duplicate record digests in case.figures', () => {
    const base = acceptanceFixture()
    const secondBase = { ...recordBase, artifactDigest: 'c'.repeat(64) }
    const second: FigureAcceptanceRecordV1 = { ...secondBase, recordDigest: recordDigest(secondBase) }
    const duplicatedBase = {
      ...base,
      figures: [base.figures[0]!, second],
      case: {
        ...base.case,
        figures: [
          {
            figureNumber: 1,
            artifactDigest: base.figures[0]!.artifactDigest,
            recordDigest: base.figures[0]!.recordDigest,
          },
          {
            figureNumber: 2,
            artifactDigest: second.artifactDigest,
            recordDigest: base.figures[0]!.recordDigest,
          },
        ],
      },
    }
    expect(() => {
      assertFigureAcceptanceFile({ ...duplicatedBase, recordDigest: recordDigest(duplicatedBase) })
    }).toThrow(/case\.figures recordDigest 重复/)
  })

  it('rejects a rewritten figure whose parent pointer disagrees with the prior digest', () => {
    const base = acceptanceFixture()
    const first = base.figures[0]!
    const secondBase = { ...recordBase, artifactDigest: 'c'.repeat(64) }
    const second: FigureAcceptanceRecordV1 = { ...secondBase, recordDigest: recordDigest(secondBase) }
    const parentBase = {
      ...base,
      figures: [first, second],
      case: {
        ...base.case,
        figures: [
          { figureNumber: 1, artifactDigest: first.artifactDigest, recordDigest: first.recordDigest },
          { figureNumber: 2, artifactDigest: second.artifactDigest, recordDigest: second.recordDigest },
        ],
      },
    }
    const parent: FigureAcceptanceFile = { ...parentBase, recordDigest: recordDigest(parentBase) }
    // 子文件原样带入两条记录，却把两个图号交换指向：逐条记录摘要检查通过，
    // 但图 1 的新记录不是上一版图 1 的父记录，必须在追加关系校验时拒绝。
    const childBase = {
      ...parent,
      parentRecordDigest: parent.recordDigest,
      case: {
        ...parent.case,
        figures: [
          { figureNumber: 1, artifactDigest: second.artifactDigest, recordDigest: second.recordDigest },
          { figureNumber: 2, artifactDigest: first.artifactDigest, recordDigest: first.recordDigest },
        ],
      },
    }
    const child: FigureAcceptanceFile = { ...childBase, recordDigest: recordDigest(childBase) }
    expect(() => { assertFigureAcceptanceChain(parent, child) })
      .toThrow(/图 1 的新记录未指向上一版记录/)
  })

  it('accepts a child that keeps an existing figure unchanged and adds a new figure number', () => {
    const base = acceptanceFixture()
    const first = base.figures[0]!
    const extraBase = { ...recordBase, artifactDigest: 'c'.repeat(64) }
    const extra: FigureAcceptanceRecordV1 = { ...extraBase, recordDigest: recordDigest(extraBase) }
    const childBase = {
      ...base,
      parentRecordDigest: base.recordDigest,
      figures: [first, extra],
      case: {
        ...base.case,
        figures: [
          { figureNumber: 1, artifactDigest: first.artifactDigest, recordDigest: first.recordDigest },
          { figureNumber: 2, artifactDigest: extra.artifactDigest, recordDigest: extra.recordDigest },
        ],
      },
    }
    const child: FigureAcceptanceFile = { ...childBase, recordDigest: recordDigest(childBase) }
    expect(() => { assertFigureAcceptanceChain(base, child) }).not.toThrow()
  })
})
