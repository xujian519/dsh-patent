/**
 * The patent-rule PLUGIN: ports the Sati constitutional rule engine and ships
 * the rule assets, wires the RuleOutputGate onto tools/post-execute with review
 * routed through ctx.approval, and registers the EVI-011 evidence-compliance
 * guards via ctx.tools.guard() as monotonic denies.
 *
 * ## Behavior
 *
 * - Delivery-tool results (render_patent_document / draft_claims /
 *   draft_specification / validate_specification, overridable via
 *   {@link Config.gateToolNames}) run through the RuleOutputGate on the
 *   check families selected by {@link Config.gateCheckTypes} (default: the
 *   keyword_blocklist subset; an unknown or absence-based family, an empty
 *   selection, or a rule set that yields no gate rule fails plugin load). The
 *   judged text is the tool result plus, when the call carries
 *   one, its `draft` argument: a rendering tool's result holds only paths and
 *   counts, so its document body is reachable only through the argument. A
 *   block-level violation returns
 *   `{ kind: 'block' }`; a review-level violation fires `ctx.get('approval')`
 *   and accepts only on `'allowed-once'` (fail-closed with no answerer, no
 *   agent, or `approvalDisabled`). A warn-level hit cannot rewrite the result
 *   the model has already received, so its findings ride the decision as
 *   `additionalContexts` for the next request; `log` hits stay in the log.
 * - A declared structural gate ({@link Config.structuralGate}) denies a
 *   delivery-tool call before dispatch when the artifact text in its arguments
 *   violates a named absence-based rule: those rules cannot judge a tool
 *   result's prose (plain text is always "missing" most expected elements), so
 *   they run on the artifact a production tool is about to render or write.
 * - A declared delivery gate ({@link Config.deliveryGate}) denies a
 *   delivery-tool call whose declared prerequisite calls have not succeeded
 *   earlier in the same session, so a deliverable cannot ship without the gate
 *   runs the delivery discipline requires. Prerequisite calls that return
 *   without an error and without declaring `blocked: true` are recorded from
 *   tools/post-execute, together with the result fields each entry declares as
 *   evidence; a declared field that is missing or mismatched leaves the
 *   prerequisite unsatisfied. The deny is a monotonic guard.
 * - evaluate_evidence calls are denied by two monotonic EVI-011 guards when an
 *   overseas/foreign evidence record omits its required notarization /
 *   legalization / translation declaration.
 * - Non-matching tools delegate via `next()` (waterfall contract).
 *
 * @module @deepseek-ai/dsh-patent-rule
 */

import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm'
import { ToolRegistryUnavailableError, type PostToolDecision, type ToolExecution, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
// Type-only: makes `ctx.get('approval')` resolve to the ApprovalService
// augmentation. The seam stays optional at runtime.
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type {
  RuleOutputGate as PatentRuleOutputGate,
  RuleOutputGateResult,
  RuleSetValidationIssue,
} from '@deepseek-ai/dsh-patent-core'
import { candidatePackDirs, patentAssetDir } from './asset-location.ts'
import {
  citationGateBlocking,
  citationGateUnresolved,
  renderCitationGateDenial,
  type CitationGateEntry,
} from './runtime/citation-gate.ts'
import { createEvidenceComplianceGuards } from './guard/evidenceComplianceGuards.ts'
import {
  ARTIFACT_GATE_CHECK_TYPES,
  DEFAULT_GATE_CHECK_TYPES,
  GATE_CHECK_TYPES,
  isGateCheckType,
  loadActivationOverrides,
  loadPatentFullRuleSet,
  selectGateRules,
  type GateCheckType,
} from './runtime/patent-compliance.ts'
import { formatViolation, RuleOutputGate } from './runtime/output-gate.ts'
import { loadSynonymsAsset } from './runtime/synonym-engine.ts'
import { loadRulePack, resolvePackDir } from './runtime/rule-pack.ts'
import { loadRuleSetDir, mergeRuleSets, applyRuleOverrides } from './runtime/RuleLoader.ts'
import {
  caseKeyOfArguments,
  deliveryEvidence,
  deliveryGateMissing,
  DeliveryAttemptLedger,
  renderDeliveryDigestObservation,
  renderDeliveryGateDenial,
  resolveDeliveryGate,
  type DeliveryGateEntry,
  type DeliveryGatePlan,
} from './runtime/delivery-gate.ts'
import type {} from './runtime/managed-gate-port.ts'
import {
  renderGateUnavailableDenial,
  renderStructuralGateDenial,
  resolveStructuralGate,
  structuralGateText,
  structuralGateUnresolved,
  structuralGateViolations,
  textArgDeclarationIssues,
  type StructuralGateEntry,
  type StructuralGatePlan,
} from './runtime/structural-gate.ts'

// This plugin's own producer identity for the context it injects. MessageSourceMap
// is merge-extensible: consumers fall through `kind`s they do not know.
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'patent-rule-gate': { kind: 'patent-rule-gate' } & ContextFormed
  }
}

// Public library API: the rule engine, loaders, pack assembler, and guards the
// rule_check tool and workflow consumers import alongside the plugin surface.
export {
  evaluateRule,
  evaluateText,
  groupByAction,
  type EvaluateTextOptions,
} from './runtime/RuleEngine.ts'
export {
  applyRuleOverrides,
  asRecord,
  isRuleAction,
  loadRuleSetDir,
  loadRuleSetFromFile,
  mergeRuleSets,
  RuleSetLoadError,
  parseRuleSetFromYaml,
  validateRuleSet,
} from './runtime/RuleLoader.ts'
export {
  DUAL_INPUT_CHECK_TYPES,
  evaluateDualRule,
  isDualInputCheck,
  type DualInputRuleInput,
  type OfficeActionRejections,
} from './runtime/dual-input.ts'
export {
  checkSynonymRequirements,
  hasNegationContext,
  loadSynonymsAsset,
  matchKeyword,
  parseSynonyms,
  type SynonymCheckResult,
  type SynonymMap,
  type SynonymsLoadResult,
} from './runtime/synonym-engine.ts'
export {
  DEFAULT_GATE_CHECK_TYPES,
  GATE_CHECK_TYPES,
  INCIDENT_GATE_CHECK_TYPES,
  ARTIFACT_GATE_CHECK_TYPES,
  isGateCheckType,
  loadActivationOverrides,
  loadPatentComplianceRuleSet,
  loadElectricalRuleSet,
  loadPatentElectricalRuleSet,
  loadPatentFullRuleSet,
  patentCaseDomains,
  selectGateRules,
  PATENT_CASE_DOMAINS,
  PatentRuleAssetError,
  type ActivationOverrides,
  type GateCheckType,
  type PatentCaseScope,
  type PatentComplianceLoadResult,
} from './runtime/patent-compliance.ts'
export {
  renderStructuralGateDenial,
  resolveStructuralGate,
  structuralGateText,
  structuralGateViolations,
  StructuralGateConfigError,
  type ResolvedStructuralGateEntry,
  type StructuralGateEntry,
  type StructuralGatePlan,
  type ToolParametersLookup,
} from './runtime/structural-gate.ts'
export {
  declaredArgsMatch,
  jsonRecord,
  type DeclaredArgValue,
} from './runtime/args-match.ts'
export {
  caseKeyOfArguments,
  deliveryEvidence,
  DeliveryAttemptLedger,
  deliveryGateMissing,
  renderDeliveryGateDenial,
  resolveDeliveryGate,
  type DeliveryDigestCheck,
  type DeliveryDigestMismatch,
  type DeliveryDigestObservation,
  type DeliveryEvidence,
  type DeliveryEvidenceRequirement,
  type DeliveryGateDigestMode,
  type DeliveryGateDigestOptions,
  type DeliveryGateEntry,
  type DeliveryGatePlan,
  type DraftTextIdentity,
  type DraftTextProjection,
} from './runtime/delivery-gate.ts'
export {
  loadRulePack,
  parseRulePackManifest,
  resolvePackDir,
  resolveRulePackManifestPath,
  summarizeRulePackLayers,
  validatePackManifest,
  type PackManifestIssue,
  type RulePackLoadResult,
  type RulePackManifest,
} from './runtime/rule-pack.ts'
export {
  RuleOutputGate,
  type RuleOutputGateOptions,
} from './runtime/output-gate.ts'
export {
  assetRulesRoot,
  candidatePackDirs,
  candidateRuleDirs,
  patentAssetDir,
  resolveRuleAsset,
} from './asset-location.ts'
export {
  EVIDENCE_COMPLIANCE_TOOL,
  createEvidenceComplianceGuards,
  createForeignTranslationGuard,
  createOverseasNotarizationGuard,
  evi011GuardConditionFields,
} from './guard/evidenceComplianceGuards.ts'
export * from './checker/index.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'patent-rule'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The rule output gate for the loaded rule pack; present only when this plugin is mounted (patent-teams gating). */
    patentRuleGate?: PatentRuleOutputGate
  }
}

export type { PatentRuleManagedGate } from './runtime/managed-gate-port.ts'

/** Require the tool registry (guards + the post-execute waterfall are its extension points). */
export const inject = ['tools']

/** Delivery tools whose results run through the output gate by default. */
const DEFAULT_GATE_TOOL_NAMES = [
  'render_patent_document',
  'draft_claims',
  'draft_specification',
  'validate_specification',
] as const

/** Plugin config. */
export interface Config {
  /**
   * Rule-asset root override, mirroring the packaged assets/rules/ layout
   * (patent/, base/, domains/). Omitted uses the packaged assets.
   */
  rulesDir?: string
  /**
   * Explicit path to a rule-pack manifest (YAML with `base`, `domains`, `overrides`).
   * When set, `loadRulePack` replaces the default `loadPatentFullRuleSet` so
   * non-patent domain rules (e.g. legal) can be loaded alongside the base.
   * Omitted uses the shipped patent-full rule set.
   */
  manifestPath?: string
  /**
   * Additional domain names to load on top of the default patent-full rule set.
   * Each name resolves to `assets/rules/domains/<name>/` (or `<rulesDir>/domains/<name>/`).
   * Useful for presets (e.g. legal) that need the patent base plus extra domain rules
   * without the noise of a full manifest-based load. A domain rule carrying an
   * already-loaded id replaces it and draws a load warning, so a collision between a
   * domain pack and the base set stays visible.
   */
  additionalRuleDomains: string[]
  /** Tool names whose results run through the output gate. Defaults to the delivery tools. */
  gateToolNames: string[]
  /**
   * Check families the result gate keeps. Defaults to `keyword_blocklist`
   * (incident: a hit is a violation). Widening to
   * `pattern_analysis` / `citation_analysis` / `quote_repetition` is a
   * deployment choice; an unknown family, an absence-based family
   * (`structural_analysis` / `synonym_match`), an empty selection, or a rule set
   * that yields no rule for the selected families fails plugin load, because a
   * zero-rule gate would pass every result: absence-based rules run through
   * {@link Config.structuralGate} instead. Widening adds log lines only while
   * the shipped incident-family rules are `action: warn`.
   */
  gateCheckTypes: string[]
  /**
   * Artifact structural gate: entries naming a tool, the arguments holding its
   * artifact text, and the absence-based rule ids to judge it by. A block-level
   * hit denies the call before dispatch, so a non-conforming artifact is never
   * rendered or written. No entry ships: a template renderer's arguments hold
   * slot fragments, so absence checks on them report defects the rendered
   * document does not have — declare an entry only where the argument is the
   * whole document text. An entry's `strict` turns an id that no longer resolves
   * (or a non-block rule, or an unexecutable entry) into a load-time
   * {@link StructuralGateConfigError} instead of a warning that drops it; shipped
   * presets set it so a renamed rule asset cannot silently disarm the gate.
   */
  structuralGate: StructuralGateEntry[]
  /**
   * Delivery gate: entries naming a delivery tool and the tools that must have
   * succeeded earlier in the same session before it may run. An unsatisfied
   * entry denies the call through a monotonic guard, so a deliverable cannot
   * ship while the gate runs its discipline requires are missing from the
   * session's call record. `whenArgs` narrows an entry to matching calls, which
   * lets one tool's forms carry different prerequisites. `evidence` requires
   * fields on a prerequisite's result as well, so a zero-byte run or another
   * template's closure cannot stand in for the run this delivery owes. A
   * requirement's `matchesDraftTexts` binds the check to content: the
   * prerequisite's recorded digests must cover the named projections of the
   * draft being delivered, so a run over an older revision does not count.
   * Only a claims-spec SpecDraft projects to those texts: `enforce` denies a
   * template draft as unverifiable and `shadow` observes it, while an absent
   * or malformed draft stays with the delivery tool's own structural report
   * (see {@link Config.deliveryGateDigestMode}). No
   * entry ships: the prerequisites a deployment requires are its delivery
   * policy, not this package's.
   */
  deliveryGate: DeliveryGateEntry[]
  /**
   * Digest check mode for `matchesDraftTexts` evidence: `enforce` denies a
   * delivery whose prerequisite read different text than the submitted draft,
   * and denies a template draft whose texts cannot be projected; `shadow` only
   * logs the mismatch (and the unverifiable-draft case) so a deployment can
   * measure false rejections before enforcing. Defaults to `enforce` so an
   * unset mode never silently downgrades the gate.
   */
  deliveryGateDigestMode: 'shadow' | 'enforce'
  /**
   * Citation gate: before a listed delivery tool runs, every citation in its
   * text arguments must pass the shipped patent index and, for the four civil
   * statutes the legal-law extractor recognizes unconditionally (民法典,
   * 民事诉讼法, 劳动合同法, 公司法), the legal-law index. A civil statute
   * outside that index is skipped rather than denied. Only an out-of-range
   * citation or a proposition mismatch denies the call; not-indexed, unverified,
   * and unmatched findings match patent-law's default policy and stay
   * non-blocking. An unreadable or missing index becomes a denial reason rather
   * than a pass.
   */
  citationGate: CitationGateEntry[]
  /** When true, review-level violations block without an approval round-trip (unattended fail-closed). */
  approvalDisabled: boolean
}

export const Config: z<Partial<Config>, Config> = z.object({
  rulesDir: z.string(),
  manifestPath: z.string(),
  additionalRuleDomains: z.array(z.string()).default([]),
  gateToolNames: z.array(z.string()).default([...DEFAULT_GATE_TOOL_NAMES]),
  gateCheckTypes: z.array(z.string()).default([...DEFAULT_GATE_CHECK_TYPES]),
  structuralGate: z.array(z.object({
    tool: z.string().required(),
    textArgs: z.array(z.string()).required(),
    ruleIds: z.array(z.string()).required(),
    whenArgs: z.dict(z.string()).default({}),
    strict: z.boolean().default(false),
  })).default([]),
  deliveryGate: z.array(z.object({
    tool: z.string().required(),
    requires: z.array(z.string()).required(),
    whenArgs: z.dict(z.union([z.string(), z.array(z.string())])),
    evidence: z.dict(z.array(z.object({
      field: z.string().required(),
      equals: z.union([z.string(), z.boolean(), z.array(z.string())]),
      minItems: z.number(),
      maxItems: z.number(),
      itemField: z.string(),
      itemEquals: z.union([z.string(), z.boolean(), z.array(z.string())]),
      matchesDraftTexts: z.array(z.string()),
    }))),
  })).default([]),
  deliveryGateDigestMode: z.union([z.const('shadow'), z.const('enforce')]).default('enforce'),
  citationGate: z.array(z.object({
    tool: z.string().required(),
    textArgs: z.array(z.string()).required(),
    whenArgs: z.dict(z.union([z.string(), z.array(z.string())])),
  })).default([]),
  approvalDisabled: z.boolean().default(false),
})

/** 解析门禁检查族：未知取值、缺失即违规族与空结果都是配置错误，加载期失败。 */
function resolveGateCheckTypes(declared: readonly string[]): GateCheckType[] {
  const resolved: GateCheckType[] = []
  for (const value of declared) {
    if (!isGateCheckType(value)) {
      throw /* plain-error: invalid gate config fails startup. */ new Error(
        `未知的门禁检查类型 "${value}"（可用：${GATE_CHECK_TYPES.join(' / ')}）；请修正 patent-rule 的 gateCheckTypes 配置`,
      )
    }
    if ((ARTIFACT_GATE_CHECK_TYPES as readonly string[]).includes(value)) {
      throw /* plain-error: invalid gate config fails startup. */ new Error(
        `门禁检查类型 "${value}" 是「缺失即违规」族，对工具结果全文评测会海量误报；`
        + '该族只经制品结构门禁（structuralGate，按声明的入参取制品文本）执行；请从 gateCheckTypes 移除',
      )
    }
    resolved.push(value)
  }
  if (resolved.length === 0) {
    throw /* plain-error: empty gate config fails startup. */ new Error(
      '门禁检查类型为空：至少声明一个检查类型，不能注册零规则输出门禁',
    )
  }
  return resolved
}

/** Extract the concatenated plain-text content of a tool result (empty for non-text blocks). */
function resultText(result: Readonly<ToolExecutionResult>): string {
  let text = ''
  for (const block of result.content) {
    if (block.type === 'text') text += block.text
  }
  return text
}

/**
 * Text the output gate judges for one call: the tool result plus the draft the
 * call asked a rendering tool to produce. A rendering tool's result carries only
 * paths and counts, so judging the result alone would never see the document body.
 * Draft leaf strings are joined with newlines so both real line breaks and field
 * boundaries stay sentence boundaries instead of being escaped or hidden in JSON
 * punctuation.
 * @param exec - the finished tool call.
 * @param result - its execution result.
 * @returns The result text and, when present, the draft's leaf strings joined by newlines.
 */
function gateText(exec: ToolExecution, result: Readonly<ToolExecutionResult>): string {
  const text = resultText(result)
  // Tool arguments arrive as a JSON object; `draft` carries the body a rendering
  // tool was asked to produce. Reflect.get keeps the read total for a missing bag.
  const draft: unknown = Reflect.get(Object(exec.arguments) as object, 'draft')
  if (draft === undefined) return text
  const draftText = structuralGateText({ draft }, ['draft'])
  if (draftText.length === 0) return text
  return `${text}\n${draftText}`
}

/** A model-visible one-line summary of the review/block rule ids that fired. */
function hitSummary(result: RuleOutputGateResult): string {
  const ids = [...new Set([...result.blockHits, ...result.reviewHits])]
  // 标签必须来自真正触发 block/review 的违规；取 violations[0] 会把排在前面的
  // warn 规则名贴到审批理由上，模型据此改错规则。
  const first = result.violations.find(v => v.action === 'block' || v.action === 'review')
  /* v8 ignore next -- only called with block/review hits, so a matching violation exists. */
  const label = first ? '（' + first.ruleName + '）' : ''
  /* v8 ignore next -- only called with block/review hits, so ids is non-empty. */
  return ids.length > 0 ? ids.join(', ') + label : '(none)'
}

/**
 * Build the model-visible context for warn-level hits of one gated tool result.
 *
 * A warn hit cannot rewrite the result the model already received, so the
 * finding is carried on the decision instead: the loop admits it at the next
 * step, which both shows it to the model and records it in the session log.
 * @param result - gate outcome for the tool result text.
 * @param toolName - gated tool that produced the result.
 * @returns the context to attach, or `undefined` when no warn-level rule fired.
 */
function warnContext(result: RuleOutputGateResult, toolName: string): UserMessage | undefined {
  const warn = result.violations.filter(violation => violation.action === 'warn')
  if (warn.length === 0) return undefined
  const lines = warn.map(formatViolation)
  const ids = [...new Set(warn.map(v => v.ruleId))]
  return createUserMessage({
    content: [{
      type: 'text',
      text: '⚠️ 专利合规提示（warn 级）：' + toolName + ' 的产出命中以下规则，'
        + '请在后续修改中处理：\n' + lines.join('\n'),
    }],
    source: {
      kind: 'patent-rule-gate',
      form: 'notice',
      summary: boundContextSummary(toolName + ' 命中 warn 级规则 ' + ids.join(', ')),
    },
  })
}

/**
 * Attach the warn context to a decision without changing that decision.
 * @param decision - this plugin's own block decision, or the decision the rest of the waterfall returned.
 * @param warn - context from {@link warnContext}, if any.
 * @returns the same decision with the context prepended to its own contexts.
 */
function attachWarn(decision: PostToolDecision, warn: UserMessage | undefined): PostToolDecision {
  if (warn === undefined) return decision
  return { ...decision, additionalContexts: [warn, ...decision.additionalContexts ?? []] }
}

/**
 * Whether a prerequisite result declares its own block.
 *
 * A tool can return successfully while refusing the result it checked
 * (`law_verify` returns `blocked: true`). The delivery gate records a passing
 * run, not merely a non-error one, so such a call does not satisfy the gate.
 * @param value - the canonical tool result value.
 * @returns true when the result carries `blocked: true`.
 */
function isBlockedResult(value: unknown): boolean {
  return typeof value === 'object'
    && value !== null
    && (value as { blocked?: unknown }).blocked === true
}

/**
 * Register the patent-rule contribution.
 * @param ctx - registrant context carrying the tool registry.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const gateToolNames = new Set(config.gateToolNames)
  const approvalDisabled = config.approvalDisabled

  // Rule loading strategy:
  // 1. manifestPath → full loadRulePack (layered base+domains+overrides)
  // 2. additionalRuleDomains → patent-full + extra domain dirs
  // 3. default → patent-full only
  let ruleSet: import('@deepseek-ai/dsh-patent-core').RuleSet
  let warnings: string[]
  if (config.manifestPath) {
    const result = loadRulePack({
      manifestPath: config.manifestPath,
      ...(config.rulesDir !== undefined ? { rulesDir: config.rulesDir } : {}),
    })
    // 与 loadPatentFullRuleSet 同一口径：规则包合入前应用激活评审覆盖，否则同一条
    // 规则在 manifest 路径与默认路径下 action 不同（评审降级只在一条路径生效）。
    const overrides = loadActivationOverrides(config.rulesDir)
    const patchIssues: RuleSetValidationIssue[] = []
    ruleSet = applyRuleOverrides(result.ruleSet, overrides.byId, patchIssues)
    warnings = [
      ...result.warnings,
      ...overrides.warnings,
      ...patchIssues.map(issue => issue.message),
    ]
  } else {
    const base = loadPatentFullRuleSet(config.rulesDir)
    ruleSet = base.ruleSet
    warnings = base.warnings
    for (const domain of config.additionalRuleDomains) {
      const domainDir = resolvePackDir(domain, config.rulesDir)
      if (domainDir === null) {
        const expected = isAbsolute(domain) ? domain : candidatePackDirs(domain, config.rulesDir).join('、')
        throw /* plain-error: explicit additionalRuleDomains entry missing fails mount. */ new Error(
          `附加规则域 "${domain}" 未找到（预期目录: ${expected}）；显式配置的附加领域必须可加载`,
        )
      }
      const { ruleSets: domainSets, warnings: domainWarnings } = loadRuleSetDir(domainDir)
      warnings.push(...domainWarnings.map(w => w.message))
      if (domainSets.length === 0) {
        throw /* plain-error: explicit additional domain with no rule files fails mount. */ new Error(
          `附加规则域 "${domain}" 无可加载规则文件（${domainDir}）；显式配置的附加领域不能为空`,
        )
      }
      // 同名 id 的域规则会覆盖基础规则集且不改变判定结果，静默覆盖等于部署配错而无人知。
      const mergeIssues: RuleSetValidationIssue[] = []
      ruleSet = mergeRuleSets([ruleSet, ...domainSets], mergeIssues)
      warnings.push(...mergeIssues.map(issue => issue.message))
    }
  }
  const gateCheckTypes = resolveGateCheckTypes(config.gateCheckTypes)
  // 门禁声明与工具入参的核对在加载期完成；工具尚未注册时留给运行期（调用前必有一份
  // 已注册的定义），避免插件加载顺序决定 strict 是否误报。
  const toolParameters = (tool: string): Record<string, unknown> | undefined => {
    try {
      return ctx.tools.get(tool)?.parameters
    } catch (error) {
      // 插入补丁行先于 bundle 行加载时组合里还没有根注册表，读取会抛错；按「工具尚未
      // 注册」处理，运行期的 gateTextIssues 会补核。
      if (error instanceof ToolRegistryUnavailableError) return undefined
      throw error
    }
  }
  const structuralGate: StructuralGatePlan = resolveStructuralGate(ruleSet, config.structuralGate, toolParameters)
  warnings.push(...structuralGate.warnings)
  const citationGate = config.citationGate
  for (const issue of textArgDeclarationIssues(citationGate, toolParameters)) {
    warnings.push(`交付物引用门禁: ${issue}`)
  }
  const deliveryGate: DeliveryGatePlan = resolveDeliveryGate(config.deliveryGate)
  warnings.push(...deliveryGate.warnings)
  const synonyms = loadSynonymsAsset(config.rulesDir)
  warnings.push(...synonyms.warnings)
  for (const warning of warnings) ctx.logger.warn('patent-rule: ' + warning)
  const gateRules = selectGateRules(ruleSet, gateCheckTypes)
  if (gateRules.rules.length === 0) {
    throw /* plain-error: empty gate selection fails mount. */ new Error(
      `输出门禁规则为零：规则集中没有检查类型为 ${gateCheckTypes.join(' / ')} 的规则；`
      + '请检查规则资产或 gateCheckTypes 配置，门禁不能以零规则运行',
    )
  }
  const gate = new RuleOutputGate(gateRules, { synonyms: synonyms.synonyms, assetWarnings: warnings })
  // Expose the same gate to team-consumers (e.g. patent-teams) so a task
  // completion can be rule-gated consistently with the tools/post-execute path.
  ctx.provide('patentRuleGate', gate)

  // EVI-011 evidence-compliance guards: monotonic deny (no allow result), so no
  // allow/ask permission rule can override them.
  const ruleDirs = [patentAssetDir(config.rulesDir)]
  for (const guard of createEvidenceComplianceGuards(ruleDirs)) {
    ctx.tools.guard(guard)
  }

  // 制品结构门禁：在调用前判定入参里的制品文本。「缺失即违规」的规则不能作用于工具
  // 结果全文，只能在制品进入渲染/落盘之前拦下——这是它们唯一的硬执行点。
  if (structuralGate.entries.length > 0) {
    ctx.on('tools/pre-execute', async (exec, next) => {
      const unresolved = structuralGateUnresolved(structuralGate, exec.name, exec.arguments)
      if (unresolved.length > 0) {
        return { kind: 'deny', reason: renderGateUnavailableDenial(exec.name, unresolved) }
      }
      const violations = structuralGateViolations(structuralGate, exec.name, exec.arguments, synonyms.synonyms)
      if (violations.length === 0) return next()
      return { kind: 'deny', reason: renderStructuralGateDenial(exec.name, violations) }
    })
  }

  if (citationGate.length > 0) {
    ctx.on('tools/pre-execute', async (exec, next) => {
      const unresolved = citationGateUnresolved(citationGate, exec.name, exec.arguments)
      if (unresolved.length > 0) {
        return { kind: 'deny', reason: renderGateUnavailableDenial(exec.name, unresolved) }
      }
      const blocking = citationGateBlocking(citationGate, exec.name, exec.arguments)
      if (blocking.length === 0) return next()
      return { kind: 'deny', reason: renderCitationGateDenial(exec.name, blocking) }
    })
  }

  // 交付前置门禁：纪律（先跑哪个闸门才能出件）在此处成为执行点。台账只记成功返回的
  // 调用，判定与登记分开——调用前的 guard 只能看到「即将调用」，看不到结果。
  const deliveryLedger = new DeliveryAttemptLedger()
  const gatedTools = new Set(deliveryGate.entries.map(entry => entry.tool))
  const requiredTools = new Set(deliveryGate.entries.flatMap(entry => entry.requires))
  const managedExecutions = new WeakSet<object>()
  const managedGateTools = new Set([...gatedTools, ...requiredTools, 'rule_check', 'law_verify'])
  ctx.on('tools/pre-execute', async (exec, next) => {
    const managedGate = ctx.get('patentRuleManagedGate')
    if (exec.agent !== undefined
      && managedGate !== undefined
      && managedGateTools.has(exec.name)
      && await managedGate.isManagedExecution(exec)) {
      managedExecutions.add(exec)
    }
    return next()
  }, { prepend: true })
  if (deliveryGate.entries.length > 0) {
    ctx.tools.guard((exec) => {
      if (!gatedTools.has(exec.name)) return undefined
      if (managedExecutions.has(exec)) return undefined
      const missing = deliveryGateMissing(deliveryGate, deliveryLedger, exec.agent, exec.name, exec.arguments, {
        mode: config.deliveryGateDigestMode,
        onObservation: (observation) => {
          ctx.logger.warn(`patent-rule: ${renderDeliveryDigestObservation(observation)}`)
        },
      })
      return missing.length === 0 ? undefined : renderDeliveryGateDenial(exec.name, missing)
    })
  }

  ctx.on('tools/post-execute', async (exec: ToolExecution, result, next): Promise<PostToolDecision> => {
    // 登记的是「跑过且通过」：工具成功返回、未自带 blocked:true，且下游 post-execute
    // 没有把它改成 block。记录必须发生在 next() 之后——在调用前登记会把一条马上被
    // 输出门禁或下游监听器拦下的调用也记成前置证据。
    const agent = exec.agent
    const shouldRecord = !result.isError
      && !isBlockedResult(result.value)
      && requiredTools.has(exec.name)
    const managed = managedExecutions.has(exec)
    const recordIfPassed = async (decision: PostToolDecision): Promise<PostToolDecision> => {
      if (decision.kind === 'block' || result.isError) return decision
      if (managed) {
        if (exec.name !== 'rule_check' && exec.name !== 'law_verify') return decision
        try {
          const managedGate = ctx.get('patentRuleManagedGate')
          if (managedGate === undefined) {
            throw /* plain-error: 端口缺失时无法登记门禁校验，必须显式失败以免静默放过。 */ new Error('受管交付门禁端口未提供，无法登记交付门禁校验')
          }
          await managedGate.recordValidation(exec, result.value)
        } catch (error: unknown) {
          const detail = error instanceof Error ? error.message : String(error)
          return {
            kind: 'block',
            feedback: [{ type: 'text', text: `受管交付门禁校验记录写入失败：${detail}` }],
            info: {
              name: error instanceof Error ? error.name : 'Error',
              code: (error as { code?: string }).code ?? 'POLICY_DENIED',
            },
          }
        }
        return decision
      }
      if (shouldRecord && agent) {
        deliveryLedger.record(
          agent,
          exec.name,
          caseKeyOfArguments(exec.arguments),
          deliveryEvidence(result.value, deliveryGate.evidenceFields.get(exec.name)),
        )
      }
      return decision
    }

    if (!gateToolNames.has(exec.name) || result.isError) return await recordIfPassed(await next())
    const text = gateText(exec, result)
    if (text.trim().length === 0) return await recordIfPassed(await next())

    const gateResult = gate.process(text)
    const warn = warnContext(gateResult, exec.name)
    // log 级命中只进日志：它既不改写结果，也不进入下一轮上下文，但“计算后丢弃”
    // 会让审计看不到规则跑过；在早退（block/review）之前记录，任何处置都留痕。
    const logHits = [...new Set(gateResult.violations.filter(v => v.action === 'log').map(v => v.ruleId))]
    if (logHits.length > 0) {
      ctx.logger.info('patent-rule: ' + exec.name + ' 命中 log 级规则 ' + logHits.join(', '))
    }
    if (gateResult.blockHits.length > 0) {
      return attachWarn({
        kind: 'block',
        feedback: [{ type: 'text', text: '专利输出门禁拦截 ' + exec.name + '：命中强制规则 ' + hitSummary(gateResult) }],
      }, warn)
    }
    // warn/log 命中不改变结果文本：门禁只硬拦截 block、经审批放行 review。
    // warn 级命中改写不了模型已收到的结果，改为随决策附到下一次请求（模型可见且入日志）；
    // log 级只留日志，避免"计算后丢弃"的静默。
    if (warn !== undefined) {
      ctx.logger.warn('patent-rule: ' + exec.name + ' 命中 warn 级规则 ' + gateResult.warnHits.join(', '))
    }
    if (gateResult.reviewHits.length === 0) return attachWarn(await recordIfPassed(await next()), warn)

    const reason = '专利输出门禁请求审批 ' + exec.name + '：命中待审规则 ' + hitSummary(gateResult)
    const approval = ctx.get('approval')
    // fail-closed：无审批通道（未配/无 agent/approvalDisabled）时按拦截处理。
    if (approvalDisabled || exec.agent === undefined || approval === undefined) {
      return attachWarn({
        kind: 'block',
        feedback: [{ type: 'text', text: reason + '（无审批通道，按拦截处理）' }],
      }, warn)
    }
    let outcome: ApprovalOutcome
    try {
      outcome = await approval.request({
        agent: exec.agent,
        toolName: exec.name,
        callId: exec.callId,
        reason,
        signal: exec.signal,
      })
    } catch (error) {
      // 审批通道自身异常时保持 fail-closed；抛出会把结果变成未定义的错误路径，
      // 模型也拿不到“该改哪条规则”的可操作反馈。
      return attachWarn({
        kind: 'block',
        feedback: [{
          type: 'text',
          text: reason + '（审批通道异常，按拦截处理：' + (error as Error).message + '）',
        }],
      }, warn)
    }
    if (outcome !== 'allowed-once') {
      return attachWarn({
        kind: 'block',
        feedback: [{ type: 'text', text: reason + '（审批未通过，按拦截处理）' }],
      }, warn)
    }
    return attachWarn(await recordIfPassed(await next()), warn)
  })
}
