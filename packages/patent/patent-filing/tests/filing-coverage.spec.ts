import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  FigureCapabilityError,
  artifactRef as drawingArtifactRef,
  sha256Hex,
  type FigureAcceptanceRecord,
  type FigureCapabilityProviders,
  type FigureCheckReport,
  type FigureChecks,
  type FigureVerificationResult,
  type LegacyDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { verifyFiling } from '../src/filing/engine.ts'
import type { VerifyEngineOptions, VerifyFilingInput } from '../src/filing/engine.ts'
import { defaultSpecPath, defaultTemplatePath } from '../src/filing/assets.ts'
import {
  buildFigureDeliveryManifest,
  figureDeliveryManifestPath,
  serializeFigureDeliveryManifest,
  writeFigureDeliveryManifest,
} from '../src/filing/delivery-manifest.ts'
import { fakeSubprocess, stdoutHandle } from './helpers.ts'
import { fixtureDocx } from './docx-fixture.ts'

const signal = new AbortController().signal
const VERIFY_OK_REPORT = JSON.stringify({
  passed: true,
  errors: [],
  info: {
    sections: 5,
    headers: ['说明书摘要'],
    paragraphs: 10,
    claims: 2,
    numbering: '1..100',
    tables: 0,
    figures: 5,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

const sha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')
const acceptanceRef = `figure_acceptance@${sha('acceptance')}`
const receiptRef = `figure_review@${sha('receipt')}`

function report(status: FigureCheckReport['status']): FigureCheckReport {
  return { status, findings: [], assessmentIssues: [], summary: status }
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

function caseCheckReports(): {
  setConsistency: FigureCheckReport
  claimReferenceCheck: FigureCheckReport
  claimRelationCheck: FigureCheckReport
} {
  return {
    setConsistency: report('passed'),
    claimReferenceCheck: report('passed'),
    claimRelationCheck: report('passed'),
  }
}

function drawing(): LegacyDrawingArtifact {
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
    chain: { checkedSvgSha256: sha('svg'), deliveredSvgSha256: sha('svg') },
  }
}

function providers(overrides: {
  read?: FigureCapabilityProviders['artifacts']['read']
  verify?: FigureCapabilityProviders['verification']['verify']
  approvals?: FigureCapabilityProviders['approvals']
  caseChecks?: FigureCapabilityProviders['caseChecks']
} = {}): FigureCapabilityProviders {
  const base = drawing()
  const artifactRef = `drawing_artifact@${sha('artifact')}`
  const record: FigureAcceptanceRecord = {
    version: 1,
    scope: 'figure',
    recordDigest: sha('record'),
    generatedBy: { tool: 'fixture', version: '1' },
    artifactRef,
    artifactDigest: base.digests.artifactDigest,
    checks: checks(),
    manualReview: { status: 'approved', approvalReceiptRef: receiptRef },
  }
  return {
    artifacts: {
      read: overrides.read ?? (request => Promise.resolve({
        acceptanceRef: request.acceptanceRef,
        acceptance: {} as never,
        record,
        artifactRef,
        artifact: base,
      })),
    },
    verification: {
      verify: overrides.verify ?? (() => Promise.resolve({
        checks: checks(),
        consistent: true,
        issues: [],
      } satisfies FigureVerificationResult)),
    },
    approvals: overrides.approvals ?? {
      verify: () => Promise.resolve({ receiptRef, issuer: 'host', decision: 'approved' as const }),
    },
    caseChecks: overrides.caseChecks ?? {
      verify: () => Promise.resolve({
        checks: caseCheckReports(),
        consistent: true,
        issues: [],
      }),
    },
  }
}

function providersWithoutCaseChecks(value: FigureCapabilityProviders): FigureCapabilityProviders {
  const { caseChecks: _caseChecks, ...rest } = value
  return rest
}

interface Fixture {
  readonly work: string
  readonly docx: string
  readonly deliveryRef: string
  cleanup(): void
}

async function fixture(options: { manifest?: boolean } = {}): Promise<Fixture> {
  const work = mkdtempSync(join(tmpdir(), 'dsh-filing-coverage-'))
  const docx = join(work, 'a.docx')
  const value = drawing()
  const media = { name: 'word/media/image1.png', sha256: sha('raster') }
  writeFileSync(docx, fixtureDocx({ figures: [{ bytes: 'raster' }] }))
  const manifest = buildFigureDeliveryManifest({
    caseId: 'case-1',
    figures: [{
      figureNumber: 1,
      acceptanceRef,
      artifactRef: `drawing_artifact@${sha('artifact')}`,
      artifactDigest: value.digests.artifactDigest,
      sourceFigureSha256: sha('svg'),
      sourceFigureKind: 'svg',
      preparedRasterSha256: sha('raster'),
    }],
    abstractFigureNumber: 1,
    delivery: { docxSha256: sha(readFileSync(docx)), media: [media] },
  })
  if (options.manifest !== false) {
    await writeFigureDeliveryManifest(figureDeliveryManifestPath(docx), manifest)
  }
  const deliveryRef = drawingArtifactRef({
    ...value,
    chain: {
      ...value.chain,
      docxSha256: manifest.docxSha256,
      deliveryManifestSha256: sha256Hex(serializeFigureDeliveryManifest(manifest)),
    },
  })
  return { work, docx, deliveryRef, cleanup: () => { rmSync(work, { recursive: true, force: true }) } }
}

function verifyOptions(work: string, overrides: Partial<VerifyEngineOptions> = {}): VerifyEngineOptions {
  return {
    subprocess: fakeSubprocess(() => stdoutHandle(VERIFY_OK_REPORT)).spawner,
    pythonPath: '/usr/bin/python3',
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    workRoot: work,
    timeoutMs: 1_000,
    ...overrides,
  }
}

function verifyInput(docx: string, overrides: Partial<VerifyFilingInput> = {}): VerifyFilingInput {
  return {
    docxPath: docx,
    acceptanceRef,
    caseId: 'case-1',
    figureNumber: 1,
    ...overrides,
  }
}

describe('verifyFiling figure delivery gate branches', () => {
  it('defaults the case-check gate to error when no gate is configured', async () => {
    const value = await fixture()
    try {
      const result = await verifyFiling(
        verifyInput(value.docx, { figureDeliveryRef: value.deliveryRef }),
        verifyOptions(value.work, { figureCapabilities: () => providers() }),
        signal,
        value.work,
      )
      expect(result.figureDelivery?.status).toBe('verified')
    } finally {
      value.cleanup()
    }
  })

  it('returns the delivery result when the gate is off', async () => {
    const value = await fixture()
    try {
      const result = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, { figureEvidenceGate: 'off' }),
        signal,
        value.work,
      )
      expect(result.figureDelivery?.status).toBe('not_assessed')
      expect(result.figureDelivery?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed' }))
    } finally {
      value.cleanup()
    }
  })

  it('skips case checks when capabilities are absent', async () => {
    const value = await fixture()
    try {
      const result = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, { figureEvidenceGate: 'warning' }),
        signal,
        value.work,
      )
      expect(result.figureDelivery?.status).toBe('mismatch')
      expect(result.figureDelivery?.issues).toContainEqual(expect.objectContaining({ code: 'setup_required' }))
    } finally {
      value.cleanup()
    }
  })

  it('reads acceptance without a figure number when the delivery manifest is missing', async () => {
    const value = await fixture({ manifest: false })
    try {
      const seen: (number | undefined)[] = []
      const base = providers()
      const result = await verifyFiling(
        { docxPath: value.docx, acceptanceRef, caseId: 'case-1' },
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            artifacts: {
              read: (request) => {
                seen.push(request.figureNumber)
                return base.artifacts.read(request)
              },
            },
          }),
        }),
        signal,
        value.work,
      )
      expect(result.figureDelivery?.status).toBe('mismatch')
      expect(seen).toContain(undefined)
    } finally {
      value.cleanup()
    }
  })

  it('reports reader failures from the case-check pass with the raw error', async () => {
    const value = await fixture()
    const base = providers()
    try {
      const plain = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            artifacts: { read: () => Promise.reject(new Error('plain-read')) },
          }),
        }),
        signal,
        value.work,
      )
      expect(plain.figureDelivery?.issues).toContainEqual(expect.objectContaining({ message: 'plain-read' }))

      const raw = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            artifacts: {
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises the non-Error reader branch
              read: () => Promise.reject('raw-read'),
            },
          }),
        }),
        signal,
        value.work,
      )
      expect(raw.figureDelivery?.issues).toContainEqual(expect.objectContaining({ message: 'raw-read' }))

      const coded = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            artifacts: { read: () => Promise.reject(new FigureCapabilityError('artifact-unreadable', 'gone')) },
          }),
        }),
        signal,
        value.work,
      )
      expect(coded.figureDelivery?.issues).toContainEqual(expect.objectContaining({ code: 'artifact-unreadable' }))
    } finally {
      value.cleanup()
    }
  })

  it('reports missing caseChecks under warning and rejects under error', async () => {
    const value = await fixture()
    const base = providersWithoutCaseChecks(providers())
    try {
      const warned = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => base,
        }),
        signal,
        value.work,
      )
      expect(warned.figureDelivery?.issues.some(issue =>
        issue.code === 'setup_required' && issue.message.includes('caseChecks'))).toBe(true)

      await expect(verifyFiling(
        verifyInput(value.docx, { figureDeliveryRef: value.deliveryRef }),
        verifyOptions(value.work, {
          figureEvidenceGate: 'error',
          figureCapabilities: () => base,
        }),
        signal,
        value.work,
      )).rejects.toMatchObject({ code: 'setup_required' })
    } finally {
      value.cleanup()
    }
  })

  it('maps case-check failures for warning and error gates', async () => {
    const value = await fixture()
    const base = providers()
    try {
      const coded = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            caseChecks: {
              verify: () => Promise.reject(new FigureCapabilityError('digest-mismatch', 'case-stale')),
            },
          }),
        }),
        signal,
        value.work,
      )
      expect(coded.figureDelivery?.issues.some(issue =>
        issue.code === 'digest-mismatch' && issue.message.includes('案级检查重算失败：case-stale'))).toBe(true)

      const plain = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            caseChecks: {
              verify: () => Promise.reject(new Error('case-boom')),
            },
          }),
        }),
        signal,
        value.work,
      )
      expect(plain.figureDelivery?.issues.some(issue =>
        issue.code === 'case-check-failed' && issue.message.includes('案级检查重算失败：case-boom'))).toBe(true)

      const raw = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            caseChecks: {
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises the non-Error verifier branch
              verify: () => Promise.reject('case-raw'),
            },
          }),
        }),
        signal,
        value.work,
      )
      expect(raw.figureDelivery?.issues.some(issue =>
        issue.code === 'case-check-failed' && issue.message.includes('案级检查重算失败：case-raw'))).toBe(true)

      await expect(verifyFiling(
        verifyInput(value.docx, { figureDeliveryRef: value.deliveryRef }),
        verifyOptions(value.work, {
          figureEvidenceGate: 'error',
          figureCapabilities: () => ({
            ...base,
            caseChecks: {
              verify: () => Promise.reject(new FigureCapabilityError('digest-mismatch', 'case-stale')),
            },
          }),
        }),
        signal,
        value.work,
      )).rejects.toMatchObject({ code: 'digest-mismatch' })
    } finally {
      value.cleanup()
    }
  })

  it('adds a synthetic content-mismatch issue when inconsistent case checks omit it', async () => {
    const value = await fixture()
    const base = providers()
    try {
      const inconsistent = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            caseChecks: {
              verify: () => Promise.resolve({
                checks: caseCheckReports(),
                consistent: false,
                issues: [{ code: 'check-failed', check: 'setConsistency', message: '跨图不一致' }],
              }),
            },
          }),
        }),
        signal,
        value.work,
      )
      expect(inconsistent.figureDelivery?.issues).toContainEqual(expect.objectContaining({
        code: 'content-mismatch',
        message: '案级检查：按全部图 artifact 与权项输入重算的案级检查与验收记录不一致',
      }))

      const alreadyMismatch = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            caseChecks: {
              verify: () => Promise.resolve({
                checks: caseCheckReports(),
                consistent: false,
                issues: [{ code: 'content-mismatch', check: 'setConsistency', message: '已有摘要不符' }],
              }),
            },
          }),
        }),
        signal,
        value.work,
      )
      expect(alreadyMismatch.figureDelivery?.issues.filter(issue => issue.code === 'content-mismatch')).toHaveLength(1)
    } finally {
      value.cleanup()
    }
  })

  it('merges case-check issues into the delivery status', async () => {
    const value = await fixture()
    const base = providers()
    try {
      const warned = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            caseChecks: {
              verify: () => Promise.resolve({
                checks: caseCheckReports(),
                consistent: true,
                issues: [{ code: 'check-failed', check: 'setConsistency', message: '跨图不一致' }],
              }),
            },
          }),
        }),
        signal,
        value.work,
      )
      expect(warned.figureDelivery?.status).toBe('mismatch')
      expect(warned.figureDelivery?.issues).toContainEqual(expect.objectContaining({
        code: 'check-failed',
        message: '案级检查 setConsistency：跨图不一致',
      }))

      const unassessed = await verifyFiling(
        verifyInput(value.docx),
        verifyOptions(value.work, {
          figureEvidenceGate: 'warning',
          figureCapabilities: () => ({
            ...base,
            caseChecks: {
              verify: () => Promise.resolve({
                checks: caseCheckReports(),
                consistent: true,
                issues: [{ code: 'not-assessed', check: 'claimRelationCheck', message: '未评估' }],
              }),
            },
          }),
        }),
        signal,
        value.work,
      )
      expect(unassessed.figureDelivery?.status).toBe('not_assessed')
      expect(unassessed.figureDelivery?.issues).toContainEqual(expect.objectContaining({ code: 'not-assessed' }))

      await expect(verifyFiling(
        verifyInput(value.docx, { figureDeliveryRef: value.deliveryRef }),
        verifyOptions(value.work, {
          figureEvidenceGate: 'error',
          figureCapabilities: () => ({
            ...base,
            caseChecks: {
              verify: () => Promise.resolve({
                checks: caseCheckReports(),
                consistent: true,
                issues: [{ code: 'check-failed', check: 'setConsistency', message: '跨图不一致' }],
              }),
            },
          }),
        }),
        signal,
        value.work,
      )).rejects.toMatchObject({ code: 'check-failed' })
    } finally {
      value.cleanup()
    }
  })
})
