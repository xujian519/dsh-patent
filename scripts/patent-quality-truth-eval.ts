/**
 * 专利质量真值回归评测。
 *
 * 用不调用模型的真实确定性入口检查会放行错误结论的质量门禁：法条引用与
 * 交付前置门禁、从属权项侵权覆盖、质量账本的降级阶段、结构化输入校验。
 * 每个探针同时包含坏例与干净对照；`--check` 对照冻结的基线，新增失败或
 * 未更新的已知失败都会让门禁失败，`--write` 记录当前实测结果与已知失败。
 *
 * 用法：`pnpm exec tsx scripts/patent-quality-truth-eval.ts [--write|--check]`
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import {
  assertFigureAcceptanceFile,
  contentHash,
  deriveInfringementConclusion,
  filingTextsFromDraft,
  recordDigest,
  type SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import {
  DEFAULT_CITATION_POLICY,
  loadLawBaselines,
  resolveCitationPolicy,
  scanUnrecognizedCitations,
  verifyCitations,
  type CitationPolicySet,
} from '@deepseek-ai/dsh-patent-law'
import {
  DeliveryAttemptLedger,
  deliveryEvidence,
  deliveryGateMissing,
  resolveDeliveryGate,
  type DeliveryGateEntry,
} from '@deepseek-ai/dsh-patent-rule'
import { presetRowRecords } from './verify-preset-tool-refs.ts'
import { DraftQualityLedgerHandler } from '../packages/patent/patent-core/src/atoms/handlers/builtin/draft-quality-ledger.ts'
import { ProblemCheckHandler } from '../packages/patent/patent-core/src/atoms/handlers/builtin/problem-check.ts'
import { lawVerifyGateOutcome, ruleCheckGateOutcome, ruleCheckScopeCoversFilingDrafting } from '../packages/patent/patent-tools/src/managed-rule-gate.ts'
import { checkManagedFilingReturnGate } from '../packages/patent/patent-tools/src/managed-gate.ts'
import { checkSvgCaptionEvidence } from '../packages/patent/patent-filing/src/filing/svg-caption.ts'

/** 评测夹具路径（相对仓库根）。 */
export const PROBES_PATH = 'scripts/fixtures/patent-quality-truth/probes.json'

/** 实测基线路径（相对仓库根）。 */
export const BASELINE_PATH = 'scripts/fixtures/patent-quality-truth/baseline.json'

/** 预设路径（相对仓库根）。 */
const PRESET_PATH = 'packages/bundle/web-app/presets/patent.patch.yml'

/** 单条探针结果。 */
export interface TruthProbeResult {
  /** 稳定探针 id。 */
  readonly id: string
  /** 探针检查的质量契约。 */
  readonly description: string
  /** 本次实测是否满足契约。 */
  readonly passed: boolean
  /** 可复核的实测细节。 */
  readonly detail: string
}

/** 冻结的基线记录；`knownFailures` 是 `--check` 允许存在的已知失败集合。 */
export interface TruthBaseline {
  readonly schemaVersion: 1
  readonly recordedAt: string
  /** 生成该基线的实测命令。 */
  readonly command: string
  /** 生成该基线时的 Node 与平台环境。 */
  readonly environment: string
  readonly knownFailures: readonly string[]
  readonly results: readonly { readonly id: string; readonly status: 'passed' | 'failed'; readonly detail: string }[]
}

/** 基线记录使用的标准命令。 */
export const TRUTH_EVAL_COMMAND = 'pnpm exec tsx scripts/patent-quality-truth-eval.ts --write'

/** 当前运行环境摘要。 */
export function truthEvalEnvironment(): string {
  return `node ${process.version}; ${process.platform}/${process.arch}`
}

/** 夹具中从属权项图表的最小结构。 */
interface DependentClaimChart {
  readonly targets: readonly { readonly id: string; readonly kind: 'prior-art' | 'accused-product' }[]
  readonly elements: readonly { readonly id: string; readonly claimNo: number }[]
  readonly rows: readonly { readonly elementId: string; readonly targetId: string; readonly mapping: 'literal' }[]
}

/** 夹具结构。 */
interface TruthFixtures {
  readonly law: {
    readonly emptyCitationText: string
    readonly unrecognizedCitationText: string
    readonly cleanText: string
    readonly unindexedGuidelineText: string
  }
  readonly dependentClaim: {
    readonly claims: readonly {
      claimNo: number
      claimType: 'independent' | 'dependent'
      refersTo: number[]
    }[]
    readonly badChart: DependentClaimChart
    readonly cleanChart: DependentClaimChart
  }
  readonly ledgerDegraded: { readonly state: Record<string, unknown> }
  readonly problemMalformed: { readonly malformed: Record<string, unknown>; readonly clean: Record<string, unknown> }
}

/** 读取并校验夹具的顶层键。 */
function loadFixtures(): TruthFixtures {
  const parsed = JSON.parse(readFileSync(resolve(PROBES_PATH), 'utf8')) as {
    law?: {
      emptyCitationText?: unknown
      unrecognizedCitationText?: unknown
      cleanText?: unknown
      unindexedGuidelineText?: unknown
    }
    dependentClaim?: {
      claims?: unknown
      badChart?: unknown
      cleanChart?: unknown
    }
  }
  if (
    typeof parsed.law?.emptyCitationText !== 'string'
    || typeof parsed.law.unrecognizedCitationText !== 'string'
    || typeof parsed.law.cleanText !== 'string'
    || typeof parsed.law.unindexedGuidelineText !== 'string'
    || !Array.isArray(parsed.dependentClaim?.claims)
    || parsed.dependentClaim.badChart === undefined
    || parsed.dependentClaim.cleanChart === undefined
  ) {
    throw new Error(`patent-quality-truth-eval: ${PROBES_PATH} 缺少必需探针夹具`)
  }
  return parsed as TruthFixtures
}

/** 从随包专利预设中读取并解析交付前置门禁。 */
function loadPresetDeliveryPlan() {
  const records = presetRowRecords(readFileSync(resolve(PRESET_PATH), 'utf8'))
  const ruleRow = records.find(record => Array.isArray(record.deliveryGate))
  const entries = ruleRow?.deliveryGate as DeliveryGateEntry[] | undefined
  if (entries === undefined || entries.length === 0) {
    throw new Error(`patent-quality-truth-eval: ${PRESET_PATH} 未声明 deliveryGate`)
  }
  return resolveDeliveryGate(entries)
}

/** 受管成文探针使用的合法草案夹具。 */
function filingDraft(): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-22',
    },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles: [],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

/** 一次确定性 law_verify 结果的最小门禁可见事实。 */
type LawFact = {
  readonly findings: readonly unknown[]
  readonly blocked: boolean
  readonly unrecognized: readonly string[]
}

/** 用真实法条核验器构造一次 law_verify 输出事实（不启动工具进程）。 */
function verifyLawText(text: string): LawFact {
  const baselines = loadLawBaselines()
  const policies: CitationPolicySet = DEFAULT_CITATION_POLICY
  const findings = verifyCitations(text, baselines)
  const unrecognized = scanUnrecognizedCitations(text, findings.map(finding => finding.reference))
  const blocked = findings.some(finding => resolveCitationPolicy(finding, policies) === 'block')
  return { findings, blocked, unrecognized }
}

/** 在真实预设交付门禁上评估一次前置记录集合的缺失项。 */
function gateMissingFor(
  plan: ReturnType<typeof loadPresetDeliveryPlan>,
  tool: 'build_patent_filing' | 'render_patent_document',
  args: Record<string, unknown>,
  law: LawFact,
): string[] {
  const agent = {}
  const ledger = new DeliveryAttemptLedger()
  const store = (name: string, value: unknown): void => {
    ledger.record(agent, name, undefined, deliveryEvidence(value, plan.evidenceFields.get(name)))
  }
  if (tool === 'build_patent_filing') {
    const draft = filingDraft()
    const texts = filingTextsFromDraft(draft)
    const digest = (value: string) => ({ field: 'text', chars: value.length, digest: contentHash(value) })
    store('rule_check', { evaluated: [digest(texts.text)] })
    store('validate_specification', { evaluated: [digest(texts.text), digest(texts.claims), digest(texts.abstract)] })
    store('matter_log_append', {})
    store('law_verify', law)
    return deliveryGateMissing(plan, ledger, agent, tool, { draft })
  }
  store('rule_check', { evaluated: [{ field: 'text', chars: 1, digest: `sha256:${'a'.repeat(64)}` }] })
  store('matter_log_append', {})
  store('patent_workflow_run', {
    ok: true,
    completed: true,
    manifestId: 'patent_oa_response_v1',
    degradedSteps: [],
    legalGapsPassed: true,
    draftQualityPassed: true,
    draftQualityReadiness: 'checks-clear',
  })
  store('law_verify', law)
  return deliveryGateMissing(plan, ledger, agent, tool, args)
}

/** Evaluate one claims-spec render gate with a supplied workflow-run result shape. */
function claimsSpecMissingFor(
  plan: ReturnType<typeof loadPresetDeliveryPlan>,
  workflow: Record<string, unknown>,
  law: LawFact,
): string[] {
  const agent = {}
  const ledger = new DeliveryAttemptLedger()
  const draft = filingDraft()
  const texts = filingTextsFromDraft(draft)
  const store = (name: string, value: unknown): void => {
    ledger.record(agent, name, undefined, deliveryEvidence(value, plan.evidenceFields.get(name)))
  }
  const digest = (field: string, value: string) => ({ field, chars: value.length, digest: contentHash(value) })
  store('rule_check', { evaluated: [digest('text', texts.text), digest('claims', texts.claims)] })
  store('validate_specification', { evaluated: [digest('text', texts.text), digest('claims', texts.claims), digest('abstract', texts.abstract)] })
  store('matter_log_append', {})
  store('law_verify', law)
  store('patent_workflow_run', workflow)
  return deliveryGateMissing(plan, ledger, agent, 'render_patent_document', { template: 'claims-spec', draft })
}

/** 运行全部确定性真值探针。 */
export async function runTruthProbes(fixtures: TruthFixtures = loadFixtures()): Promise<TruthProbeResult[]> {
  const plan = loadPresetDeliveryPlan()
  const results: TruthProbeResult[] = []

  const emptyLaw = verifyLawText(fixtures.law.emptyCitationText)
  const unrecognizedLaw = verifyLawText(fixtures.law.unrecognizedCitationText)
  const cleanLaw = verifyLawText(fixtures.law.cleanText)
  const emptyFilingMissing = gateMissingFor(plan, 'build_patent_filing', {}, emptyLaw)
  const unrecognizedRenderMissing = gateMissingFor(plan, 'render_patent_document', { template: 'oa-response' }, unrecognizedLaw)
  const cleanFilingMissing = gateMissingFor(plan, 'build_patent_filing', {}, cleanLaw)
  const cleanRenderMissing = gateMissingFor(plan, 'render_patent_document', { template: 'oa-response' }, cleanLaw)
  const unindexedLaw = verifyLawText(fixtures.law.unindexedGuidelineText)
  const unindexedFilingMissing = gateMissingFor(plan, 'build_patent_filing', {}, unindexedLaw)
  const unverifiedLaw: LawFact = {
    findings: [{ raw: '专利法第22条', decision: 'unverified', policy: 'warn' }],
    blocked: false,
    unrecognized: [],
  }
  const unverifiedFilingMissing = gateMissingFor(plan, 'build_patent_filing', {}, unverifiedLaw)
  const lawPassed = emptyFilingMissing.length > 0
    && unrecognizedRenderMissing.length > 0
    && unindexedFilingMissing.length > 0
    && unverifiedFilingMissing.length > 0
    && cleanFilingMissing.length === 0
    && cleanRenderMissing.length === 0
  results.push({
    id: 'law-verify-gate-truth',
    description: '零引用、未识别片段、未索引或未核验的 law_verify 结果不得满足交付门禁；干净引用必须通过',
    passed: lawPassed,
    detail: `空引用 findings=${String(emptyLaw.findings.length)} unrecognized=${String(emptyLaw.unrecognized.length)} buildMissing=${String(emptyFilingMissing.length)}; `
      + `部分未识别 findings=${String(unrecognizedLaw.findings.length)} unrecognized=${String(unrecognizedLaw.unrecognized.length)} renderMissing=${String(unrecognizedRenderMissing.length)}; `
      + `未索引 findings=${String(unindexedLaw.findings.length)} blocked=${String(unindexedLaw.blocked)} buildMissing=${String(unindexedFilingMissing.length)}; `
      + `未核验 buildMissing=${String(unverifiedFilingMissing.length)}; `
      + `干净引用 findings=${String(cleanLaw.findings.length)} buildMissing=${String(cleanFilingMissing.length)} renderMissing=${String(cleanRenderMissing.length)}`,
  })

  const lawManagedPassed = lawVerifyGateOutcome({
    blocked: false,
    findings: [{ decision: 'valid' }],
    unrecognized: [],
  }).outcome === 'passed'
    && ['unverified', 'not-indexed', 'unmatched', 'mismatch', 'out-of-range'].every(decision =>
      lawVerifyGateOutcome({
        blocked: false,
        findings: [{ decision }],
        unrecognized: [],
      }).outcome === 'not_assessed')
  results.push({
    id: 'law-verify-decision-gate-truth',
    description: '受管门禁只把每条 finding 的 decision 均为 valid 的 law_verify 结果记为通过',
    passed: lawManagedPassed,
    detail: `valid passed=${String(lawVerifyGateOutcome({ blocked: false, findings: [{ decision: 'valid' }], unrecognized: [] }).outcome === 'passed')}; `
      + `non-valid decisions classified=${String(['unverified', 'not-indexed', 'unmatched', 'mismatch', 'out-of-range'].filter(decision => lawVerifyGateOutcome({ blocked: false, findings: [{ decision }], unrecognized: [] }).outcome === 'not_assessed').length)}/5`,
  })

  const badChart = { ...fixtures.dependentClaim.badChart, claims: fixtures.dependentClaim.claims }
  const cleanChart = { ...fixtures.dependentClaim.cleanChart, claims: fixtures.dependentClaim.claims }
  const badCoverage = deriveInfringementConclusion(badChart).coverage[0]
  const cleanCoverage = deriveInfringementConclusion(cleanChart).coverage[0]
  const missingClaimsChart = { ...fixtures.dependentClaim.badChart }
  delete (missingClaimsChart as { claims?: unknown }).claims
  const missingClaimsCoverage = deriveInfringementConclusion(missingClaimsChart).coverage[0]
  const malformedClaimsChart = {
    ...badChart,
    claims: [
      { claimNo: 1, claimType: 'independent' as const, refersTo: [] },
      { claimNo: 2, claimType: 'dependent' as const, refersTo: [] },
    ],
  }
  const malformedClaimsCoverage = deriveInfringementConclusion(malformedClaimsChart).coverage[0]
  const dependentPassed = badCoverage?.outcome === 'not-covered'
    && cleanCoverage?.outcome === 'literal'
    && missingClaimsCoverage?.outcome === 'undetermined'
    && malformedClaimsCoverage?.outcome === 'undetermined'
  results.push({
    id: 'dependent-claim-parent-features',
    description: '从属权项必须并入引用链特征；缺独立权项特征不得判 literal；缺 claims 或引用畸形不得假通过',
    passed: dependentPassed,
    detail: `坏例 outcome=${badCoverage?.outcome ?? 'missing'} claimNo=${String(badCoverage?.claimNo ?? '-')}; `
      + `干净对照 outcome=${cleanCoverage?.outcome ?? 'missing'}; `
      + `缺 claims outcome=${missingClaimsCoverage?.outcome ?? 'missing'}; `
      + `畸形 claims outcome=${malformedClaimsCoverage?.outcome ?? 'missing'}`,
  })

  const workflowClean = {
    ok: true,
    completed: true,
    manifestId: 'patent_disclosure_v1',
    degradedSteps: [],
    legalGapsPassed: true,
    draftQualityPassed: true,
    draftQualityReadiness: 'checks-clear',
  }
  const workflowCleanMissing = claimsSpecMissingFor(plan, workflowClean, cleanLaw)
  const workflowFailedMissing = claimsSpecMissingFor(plan, {
    ...workflowClean,
    draftQualityPassed: false,
    draftQualityReadiness: 'revision-required',
  }, cleanLaw)
  const workflowUnassessedMissing = claimsSpecMissingFor(plan, {
    ...workflowClean,
    draftQualityPassed: false,
    draftQualityReadiness: 'undetermined',
  }, cleanLaw)
  const workflowLegalFailedMissing = claimsSpecMissingFor(plan, {
    ...workflowClean,
    legalGapsPassed: false,
  }, cleanLaw)
  const workflowQualityPassed = workflowCleanMissing.length === 0
    && workflowFailedMissing.length > 0
    && workflowUnassessedMissing.length > 0
    && workflowLegalFailedMissing.length > 0
  results.push({
    id: 'workflow-quality-verdict-truth',
    description: '分析收口成果质量结论未通过或未评估不得满足交付门禁；干净收口必须通过',
    passed: workflowQualityPassed,
    detail: `干净缺失=${String(workflowCleanMissing.length)}; 质量失败缺失=${String(workflowFailedMissing.length)}; `
      + `未评估缺失=${String(workflowUnassessedMissing.length)}; 法条门失败缺失=${String(workflowLegalFailedMissing.length)}`,
  })

  const ledgerHandler = new DraftQualityLedgerHandler()
  const degradedState = fixtures.ledgerDegraded.state
  const cleanLedgerState: Record<string, unknown> = { ...degradedState }
  delete cleanLedgerState['spec_check']
  const degradedOutput = await ledgerHandler.execute({ state: degradedState })
  const cleanOutput = await ledgerHandler.execute({ state: cleanLedgerState })
  const degradedMatrix = degradedOutput['draft_quality_matrix'] as { passedAll?: boolean; readiness?: string } | undefined
  const cleanMatrix = cleanOutput['draft_quality_matrix'] as { passedAll?: boolean; readiness?: string } | undefined
  const ledgerPassed = degradedMatrix?.passedAll === false && cleanMatrix?.passedAll === true
  results.push({
    id: 'degraded-stage-not-passed',
    description: '显式降级阶段不得以布尔信号计入质量账本通过',
    passed: ledgerPassed,
    detail: `含降级 spec_check passedAll=${String(degradedMatrix?.passedAll)} readiness=${String(degradedMatrix?.readiness)}; `
      + `干净对照 passedAll=${String(cleanMatrix?.passedAll)} readiness=${String(cleanMatrix?.readiness)}`,
  })

  const problemHandler = new ProblemCheckHandler()
  const malformedOutput = await problemHandler.execute({ state: fixtures.problemMalformed.malformed })
  const cleanProblemOutput = await problemHandler.execute({ state: fixtures.problemMalformed.clean })
  const malformedPassed = malformedOutput['problem_check_passed']
  const cleanProblemPassed = cleanProblemOutput['problem_check_passed']
  const problemPassed = malformedPassed !== true && cleanProblemPassed === true
  results.push({
    id: 'structured-feature-input-truth',
    description: '非字符串区别特征必须返回降级/未通过，不得被静默丢弃后判通过',
    passed: problemPassed,
    detail: `畸形特征 passed=${String(malformedPassed)}; 干净对照 passed=${String(cleanProblemPassed)}`,
  })

  const managedGate = await runManagedReturnGateProbe()
  results.push(managedGate)

  const figureTruth = runFigureEvidenceProbe()
  results.push(figureTruth)

  const scopeTruth = runToolScopeGateProbe()
  results.push(scopeTruth)

  return results
}

/** 构造受管成文返回门禁探针的投影与调用作用域。 */
function managedReturnFixtures() {
  const ref = (seed: string) => ({
    resourceId: `resource_${seed.repeat(32)}`,
    revisionId: `revision_${seed.repeat(32)}`,
    snapshotDigest: `sha256:${seed.repeat(64)}`,
  })
  const matterId = `matter_${'1'.repeat(32)}`
  const projectId = `project_${'2'.repeat(32)}`
  const drafts = { claimsDraft: ref('1'), specificationDraft: ref('2'), abstractDraft: ref('3') }
  const returnBody = {
    schemaVersion: 1,
    returnId: `return_${'f'.repeat(32)}`,
    handoffId: `handoff_${'e'.repeat(32)}`,
    matterId,
    projectId,
    baseProjection: ref('4'),
    returnProjection: ref('4'),
    baseDrafts: drafts,
    returnedDrafts: drafts,
    changes: [],
    requiresDraftReview: true,
    draftStale: false,
    operationId: `operation_${'a'.repeat(32)}`,
    returnedAt: '2026-12-21T08:00:00.000Z',
    returnedBy: `actor_${'b'.repeat(32)}`,
    requestDigest: `sha256:${'c'.repeat(64)}`,
  }
  const projection = {
    records: [{
      id: `sha256:${'9'.repeat(64)}`,
      kind: 'patent.figure.return',
      status: 'valid',
      record: {
        schemaVersion: 1,
        kind: 'patent.figure.return',
        createdAt: '2026-12-21T08:00:00.000Z',
        producer: { kind: 'host', id: 'host', version: '1', actorName: '测试' },
        body: returnBody,
      },
    }],
    resources: [
      ['patent.application.claims', ref('1')],
      ['patent.application.specification', ref('2')],
      ['patent.application.abstract', ref('3')],
      ['patent.figure.workbench', ref('4')],
      ['patent.filing.draft', ref('5')],
    ].map(([domainType, resource]) => ({
      resourceId: (resource as ReturnType<typeof ref>).resourceId,
      domainType,
      scope: 'project',
      projectId,
      heads: [{
        revisionId: (resource as ReturnType<typeof ref>).revisionId,
        snapshotDigest: (resource as ReturnType<typeof ref>).snapshotDigest,
        status: 'available',
      }],
      requiresResolution: false,
    })),
    restrictionGeneration: 0,
  }
  const scope = {
    matterId,
    projectId,
    workspaceRoot: '/workspace',
    restrictionGeneration: 0,
    baseRevisions: [{ resourceId: ref('5').resourceId, revisionId: ref('5').revisionId }],
  }
  const contextWith = (value: unknown): Context => {
    const ctx = new Context()
    ctx.provide('patentCase', { readCaseProjection: () => Promise.resolve(value) } as never)
    return ctx
  }
  return { ref, matterId, projectId, projection, scope, contextWith }
}

async function errorCodeOf(operation: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await operation()
    return undefined
  } catch (error: unknown) {
    return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
  }
}

/** 受管成文返回门禁：无项目作用域可从返回记录解析、旧草案版本与缺服务均失败关闭。 */
async function runManagedReturnGateProbe(): Promise<TruthProbeResult> {
  const { ref, projection, scope, contextWith } = managedReturnFixtures()
  const blockedFormal = await errorCodeOf(() => checkManagedFilingReturnGate(
    contextWith(projection), scope as never, 'formal'))
  const review = await checkManagedFilingReturnGate(contextWith(projection), scope as never, 'review')
  const allowed = structuredClone(projection)
  const allowedRecord = allowed.records[0]
  if (allowedRecord === undefined) throw new Error('managed return probe fixture is missing a return record')
  allowedRecord.record.body.requiresDraftReview = false
  const resolvedProject = await checkManagedFilingReturnGate(
    contextWith(allowed),
    { ...scope, projectId: null } as never,
    'formal',
  )
  const staleScope = {
    ...scope,
    baseRevisions: [{ resourceId: ref('5').resourceId, revisionId: ref('6').revisionId }],
  }
  const staleFormal = await errorCodeOf(() => checkManagedFilingReturnGate(
    contextWith(allowed), staleScope as never, 'formal'))
  const staleReview = await checkManagedFilingReturnGate(contextWith(allowed), staleScope as never, 'review')
  const missingService = await errorCodeOf(() => checkManagedFilingReturnGate(
    new Context(), scope as never, 'review'))
  const passed = blockedFormal === 'DRAFT_STALE'
    && (review.warnings?.length ?? 0) > 0
    && (resolvedProject.warnings ?? []).length === 0
    && resolvedProject.inputRefs?.some(item => item.startsWith('patent.figure.return:')) === true
    && staleFormal === 'REVISION_STALE'
    && staleReview.warnings?.[0]?.includes('不是当前头部版本') === true
    && missingService === 'SERVICE_UNAVAILABLE'
  return {
    id: 'managed-filing-return-gate-truth',
    description: '受管成文返回联合校验在生产作用域生效；旧草案版本、缺服务与返回阻断不得被绕过或误判',
    passed,
    detail: `正式阻断=${String(blockedFormal)} review警告=${String(review.warnings?.length ?? 0)}; `
      + `无项目作用域放行警告=${String((resolvedProject.warnings ?? []).length)}; `
      + `旧草案 formal=${String(staleFormal)} review警告=${String(staleReview.warnings?.length ?? 0)}; `
      + `缺服务=${String(missingService)}`,
  }
}

/** 图面可见性与验收重复图号真值。 */
function runFigureEvidenceProbe(): TruthProbeResult {
  const capture = (body: string): string =>
    `<svg xmlns="http://www.w3.org/2000/svg"><text x="50" y="90" font-size="4" data-dsh-role="caption" ${body}>图1</text><path d="M0 0h1v1H0z"/></svg>`
  const clean = checkSvgCaptionEvidence(capture(''), { expectedFigureNumber: 1 })
  const hiddenCases = [
    capture('display="none"'),
    capture('font-size="0%"'),
    capture('transform="scale(0)"'),
    capture('transform="matrix(0,0,0,0,0,0)"'),
    '<svg xmlns="http://www.w3.org/2000/svg"><g font-size="0"><text x="50" y="90" style="font-size:inherit" data-dsh-role="caption">图1</text></g><path d="M0 0h1v1H0z"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><style>.cap{opacity:0}</style><text x="50" y="90" font-size="4" class="cap" data-dsh-role="caption">图1</text><path d="M0 0h1v1H0z"/></svg>',
  ]
  const hiddenRejected = hiddenCases.every(svg =>
    checkSvgCaptionEvidence(svg, { expectedFigureNumber: 1 }).status === 'failed')
  const recordBase = { version: 1, artifactRef: `drawing_artifact@${'7'.repeat(64)}`, artifactDigest: 'b'.repeat(64) }
  const first = { ...recordBase, recordDigest: recordDigest(recordBase) }
  const secondBase = { ...recordBase, artifactDigest: 'c'.repeat(64) }
  const second = { ...secondBase, recordDigest: recordDigest(secondBase) }
  const duplicateBase = {
    version: 1,
    figures: [first, second],
    case: {
      version: 1,
      scope: 'case',
      caseId: 'case-1',
      figures: [
        { figureNumber: 1, artifactDigest: first.artifactDigest, recordDigest: first.recordDigest },
        { figureNumber: 1, artifactDigest: second.artifactDigest, recordDigest: second.recordDigest },
      ],
      checks: {},
      summary: '验收',
    },
  }
  const duplicateRejected = (() => {
    try {
      assertFigureAcceptanceFile({ ...duplicateBase, recordDigest: recordDigest(duplicateBase) } as never)
      return false
    } catch (error: unknown) {
      return error instanceof Error && error.message.includes('figureNumber 重复')
    }
  })()
  return {
    id: 'figure-evidence-truth',
    description: '隐藏图号不得作为可见证据；验收文件不得含重复 figureNumber',
    passed: clean.status === 'passed' && hiddenRejected && duplicateRejected,
    detail: `干净图号=${clean.status}; 隐藏图号拒绝=${String(hiddenRejected)} (${String(hiddenCases.length)} 例); 重复图号拒绝=${String(duplicateRejected)}`,
  }
}

/** 工具范围与权限门禁真值。 */
function runToolScopeGateProbe(): TruthProbeResult {
  const defaultScope = ruleCheckGateOutcome({ blocked: false }, 'patent')
  const drafting = ruleCheckGateOutcome({ blocked: false }, 'patent-drafting')
  const blocked = ruleCheckGateOutcome({ blocked: true }, 'patent-drafting')
  const passed = defaultScope.outcome === 'not_assessed'
    && defaultScope.conditions.includes('insufficient-scope')
    && drafting.outcome === 'passed'
    && blocked.outcome === 'failed'
    && !ruleCheckScopeCoversFilingDrafting('patent')
    && ruleCheckScopeCoversFilingDrafting('patent-drafting')
  return {
    id: 'tool-scope-gate-truth',
    description: '默认 rule_check scope 不得覆盖成文规则域；成文 scope 通过、阻断结果为失败',
    passed,
    detail: `默认 scope=${defaultScope.outcome}(${defaultScope.conditions.join(',')}); `
      + `成文 scope=${drafting.outcome}; 阻断=${blocked.outcome}`,
  }
}

/** 读取已记录的基线；缺失或形状不符时抛错。 */
function readBaseline(): TruthBaseline {
  const parsed = JSON.parse(readFileSync(resolve(BASELINE_PATH), 'utf8')) as {
    schemaVersion?: unknown
    recordedAt?: unknown
    command?: unknown
    environment?: unknown
    knownFailures?: unknown
    results?: unknown
  }
  if (parsed.schemaVersion !== 1 || typeof parsed.recordedAt !== 'string'
    || typeof parsed.command !== 'string' || typeof parsed.environment !== 'string'
    || !Array.isArray(parsed.knownFailures) || !Array.isArray(parsed.results)) {
    throw new Error(`patent-quality-truth-eval: ${BASELINE_PATH} 形状非法`)
  }
  return parsed as TruthBaseline
}

/** 对照基线检查当前结果：不允许新增失败或让已知失败过期。 */
export function compareWithBaseline(results: readonly TruthProbeResult[], baseline: TruthBaseline): string[] {
  const problems: string[] = []
  const currentFailures = new Set(results.filter(result => !result.passed).map(result => result.id))
  const knownFailures = new Set(baseline.knownFailures)
  const baselineIds = new Set(baseline.results.map(result => result.id))
  const currentIds = new Set(results.map(result => result.id))
  for (const id of currentFailures) {
    if (!knownFailures.has(id)) problems.push(`探针新增失败：${id}`)
  }
  for (const id of knownFailures) {
    if (!currentFailures.has(id)) problems.push(`已知失败已转绿但基线未更新：${id}`)
  }
  for (const id of currentIds) {
    if (!baselineIds.has(id)) problems.push(`基线缺少探针记录：${id}`)
  }
  for (const id of baselineIds) {
    if (!currentIds.has(id)) problems.push(`基线包含已不存在的探针：${id}`)
  }
  return problems.sort()
}

/**
 * Build a baseline record from current results.
 * @param results - Current truth probe results.
 * @param recordedAt - Recording timestamp to store.
 * @returns Baseline record with sorted known failures.
 */
export function createBaseline(
  results: readonly TruthProbeResult[],
  recordedAt: string = new Date().toISOString(),
  metadata: { readonly command?: string; readonly environment?: string } = {},
): TruthBaseline {
  return {
    schemaVersion: 1,
    recordedAt,
    command: metadata.command ?? TRUTH_EVAL_COMMAND,
    environment: metadata.environment ?? truthEvalEnvironment(),
    knownFailures: results.filter(result => !result.passed).map(result => result.id).sort(),
    results: results.map(result => ({
      id: result.id,
      status: result.passed ? 'passed' : 'failed',
      detail: result.detail,
    })),
  }
}

/** 把当前结果写为冻结基线。 */
function writeBaseline(results: readonly TruthProbeResult[]): TruthBaseline {
  const baseline = createBaseline(results, new Date().toISOString(), {
    command: TRUTH_EVAL_COMMAND,
    environment: truthEvalEnvironment(),
  })
  writeFileSync(resolve(BASELINE_PATH), `${JSON.stringify(baseline, null, 2)}\n`, 'utf8')
  return baseline
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) {
  const fixtures = loadFixtures()
  const results = await runTruthProbes(fixtures)
  for (const result of results) {
    process.stdout.write(`${result.passed ? 'PASS' : 'KNOWN_FAIL'} ${result.id}: ${result.detail}\n`)
  }
  const failed = results.filter(result => !result.passed).map(result => result.id)
  process.stdout.write(`patent-quality-truth-eval: ${String(results.length)} probe(s), ${String(results.length - failed.length)} passed, ${String(failed.length)} failed\n`)
  if (process.argv.includes('--write')) {
    const baseline = writeBaseline(results)
    process.stdout.write(`patent-quality-truth-eval: wrote ${BASELINE_PATH} (${String(baseline.knownFailures.length)} known failure(s))\n`)
  } else if (process.argv.includes('--check')) {
    const problems = compareWithBaseline(results, readBaseline())
    if (problems.length > 0) {
      process.stderr.write('patent-quality-truth-eval: baseline check failed:\n')
      for (const problem of problems) process.stderr.write(`  ${problem}\n`)
      process.exit(1)
    }
    process.stdout.write('patent-quality-truth-eval: baseline matches\n')
  }
}
