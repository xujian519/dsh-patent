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
import {
  contentHash,
  deriveInfringementConclusion,
  filingTextsFromDraft,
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
  readonly knownFailures: readonly string[]
  readonly results: readonly { readonly id: string; readonly status: 'passed' | 'failed'; readonly detail: string }[]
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
  const lawPassed = emptyFilingMissing.length > 0
    && unrecognizedRenderMissing.length > 0
    && cleanFilingMissing.length === 0
    && cleanRenderMissing.length === 0
  results.push({
    id: 'law-verify-gate-truth',
    description: '零引用或含未识别片段的 law_verify 结果不得满足交付门禁；干净引用必须通过',
    passed: lawPassed,
    detail: `空引用 findings=${String(emptyLaw.findings.length)} unrecognized=${String(emptyLaw.unrecognized.length)} buildMissing=${String(emptyFilingMissing.length)}; `
      + `部分未识别 findings=${String(unrecognizedLaw.findings.length)} unrecognized=${String(unrecognizedLaw.unrecognized.length)} renderMissing=${String(unrecognizedRenderMissing.length)}; `
      + `干净引用 findings=${String(cleanLaw.findings.length)} buildMissing=${String(cleanFilingMissing.length)} renderMissing=${String(cleanRenderMissing.length)}`,
  })

  const badChart = { ...fixtures.dependentClaim.badChart, claims: fixtures.dependentClaim.claims }
  const cleanChart = { ...fixtures.dependentClaim.cleanChart, claims: fixtures.dependentClaim.claims }
  const badCoverage = deriveInfringementConclusion(badChart).coverage[0]
  const cleanCoverage = deriveInfringementConclusion(cleanChart).coverage[0]
  const dependentPassed = badCoverage?.outcome === 'not-covered' && cleanCoverage?.outcome === 'literal'
  results.push({
    id: 'dependent-claim-parent-features',
    description: '从属权项必须并入引用链特征；缺独立权项特征不得判 literal',
    passed: dependentPassed,
    detail: `坏例 outcome=${badCoverage?.outcome ?? 'missing'} claimNo=${String(badCoverage?.claimNo ?? '-')}; `
      + `干净对照 outcome=${cleanCoverage?.outcome ?? 'missing'}`,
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

  return results
}

/** 读取已记录的基线；缺失或形状不符时抛错。 */
function readBaseline(): TruthBaseline {
  const parsed = JSON.parse(readFileSync(resolve(BASELINE_PATH), 'utf8')) as {
    schemaVersion?: unknown
    knownFailures?: unknown
    results?: unknown
  }
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.knownFailures) || !Array.isArray(parsed.results)) {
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
): TruthBaseline {
  return {
    schemaVersion: 1,
    recordedAt,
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
  const baseline = createBaseline(results)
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
