/**
 * `rule_check` scope 的规则来源、评估域与覆盖判定。
 *
 * 供 `rule-check` 工具与受管交付门禁共用；规则域来自 `@deepseek-ai/dsh-patent-rule`
 * 既有导出的作业域表与内置全量规则集，不增加插件入口的公开导出。
 * @module @deepseek-ai/dsh-patent-tools/rule-scope
 */

import { loadPatentFullRuleSet, patentCaseDomains } from '@deepseek-ai/dsh-patent-rule'

/**
 * 全量资产 scope 叠加的领域规则包：电学是单文件 `electrical-section-h.yaml`，其余领域包
 * 各占 `assets/rules/domains/<directory>` 一个目录。
 */
export type PatentDomainPack =
  | { readonly kind: 'electrical' }
  | { readonly kind: 'directory'; readonly directory: string }

/** `rule_check` scope 的规则来源与评估域。 */
export type PatentRuleScopeSpec =
  | { readonly kind: 'compliance' }
  | { readonly kind: 'full'; readonly pack: PatentDomainPack | null }
  | { readonly kind: 'case'; readonly domains: readonly string[] }

/** 全量资产 scope：评估全部内置域，无作业域过滤；可叠加一个领域规则包。 */
const FULL_ASSET_SCOPE_PACKS: Readonly<Record<string, PatentDomainPack | null>> = {
  'patent-full': null,
  'patent-electrical': { kind: 'electrical' },
  'patent-mechanical': { kind: 'directory', directory: 'mechanical' },
  'patent-chemical': { kind: 'directory', directory: 'chemical' },
  'patent-software': { kind: 'directory', directory: 'software' },
  'patent-medical': { kind: 'directory', directory: 'medical' },
  'patent-legal': { kind: 'directory', directory: 'legal' },
}

/**
 * 解析 `rule_check` scope 的规则来源：`patent` 只加载基础合规规则，全量资产 scope 评估全部
 * 内置域（可叠加领域包），作业 scope 以全量资产按作业域过滤。`pack` 与未知名返回 undefined。
 * @param scope - `rule_check` 的 scope 取值（模型输入，须按自有键判断）。
 * @returns scope 描述；无静态规则集的 scope 为 undefined。
 */
export function patentRuleScopeSpec(scope: string): PatentRuleScopeSpec | undefined {
  if (scope === 'patent') return { kind: 'compliance' }
  const domains = patentCaseDomains(scope)
  if (domains !== undefined) return { kind: 'case', domains }
  if (!Object.hasOwn(FULL_ASSET_SCOPE_PACKS, scope)) return undefined
  return { kind: 'full', pack: FULL_ASSET_SCOPE_PACKS[scope] ?? null }
}

/** scope 评估的规则域：作业域列表，或 `'all'` 表示无域过滤。 */
export type PatentRuleScopeDomains = readonly string[] | 'all'

/**
 * 解析 `rule_check` scope 评估的规则域。
 * @param scope - `rule_check` 的 scope 取值。
 * @returns 作业 scope 的域列表、全量资产 scope 的 `'all'`，或 undefined
 *   （`patent`、`pack` 与未知名没有静态域覆盖）。
 */
export function patentRuleScopeDomains(scope: string): PatentRuleScopeDomains | undefined {
  const spec = patentRuleScopeSpec(scope)
  if (spec === undefined) return undefined
  if (spec.kind === 'full') return 'all'
  if (spec.kind === 'case') return spec.domains
  return undefined
}

/**
 * 判定一个 `rule_check` scope 是否覆盖另一 scope 评估的全部规则域。
 * 全量资产 scope 覆盖每个作业 scope；作业 scope 之间比较域列表；没有静态域覆盖的 scope
 * （`patent`、`pack` 与未知名）不覆盖任何作业 scope。
 * @param scope - 实际运行的候选 scope。
 * @param required - 需要覆盖的 scope。
 * @returns 候选 scope 评估了所需 scope 的全部域时为 true。
 */
export function patentRuleScopeCovers(scope: string, required: string): boolean {
  const requiredDomains = patentCaseDomains(required)
  if (requiredDomains === undefined) return scope === required
  const domains = patentRuleScopeDomains(scope)
  if (domains === undefined) return false
  if (domains === 'all') return true
  return requiredDomains.every(domain => domains.includes(domain))
}

/**
 * 判定命名规则中是否有规则适用于评估 `domains` 的 scope。规则域取自内置全量规则集：
 * 未声明域的规则适用于每个 scope；内置资产中没有的规则 id 按适用处理，避免自定义规则包绕过检查。
 * 目标规则域未知（例如所需 scope 未注册）时按适用处理，避免跳过无法证明不适用的规则。
 * @param ruleIds - 待查规则 id（例如 `rule_check` 结果的 `dualInputSkipped`）。
 * @param domains - 目标 scope 评估的规则域；undefined 表示域未知。
 * @returns 至少一条规则未声明域、声明域在 `domains` 内或 id 未知时为 true。
 */
export function patentRulesApplyToDomains(
  ruleIds: readonly string[],
  domains: readonly string[] | undefined,
): boolean {
  if (ruleIds.length === 0) return false
  if (domains === undefined) return true
  const rulesById = new Map(loadPatentFullRuleSet().ruleSet.rules.map(rule => [rule.id, rule]))
  return ruleIds.some((ruleId) => {
    const rule = rulesById.get(ruleId)
    if (rule === undefined) return true
    return rule.domain === undefined || domains.includes(rule.domain)
  })
}
