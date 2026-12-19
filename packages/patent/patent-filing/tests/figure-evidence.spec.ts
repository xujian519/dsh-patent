import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import {
  FigureCapabilityError,
  type AcceptanceArtifactResult,
  type CaseCheckName,
  type FigureAcceptanceRecord,
  type FigureCapabilityProviders,
  type FigureCheckReport,
  type FigureChecks,
  type FigureVerificationResult,
  type LegacyDrawingArtifact,
  type VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { evaluateFigureEvidence, resolveFigureEvidence } from '../src/filing/figure-evidence.ts'
import type { BuildEngineOptions, BuildFilingInput } from '../src/filing/engine.ts'

/** 成文证据复核的门禁档位、能力缺口、审批分支与案卷目录解析。 */

const caseId = 'case-1' as never
const acceptanceRef = `figure_acceptance@${'a'.repeat(64)}`
const receiptRef = `figure_review@${'b'.repeat(64)}`
const signal = new AbortController().signal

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

function checks(status: FigureCheckReport['status'] = 'passed'): FigureChecks {
  return {
    renderCheck: report(status),
    annotationCheck: report(status),
    analysisComparison: report(status),
    reproducibilityCheck: report(status),
    evidenceCheck: { ...report(status), objects: [] },
  }
}

function artifact(version: 1 | 2 = 1): LegacyDrawingArtifact {
  return {
    version,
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
      artifactDigest: '3'.repeat(64),
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: '4'.repeat(64), deliveredSvgSha256: '5'.repeat(64) },
  } as LegacyDrawingArtifact
}

function record(manualReview: FigureAcceptanceRecord['manualReview']): FigureAcceptanceRecord {
  return {
    version: 1,
    scope: 'figure',
    recordDigest: '6'.repeat(64),
    generatedBy: { tool: 'fixture', version: '1' },
    artifactRef: `drawing_artifact@${'7'.repeat(64)}`,
    artifactDigest: '3'.repeat(64),
    checks: checks(),
    manualReview,
  }
}

function readResult(
  value: FigureAcceptanceRecord = record({ status: 'pending' }),
  drawing: VersionedDrawingArtifact = artifact(),
): AcceptanceArtifactResult {
  return {
    acceptanceRef,
    acceptance: {} as never,
    record: value,
    artifactRef: value.artifactRef,
    artifact: drawing,
  }
}

function providers(overrides: {
  read?: FigureCapabilityProviders['artifacts']['read']
  verify?: FigureCapabilityProviders['verification']['verify']
  approvals?: FigureCapabilityProviders['approvals']['verify']
  caseChecks?: FigureCapabilityProviders['caseChecks']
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
    approvals: {
      verify: overrides.approvals ?? (() => Promise.resolve({
        receiptRef,
        issuer: 'host',
        decision: 'approved' as const,
      })),
    },
    caseChecks: overrides.caseChecks ?? {
      verify: () => Promise.resolve({
        checks: caseChecks(),
        consistent: true,
        issues: [],
      }),
    },
  }
}

function options(overrides: Partial<BuildEngineOptions> = {}): BuildEngineOptions {
  return {
    subprocess: {} as never,
    specPath: 'spec.json',
    templatePath: 'template.docx',
    figureScale: 1,
    timeoutMs: 1,
    ...overrides,
  }
}

function input(overrides: Partial<BuildFilingInput> = {}): BuildFilingInput {
  return {
    content: { abstract: [], claims: [], specification: [], figures: ['placeholder.svg'] },
    outputName: 'x',
    acceptanceRef,
    caseId: 'case-1',
    ...overrides,
  }
}

/** An input with no acceptance ref. */
function bareInput(): BuildFilingInput {
  return { content: { abstract: [], claims: [], specification: [], figures: [] }, outputName: 'x' }
}

/** An input with an acceptance ref but no case id. */
function inputWithoutCase(): BuildFilingInput {
  const value = input()
  delete value.caseId
  return value
}

/**
 * A v2 artifact whose delivered SVG is a real temporary file, so the formal gate
 * can bind the draft figure without a fabricated hash.
 */
function formalV2(): {
  dir: string
  svgPath: string
  v2: VersionedDrawingArtifact
} {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-figure-v2-'))
  const svgText = '<svg xmlns="http://www.w3.org/2000/svg"/>'
  const svgPath = join(dir, 'figure.svg')
  writeFileSync(svgPath, svgText)
  const svgSha = createHash('sha256').update(svgText).digest('hex')
  const v2 = {
    ...artifact(),
    version: 2,
    supportingEvidence: [{
      ref: 'figure-input.json',
      sha256: 'c'.repeat(64),
      mediaType: 'application/json',
    }],
    digests: { ...artifact().digests, caseSemanticDigest: '8'.repeat(64) },
    chain: { checkedSvgSha256: svgSha, deliveredSvgSha256: svgSha },
  } as never
  return { dir, svgPath, v2 }
}

async function expectCode(run: Promise<unknown>, code: string): Promise<void> {
  let failure: unknown
  try {
    await run
  } catch (error) {
    failure = error
  }
  expect(failure).toMatchObject({ code })
}

describe('resolveFigureEvidence gate', () => {
  it('does nothing when the gate is off or no acceptance ref is supplied', async () => {
    await expect(resolveFigureEvidence(
      input(),
      options({ figureEvidenceGate: 'off' }),
      '/tmp/case-1',
      signal,
    )).resolves.toEqual({ warnings: [] })
    await expect(resolveFigureEvidence(
      bareInput(),
      options({ figureEvidenceGate: 'warning' }),
      '/tmp/case-1',
      signal,
    )).resolves.toEqual({ warnings: [] })
    await expect(resolveFigureEvidence(
      bareInput(),
      options(),
      '/tmp/case-1',
      signal,
    )).resolves.toEqual({ warnings: [] })
  })

  it('defaults to error and evaluates every draft figure', async () => {
    await expectCode(resolveFigureEvidence(
      input(),
      options({
        workRoot: '/tmp',
        figureCapabilities: () => providers(),
      }),
      '/tmp/work',
      signal,
    ), 'figure_evidence_rejected')
  })

  it('rejects failed or unassessed case checks under the error gate and reports them under warning', async () => {
    const failing = providers({
      caseChecks: {
        verify: () => Promise.resolve({
          checks: caseChecks('failed'),
          consistent: true,
          issues: [{ code: 'check-failed', check: 'setConsistency', message: '跨图一致性未通过' }],
        }),
      },
    })
    await expectCode(resolveFigureEvidence(
      input(),
      options({ workRoot: '/tmp', figureCapabilities: () => failing }),
      '/tmp/work',
      signal,
    ), 'figure_evidence_rejected')
    const warned = await resolveFigureEvidence(
      input(),
      options({ workRoot: '/tmp', figureCapabilities: () => failing, figureEvidenceGate: 'warning' }),
      '/tmp/work',
      signal,
    )
    expect(warned.warnings.some(warning => warning.includes('附图案级检查'))).toBe(true)
  })

  it('rejects a draft with figures but no acceptance ref under the default gate', async () => {
    const noRef = input()
    delete noRef.acceptanceRef
    await expectCode(resolveFigureEvidence(
      noRef,
      options(),
      '/tmp/work',
      signal,
    ), 'figure_evidence_rejected')
    const warned = await resolveFigureEvidence(
      noRef,
      options({ figureEvidenceGate: 'warning' }),
      '/tmp/work',
      signal,
    )
    expect(warned.warnings[0]).toContain('必须给出案件级 acceptance_ref')
  })

  it('evaluates a single figure without an explicit figure number', async () => {
    const value = formalV2()
    try {
      const outcome = await evaluateFigureEvidence({
        caseDir: value.dir,
        acceptanceRef,
        sourcePaths: [value.svgPath],
        gate: 'warning',
        providers: providers({
          read: () => Promise.resolve(readResult(record({ status: 'pending' }), value.v2)),
        }),
        signal,
      })
      expect(outcome.summary?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed' }))
    } finally {
      rmSync(value.dir, { recursive: true, force: true })
    }
  })

  it('reports an accepted figure number that the draft does not carry', async () => {
    const warned = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({
          read: () => Promise.resolve(readResult(record({ status: 'pending' }), { ...artifact(), figureNumber: 2 })),
        }),
      }),
      '/tmp/work',
      signal,
    )
    expect(warned.warnings.join('\n')).toContain('在草案中没有对应附图')
  })

  it('reports an unresolved case directory and rejects it under error', async () => {
    const unresolved = await resolveFigureEvidence(
      inputWithoutCase(),
      options({ figureEvidenceGate: 'warning' }),
      '/tmp/elsewhere',
      signal,
    )
    expect(unresolved.warnings[0]).toContain('acceptance_ref')
    await expectCode(resolveFigureEvidence(
      inputWithoutCase(),
      options({ figureEvidenceGate: 'error' }),
      '/tmp/elsewhere',
      signal,
    ), 'invalid_tool_input')
  })

  it('reports a missing provider and rejects it under error', async () => {
    const missing = await resolveFigureEvidence(
      input(),
      options({ figureEvidenceGate: 'warning', workRoot: '/tmp' }),
      '/tmp/work',
      signal,
    )
    expect(missing.warnings[0]).toContain('patentFigureCapabilities')
    await expectCode(resolveFigureEvidence(
      input(),
      options({ figureEvidenceGate: 'error', workRoot: '/tmp' }),
      '/tmp/work',
      signal,
    ), 'setup_required')
  })

  it('maps reader failures and preserves a capability code under error', async () => {
    const failed = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({ read: () => Promise.reject(new Error('boom')) }),
      }),
      '/tmp/work',
      signal,
    )
    expect(failed.warnings[0]).toContain('boom')
    const nonErrorReason = { toString: () => 'reader-string' }
    const nonError = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises the non-Error failure branch
        figureCapabilities: () => providers({ read: () => Promise.reject(nonErrorReason) }),
      }),
      '/tmp/work',
      signal,
    )
    expect(nonError.warnings[0]).toContain('reader-string')
    await expectCode(resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'error',
        workRoot: '/tmp',
        figureCapabilities: () => providers({
          read: () => Promise.reject(new FigureCapabilityError('artifact-unreadable', 'gone')),
        }),
      }),
      '/tmp/work',
      signal,
    ), 'artifact-unreadable')
    await expectCode(resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'error',
        workRoot: '/tmp',
        figureCapabilities: () => providers({ read: () => Promise.reject(new Error('plain')) }),
      }),
      '/tmp/work',
      signal,
    ), 'figure_evidence_rejected')
  })

  it('maps verification failures under warning', async () => {
    const failed = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({ verify: () => Promise.reject(new Error('verify-boom')) }),
      }),
      '/tmp/work',
      signal,
    )
    expect(failed.warnings[0]).toContain('verify-boom')
  })
})

describe('resolveFigureEvidence review and approval', () => {
  it('reports pending, approved-without-receipt, rejected, and failed approval branches', async () => {
    const pending = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({ read: () => Promise.resolve(readResult(record({ status: 'pending' }))) }),
      }),
      '/tmp/work',
      signal,
    )
    expect(pending.summary?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed' }))
    // 待复核本身记 not_assessed，warning 下同样进入提示；草案缺少对应附图是另一条提示，不在这里断言。
    expect(pending.warnings.some(warning => warning.includes('人工复核尚未完成'))).toBe(true)

    const noReceipt = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({ read: () => Promise.resolve(readResult(record({ status: 'approved' }))) }),
      }),
      '/tmp/work',
      signal,
    )
    expect(noReceipt.summary?.issues).toContainEqual(expect.objectContaining({ code: 'content-mismatch' }))

    const rejected = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({ read: () => Promise.resolve(readResult(record({ status: 'rejected' }))) }),
      }),
      '/tmp/work',
      signal,
    )
    expect(rejected.summary?.issues).toContainEqual(expect.objectContaining({ code: 'approval-rejected' }))
  })

  it('turns approval failures into issues and rejects blocking issues under error', async () => {
    const receipt = { status: 'approved' as const, approvalReceiptRef: receiptRef }
    const capabilityFailure = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({
          read: () => Promise.resolve(readResult(record(receipt))),
          approvals: () => Promise.reject(new FigureCapabilityError('digest-mismatch', 'stale')),
        }),
      }),
      '/tmp/work',
      signal,
    )
    expect(capabilityFailure.summary?.issues).toContainEqual(expect.objectContaining({ code: 'digest-mismatch' }))
    expect(capabilityFailure.summary?.approvalReceiptRef).toBe(receiptRef)

    const genericFailure = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({
          read: () => Promise.resolve(readResult(record(receipt))),
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises the non-Error failure branch
          approvals: () => Promise.reject({ reason: 'not-an-error' }),
        }),
      }),
      '/tmp/work',
      signal,
    )
    expect(genericFailure.summary?.issues).toContainEqual(expect.objectContaining({ code: 'approval-rejected' }))

    const errorFailure = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({
          read: () => Promise.resolve(readResult(record(receipt))),
          approvals: () => Promise.reject(new Error('approval-boom')),
        }),
      }),
      '/tmp/work',
      signal,
    )
    expect(errorFailure.summary?.issues).toContainEqual(expect.objectContaining({
      code: 'approval-rejected',
      check: 'manual-review',
      figureNumber: 1,
      message: '图 1：approval-boom',
    }))

    await expectCode(resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'error',
        workRoot: '/tmp',
        figureCapabilities: () => providers({
          read: () => Promise.resolve(readResult(record(receipt))),
          approvals: () => Promise.reject(new FigureCapabilityError('digest-mismatch', 'stale')),
        }),
      }),
      '/tmp/work',
      signal,
    ), 'figure_evidence_rejected')
  })

  it('rejects a result that is inconsistent while all issues are empty', async () => {
    const { dir, svgPath, v2 } = formalV2()
    try {
      await expectCode(resolveFigureEvidence(
        input({ content: { abstract: [], claims: [], specification: [], figures: [svgPath] } }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), v2)),
            verify: () => Promise.resolve({ checks: checks(), consistent: false, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('lists blocking issues when the result is inconsistent', async () => {
    const { dir, svgPath, v2 } = formalV2()
    try {
      await expectCode(resolveFigureEvidence(
        input({ content: { abstract: [], claims: [], specification: [], figures: [svgPath] } }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), v2)),
            verify: () => Promise.resolve({
              checks: checks(),
              consistent: false,
              issues: [{ code: 'content-mismatch', check: 'renderCheck', message: '重算差异' }],
            }),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a legacy v1 artifact under the formal gate', async () => {
    await expectCode(resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'error',
        workRoot: '/tmp',
        figureCapabilities: () => providers(),
      }),
      '/tmp/work',
      signal,
    ), 'figure_evidence_rejected')
  })

  it('rejects a v2 artifact without geometryContent or supportingEvidence under the formal gate', async () => {
    const v2 = {
      ...artifact(),
      version: 2,
      supportingEvidence: [],
      digests: { ...artifact().digests, caseSemanticDigest: '8'.repeat(64) },
    } as never
    await expectCode(resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'error',
        workRoot: '/tmp',
        figureCapabilities: () => providers({
          read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), v2)),
        }),
      }),
      '/tmp/work',
      signal,
    ), 'figure_evidence_rejected')
  })

  it('accepts a v2 artifact with re-readable evidence under the formal gate', async () => {
    const { dir, svgPath, v2 } = formalV2()
    try {
      const result = await resolveFigureEvidence(
        input({ content: { abstract: [], claims: [], specification: [], figures: [svgPath] } }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), v2)),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(result.summary?.status).toBe('passed')
      expect(result.binding?.artifactRef).toBe(`drawing_artifact@${'7'.repeat(64)}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([
    { status: 'failed' as const },
    { status: 'not_assessed' as const },
  ])('rejects a PDIR artifact whose $status delivery review is otherwise consistent', async ({ status }) => {
    const { dir, svgPath, v2 } = formalV2()
    const withDelivery = { ...checks(), deliveryReview: report(status) }
    try {
      await expectCode(resolveFigureEvidence(
        input({ content: { abstract: [], claims: [], specification: [], figures: [svgPath] } }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult({
              ...record({ status: 'approved', approvalReceiptRef: receiptRef }),
              checks: withDelivery,
            }, v2)),
            verify: () => Promise.resolve({ checks: withDelivery, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a v2 artifact whose evidence check is not assessed', async () => {
    const { dir, svgPath, v2 } = formalV2()
    try {
      await expectCode(resolveFigureEvidence(
        input({ content: { abstract: [], claims: [], specification: [], figures: [svgPath] } }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), v2)),
            verify: () => Promise.resolve({
              checks: { ...checks(), evidenceCheck: { ...report('not_assessed'), objects: [] } },
              consistent: true,
              issues: [],
            }),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not block a v2 artifact whose figure has no evidence objects', async () => {
    const { dir, svgPath, v2 } = formalV2()
    try {
      const result = await resolveFigureEvidence(
        input({ content: { abstract: [], claims: [], specification: [], figures: [svgPath] } }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), v2)),
            verify: () => Promise.resolve({
              checks: { ...checks(), evidenceCheck: { ...report('not_applicable'), objects: [] } },
              consistent: true,
              issues: [],
            }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(result.summary?.status).toBe('passed')
      expect(result.summary?.issues).not.toContainEqual(expect.objectContaining({ check: 'evidenceCheck' }))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('binds a v2 artifact to its case semantic digest', async () => {
    let expected: unknown
    const v2 = {
      ...artifact(),
      version: 2,
      digests: { ...artifact().digests, caseSemanticDigest: '8'.repeat(64) },
    } as never
    const result = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({
          read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), v2)),
          approvals: (request) => {
            expected = request.expected
            return Promise.resolve({ receiptRef, issuer: 'host', decision: 'approved' as const })
          },
        }),
      }),
      '/tmp/work',
      signal,
    )
    expect(result.summary?.status).toBe('passed')
    expect(expected).toMatchObject({
      scope: 'figure-delivery',
      artifactDigest: '3'.repeat(64),
      semanticDigest: '8'.repeat(64),
      deliveredSvgSha256: '5'.repeat(64),
    })
  })
})

describe('basic figure evidence grade', () => {
  const deliveryReview: FigureCheckReport = {
    status: 'passed',
    findings: [],
    assessmentIssues: [],
    summary: '交付复核无阻断项。',
  }
  const basicChecks: FigureChecks = { ...checks(), deliveryReview }

  function basicRecord(
    overrides: Partial<FigureAcceptanceRecord> = {},
  ): FigureAcceptanceRecord {
    return {
      ...record({ status: 'approved', approvalReceiptRef: receiptRef }),
      version: 2,
      evidenceGrade: 'basic',
      checks: basicChecks,
      ...overrides,
    }
  }

  it('accepts a basic legacy artifact under the error gate and exposes its grade', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-basic-grade-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const sha = createHash('sha256').update('<svg/>').digest('hex')
    const drawing: LegacyDrawingArtifact = {
      ...artifact(1),
      chain: { checkedSvgSha256: sha, deliveredSvgSha256: sha },
    }
    try {
      const result = await resolveFigureEvidence(
        input({ content: { abstract: [], claims: [], specification: [], figures: [svg] } }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(basicRecord(), drawing)),
            verify: () => Promise.resolve({ checks: basicChecks, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(result.summary).toMatchObject({
        evidenceGrade: 'basic',
        status: 'passed',
        consistent: true,
        manualReview: 'approved',
        issues: [],
      })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects a basic record missing deliveryReview and one whose checks failed', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-basic-grade-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const sha = createHash('sha256').update('<svg/>').digest('hex')
    const drawing: LegacyDrawingArtifact = {
      ...artifact(1),
      chain: { checkedSvgSha256: sha, deliveredSvgSha256: sha },
    }
    const content = { abstract: [], claims: [], specification: [], figures: [svg] }
    try {
      const missingChecks: FigureChecks = checks()
      const missing = await resolveFigureEvidence(
        input({ content }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(basicRecord({ checks: missingChecks }), drawing)),
            verify: () => Promise.resolve({ checks: missingChecks, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(missing.summary?.evidenceGrade).toBe('basic')
      expect(missing.summary?.status).toBe('not_assessed')
      expect(missing.summary?.issues).toContainEqual(expect.objectContaining({
        code: 'not-assessed',
        check: 'aggregate',
      }))

      const failedChecks: FigureChecks = {
        ...basicChecks,
        renderCheck: report('failed'),
      }
      await expectCode(resolveFigureEvidence(
        input({ content }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(basicRecord({ checks: failedChecks }), drawing)),
            verify: () => Promise.resolve({
              checks: failedChecks,
              consistent: true,
              issues: [{ code: 'not-assessed', check: 'renderCheck', message: '未评估' }],
            }),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')

      const pending = await resolveFigureEvidence(
        input({ content }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(
              basicRecord({ manualReview: { status: 'pending' } }),
              drawing,
            )),
            verify: () => Promise.resolve({ checks: basicChecks, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(pending.warnings).toContainEqual(expect.stringContaining('人工复核尚未完成'))

      const rejected = await resolveFigureEvidence(
        input({ content }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(
              basicRecord({ manualReview: { status: 'rejected' } }),
              drawing,
            )),
            verify: () => Promise.resolve({ checks: basicChecks, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(rejected.warnings).toContainEqual(expect.stringContaining('结论为 rejected'))

      const missingReceipt = await resolveFigureEvidence(
        input({ content }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(
              basicRecord({ manualReview: { status: 'approved' } }),
              drawing,
            )),
            verify: () => Promise.resolve({ checks: basicChecks, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(missingReceipt.warnings).toContainEqual(expect.stringContaining('没有 approvalReceiptRef'))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})

describe('evaluateFigureEvidence figure number forwarding', () => {
  it('forwards an explicit figure number and omits it when absent', async () => {
    const requests: { caseDir: string; acceptanceRef: string; figureNumber?: number }[] = []
    const capture = providers({
      read: (request) => {
        requests.push(request)
        return Promise.resolve(readResult(
          record({ status: 'pending' }),
          { ...artifact(), figureNumber: request.figureNumber ?? 1 },
        ))
      },
    })
    const explicit = await evaluateFigureEvidence({
      caseDir: '/abs/case-1',
      acceptanceRef,
      figureNumber: 2,
      sourcePaths: ['placeholder.svg'],
      gate: 'warning',
      providers: capture,
      signal,
    })
    expect(requests.at(-1)).toEqual({ caseDir: '/abs/case-1', acceptanceRef, figureNumber: 2 })
    expect(explicit.summary?.figureNumber).toBe(2)

    const implicit = await evaluateFigureEvidence({
      caseDir: '/abs/case-1',
      acceptanceRef,
      sourcePaths: ['placeholder.svg'],
      gate: 'warning',
      providers: capture,
      signal,
    })
    expect(requests.at(-1)).toEqual({ caseDir: '/abs/case-1', acceptanceRef })
    expect(implicit.summary?.figureNumber).toBe(1)
  })

  it('evaluates every draft figure with its explicit figure number', async () => {
    const seen: number[] = []
    const outcome = await resolveFigureEvidence(
      input({ content: { abstract: [], claims: [], specification: [], figures: ['a.svg', 'b.svg'] } }),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers({
          read: (request) => {
            const figureNumber = request.figureNumber ?? 1
            seen.push(figureNumber)
            return Promise.resolve(readResult(record({ status: 'pending' }), { ...artifact(), figureNumber }))
          },
        }),
      }),
      '/tmp/work',
      signal,
    )
    expect(seen).toEqual([1, 2])
    expect(outcome.summaries?.map(summary => summary.figureNumber)).toEqual([1, 2])
  })
})

describe('resolveFigureEvidence case directory', () => {
  it('resolves workRoot, absolute, nested, cwd, and unresolved paths', async () => {
    const seen: string[] = []
    const capture = () => providers({
      read: (request) => {
        seen.push(request.caseDir)
        return Promise.resolve(readResult())
      },
    })
    const run = async (value: BuildFilingInput, engine: BuildEngineOptions, cwd: string) => {
      await resolveFigureEvidence(value, engine, cwd, signal)
    }

    await run(input(), options({ figureEvidenceGate: 'warning', workRoot: 'cases', figureCapabilities: () => capture() }), '/tmp/work')
    expect(seen.at(-1)).toBe('/tmp/work/cases/case-1')

    await run(input({ caseId: '/abs/case-1' }), options({ figureEvidenceGate: 'warning', allowCasePath: true, figureCapabilities: () => capture() }), '/tmp/work')
    expect(seen.at(-1)).toBe('/abs/case-1')

    await run(input({ caseId: 'nested/case-1' }), options({ figureEvidenceGate: 'warning', allowCasePath: true, figureCapabilities: () => capture() }), '/tmp/work')
    expect(seen.at(-1)).toBe('/tmp/work/nested/case-1')

    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-figure-case-'))
    try {
      writeFileSync(join(caseDir, '_matter-log.md'), '# log\n')
      await run(
        input({ caseId: basename(caseDir) }),
        options({ figureEvidenceGate: 'warning', figureCapabilities: () => capture() }),
        caseDir,
      )
      expect(seen.at(-1)).toBe(caseDir)
    } finally {
      rmSync(caseDir, { recursive: true, force: true })
    }

    await run(input(), options({ figureEvidenceGate: 'warning', figureCapabilities: () => capture() }), '/tmp/work')
    expect((await resolveFigureEvidence(
      input(),
      options({ figureEvidenceGate: 'warning', figureCapabilities: () => capture() }),
      '/tmp/work',
      signal,
    )).warnings[0]).toContain('acceptance_ref')
  })
})

describe('resolveFigureEvidence source binding', () => {
  const sha = (value: string): string => createHash('sha256').update(value).digest('hex')

  /** 一份带草案附图的内容模型。 */
  function contentWith(figure: string) {
    return { abstract: [], claims: [], specification: [], figures: [figure] }
  }

  /** 把 artifact 的链路换成指定摘要。 */
  function withChain(chain: LegacyDrawingArtifact['chain']): LegacyDrawingArtifact {
    return { ...artifact(), chain }
  }

  it('passes swapped figures with synchronized numbers and bindings, and locates each unsynchronized figure', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const svgA = join(work, 'figA.svg')
    const svgB = join(work, 'figB.svg')
    writeFileSync(svgA, '<svg id="A"/>')
    writeFileSync(svgB, '<svg id="B"/>')
    const basicChecksKnown = { ...checks(), deliveryReview: report('passed') }
    const basicRecord = {
      ...record({ status: 'approved', approvalReceiptRef: receiptRef }),
      version: 2 as const,
      evidenceGrade: 'basic' as const,
      checks: basicChecksKnown,
    }
    const artifactFor = (figureNumber: number, svgPath: string) => ({
      ...artifact(),
      figureNumber,
      chain: { checkedSvgSha256: sha(readFileSync(svgPath, 'utf8')), deliveredSvgSha256: sha(readFileSync(svgPath, 'utf8')) },
    })
    try {
      const draft = input({ content: { abstract: [], claims: [], specification: [], figures: [svgB, svgA] } })
      const synced = await resolveFigureEvidence(
        draft,
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: request => Promise.resolve(readResult(
              basicRecord,
              request.figureNumber === 1 ? artifactFor(1, svgB) : artifactFor(2, svgA),
            )),
            verify: () => Promise.resolve({ checks: basicChecksKnown, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(synced.warnings).toEqual([])
      expect(synced.bindings?.map(binding => binding.sourcePath)).toEqual([svgB, svgA])

      const unsynced = await resolveFigureEvidence(
        draft,
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: request => Promise.resolve(readResult(
              basicRecord,
              request.figureNumber === 1 ? artifactFor(1, svgA) : artifactFor(2, svgB),
            )),
            verify: () => Promise.resolve({ checks: basicChecksKnown, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      const joined = unsynced.warnings.join('\n')
      expect(joined).toContain('figure-source：图 1：')
      expect(joined).toContain('figure-source：图 2：')

      let errorMessage = ''
      try {
        await resolveFigureEvidence(
          draft,
          options({
            figureEvidenceGate: 'error',
            workRoot: '/tmp',
            figureCapabilities: () => providers({
              read: request => Promise.resolve(readResult(
                basicRecord,
                request.figureNumber === 1 ? artifactFor(1, svgA) : artifactFor(2, svgB),
              )),
              verify: () => Promise.resolve({ checks: basicChecksKnown, consistent: true, issues: [] }),
            }),
          }),
          '/tmp/work',
          signal,
        )
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : String(error)
      }
      expect(errorMessage).toContain('图 1')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('binds an SVG draft figure to the artifact delivered digest', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const digest = sha('<svg/>')
    try {
      const result = await resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(
              record({ status: 'approved', approvalReceiptRef: receiptRef }),
              withChain({ checkedSvgSha256: sha('checked'), deliveredSvgSha256: digest }),
            )),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(result.binding).toMatchObject({
        acceptanceRef,
        artifactRef: `drawing_artifact@${'7'.repeat(64)}`,
        recordDigest: '6'.repeat(64),
        figureIndex: 0,
        sourcePath: svg,
        sourceSha256: digest,
        sourceKind: 'svg',
      })
      expect(result.warnings).toEqual([])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects a draft SVG whose bytes differ from the artifact', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    try {
      const drawing = withChain({ checkedSvgSha256: sha('other'), deliveredSvgSha256: sha('other') })
      const warn = await resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'pending' }), drawing)),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(warn.binding).toBeUndefined()
      expect(warn.warnings).toContainEqual(expect.stringContaining('不一致'))
      // checked 摘要覆盖的是复核字节，交付只认 delivered；两者不同时不能拿 checked 放行。
      const checkedOnly = await resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(
              record({ status: 'pending' }),
              withChain({ checkedSvgSha256: sha('<svg/>'), deliveredSvgSha256: sha('other') }),
            )),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(checkedOnly.binding).toBeUndefined()
      expect(checkedOnly.warnings).toContainEqual(expect.stringContaining('不一致'))
      await expectCode(resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), drawing)),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('binds a raster draft figure when the artifact records rasterSha256', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const png = join(work, 'fig1.png')
    writeFileSync(png, 'png')
    try {
      const result = await resolveFigureEvidence(
        input({ content: contentWith(png) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(
              record({ status: 'approved', approvalReceiptRef: receiptRef }),
              withChain({ checkedSvgSha256: sha('svg'), deliveredSvgSha256: sha('svg'), rasterSha256: sha('png') }),
            )),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(result.binding).toMatchObject({ sourceKind: 'raster', sourceSha256: sha('png') })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('records a raster without a recorded digest as not assessed', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const png = join(work, 'fig1.png')
    writeFileSync(png, 'png')
    try {
      const result = await resolveFigureEvidence(
        input({ content: contentWith(png) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(
              record({ status: 'approved', approvalReceiptRef: receiptRef }),
              withChain({ checkedSvgSha256: sha('svg'), deliveredSvgSha256: sha('svg') }),
            )),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(result.binding).toBeUndefined()
      expect(result.summary?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed', check: 'figure-source', figureNumber: 1 }))
      expect(result.warnings).toContainEqual(expect.stringContaining('figure-source：图 1：草案附图'))
      expect(result.warnings.join('\n')).toContain('无法核对源图')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('reports a missing or unreadable draft figure', async () => {
    const missing = await resolveFigureEvidence(
      input(),
      options({
        figureEvidenceGate: 'warning',
        workRoot: '/tmp',
        figureCapabilities: () => providers(),
      }),
      '/tmp/work',
      signal,
    )
    expect(missing.summary?.issues).toContainEqual(expect.objectContaining({ code: 'content-mismatch', check: 'figure-source' }))

    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    try {
      const unreadable = await resolveFigureEvidence(
        input({ content: contentWith(join(work, 'absent.svg')) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers(),
        }),
        '/tmp/work',
        signal,
      )
      expect(unreadable.summary?.issues).toContainEqual(expect.objectContaining({ code: 'content-mismatch', check: 'figure-source' }))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects pending review and unassessed checks under the error gate', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const drawing = withChain({ checkedSvgSha256: sha('<svg/>'), deliveredSvgSha256: sha('<svg/>') })
    try {
      await expectCode(resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'pending' }), drawing)),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')

      const manual = {
        ...checks(),
        renderCheck: {
          status: 'not_assessed' as const,
          findings: [{ check: 'manual', severity: 'manual' as const, message: '需人工判断' }],
          assessmentIssues: [],
          summary: '需人工判断',
        },
      }
      await expectCode(resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), drawing)),
            verify: () => Promise.resolve({ checks: manual, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })


  it('ignores a handwritten approvalSource string', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const drawing = withChain({ checkedSvgSha256: sha('<svg/>'), deliveredSvgSha256: sha('<svg/>') })
    // 手写字符串不是审批证据：复核状态只认 manualReview 与宿主 receipt。
    const handwritten: FigureAcceptanceRecord & { readonly approvalSource: string } = {
      ...record({ status: 'pending' }),
      approvalSource: 'user',
    }
    try {
      const warned = await resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(handwritten, drawing)),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(warned.summary?.manualReview).toBe('pending')
      expect(warned.summary?.approvalReceiptRef).toBeUndefined()
      expect(warned.summary?.issues).toContainEqual(expect.objectContaining({
        code: 'not-assessed',
        check: 'manual-review',
      }))
      await expectCode(resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(handwritten, drawing)),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('adds an aggregate not-assessed issue when only a manual finding blocks', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const drawing = withChain({ checkedSvgSha256: sha('<svg/>'), deliveredSvgSha256: sha('<svg/>') })
    const manual = {
      ...checks(),
      renderCheck: {
        status: 'not_assessed' as const,
        findings: [{ check: 'manual', severity: 'manual' as const, message: '需人工判断' }],
        assessmentIssues: [],
        summary: '需人工判断',
      },
    }
    try {
      const result = await resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), drawing)),
            verify: () => Promise.resolve({ checks: manual, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(result.summary?.status).toBe('not_assessed')
      expect(result.summary?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed', check: 'aggregate' }))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects an inconsistent result with no computed issues under the error gate', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const drawing = withChain({ checkedSvgSha256: sha('<svg/>'), deliveredSvgSha256: sha('<svg/>') })
    try {
      await expectCode(resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), drawing)),
            verify: () => Promise.resolve({ checks: checks(), consistent: false, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })


  it('keeps a not-assessed aggregate alongside another blocking issue', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-binding-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg/>')
    const drawing = withChain({ checkedSvgSha256: sha('<svg/>'), deliveredSvgSha256: sha('<svg/>') })
    const manual = {
      ...checks(),
      renderCheck: {
        status: 'not_assessed' as const,
        findings: [{ check: 'manual', severity: 'manual' as const, message: '需人工判断' }],
        assessmentIssues: [],
        summary: '需人工判断',
      },
    }
    try {
      const result = await resolveFigureEvidence(
        input({ content: contentWith(svg) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'rejected' }), drawing)),
            verify: () => Promise.resolve({ checks: manual, consistent: true, issues: [] }),
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(result.summary?.issues).toContainEqual(expect.objectContaining({ code: 'approval-rejected' }))
      expect(result.summary?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed', check: 'aggregate' }))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})

describe('resolveFigureEvidence case-check gate', () => {
  function formalContent(svgPath: string): BuildFilingInput['content'] {
    return { abstract: [], claims: [], specification: [], figures: [svgPath] }
  }

  it('runs case checks when one figure is basic and reports the conflicting figure', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-figure-mixed-'))
    const svgBasic = join(work, 'fig1.svg')
    const svgPdir = join(work, 'fig2.svg')
    writeFileSync(svgBasic, '<svg id="basic"/>')
    writeFileSync(svgPdir, '<svg id="pdir"/>')
    const sha = (value: string): string => createHash('sha256').update(value).digest('hex')
    const basicChecks = { ...checks(), deliveryReview: report('passed') }
    const basicRecord = {
      ...record({ status: 'approved', approvalReceiptRef: receiptRef }),
      version: 2 as const,
      evidenceGrade: 'basic' as const,
      checks: basicChecks,
    }
    const pdirRecord = {
      ...record({ status: 'approved', approvalReceiptRef: receiptRef }),
      version: 2 as const,
      evidenceGrade: 'pdir' as const,
      checks: checks(),
    }
    const basicArtifact: VersionedDrawingArtifact = {
      ...artifact(),
      chain: { checkedSvgSha256: sha('<svg id="basic"/>'), deliveredSvgSha256: sha('<svg id="basic"/>') },
    }
    const pdirBase = formalV2()
    const pdirArtifact: VersionedDrawingArtifact = {
      ...pdirBase.v2,
      figureNumber: 2,
      chain: { checkedSvgSha256: sha('<svg id="pdir"/>'), deliveredSvgSha256: sha('<svg id="pdir"/>') },
    }
    let caseCheckCalls = 0
    const caseChecksWithConflict = {
      verify: () => {
        caseCheckCalls += 1
        return Promise.resolve({
          checks: caseChecks('failed'),
          consistent: true,
          issues: [{
            code: 'check-failed' as const,
            check: 'setConsistency',
            figureNumber: 2,
            message: '图 2：跨图标记冲突',
          }],
        })
      },
    }
    try {
      const content = { abstract: [], claims: [], specification: [], figures: [svgBasic, svgPdir] }
      const warned = await resolveFigureEvidence(
        input({ content }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: request => Promise.resolve(readResult(
              request.figureNumber === 1 ? basicRecord : pdirRecord,
              request.figureNumber === 1 ? basicArtifact : pdirArtifact,
            )),
            verify: request => Promise.resolve({
              checks: request.record.version === 2 && request.record.evidenceGrade === 'basic'
                ? basicChecks
                : checks(),
              consistent: true,
              issues: [],
            }),
            caseChecks: caseChecksWithConflict,
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(caseCheckCalls).toBe(1)
      expect(warned.warnings).toContainEqual(expect.stringContaining('图 2：跨图标记冲突'))
      await expectCode(resolveFigureEvidence(
        input({ content }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: request => Promise.resolve(readResult(
              request.figureNumber === 1 ? basicRecord : pdirRecord,
              request.figureNumber === 1 ? basicArtifact : pdirArtifact,
            )),
            verify: request => Promise.resolve({
              checks: request.record.version === 2 && request.record.evidenceGrade === 'basic'
                ? basicChecks
                : checks(),
              consistent: true,
              issues: [],
            }),
            caseChecks: caseChecksWithConflict,
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
      expect(caseCheckCalls).toBe(2)
    } finally {
      rmSync(work, { recursive: true, force: true })
      rmSync(pdirBase.dir, { recursive: true, force: true })
    }
  })

  it('reports a missing caseChecks provider under warning and rejects it under error', async () => {
    const value = formalV2()
    try {
      const { caseChecks: _omitted, ...withoutCaseChecks } = providers({
        read: () => Promise.resolve(readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), value.v2)),
      })
      const warned = await resolveFigureEvidence(
        input({ content: formalContent(value.svgPath) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => withoutCaseChecks,
        }),
        '/tmp/work',
        signal,
      )
      expect(warned.warnings).toContainEqual(expect.stringContaining('caseChecks'))
      await expectCode(resolveFigureEvidence(
        input({ content: formalContent(value.svgPath) }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => withoutCaseChecks,
        }),
        '/tmp/work',
        signal,
      ), 'setup_required')
    } finally {
      rmSync(value.dir, { recursive: true, force: true })
    }
  })

  it('reports case-check verifier failures and rejects failed case-check issues', async () => {
    const value = formalV2()
    try {
      const baseRead = () => Promise.resolve(
        readResult(record({ status: 'approved', approvalReceiptRef: receiptRef }), value.v2),
      )
      const failed = await resolveFigureEvidence(
        input({ content: formalContent(value.svgPath) }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: baseRead,
            caseChecks: {
              verify: () => Promise.reject(new FigureCapabilityError('digest-mismatch', 'case-stale')),
            },
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(failed.warnings).toContainEqual(expect.stringContaining('附图案级检查重算失败：case-stale'))

      await expectCode(resolveFigureEvidence(
        input({ content: formalContent(value.svgPath) }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: baseRead,
            caseChecks: {
              verify: () => Promise.reject(new FigureCapabilityError('digest-mismatch', 'case-stale')),
            },
          }),
        }),
        '/tmp/work',
        signal,
      ), 'digest-mismatch')

      await expectCode(resolveFigureEvidence(
        input({ content: formalContent(value.svgPath) }),
        options({
          figureEvidenceGate: 'error',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: baseRead,
            caseChecks: {
              verify: () => Promise.resolve({
                checks: caseChecks(),
                consistent: true,
                issues: [{
                  code: 'content-mismatch',
                  check: 'setConsistency',
                  message: '跨图不一致',
                }],
              }),
            },
          }),
        }),
        '/tmp/work',
        signal,
      ), 'figure_evidence_rejected')
    } finally {
      rmSync(value.dir, { recursive: true, force: true })
    }
  })
})

describe('evaluateFigureEvidence application type and localization branches', () => {
  const base = artifact()
  const v2WithType = (applicationType: 'invention' | 'utility_model'): VersionedDrawingArtifact => ({
    ...base,
    version: 2,
    pdir: { document: { applicationType } },
  }) as never

  function evaluatedRecord(overrides: Record<string, unknown> = {}): FigureAcceptanceRecord {
    return { ...record({ status: 'pending' }), ...overrides }
  }

  it('labels an unnumbered artifact read failure', async () => {
    const outcome = await evaluateFigureEvidence({
      caseDir: '/tmp/case-1',
      acceptanceRef,
      sourcePaths: [],
      gate: 'warning',
      providers: providers({ read: () => Promise.reject(new Error('boom')) }),
      signal,
    })
    expect(outcome.warnings).toContain('验收记录不可读：boom')
  })

  it('reports application type mismatches and missing declaration', async () => {
    const mismatch = await evaluateFigureEvidence({
      caseDir: '/tmp/case-1',
      acceptanceRef,
      sourcePaths: [],
      gate: 'warning',
      providers: providers({
        read: () => Promise.resolve(
          readResult(evaluatedRecord({ applicationType: 'utility_model' }), v2WithType('invention')),
        ),
      }),
      signal,
    })
    expect(mismatch.summary?.issues).toContainEqual(
      expect.objectContaining({ code: 'content-mismatch', check: 'applicationType' }),
    )
    expect(mismatch.summary?.issues.find(issue => issue.check === 'applicationType')?.message)
      .toContain('申请类型 utility_model 与 artifact 的 PDIR 申请类型 invention 不一致')

    const missing = await evaluateFigureEvidence({
      caseDir: '/tmp/case-1',
      acceptanceRef,
      sourcePaths: [],
      gate: 'warning',
      providers: providers({
        read: () => Promise.resolve(readResult(evaluatedRecord(), v2WithType('utility_model'))),
      }),
      signal,
    })
    expect(missing.summary?.issues).toContainEqual(
      expect.objectContaining({ code: 'not-assessed', check: 'applicationType' }),
    )

    const criteriaMismatch = await evaluateFigureEvidence({
      caseDir: '/tmp/case-1',
      acceptanceRef,
      sourcePaths: [],
      gate: 'warning',
      providers: providers({
        read: () => Promise.resolve(readResult(
          evaluatedRecord({ reviewCriteria: { delivery: { patentType: 'utility_model' } } }),
          v2WithType('invention'),
        )),
      }),
      signal,
    })
    expect(criteriaMismatch.summary?.issues).toContainEqual(
      expect.objectContaining({ code: 'content-mismatch', check: 'applicationType' }),
    )
    expect(criteriaMismatch.summary?.issues.find(issue => issue.check === 'applicationType')?.message)
      .toContain('交付复核申请类型 utility_model 与 artifact 的 PDIR 申请类型 invention 不一致')
  })

  it('keeps an already localized verification issue without duplicating the prefix', async () => {
    const outcome = await evaluateFigureEvidence({
      caseDir: '/tmp/case-1',
      acceptanceRef,
      sourcePaths: [],
      gate: 'warning',
      providers: providers({
        read: () => Promise.resolve(readResult(evaluatedRecord(), base)),
        verify: () => Promise.resolve({
          checks: checks(),
          consistent: true,
          issues: [{ code: 'content-mismatch', check: 'renderCheck', message: '图 1：已有定位' }],
        }),
      }),
      signal,
    })
    expect(outcome.warnings).toContain('附图证据：renderCheck：图 1：已有定位')
  })
})

describe('resolveFigureEvidence case checks inconsistent without issues', () => {
  it('synthesizes an issue when case checks are inconsistent with no findings', async () => {
    const value = formalV2()
    try {
      const outcome = await resolveFigureEvidence(
        input({ content: { abstract: [], claims: [], specification: [], figures: [value.svgPath] } }),
        options({
          figureEvidenceGate: 'warning',
          workRoot: '/tmp',
          figureCapabilities: () => providers({
            read: () => Promise.resolve(readResult(record({ status: 'pending' }), value.v2)),
            caseChecks: {
              verify: () => Promise.resolve({ checks: caseChecks(), consistent: false, issues: [] }),
            },
          }),
        }),
        '/tmp/work',
        signal,
      )
      expect(outcome.warnings).toContainEqual(
        expect.stringContaining('按验收文件与图面事实重算的案级检查与验收记录不一致'),
      )
    } finally {
      rmSync(value.dir, { recursive: true, force: true })
    }
  })
})
