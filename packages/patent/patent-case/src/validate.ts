import { z } from 'zod'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { hasPlainPrototype, type JsonValue } from '@deepseek-ai/dsh-util-values'
import { canonicalizeJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { issuesOf } from './schema-helpers.ts'
import type {
  ActorId,
  CandidateId,
  CaseRecord,
  DecisionId,
  DeviceId,
  Digest,
  DomainRecordKind,
  MatterId,
  OperationId,
  ProjectId,
  ResourceId,
  RequirementId,
  RestrictionBody,
  RevisionId,
} from './types.ts'

const DOMAIN_KIND = /^(?!case\.)[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*){2,}$/
const UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/
const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/
const MAX_JSON_DEPTH = 256

function brandedId<T extends Branded<string>>(prefix: string, message: string): z.ZodType<T> {
  return z.string().regex(new RegExp(`^${prefix}_[0-9a-f]{32}$`), message).transform(value => value as T)
}

const digestSchema: z.ZodType<Digest> = z.string()
  .regex(/^sha256:[0-9a-f]{64}$/, '摘要必须为 sha256:<64 位小写十六进制>')
  .transform(value => value as Digest)

const matterIdSchema = brandedId<MatterId>('matter', 'matterId 必须为 matter_<32 位小写十六进制>')
const projectIdSchema = brandedId<ProjectId>('project', 'projectId 必须为 project_<32 位小写十六进制>')
const resourceIdSchema = brandedId<ResourceId>('resource', 'resourceId 必须为 resource_<32 位小写十六进制>')
const revisionIdSchema = brandedId<RevisionId>('revision', 'revisionId 必须为 revision_<32 位小写十六进制>')
const candidateIdSchema = brandedId<CandidateId>('candidate', 'candidateId 必须为 candidate_<32 位小写十六进制>')
const decisionIdSchema = brandedId<DecisionId>('decision', 'decisionId 必须为 decision_<32 位小写十六进制>')
const requirementIdSchema = brandedId<RequirementId>('requirement', 'requirementId 必须为 requirement_<32 位小写十六进制>')
const operationIdSchema = brandedId<OperationId>('operation', 'operationId 必须为 operation_<32 位小写十六进制>')
const deviceIdSchema = brandedId<DeviceId>('device', 'deviceId 必须为 device_<32 位小写十六进制>')
const actorIdSchema = brandedId<ActorId>('actor', 'actorId 必须为 actor_<32 位小写十六进制>')

function invalidJson(ctx: z.RefinementCtx, path: PropertyKey[], message: string): never {
  ctx.addIssue({ code: 'custom', path: [...path], message })
  return z.NEVER
}

function restoreJsonArray(
  value: unknown[],
  path: PropertyKey[],
  ctx: z.RefinementCtx,
  active: Set<object>,
  depth: number,
): JsonValue[] {
  const elements = new Map<string, unknown>()
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length') continue
    if (typeof key !== 'string' || !ARRAY_INDEX.test(key)) {
      return invalidJson(ctx, [...path, String(key)], 'JSON 数组只允许标准索引和 length')
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined || !descriptor.enumerable || !('value' in descriptor)) {
      return invalidJson(ctx, [...path, key], 'JSON 数组元素必须是可枚举数据属性')
    }
    elements.set(key, descriptor.value)
  }
  if (elements.size !== value.length) return invalidJson(ctx, path, 'JSON 数组不允许稀疏槽位')
  const result: JsonValue[] = []
  for (let index = 0; index < value.length; index += 1) {
    result.push(restoreJsonValue(elements.get(String(index)), [...path, index], ctx, active, depth + 1))
  }
  return result
}

function restoreJsonObject(
  value: object,
  path: PropertyKey[],
  ctx: z.RefinementCtx,
  active: Set<object>,
  depth: number,
): { [key: string]: JsonValue } {
  const entries: { key: string; value: unknown }[] = []
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key)) {
      return invalidJson(ctx, path, 'JSON 对象只允许可枚举数据属性')
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined || !('value' in descriptor)) {
      return invalidJson(ctx, [...path, key], `JSON 属性 ${key} 必须是数据属性`)
    }
    entries.push({ key, value: descriptor.value })
  }
  const result: { [key: string]: JsonValue } = {}
  for (const entry of entries) {
    const restored = restoreJsonValue(entry.value, [...path, entry.key], ctx, active, depth + 1)
    // defineProperty keeps own __proto__ entries as data instead of invoking the prototype setter.
    Object.defineProperty(result, entry.key, {
      value: restored,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return result
}

function restoreJsonValue(
  value: unknown,
  path: PropertyKey[],
  ctx: z.RefinementCtx,
  active: Set<object>,
  depth: number,
): JsonValue {
  if (depth >= MAX_JSON_DEPTH) return invalidJson(ctx, path, 'JSON 嵌套层数超过 256')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return invalidJson(ctx, path, 'JSON 数值必须是有限 IEEE 754 数')
    return value
  }
  if (typeof value !== 'object') return invalidJson(ctx, path, `不支持的值类型：${typeof value}`)
  if (!hasPlainPrototype(value)) return invalidJson(ctx, path, 'JSON 对象只允许普通对象或数组')
  if (active.has(value)) return invalidJson(ctx, path, 'JSON 值包含循环引用')
  active.add(value)
  try {
    if (Array.isArray(value)) return restoreJsonArray(value, path, ctx, active, depth)
    return restoreJsonObject(value, path, ctx, active, depth)
  } finally {
    active.delete(value)
  }
}

const jsonObjectSchema: z.ZodType<{ [key: string]: JsonValue }> = z.unknown().transform((value, ctx) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return invalidJson(ctx, [], 'JSON 对象必须是普通对象')
  }
  if (!hasPlainPrototype(value)) return invalidJson(ctx, [], 'JSON 对象只允许普通对象或数组')
  // The body is the record root's direct child, so it starts at depth 1 as in parseCaseJson.
  return restoreJsonObject(value, [], ctx, new Set<object>([value]), 1)
})

function isValidUtcTimestamp(value: string): boolean {
  const match = UTC_TIMESTAMP.exec(value)
  if (match === null) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const millisecond = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0'))
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, second, millisecond)
  return date.getUTCFullYear() === year
    && date.getUTCMonth() + 1 === month
    && date.getUTCDate() === day
    && date.getUTCHours() === hour
    && date.getUTCMinutes() === minute
    && date.getUTCSeconds() === second
}

const timestampSchema = z.string().refine(isValidUtcTimestamp, '时间必须是有效的 ISO-8601 UTC 时间')

function uniqueJsonArray<T extends JsonValue>(item: z.ZodType<T>, label: string): z.ZodArray<z.ZodType<T>> {
  return z.array(item).refine((values) => {
    const keys = values.map(value => canonicalizeJson(value))
    return new Set(keys).size === keys.length
  }, `${label}不能包含重复项`)
}

const producerBase = {
  id: z.string().min(1),
  actorName: z.string().min(1),
  actorId: actorIdSchema,
  deviceId: deviceIdSchema,
}

const producerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('service'), version: z.string().min(1), ...producerBase }).strict(),
  z.object({ kind: z.literal('human'), version: z.string().min(1).optional(), ...producerBase }).strict(),
  z.object({ kind: z.literal('external'), version: z.string().min(1).optional(), ...producerBase }).strict(),
])

const requiresSchema = z.array(z.string().min(1))
  .refine(values => new Set(values).size === values.length, 'requires 不能包含重复项')
  .optional()

function envelope<K extends string, B extends z.ZodType>(kind: K, body: B) {
  return z.object({
    schemaVersion: z.literal(1),
    kind: z.literal(kind),
    createdAt: timestampSchema,
    producer: producerSchema,
    requires: requiresSchema,
    body,
  }).strict()
}

const bootstrapBodySchema = z.object({
  matterId: matterIdSchema,
  source: z.object({
    kind: z.enum(['new', 'adopted', 'imported']),
    sourceMatterId: matterIdSchema.optional(),
    evidenceDigests: uniqueJsonArray(digestSchema, 'evidenceDigests').optional(),
  }).strict(),
  operationId: operationIdSchema,
}).strict()

const resourceBodySchema = z.discriminatedUnion('scope', [
  z.object({
    resourceId: resourceIdSchema,
    scope: z.literal('shared'),
    domainType: z.string().min(1),
    operationId: operationIdSchema,
  }).strict(),
  z.object({
    resourceId: resourceIdSchema,
    scope: z.literal('project'),
    projectId: projectIdSchema,
    domainType: z.string().min(1),
    operationId: operationIdSchema,
  }).strict(),
])

const revisionBodySchema = z.object({
  revisionId: revisionIdSchema,
  resourceId: resourceIdSchema,
  parentRevisionIds: uniqueJsonArray(revisionIdSchema, 'parentRevisionIds'),
  snapshotDigest: digestSchema,
  mediaType: z.string().min(1),
  byteLength: z.number().int().min(0),
  domainRecordIds: uniqueJsonArray(digestSchema, 'domainRecordIds'),
}).strict()

const candidateBodySchema = z.object({
  candidateId: candidateIdSchema,
  operationId: operationIdSchema,
  targets: uniqueJsonArray(z.object({
    resourceId: resourceIdSchema,
    baseRevisionId: revisionIdSchema.nullable(),
  }).strict(), 'targets').min(1),
  artifactDigests: uniqueJsonArray(digestSchema, 'artifactDigests'),
  domainRecordIds: uniqueJsonArray(digestSchema, 'domainRecordIds'),
  inputRefs: uniqueJsonArray(z.string().min(1), 'inputRefs'),
  restrictionGeneration: z.number().int().min(0),
  requestDigest: digestSchema,
}).strict()

const decisionBodySchema = z.object({
  decisionId: decisionIdSchema,
  operationId: operationIdSchema,
  decision: z.enum(['accept', 'reject', 'select', 'merge', 'integrate', 'clear']),
  candidateIds: uniqueJsonArray(candidateIdSchema, 'candidateIds'),
  baseDecisionIds: uniqueJsonArray(decisionIdSchema, 'baseDecisionIds'),
  selectedRevisionIds: uniqueJsonArray(revisionIdSchema, 'selectedRevisionIds'),
  rejectedRevisionIds: uniqueJsonArray(revisionIdSchema, 'rejectedRevisionIds').optional(),
}).strict()

const validationBodySchema = z.object({
  validationId: z.string().regex(/^validation_[0-9a-f]{32}$/, 'validationId 必须为 validation_<32 位小写十六进制>'),
  capability: z.string().min(1),
  implementationVersion: z.string().min(1),
  ruleVersion: z.string().min(1),
  inputRefs: uniqueJsonArray(z.string().min(1), 'inputRefs'),
  outputDigests: uniqueJsonArray(digestSchema, 'outputDigests'),
  outcome: z.enum(['passed', 'failed', 'not_assessed']),
  conditions: z.array(z.string()),
  restrictionGeneration: z.number().int().min(0),
  integration: z.object({
    mode: z.enum(['independent', 'joint']),
    revisionRefs: uniqueJsonArray(z.object({
      resourceId: resourceIdSchema,
      revisionId: revisionIdSchema,
      snapshotDigest: digestSchema,
    }).strict(), 'revisionRefs').min(1),
  }).strict().optional(),
}).strict()

const requirementBodySchema = z.object({
  requirementId: requirementIdSchema,
  purpose: z.literal('integration'),
  capability: z.string().min(1),
  implementationVersion: z.string().min(1),
  ruleVersion: z.string().min(1),
  domainTypes: uniqueJsonArray(z.string().min(1), 'domainTypes').min(1),
  operationId: operationIdSchema,
}).strict()

const restrictionSelectorsSchema = z.object({
  resourceIds: uniqueJsonArray(resourceIdSchema, 'resourceIds').min(1).optional(),
  mediaTypes: uniqueJsonArray(z.string().min(1), 'mediaTypes').min(1).optional(),
  purposes: uniqueJsonArray(z.string().min(1), 'purposes').min(1).optional(),
  recipients: uniqueJsonArray(z.string().min(1), 'recipients').min(1).optional(),
}).strict()

const restrictionRuleSchema = z.object({
  ruleId: z.string().min(1),
  effect: z.literal('deny'),
  action: z.string().min(1),
  selectors: restrictionSelectorsSchema.optional(),
}).strict()

const restrictionBodySchema: z.ZodType<RestrictionBody> = z.object({
  restrictionId: z.string().regex(/^restriction_[0-9a-f]{32}$/, 'restrictionId 必须为 restriction_<32 位小写十六进制>'),
  generation: z.number().int().min(0),
  parentRestrictionIds: uniqueJsonArray(digestSchema, 'parentRestrictionIds'),
  mode: z.enum(['restrict', 'relax']),
  rules: z.array(restrictionRuleSchema),
  replacedRuleIds: uniqueJsonArray(z.string().min(1), 'replacedRuleIds').optional(),
  authorizationRef: z.string().min(1).optional(),
  operationId: operationIdSchema,
}).strict().superRefine((body, context) => {
  const ruleIds = body.rules.map(rule => rule.ruleId)
  if (new Set(ruleIds).size !== ruleIds.length) {
    context.addIssue({ code: 'custom', path: ['rules'], message: 'rules 不能重复使用同一 ruleId' })
  }
  if (body.mode === 'restrict') {
    if (body.rules.length === 0) {
      context.addIssue({ code: 'custom', path: ['rules'], message: 'restrict 记录至少需要一条禁止规则' })
    }
    if (body.replacedRuleIds !== undefined) {
      context.addIssue({ code: 'custom', path: ['replacedRuleIds'], message: 'restrict 记录不能声明被替代规则' })
    }
    if (body.authorizationRef !== undefined) {
      context.addIssue({ code: 'custom', path: ['authorizationRef'], message: 'restrict 记录不能声明放宽授权' })
    }
    return
  }
  if (body.parentRestrictionIds.length === 0) {
    context.addIssue({ code: 'custom', path: ['parentRestrictionIds'], message: 'relax 记录必须继承至少一份限制' })
  }
  if (body.replacedRuleIds === undefined || body.replacedRuleIds.length === 0) {
    context.addIssue({ code: 'custom', path: ['replacedRuleIds'], message: 'relax 记录必须列出被替代的规则' })
  } else if (body.replacedRuleIds.some(ruleId => ruleIds.includes(ruleId))) {
    context.addIssue({ code: 'custom', path: ['replacedRuleIds'], message: 'relax 记录不能同时替代并重定义同一 ruleId' })
  }
  if (body.authorizationRef === undefined) {
    context.addIssue({ code: 'custom', path: ['authorizationRef'], message: 'relax 记录必须保存本机授权引用' })
  }
})

const clearingBodySchema = z.object({
  clearingId: z.string().regex(/^clearing_[0-9a-f]{32}$/, 'clearingId 必须为 clearing_<32 位小写十六进制>'),
  operationId: operationIdSchema,
  objectDigests: uniqueJsonArray(digestSchema, 'objectDigests').min(1),
  reason: z.string().min(1),
  effectiveAt: timestampSchema,
  authorizedBy: z.string().min(1),
}).strict()

const resourceRevisionSchema = z.object({ resourceId: resourceIdSchema, revisionId: revisionIdSchema }).strict()

const commitBodySchema = z.object({
  operationId: operationIdSchema,
  parentCommitIds: uniqueJsonArray(digestSchema, 'parentCommitIds'),
  revisions: uniqueJsonArray(resourceRevisionSchema, 'revisions'),
  recordRefs: uniqueJsonArray(digestSchema, 'recordRefs'),
  restrictionGeneration: z.number().int().min(0),
}).strict()

const coreRecordSchemas: Readonly<Record<string, z.ZodType<CaseRecord>>> = {
  'case.bootstrap': envelope('case.bootstrap', bootstrapBodySchema),
  'case.resource': envelope('case.resource', resourceBodySchema),
  'case.revision': envelope('case.revision', revisionBodySchema),
  'case.candidate': envelope('case.candidate', candidateBodySchema),
  'case.decision': envelope('case.decision', decisionBodySchema),
  'case.validation': envelope('case.validation', validationBodySchema),
  'case.requirement': envelope('case.requirement', requirementBodySchema),
  'case.restriction': envelope('case.restriction', restrictionBodySchema),
  'case.clearing': envelope('case.clearing', clearingBodySchema),
  'case.commit': envelope('case.commit', commitBodySchema),
}

const domainRecordSchema: z.ZodType<CaseRecord> = z.object({
  schemaVersion: z.literal(1),
  kind: z.string()
    .regex(DOMAIN_KIND, '领域记录 kind 必须包含至少三个点分段且不得使用 case.')
    .transform(value => value as DomainRecordKind),
  createdAt: timestampSchema,
  producer: producerSchema,
  requires: requiresSchema,
  body: jsonObjectSchema,
}).strict()

/**
 * Validate one untrusted or in-memory value as a format-version-1 case record.
 *
 * A domain record body must be a losslessly representable plain JSON object:
 * arrays, non-plain prototypes, cycles, non-finite numbers, sparse arrays, and
 * accessor or non-enumerable properties are rejected with `RECORD_INVALID`, while
 * own `__proto__` data keys are preserved. Nesting deeper than 256 levels is
 * rejected with `RECORD_INVALID`, matching {@link parseCaseJson}.
 * @param input - Parsed JSON value or in-memory record candidate.
 * @returns A record whose immutable envelope and known body fields were validated.
 */
export function validateRecord(input: unknown): CaseRecord {
  if (typeof input === 'object' && input !== null && 'schemaVersion' in input) {
    const version: unknown = input.schemaVersion
    if (version !== 1) {
      throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', `不支持案件记录格式版本 ${String(version)}`)
    }
  }
  if (typeof input !== 'object' || input === null || !('kind' in input) || typeof input.kind !== 'string') {
    throw new PatentCaseProtocolError('RECORD_INVALID', '<root>: 记录必须包含字符串 kind')
  }
  const schema = input.kind.startsWith('case.') ? coreRecordSchemas[input.kind] : domainRecordSchema
  if (schema === undefined) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `kind: 不支持的公共记录类型 ${input.kind}`)
  }
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    throw new PatentCaseProtocolError('RECORD_INVALID', issuesOf(parsed.error), { cause: parsed.error })
  }
  canonicalizeJson(parsed.data)
  return parsed.data
}
