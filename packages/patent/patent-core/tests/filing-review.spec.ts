import { describe, expect, it } from 'vitest'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  FILING_REVIEW_GATES,
  FILING_REVIEW_RECEIPT_VERSION,
  FilingReviewReceiptError,
  assertFilingReviewReceiptExpectation,
  buildFilingDraftProjection,
  buildFilingReviewReceipt,
  evaluateDraftQualityGate,
  evaluateFilingGateSignals,
  evaluateFilingReviewGates,
  filingDraftDigest,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  filingReviewReceiptRef,
  parseFilingReviewReceiptJson,
  readFilingRevisionLedger,
  reconcileFilingDraftQuality,
  renderFilingReviewReport,
  resolveFilingReviewReadiness,
  validateFilingReviewReceipt,
  type FilingReviewReceipt,
} from '../src/filing-review/index.ts'
import { DraftQualityLedgerHandler } from '../src/atoms/handlers/builtin/draft-quality-ledger.ts'
import type { SpecDraft } from '../src/draft/index.ts'

const DIGEST = `sha256:${'a'.repeat(64)}`

function passingState(): Record<string, unknown> {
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

function receiptOf(state: Record<string, unknown> = passingState(), overrides: Partial<{
  completed: boolean
  degradedSteps: string[]
  runId: string
}> = {}): FilingReviewReceipt {
  return buildFilingReviewReceipt({
    caseId: 'CN-Q5-0001',
    ...(overrides.runId === undefined ? {} : { runId: overrides.runId }),
    draftDigest: DIGEST,
    projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    completed: overrides.completed ?? true,
    degradedSteps: overrides.degradedSteps ?? [],
    state,
  })
}

function codeOf(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    if (error instanceof FilingReviewReceiptError) return error.code
    throw error
  }
  throw new Error('expected FilingReviewReceiptError')
}

function draft(): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN-Q5-0001',
      title: '一种检测装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理机构',
      date: '2026-12-16',
    },
    claims: ['一种检测装置，其特征在于，包括壳体。'],
    abstract: ['本发明公开一种检测装置。'],
    figureFiles: ['fig1.png'],
    abstractFigure: '1',
    patentType: 'invention',
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及检测装置技术领域。' }],
      background: [{ kind: 'paragraph', text: '现有检测装置精度不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种检测装置。' }],
      drawingDescriptions: [{ kind: 'list', items: ['检测装置结构示意图'] }],
      embodiment: [{ kind: 'paragraph', text: '如图1所示，包括壳体1。' }],
    },
  }
}

describe('filing draft projection', () => {
  it('normalizes newlines, figure inputs and evidence refs deterministically', () => {
    const a = buildFilingDraftProjection({
      title: '标题',
      claims: '1. 权利要求\r\n',
      specification: '### 技术领域\r说明',
      abstract: '摘要\r\n',
      patentType: 'invention',
      hasDrawings: true,
      drawingCount: 1,
      abstractFigureNumber: 1,
      figureAnalysis: [
        { figureNumber: 1, usable: true, components: [{ refNumber: '2' }, { refNumber: '1' }] },
        { usable: false },
      ],
      numeralTable: [{ numeral: '1' }, { numeral: '2' }],
      figureEvidenceRefs: ['figure_acceptance@b', 'figure_acceptance@a', 'figure_acceptance@a'],
    })
    expect(a.version).toBe(1)
    expect(a.claims).toBe('1. 权利要求\n')
    expect(a.specification).toBe('### 技术领域\n说明')
    expect(a.figureAnalysis).toEqual([
      { figureNumber: 1, usable: true, components: [{ refNumber: '2' }, { refNumber: '1' }] },
      { usable: false, components: [] },
    ])
    expect(a.figureEvidenceRefs).toEqual(['figure_acceptance@a', 'figure_acceptance@b'])
    const b = buildFilingDraftProjection({
      title: '标题',
      claims: '1. 权利要求\n',
      specification: '### 技术领域\n说明',
      abstract: '摘要\n',
      patentType: 'invention',
      hasDrawings: true,
      drawingCount: 1,
      abstractFigureNumber: 1,
      figureAnalysis: [
        { figureNumber: 1, usable: true, components: [{ refNumber: '2' }, { refNumber: '1' }] },
        { usable: false },
      ],
      numeralTable: [{ numeral: '1' }, { numeral: '2' }],
      figureEvidenceRefs: ['figure_acceptance@a', 'figure_acceptance@b'],
    })
    expect(filingDraftProjectionDigest(a)).toBe(filingDraftProjectionDigest(b))
    expect(filingDraftProjectionDigest(a)).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(filingDraftDigest({ title: '标题', claims: '1. 权利要求\n', specification: '### 技术领域\n说明', abstract: '摘要\n' }))
      .toBe(filingDraftDigest({ title: '标题', claims: '1. 权利要求\r\n', specification: '### 技术领域\r说明', abstract: '摘要\r\n' }))
  })

  it('changes the digest when audited fields or projection version change', () => {
    const base = { title: '标题', claims: '1. 权项', specification: '说明书', abstract: '摘要' }
    const baseDigest = filingDraftDigest(base)
    expect(filingDraftDigest({ ...base, claims: '1. 另一权项' })).not.toBe(baseDigest)
    expect(filingDraftDigest({ ...base, figureAnalysis: [{ usable: true, components: [{ refNumber: '1' }] }] })).not.toBe(baseDigest)
    expect(filingDraftDigest({ ...base, numeralTable: [{ numeral: '1' }] })).not.toBe(baseDigest)
    expect(filingDraftDigest({ ...base, figureEvidenceRefs: ['figure_acceptance@x'] })).not.toBe(baseDigest)
  })

  it('builds the same projection from a controlled draft', () => {
    const d = draft()
    const texts = { text: '### 技术领域\n内容', claims: '1. 权项', abstract: '摘要' }
    const projection = filingDraftProjectionFromDraft(d, texts, {
      figureAnalysis: [{ figureNumber: 1, usable: true, components: [{ refNumber: '1' }] }],
      numeralTable: [{ numeral: '1' }],
      figureEvidenceRefs: ['figure_acceptance@x'],
    })
    expect(projection).toMatchObject({
      title: '一种检测装置',
      patentType: 'invention',
      hasDrawings: true,
      drawingCount: 1,
      abstractFigureNumber: 1,
      claims: '1. 权项',
      specification: '### 技术领域\n内容',
      abstract: '摘要',
      figureEvidenceRefs: ['figure_acceptance@x'],
    })
    const bare = filingDraftProjectionFromDraft({
      meta: d.meta,
      claims: d.claims,
      abstract: d.abstract,
      sections: d.sections,
      figureFiles: [],
    }, texts)
    expect(bare).toMatchObject({ hasDrawings: false, drawingCount: 0, figureAnalysis: [], numeralTable: [], figureEvidenceRefs: [] })
    expect(bare).not.toHaveProperty('patentType')
    expect(bare).not.toHaveProperty('abstractFigureNumber')
  })
})

describe('filing gates and quality ledger', () => {
  it('evaluates all eight gates as passed without needing figure drawings', () => {
    const verdicts = evaluateFilingReviewGates({
      ...passingState(),
      figure_consistency_status: 'not_applicable',
    }, [])
    expect(verdicts.map(verdict => verdict.gate)).toEqual([...FILING_REVIEW_GATES])
    expect(verdicts.every(verdict => verdict.status === 'passed')).toBe(true)
    expect(verdicts[1]?.evidence).toContain('not_applicable')
    expect(resolveFilingReviewReadiness(verdicts)).toBe('checks-clear')
  })

  it('marks degraded gates and missing signals as unassessed', () => {
    const degraded = evaluateFilingGateSignals(passingState(), ['spec_check', 'figure_consistency', 'revision_ledger'])
    expect(degraded[0]?.status).toBe('unassessed')
    expect(degraded[1]?.status).toBe('unassessed')
    expect(degraded[5]?.status).toBe('unassessed')

    const missing = evaluateFilingGateSignals({}, [])
    for (const verdict of missing) expect(verdict.status).toBe('unassessed')

    const malformed = evaluateFilingGateSignals({
      spec_check_passed: 'yes',
      figure_consistency_status: 'bogus',
      enablement_passed: 1,
      claim_breadth_passed: null,
      draft_review_passed: undefined,
      revision_ledger_reconciliation: { roundCount: '1', persisting: 0 },
      legal_gaps_passed: 'true',
    }, [])
    expect(malformed.every(verdict => verdict.status === 'unassessed')).toBe(true)
    expect(malformed.map(verdict => verdict.evidence)).toEqual([
      expect.stringContaining('spec_check_passed'),
      expect.stringContaining('figure_consistency_status'),
      expect.stringContaining('enablement_passed'),
      expect.stringContaining('claim_breadth_passed'),
      expect.stringContaining('draft_review_passed'),
      expect.stringContaining('revision_ledger_reconciliation'),
      expect.stringContaining('legal_gaps_passed'),
    ])
  })

  it('folds four-state figure results and revision ledger consistency', () => {
    const failed = evaluateFilingGateSignals({
      ...passingState(),
      figure_consistency_status: 'failed',
      figure_consistency_findings: [{ rule: 'numeral-unregistered', severity: 'error', message: 'x' }],
    }, [])
    expect(failed[1]?.status).toBe('failed')
    expect(failed[1]?.evidence).toContain('1 项发现')

    const failedNoFindings = evaluateFilingGateSignals({ ...passingState(), figure_consistency_status: 'failed' }, [])
    expect(failedNoFindings[1]?.evidence).toContain('0 项发现')
    const failedBadFindings = evaluateFilingGateSignals({ ...passingState(), figure_consistency_status: 'failed', figure_consistency_findings: 'x' }, [])
    expect(failedBadFindings[1]?.evidence).toContain('0 项发现')

    const notAssessed = evaluateFilingGateSignals({ ...passingState(), figure_consistency_status: 'not_assessed' }, [])
    expect(notAssessed[1]?.status).toBe('unassessed')

    expect(readFilingRevisionLedger({})).toEqual({ status: 'unassessed', roundCount: 0, persisting: 0, dismissed: 0, unclassified: 0 })
    expect(readFilingRevisionLedger({ revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 'x' } }).status).toBe('unassessed')
    expect(readFilingRevisionLedger({ revision_ledger_reconciliation: { roundCount: 1, persisting: 0, unclassified: null } }).status).toBe('unassessed')
    expect(readFilingRevisionLedger({ revision_ledger_reconciliation: { roundCount: 0, persisting: 0 } })).toEqual({
      status: 'unassessed', roundCount: 0, persisting: 0, dismissed: 0, unclassified: 0,
    })
    expect(readFilingRevisionLedger({
      revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 0, unclassified: 0 },
    }).status).toBe('cleared')
    expect(readFilingRevisionLedger({
      revision_ledger_reconciliation: { roundCount: 1, persisting: 1, dismissed: 0, unclassified: 0 },
    }).status).toBe('uncleared')
    expect(readFilingRevisionLedger({
      revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 1, unclassified: 0 },
    }).status).toBe('uncleared')
    expect(readFilingRevisionLedger({
      revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 0, unclassified: 1 },
    }).status).toBe('uncleared')
    expect(readFilingRevisionLedger({
      revision_ledger_reconciliation: { roundCount: 1, persisting: 0 },
    }).status).toBe('cleared')
  })

  it('evaluates the draft-quality aggregate gate and readiness levels', () => {
    expect(evaluateDraftQualityGate({ ...passingState(), draft_quality_matrix: undefined }, ['draft_quality']).status).toBe('unassessed')
    expect(evaluateDraftQualityGate({}, []).status).toBe('unassessed')
    expect(evaluateDraftQualityGate({ ...passingState(), draft_quality_matrix: { passedAll: 'yes', failed: 0, unassessed: 0 } }, []).status).toBe('passed')
    expect(evaluateDraftQualityGate({
      ...passingState(),
      enablement_passed: false,
      draft_quality_matrix: { passedAll: true, failed: 0, unassessed: 0 },
    }, []).status).toBe('failed')
    expect(evaluateDraftQualityGate({
      ...passingState(),
      legal_gaps_passed: undefined,
      draft_quality_matrix: { passedAll: true, failed: 0, unassessed: 0 },
    }, []).status).toBe('unassessed')
    expect(evaluateDraftQualityGate({
      ...passingState(),
      draft_quality_matrix: { passedAll: false, failed: 2, unassessed: 0 },
    }, []).status).toBe('passed')

    expect(resolveFilingReviewReadiness([])).toBe('undetermined')
    expect(resolveFilingReviewReadiness(evaluateFilingReviewGates({
      ...passingState(),
      spec_check_passed: false,
      draft_quality_matrix: { passedAll: false, failed: 1, unassessed: 0 },
    }, []))).toBe('blocking-follow-up')
    expect(resolveFilingReviewReadiness(evaluateFilingReviewGates({
      ...passingState(),
      enablement_passed: false,
      draft_quality_matrix: { passedAll: false, failed: 1, unassessed: 0 },
    }, []))).toBe('revision-required')
    expect(resolveFilingReviewReadiness(evaluateFilingReviewGates({
      ...passingState(),
      legal_gaps_passed: undefined,
      draft_quality_matrix: { passedAll: false, failed: 0, unassessed: 1 },
    }, []))).toBe('undetermined')

    const allPassed = reconcileFilingDraftQuality(passingState())
    expect(allPassed).toMatchObject({ passed: 7, failed: 0, unassessed: 0, assessed: 7, score: 100, passedAll: true, readiness: 'checks-clear' })
    expect(allPassed.verdicts.map(verdict => verdict.key)).toEqual([
      'spec_check_passed',
      'figure_consistency_status',
      'enablement_passed',
      'claim_breadth_passed',
      'draft_review_passed',
      'revision_ledger_cleared',
      'legal_gaps_passed',
    ])
    const empty = reconcileFilingDraftQuality({})
    expect(empty).toMatchObject({ passed: 0, failed: 0, unassessed: 7, assessed: 0, score: 0, passedAll: false, readiness: 'undetermined' })
    expect(empty.verdicts[0]?.reason).toContain('缺少 state.spec_check_passed')
    const revisionFailed = reconcileFilingDraftQuality({
      ...passingState(),
      draft_review_passed: false,
      revision_ledger_reconciliation: { roundCount: 1, persisting: 1, dismissed: 0, unclassified: 0 },
    })
    expect(revisionFailed.readiness).toBe('revision-required')
    expect(revisionFailed.failed).toBe(2)
  })

  it('draft-quality-ledger handler renders the filing profile heading', async () => {
    const handler = new DraftQualityLedgerHandler()
    const output = await handler.execute({
      state: passingState(),
      params: {},
      provider: undefined,
    } as never)
    expect(String(output['draft_quality_report'])).toContain('申请文件提交前审核质量账本')
    expect(output['draft_quality_matrix']).toMatchObject({ passedAll: true, readiness: 'checks-clear' })
    const generic = await handler.execute({ state: { ...passingState(), profile: 'disclosure' }, params: {}, provider: undefined } as never)
    expect(String(generic['draft_quality_report'])).toContain('稿件质量账本')
  })
})

describe('filing review receipt', () => {
  it('builds a self-consistent receipt when revision_ledger is degraded despite a cleared state ledger', () => {
    const receipt = receiptOf(passingState(), { completed: false, degradedSteps: ['revision_ledger'] })
    expect(receipt.verdicts[5]?.status).toBe('unassessed')
    expect(receipt.revisionLedger.status).toBe('unassessed')
    expect(receipt.verdicts[7]?.status).toBe('unassessed')
    expect(validateFilingReviewReceipt(receipt)).toEqual(receipt)
  })

  it('builds, refs, validates and renders a passing receipt', () => {
    const receipt = receiptOf(passingState(), { runId: 'run-1' })
    expect(receipt).toMatchObject({
      version: FILING_REVIEW_RECEIPT_VERSION,
      manifestId: 'patent_filing_review_v1',
      caseId: 'CN-Q5-0001',
      runId: 'run-1',
      evaluated: true,
      draftDigest: DIGEST,
      projectionVersion: 1,
      completed: true,
      failed: 0,
      unassessed: 0,
      readiness: 'checks-clear',
    })
    const ref = filingReviewReceiptRef(receipt)
    expect(ref).toMatch(/^filing_review@[0-9a-f]{64}$/u)
    const parsed = parseFilingReviewReceiptJson(JSON.stringify(receipt))
    expect(parsed).toEqual(receipt)
    expect(validateFilingReviewReceipt(parsed)).toEqual(receipt)
    expect(assertFilingReviewReceiptExpectation(parsed, {
      caseId: 'CN-Q5-0001',
      draftDigest: DIGEST,
      projectionVersion: 1,
    })).toBe(parsed)
    const noRun = receiptOf(passingState())
    expect(noRun).not.toHaveProperty('runId')
    const duplicateDegraded = buildFilingReviewReceipt({
      caseId: 'CN-Q5-0001',
      draftDigest: DIGEST,
      projectionVersion: 1,
      completed: false,
      degradedSteps: ['draft_quality', 'draft_quality'],
      state: passingState(),
    })
    expect(duplicateDegraded.degradedSteps).toEqual(['draft_quality'])
    expect(duplicateDegraded.readiness).toBe('undetermined')
    expect(validateFilingReviewReceipt(duplicateDegraded).verdicts[7]?.status).toBe('unassessed')
    const lines = renderFilingReviewReport({ receiptRef: ref, receipt })
    expect(lines[0]).toContain('处置 checks-clear')
    expect(lines.join('\n')).toContain('说明书与权利要求形式合规')
    expect(lines.join('\n')).toContain('修订账本：cleared')
    const degradedLines = renderFilingReviewReport({
      receiptRef: ref,
      receipt: receiptOf({ ...passingState(), draft_quality_matrix: undefined }, { completed: false, degradedSteps: ['enablement_report', 'draft_quality'] }),
    })
    expect(degradedLines.join('\n')).toContain('降级阶段：enablement_report、draft_quality')
  })

  it('accepts failed, uncleared and unassessed receipts built from real states', () => {
    const failed = receiptOf({
      ...passingState(),
      enablement_passed: false,
      draft_quality_matrix: { passedAll: false, failed: 1, unassessed: 0 },
    })
    expect(failed.failed).toBe(2)
    expect(failed.readiness).toBe('revision-required')
    expect(validateFilingReviewReceipt(failed)).toEqual(failed)

    const blocking = receiptOf({
      ...passingState(),
      figure_consistency_status: 'failed',
      draft_quality_matrix: { passedAll: false, failed: 1, unassessed: 0 },
    })
    expect(blocking.readiness).toBe('blocking-follow-up')
    expect(validateFilingReviewReceipt(blocking)).toEqual(blocking)

    const uncleared = receiptOf({
      ...passingState(),
      draft_review_passed: false,
      revision_ledger_reconciliation: { roundCount: 1, persisting: 1, dismissed: 0, unclassified: 0 },
      draft_quality_matrix: { passedAll: false, failed: 2, unassessed: 0 },
    })
    expect(uncleared.revisionLedger.status).toBe('uncleared')
    expect(uncleared.readiness).toBe('revision-required')
    expect(validateFilingReviewReceipt(uncleared)).toEqual(uncleared)

    const missing = receiptOf({
      ...passingState(),
      legal_gaps_passed: undefined,
      draft_quality_matrix: { passedAll: false, failed: 0, unassessed: 1 },
    })
    expect(missing.unassessed).toBe(2)
    expect(missing.readiness).toBe('undetermined')
    expect(validateFilingReviewReceipt(missing)).toEqual(missing)

    const degraded = receiptOf({
      ...passingState(),
      enablement_passed: undefined,
      draft_quality_matrix: { passedAll: false, failed: 0, unassessed: 1 },
    }, { completed: false, degradedSteps: ['enablement_report'] })
    expect(degraded.unassessed).toBe(2)
    expect(validateFilingReviewReceipt(degraded)).toEqual(degraded)

    const ledgerUnassessed = receiptOf({
      ...passingState(),
      revision_ledger_reconciliation: { roundCount: 0, persisting: 0, dismissed: 0, unclassified: 0 },
      draft_quality_matrix: { passedAll: false, failed: 0, unassessed: 1 },
    })
    expect(ledgerUnassessed.revisionLedger.status).toBe('unassessed')
    expect(validateFilingReviewReceipt(ledgerUnassessed)).toEqual(ledgerUnassessed)
  })

  it('rejects malformed, forged and inconsistent receipts', () => {
    const valid = receiptOf(passingState())
    const clone = (): Record<string, unknown> => JSON.parse(JSON.stringify(valid)) as Record<string, unknown>
    expect(codeOf(() => parseFilingReviewReceiptJson('{'))).toBe('invalid-json')
    expect(codeOf(() => validateFilingReviewReceipt(null))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), version: 2 }))).toBe('version-unsupported')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), manifestId: 'x' }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), caseId: '' }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), runId: 1 }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), evaluated: false }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), draftDigest: 'sha256:bad' }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), projectionVersion: 2 }))).toBe('projection-version-mismatch')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), completed: 'yes' }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), degradedSteps: 'x' }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), degradedSteps: ['nope'] }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), degradedSteps: ['spec_check', 'spec_check'] }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), degradedSteps: ['draft_quality'] }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), verdicts: [] }))).toBe('shape-invalid')
    const notObject = clone()
    ;(notObject['verdicts'] as unknown[])[0] = null
    expect(codeOf(() => validateFilingReviewReceipt(notObject))).toBe('shape-invalid')
    const wrongOrder = clone()
    const verdicts = (wrongOrder['verdicts'] as unknown[]).slice()
    ;[verdicts[0], verdicts[1]] = [verdicts[1], verdicts[0]]
    wrongOrder['verdicts'] = verdicts
    expect(codeOf(() => validateFilingReviewReceipt(wrongOrder))).toBe('inconsistent')
    const badStatus = clone()
    ;(badStatus['verdicts'] as Record<string, unknown>[])[0]!['status'] = 'maybe'
    expect(codeOf(() => validateFilingReviewReceipt(badStatus))).toBe('shape-invalid')
    const noEvidence = clone()
    ;(noEvidence['verdicts'] as Record<string, unknown>[])[0]!['evidence'] = ' '
    expect(codeOf(() => validateFilingReviewReceipt(noEvidence))).toBe('shape-invalid')
    const evidenceNotString = clone()
    ;(evidenceNotString['verdicts'] as Record<string, unknown>[])[0]!['evidence'] = 3
    expect(codeOf(() => validateFilingReviewReceipt(evidenceNotString))).toBe('shape-invalid')
    const degradedPassed = clone()
    degradedPassed['completed'] = false
    degradedPassed['degradedSteps'] = ['spec_check']
    degradedPassed['failed'] = 0
    degradedPassed['unassessed'] = 0
    expect(codeOf(() => validateFilingReviewReceipt(degradedPassed))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), failed: 1 }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), unassessed: 1 }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), failed: -1 }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), failed: 1.5 }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), revisionLedger: null }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), revisionLedger: { ...valid.revisionLedger, status: 'maybe' } }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), revisionLedger: { ...valid.revisionLedger, roundCount: -1 } }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({
      ...clone(),
      revisionLedger: { ...valid.revisionLedger, status: 'uncleared', persisting: 1 },
    }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({
      ...clone(),
      revisionLedger: { ...valid.revisionLedger, status: 'unassessed' },
    }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({
      ...clone(),
      revisionLedger: { ...valid.revisionLedger, status: 'cleared', roundCount: 0 },
    }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({
      ...clone(),
      revisionLedger: { ...valid.revisionLedger, status: 'cleared', persisting: 1 },
    }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({
      ...clone(),
      revisionLedger: { ...valid.revisionLedger, status: 'cleared', dismissed: 1 },
    }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({
      ...clone(),
      revisionLedger: { ...valid.revisionLedger, status: 'cleared', unclassified: 1 },
    }))).toBe('inconsistent')
    const unclearedReceipt = JSON.parse(JSON.stringify(receiptOf({
      ...passingState(),
      draft_review_passed: false,
      revision_ledger_reconciliation: { roundCount: 1, persisting: 1, dismissed: 0, unclassified: 0 },
      draft_quality_matrix: { passedAll: false, failed: 2, unassessed: 0 },
    }))) as Record<string, unknown>
    expect(codeOf(() => validateFilingReviewReceipt({
      ...unclearedReceipt,
      revisionLedger: { ...(unclearedReceipt['revisionLedger'] as Record<string, unknown>), status: 'cleared' },
    }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({
      ...unclearedReceipt,
      revisionLedger: { ...(unclearedReceipt['revisionLedger'] as Record<string, unknown>), roundCount: 0 },
    }))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({
      ...unclearedReceipt,
      revisionLedger: { ...(unclearedReceipt['revisionLedger'] as Record<string, unknown>), persisting: 0, dismissed: 0, unclassified: 0 },
    }))).toBe('inconsistent')
    const unassessedReceipt = JSON.parse(JSON.stringify(receiptOf({
      ...passingState(),
      legal_gaps_passed: undefined,
      draft_quality_matrix: { passedAll: false, failed: 0, unassessed: 1 },
    }))) as Record<string, unknown>
    expect(codeOf(() => validateFilingReviewReceipt({
      ...unassessedReceipt,
      revisionLedger: { ...(unassessedReceipt['revisionLedger'] as Record<string, unknown>), status: 'uncleared', persisting: 1 },
    }))).toBe('inconsistent')
    const unassessedLedger = JSON.parse(JSON.stringify(receiptOf({
      ...passingState(),
      revision_ledger_reconciliation: { roundCount: 0, persisting: 0, dismissed: 0, unclassified: 0 },
      draft_quality_matrix: { passedAll: false, failed: 0, unassessed: 1 },
    }))) as Record<string, unknown>
    expect(codeOf(() => validateFilingReviewReceipt({
      ...unassessedLedger,
      revisionLedger: { ...(unassessedLedger['revisionLedger'] as Record<string, unknown>), status: 'cleared', roundCount: 1 },
    }))).toBe('inconsistent')
    const badAggregate = clone()
    ;(badAggregate['verdicts'] as Record<string, unknown>[])[7]!['status'] = 'unassessed'
    badAggregate['unassessed'] = 1
    badAggregate['readiness'] = 'undetermined'
    expect(codeOf(() => validateFilingReviewReceipt(badAggregate))).toBe('inconsistent')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), readiness: 'x' }))).toBe('shape-invalid')
    expect(codeOf(() => validateFilingReviewReceipt({ ...clone(), readiness: 'revision-required' }))).toBe('inconsistent')
    expect(codeOf(() => assertFilingReviewReceiptExpectation(valid, {
      caseId: 'other', draftDigest: DIGEST, projectionVersion: 1,
    }))).toBe('case-mismatch')
    expect(codeOf(() => assertFilingReviewReceiptExpectation(valid, {
      caseId: valid.caseId, draftDigest: DIGEST, projectionVersion: 2,
    }))).toBe('projection-version-mismatch')
    expect(codeOf(() => assertFilingReviewReceiptExpectation(valid, {
      caseId: valid.caseId, draftDigest: `sha256:${'b'.repeat(64)}`, projectionVersion: 1,
    }))).toBe('draft-digest-mismatch')
  })
})
