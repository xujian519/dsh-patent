/**
 * `rule_check` tool: run the deterministic constitutional rule engine over text
 * and return violations with severity/action/legal basis. Ported from Sati's
 * ruleCheck.ts; the engine and rule assets live in @deepseek-ai/dsh-patent-rule.
 * @module @deepseek-ai/dsh-patent-tools/tool/rule-check
 */

import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  assetRulesRoot,
  evaluateDualRule,
  evaluateText,
  isDualInputCheck,
  loadElectricalRuleSet,
  loadPatentComplianceRuleSet,
  loadPatentFullRuleSet,
  loadRulePack,
  loadRuleSetDir,
  loadSynonymsAsset,
  mergeRuleSets,
  patentCaseDomains,
  summarizeRulePackLayers,
} from '@deepseek-ai/dsh-patent-rule'
import type { RulePackLoadResult } from '@deepseek-ai/dsh-patent-rule'
import { parseOfficeAction } from '@deepseek-ai/dsh-patent-core'
import type { RuleAction, RuleSet, RuleSetValidationIssue, RuleSeverity, RuleViolation } from '@deepseek-ai/dsh-patent-core'
import type { SynonymMap, SynonymsLoadResult } from '@deepseek-ai/dsh-patent-rule'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import { patentRuleScopeSpec } from '../rule-scope.ts'
import { requireNonBlankText } from './internal/tool-input.ts'
import { evaluatedTexts, EVALUATED_TEXT_SCHEMA, renderEvaluatedTexts } from '../internal/evaluated-input.ts'
import type { EvaluatedText } from '../internal/evaluated-input.ts'

/** Input for the rule_check tool. */
export type RuleCheckInput = {
  /** The text to check. */
  text: string
  /** Rule-set scope (default "patent" = bundled patent compliance rules). */
  scope?: string
  /**
   * 通知书正文（可选）：提供时就地确定性解析，并评估双输入规则（PR-OA-008 驳回理由
   * 覆盖、PR-OA-009 未提条款引用）；未提供时这些规则不评估，结果中显式列出。
   */
  notice?: string
  /**
   * 案卷标识（可选，案号或案卷目录）：提供时交付前置门禁把本次自检归到该案卷，
   * 其他案卷的交付不能拿它作证；省略时记为会话级记录。
   */
  caseId?: string
}

/** One rule violation rendered for the tool output; the canonical fields are owned by patent-core. */
export type RuleViolationView = Pick<
  RuleViolation,
  'ruleId' | 'ruleName' | 'severity' | 'action' | 'legalBasis' | 'message' | 'evidence' | 'line' | 'matchedSentence'
>

/** Output of the rule_check tool. */
export type RuleCheckOutput = {
  scope: string
  violations: RuleViolationView[]
  /**
   * 本次自检是否存在 block 级违规。交付前置门禁据此拒绝把一次“跑了但没通过”的
   * 自检记成前置证据；review 级命中仍由交付时的审批通道处置。
   */
  blocked: boolean
  /** Identity of the text this run evaluated, so another run can be compared with it. */
  evaluated: EvaluatedText[]
  /** Layered pack summary (scope=pack only). */
  packHeader?: string
  packWarnings?: string[]
  /** 因未提供 `notice` 或通知书没有可识别的驳回理由而未评估的双输入规则 id。 */
  dualInputSkipped?: string[]
  /** 提供了 `notice` 但解析不出驳回理由时的显式诊断；与 `dualInputSkipped` 同时出现。 */
  dualInputNoticeIssue?: string
  /** 提供了 `notice`，但当前 scope 没有可评估的双输入规则时的显式提示。 */
  noticeIgnored?: string
  /** 没有任何规则实际参与评估时为 true，模型不得把它读成“无违规”。 */
  unevaluated?: boolean
  /**
   * 规则资产降级警告（如同义词资产缺失，同义词匹配退化为纯关键词）。非空时模型
   * 据此判断本次判定强度低于完整资产。
   */
  assetWarnings?: string[]
}

/** Injectables mirroring Sati's RuleCheckDeps (tests override; defaults use the bundled assets). */
export type RuleCheckDeps = {
  /**
   * scope → 规则集（或带降级警告的加载结果）。默认使用内置资产；带警告的返回值
   * 让测试断言加载降级不会丢失。
   */
  loader?: (scope: string) => RuleSet | { ruleSet: RuleSet; warnings: readonly string[] }
  /** Synonym map loader (default: bundled rules/patent/synonyms.yaml). */
  synonyms?: () => SynonymMap
  /**
   * Synonym asset loader including its warnings; takes precedence over
   * {@link synonyms} when both are given. Tests use it to assert the
   * degradation the tool reports when the asset cannot be loaded.
   */
  synonymsAsset?: () => SynonymsLoadResult
  /** Layered rule-pack loader (default: bundled loadRulePack). */
  pack?: () => RulePackLoadResult
  /** 可选规则资产根目录覆盖（布局同内置 assets/rules）；测试与部署覆盖使用。 */
  rulesDir?: string
}

/** rule_check supported scopes (shared by the description and the runtime error). */
const AVAILABLE_SCOPES = 'patent, patent-electrical, patent-full, patent-mechanical, patent-chemical, patent-software, patent-medical, patent-legal, patent-drafting, patent-analysis, patent-oa-response, patent-invalidation, patent-invalidation-defense, patent-reexamination, patent-infringement, pack'

const DESCRIPTION = [
  'Run deterministic constitutional rule checks (keyword blocklist / pattern / structural / citation range / synonym match / quote repetition)',
  'against the given text and return violations with severity, action and legal basis.',
  'Most rules declare an applicability premise: a rule whose premise does not match the text reports nothing, so a document is only checked against the subjects it actually discusses',
  '(an answer that never touches novelty draws no novelty-completeness findings).',
  'Use before publishing compliance-sensitive output (e.g. patent conclusions, legal opinions).',
  'Pass caseId (a case number or case directory) when the check belongs to a matter so the delivery gate attributes the run to that case; omit it to record a session-level run, which only stands in for deliveries without a record for their own case.',
  "Scopes: 'patent' (general patent compliance), 'patent-electrical' (the full assets plus the H-section electrical pack),",
  "'patent-full' (every bundled asset: general compliance + nuo mirrors + hand-written merged rules, activation-reviewed),",
  "a job scope 'patent-drafting' (claim/spec drafting) / 'patent-analysis' (patentability, novelty, inventiveness) / 'patent-oa-response' / 'patent-invalidation' / 'patent-invalidation-defense' / 'patent-reexamination' / 'patent-infringement'",
  "(the 'patent-full' assets restricted to that job's rule domains: its own document plus the clauses it must answer or establish),",
  "a domain scope 'patent-mechanical', 'patent-chemical', 'patent-software', 'patent-medical' or 'patent-legal' (the full assets plus that domain's rule pack: argument-completeness rules the general assets do not carry),",
  "or 'pack' (layered rule pack assembled from the project manifest .sati/rules.yaml: base + domains + overrides).",
  'With the office-action notice at hand, a job scope also takes notice=通知书正文: the two dual-input rules (PR-OA-008 驳回理由覆盖 / PR-OA-009 未提条款引用) then run against the response; without notice they are listed as unevaluated.',
  'A missing or malformed synonym asset degrades synonym-match rules to literal keywords; the result then carries assetWarnings so the check strength is visible.',
  'Rules whose declared validity.effectiveTo has passed are listed in assetWarnings with their guideline revision and replacement rule.',
  'Every result ends with an 评估输入 line giving the character count and digest of the text this run actually read: keep that line when you transcribe the result, so a later run can show whether it read the same text.',
].join(' ')

/** 处置级别排序：先让硬拦截与待审项出现在前，避免 block 被几十条 warn 淹没。 */
const ACTION_RANK: Record<RuleAction, number> = { block: 0, review: 1, warn: 2, log: 3 }
const SEVERITY_RANK: Record<RuleSeverity, number> = { critical: 0, major: 1, minor: 2 }

/**
 * 按处置级别、再按严重度排序违规；同级保持规则集原顺序。
 * @param violations - 待排序的违规视图。
 * @returns 排序后的新数组。
 */
function orderedViolations(violations: readonly RuleViolationView[]): RuleViolationView[] {
  return [...violations].sort((a, b) =>
    ACTION_RANK[a.action] - ACTION_RANK[b.action]
    || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
}

/** Render the canonical rule-check value into model-facing prose. */
function renderRuleCheck(value: RuleCheckOutput): string {
  const header = value.packHeader !== undefined ? `${value.packHeader}\n` : ''
  const warnings = value.packWarnings !== undefined && value.packWarnings.length > 0 ? `\n加载警告: ${value.packWarnings.join('；')}` : ''
  const assetWarnings = value.assetWarnings !== undefined && value.assetWarnings.length > 0
    ? `\n资产警告: ${value.assetWarnings.join('；')}`
    : ''
  const evaluated = renderEvaluatedTexts(value.evaluated)
  const skipped = value.dualInputSkipped !== undefined && value.dualInputSkipped.length > 0
    ? `\n双输入规则未评估（${value.dualInputNoticeIssue ?? '未提供 notice'}）: ${value.dualInputSkipped.join('、')}`
    : ''
  const ignored = value.noticeIgnored !== undefined ? `\n提示: ${value.noticeIgnored}` : ''
  const blocked = value.blocked
    ? '\n门禁结论: 存在 block 级违规，这次自检不能作为交付前置证据；修订后重跑。'
    : ''
  // `text` is a required input, so an evaluation always reports at least one identity.
  const trailer = `${warnings}${assetWarnings}${skipped}${ignored}${blocked}\n${evaluated}`
  if (value.violations.length === 0) {
    return `${header}rule_check(${value.scope}): ${value.unevaluated === true ? '未评估' : '无违规'}${trailer}`
  }
  const counts = new Map<string, number>()
  for (const violation of value.violations) counts.set(violation.action, (counts.get(violation.action) ?? 0) + 1)
  const breakdown = ['block', 'review', 'warn', 'log']
    .filter(action => (counts.get(action) ?? 0) > 0)
    .map(action => `${action} ${counts.get(action)}`)
    .join(' / ')
  const lines = orderedViolations(value.violations).map((v) => {
    const basis = v.legalBasis ? `（依据：${v.legalBasis}）` : ''
    const evidence = v.evidence.length > 0 ? ` 命中「${v.evidence.join('」「')}」` : ''
    const where = v.line !== undefined && v.matchedSentence !== undefined
      ? `（第 ${v.line} 行「${v.matchedSentence}」）`
      : ''
    return `- [${v.severity}/${v.action}] ${v.ruleId} ${v.ruleName}：${v.message}${evidence}${where}${basis}`
  })
  const summary = `rule_check(${value.scope}): 发现 ${value.violations.length} 条违规（${breakdown}）`
  return `${header}${summary}\n${lines.join('\n')}${trailer}`
}

const VIOLATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ruleId: { type: 'string', required: true },
    ruleName: { type: 'string', required: true },
    severity: { type: 'string', required: true, enum: ['critical', 'major', 'minor'] },
    action: { type: 'string', required: true, enum: ['block', 'review', 'warn', 'log'] },
    legalBasis: { type: 'string' },
    message: { type: 'string', required: true },
    evidence: { type: 'array', required: true, items: { type: 'string' } },
    line: { type: 'number' },
    matchedSentence: { type: 'string' },
  },
} as const

/**
 * 规则集校验问题 → 模型可见的加载警告文本。
 * @param issues - 规则加载器返回的问题。
 * @returns 按原顺序的警告文本。
 */
export function ruleWarningMessages(issues: readonly RuleSetValidationIssue[]): string[] {
  return issues.map(issue => issue.message)
}

/**
 * 已过有效期的规则告警：`validity.effectiveTo` 早于今天即不再现行。
 *
 * 只对声明了有效期的规则判定——未声明表示「尚未评估」，不能当作现行，
 * 也不能当作失效；其余状态由资产评审补齐。
 * @param ruleSet - 已加载的规则集。
 * @param today - 比较基准日（YYYY-MM-DD）；默认取当前 UTC 日期。
 * @returns 每条失效规则一条告警；全部现行时为空。
 */
export function staleRuleWarnings(ruleSet: RuleSet, today = new Date().toISOString().slice(0, 10)): string[] {
  return ruleSet.rules.flatMap((rule) => {
    const validity = rule.validity
    if (validity?.effectiveTo === undefined || validity.effectiveTo >= today) return []
    const revision = validity.guidelineRevision === undefined ? '未声明' : validity.guidelineRevision
    return [`规则 ${rule.id} 已于 ${validity.effectiveTo} 失效（适用指南版本 ${revision}），请核对现行文本${validity.supersededBy === undefined ? '' : `（替代规则 ${validity.supersededBy}）`}`]
  })
}

/**
 * Build the `rule_check` tool over injectable rule-set loaders.
 * @param deps - optional loader injections (defaults use the bundled patent-rule assets).
 * @returns a registry-ready tool definition.
 */
export function createRuleCheckTool(deps: RuleCheckDeps = {}): ToolDefinition {
  // One entry per scope: the rule set is fixed for the process (bundled assets or an
  // injected loader), so the keyed cache this used to carry could never invalidate.
  const cache = new Map<string, {
    ruleSet: RuleSet
    pack: RulePackLoadResult | null
    warnings: readonly string[]
  }>()

  const resolve = (scope: string): {
    ruleSet: RuleSet
    pack: RulePackLoadResult | null
    warnings: readonly string[]
  } => {
    const isPack = scope === 'pack' && deps.loader === undefined
    const scopeSpec = patentRuleScopeSpec(scope)
    const cached = cache.get(scope)
    if (cached !== undefined) return { ruleSet: cached.ruleSet, pack: cached.pack, warnings: cached.warnings }
    let ruleSet: RuleSet
    let pack: RulePackLoadResult | null = null
    // 默认资产加载器的降级警告随结果返回；丢弃它们会让模型以为规则集完整。
    let warnings: readonly string[] = []
    if (isPack) {
      if (deps.pack) {
        pack = deps.pack()
      } else {
        pack = loadRulePack(deps.rulesDir === undefined ? {} : { rulesDir: deps.rulesDir })
      }
      ruleSet = pack.ruleSet
    } else if (deps.loader) {
      const loaded = deps.loader(scope)
      if ('ruleSet' in loaded) {
        ruleSet = loaded.ruleSet
        warnings = loaded.warnings
      } else {
        ruleSet = loaded
      }
    } else if (scopeSpec?.kind === 'compliance') {
      const loaded = loadPatentComplianceRuleSet(deps.rulesDir)
      ruleSet = loaded.ruleSet
      warnings = loaded.warnings
    } else if (scopeSpec?.kind === 'full') {
      // 全量资产 scope 共用一条加载路径：patent-full 只取全量资产，领域 scope 再叠加
      // 该领域规则包（电学单文件或其他领域目录）；域包不在 loadPatentFullRuleSet 里。
      const full = loadPatentFullRuleSet(deps.rulesDir)
      if (scopeSpec.pack === null) {
        ruleSet = full.ruleSet
        warnings = full.warnings
      } else if (scopeSpec.pack.kind === 'electrical') {
        const electrical = loadElectricalRuleSet(deps.rulesDir)
        ruleSet = mergeRuleSets([full.ruleSet, electrical.ruleSet])
        warnings = [...full.warnings, ...electrical.warnings]
      } else {
        const domainDir = join(assetRulesRoot(deps.rulesDir), 'domains', scopeSpec.pack.directory)
        const domain = loadRuleSetDir(domainDir)
        if (domain.ruleSets.length === 0) {
          throw new PatentToolError(
            'setup_required',
            `rule_check(${scope}): 领域规则包无可加载规则文件（${domainDir}）；显式选择的领域 scope 不能缺少领域规则。`,
            { tool: 'rule_check', scope },
          )
        }
        ruleSet = mergeRuleSets([full.ruleSet, ...domain.ruleSets])
        warnings = [...full.warnings, ...ruleWarningMessages(domain.warnings)]
      }
    } else if (scopeSpec?.kind === 'case') {
      const loaded = loadPatentFullRuleSet(deps.rulesDir)
      ruleSet = loaded.ruleSet
      warnings = loaded.warnings
    } else {
      ruleSet = { rules: [] }
    }
    warnings = [...warnings, ...staleRuleWarnings(ruleSet)]
    cache.set(scope, { ruleSet, pack, warnings })
    return { ruleSet, pack, warnings }
  }

  let synonymsCache: SynonymMap
  let assetWarnings: string[] = []
  if (deps.synonymsAsset !== undefined) {
    const asset = deps.synonymsAsset()
    synonymsCache = asset.synonyms
    assetWarnings = asset.warnings
  } else if (deps.synonyms !== undefined) {
    synonymsCache = deps.synonyms()
  } else {
    const asset = loadSynonymsAsset(deps.rulesDir)
    synonymsCache = asset.synonyms
    assetWarnings = asset.warnings
  }

  return defineTool({
    name: 'rule_check',
    description: DESCRIPTION,
    parameters: {
      text: { type: 'string', required: true, description: 'The text to check.' },
      scope: { type: 'string', description: "Rule set scope. Defaults to 'patent' (4 general compliance rules only; choose a job scope for substantive checks). 'patent-drafting' / 'patent-analysis' cover claim/spec drafting and patentability analysis; 'patent-oa-response' / 'patent-invalidation' / 'patent-invalidation-defense' / 'patent-reexamination' / 'patent-infringement' evaluate the full assets filtered to that job's rule domains; 'patent-mechanical' adds the mechanical domain pack (structural-equivalence argument completeness), 'patent-chemical' the chemistry pack (Markush inventiveness argument and biological-deposit completeness), 'patent-software' the software/AI pack (subject-matter argument completeness) and 'patent-medical' the medical-device pack (a use feature's contribution to the product itself) on top of the full assets. 'pack' loads the layered rule pack declared by .sati/rules.yaml." },
      notice: { type: 'string', description: '通知书正文（可选）：提供时就地确定性解析，并评估双输入规则 PR-OA-008/009；未提供时结果中显式列出未评估项。' },
      caseId: { type: 'string', description: '案卷标识（可选，案号或案卷目录）：提供时交付前置门禁把本次自检归到该案卷，其他案卷的交付不能拿它作证；省略时记为会话级记录（仅在该案卷没有专属记录时被采用）。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scope: { type: 'string', required: true },
          violations: { type: 'array', required: true, items: VIOLATION_SCHEMA },
          blocked: { type: 'boolean', required: true },
          evaluated: { type: 'array', required: true, items: EVALUATED_TEXT_SCHEMA },
          packHeader: { type: 'string' },
          packWarnings: { type: 'array', items: { type: 'string' } },
          dualInputSkipped: { type: 'array', items: { type: 'string' } },
          dualInputNoticeIssue: { type: 'string' },
          noticeIgnored: { type: 'string' },
          unevaluated: { type: 'boolean' },
          assetWarnings: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderRuleCheck(value) }],
    },
    // oxlint-disable-next-line typescript/require-await -- tool contract requires async execute
    async execute(args) {
      requireNonBlankText(
        args.text,
        'rule_check',
        'rule_check: text 不能为空白；请传入本次要判定的文本，零字节调用不能作为交付前置证据。',
      )
      if (args.caseId !== undefined && args.caseId.trim() === '') {
        throw new PatentToolError(
          'invalid_tool_input',
          'rule_check: caseId 不能为空白；省略该参数按会话级记录，传案号或案卷目录可归属案卷。',
          { tool: 'rule_check' },
        )
      }
      const scope = args.scope ?? 'patent'
      let resolved: ReturnType<typeof resolve>
      try {
        resolved = resolve(scope)
      } catch (error) {
        if (error instanceof PatentToolError) throw error
        throw new PatentToolError(
          'setup_required',
          `rule_check(${scope}): 规则资产不可用：${errorMessage(error)}`,
          { tool: 'rule_check', scope },
          { cause: error },
        )
      }
      const { ruleSet, pack, warnings: loadWarnings } = resolved
      if (ruleSet.rules.length === 0) {
        throw new PatentToolError('invalid_tool_input', `rule_check(${scope}): 未加载任何规则（scope 未知或规则集为空）。可用 scope: ${AVAILABLE_SCOPES}`, { tool: 'rule_check', scope })
      }
      // 作业 scope 与 patent-full 同源加载，只在评估期按作业域过滤（规则集本身不变，
      // 故缓存与 pack 路径不受 scope 影响）。
      const domains = patentCaseDomains(scope)
      const requestedDomains = domains !== undefined && domains.length > 0 ? domains : undefined
      const appliesToScope = (rule: RuleSet['rules'][number]): boolean =>
        requestedDomains === undefined || rule.domain === undefined || rule.domain === '' || requestedDomains.includes(rule.domain)
      const applicableRules = ruleSet.rules.filter(appliesToScope)
      const ordinaryRules = applicableRules.filter(rule => !isDualInputCheck(rule.check.type))
      const dualRules = applicableRules.filter(rule => isDualInputCheck(rule.check.type))
      if (applicableRules.length === 0 && requestedDomains !== undefined) {
        const loadedDomains = [...new Set(ruleSet.rules
          .map(rule => rule.domain)
          .filter((domain): domain is string => domain !== undefined && domain !== ''))]
        throw new PatentToolError(
          'invalid_tool_input',
          `rule_check(${scope}): 过滤后没有可评估的规则（请求域：${requestedDomains.join('、')}；已加载域：${loadedDomains.join('、')}）。请检查 scope、规则域或规则资产。`,
          { tool: 'rule_check', scope },
        )
      }
      const evaluation = evaluateText(args.text, ruleSet, synonymsCache, domains === undefined ? undefined : { domain: domains })
      // 双输入规则（PR-OA-008/009 一族）：只在提供 notice 时评估；未提供则显式列出，
      // 不静默跳过——否则「跑了 rule_check」与「双输入规则没跑」在结果上无法区分。
      const noticeText = args.notice?.trim() ?? ''
      const dualViolations: RuleViolation[] = []
      let dualInputSkipped: string[] | undefined
      let dualInputNoticeIssue: string | undefined
      let evaluatedNotice: string | undefined
      const noticeIgnored = noticeText.length > 0 && dualRules.length === 0
        ? `scope '${scope}' 没有可评估的双输入规则，notice 未参与判定`
        : undefined
      if (dualRules.length > 0) {
        if (noticeText.length === 0) {
          dualInputSkipped = dualRules.map(rule => rule.id)
        } else {
          const notice = parseOfficeAction(noticeText)
          evaluatedNotice = noticeText
          if (notice.rejectionTypes.length === 0) {
            // 通知书是扫描件、版式异常或只写「详见附件」时解析不到驳回理由。没有对照
            // 对象就不能把两条规则读成通过，按未评估列出并写明原因。
            dualInputSkipped = dualRules.map(rule => rule.id)
            dualInputNoticeIssue = '通知书未识别到驳回理由'
          } else {
            for (const rule of dualRules) {
              const found = evaluateDualRule(rule, { notice, response: args.text })
              if (found !== null) dualViolations.push(found)
            }
          }
        }
      }
      const packHeader = pack !== null
        ? `规则分层: ${summarizeRulePackLayers(pack.layers)}（清单: ${pack.manifestPath ?? '无，默认 rules/base'}）`
        : undefined
      const dualEvaluated = dualRules.length > 0 && dualInputSkipped === undefined && dualInputNoticeIssue === undefined
      const unevaluated = ordinaryRules.length === 0 && !dualEvaluated
      const violations = [...evaluation.violations, ...dualViolations]
      return {
        scope,
        blocked: violations.some(v => v.action === 'block'),
        violations: violations.map(v => ({
          ruleId: v.ruleId,
          ruleName: v.ruleName,
          severity: v.severity,
          action: v.action,
          ...(v.legalBasis !== undefined ? { legalBasis: v.legalBasis } : {}),
          message: v.message,
          evidence: v.evidence,
          ...(v.line !== undefined ? { line: v.line } : {}),
          ...(v.matchedSentence !== undefined ? { matchedSentence: v.matchedSentence } : {}),
        })),
        evaluated: evaluatedTexts({
          text: args.text,
          ...(evaluatedNotice !== undefined ? { notice: evaluatedNotice } : {}),
        }),
        ...(dualInputSkipped !== undefined ? { dualInputSkipped } : {}),
        ...(dualInputNoticeIssue !== undefined ? { dualInputNoticeIssue } : {}),
        ...(noticeIgnored !== undefined ? { noticeIgnored } : {}),
        ...(unevaluated ? { unevaluated: true } : {}),
        ...(loadWarnings.length > 0 || assetWarnings.length > 0
          ? { assetWarnings: [...loadWarnings, ...assetWarnings] }
          : {}),
        ...(packHeader !== undefined ? { packHeader } : {}),
        ...(pack !== null && pack.warnings.length > 0 ? { packWarnings: pack.warnings } : {}),
      }
    },
  })
}
