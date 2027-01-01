/**
 * `evaluate_evidence` tool: deterministic triple-attribute evidence judgment
 * (relevance / legality / authenticity) plus type-specific checks and burden
 * allocation. Ported from Sati's evaluateEvidence.ts; the engine and evidence
 * rules live in @deepseek-ai/dsh-patent-core (rules asset shipped by dsh-patent-rule).
 *
 * The EVI-011 guard fields (notarized / legalized / translated) are carried
 * through as external inputs; the monotonic deny guard is registered separately
 * by @deepseek-ai/dsh-patent-rule.
 * @module @deepseek-ai/dsh-patent-tools/tool/evaluate-evidence
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { InferValue, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { toJsonArray, toJsonValue } from './internal/json-value.ts'
import { isDataRecord, recordNumberOr, recordText } from './internal/json-read.ts'
import {
  createSpan,
  isMonthOnlyDate,
  normalizeCaseType,
  parseDateFlexible,
} from '@deepseek-ai/dsh-patent-core'
import { loadEvidenceRulesEngine } from '@deepseek-ai/dsh-patent-core-host'
import type { CaseType, EvidenceDirection, EvidenceType } from '@deepseek-ai/dsh-patent-core'
import { EvidenceEngine } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'

/** Input for the evaluate_evidence tool (triple-attribute evidence judgment). */
export type EvaluateEvidenceInput = {
  /** Evidence description (verbatim excerpt; public-use four-elements identification). */
  snippet: string
  /** Source URI (web:https://... / patent:CN... / file://...). */
  sourceUri?: string
  /** Evidence date (multi-format). */
  docVersion?: string
  /** Content hash (authenticity/integrity check). */
  contentHash?: string
  /** Evidence direction: supporting / contradicting / neutral. */
  direction?: EvidenceDirection
  /** Bound conclusion ids (relevance bonus). */
  claimRefs?: string[]
  /** Explicit evidence type (defaults to sourceUri-scheme inference). */
  evidenceType?: EvidenceType
  /** 证据原文语言（zh/中文/en/ja 等）；域外证据声明非中文时 EVI-011 同时要求中文译本。 */
  language?: string
  /** Filing date (prior-art date determination). */
  filingDate?: string
  /** Earliest priority date; the earlier of the two bounds prior-art status. */
  priorityDate?: string
  /** Case type (burden allocation): invalidation / infringement / new_product_method. */
  caseType?: string
  /** Overseas evidence notarized (EVI-011). */
  notarized?: boolean
  /** Overseas evidence legalized (EVI-011). */
  legalized?: boolean
  /** Foreign evidence translated (EVI-011). */
  translated?: boolean
  /** Witness interest disclosed (EVI-012). */
  witnessDisclosed?: boolean
  /** Well-known fact (EVI-013). */
  isWellKnown?: boolean
  /** Uncontested fact (EVI-013). */
  isUncontested?: boolean
  /** Deadline defined (EVI-051). */
  deadlineDefined?: boolean
  /** Submitted within deadline (EVI-051). */
  submissionWithinDeadline?: boolean
  /** Collection legality (EVI-002). */
  collectionLegal?: boolean
  /** Supporting evidence count (EVI-030). */
  supportingCount?: number
  /** Contradicting evidence count (EVI-030). */
  contradictingCount?: number
  /** Custody chain traceable (EVI-050). */
  custodyChainTraceable?: boolean
  /** Integrity verified (EVI-050). */
  integrityVerified?: boolean
}

/** Score and level for one evidence attribute. */
const DIMENSION_JUDGMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    score: { type: 'number', required: true },
    level: { type: 'string', required: true },
  },
} as const

/** One issue flagged by the evidence judgment. */
const JUDGMENT_ISSUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    type: { type: 'string', required: true },
    description: { type: 'string', required: true },
    severity: { type: 'string', required: true },
  },
} as const

/** Canonical evidence judgment schema. */
const JUDGMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    spanId: { type: 'string', required: true },
    overallScore: { type: 'number', required: true },
    confidence: { type: 'number', required: true },
    relevance: { ...DIMENSION_JUDGMENT_SCHEMA, required: true },
    legality: { ...DIMENSION_JUDGMENT_SCHEMA, required: true },
    authenticity: { ...DIMENSION_JUDGMENT_SCHEMA, required: true },
    /** Domain-specific checks vary by evidence type and are not one closed object shape. */
    typeSpecific: { type: 'json' },
    flaggedIssues: { type: 'array', required: true, items: JUDGMENT_ISSUE_SCHEMA },
    reasoning: { type: 'string', required: true },
  },
} as const

/** Burden-of-proof allocation schema. */
const BURDEN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    burdenHolder: { type: 'string', required: true },
    standard: { type: 'string', required: true },
    hasShifted: { type: 'boolean', required: true },
    /** Present when the burden shifted; the engine reports why. */
    shiftReason: { type: 'string' },
    reasoning: { type: 'string', required: true },
  },
} as const

/** One rule whose conditions were all satisfied. */
const RULE_MATCHED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ruleId: { type: 'string', required: true },
    name: { type: 'string', required: true },
    action: { type: 'string', required: true },
    severity: { type: 'string', required: true },
  },
} as const

/** One rule awaiting external inputs. */
const RULE_PENDING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ruleId: { type: 'string', required: true },
    name: { type: 'string', required: true },
    pendingInputs: { type: 'array', required: true, items: { type: 'string' } },
  },
} as const

/** Output schema of `evaluate_evidence`; the exported output type is inferred from it. */
const EVALUATE_EVIDENCE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    judgment: { ...JUDGMENT_SCHEMA, required: true },
    burden: BURDEN_SCHEMA,
    /** Actually-applied rules (all conditions satisfied). */
    rulesMatched: { type: 'array', required: true, items: RULE_MATCHED_SCHEMA },
    /** Rules awaiting external inputs. */
    rulesPending: { type: 'array', required: true, items: RULE_PENDING_SCHEMA },
    /** Whether a non-empty evidence rule set was evaluated (false falls back to default weights). */
    rulesEvaluated: { type: 'boolean', required: true },
    /** Whether rule loading produced degradation warnings. */
    rulesDegraded: { type: 'boolean', required: true },
    /** Loaded evidence-rules asset path when the tool loaded it. */
    ruleSource: { type: 'string' },
    /** Rule asset loading warnings, visible even when rules still loaded partially. */
    ruleWarnings: { type: 'array', required: true, items: { type: 'string' } },
  },
} as const

/** Output of the evaluate_evidence tool (judgment, burden, matched/pending rules). */
export type EvaluateEvidenceOutput = InferValue<typeof EVALUATE_EVIDENCE_OUTPUT_SCHEMA>

/** Injected engine + rule-asset dirs (tests override; production wires the core evidence engine). */
export type EvaluateEvidenceDeps = {
  engine?: EvidenceEngine
  ruleDirs?: readonly string[]
}

/** Validate an explicit filing/priority date; month-only values cannot establish a cutoff day. */
function validateBasisDate(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === '' || parseDateFlexible(trimmed) === null || isMonthOnlyDate(trimmed)) {
    throw new PatentToolError(
      'invalid_tool_input',
      `${label} 必须是精确到日的有效日期（如 yyyy-MM-dd 或 yyyy年M月d日）`,
      { tool: 'evaluate_evidence' },
    )
  }
  return value
}

/** Validate and normalize an explicit case type against the supported closed set. */
function resolveCaseType(value: string | undefined): CaseType | undefined {
  if (value === undefined) return undefined
  const normalized = normalizeCaseType(value)
  if (normalized === undefined) {
    const shown = value.trim() === '' ? '空值' : value
    throw new PatentToolError(
      'invalid_tool_input',
      `evaluate_evidence: caseType 无法识别（${shown}）；请使用 invalidation / infringement / new_product_method 或其受支持别名`,
      { tool: 'evaluate_evidence' },
    )
  }
  return normalized
}

const DESCRIPTION = '对专利证据做确定性三性判定（相关性/合法性/真实性）与类型特定检查（电子证据/互联网公开/使用公开四要件/域外证据/公知常识），输出综合评分、举证责任分配与实际适用的证据规则。在 OA 答复、无效宣告论证引用证据前调用，可提前发现证据缺陷。'

/** Render the canonical evidence judgment into model-facing prose. */
function scoreLine(label: string, value: { score: number; level: string }): string {
  return `- ${label}: ${value.score} (${value.level})`
}

/** Render one public-use four-elements result with per-element reasons and a supplement list. */
function renderFourElements(raw: unknown): string[] {
  if (!isDataRecord(raw)) return []
  const entries: Array<[string, unknown]> = [
    ['时间', raw['timeElement']],
    ['地点', raw['placeElement']],
    ['方式', raw['methodElement']],
    ['可获取性', raw['accessibility']],
  ]
  const lines = ['', '使用公开四要件:']
  const missing: string[] = []
  for (const [label, item] of entries) {
    if (!isDataRecord(item)) {
      lines.push(`- ${label}: 未评估`)
      missing.push(`${label}：未评估`)
      continue
    }
    const met = item['met'] === true
    const score = recordNumberOr(item, 'score', 0)
    const detail = recordText(item, 'detail')
    const detailSuffix = detail === '' ? '' : ` · ${detail}`
    lines.push(`- ${label}: ${met ? '满足' : '未满足'} · 分数 ${score}${detailSuffix}`)
    if (!met) missing.push(`${label}：${detail === '' ? '缺少满足依据' : detail}`)
  }
  const overall = recordNumberOr(raw, 'overallScore', 0)
  lines.push(`- 四要件总分: ${overall} · 全部满足: ${raw['allMet'] === true ? '是' : '否'}`)
  if (missing.length > 0) lines.push('补证清单:', ...missing.map(item => `- ${item}`))
  return lines
}

/** Render date determination details visible to the model. */
function renderDateDetermination(raw: unknown): string[] {
  if (!isDataRecord(raw)) return []
  const referenceDate = recordText(raw, 'referenceDate')
  const referenceLabel = referenceDate === '' ? '未提供' : referenceDate
  const sourceDate = recordText(raw, 'sourceDate')
  const method = recordText(raw, 'method')
  const reliability = recordText(raw, 'reliability')
  return [
    '',
    `日期认定: 认定日期 ${recordText(raw, 'determined') || 'unknown'} · 构成现有技术 ${raw['isPriorArt'] === true ? '是' : '否'} · 基准日 ${referenceLabel}`
      + ` · 来源日期 ${sourceDate === '' ? 'N/A' : sourceDate} · 方法 ${method === '' ? 'N/A' : method} · 可靠性 ${reliability === '' ? 'N/A' : reliability}`,
  ]
}

/** Render type-specific evidence checks stored in the canonical JSON field. */
function renderTypeSpecific(raw: unknown): string[] {
  if (!isDataRecord(raw)) return []
  const lines = [
    ...renderDateDetermination(raw['dateDetermination']),
    ...renderFourElements(raw['fourElementsCheck']),
  ]
  const burdenDifficulty = recordText(raw, 'burdenDifficulty')
  if (burdenDifficulty !== '') lines.push(`- 举证难度: ${burdenDifficulty}`)
  const chainIntegrity = recordText(raw, 'chainIntegrity')
  if (chainIntegrity !== '') lines.push(`- 证据链完整性: ${chainIntegrity}`)
  return lines
}

function renderEvidence(value: EvaluateEvidenceOutput): string {
  const judgment = value.judgment
  const lines = [
    `evaluate_evidence(${judgment.spanId}): 综合 ${judgment.overallScore} / 置信度 ${judgment.confidence}`,
    scoreLine('相关性', judgment.relevance),
    scoreLine('合法性', judgment.legality),
    scoreLine('真实性', judgment.authenticity),
    '',
    judgment.reasoning,
    ...renderTypeSpecific(judgment.typeSpecific),
  ]
  const burden = value.burden
  if (burden !== undefined) {
    lines.push('', `举证责任: ${burden.burdenHolder}（标准 ${burden.standard}${burden.hasShifted ? '，已转移' : ''}）`, burden.reasoning)
  }
  if (value.rulesMatched.length > 0) {
    lines.push('', '适用规则:', ...value.rulesMatched.map(rule => `- [${rule.action}] ${rule.ruleId} ${rule.name}`))
  }
  if (value.rulesPending.length > 0) {
    lines.push('', '待外部输入:', ...value.rulesPending.map(rule => `- ${rule.ruleId} ${rule.name}: 需 ${rule.pendingInputs.join('、')}`))
  }
  const issues = judgment.flaggedIssues
  if (issues.length > 0) {
    lines.push('', '问题:', ...issues.map(issue => `- [${issue.severity}] ${issue.type}: ${issue.description}`))
  }
  if (value.rulesEvaluated) {
    const degradedSuffix = value.rulesDegraded ? '，存在加载警告' : ''
    lines.push('', `证据规则资产: ${value.ruleSource ?? '调用方注入引擎'}（规则评估已启用${degradedSuffix}）`)
  } else {
    lines.push('', '证据规则资产: 未加载（仅使用默认权重，证据规则未评估）')
  }
  if (value.ruleWarnings.length > 0) {
    lines.push('规则加载警告:', ...value.ruleWarnings.map(warning => `- ${warning}`))
  }
  return lines.join('\n')
}

/**
 * Build the `evaluate_evidence` tool over an injectable judgment engine.
 * @param deps - optional engine + rule-asset dir injection.
 * @returns a registry-ready tool definition.
 */
export function createEvaluateEvidenceTool(deps: EvaluateEvidenceDeps = {}): ToolDefinition {
  type EngineResolution = {
    readonly engine: EvidenceEngine
    readonly rulesEvaluated: boolean
    readonly rulesDegraded: boolean
    readonly ruleSource?: string
    readonly ruleWarnings: readonly string[]
  }
  let loaded: EngineResolution | undefined
  const resolveEngine = (): EngineResolution => {
    if (loaded !== undefined) return loaded
    if (deps.engine !== undefined) {
      loaded = {
        engine: deps.engine,
        rulesEvaluated: true,
        rulesDegraded: false,
        ruleWarnings: [],
      }
      return loaded
    }
    const result = loadEvidenceRulesEngine(deps.ruleDirs ?? [])
    const ruleCount = result.engine.getRules().length
    if (deps.ruleDirs !== undefined && (result.source === null || ruleCount === 0)) {
      throw new PatentToolError(
        'setup_required',
        `evaluate_evidence: 证据规则资产不可用（配置的 ruleDirs 未命中可解析规则，规则数 ${ruleCount}）：${result.warnings.join('；')}`,
        { tool: 'evaluate_evidence' },
      )
    }
    loaded = {
      engine: result.engine,
      rulesEvaluated: ruleCount > 0,
      rulesDegraded: result.warnings.length > 0,
      ...(result.source === null ? {} : { ruleSource: result.source }),
      ruleWarnings: result.warnings,
    }
    return loaded
  }
  return defineTool({
    name: 'evaluate_evidence',
    description: DESCRIPTION,
    parameters: {
      snippet: { type: 'string', required: true, description: '待判定证据描述（原文摘录）。' },
      sourceUri: { type: 'string', description: '来源 URI，如 web:https://example.com/page、patent:CN123、file:///path。判定平台可信度与证据类型。' },
      docVersion: { type: 'string', description: '证据日期，如 2023-01-02、2023年1月、20230102、Jan 15, 2023。' },
      contentHash: { type: 'string', description: '内容哈希（真实性/完整性校验）。' },
      direction: { type: 'string', enum: ['supporting', 'contradicting', 'neutral'], description: '证据方向。' },
      claimRefs: { type: 'array', items: { type: 'string' }, description: '绑定的结论 id 列表。' },
      evidenceType: { type: 'string', description: '显式证据类型（缺省按 sourceUri 推断）。', enum: ['general','foreign_language','overseas','electronic','witness_testimony','expert_opinion','common_knowledge','notarial_certificate','burden_of_proof','standard_of_proof','prior_art_date','procedural','internet_publication','public_use','design_comparison'] },
      language: { type: 'string', description: '证据原文语言（zh/中文/en/ja 等）。域外证据声明非中文时，EVI-011 同时要求中文译本；中文原件不要求。' },
      filingDate: { type: 'string', description: '专利申请日（公开日是否早于申请日）。' },
      priorityDate: { type: 'string', description: '优先权日。有优先权的，现有技术截止日取申请日与优先权日中较早者（专利法第22条第5款）。' },
      caseType: { type: 'string', description: '案件类型：invalidation / infringement / new_product_method。' },
      notarized: { type: 'boolean', description: '域外证据已公证（EVI-011 条件）。' },
      legalized: { type: 'boolean', description: '域外证据已认证（EVI-011 条件）。' },
      translated: { type: 'boolean', description: '外文证据已附中文译本（EVI-011 条件）。' },
      witnessDisclosed: { type: 'boolean', description: '证人利害关系已披露（EVI-012 条件）。' },
      isWellKnown: { type: 'boolean', description: '待证事实为公知常识（EVI-013 条件）。' },
      isUncontested: { type: 'boolean', description: '待证事实无争议（EVI-013 条件）。' },
      deadlineDefined: { type: 'boolean', description: '举证期限已定义（EVI-051 条件）。' },
      submissionWithinDeadline: { type: 'boolean', description: '证据在期限内提交（EVI-051 条件）。' },
      collectionLegal: { type: 'boolean', description: '证据收集主体/程序/形式合法（EVI-002 条件）。' },
      supportingCount: { type: 'number', description: '支持性证据已计数（EVI-030 证明标准条件）。' },
      contradictingCount: { type: 'number', description: '矛盾证据已计数（EVI-030 证明标准条件）。' },
      custodyChainTraceable: { type: 'boolean', description: '证据保管链可追溯（EVI-050 条件）。' },
      integrityVerified: { type: 'boolean', description: '证据完整性已核验（EVI-050 条件）。' },
    },
    output: {
      schema: EVALUATE_EVIDENCE_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderEvidence(value) }],
    },
    // oxlint-disable-next-line typescript/require-await -- tool contract requires async execute
    async execute(args) {
      const resolved = resolveEngine()
      const engine = resolved.engine
      const span = createSpan({
        snippet: args.snippet,
        ...(args.sourceUri !== undefined ? { sourceUri: args.sourceUri } : {}),
        ...(args.docVersion !== undefined ? { docVersion: args.docVersion } : {}),
        ...(args.contentHash !== undefined ? { contentHash: args.contentHash } : {}),
        direction: args.direction ?? 'neutral',
        ...(args.claimRefs !== undefined ? { claimRefs: args.claimRefs } : {}),
      })
      const caseType = resolveCaseType(args.caseType)
      const external = {
        ...(args.notarized !== undefined ? { notarized: args.notarized } : {}),
        ...(args.legalized !== undefined ? { legalized: args.legalized } : {}),
        ...(args.translated !== undefined ? { translated: args.translated } : {}),
        ...(args.language !== undefined ? { language: args.language } : {}),
        ...(args.witnessDisclosed !== undefined ? { witnessDisclosed: args.witnessDisclosed } : {}),
        ...(args.isWellKnown !== undefined ? { isWellKnown: args.isWellKnown } : {}),
        ...(args.isUncontested !== undefined ? { isUncontested: args.isUncontested } : {}),
        ...(args.deadlineDefined !== undefined ? { deadlineDefined: args.deadlineDefined } : {}),
        ...(args.submissionWithinDeadline !== undefined ? { submissionWithinDeadline: args.submissionWithinDeadline } : {}),
        ...(args.collectionLegal !== undefined ? { collectionLegal: args.collectionLegal } : {}),
        ...(caseType !== undefined ? { caseType } : {}),
        ...(args.supportingCount !== undefined ? { supportingCount: args.supportingCount } : {}),
        ...(args.contradictingCount !== undefined ? { contradictingCount: args.contradictingCount } : {}),
        ...(args.custodyChainTraceable !== undefined ? { custodyChainTraceable: args.custodyChainTraceable } : {}),
        ...(args.integrityVerified !== undefined ? { integrityVerified: args.integrityVerified } : {}),
      }
      const filingDate = validateBasisDate(args.filingDate, 'filingDate')
      const priorityDate = validateBasisDate(args.priorityDate, 'priorityDate')
      const basis = {
        ...(filingDate !== undefined ? { filingDate } : {}),
        ...(priorityDate !== undefined ? { priorityDate } : {}),
      }
      const judgment = engine.judge(span, basis, args.evidenceType, external)
      const burden = caseType !== undefined ? engine.assessBurdenOfProof(caseType) : undefined

      return {
        judgment: toJsonValue({
          spanId: judgment.spanId,
          overallScore: Number(judgment.overallScore.toFixed(3)),
          confidence: judgment.confidence,
          relevance: { score: judgment.relevanceJudgment?.score ?? 0, level: judgment.relevanceJudgment?.level ?? 'low' },
          legality: { score: judgment.legalityJudgment?.score ?? 0, level: judgment.legalityJudgment?.level ?? 'low' },
          authenticity: { score: judgment.authenticityJudgment?.score ?? 0, level: judgment.authenticityJudgment?.level ?? 'low' },
          ...(judgment.typeSpecificJudgment !== undefined
            ? { typeSpecific: toJsonValue(judgment.typeSpecificJudgment) }
            : {}),
          flaggedIssues: judgment.flaggedIssues,
          reasoning: judgment.reasoning,
        }),
        ...(burden !== undefined ? { burden: toJsonValue(burden) } : {}),
        rulesMatched: toJsonArray(judgment.rulesApplied
          .filter(r => r.satisfied)
          .map(r => ({ ruleId: r.ruleId, name: r.name, action: r.action, severity: r.severity }))),
        rulesPending: toJsonArray(judgment.rulesApplied
          .filter(r => r.pendingInputs.length > 0)
          .map(r => ({ ruleId: r.ruleId, name: r.name, pendingInputs: r.pendingInputs }))),
        rulesEvaluated: resolved.rulesEvaluated,
        rulesDegraded: resolved.rulesDegraded,
        ...(resolved.ruleSource === undefined ? {} : { ruleSource: resolved.ruleSource }),
        ruleWarnings: [...resolved.ruleWarnings],
      }
    },
  })
}
