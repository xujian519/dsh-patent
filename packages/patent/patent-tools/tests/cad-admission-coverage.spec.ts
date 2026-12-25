import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  approvalCaseId,
  cadAdmissionWaiverDigest,
  type ApprovalReceiptVerifier,
  type CadAdmissionWaiver,
  type CadClaimConfirmation,
  type CadClaimDecision,
  type CaseId,
} from '@deepseek-ai/dsh-patent-core'
import type {
  SubprocessHandle,
  SubprocessOutcome,
  SubprocessSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import {
  cadAdmissionDisposition,
  evaluateCadAdmission,
  resolveCadAdmissionConfig,
} from '../src/figure/cad-admission.ts'
import type {
  CadGeometryEvidence,
} from '../src/figure/cad-admission.ts'

import { checkCadBindings } from '../src/figure/cad-binding-checks.ts'
import type { CadMappingResolution } from '../src/figure/pdir/cad-mapping-resolver.ts'
import {
  CAD_PRECHECK_ALGORITHM_NAME,
  CAD_PRECHECK_ALGORITHM_VERSION,
  CAD_PRECHECK_FILENAME,
} from '../src/figure/freecad-cad-precheck-script.ts'
import {
  parseCadPrecheckReportJson,
  precheckCadModels,
  type CadPrecheckInput,
  type CadPrecheckModel,
} from '../src/figure/cad-precheck.ts'
import { verifyCadClaimConfirmation } from '../src/figure/cad-claim-confirmation.ts'
import { verifyAndApplyCadAdmissionWaiver } from '../src/figure/cad-waiver.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import type { CadByteStore } from '../src/figure/pdir/cad-binary-cas.ts'

const rmControl = vi.hoisted(() => ({ failures: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rm: vi.fn((...args: Parameters<typeof actual.rm>) => {
      if (rmControl.failures > 0) {
        rmControl.failures -= 1
        return Promise.reject(new Error('simulated rm failure'))
      }
      return actual.rm(...args)
    }),
  }
})

const MODEL_SHA = 'a'.repeat(64)
const BUNDLE_SHA = 'b'.repeat(64)
const CASE_ID = approvalCaseId('case-cad-coverage')

const tempDirs: string[] = []

function tempDir(): string {
  const path = mkdtempSync(join(tmpdir(), 'dsh-cad-admission-coverage-'))
  tempDirs.push(path)
  return path
}

afterEach(() => {
  rmControl.failures = 0
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error: unknown) {
    return error
  }
  throw new Error('expected promise to reject')
}

// ---------------------------------------------------------------------------
// cad-admission.ts
// ---------------------------------------------------------------------------

const admissionSource = {
  bundleRef: {
    ref: `cad_source_bundle@${BUNDLE_SHA}`,
    sha256: BUNDLE_SHA,
    mediaType: 'application/json' as const,
  },
  evidenceLevel: 'authored' as const,
  exportFiles: [{
    source: {
      ref: `figure-sources/${MODEL_SHA}.step`,
      sha256: MODEL_SHA,
      mediaType: 'model/step' as const,
    },
  }],
}

function geometry(overrides: Partial<CadGeometryEvidence> = {}): CadGeometryEvidence {
  return {
    modelSha256: MODEL_SHA,
    source: {
      kind: 'host-freecad',
      implementation: CAD_PRECHECK_ALGORITHM_NAME,
      version: '1.1.3',
    },
    recomputable: true,
    shapeNull: false,
    isValid: true,
    faces: 12,
    edges: 24,
    closedShell: true,
    manifold: true,
    volumeMm3: 1000,
    boundingBoxMm: [10, 10, 10],
    interferenceVolumeMm3: 0,
    minWallThicknessMm: 2,
    ...overrides,
  }
}

describe('CAD admission coverage gaps', () => {
  it('records unmeasured geometry checks as not_assessed with not-measured issues', () => {
    const {
      interferenceVolumeMm3: _interference,
      minWallThicknessMm: _wall,
      ...unmeasured
    } = geometry({ closedShell: null, manifold: null })
    const report = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      geometry: [unmeasured],
      config: resolveCadAdmissionConfig(),
    })

    expect(report.status).toBe('not_assessed')
    expect(report.assessmentIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'not-measured', check: 'cad-shell-closed' }),
      expect.objectContaining({ code: 'not-measured', check: 'cad-manifold' }),
      expect.objectContaining({ code: 'not-measured', check: 'cad-interference-limit' }),
      expect.objectContaining({ code: 'not-measured', check: 'cad-min-wall-thickness' }),
    ]))
  })

  it('marks geometry evidence whose digest is not bound to the source as an integrity failure', () => {
    const ghost = '9'.repeat(64)
    const report = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      geometry: [geometry({ modelSha256: ghost })],
      config: resolveCadAdmissionConfig(),
    })

    expect(report.integrityFailed).toBe(true)
    expect(report.status).toBe('failed')
    expect(report.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({
        check: 'cad-geometry-evidence',
        severity: 'blocking',
        modelSha256: ghost,
      }),
    ]))
    expect(cadAdmissionDisposition(report, 'off')).toBe('blocked')
    expect(cadAdmissionDisposition(report, 'warning')).toBe('blocked')
  })

  it('treats absent geometry evidence as missing and honors disabled geometry requirements', () => {
    const absent = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      config: resolveCadAdmissionConfig(),
    })
    expect(absent.status).toBe('not_assessed')

    const relaxed = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      geometry: [geometry()],
      config: resolveCadAdmissionConfig({
        requireValidShape: false,
        requireClosedShell: false,
        requireManifold: false,
        requireInterferenceCheck: false,
        requireWallThicknessCheck: false,
      }),
    })
    expect(relaxed.status).toBe('passed')
    expect(relaxed.outcomes.map(outcome => outcome.check)).toEqual([
      'cad-source-binding',
      'cad-geometry-evidence',
      'cad-mapping-anchors',
    ])
  })

  it('evaluates mapping resolution and anchor visibility findings', () => {
    const notAssessed = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      geometry: [geometry()],
      mapping: { resolution: 'not_assessed' },
      config: resolveCadAdmissionConfig(),
    })
    expect(notAssessed.status).toBe('not_assessed')
    expect(notAssessed.assessmentIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'source-not-assessed', check: 'cad-mapping-anchors' }),
    ]))

    const resolvedWithoutAnchors = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      geometry: [geometry()],
      mapping: { resolution: 'resolved' },
      config: resolveCadAdmissionConfig(),
    })
    expect(resolvedWithoutAnchors.status).toBe('passed')
    expect(resolvedWithoutAnchors.outcomes).toEqual(expect.arrayContaining([
      { check: 'cad-mapping-anchors', status: 'passed' },
    ]))

    const unresolvable = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      geometry: [geometry()],
      mapping: { resolution: 'missing', anchors: [] },
      config: resolveCadAdmissionConfig(),
    })
    expect(unresolvable.status).toBe('failed')
    expect(unresolvable.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'cad-mapping-anchors', severity: 'blocking' }),
    ]))

    const hidden = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      geometry: [geometry()],
      mapping: {
        resolution: 'resolved',
        anchors: [
          { componentId: 'cmp_a', status: 'occluded' },
          { componentId: 'cmp_b', status: 'visible' },
        ],
      },
      config: resolveCadAdmissionConfig(),
    })
    expect(hidden.status).toBe('failed')
    const hiddenFinding = hidden.findings.find(finding => finding.check === 'cad-mapping-anchors')
    expect(hiddenFinding).toMatchObject({ check: 'cad-mapping-anchors', severity: 'blocking' })
    expect(hiddenFinding?.message).toContain('cmp_a')

    const unassessedAnchors = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      geometry: [geometry()],
      mapping: {
        resolution: 'resolved',
        anchors: [
          { componentId: 'cmp_x', status: 'not_assessed' },
          { componentId: 'cmp_y', status: 'visible' },
        ],
      },
      config: resolveCadAdmissionConfig(),
    })
    expect(unassessedAnchors.status).toBe('not_assessed')
    const unassessedIssue = unassessedAnchors.assessmentIssues.find(
      issue => issue.code === 'annotation-visibility-not-assessed',
    )
    expect(unassessedIssue).toMatchObject({
      code: 'annotation-visibility-not-assessed',
      check: 'cad-mapping-anchors',
    })
    expect(unassessedIssue?.message).toContain('cmp_x')
  })
})

// ---------------------------------------------------------------------------
// cad-binding-checks.ts
// ---------------------------------------------------------------------------

describe('CAD binding checks coverage gaps', () => {
  const scope = { scopeType: 'case' as const, caseId: 'case-binding-coverage' }
  const registryRef = {
    ref: `cad_component_registry@${'1'.repeat(64)}`,
    sha256: '1'.repeat(64),
    mediaType: 'application/json' as const,
  }
  const bundleRef = {
    ref: `cad_source_bundle@${'2'.repeat(64)}`,
    sha256: '2'.repeat(64),
    mediaType: 'application/json' as const,
  }
  const bindingRef = {
    ref: `cad_binding_table@${'3'.repeat(64)}`,
    sha256: '3'.repeat(64),
    mediaType: 'application/json' as const,
  }

  function table(componentIds: readonly string[]) {
    return {
      schemaVersion: 1 as const,
      scope,
      componentRegistry: registryRef,
      rows: componentIds.map(componentId => ({
        componentId,
        providerId: 'cad-studio',
        cadObject: `cad-studio://fixture/${componentId}`,
        role: 'part' as const,
        anchorRules: [{ ruleId: 'primary', kind: 'material_surface' as const }],
      })),
    }
  }

  function resolution(componentIds: readonly string[]): CadMappingResolution {
    return {
      schemaVersion: 1,
      checkVersion: 1,
      scope,
      bundle: bundleRef,
      componentRegistry: registryRef,
      bindingTable: bindingRef,
      providerId: 'cad-studio',
      adapterVersion: '0.50.0',
      numerals: componentIds.map((componentId, index) => ({ componentId, numeral: String(index + 1) })),
      rows: componentIds.map(componentId => ({
        componentId,
        providerId: 'cad-studio',
        cadObject: `cad-studio://fixture/${componentId}`,
        status: 'resolved' as const,
        anchors: [{ ruleId: 'primary', point3d: [0, 0, 0] as const, model: 0 }],
        selected: { ruleId: 'primary', point3d: [0, 0, 0] as const, model: 0 },
      })),
    }
  }

  it('accepts inputs with only one of table or resolution', () => {
    const resolutionOnly = checkCadBindings({
      figureNumber: 1,
      resolution: resolution(['cmp_a']),
      components: [{ componentId: 'cmp_a' }],
    })
    expect(resolutionOnly.status).toBe('failed')
    const resolutionOnlyFinding = resolutionOnly.findings.find(
      finding => finding.check === 'required-component-unmapped',
    )
    expect(resolutionOnlyFinding).toMatchObject({
      check: 'required-component-unmapped',
      severity: 'blocking',
    })
    expect(resolutionOnlyFinding?.message).toContain('没有 CAD 映射')

    const tableOnly = checkCadBindings({
      figureNumber: 1,
      table: table(['cmp_a']),
      requiredComponentIds: ['cmp_a'],
    })
    expect(tableOnly.status).toBe('failed')
    const tableOnlyFinding = tableOnly.findings.find(
      finding => finding.check === 'required-component-unmapped',
    )
    expect(tableOnlyFinding).toMatchObject({
      check: 'required-component-unmapped',
      severity: 'blocking',
    })
    expect(tableOnlyFinding?.message).toContain('尚未独立解析为不可变快照')
  })

  it('ignores resolution groups for table rows that were not resolved and accepts unique numerals', () => {
    const mismatchedTable = table(['cmp_a', 'cmp_b'])
    const report = checkCadBindings({
      figureNumber: 1,
      table: mismatchedTable,
      resolution: resolution(['cmp_a']),
      components: [{ componentId: 'cmp_a', numeral: '1' }],
      anchors: [],
    })
    expect(report.findings.filter(finding => finding.check === 'binding-conflict')).toEqual([])
    expect(report.status).toBe('passed')
  })
})

// ---------------------------------------------------------------------------
// cad-claim-confirmation.ts
// ---------------------------------------------------------------------------

function confirmation(
  decision: CadClaimDecision = 'supported',
  caseId: CaseId = CASE_ID,
): CadClaimConfirmation {
  return {
    version: 1,
    caseId,
    conclusions: [{
      featureRef: 'claim_1/feature_1',
      factSha256: 'a'.repeat(64),
      decision,
      rationale: '底板贯穿孔与权项限定相对应',
    }],
    bundleSha256: 'b'.repeat(64),
    mappingSha256: 'c'.repeat(64),
    stateSha256: 'd'.repeat(64),
  }
}

function currentOf(payload: CadClaimConfirmation) {
  const { version: _version, caseId: _caseId, ...current } = payload
  return current
}

describe('CAD claim confirmation coverage gaps', () => {
  it('surfaces non-Error thrown values while validating recorded and current payloads', async () => {
    const payload = confirmation()
    const hostileConfirmation = new Proxy(payload, {
      getOwnPropertyDescriptor() {
        throw 'plain-confirmation-error'
      },
    })
    await expect(verifyCadClaimConfirmation({
      caseDir: '/unused',
      expectedCaseId: CASE_ID,
      confirmation: hostileConfirmation,
      current: currentOf(payload),
    })).rejects.toThrow(/plain-confirmation-error/u)

    await expect(verifyCadClaimConfirmation({
      caseDir: '/unused',
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: { ...currentOf(payload), conclusions: [] },
    })).rejects.toThrow(/当前确认输入非法/u)

    const [firstConclusion] = payload.conclusions
    if (firstConclusion === undefined) throw new Error('fixture missing conclusion')
    const hostileConclusion = new Proxy(firstConclusion, {
      getOwnPropertyDescriptor() {
        throw 'plain-current-error'
      },
    })
    await expect(verifyCadClaimConfirmation({
      caseDir: '/unused',
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: { ...currentOf(payload), conclusions: [hostileConclusion] },
    })).rejects.toThrow(/plain-current-error/u)
  })

  it('returns unconfirmed when the recorded payload belongs to another case', async () => {
    const payload = confirmation('supported', approvalCaseId('other-case'))
    const withoutReceipt = await verifyCadClaimConfirmation({
      caseDir: '/unused',
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: currentOf(payload),
    })
    expect(withoutReceipt.status).toBe('unconfirmed')
    expect(withoutReceipt.receiptRef).toBeUndefined()
    expect(withoutReceipt.summary).toContain('其他案件')

    const receiptRef = `figure_review@${'7'.repeat(64)}`
    const withReceipt = await verifyCadClaimConfirmation({
      caseDir: '/unused',
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: currentOf(payload),
      receiptRef,
    })
    expect(withReceipt.status).toBe('unconfirmed')
    expect(withReceipt.receiptRef).toBe(receiptRef)
  })

  it('returns unconfirmed when receipt verification throws a non-Error value', async () => {
    const payload = confirmation()
    const approvals: ApprovalReceiptVerifier = {
      async verify() {
        throw 'verifier-plain-failure'
      },
    }
    const receiptRef = `figure_review@${'8'.repeat(64)}`
    const result = await verifyCadClaimConfirmation({
      caseDir: '/unused',
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: currentOf(payload),
      receiptRef,
      approvals,
    })
    expect(result.status).toBe('unconfirmed')
    expect(result.summary).toContain('verifier-plain-failure')
  })

  it('returns unconfirmed when the receipt decision is not approved', async () => {
    const payload = confirmation()
    const receiptRef = `figure_review@${'9'.repeat(64)}`
    const approvals: ApprovalReceiptVerifier = {
      async verify(request) {
        return {
          receiptRef: request.receiptRef,
          issuer: 'reviewer-rejected',
          decision: 'rejected',
        }
      },
    }
    const result = await verifyCadClaimConfirmation({
      caseDir: '/unused',
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: currentOf(payload),
      receiptRef,
      approvals,
    })
    expect(result.status).toBe('unconfirmed')
    expect(result.receiptRef).toBe(receiptRef)
    expect(result.issuer).toBe('reviewer-rejected')
    expect(result.summary).toContain('不是 approved')
    expect(result.conclusions.every(item => !item.confirmed)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// cad-waiver.ts
// ---------------------------------------------------------------------------

const WAIVER_CASE_ID = approvalCaseId('case-waiver-coverage')

function waiverRecord(overrides: Partial<CadAdmissionWaiver> = {}): CadAdmissionWaiver {
  return {
    schemaVersion: 1,
    scope: { scopeType: 'case', caseId: WAIVER_CASE_ID },
    target: { bundleSha256: BUNDLE_SHA, modelSha256: MODEL_SHA },
    waives: [{ checkId: 'cad-shell-closed', ruleVersion: 1 }],
    reason: '客户书面接受壳体接口开放，下一版修复',
    ...overrides,
  }
}

function admissionReport(input: { closedShell: boolean; manifold?: boolean }) {
  return evaluateCadAdmission({
    purpose: 'formal-structure',
    source: admissionSource,
    geometry: [geometry({
      closedShell: input.closedShell,
      manifold: input.manifold ?? true,
    })],
    config: resolveCadAdmissionConfig({
      requireInterferenceCheck: false,
      requireWallThicknessCheck: false,
    }),
  })
}

function approvedVerifier(): ApprovalReceiptVerifier {
  return {
    async verify(request) {
      return {
        receiptRef: request.receiptRef,
        issuer: 'independent-waiver-authority',
        decision: 'approved',
      }
    },
  }
}

const WAIVER_RECEIPT = `figure_review@${'4'.repeat(64)}`

describe('CAD waiver coverage gaps', () => {
  it('wraps invalid waiver serializer failures including non-Error values', async () => {
    const record = waiverRecord()
    const unusedApprovals: ApprovalReceiptVerifier = {
      async verify() {
        throw new Error('verifier must not be called')
      },
    }
    await expect(verifyAndApplyCadAdmissionWaiver({
      caseDir: '/unused',
      caseId: WAIVER_CASE_ID,
      receiptRef: WAIVER_RECEIPT,
      approvals: unusedApprovals,
      waiver: waiverRecord({ waives: [] }),
      report: admissionReport({ closedShell: false }),
      current: { scope: record.scope, bundleSha256: BUNDLE_SHA, modelSha256: MODEL_SHA },
    })).rejects.toMatchObject({ code: 'invalid_tool_input' })

    const hostile = new Proxy(record, {
      getOwnPropertyDescriptor() {
        throw 'plain-waiver-error'
      },
    })
    const hostileError = await rejectionOf(verifyAndApplyCadAdmissionWaiver({
      caseDir: '/unused',
      caseId: WAIVER_CASE_ID,
      receiptRef: WAIVER_RECEIPT,
      approvals: unusedApprovals,
      waiver: hostile,
      report: admissionReport({ closedShell: false }),
      current: { scope: record.scope, bundleSha256: BUNDLE_SHA, modelSha256: MODEL_SHA },
    }))
    expect(hostileError).toMatchObject({ code: 'invalid_tool_input' })
    expect(hostileError instanceof Error ? hostileError.message : '').toContain('plain-waiver-error')
  })

  it('rejects a waiver receipt whose decision is not approved', async () => {
    const record = waiverRecord()
    const rejecting: ApprovalReceiptVerifier = {
      async verify(request) {
        return {
          receiptRef: request.receiptRef,
          issuer: 'independent-waiver-authority',
          decision: 'rejected',
        }
      },
    }
    await expect(verifyAndApplyCadAdmissionWaiver({
      caseDir: '/unused',
      caseId: WAIVER_CASE_ID,
      receiptRef: WAIVER_RECEIPT,
      approvals: rejecting,
      waiver: record,
      report: admissionReport({ closedShell: false }),
      current: { scope: record.scope, bundleSha256: BUNDLE_SHA, modelSha256: MODEL_SHA },
    })).rejects.toMatchObject({ code: 'approval-rejected' })
  })

  it('returns no-matching-blocking-finding when the waived check has no matching blocking finding', async () => {
    const record = waiverRecord({
      waives: [{ checkId: 'cad-shape-valid', ruleVersion: 1 }],
    })
    const original = admissionReport({ closedShell: false })
    const result = await verifyAndApplyCadAdmissionWaiver({
      caseDir: '/unused',
      caseId: WAIVER_CASE_ID,
      receiptRef: WAIVER_RECEIPT,
      approvals: approvedVerifier(),
      waiver: record,
      report: original,
      current: { scope: record.scope, bundleSha256: BUNDLE_SHA, modelSha256: MODEL_SHA },
    })
    expect(result.applied).toBe(false)
    expect(result.invalidReason).toBe('no-matching-blocking-finding')
    expect(result.report).toBe(original)
  })

  it('evaluates a waiver validity deadline against the current clock when now is omitted', async () => {
    const record = waiverRecord({ validUntil: '2099-01-01T00:00:00.000Z' })
    const result = await verifyAndApplyCadAdmissionWaiver({
      caseDir: '/unused',
      caseId: WAIVER_CASE_ID,
      receiptRef: WAIVER_RECEIPT,
      approvals: approvedVerifier(),
      waiver: record,
      report: admissionReport({ closedShell: false }),
      current: { scope: record.scope, bundleSha256: BUNDLE_SHA, modelSha256: MODEL_SHA },
    })
    expect(result.applied).toBe(true)
    expect(cadAdmissionWaiverDigest(record)).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('does not waive integrity failures', async () => {
    const ghost = '9'.repeat(64)
    const report = evaluateCadAdmission({
      purpose: 'formal-structure',
      source: admissionSource,
      geometry: [geometry({ modelSha256: ghost })],
      config: resolveCadAdmissionConfig({
        requireInterferenceCheck: false,
        requireWallThicknessCheck: false,
      }),
    })
    expect(report.integrityFailed).toBe(true)
    const record = waiverRecord()
    const result = await verifyAndApplyCadAdmissionWaiver({
      caseDir: '/unused',
      caseId: WAIVER_CASE_ID,
      receiptRef: WAIVER_RECEIPT,
      approvals: approvedVerifier(),
      waiver: record,
      report,
      current: { scope: record.scope, bundleSha256: BUNDLE_SHA, modelSha256: MODEL_SHA },
    })
    expect(result.applied).toBe(false)
    expect(result.invalidReason).toBe('integrity-failure-not-waivable')
  })
})

// ---------------------------------------------------------------------------
// cad-precheck.ts
// ---------------------------------------------------------------------------

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function handleWith(outcome: SubprocessOutcome, stderr = ''): SubprocessHandle {
  return {
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    control: undefined,
    collected: {
      stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    done: Promise.resolve(outcome),
    terminate() {},
    waitForExit: () => Promise.resolve(true),
  }
}

function baseModel(): Record<string, unknown> {
  return {
    index: 0,
    sha256: 'a'.repeat(64),
    shapeNull: false,
    isValid: true,
    faces: 6,
    edges: 12,
    closedShell: true,
    manifold: true,
    volumeMm3: 8,
    boundingBoxMm: [2, 2, 2],
    durationMs: 1,
  }
}

function baseReport() {
  return {
    schemaVersion: 1,
    algorithm: { name: CAD_PRECHECK_ALGORITHM_NAME, version: CAD_PRECHECK_ALGORITHM_VERSION },
    freecadVersion: '1.1.3',
    durationMs: 1,
    models: [baseModel()],
  }
}

function withModel(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    ...baseReport(),
    models: [{ ...baseModel(), ...overrides }],
  })
}

function withTop(overrides: Record<string, unknown>): string {
  return JSON.stringify({ ...baseReport(), ...overrides })
}

function modelFor(bytes: Uint8Array): CadPrecheckModel {
  const digest = sha256(bytes)
  return {
    format: 'STEP',
    source: {
      ref: `figure-sources/${digest}.step`,
      sha256: digest,
      mediaType: 'model/step',
    },
  }
}

function memoryStore(bytesByRef: ReadonlyMap<string, Uint8Array>): Pick<CadByteStore, 'read'> {
  return {
    async read(ref) {
      const bytes = bytesByRef.get(ref)
      if (bytes === undefined) throw new Error('missing')
      return bytes
    },
  }
}

function fakeExecutable(): string {
  const path = join(tempDir(), 'freecadcmd')
  writeFileSync(path, '')
  return path
}

function precheckInput(
  models: readonly CadPrecheckModel[],
  store: Pick<CadByteStore, 'read'>,
  subprocess: SubprocessSpawner,
  overrides: Partial<Pick<CadPrecheckInput, 'executable' | 'timeoutMs' | 'signal'>> = {},
): CadPrecheckInput {
  return {
    store,
    models,
    outputDir: tempDir(),
    subprocess,
    executable: overrides.executable ?? fakeExecutable(),
    timeoutMs: overrides.timeoutMs ?? 1_000,
    ...(overrides.signal === undefined ? {} : { signal: overrides.signal }),
  }
}

const neverSpawn: SubprocessSpawner = {
  spawn() {
    throw new Error('spawn must not be called')
  },
}

describe('CAD precheck report parsing coverage gaps', () => {
  it('rejects invalid numeric, string, tuple and model fields with schema mismatch', () => {
    const invalidReports = [
      withTop({ durationMs: 'one' }),
      withTop({ durationMs: -1 }),
      withTop({}).replace('"durationMs":1', '"durationMs":1e400'),
      withTop({ freecadVersion: 1 }),
      withTop({ freecadVersion: '   ' }),
      withTop({ freecadVersion: 'broken\nversion' }),
      withModel({ faces: '6' }),
      withModel({ faces: 1.5 }),
      withModel({ faces: -1 }),
      withModel({ index: 1 }),
      withModel({ sha256: 'not-a-digest' }),
      withModel({ shapeNull: 'no' }),
      withModel({ boundingBoxMm: [2, 2] }),
      withModel({ boundingBoxMm: 'cube' }),
      withTop({ models: ['not-an-object'] }),
      withTop({ schemaVersion: 2 }),
      withTop({ algorithm: 'invalid' }),
      withTop({ algorithm: { name: 'other-algorithm', version: 1 } }),
      withTop({ algorithm: { name: CAD_PRECHECK_ALGORITHM_NAME, version: 2 } }),
    ]
    for (const text of invalidReports) {
      expect(() => parseCadPrecheckReportJson(text)).toThrow(/CAD 预检|必须是|缺失|不支持|必须/u)
    }
    expect(() => parseCadPrecheckReportJson('[]')).toThrow(/必须是对象/u)
  })

  it('accepts null tuples, null volume and valid error fields', () => {
    const parsed = parseCadPrecheckReportJson(withModel({
      volumeMm3: null,
      boundingBoxMm: null,
      error: 'shape could not be read',
    }))
    expect(parsed.models[0]).toMatchObject({
      volumeMm3: null,
      boundingBoxMm: null,
      error: 'shape could not be read',
    })
  })
})

describe('CAD precheck host path coverage gaps', () => {
  it('rejects empty model lists, non-positive timeouts and missing executables', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const store = memoryStore(new Map([[model.source.ref, bytes]]))

    await expect(precheckCadModels(precheckInput([], memoryStore(new Map()), neverSpawn)))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })

    for (const timeoutMs of [0, Number.NaN]) {
      await expect(precheckCadModels(precheckInput([model], store, neverSpawn, { timeoutMs })))
        .rejects.toMatchObject({ code: 'invalid_tool_input' })
    }

    await expect(precheckCadModels(precheckInput([model], store, neverSpawn, {
      executable: join(tempDir(), 'missing-executable'),
    }))).rejects.toMatchObject({ code: 'setup_required' })
  })

  it('rejects invalid model metadata, unreadable bytes and digest mismatches', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const badDigestModel: CadPrecheckModel = {
      ...model,
      source: { ...model.source, sha256: 'z'.repeat(64) },
    }
    await expect(precheckCadModels(precheckInput(
      [badDigestModel],
      memoryStore(new Map([[badDigestModel.source.ref, bytes]])),
      neverSpawn,
    ))).rejects.toMatchObject({ code: 'invalid_tool_input' })

    await expect(precheckCadModels(precheckInput(
      [model],
      memoryStore(new Map()),
      neverSpawn,
    ))).rejects.toMatchObject({ code: 'file_not_found' })

    const otherBytes = Buffer.from('different model bytes')
    await expect(precheckCadModels(precheckInput(
      [model],
      memoryStore(new Map([[model.source.ref, otherBytes]])),
      neverSpawn,
    ))).rejects.toMatchObject({ code: 'file_conflict' })
  })

  it('maps spawn throws, timeout and caller cancellation to distinct tool errors', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const store = memoryStore(new Map([[model.source.ref, bytes]]))

    const syncThrow: SubprocessSpawner = {
      spawn() {
        throw new Error('spawn exploded')
      },
    }
    const syncThrowError = await rejectionOf(precheckCadModels(precheckInput([model], store, syncThrow)))
    expect(syncThrowError).toMatchObject({ code: 'tool_execution_failed' })
    expect(syncThrowError instanceof Error ? syncThrowError.message : '').toContain('spawn exploded')

    const controller = new AbortController()
    controller.abort()
    await expect(precheckCadModels(precheckInput([model], store, syncThrow, {
      signal: controller.signal,
    }))).rejects.toMatchObject({ code: 'tool_aborted' })

    const rejectAfterTimeout: SubprocessSpawner = {
      spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
        const done = new Promise<SubprocessOutcome>((_resolve, reject) => {
          spec.signal?.addEventListener('abort', () => {
            reject(new Error('late spawn failure'))
          }, { once: true })
        })
        return { ...handleWith({ exitCode: null, signal: null }), done }
      },
    }
    await expect(precheckCadModels(precheckInput([model], store, rejectAfterTimeout, {
      timeoutMs: 10,
    }))).rejects.toMatchObject({ code: 'tool_timeout' })
  })

  it('reports an unknown exit code and empty stderr without hiding them', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const store = memoryStore(new Map([[model.source.ref, bytes]]))
    const quietTermination: SubprocessSpawner = {
      spawn: () => handleWith({ exitCode: null, signal: 'SIGTERM' }, ''),
    }
    const quietError = await rejectionOf(precheckCadModels(precheckInput([model], store, quietTermination)))
    expect(quietError).toMatchObject({ code: 'tool_execution_failed' })
    expect(quietError instanceof Error ? quietError.message : '').toMatch(/未知.*无 stderr 输出/u)
  })

  it('fails when the script report is missing or has the wrong model count', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const store = memoryStore(new Map([[model.source.ref, bytes]]))

    const noReport: SubprocessSpawner = {
      spawn: () => handleWith({ exitCode: 0, signal: null }),
    }
    const missingReportError = await rejectionOf(precheckCadModels(precheckInput([model], store, noReport)))
    expect(missingReportError).toMatchObject({ code: 'tool_output_schema_mismatch' })
    expect(missingReportError instanceof Error ? missingReportError.message : '')
      .toContain(CAD_PRECHECK_FILENAME)

    const emptyReport: SubprocessSpawner = {
      spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
        writeFileSync(join(spec.cwd, CAD_PRECHECK_FILENAME), withTop({ models: [] }))
        return handleWith({ exitCode: 0, signal: null })
      },
    }
    await expect(precheckCadModels(precheckInput([model], store, emptyReport)))
      .rejects.toMatchObject({ code: 'file_conflict' })
  })

  it('swallows work directory cleanup failures after a successful precheck', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const digest = model.source.sha256
    const store = memoryStore(new Map([[model.source.ref, bytes]]))
    const validReport: SubprocessSpawner = {
      spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
        writeFileSync(join(spec.cwd, CAD_PRECHECK_FILENAME), withModel({ sha256: digest }))
        return handleWith({ exitCode: 0, signal: null })
      },
    }
    rmControl.failures = 1
    const result = await precheckCadModels(precheckInput([model], store, validReport))
    expect(result.report.models[0]?.sha256).toBe(digest)
    expect(result.evidence[0]?.modelSha256).toBe(digest)
  })
})
