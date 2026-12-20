import { canonicalizeJson } from './canonical-json.ts'
import type {
  PatentCaseProjection,
  ProjectionIssue,
  RestrictionEvaluation,
  RestrictionRequest,
  RestrictionRule,
  RestrictionSelectors,
} from './types.ts'

const SELECTOR_KEYS: readonly (keyof RestrictionSelectors)[] = [
  'resourceIds',
  'mediaTypes',
  'purposes',
  'recipients',
]

function issue(code: ProjectionIssue['code'], message: string, ref: string): ProjectionIssue {
  return { code, message, ref }
}

function matchRule(rule: RestrictionRule, request: RestrictionRequest, issues: ProjectionIssue[]): boolean {
  if (rule.action !== '*' && rule.action !== request.action) return false
  if (rule.selectors === undefined) return true
  for (const key of SELECTOR_KEYS) {
    const required = rule.selectors[key]
    if (required === undefined) continue
    const actual = request[key]
    if (actual === undefined || actual.length === 0) {
      issues.push(issue('POLICY_DENIED', `规则 ${rule.ruleId} 的 ${key} 选择器缺少请求属性`, rule.ruleId))
      return false
    }
    const available = new Set<string>(actual)
    if (!required.some(value => available.has(value))) return false
  }
  return true
}

/**
 * Evaluate one governed action against every active restriction head and its inherited rules.
 * @param projection - Case projection containing resolved restriction records and security issues.
 * @param request - Exact action and attributes known to the host before performing the action.
 * @returns `allowed`, definite `denied`, or fail-closed `blocked` with actionable issues.
 */
export function evaluateRestrictions(
  projection: Pick<PatentCaseProjection, 'restrictions' | 'securityIssues'>,
  request: RestrictionRequest,
): RestrictionEvaluation {
  if (projection.securityIssues.length > 0) {
    return { status: 'blocked', matchedRuleIds: [], issues: projection.securityIssues }
  }

  const rules = new Map<string, string>()
  const issues: ProjectionIssue[] = []
  for (const restriction of projection.restrictions) {
    if (!restriction.active) continue
    for (const rule of restriction.effectiveRules) {
      const encoded = canonicalizeJson(rule)
      const previous = rules.get(rule.ruleId)
      if (previous !== undefined && previous !== encoded) {
        issues.push(issue('POLICY_DENIED', `多个有效限制以不同定义复用了规则 ${rule.ruleId}`, rule.ruleId))
      } else {
        rules.set(rule.ruleId, encoded)
      }
    }
  }
  if (issues.length > 0) {
    return { status: 'blocked', matchedRuleIds: [], issues }
  }

  const matchedRuleIds: string[] = []
  for (const restriction of projection.restrictions) {
    if (!restriction.active) continue
    for (const rule of restriction.effectiveRules) {
      if (matchRule(rule, request, issues)) matchedRuleIds.push(rule.ruleId)
    }
  }
  const uniqueMatches = [...new Set(matchedRuleIds)].sort()
  if (uniqueMatches.length > 0) {
    return { status: 'denied', matchedRuleIds: uniqueMatches, issues }
  }
  return issues.length > 0
    ? { status: 'blocked', matchedRuleIds: [], issues }
    : { status: 'allowed', matchedRuleIds: [], issues: [] }
}
