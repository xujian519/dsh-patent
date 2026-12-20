import { canonicalizeJson } from './canonical-json.ts'
import type {
  Digest,
  ProjectionIssue,
  RecordEnvelope,
  RecordProjection,
  RestrictionBody,
  RestrictionProjection,
  RestrictionRule,
} from './types.ts'

/** Usable restriction record supplied to the policy projector. */
export interface RestrictionProjectionSource {
  readonly id: Digest
  readonly record: RecordEnvelope<'case.restriction', RestrictionBody>
  readonly status: 'valid' | 'unsupported'
}

/** Policy graph and security failures derived from immutable records. */
export interface ProjectRestrictionsResult {
  readonly restrictions: RestrictionProjection[]
  readonly restrictionGeneration: number
  readonly securityIssues: ProjectionIssue[]
}

interface RestrictionEvaluation {
  status: RestrictionProjection['status']
  readonly issues: ProjectionIssue[]
  readonly effectiveRules: RestrictionRule[]
  readonly generation: number
  readonly parentIds: readonly Digest[]
  readonly mode: RestrictionBody['mode']
}

function issue(code: ProjectionIssue['code'], message: string, ref: string): ProjectionIssue {
  return { code, message, ref }
}

const STATUS_PRIORITY: Readonly<Record<RestrictionProjection['status'], number>> = {
  valid: 0,
  waiting: 1,
  unsupported: 2,
  invalid: 3,
}

function strongest(statuses: readonly RestrictionProjection['status'][]): RestrictionProjection['status'] {
  let strongestStatus: RestrictionProjection['status'] = 'valid'
  for (const status of statuses) {
    if (STATUS_PRIORITY[status] > STATUS_PRIORITY[strongestStatus]) strongestStatus = status
  }
  return strongestStatus
}

function mergeRules(
  inherited: RestrictionRule[],
  incoming: readonly RestrictionRule[],
  issues: ProjectionIssue[],
): boolean {
  const byId = new Map(inherited.map(rule => [rule.ruleId, canonicalizeJson(rule)]))
  let valid = true
  for (const rule of incoming) {
    const encoded = canonicalizeJson(rule)
    const existing = byId.get(rule.ruleId)
    if (existing !== undefined && existing !== encoded) {
      issues.push(issue('POLICY_DENIED', `规则 ${rule.ruleId} 在继承链中具有不同定义`, rule.ruleId))
      valid = false
    } else if (existing === undefined) {
      inherited.push(rule)
      byId.set(rule.ruleId, encoded)
    }
  }
  return valid
}

function statusesOf(
  evaluations: ReadonlyMap<Digest, RestrictionEvaluation>,
): Map<Digest, RestrictionProjection['status']> {
  const statuses = new Map<Digest, RestrictionProjection['status']>()
  for (const [id, evaluation] of evaluations) statuses.set(id, evaluation.status)
  return statuses
}

function restrictionHeadIds(
  evaluations: ReadonlyMap<Digest, RestrictionEvaluation>,
  statuses: ReadonlyMap<Digest, RestrictionProjection['status']>,
  exclude?: Digest,
): Digest[] {
  const ids = [...evaluations.keys()]
    .filter(id => id !== exclude && statuses.get(id) === 'valid')
  const inherited = new Set<Digest>()
  for (const id of ids) {
    for (const parentId of (evaluations.get(id) as RestrictionEvaluation).parentIds) {
      inherited.add(parentId)
    }
  }
  return ids.filter(id => !inherited.has(id)).sort()
}

/**
 * Resolve restriction inheritance, concurrent heads, relaxation and fail-closed issues.
 * @param sources - Validated restriction records with supported or unsupported capability state.
 * @param states - All parsed record states, used to distinguish missing and invalid parents and security records.
 * @returns Restriction graph, current generation, and project-level security issues.
 */
export function projectRestrictions(
  sources: readonly RestrictionProjectionSource[],
  states: readonly RecordProjection[],
): ProjectRestrictionsResult {
  const sourceById = new Map<string, RestrictionProjectionSource>(sources.map(source => [source.id, source]))
  const stateById = new Map(states.map(state => [state.id, state]))
  const cache = new Map<Digest, RestrictionEvaluation>()

  const evaluate = (source: RestrictionProjectionSource): RestrictionEvaluation => {
    const cached = cache.get(source.id)
    if (cached !== undefined) return cached
    const body = source.record.body
    if (source.status === 'unsupported') {
      const result: RestrictionEvaluation = {
        status: 'unsupported',
        issues: [issue('FORMAT_UNSUPPORTED', '限制记录需要未支持的安全语义', source.id)],
        effectiveRules: [],
        generation: body.generation,
        parentIds: body.parentRestrictionIds,
        mode: body.mode,
      }
      cache.set(source.id, result)
      return result
    }

    const issues: ProjectionIssue[] = []
    const statuses: RestrictionProjection['status'][] = []
    let localInvalid = false
    const inherited: RestrictionRule[] = []
    const parentGenerations: number[] = []
    for (const parentId of body.parentRestrictionIds) {
      const parent = sourceById.get(parentId)
      if (parent === undefined) {
        const state = stateById.get(parentId)
        if (state?.status === 'invalid') {
          issues.push(issue(state.code, state.message, parentId))
          statuses.push('invalid')
        } else {
          issues.push(issue('REFERENCE_MISSING', '继承的限制记录尚未到齐', parentId))
          statuses.push('waiting')
        }
        continue
      }
      const evaluated = evaluate(parent)
      statuses.push(evaluated.status)
      parentGenerations.push(evaluated.generation)
      if (evaluated.status !== 'valid') {
        for (const parentIssue of evaluated.issues) issues.push({ ...parentIssue, ref: parentId })
      } else {
        if (!mergeRules(inherited, evaluated.effectiveRules, issues)) localInvalid = true
      }
    }
    if (statuses.every(status => status === 'valid')) {
      if (parentGenerations.length > 0 && body.generation <= Math.max(...parentGenerations)) {
        issues.push(issue('RECORD_INVALID', '限制记录的 generation 必须大于继承限制', source.id))
        localInvalid = true
      }
      if (body.mode === 'restrict') {
        if (!mergeRules(inherited, body.rules, issues)) localInvalid = true
      } else {
        const replaced = new Set(body.replacedRuleIds as readonly string[])
        for (const ruleId of replaced) {
          if (!inherited.some(rule => rule.ruleId === ruleId)) {
            issues.push(issue('POLICY_DENIED', `放宽记录替代了未继承的规则 ${ruleId}`, ruleId))
            localInvalid = true
          }
        }
        const remaining = inherited.filter(rule => !replaced.has(rule.ruleId))
        inherited.splice(0, inherited.length, ...remaining)
        if (!mergeRules(inherited, body.rules, issues)) localInvalid = true
      }
    }
    inherited.sort((left, right) => left.ruleId.localeCompare(right.ruleId))
    const status = localInvalid ? 'invalid' : strongest(statuses)
    const result: RestrictionEvaluation = {
      status,
      issues,
      effectiveRules: inherited,
      generation: body.generation,
      parentIds: body.parentRestrictionIds,
      mode: body.mode,
    }
    cache.set(source.id, result)
    return result
  }

  for (const source of sources) evaluate(source)

  const initialStatuses = statusesOf(cache)
  const failedRelaxHeads: { id: Digest; evaluation: RestrictionEvaluation }[] = []
  for (const [id, evaluation] of cache) {
    if (initialStatuses.get(id) !== 'valid' || evaluation.mode !== 'relax') continue
    const headsWithoutSelf = new Set(restrictionHeadIds(cache, initialStatuses, id))
    if (evaluation.parentIds.some(parentId => !headsWithoutSelf.has(parentId))) {
      failedRelaxHeads.push({ id, evaluation })
    }
  }
  for (const { id, evaluation } of failedRelaxHeads) {
    evaluation.status = 'invalid'
    evaluation.issues.push(issue('POLICY_DENIED', '放宽记录必须继承当前限制分支', id))
  }
  const ordered = [...cache.entries()].sort(([leftId, left], [rightId, right]) =>
    left.generation - right.generation || leftId.localeCompare(rightId))
  for (const [, evaluation] of ordered) {
    if (evaluation.status !== 'valid') continue
    const invalidParent = evaluation.parentIds.find(parentId => cache.get(parentId)?.status !== 'valid')
    if (invalidParent !== undefined) {
      evaluation.status = 'invalid'
      evaluation.issues.push(issue('POLICY_DENIED', '继承的限制分支不再有效', invalidParent))
    }
  }

  const activeIds = new Set(restrictionHeadIds(cache, statusesOf(cache)))
  const restrictions = sources.map((source) => {
    const evaluation = cache.get(source.id) as RestrictionEvaluation
    const active = evaluation.status === 'valid' && activeIds.has(source.id)
    return {
      recordId: source.id,
      restrictionId: source.record.body.restrictionId,
      generation: evaluation.generation,
      mode: evaluation.mode,
      status: evaluation.status,
      active,
      effectiveRules: active ? evaluation.effectiveRules : [],
      issues: evaluation.issues,
    }
  })
  const restrictionGeneration = Math.max(0, ...restrictions.filter(item => item.active).map(item => item.generation))
  const securityIssues = restrictions.flatMap(item => item.status === 'valid' ? [] : item.issues)
  for (const state of states) {
    if ((state.kind === 'case.restriction' || state.kind === 'case.clearing') && state.status !== 'valid' && !sourceById.has(state.id)) {
      const code = state.status === 'unsupported' ? 'FORMAT_UNSUPPORTED' : state.code
      const message = state.status === 'unsupported' ? '安全记录需要未支持的能力' : state.message
      securityIssues.push(issue(code, message, state.id))
    }
  }
  return { restrictions, restrictionGeneration, securityIssues }
}
