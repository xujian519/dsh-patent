import { describe, expect, it } from 'vitest'
import {
  assertCadAdmissionWaiver,
  cadAdmissionWaiverDigest,
  FigureCapabilityError,
  type ApprovalReceiptVerifier,
  type CadAdmissionWaiver,
  type CaseId,
} from '@deepseek-ai/dsh-patent-core'
import {
  evaluateCadAdmission,
  resolveCadAdmissionConfig,
} from '../src/figure/cad-admission.ts'
import { verifyAndApplyCadAdmissionWaiver } from '../src/figure/cad-waiver.ts'

const MODEL = 'a'.repeat(64)
const BUNDLE = 'b'.repeat(64)
const MAPPING = 'c'.repeat(64)
const CASE_DIR = '/not-read-by-fake-verifier'

function waiver(overrides: Partial<CadAdmissionWaiver> = {}): CadAdmissionWaiver {
  return {
    schemaVersion: 1,
    scope: { scopeType: 'case', caseId: 'case-waiver' },
    target: { bundleSha256: BUNDLE, modelSha256: MODEL },
    waives: [{ checkId: 'cad-shell-closed', ruleVersion: 1 }],
    reason: '客户书面接受壳体接口开放，下一版修复',
    ...overrides,
  }
}

function report(geometry: { closedShell: boolean; manifold: boolean }) {
  return evaluateCadAdmission({
    purpose: 'formal-structure',
    source: {
      bundleRef: { ref: `cad_source_bundle@${BUNDLE}`, sha256: BUNDLE, mediaType: 'application/json' },
      exportFiles: [{
        source: {
          ref: `figure-sources/${MODEL}.step`,
          sha256: MODEL,
          mediaType: 'model/step',
        },
      }],
    },
    geometry: [{
      modelSha256: MODEL,
      source: { kind: 'host-freecad', implementation: 'freecad-cad-precheck', version: '1.1.3' },
      recomputable: true,
      shapeNull: false,
      isValid: true,
      faces: 6,
      edges: 12,
      closedShell: geometry.closedShell,
      manifold: geometry.manifold,
      volumeMm3: 10,
      boundingBoxMm: [2, 2, 2],
      interferenceVolumeMm3: 0,
      minWallThicknessMm: 2,
    }],
    config: resolveCadAdmissionConfig({
      requireInterferenceCheck: false,
      requireWallThicknessCheck: false,
    }),
  })
}

type ReceiptBehavior = { readonly scope: 'cad-admission-waiver' | 'evidence-confirmation' | 'figure-semantic' } | { readonly error: 'signature-invalid' | 'receipt-ref-mismatch' }

function verifier(receipts: ReadonlyMap<string, ReceiptBehavior>, digest: string): ApprovalReceiptVerifier {
  return {
    async verify(request) {
      const behavior = receipts.get(request.receiptRef)
      if (behavior === undefined) throw new FigureCapabilityError('receipt-ref-mismatch', 'unknown receipt')
      if ('error' in behavior) {
        throw new FigureCapabilityError(behavior.error === 'signature-invalid' ? 'receipt-untrusted-issuer' : 'receipt-ref-mismatch', behavior.error)
      }
      if (behavior.scope !== request.expected.scope) {
        throw new FigureCapabilityError('scope-mismatch', '专用授权范围不符')
      }
      if (request.expected.scope === 'cad-admission-waiver' && request.expected.waiverDigest !== digest) {
        throw new FigureCapabilityError('digest-mismatch', '豁免摘要不符')
      }
      return { receiptRef: request.receiptRef, issuer: 'independent-waiver-authority', decision: 'approved' }
    },
  }
}

const WAIVER_RECEIPT = `figure_review@${'1'.repeat(64)}`

describe('CAD admission waiver', () => {
  it('requires the dedicated scope and accepts only matching digest receipts', async () => {
    const record = waiver()
    const original = report({ closedShell: false, manifold: true })
    const digest = cadAdmissionWaiverDigest(record)
    const checked = await verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: WAIVER_RECEIPT,
      approvals: verifier(new Map([[WAIVER_RECEIPT, { scope: 'cad-admission-waiver' }]]), digest),
      waiver: record,
      report: original,
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL },
    })
    expect(original.status).toBe('failed')
    expect(checked.applied).toBe(true)
    expect(checked.report.status).toBe('passed')
    expect(checked.report.findings).toEqual([
      expect.objectContaining({
        check: 'cad-shell-closed',
        severity: 'blocking',
        waived: true,
        waiverRef: `cad_admission_waiver@${digest}`,
        waiverReceiptRef: WAIVER_RECEIPT,
      }),
    ])
  })

  it.each(['evidence-confirmation', 'figure-semantic'] as const)('rejects a valid %s receipt as a waiver', async (scope) => {
    const record = waiver()
    const receipt = `figure_review@${'2'.repeat(64)}`
    await expect(verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: receipt,
      approvals: verifier(new Map([[receipt, { scope }]]), cadAdmissionWaiverDigest(record)),
      waiver: record,
      report: report({ closedShell: false, manifold: true }),
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL },
    })).rejects.toMatchObject({ code: 'scope-mismatch' })
  })

  it('rejects missing, untrusted-signature and digest-mismatched receipts', async () => {
    const record = waiver()
    const weak = verifier(new Map([[WAIVER_RECEIPT, { error: 'signature-invalid' }]]), cadAdmissionWaiverDigest(record))
    await expect(verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: WAIVER_RECEIPT,
      approvals: weak,
      waiver: record,
      report: report({ closedShell: false, manifold: true }),
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL },
    })).rejects.toMatchObject({ code: 'receipt-untrusted-issuer' })
    await expect(verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: `figure_review@${'9'.repeat(64)}`,
      approvals: verifier(new Map(), cadAdmissionWaiverDigest(record)),
      waiver: record,
      report: report({ closedShell: false, manifold: true }),
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL },
    })).rejects.toMatchObject({ code: 'receipt-ref-mismatch' })
    await expect(verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: WAIVER_RECEIPT,
      approvals: verifier(
        new Map([[WAIVER_RECEIPT, { scope: 'cad-admission-waiver' }]]),
        '0'.repeat(64),
      ),
      waiver: record,
      report: report({ closedShell: false, manifold: true }),
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL },
    })).rejects.toMatchObject({ code: 'digest-mismatch' })
  })

  it('rejects empty and wildcard waiver ranges at the schema boundary', () => {
    expect(() => {
      assertCadAdmissionWaiver({ ...waiver(), waives: [] })
    }).toThrow(/非空数组/u)
    expect(() => {
      assertCadAdmissionWaiver({ ...waiver(), waives: [{ checkId: '*', ruleVersion: 1 }] })
    }).toThrow(/通配符/u)
  })

  it('does not waive an unlisted blocking finding', async () => {
    const record = waiver()
    const result = await verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: WAIVER_RECEIPT,
      approvals: verifier(new Map([[WAIVER_RECEIPT, { scope: 'cad-admission-waiver' }]]), cadAdmissionWaiverDigest(record)),
      waiver: record,
      report: report({ closedShell: false, manifold: false }),
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL },
    })
    expect(result.applied).toBe(true)
    expect(result.report.status).toBe('failed')
    expect(result.report.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'cad-shell-closed', waived: true }),
      expect.objectContaining({ check: 'cad-manifold', severity: 'blocking' }),
    ]))
    expect(result.report.findings.find(finding => finding.check === 'cad-manifold')?.waived).toBeUndefined()
  })

  it('waives only findings attached to the target model in a multi-model report', async () => {
    const other = '9'.repeat(64)
    const record = waiver({ waives: [{ checkId: 'cad-shape-valid', ruleVersion: 1 }] })
    const multi = evaluateCadAdmission({
      purpose: 'formal-assembly',
      source: {
        bundleRef: { ref: `cad_source_bundle@${BUNDLE}`, sha256: BUNDLE, mediaType: 'application/json' },
        exportFiles: [
          { source: { ref: `figure-sources/${MODEL}.step`, sha256: MODEL, mediaType: 'model/step' } },
          { source: { ref: `figure-sources/${other}.step`, sha256: other, mediaType: 'model/step' } },
        ],
      },
      geometry: [MODEL, other].map(modelSha256 => ({
        modelSha256,
        source: { kind: 'host-freecad' as const, implementation: 'freecad-cad-precheck', version: '1.1.3' },
        recomputable: true,
        shapeNull: false,
        isValid: false,
        faces: 6,
        edges: 12,
        closedShell: true,
        manifold: true,
        volumeMm3: 10,
        boundingBoxMm: [2, 2, 2] as const,
        interferenceVolumeMm3: 0,
        minWallThicknessMm: 2,
      })),
      config: resolveCadAdmissionConfig({
        requireInterferenceCheck: false,
        requireWallThicknessCheck: false,
      }),
    })
    const result = await verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: WAIVER_RECEIPT,
      approvals: verifier(new Map([[WAIVER_RECEIPT, { scope: 'cad-admission-waiver' }]]), cadAdmissionWaiverDigest(record)),
      waiver: record,
      report: multi,
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL },
    })
    expect(result.report.status).toBe('failed')
    expect(result.report.findings.find(finding => finding.modelSha256 === MODEL)?.waived).toBe(true)
    expect(result.report.findings.find(finding => finding.modelSha256 === other)?.waived).toBeUndefined()
  })

  it.each([
    ['model', { modelSha256: 'd'.repeat(64) }, 'target-mismatch'],
    ['bundle', { bundleSha256: 'e'.repeat(64) }, 'target-mismatch'],
    ['mapping', { mappingSha256: 'f'.repeat(64) }, 'target-mismatch'],
    ['scope', { scope: { scopeType: 'case' as const, caseId: 'other-case' } }, 'scope-mismatch'],
  ] as const)('invalidates when the current %s identity changes', async (_label, change, reason) => {
    const record = waiver()
    const targetMapping = _label === 'mapping' ? MAPPING : undefined
    const result = await verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: WAIVER_RECEIPT,
      approvals: verifier(new Map([[WAIVER_RECEIPT, { scope: 'cad-admission-waiver' }]]), cadAdmissionWaiverDigest({ ...record, target: { ...record.target, ...(targetMapping === undefined ? {} : { mappingSha256: targetMapping }) } })),
      waiver: { ...record, target: { ...record.target, ...(targetMapping === undefined ? {} : { mappingSha256: targetMapping }) } },
      report: report({ closedShell: false, manifold: true }),
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL, ...change },
    })
    expect(result.applied).toBe(false)
    expect(result.invalidReason).toBe(reason)
  })

  it('invalidates when the admission rule version is bumped', async () => {
    const record = waiver()
    const original = { ...report({ closedShell: false, manifold: true }), rulesVersion: 2 }
    const result = await verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: WAIVER_RECEIPT,
      approvals: verifier(new Map([[WAIVER_RECEIPT, { scope: 'cad-admission-waiver' }]]), cadAdmissionWaiverDigest(record)),
      waiver: record,
      report: original,
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL },
    })
    expect(result.applied).toBe(false)
    expect(result.invalidReason).toBe('rule-version-mismatch')
    expect(result.report.findings.some(finding => finding.waived === true)).toBe(false)
  })

  it('invalidates an expired waiver without deleting its findings', async () => {
    const record = waiver({ validUntil: '2026-01-01T00:00:00.000Z' })
    const result = await verifyAndApplyCadAdmissionWaiver({
      caseDir: CASE_DIR,
      caseId: 'case-waiver' as CaseId,
      receiptRef: WAIVER_RECEIPT,
      approvals: verifier(new Map([[WAIVER_RECEIPT, { scope: 'cad-admission-waiver' }]]), cadAdmissionWaiverDigest(record)),
      waiver: record,
      report: report({ closedShell: false, manifold: true }),
      current: { scope: record.scope, bundleSha256: BUNDLE, modelSha256: MODEL },
      now: new Date('2026-01-02T00:00:00.000Z'),
    })
    expect(result.applied).toBe(false)
    expect(result.invalidReason).toBe('expired')
    expect(result.report.status).toBe('failed')
  })
})
