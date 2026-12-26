import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_ENGINE_TIMEOUT_MS,
  PatentFilingError,
  composeManagedFilingReview,
  createBuildPatentFilingTool,
  defaultSpecPath,
  defaultTemplatePath,
  filingTextsFromDraft,
  MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT,
} from '@deepseek-ai/dsh-patent-filing'
import { MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT } from '../src/filing/managed-review.ts'
import type {
  BuildPatentFilingToolOptions,
  ManagedFilingReviewOptions,
  ManagedFilingScopeRequest,
  PatentFilingManagedHost,
} from '@deepseek-ai/dsh-patent-filing'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type {
  CaseCheckName,
  DrawingArtifact,
  FigureAcceptanceRecord,
  FigureCapabilityProviders,
  FigureCheckReport,
  FigureChecks,
  FigureVerificationResult,
  LegacyDrawingArtifact,
  SourceContentRef,
  SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  FigureCapabilityError,
  buildFilingReviewReceipt,
  canonicalJson,
  draftTextsDigest,
  environmentDigest,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  legacySemanticDigest,
  recomputeDrawingArtifactDigest,
  recomputeLegacyArtifactDigest,
  validateSpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'
import { fixtureDocx } from './docx-fixture.ts'

type CaseToolScope = Parameters<typeof composeManagedFilingReview>[0]
type CaseValidationWrite = Parameters<CaseToolScope['putValidation']>[0]
type RegisterCandidateOptions = NonNullable<Parameters<CaseToolScope['registerCandidate']>[0]>
type Digest = Awaited<ReturnType<CaseToolScope['putObject']>>['digest']
type MatterId = CaseToolScope['matterId']
type ResourceId = CaseToolScope['baseRevisions'][number]['resourceId']
type RevisionId = NonNullable<CaseToolScope['baseRevisions'][number]['revisionId']>

const encoder = new TextEncoder()
const matterId = 'matter_11111111111111111111111111111111' as MatterId
const resourceId = 'resource_11111111111111111111111111111111' as ResourceId
const revisionId = 'revision_11111111111111111111111111111111' as RevisionId

function sha(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

function digest(value: string): Digest {
  return `sha256:${value}` as Digest
}

const BUILD_REPORT = JSON.stringify({
  status: 'ok',
  out: '/out/a.docx',
  sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
  numbering_total: 3,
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
    numbering: '1..3',
    tables: 0,
    figures: 1,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

function draftFixture(figureFiles: string[] = []): SpecDraft {
  return validateSpecDraft({
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-21',
    },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles,
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: figureFiles.length === 0
        ? []
        : [{ kind: 'list', items: ['整体结构示意图'] }],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  })
}

function filingSpawner(
  captured?: { bytes?: Uint8Array },
  options: { readonly figureMetrics?: (figurePath: string) => readonly unknown[] } = {},
) {
  return fakeSubprocess((spec) => {
    const argv = argvOf(spec)
    const script = argv[1] ?? ''
    if (script.endsWith('render_figures.py')) {
      const outDir = argv[argv.indexOf('--out-dir') + 1]
      if (outDir === undefined) throw new Error('missing --out-dir')
      mkdirSync(outDir, { recursive: true })
      const out = join(outDir, 'figure-1.png')
      writeFileSync(out, new Uint8Array([1, 2, 3, 4]))
      return stdoutHandle(JSON.stringify({ status: 'ok', figures: [out] }))
    }
    if (script.endsWith('build.py')) {
      const out = argv[argv.indexOf('--out') + 1]
      const contentPath = argv[argv.indexOf('--content') + 1]
      const content = contentPath === undefined
        ? { figures: [] }
        : JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }
      if (content.figures[0] !== undefined && captured !== undefined) {
        captured.bytes = new Uint8Array(readFileSync(content.figures[0]))
      }
      if (out !== undefined) {
        writeFileSync(out, fixtureDocx({
          figures: content.figures.map(path => ({ bytes: new Uint8Array(readFileSync(path)) })),
        }))
      }
      const metrics = options.figureMetrics === undefined || content.figures[0] === undefined
        ? undefined
        : options.figureMetrics(content.figures[0])
      const report = metrics === undefined
        ? BUILD_REPORT
        : JSON.stringify({ ...JSON.parse(BUILD_REPORT) as Record<string, unknown>, figure_metrics: metrics })
      return stdoutHandle(report)
    }
    if (script.endsWith('verify.py')) {
      const profile = argv[argv.indexOf('--delivery-profile') + 1] ?? 'review'
      const policyDigest = argv[argv.indexOf('--content-policy-sha256') + 1] ?? ''
      const report = JSON.parse(VERIFY_REPORT) as { info: Record<string, unknown> }
      return stdoutHandle(JSON.stringify({
        ...report,
        info: {
          ...report.info,
          content_hygiene: {
            delivery_profile: profile,
            policy_digest: policyDigest,
            internalTraces: [],
            bodyPlaceholders: [],
            bibliographicPlaceholders: [],
            effectSourceHints: [],
          },
        },
      }))
    }
    throw new Error(`unexpected script ${script}`)
  })
}

function memoryScope(draft: unknown, objects = new Map<string, Uint8Array>()) {
  const bytes = encoder.encode(typeof draft === 'string' ? draft : canonicalJson(draft))
  const snapshotDigest = digest(sha(bytes))
  const artifacts = new Map<string, string>()
  const writes: {
    readonly validations: CaseValidationWrite[]
    readonly candidates: RegisterCandidateOptions[]
    readonly revisions: { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[]
    readonly reads: string[]
  } = { validations: [], candidates: [], revisions: [], reads: [] }
  const scope: CaseToolScope = {
    matterId,
    baseRevisions: [{ resourceId, revisionId }],
    action: 'filing.review',
    artifacts: {
      async getArtifact(ref) {
        const text = artifacts.get(ref)
        if (text === undefined) throw new Error(`missing artifact ${ref}`)
        return { text }
      },
    },
    async readObject(objectDigest) {
      writes.reads.push(String(objectDigest))
      const value = objects.get(String(objectDigest))
      if (value === undefined) throw new Error(`missing object ${String(objectDigest)}`)
      return { matterId, digest: objectDigest, byteLength: value.byteLength, bytes: value }
    },
    async readRevision(resource, revision) {
      writes.revisions.push({ resourceId: resource, revisionId: revision })
      return {
        matterId,
        recordId: digest('4'.repeat(64)),
        resourceId: resource,
        revisionId: revision,
        parentRevisionIds: [],
        domainRecordIds: [],
        snapshotDigest,
        mediaType: 'application/json',
        byteLength: bytes.byteLength,
        bytes,
      }
    },
    async putObject(content) {
      const value = typeof content === 'string' ? encoder.encode(content) : content
      const objectDigest = digest(sha(value))
      objects.set(String(objectDigest), value)
      return { digest: objectDigest, byteLength: value.byteLength }
    },
    async putValidation(write) {
      writes.validations.push(write)
      return {
        recordId: digest('3'.repeat(64)),
        validationId: write.validationId ?? 'validation_derived',
        restrictionGeneration: 0,
      }
    },
    async registerCandidate(options = {}) {
      writes.candidates.push(options)
      return {
        status: 'recorded',
        candidateId: 'candidate_11111111111111111111111111111111' as Awaited<ReturnType<CaseToolScope['registerCandidate']>>['candidateId'],
        candidateRecordId: digest('2'.repeat(64)),
        artifactRefs: [...artifacts.keys()],
      }
    },
  }
  return { scope, bytes, snapshotDigest, objects, artifacts, writes }
}

function report(status: FigureCheckReport['status']): FigureCheckReport {
  return { status, findings: [], assessmentIssues: [], summary: status }
}

function passedChecks(): FigureChecks {
  return {
    renderCheck: report('passed'),
    annotationCheck: report('passed'),
    analysisComparison: report('passed'),
    reproducibilityCheck: report('passed'),
    evidenceCheck: { ...report('passed'), objects: [] },
  }
}

function caseChecks(): Record<CaseCheckName, FigureCheckReport> {
  return {
    setConsistency: report('passed'),
    claimReferenceCheck: report('passed'),
    claimRelationCheck: report('passed'),
  }
}

function acceptanceRecord(overrides: {
  readonly artifactRef?: string
  readonly artifactDigest?: string
  readonly applicationType?: FigureAcceptanceRecord['applicationType']
} = {}): FigureAcceptanceRecord {
  return {
    version: 1,
    scope: 'figure',
    recordDigest: '6'.repeat(64),
    generatedBy: { tool: 'fixture', version: '1' },
    artifactRef: overrides.artifactRef ?? `drawing_artifact@${'7'.repeat(64)}`,
    artifactDigest: overrides.artifactDigest ?? '3'.repeat(64),
    ...(overrides.applicationType === undefined ? {} : { applicationType: overrides.applicationType }),
    checks: passedChecks(),
    manualReview: { status: 'pending' },
  }
}

function preflightDigestOf(draft: SpecDraft): string {
  const texts = filingTextsFromDraft(draft)
  return draftTextsDigest({ text: texts.text, claims: texts.claims, abstract: texts.abstract, title: draft.meta.title })
}

function legacyArtifact(svgSha: string, figureNumber = 1): LegacyDrawingArtifact {
  const engine: LegacyDrawingArtifact['engine'] = {
    renderer: 'svg-emitter',
    version: '1',
    environment: { fontFiles: [], platform: 'darwin' },
  }
  const inputContent: SourceContentRef = {
    ref: 'figure-input.json',
    sha256: sha('{}'),
    mediaType: 'application/json',
  }
  const unrecomputed: LegacyDrawingArtifact = {
    version: 1,
    caseId: 'case_managed' as LegacyDrawingArtifact['caseId'],
    figureId: 'fig-1' as LegacyDrawingArtifact['figureId'],
    figureNumber,
    inputContent,
    supportingEvidence: [],
    typeRef: {
      id: 'mechanical.section',
      version: 1,
      registryVersion: 1,
      digest: 'b'.repeat(64),
    },
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine,
    digests: {
      figureSourceDigest: svgSha,
      configDigest: 'e'.repeat(64),
      environmentDigest: environmentDigest(engine),
      artifactDigest: '0'.repeat(64),
      legacySemanticDigest: legacySemanticDigest(inputContent.sha256, []),
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: svgSha, deliveredSvgSha256: svgSha },
  }
  return {
    ...unrecomputed,
    digests: {
      ...unrecomputed.digests,
      artifactDigest: recomputeLegacyArtifactDigest(unrecomputed),
    },
  }
}

function v2Artifact(svgSha: string, figureNumber = 1) {
  const engine = {
    renderer: 'svg-emitter' as const,
    version: '1',
    environment: { fontFiles: [], platform: 'darwin' },
  }
  const pdir = {
    document: {
      version: 1 as const,
      caseId: 'case_managed',
      applicationType: 'invention' as const,
      components: [],
      relations: [],
      sources: [],
    },
    figures: [{
      id: 'fig-1',
      number: figureNumber,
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
  const base = {
    version: 2 as const,
    caseId: 'case_managed' as never,
    figureId: 'fig-1' as never,
    figureNumber,
    pdir: pdir as never,
    supportingEvidence: [],
    typeRef: { id: 'dot.raw', version: 1, registryVersion: 1, digest: 'b'.repeat(64) },
    styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
    engine,
    digests: {
      caseSourceDigest: '1'.repeat(64),
      caseSemanticDigest: '2'.repeat(64),
      figureSourceDigest: svgSha,
      configDigest: 'e'.repeat(64),
      environmentDigest: environmentDigest(engine),
      artifactDigest: '',
      ruleVersion: '1',
    },
    chain: { checkedSvgSha256: svgSha, deliveredSvgSha256: svgSha },
  }
  return {
    ...base,
    digests: { ...base.digests, artifactDigest: recomputeDrawingArtifactDigest(base) },
  }
}

function formalV2Artifact(svgSha: string): DrawingArtifact {
  return {
    ...v2Artifact(svgSha),
    supportingEvidence: [{
      ref: 'figure-evidence.json',
      sha256: sha('{}'),
      mediaType: 'application/json',
    }],
  }
}

function approvedAcceptanceRecord(overrides: {
  readonly artifactRef?: string
  readonly artifactDigest?: string
  readonly applicationType?: FigureAcceptanceRecord['applicationType']
} = {}): FigureAcceptanceRecord {
  return {
    ...acceptanceRecord(overrides),
    manualReview: {
      status: 'approved',
      approvalReceiptRef: `figure_review@${'e'.repeat(64)}`,
    },
  }
}

function formalFigureMetrics(figurePath: string): readonly unknown[] {
  return [{
    section: 'abstract_figure',
    figure_index: 0,
    figure_number: 1,
    width_basis: 'section-box',
    box_mm: [40, 60],
    placed_width_mm: 40,
    placed_height_mm: 60,
    placed_scale: 0.19,
    scale_source: 'svg-viewport',
    source: {
      kind: 'svg',
      path: figurePath,
      width_mm: 210,
      height_mm: 297,
      pixel_width: 1260,
      pixel_height: 1782,
      dpi_x: 72,
      dpi_y: 72,
      text_count: 5,
      has_generation_metadata: false,
    },
    paper_font_size_mm: 2,
    font_size_source: 'svg-text',
    char_height_source: 'not-measured',
    shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'ok' },
  }]
}

function capabilityStubs(): FigureCapabilityProviders {
  const unused = () => Promise.reject(new Error('unused provider'))
  return {
    verification: { verify: unused },
    artifacts: { read: unused },
    approvals: { verify: unused },
  }
}

function formalFigureSetup() {
  const svgText = '<svg xmlns="http://www.w3.org/2000/svg"/>'
  const svgSha = sha(svgText)
  const objects = new Map<string, Uint8Array>()
  objects.set(`sha256:${svgSha}`, encoder.encode(svgText))
  const artifact = formalV2Artifact(svgSha)
  const artifactText = canonicalJson(artifact)
  const ref = `drawing_artifact@${sha(artifactText)}`
  const draft = draftFixture([ref])
  const fixture = memoryScope(draft, objects)
  fixture.artifacts.set(ref, artifactText)
  const acceptanceRef = `figure_acceptance@${'a'.repeat(64)}`
  const record = approvedAcceptanceRecord({
    artifactRef: ref,
    artifactDigest: artifact.digests.artifactDigest,
    applicationType: 'invention',
  })
  const preflightInputs = { figureAnalysis: [], numeralTable: [], missing: [] }
  const expectedDigest = filingDraftProjectionDigest(filingDraftProjectionFromDraft(
    draft,
    filingTextsFromDraft(draft),
    { figureAnalysis: [], numeralTable: [], figureEvidenceRefs: [acceptanceRef] },
  ))
  const deliveryRef = `drawing_artifact@${'9'.repeat(64)}`
  const providers = (
    deliveries?: FigureCapabilityProviders['deliveries'],
  ): FigureCapabilityProviders => ({
    artifacts: {
      read: async () => ({
        acceptanceRef,
        acceptance: { figures: [record] } as never,
        record,
        artifactRef: ref,
        artifact,
      }),
    },
    verification: {
      verify: async (): Promise<FigureVerificationResult> => ({
        checks: passedChecks(),
        consistent: true,
        issues: [],
      }),
    },
    approvals: {
      verify: async request => ({
        receiptRef: request.receiptRef,
        issuer: 'host',
        decision: 'approved' as const,
      }),
    },
    caseChecks: {
      verify: async () => ({ checks: caseChecks(), consistent: true, issues: [] }),
    },
    filingPreflight: {
      resolveFigureInputs: async () => preflightInputs,
      auditDraft: request => ({
        violations: [],
        notAssessed: [],
        formalBlockingPassed: true,
        draftDigest: preflightDigestOf(request.draft),
      }),
    },
    filingReview: {
      verify: async request => ({
        receiptRef: request.receiptRef,
        receipt: completeReviewReport(request.receiptRef, request.caseId, expectedDigest).receipt,
      }),
    },
    ...(deliveries === undefined ? {} : { deliveries }),
  })
  return { fixture, draft, artifact, ref, acceptanceRef, deliveryRef, providers }
}

function managedOptions(spawner: ManagedFilingReviewOptions['subprocess']): ManagedFilingReviewOptions {
  return {
    subprocess: spawner,
    pythonPath: '/usr/bin/python3',
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    figureScale: 3,
    timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    figureCapabilities: capabilityStubs(),
  }
}

function passingReviewState(): Record<string, unknown> {
  return {
    profile: 'filing',
    spec_check_passed: true,
    figure_consistency_status: 'not_applicable',
    figure_consistency_findings: [],
    enablement_passed: true,
    claim_breadth_passed: true,
    draft_review_passed: true,
    revision_ledger_reconciliation: {
      roundCount: 1,
      persisting: 0,
      dismissed: 0,
      unclassified: 0,
    },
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

function completeReviewReport(receiptRef: string, caseId: string, draftDigest: string): {
  readonly receiptRef: string
  readonly receipt: ReturnType<typeof buildFilingReviewReceipt>
} {
  return {
    receiptRef,
    receipt: buildFilingReviewReceipt({
      caseId,
      draftDigest,
      projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
      completed: true,
      degradedSteps: [],
      state: passingReviewState(),
    }),
  }
}

function formalProviders(
  overrides: Partial<FigureCapabilityProviders> = {},
): FigureCapabilityProviders {
  const unused = () => Promise.reject(new Error('unused provider'))
  const preflightInputs = { figureAnalysis: [], numeralTable: [], missing: [] }
  return {
    verification: { verify: unused },
    artifacts: { read: unused },
    approvals: {
      verify: async request => ({
        receiptRef: request.receiptRef,
        issuer: 'host',
        decision: 'approved' as const,
      }),
    },
    filingPreflight: {
      resolveFigureInputs: async () => preflightInputs,
      auditDraft: request => ({
        violations: [],
        notAssessed: [],
        formalBlockingPassed: true,
        draftDigest: preflightDigestOf(request.draft),
      }),
    },
    filingReview: {
      verify: async request => completeReviewReport(request.receiptRef, request.caseId, request.draftDigest),
    },
    ...overrides,
  }
}

describe('composeManagedFilingReview', () => {
  it('reads the exact draft revision, composes a review candidate, and binds validation outputs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-'))
    try {
      const fixture = memoryScope(draftFixture())
      const { spawner, calls } = filingSpawner()
      const result = await composeManagedFilingReview(
        fixture.scope,
        { outputName: 'review-doc' },
        managedOptions(spawner),
        root,
        new AbortController().signal,
      )
      expect(fixture.writes.revisions).toEqual([{ resourceId, revisionId }])
      expect(calls.map(spec => argvOf(spec)[1]?.split('/').at(-1))).toEqual(['build.py', 'verify.py'])
      expect(result.candidate.status).toBe('recorded')
      expect(result.validation.restrictionGeneration).toBe(0)
      expect(result.docx.sha256).toMatch(/^[0-9a-f]{64}$/u)
      expect(result.manifest.sha256).toMatch(/^[0-9a-f]{64}$/u)
      expect(result.result.figures).toEqual([])
      expect(result.result.verification).not.toHaveProperty('docxPath')

      expect(fixture.writes.validations).toHaveLength(1)
      const validation = fixture.writes.validations[0]!
      expect(validation.capability).toBe(MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT.capability)
      expect(validation.implementationVersion).toBe(MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT.implementationVersion)
      expect(validation.ruleVersion).toBe(MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT.ruleVersion)
      expect(validation.outcome).toBe('passed')
      expect(validation.inputRefs[0]).toBe(`filing-draft:${resourceId}@${revisionId}:${fixture.snapshotDigest}`)
      expect(validation.integration).toEqual({
        mode: 'independent',
        revisionRefs: [{ resourceId, revisionId, snapshotDigest: fixture.snapshotDigest }],
      })
      expect(validation.outputDigests).toEqual([result.docx.digest, result.manifest.digest])
      expect([...fixture.objects.keys()]).toEqual([String(result.docx.digest), String(result.manifest.digest)])

      expect(fixture.writes.candidates).toEqual([{
        artifactDigests: [result.docx.digest, result.manifest.digest],
        inputRefs: validation.inputRefs,
        requiredValidations: [MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT],
      }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a non-JSON draft revision before starting the engine', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-invalid-'))
    try {
      const fixture = memoryScope('not-json')
      const { spawner, calls } = filingSpawner()
      await expect(composeManagedFilingReview(
        fixture.scope,
        { outputName: 'review-doc' },
        managedOptions(spawner),
        root,
        new AbortController().signal,
      )).rejects.toMatchObject({ code: 'invalid_tool_input' })
      expect(calls).toHaveLength(0)
      expect(fixture.writes.validations).toEqual([])
      expect(fixture.writes.candidates).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects local figure paths and only materializes managed artifact sources', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-path-'))
    try {
      const fixture = memoryScope(draftFixture(['/tmp/local-figure.svg']))
      const { spawner, calls } = filingSpawner()
      await expect(composeManagedFilingReview(
        fixture.scope,
        { outputName: 'review-doc' },
        managedOptions(spawner),
        root,
        new AbortController().signal,
      )).rejects.toBeInstanceOf(PatentFilingError)
      expect(calls).toHaveLength(0)
      expect(fixture.writes.validations).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('materializes a managed figure artifact SVG object for composition', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-figure-'))
    try {
      const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="30mm"><text x="1" y="1">1</text></svg>'
      const svgSha = sha(svgText)
      const engine: LegacyDrawingArtifact['engine'] = {
        renderer: 'svg-emitter',
        version: '1',
        environment: { fontFiles: [], platform: 'darwin' },
      }
      const inputContent: SourceContentRef = {
        ref: 'figure-input.json',
        sha256: sha('{}'),
        mediaType: 'application/json',
      }
      const unrecomputed: LegacyDrawingArtifact = {
        version: 1,
        caseId: 'case_managed' as LegacyDrawingArtifact['caseId'],
        figureId: 'fig-1' as LegacyDrawingArtifact['figureId'],
        figureNumber: 1,
        inputContent,
        supportingEvidence: [],
        typeRef: {
          id: 'mechanical.section',
          version: 1,
          registryVersion: 1,
          digest: 'b'.repeat(64),
        },
        styleRef: { id: 'cnipa', version: 1, digest: 'c'.repeat(64), chain: [], overrides: [] },
        engine,
        digests: {
          figureSourceDigest: svgSha,
          configDigest: 'e'.repeat(64),
          environmentDigest: environmentDigest(engine),
          artifactDigest: '0'.repeat(64),
          legacySemanticDigest: legacySemanticDigest(inputContent.sha256, []),
          ruleVersion: '1',
        },
        chain: { checkedSvgSha256: svgSha, deliveredSvgSha256: svgSha },
      }
      const artifact: LegacyDrawingArtifact = {
        ...unrecomputed,
        digests: {
          ...unrecomputed.digests,
          artifactDigest: recomputeLegacyArtifactDigest(unrecomputed),
        },
      }
      const objects = new Map<string, Uint8Array>()
      objects.set(`sha256:${svgSha}`, encoder.encode(svgText))
      const artifactText = canonicalJson(artifact)
      const artifactRef = `drawing_artifact@${sha(artifactText)}`
      const scopeFixture = memoryScope(draftFixture([artifactRef]), objects)
      scopeFixture.artifacts.set(artifactRef, artifactText)
      const captured: { bytes?: Uint8Array } = {}
      const { spawner } = filingSpawner(captured)
      const options: ManagedFilingReviewOptions = {
        ...managedOptions(spawner),
        figureEvidenceGate: 'off',
      }
      const result = await composeManagedFilingReview(
        scopeFixture.scope,
        { outputName: 'review-doc' },
        options,
        root,
        new AbortController().signal,
      )
      expect(result.result.figures).toEqual([artifactRef])
      expect(scopeFixture.writes.reads).toContain(`sha256:${svgSha}`)
      expect([...captured.bytes ?? []]).toEqual([1, 2, 3, 4])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('propagates a revision read failure without composing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-read-'))
    try {
      const fixture = memoryScope(draftFixture())
      fixture.scope.readRevision = async () => {
        throw new Error('RESTRICTION_CHANGED')
      }
      const { spawner, calls } = filingSpawner()
      await expect(composeManagedFilingReview(
        fixture.scope,
        { outputName: 'review-doc' },
        managedOptions(spawner),
        root,
        new AbortController().signal,
      )).rejects.toThrow('RESTRICTION_CHANGED')
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('requires exactly one committed base revision', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-base-'))
    try {
      const fixture = memoryScope(draftFixture())
      const invalidSets: CaseToolScope['baseRevisions'][] = [
        [],
        [{ resourceId, revisionId: null }],
        [
          { resourceId, revisionId },
          { resourceId: 'resource_22222222222222222222222222222222' as ResourceId, revisionId },
        ],
      ]
      for (const baseRevisions of invalidSets) {
        const scope: CaseToolScope = { ...fixture.scope, baseRevisions }
        const { spawner, calls } = filingSpawner()
        await expect(composeManagedFilingReview(
          scope,
          { outputName: 'review-doc' },
          managedOptions(spawner),
          root,
          new AbortController().signal,
        )).rejects.toMatchObject({ code: 'invalid_tool_input' })
        expect(calls).toHaveLength(0)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects missing, malformed, mismatched, and unreadable managed figure artifacts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-figure-errors-'))
    try {
      const ref = `drawing_artifact@${'a'.repeat(64)}`
      const svgText = '<svg xmlns="http://www.w3.org/2000/svg"/>'
      const svgSha = sha(svgText)
      const validText = canonicalJson(legacyArtifact(svgSha))
      const cases: Array<{
        readonly setup: (objects: Map<string, Uint8Array>, artifacts: Map<string, string>, scope: CaseToolScope) => void
      }> = [
        { setup: () => {} },
        { setup: (_objects, artifacts) => { artifacts.set(ref, '[]') } },
        { setup: (_objects, artifacts) => { artifacts.set(ref, '{}') } },
        { setup: (_objects, artifacts) => { artifacts.set(ref, validText) } },
        {
          setup: (objects, artifacts) => {
            artifacts.set(ref, validText)
            objects.set(`sha256:${svgSha}`, new Uint8Array([1]))
          },
        },
        {
          setup: (objects, artifacts) => {
            artifacts.set(ref, validText)
            objects.set(`sha256:${svgSha}`, encoder.encode(svgText))
            scopeReadError = true
          },
        },
        {
          setup: (_objects, artifacts) => {
            artifacts.set(ref, canonicalJson(legacyArtifact(svgSha, 2)))
          },
        },
      ]
      let scopeReadError = false
      for (const item of cases) {
        scopeReadError = false
        const objects = new Map<string, Uint8Array>()
        const fixture = memoryScope(draftFixture([ref]), objects)
        item.setup(objects, fixture.artifacts, fixture.scope)
        const baseRead = fixture.scope.readObject.bind(fixture.scope)
        fixture.scope.readObject = async (objectDigest) => {
          if (scopeReadError) throw 'denied'
          return baseRead(objectDigest)
        }
        const { spawner, calls } = filingSpawner()
        await expect(composeManagedFilingReview(
          fixture.scope,
          { outputName: 'review-doc' },
          { ...managedOptions(spawner), figureEvidenceGate: 'off' },
          root,
          new AbortController().signal,
        )).rejects.toMatchObject({ code: 'filing_figure_binding_failed' })
        expect(calls).toHaveLength(0)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('composes a figure draft from a managed v2 artifact revision source', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-v2-'))
    try {
      const svgText = '<svg xmlns="http://www.w3.org/2000/svg"/>'
      const svgSha = sha(svgText)
      const objects = new Map<string, Uint8Array>()
      objects.set(`sha256:${svgSha}`, encoder.encode(svgText))
      const artifactText = canonicalJson(v2Artifact(svgSha))
      const ref = `drawing_artifact@${sha(artifactText)}`
      const fixture = memoryScope(draftFixture([ref]), objects)
      fixture.artifacts.set(ref, artifactText)
      const captured: { bytes?: Uint8Array } = {}
      const { spawner } = filingSpawner(captured)
      const result = await composeManagedFilingReview(
        fixture.scope,
        { outputName: 'review-doc' },
        { ...managedOptions(spawner), figureEvidenceGate: 'off' },
        root,
        new AbortController().signal,
      )
      expect(result.result.figures).toEqual([ref])
      expect([...captured.bytes ?? []]).toEqual([1, 2, 3, 4])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a figure draft without acceptance_ref under the error gate and warns under warning', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-acceptance-'))
    try {
      const svgText = '<svg xmlns="http://www.w3.org/2000/svg"/>'
      const svgSha = sha(svgText)
      const objects = new Map<string, Uint8Array>()
      objects.set(`sha256:${svgSha}`, encoder.encode(svgText))
      const artifactText = canonicalJson(legacyArtifact(svgSha))
      const ref = `drawing_artifact@${sha(artifactText)}`
      const fixture = memoryScope(draftFixture([ref]), objects)
      fixture.artifacts.set(ref, artifactText)
      const { spawner } = filingSpawner()
      await expect(composeManagedFilingReview(
        fixture.scope,
        { outputName: 'review-doc' },
        { ...managedOptions(spawner), figureEvidenceGate: 'error' },
        root,
        new AbortController().signal,
      )).rejects.toMatchObject({ code: 'figure_evidence_rejected' })
      const warningResult = await composeManagedFilingReview(
        fixture.scope,
        { outputName: 'review-doc' },
        { ...managedOptions(spawner), figureEvidenceGate: 'warning' },
        root,
        new AbortController().signal,
      )
      expect(warningResult.result.warnings.some(item => item.includes('acceptance_ref'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('resolves warning-gate evidence bindings and threads preflight, review receipt, captions, and application type', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-evidence-'))
    try {
      const svgText = '<svg xmlns="http://www.w3.org/2000/svg"/>'
      const svgSha = sha(svgText)
      const objects = new Map<string, Uint8Array>()
      objects.set(`sha256:${svgSha}`, encoder.encode(svgText))
      const artifact = legacyArtifact(svgSha)
      const artifactText = canonicalJson(artifact)
      const ref = `drawing_artifact@${sha(artifactText)}`
      const draft = draftFixture([ref])
      const fixture = memoryScope(draft, objects)
      fixture.artifacts.set(ref, artifactText)
      const acceptanceRef = `figure_acceptance@${'a'.repeat(64)}`
      const filingReviewRef = `filing_review@${'c'.repeat(64)}`
      const record = acceptanceRecord({
        artifactRef: ref,
        artifactDigest: artifact.digests.artifactDigest,
        applicationType: 'invention',
      })
      const preflightInputs = {
        figureAnalysis: [],
        numeralTable: [],
        missing: [],
        acceptanceApplicationType: 'invention' as const,
      }
      const expectedDigest = filingDraftProjectionDigest(filingDraftProjectionFromDraft(
        draft,
        filingTextsFromDraft(draft),
        { figureAnalysis: [], numeralTable: [], figureEvidenceRefs: [acceptanceRef] },
      ))
      const providers: FigureCapabilityProviders = {
        artifacts: {
          read: async () => ({
            acceptanceRef,
            acceptance: { figures: [record] } as never,
            record,
            artifactRef: ref,
            artifact,
          }),
        },
        verification: {
          verify: async (): Promise<FigureVerificationResult> => ({
            checks: passedChecks(),
            consistent: true,
            issues: [],
          }),
        },
        approvals: {
          verify: async () => ({ receiptRef: 'unused', issuer: 'host', decision: 'approved' as const }),
        },
        caseChecks: {
          verify: async () => ({ checks: caseChecks(), consistent: true, issues: [] }),
        },
        filingPreflight: {
          resolveFigureInputs: async () => preflightInputs,
          auditDraft: request => ({
            violations: [],
            notAssessed: [],
            formalBlockingPassed: true,
            draftDigest: preflightDigestOf(request.draft),
          }),
        },
        filingReview: {
          verify: async () => ({
            receiptRef: filingReviewRef,
            receipt: {
              caseId: String(matterId),
              draftDigest: expectedDigest,
              projectionVersion: 1,
            },
            decision: 'checks-clear',
          }) as never,
        },
      }
      const { spawner } = filingSpawner()
      const result = await composeManagedFilingReview(
        fixture.scope,
        {
          outputName: 'review-doc',
          acceptanceRef,
          captionInImage: [false],
          filingReviewRef,
        },
        {
          ...managedOptions(spawner),
          figureCapabilities: providers,
          figureEvidenceGate: 'warning',
        },
        root,
        new AbortController().signal,
      )
      const validation = fixture.writes.validations[0]!
      expect(validation.inputRefs).toContain(`figure-acceptance:${acceptanceRef}`)
      expect(validation.inputRefs).toContain(`filing-review:${filingReviewRef}`)
      expect(validation.inputRefs).toContain(`figure-artifact:${ref}`)
      expect(result.result.filingReview).toBeDefined()
      expect(result.result.filingPreflight).toBeDefined()
      expect(result.result.figureEvidence?.consistent).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('composes a managed formal candidate with strict preflight, review, signoff, and joint validation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-formal-'))
    try {
      const draft = draftFixture()
      const fixture = memoryScope(draft)
      const filingReviewRef = `filing_review@${'c'.repeat(64)}`
      const signingReceiptRef = `figure_review@${'d'.repeat(64)}`
      const approvalRequests: unknown[] = []
      const providers = formalProviders({
        approvals: {
          verify: async (request) => {
            approvalRequests.push(request)
            return { receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' as const }
          },
        },
      })
      const { spawner, calls } = filingSpawner()
      const result = await composeManagedFilingReview(
        fixture.scope,
        {
          outputName: 'formal-doc',
          deliveryProfile: 'formal',
          acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
          filingReviewRef,
          signingReceiptRef,
        },
        {
          ...managedOptions(spawner),
          figureCapabilities: providers,
          figureEvidenceGate: 'warning',
          filingPreflightGate: 'warning',
        },
        root,
        new AbortController().signal,
      )
      expect(result.result.deliveryProfile).toBe('formal')
      expect(result.result.draftDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
      expect(result.result.signingReceiptRef).toBe(signingReceiptRef)
      expect(result.result.filingReview?.receiptRef).toBe(filingReviewRef)
      expect(result.result.filingPreflight?.formalBlockingPassed).toBe(true)
      const draftDigest = result.result.draftDigest as string
      const buildArgv = argvOf(calls.find(spec => argvOf(spec)[1]?.endsWith('build.py'))!)
      expect(buildArgv[buildArgv.indexOf('--delivery-profile') + 1]).toBe('formal')
      expect(buildArgv[buildArgv.indexOf('--out') + 1]).toContain(`.formal-${draftDigest.slice('sha256:'.length)}`)
      expect(approvalRequests).toHaveLength(1)
      expect(approvalRequests[0]).toMatchObject({
        receiptRef: signingReceiptRef,
        caseId: String(matterId),
        expected: { scope: 'filing-formal', deliveryProfile: 'formal', draftDigest },
      })

      const validation = fixture.writes.validations[0]!
      expect(MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT.capability).toBe('patent.filing.formal.joint')
      expect(validation.capability).toBe(MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT.capability)
      expect(validation.integration).toEqual({
        mode: 'joint',
        revisionRefs: [{ resourceId, revisionId, snapshotDigest: fixture.snapshotDigest }],
      })
      expect(validation.inputRefs).toEqual([
        'filing-profile:formal',
        `filing-draft:${resourceId}@${revisionId}:${fixture.snapshotDigest}`,
        `filing-draft-projection:${draftDigest}`,
        `filing-preflight-inputs:${draftDigest}`,
        `filing-review:${filingReviewRef}`,
        `signing-receipt:${signingReceiptRef}`,
      ])
      expect(validation.inputRefs.some(ref => ref.startsWith('figure-acceptance:'))).toBe(false)
      expect(validation.outputDigests).toEqual([result.docx.digest, result.manifest.digest])
      expect(fixture.writes.candidates).toEqual([{
        artifactDigests: [result.docx.digest, result.manifest.digest],
        inputRefs: validation.inputRefs,
        requiredValidations: [MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT],
      }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects formal requests without review or signing references and review requests with signoff', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-formal-refs-'))
    try {
      const draft = draftFixture()
      const fixture = memoryScope(draft)
      const { spawner, calls } = filingSpawner()
      const options = { ...managedOptions(spawner), figureCapabilities: formalProviders() }
      const signal = new AbortController().signal
      await expect(composeManagedFilingReview(fixture.scope, {
        outputName: 'formal-doc',
        deliveryProfile: 'formal',
        signingReceiptRef: `figure_review@${'d'.repeat(64)}`,
      }, options, root, signal)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      await expect(composeManagedFilingReview(fixture.scope, {
        outputName: 'formal-doc',
        deliveryProfile: 'formal',
        filingReviewRef: `filing_review@${'c'.repeat(64)}`,
      }, options, root, signal)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      await expect(composeManagedFilingReview(fixture.scope, {
        outputName: 'review-doc',
        signingReceiptRef: `figure_review@${'d'.repeat(64)}`,
      }, options, root, signal)).rejects.toMatchObject({ code: 'invalid_tool_input' })
      expect(calls).toHaveLength(0)
      expect(fixture.writes.validations).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('forces formal preflight and filing-review quality gates and rejects poor signoff', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-formal-gates-'))
    try {
      const draft = draftFixture()
      const filingReviewRef = `filing_review@${'c'.repeat(64)}`
      const signingReceiptRef = `figure_review@${'d'.repeat(64)}`
      const request = {
        outputName: 'formal-doc',
        deliveryProfile: 'formal' as const,
        filingReviewRef,
        signingReceiptRef,
      }
      const signal = new AbortController().signal

      const preflightFixture = memoryScope(draft)
      const { spawner: preflightSpawner, calls: preflightCalls } = filingSpawner()
      const blockedPreflight = formalProviders({
        filingPreflight: {
          resolveFigureInputs: async () => ({ figureAnalysis: [], numeralTable: [], missing: [] }),
          auditDraft: request => ({
            violations: [{
              rule: 'spec-title',
              family: 'title',
              severity: 'error',
              blocking: true,
              message: '标题不合规',
            }],
            notAssessed: [],
            formalBlockingPassed: false,
            draftDigest: preflightDigestOf(request.draft),
          }),
        },
      })
      await expect(composeManagedFilingReview(
        preflightFixture.scope,
        request,
        { ...managedOptions(preflightSpawner), figureCapabilities: blockedPreflight, filingPreflightGate: 'warning' },
        root,
        signal,
      )).rejects.toMatchObject({ code: 'filing_preflight_rejected' })
      expect(preflightCalls).toHaveLength(0)

      const reviewFixture = memoryScope(draft)
      const { spawner: reviewSpawner, calls: reviewCalls } = filingSpawner()
      const failedReview = formalProviders({
        filingReview: {
          verify: async request => ({
            receiptRef: request.receiptRef,
            receipt: {
              ...completeReviewReport(request.receiptRef, request.caseId, request.draftDigest).receipt,
              readiness: 'blocked',
              failed: 1,
            },
          }) as never,
        },
      })
      await expect(composeManagedFilingReview(
        reviewFixture.scope,
        request,
        { ...managedOptions(reviewSpawner), figureCapabilities: failedReview },
        root,
        signal,
      )).rejects.toMatchObject({ code: 'filing_review_rejected' })
      expect(reviewCalls).toHaveLength(0)

      const signoffFixture = memoryScope(draft)
      const { spawner: signoffSpawner, calls: signoffCalls } = filingSpawner()
      const rejectedSignoff = formalProviders({
        approvals: {
          verify: async request => ({
            receiptRef: request.receiptRef,
            issuer: 'host',
            decision: 'rejected' as const,
          }),
        },
      })
      await expect(composeManagedFilingReview(
        signoffFixture.scope,
        request,
        { ...managedOptions(signoffSpawner), figureCapabilities: rejectedSignoff },
        root,
        signal,
      )).rejects.toMatchObject({ code: 'filing_signoff_rejected' })
      expect(signoffCalls).toHaveLength(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('records formal figure delivery through scoped providers and binds delivery refs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-formal-figure-'))
    try {
      const svgText = '<svg xmlns="http://www.w3.org/2000/svg"/>'
      const svgSha = sha(svgText)
      const objects = new Map<string, Uint8Array>()
      objects.set(`sha256:${svgSha}`, encoder.encode(svgText))
      const artifact = formalV2Artifact(svgSha)
      const artifactText = canonicalJson(artifact)
      const ref = `drawing_artifact@${sha(artifactText)}`
      const draft = draftFixture([ref])
      const fixture = memoryScope(draft, objects)
      fixture.artifacts.set(ref, artifactText)
      const acceptanceRef = `figure_acceptance@${'a'.repeat(64)}`
      const filingReviewRef = `filing_review@${'c'.repeat(64)}`
      const signingReceiptRef = `figure_review@${'d'.repeat(64)}`
      const deliveryRef = `drawing_artifact@${'9'.repeat(64)}`
      const record = approvedAcceptanceRecord({
        artifactRef: ref,
        artifactDigest: artifact.digests.artifactDigest,
        applicationType: 'invention',
      })
      const preflightInputs = { figureAnalysis: [], numeralTable: [], missing: [] }
      const expectedDigest = filingDraftProjectionDigest(filingDraftProjectionFromDraft(
        draft,
        filingTextsFromDraft(draft),
        { figureAnalysis: [], numeralTable: [], figureEvidenceRefs: [acceptanceRef] },
      ))
      const deliveryRequests: unknown[] = []
      const providers: FigureCapabilityProviders = {
        artifacts: {
          read: async () => ({
            acceptanceRef,
            acceptance: { figures: [record] } as never,
            record,
            artifactRef: ref,
            artifact,
          }),
        },
        verification: {
          verify: async (): Promise<FigureVerificationResult> => ({
            checks: passedChecks(),
            consistent: true,
            issues: [],
          }),
        },
        approvals: {
          verify: async request => ({
            receiptRef: request.receiptRef,
            issuer: 'host',
            decision: 'approved' as const,
          }),
        },
        caseChecks: {
          verify: async () => ({ checks: caseChecks(), consistent: true, issues: [] }),
        },
        filingPreflight: {
          resolveFigureInputs: async () => preflightInputs,
          auditDraft: request => ({
            violations: [],
            notAssessed: [],
            formalBlockingPassed: true,
            draftDigest: preflightDigestOf(request.draft),
          }),
        },
        filingReview: {
          verify: async request => ({
            receiptRef: request.receiptRef,
            receipt: completeReviewReport(request.receiptRef, request.caseId, expectedDigest).receipt,
          }),
        },
        deliveries: {
          preview: request => ({
            artifactRef: deliveryRef,
            artifactDigest: request.artifact.digests.artifactDigest,
            manifestSha256: sha(request.manifestText),
          }),
          record: async (request) => {
            deliveryRequests.push(request)
            return {
              artifactRef: deliveryRef,
              artifactDigest: request.artifact.digests.artifactDigest,
              manifestSha256: sha(request.manifestText),
            }
          },
        },
      }
      const { spawner } = filingSpawner(undefined, { figureMetrics: formalFigureMetrics })
      const result = await composeManagedFilingReview(
        fixture.scope,
        {
          outputName: 'formal-figure',
          deliveryProfile: 'formal',
          acceptanceRef,
          captionInImage: [false],
          filingReviewRef,
          signingReceiptRef,
        },
        {
          ...managedOptions(spawner),
          figureCapabilities: providers,
          figureEvidenceGate: 'warning',
        },
        root,
        new AbortController().signal,
      )
      expect(deliveryRequests).toHaveLength(1)
      expect(deliveryRequests[0]).toMatchObject({
        caseDir: '',
        artifact,
        docxSha256: result.docx.sha256,
      })
      expect((deliveryRequests[0] as { manifestText: string }).manifestText).toContain('"deliveryProfile": "formal"')
      expect(result.result.figureDeliveryRefs).toEqual([deliveryRef])
      expect(result.result.figureDeliveryRef).toBe(deliveryRef)
      const validation = fixture.writes.validations[0]!
      expect(validation.inputRefs).toContain(`figure-acceptance:${acceptanceRef}`)
      expect(validation.inputRefs).toContain(`figure-artifact:${ref}`)
      expect(validation.inputRefs).toContain(`figure-delivery:${deliveryRef}`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('forces figure acceptance and reports missing or failing formal delivery providers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-filing-formal-delivery-errors-'))
    try {
      const setup = formalFigureSetup()
      const signal = new AbortController().signal
      const { spawner, calls } = filingSpawner(undefined, { figureMetrics: formalFigureMetrics })
      await expect(composeManagedFilingReview(
        setup.fixture.scope,
        {
          outputName: 'formal-figure',
          deliveryProfile: 'formal',
          filingReviewRef: `filing_review@${'c'.repeat(64)}`,
          signingReceiptRef: `figure_review@${'d'.repeat(64)}`,
        },
        { ...managedOptions(spawner), figureCapabilities: formalProviders(), figureEvidenceGate: 'warning' },
        root,
        signal,
      )).rejects.toMatchObject({ code: 'figure_evidence_rejected' })
      expect(calls).toHaveLength(0)

      const formalRequest = {
        outputName: 'formal-figure',
        deliveryProfile: 'formal' as const,
        acceptanceRef: setup.acceptanceRef,
        filingReviewRef: `filing_review@${'c'.repeat(64)}`,
        signingReceiptRef: `figure_review@${'d'.repeat(64)}`,
      }
      await expect(composeManagedFilingReview(
        setup.fixture.scope,
        formalRequest,
        { ...managedOptions(spawner), figureCapabilities: setup.providers() },
        root,
        signal,
      )).rejects.toMatchObject({ code: 'setup_required' })

      const failingDeliveries: FigureCapabilityProviders['deliveries'] = {
        preview: () => { throw new Error('unused') },
        record: async () => { throw new FigureCapabilityError('content-mismatch', 'delivery chain mismatch') },
      }
      await expect(composeManagedFilingReview(
        setup.fixture.scope,
        formalRequest,
        { ...managedOptions(spawner), figureCapabilities: setup.providers(failingDeliveries) },
        root,
        signal,
      )).rejects.toMatchObject({ code: 'content-mismatch' })

      const genericDeliveries: FigureCapabilityProviders['deliveries'] = {
        preview: () => { throw new Error('unused') },
        record: async () => { throw new Error('write failed') },
      }
      await expect(composeManagedFilingReview(
        setup.fixture.scope,
        formalRequest,
        { ...managedOptions(spawner), figureCapabilities: setup.providers(genericDeliveries) },
        root,
        signal,
      )).rejects.toMatchObject({ code: 'filing_delivery_manifest_write_failed' })

      const protocolDeliveries: FigureCapabilityProviders['deliveries'] = {
        preview: () => { throw new Error('unused') },
        record: async () => { throw new PatentFilingError('restriction changed', 'RESTRICTION_CHANGED') },
      }
      await expect(composeManagedFilingReview(
        setup.fixture.scope,
        formalRequest,
        { ...managedOptions(spawner), figureCapabilities: setup.providers(protocolDeliveries) },
        root,
        signal,
      )).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

})

function buildToolOptions(
  spawner: ManagedFilingReviewOptions['subprocess'],
  managedHost?: () => PatentFilingManagedHost | undefined,
  outputRoot?: string,
): BuildPatentFilingToolOptions {
  return {
    subprocess: spawner,
    pythonPath: '/usr/bin/python3',
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    figureScale: 3,
    timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    figureEvidenceGate: 'error',
    ...(outputRoot === undefined ? {} : { outputRoot }),
    ...(managedHost === undefined ? {} : { managedHost }),
  }
}

function managedHostFor(
  scope: CaseToolScope,
  seen: ManagedFilingScopeRequest[] = [],
  figureCapabilities: FigureCapabilityProviders = capabilityStubs(),
): PatentFilingManagedHost {
  return {
    async resolveManagedFilingScope(_exec, request) {
      seen.push(request)
      return { scope, figureCapabilities, inputChecks: async () => undefined }
    },
    async saveManagedFilingDraft() {
      return undefined
    },
  }
}

describe('build_patent_filing managed branch', () => {
  it('composes via the host scope with explicit draft revision and validates the managed output schema', async () => {
    const fixture = memoryScope(draftFixture())
    const { spawner } = filingSpawner()
    const seen: ManagedFilingScopeRequest[] = []
    const tool = createBuildPatentFilingTool(
      buildToolOptions(spawner, () => managedHostFor(fixture.scope, seen)),
    )
    const projectId = `project_${'2'.repeat(32)}`
    const result = await tool.execute({
      outputName: 'managed-review',
      draft_resource_id: String(resourceId),
      draft_revision_id: String(revisionId),
      project_id: projectId,
      caseId: String(matterId),
    }, { signal: new AbortController().signal } as never)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      caseId: String(matterId),
      projectId,
      draftRevision: { resourceId: String(resourceId), revisionId: String(revisionId) },
      request: { outputName: 'managed-review', project_id: projectId },
    })
    expect(fixture.writes.revisions).toEqual([{ resourceId, revisionId }])
    expect(fixture.writes.candidates).toHaveLength(1)
    expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
    const content = tool.output.render({}, result as never)
    const text = content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(text).toContain('受管成文候选：candidate_11111111111111111111111111111111（recorded）')
    expect(text).toContain('成品对象：sha256:')
    expect(text).toContain('交付档：review（待确认稿，非提交件）')
    expect(text).toContain('验收：✅ 断言全部通过')
  })

  it('runs managed input checks before composing from the draft revision', async () => {
    const fixture = memoryScope(draftFixture())
    const { spawner } = filingSpawner()
    const seen: Array<{ readonly profile: string; readonly title: string }> = []
    const host: PatentFilingManagedHost = {
      async resolveManagedFilingScope() {
        return {
          scope: fixture.scope,
          figureCapabilities: capabilityStubs(),
          inputChecks: async ({ draft, profile }) => {
            seen.push({ profile, title: draft.meta.title })
            throw new PatentFilingError('输入检查已失效', 'invalid_tool_input')
          },
        }
      },
      async saveManagedFilingDraft() {
        return undefined
      },
    }
    const tool = createBuildPatentFilingTool(buildToolOptions(spawner, () => host))
    await expect(tool.execute({
      outputName: 'managed-check-failure',
      deliveryProfile: 'formal',
      filing_review_ref: `filing_review@${'c'.repeat(64)}`,
      signing_receipt_ref: `figure_review@${'d'.repeat(64)}`,
      caseId: String(matterId),
    }, { signal: new AbortController().signal } as never)).rejects.toThrow('输入检查已失效')
    expect(seen).toEqual([{ profile: 'formal', title: '一种装置' }])
    expect(fixture.writes.validations).toEqual([])
    expect(fixture.writes.candidates).toEqual([])
  })

  it('accepts managed formal calls and renders formal output with signing and joint validation metadata', async () => {
    const draft = draftFixture()
    const fixture = memoryScope(draft)
    const { spawner, calls } = filingSpawner()
    const seen: ManagedFilingScopeRequest[] = []
    const providers = formalProviders()
    const tool = createBuildPatentFilingTool(
      buildToolOptions(spawner, () => managedHostFor(fixture.scope, seen, providers)),
    )
    const filingReviewRef = `filing_review@${'c'.repeat(64)}`
    const signingReceiptRef = `figure_review@${'d'.repeat(64)}`
    const result = await tool.execute({
      outputName: 'managed-formal',
      deliveryProfile: 'formal',
      filing_review_ref: filingReviewRef,
      signing_receipt_ref: signingReceiptRef,
      caseId: String(matterId),
    }, { signal: new AbortController().signal } as never)
    expect(seen[0]).toMatchObject({
      caseId: String(matterId),
      request: {
        outputName: 'managed-formal',
        deliveryProfile: 'formal',
        filing_review_ref: filingReviewRef,
        signing_receipt_ref: signingReceiptRef,
      },
    })
    expect(calls).toHaveLength(2)
    expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
    const content = tool.output.render({}, result as never)
    const text = content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(text).toContain('交付档：formal（正式提交件）')
    expect(text).toContain(`签认 receipt：${signingReceiptRef}`)
    expect(text).toContain('成文校验：')
    expect(fixture.writes.validations[0]?.capability)
      .toBe(MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT.capability)
  })

  it('resolves the unique current draft head when draft ids are omitted', async () => {
    const fixture = memoryScope(draftFixture())
    const { spawner } = filingSpawner()
    const seen: ManagedFilingScopeRequest[] = []
    const tool = createBuildPatentFilingTool(
      buildToolOptions(spawner, () => managedHostFor(fixture.scope, seen)),
    )
    const result = await tool.execute({
      outputName: 'managed-default',
    }, { signal: new AbortController().signal } as never)
    expect(seen[0]).not.toHaveProperty('draftRevision')
    expect(seen[0]).not.toHaveProperty('caseId')
    expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
  })

  it('forwards optional managed request fields and propagates composition failures', async () => {
    const fixture = memoryScope(draftFixture())
    fixture.scope.readRevision = async () => {
      throw new Error('managed revision read failed')
    }
    const { spawner, calls } = filingSpawner()
    const seen: ManagedFilingScopeRequest[] = []
    const tool = createBuildPatentFilingTool(
      buildToolOptions(spawner, () => managedHostFor(fixture.scope, seen)),
    )
    const acceptanceRef = `figure_acceptance@${'7'.repeat(64)}`
    const filingReviewRef = `filing_review@${'8'.repeat(64)}`
    await expect(tool.execute({
      outputName: 'managed-options',
      caseId: String(matterId),
      acceptance_ref: acceptanceRef,
      captionInImage: [],
      filing_review_ref: filingReviewRef,
    }, { signal: new AbortController().signal } as never)).rejects.toThrow('managed revision read failed')
    expect(seen[0]).toMatchObject({
      caseId: String(matterId),
      request: {
        outputName: 'managed-options',
        acceptance_ref: acceptanceRef,
        captionInImage: [],
        filing_review_ref: filingReviewRef,
      },
    })
    expect(calls).toHaveLength(0)
  })

  it('rejects invalid managed argument combinations before composition', async () => {
    const fixture = memoryScope(draftFixture())
    const { spawner, calls } = filingSpawner()
    const tool = createBuildPatentFilingTool(
      buildToolOptions(spawner, () => managedHostFor(fixture.scope)),
    )
    const signal = new AbortController().signal
    const execute = (args: Record<string, unknown>) => tool.execute(args, { signal } as never)
    await expect(execute({ outputName: 'x', draft_resource_id: String(resourceId) }))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(execute({ outputName: 'x', draft_revision_id: String(revisionId) }))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(execute({ outputName: 'x', draft: draftFixture() }))
      .rejects.toThrow('受管成文不接受内联 draft')
    await expect(execute({ outputName: 'x', deliveryProfile: 'formal' }))
      .rejects.toThrow('formal 受管成文必须提供 filing_review_ref')
    for (const extra of [
      { outputDir: '/tmp/out' },
      { delivery_pdf: '/tmp/out.pdf' },
      { figure_number: 1 },
      { signing_receipt_ref: `figure_review@${'5'.repeat(64)}` },
    ]) {
      await expect(execute({ outputName: 'x', ...extra }))
        .rejects.toMatchObject({ code: 'invalid_tool_input' })
    }
    expect(calls).toHaveLength(0)
  })

  it('composes a managed formal figure filing and renders delivery references through the tool', async () => {
    const setup = formalFigureSetup()
    const deliveryRequests: unknown[] = []
    const deliveryRecord = (request: Parameters<NonNullable<FigureCapabilityProviders['deliveries']>['preview']>[0]) => ({
      artifactRef: setup.deliveryRef,
      artifactDigest: request.artifact.digests.artifactDigest,
      manifestSha256: sha(request.manifestText),
    })
    const providers = setup.providers({
      preview: deliveryRecord,
      record: async (request) => {
        deliveryRequests.push(request)
        return deliveryRecord(request)
      },
    })
    const { spawner } = filingSpawner(undefined, { figureMetrics: formalFigureMetrics })
    const seen: ManagedFilingScopeRequest[] = []
    const tool = createBuildPatentFilingTool(
      buildToolOptions(spawner, () => managedHostFor(setup.fixture.scope, seen, providers)),
    )
    const result = await tool.execute({
      outputName: 'managed-formal-figure',
      deliveryProfile: 'formal',
      acceptance_ref: setup.acceptanceRef,
      captionInImage: [false],
      filing_review_ref: `filing_review@${'c'.repeat(64)}`,
      signing_receipt_ref: `figure_review@${'d'.repeat(64)}`,
      caseId: String(matterId),
    }, { signal: new AbortController().signal } as never)
    expect(deliveryRequests).toHaveLength(1)
    expect(validateJsonSchemaValue(tool.output.schema, result)).toEqual([])
    const rendered = tool.output.render({}, result as never)
      .map(block => (block.type === 'text' ? block.text : ''))
      .join('\n')
    expect(rendered).toContain(`附图交付引用：${setup.deliveryRef}`)
    expect(setup.fixture.writes.validations[0]?.inputRefs).toContain(`figure-delivery:${setup.deliveryRef}`)
  })

  it('rejects draft ids outside managed sessions and keeps legacy execution when the host is unresolved', async () => {
    const fixture = memoryScope(draftFixture())
    const { spawner, calls } = filingSpawner()
    const signal = new AbortController().signal
    const unmanaged = createBuildPatentFilingTool(buildToolOptions(spawner))
    await expect(unmanaged.execute({
      outputName: 'unmanaged',
      draft_resource_id: String(resourceId),
      draft_revision_id: String(revisionId),
    }, { signal } as never)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(unmanaged.execute({
      outputName: 'unmanaged-project',
      project_id: `project_${'2'.repeat(32)}`,
    }, { signal } as never)).rejects.toMatchObject({ code: 'invalid_tool_input' })

    const root = mkdtempSync(join(tmpdir(), 'dsh-managed-tool-legacy-'))
    try {
      const unresolvedHost: PatentFilingManagedHost = {
        async resolveManagedFilingScope() {
          return undefined
        },
        async saveManagedFilingDraft() {
          return undefined
        },
      }
      const legacy = createBuildPatentFilingTool(
        buildToolOptions(spawner, () => unresolvedHost, root),
      )
      const result = await legacy.execute({
        draft: draftFixture(),
        outputName: 'legacy-via-host',
      }, { signal } as never) as { docxPath: string }
      expect(result.docxPath).toBe(join(root, 'legacy-via-host（待确认稿，非提交件）.docx'))
      expect(validateJsonSchemaValue(legacy.output.schema, result)).toEqual([])
      expect(calls).toHaveLength(2)
      expect(fixture.writes.candidates).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
