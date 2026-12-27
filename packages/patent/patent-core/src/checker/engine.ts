/**
 * src/patent/checker — 引擎：确定性规则评估 + 聚合判级。
 *
 * 移植自 Mady domains/workflows/patent/rule_engine.go。核心语义：
 * - Evaluate：按域过滤规则，逐条执行 CheckType 分派检查，仅收集失败结果。
 * - Aggregate：判级模型——任一 Level-0(Must) / Level-1(Should) 失败 → blocked；
 *   3 条及以上 Level-2(Quality) 失败 → needs_revision；否则 pass。
 * - 关键词匹配：同义词扩展 + 命中前 60 字符窗口否定检测（"不具有/未发现/…"不误报）。
 */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {
  CheckRule,
  CheckType,
  RuleCheckResult,
  RuleEngineOptions,
  Verdict,
} from './types.ts'
import { LevelMust, LevelQuality, LevelShould } from './types.ts'
import {
  NEGATION_WINDOW,
  claimDimensionPatterns,
  negationPatterns,
  singleComparisonBanPhrases,
  synonymMap,
} from './constants.ts'

function hasNegation(before: string): boolean {
  return negationPatterns.some((pattern) => {
    const match = pattern.exec(before)
    if (!match) return false
    // 双重否定守卫：否定模式命中位置前出现反否定前缀（"并非没有新颖性"=
    // 肯定语义），翻转判定。窗口扩大（含命中词）后此守卫必不可少，否则
    // "本发明并非没有新颖性"会被误判为否定表述。窗口取 8 字符以覆盖
    // "不能说该特征缺少" 这类隔词形式；endsWith 语义保证仅近邻前缀翻转。
    const prefix = before.slice(Math.max(0, match.index - 8), match.index)
    return !REVERSE_NEGATION_PREFIXES.some(p => prefix.endsWith(p))
  })
}

/** 反否定前缀（出现在否定模式前构成双重否定 → 肯定语义）。 */
const REVERSE_NEGATION_PREFIXES = ['并非', '并不', '不能说', '不能认为', '不可谓', '绝非', '不无']

/** 分句符：否定只作用于当前分句，不跨句、跨分号或跨行污染后文。 */
const CLAUSE_DELIMITER = /[。；;！？!?\n]/g

/** 逗号后的新主谓/转折分句标记：区分分句逗号与列举停顿。 */
const COMMA_CLAUSE_SIGNAL = /(?:认为|具备|具有|公开|提供|披露|给出|记载|显示|表明|说明|满足|符合|因此|所以|但|然而|而|且|不过)/u

/**
 * 只保留窗口内最后一个分句符之后的部分；逗号仅在后面出现新的主谓/转折
 * 标记时切断，避免把列举停顿误当成新的肯定分句。
 * @param windowText - 命中词及其前文窗口。
 * @returns 当前分句的文本。
 */
function currentClause(windowText: string): string {
  let start = 0
  for (const match of windowText.matchAll(CLAUSE_DELIMITER)) {
    start = match.index + match[0].length
  }
  const clause = windowText.slice(start)
  let commaBoundary = 0
  for (const match of clause.matchAll(/[，,]/gu)) {
    const end = match.index + match[0].length
    if (COMMA_CLAUSE_SIGNAL.test(clause.slice(end))) commaBoundary = Math.max(commaBoundary, end)
  }
  return clause.slice(commaBoundary)
}

/**
 * 检查关键词（或任一扩展同义词）是否在文本中被"肯定地"提及。
 * 检查每一次出现：命中位置前 NEGATION_WINDOW 字符内、且同一分句内出现否定模式视为否定表述，
 * 不算命中；前一处的否定不会毒化后一处的肯定。
 * 窗口含命中词本身（slice 到 idx+candidate.length），使"缺乏创造性"这类
 * "否定词+目标词"组合模式可命中（窗口只到 idx 时仅含"缺乏"）。
 * @param text - 待检查的文本。
 * @param keyword - 目标关键词（及其同义词）须被肯定提及。
 * @returns 是否被肯定提及。
 */
export function matchKeyword(text: string, keyword: string): boolean {
  const candidates = [keyword, ...(synonymMap[keyword] ?? [])]
  const lower = text.toLowerCase()
  for (const candidate of candidates) {
    // 空关键词的 indexOf('') 恒为 0，且不推进游标会死循环；它不是可命中的要素。
    if (candidate.length === 0) continue
    const needle = candidate.toLowerCase()
    let idx = lower.indexOf(needle)
    // 前一处命中的否定语境不能毒化后文：D1 缺少 X；D2 公开了 X 是常见句式。
    while (idx !== -1) {
      const start = Math.max(0, idx - NEGATION_WINDOW)
      const windowText = text.slice(start, idx + candidate.length)
      if (!hasNegation(currentClause(windowText))) return true
      idx = lower.indexOf(needle, idx + needle.length)
    }
  }
  return false
}

/**
 * 全部关键词须被肯定提及。
 * @param text - 待检查的文本。
 * @param keywords - 全部须命中的关键词列表。
 * @returns 是否全部关键词均被肯定提及。
 */
export function matchKeywordsAll(text: string, keywords: readonly string[]): boolean {
  return keywords.every(keyword => matchKeyword(text, keyword))
}

/**
 * 至少一个关键词被肯定提及。
 * @param text - 待检查的文本。
 * @param keywords - 至少一个须命中的关键词列表。
 * @returns 是否至少一个关键词被肯定提及。
 */
export function matchKeywordsAny(text: string, keywords: readonly string[]): boolean {
  return keywords.some(keyword => matchKeyword(text, keyword))
}

// =============================================================================
// CheckType 分派检查器（返回 (passed, detail)；detail 非空时优先于 rule.message）
// =============================================================================

/**
 * 全部须命中关键词检查的通用实现：任一未命中即失败并返回 detail。
 * @param text - 待检查的文本。
 * @param elements - 全部须命中的关键词列表（可空）。
 * @param detail - 失败时返回的提示信息。
 * @returns 通过返回 [true, '']，失败返回 [false, detail]。
 */
function checkRequiredAll(
  text: string,
  elements: readonly string[] | undefined,
  detail: string,
): [boolean, string] {
  return matchKeywordsAll(text, elements ?? []) ? [true, ''] : [false, detail]
}

function checkNovelty(text: string, rule: CheckRule): [boolean, string] {
  if (!matchKeywordsAll(text, rule.requiredElements ?? [])) {
    return [false, '新颖性分析缺少必要要素（如单独对比、现有技术认定）']
  }
  if (rule.singleComparison === true) {
    for (const phrase of singleComparisonBanPhrases) {
      let idx = text.indexOf(phrase)
      while (idx !== -1) {
        if (!hasBanPhraseNegation(text, idx)) {
          return [false, '新颖性分析违反单独对比原则：不应将多份对比文件结合']
        }
        idx = text.indexOf(phrase, idx + 1)
      }
    }
  }
  return [true, '']
}

function checkInventiveness(text: string, rule: CheckRule): [boolean, string] {
  const steps = rule.stepElements
  // 不声明 stepElements 的创造性规则走 pathElements 等其他判据；声明了却不足三步则文本无从判定，
  // 按通过放行等于给了一条永不失败的门禁。
  if (steps === undefined) return [true, '']
  if (steps.length < 3) {
    return [false, `创造性规则 ${rule.id} 不足三步（stepElements 需三组），规则不可判定`]
  }
  for (let i = 0; i < 3; i += 1) {
    /* v8 ignore next -- the length >= 3 guard above guarantees steps[0..2] */
    if (!matchKeywordsAny(text, steps[i] ?? [])) {
      return [false, '创造性分析缺少三步法必要步骤（最接近现有技术→区别技术特征→技术启示）']
    }
  }
  return [true, '']
}

function checkClaimAnalysis(text: string, rule: CheckRule): [boolean, string] {
  for (const dim of rule.dimensions ?? []) {
    const patterns = claimDimensionPatterns[dim]
    if (patterns === undefined) {
      return [false, `权利要求规则 ${rule.id} 含未知维度「${dim}」，规则不可判定`]
    }
    if (!matchKeywordsAny(text, patterns)) {
      return [false, '权利要求分析缺少必要维度（清楚性/说明书支持/必要技术特征/一致性）']
    }
  }
  return [true, '']
}

/** 禁语否定前缀检测：命中位置前 8 字符内出现否定词且紧邻（≤4 个非标点字符）视为否定语境。 */
function hasBanPhraseNegation(text: string, idx: number): boolean {
  const before = text.slice(Math.max(0, idx - 8), idx)
  // "不仅/不只是" 为双重否定（肯定语义），不视为否定语境
  return /(?:未|不|没有|不会|未曾|并未|并非|无需)(?![仅只])[^，。；;、]{0,4}$/.test(before)
}

/**
 * 说明书撰写质量（spec-checklist 规则化）：
 * - RequiredAspects 全部须被肯定提及（结构完整性/实施例/问题-方案-效果三段式等）；
 * - BanPhrases 被肯定提及即失败（商业宣传用语、超出原始公开范围的 A33 风险表述）；
 *   "未超出原申请记载范围" 等否定语境不误报。
 */
function checkSpec(text: string, rule: CheckRule): [boolean, string] {
  /* v8 ignore next -- the first operand's length check only evaluates it when requiredAspects is non-empty */
  if ((rule.requiredAspects?.length ?? 0) > 0 && !matchKeywordsAll(text, rule.requiredAspects ?? [])) {
    return [false, '说明书缺少必要要素（章节结构/实施例/问题-方案-效果对应）']
  }
  for (const phrase of rule.banPhrases ?? []) {
    let idx = text.indexOf(phrase)
    while (idx !== -1) {
      if (!hasBanPhraseNegation(text, idx)) {
        return [false, `说明书包含禁止表述：${phrase}`]
      }
      idx = text.indexOf(phrase, idx + 1)
    }
  }
  return [true, '']
}

function checkReasoningPath(text: string, rule: CheckRule): [boolean, string] {
  /* v8 ignore next -- callers only reach here when pathElements is non-empty */
  const steps = rule.pathElements ?? []
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i] ?? []
    if (!matchKeywordsAny(text, step)) {
      return [false, `推理路径步骤${i + 1}不完整，缺少关键词：${step.join('/')}`]
    }
  }
  return [true, '']
}

// =============================================================================
// 单条规则评估
// =============================================================================

function evaluateRule(rule: CheckRule, text: string): { passed: boolean; detail: string } {
  let passed: boolean
  let detail: string
  switch (rule.checkType) {
    case 'patent_novelty':
      [passed, detail] = checkNovelty(text, rule)
      break
    case 'patent_inventiveness':
      [passed, detail] = checkInventiveness(text, rule)
      break
    case 'patent_infringement':
      [passed, detail] = checkRequiredAll(text, rule.requiredElements, '侵权分析缺少必要对比要素（如全面覆盖、技术特征比对）')
      break
    case 'patent_disclosure':
      [passed, detail] = checkRequiredAll(text, rule.requiredAspects, '充分公开分析缺少必要审查维度（如能够实现、技术效果）')
      break
    case 'patent_claim_analysis':
      [passed, detail] = checkClaimAnalysis(text, rule)
      break
    case 'patent_design_comparison':
      [passed, detail] = checkRequiredAll(text, rule.requiredElements, '外观设计对比分析缺少必要要素（如整体视觉效果、产品种类认定）')
      break
    case 'patent_public_access':
      [passed, detail] = checkRequiredAll(text, rule.requiredElements, '公开方式判断缺少必要要素（如公开方式认定、公开日核实）')
      break
    case 'patent_amendment_scope':
      [passed, detail] = checkRequiredAll(text, rule.requiredElements, '修改超范围分析缺少必要要素（如原申请文件范围、直接且毫无疑义的确定）')
      break
    case 'patent_subject_matter':
      [passed, detail] = checkRequiredAll(text, rule.requiredElements, '保护客体分析缺少必要要素（如技术方案认定、排除客体分析）')
      break
    case 'patent_spec':
      [passed, detail] = checkSpec(text, rule)
      break
    default:
      assertNever(rule.checkType, 'check type')
  }
  if (!passed) return { passed: false, detail }
  // 自定义判定（语义型规则）：如原子化四检验 INV 规则在确定性关键词之外补充检测。
  if (rule.customCheck !== undefined) {
    const custom = rule.customCheck(text)
    if (!custom.passed) return { passed: false, detail: custom.detail }
  }
  // 后置校验：推理路径步骤完整性。
  if ((rule.pathElements?.length ?? 0) > 0) {
    const [pathOk, pathDetail] = checkReasoningPath(text, rule)
    if (!pathOk) return { passed: false, detail: pathDetail }
  }
  return { passed: true, detail: '' }
}

// =============================================================================
// RuleEngine
// =============================================================================

/** 归一化域过滤参数：undefined / "" → 全部；单字符串 → 单元素数组。 */
function normalizeDomains(rawDomain: string | readonly string[] | undefined): string[] {
  if (rawDomain === undefined || rawDomain === '') return []
  return typeof rawDomain === 'string' ? [rawDomain] : [...rawDomain]
}

/** 确定性规则引擎：注册、移除、查询规则，并按域过滤评估文本。 */
export class RuleEngine {
  private readonly rulesById = new Map<string, CheckRule>()

  /**
   * 注册单条规则，以 rule.id 为键。
   * @param rule - 待注册的检查规则。
   */
  register(rule: CheckRule): void {
    this.rulesById.set(rule.id, rule)
  }

  /**
   * 批量注册规则。
   * @param rules - 待注册的检查规则列表。
   */
  registerMany(rules: readonly CheckRule[]): void {
    for (const rule of rules) this.register(rule)
  }

  /**
   * 按 id 移除规则。
   * @param id - 待移除规则的 id。
   */
  remove(id: string): void {
    this.rulesById.delete(id)
  }

  /**
   * 按 id 查询规则。
   * @param id - 待查询规则的 id。
   * @returns 匹配的规则，不存在时为 undefined。
   */
  get(id: string): CheckRule | undefined {
    return this.rulesById.get(id)
  }

  /**
   * 返回全部已注册规则。
   * @returns 全部已注册规则的数组。
   */
  all(): CheckRule[] {
    return [...this.rulesById.values()]
  }

  /**
   * 评估：按域过滤规则集，逐条执行检查，返回全部失败结果（空数组 = 全部通过）。
   * 未显式传 rules 时使用注册的全部规则。domain 支持单域或多域（任一匹配即评估）。
   * @param text - 待评估的文本。
   * @param options - 评估选项（可选规则集与域过滤）。
   * @returns 全部失败规则的结果（空数组表示全部通过）。
   */
  evaluate(text: string, options: RuleEngineOptions = {}): RuleCheckResult[] {
    const rules = options.rules ?? this.all()
    const domains = normalizeDomains(options.domain)
    const results: RuleCheckResult[] = []
    const alternatives = new Map<string, { anyPassed: boolean; failures: RuleCheckResult[] }>()
    for (const rule of rules) {
      if (domains.length > 0 && rule.domain !== '' && !domains.includes(rule.domain)) continue
      const { passed, detail } = evaluateRule(rule, text)
      const group = rule.alternativeGroup
      if (group !== undefined && group !== '') {
        const entry = alternatives.get(group) ?? { anyPassed: false, failures: [] }
        if (passed) entry.anyPassed = true
        else entry.failures.push(failureOf(rule, detail))
        alternatives.set(group, entry)
        continue
      }
      if (passed) continue
      results.push(failureOf(rule, detail))
    }
    // 互斥路径：任一条成立即视为该组通过，其余成员的失败不报。
    for (const entry of alternatives.values()) {
      if (!entry.anyPassed) results.push(...entry.failures)
    }
    return results
  }
}

/** Build the reported failure for one rule. */
function failureOf(rule: CheckRule, detail: string): RuleCheckResult {
  return {
    ruleId: rule.id,
    ruleName: rule.name,
    passed: false,
    level: rule.level,
    severity: rule.severity,
    message: detail !== '' ? detail : rule.message,
    fixSuggestion: rule.fixSuggestion,
  }
}

// =============================================================================
// 聚合判级
// =============================================================================

/**
 * 判级模型（与 Mady Aggregate 一致）：
 * - 任一 Level-0 (Must) 或 Level-1 (Should) 失败 → blocked。
 * - 3 条及以上 Level-2 (Quality) 失败 → needs_revision。
 * - 否则 → pass。
 * @param results - 全部规则评估结果。
 * @returns 聚合后的判定结论。
 */
export function aggregate(results: readonly RuleCheckResult[]): Verdict {
  let level2Failures = 0
  for (const result of results) {
    if (result.passed) continue
    if (result.level <= LevelShould) return 'blocked'
    level2Failures += 1
  }
  if (level2Failures >= 3) return 'needs_revision'
  return 'pass'
}

// =============================================================================
// 报告格式化（Markdown 片段，供工具层拼入最终输出）
// =============================================================================

function levelLabel(level: RuleCheckResult['level']): string {
  switch (level) {
    case LevelMust:
      return '必须'
    case LevelShould:
      return '应当'
    case LevelQuality:
      return '质量'
  }
  /* v8 ignore next -- closed union: every declared level is handled above. */
  assertNever(level, 'rule level')
}

/** 聚合判级结论 → 报告展示标签。 */
const VERDICT_LABELS: Record<Verdict, string> = {
  pass: '✅ 通过',
  needs_revision: '⚠️ 需修改',
  blocked: '⛔ 阻断',
}

/**
 * 渲染规则检查结果为 Markdown 报告片段。
 * @param results - 全部失败规则结果。
 * @param verdict - 聚合判定结论。
 * @returns Markdown 报告文本。
 */
export function formatRuleResults(results: readonly RuleCheckResult[], verdict: Verdict): string {
  const verdictLabel = VERDICT_LABELS[verdict]
  const lines: string[] = ['## 规则引擎检查', '', `检查结论: ${verdictLabel}`, '', '']
  if (results.length === 0) {
    lines.push('所有规则检查均通过。', '')
    return lines.join('\n')
  }
  lines.push('| 规则 | 级别 | 严重度 | 问题 | 修改建议 |', '|------|------|--------|------|----------|')
  for (const result of results) {
    lines.push(
      `| ${result.ruleName} | ${levelLabel(result.level)} | ${result.severity} | ${result.message} | ` +
        `${result.fixSuggestion} |`,
    )
  }
  lines.push('')
  return lines.join('\n')
}

// 导出类型引用，供 barrel 复用（避免仅类型导入告警）。
export type { CheckType }
