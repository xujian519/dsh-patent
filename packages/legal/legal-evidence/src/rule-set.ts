/**
 * 法律域证据规则集的 YAML 解析与校验。
 *
 * 把 `legal-evidence-rules.yaml` 的文本解析成 `LegalEvidenceRuleSet`（权重表 + 规则条目）。
 * 容错面向资产作者：单个坏规则只累积一条警告并跳过，不阻塞整体加载，引擎随后
 * 用默认权重与已解析的规则子集继续判定。
 */

import { parseDocument } from 'yaml'
import { asRecord } from '@deepseek-ai/dsh-value'
import type { LegalEvidenceRule, LegalEvidenceRuleSet, LegalEvidenceType } from './types.ts'
import { LEGAL_EVIDENCE_TYPES } from './types.ts'

/** 三维度权重缺省值：资产未给出权重，或给出的不是有效数值时逐字段回退到本表。 */
export const DEFAULT_LEGAL_WEIGHTS = { relevance: 0.35, legality: 0.3, authenticity: 0.35 }

/** 规则集顶层允许出现的键。 */
const ROOT_FIELDS: readonly string[] = ['weights', 'rules']

/** 权重映射允许出现的键。 */
const WEIGHT_FIELDS: readonly string[] = ['relevance', 'legality', 'authenticity']

/** 规则条目允许出现的键；unknown 键视为结构错误，失败关闭跳过整条规则。 */
const RULE_FIELDS: readonly string[] = [
  'id',
  'description',
  'evidence_type',
  'evidenceType',
  'check',
  'severity',
  'legalBasis',
  'conditions',
]

/** 字段是否在对象自身出现（区分缺省与显式 null）。 */
function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

/** 字段是否填写了非空白字符串。 */
function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** 安全展示一个原始值，供警告点名收到的内容。 */
function formatValue(value: unknown): string {
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  try {
    const serialized: unknown = JSON.stringify(value)
    /* v8 ignore next -- YAML values serialize unless cyclic, which the catch handles */
    return typeof serialized === 'string' ? serialized : `[${valueKind(value)}]`
  } catch (error) {
    // YAML anchors can create cyclic values; fall back to the type without hiding the warning.
    void error
    return `[${valueKind(value)}]`
  }
}

/** 判断未知值是否为数组，避免 Array.isArray 把元素类型放宽为 any。 */
function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

/** 展示一个值的 YAML/JS 类型，便于诊断容器写错。 */
function valueKind(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/**
 * 读取一个三维权重。
 *
 * 未声明该字段时静默使用默认值（资产只改了部分权重是合法配置）；声明了但不是
 * 有限非负数时告警后回退——引号写成的 `"0.35"` 或 `.nan` 会让门槛悄悄变化，不能无痕。
 * @param raw - 资产的 weights 记录，缺省或容器无效时为 null。
 * @param field - 权重字段。
 * @param warnings - 累积警告。
 * @param source - 资产路径，仅用于警告文本。
 * @returns 该字段的生效权重。
 */
function readWeight(
  raw: Record<string, unknown> | null,
  field: keyof typeof DEFAULT_LEGAL_WEIGHTS,
  warnings: string[],
  source: string,
): number {
  const value = raw?.[field]
  if (value === undefined) return DEFAULT_LEGAL_WEIGHTS[field]
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  warnings.push(
    `法律证据权重 ${field} 必须为数值且为有限非负数，收到 ${formatValue(value)}，使用默认值 ${String(DEFAULT_LEGAL_WEIGHTS[field])}（${source}）`,
  )
  return DEFAULT_LEGAL_WEIGHTS[field]
}

/** 解析并校验权重表，必要时归一化总和。 */
function parseWeights(
  root: Record<string, unknown>,
  warnings: string[],
  source: string,
): { relevance: number; legality: number; authenticity: number } {
  let weightsRaw: Record<string, unknown> | null = null
  if (hasOwn(root, 'weights') && root.weights !== undefined) {
    const record = asRecord(root.weights)
    if (record === null) {
      warnings.push(
        `法律证据权重 weights 必须为映射，收到 ${valueKind(root.weights)} ${formatValue(root.weights)}，使用默认权重（${source}）`,
      )
    } else {
      weightsRaw = record
      for (const key of Object.keys(record)) {
        if (!WEIGHT_FIELDS.includes(key)) {
          warnings.push(`法律证据权重包含未知字段 ${key}（允许：${WEIGHT_FIELDS.join('、')}），已忽略（${source}）`)
        }
      }
    }
  }
  const read = {
    relevance: readWeight(weightsRaw, 'relevance', warnings, source),
    legality: readWeight(weightsRaw, 'legality', warnings, source),
    authenticity: readWeight(weightsRaw, 'authenticity', warnings, source),
  }
  const total = read.relevance + read.legality + read.authenticity
  if (!Number.isFinite(total) || total <= 0) {
    warnings.push(`法律证据权重总和必须大于 0，收到 ${formatValue(total)}，使用默认权重（${source}）`)
    return { ...DEFAULT_LEGAL_WEIGHTS }
  }
  if (Math.abs(total - 1) > 1e-9) {
    warnings.push(`法律证据权重总和为 ${String(total)}，已归一化（${source}）`)
    return {
      relevance: read.relevance / total,
      legality: read.legality / total,
      authenticity: read.authenticity / total,
    }
  }
  return read
}

/**
 * 读取一条规则的 severity；缺省为 warning，声明了非法值时告警后按 warning 处理。
 * @param record - 规则条目。
 * @param warnings - 累积警告。
 * @param source - 资产路径，仅用于警告文本。
 * @returns 生效严重度。
 */
function readSeverity(
  record: Record<string, unknown>,
  warnings: string[],
  source: string,
): 'critical' | 'warning' | 'info' {
  const value = record.severity
  if (value === undefined) return 'warning'
  if (value === 'critical' || value === 'warning' || value === 'info') return value
  warnings.push(
    `法律证据规则 ${String(record.id)} 的 severity ${formatValue(value)} 非法，按 warning 处理（${source}）`,
  )
  return 'warning'
}

/**
 * 解析法律域证据规则集。
 * @param yamlText - `legal-evidence-rules.yaml` 的全文。
 * @param source - 资产路径，仅用于警告文本。
 * @returns 解析出的规则集（顶层或 rules 结构无效时为 null）与累积警告。
 */
export function parseLegalRuleSet(yamlText: string, source: string): { ruleSet: LegalEvidenceRuleSet | null; warnings: string[] } {
  const warnings: string[] = []
  const doc = parseDocument(yamlText)
  if (doc.errors.length > 0) {
    warnings.push(`法律证据规则 YAML 解析失败 ${source}: ${doc.errors.map(error => error.message).join('; ')}`)
    return { ruleSet: null, warnings }
  }
  const root = asRecord(doc.toJS())
  if (root === null) {
    warnings.push(`法律证据规则文件顶层必须是对象 ${source}`)
    return { ruleSet: null, warnings }
  }
  for (const key of Object.keys(root)) {
    if (!ROOT_FIELDS.includes(key)) {
      warnings.push(`法律证据规则文件包含未知顶层字段 ${key}（允许：${ROOT_FIELDS.join('、')}），已忽略（${source}）`)
    }
  }
  const weights = parseWeights(root, warnings, source)
  if (!hasOwn(root, 'rules') || !Array.isArray(root.rules)) {
    warnings.push(`法律证据规则文件缺少 rules 数组或 rules 不是数组（${source}）`)
    return { ruleSet: null, warnings }
  }
  const rawRules = root.rules
  const rules: LegalEvidenceRule[] = []
  const seenIds = new Set<string>()
  for (let index = 0; index < rawRules.length; index++) {
    const where = `rules[${index}]`
    const record = asRecord(rawRules[index])
    if (record === null) {
      warnings.push(`法律证据规则 ${where} 缺少 id/description（必须是映射）跳过（${source}）`)
      continue
    }
    const idLabel = isNonBlankString(record.id) ? record.id.trim() : where
    const unknownKeys = Object.keys(record).filter(key => !RULE_FIELDS.includes(key))
    if (unknownKeys.length > 0) {
      warnings.push(
        `法律证据规则 ${idLabel} 在 ${where} 含未知字段：${unknownKeys.join('、')}（允许：${RULE_FIELDS.join('、')}），跳过整条规则（${source}）`,
      )
      continue
    }
    if (!isNonBlankString(record.id) || !isNonBlankString(record.description)) {
      warnings.push(`法律证据规则 ${where} 缺少非空 id/description，跳过（${source}）`)
      continue
    }
    const id = record.id.trim()
    const description = record.description.trim()
    const canonicalId = id.toLowerCase()
    if (seenIds.has(canonicalId)) {
      warnings.push(`法律证据规则 id 重复：${id}（${where}），跳过重复项（${source}）`)
      continue
    }

    let evidenceTypeRaw: string | undefined
    if (isNonBlankString(record.evidence_type)) evidenceTypeRaw = record.evidence_type.trim()
    else if (isNonBlankString(record.evidenceType)) evidenceTypeRaw = record.evidenceType.trim()
    if (evidenceTypeRaw === undefined) {
      warnings.push(`法律证据规则 ${id} 缺少 evidence_type，跳过（${source}）`)
      continue
    }
    const evidenceType = evidenceTypeRaw as LegalEvidenceType | 'general'
    if (evidenceType !== 'general' && !LEGAL_EVIDENCE_TYPES.includes(evidenceType)) {
      warnings.push(`法律证据规则 ${id} 未知证据类型 "${evidenceTypeRaw}"，跳过（${source}）`)
      continue
    }

    if (!isNonBlankString(record.check)) {
      warnings.push(`法律证据规则 ${id} 缺少 check，跳过（${source}）`)
      continue
    }
    const check = record.check.trim()
    const severity = readSeverity(record, warnings, source)

    let legalBasis: string | undefined
    if (hasOwn(record, 'legalBasis') && record.legalBasis !== undefined && record.legalBasis !== null) {
      if (!isNonBlankString(record.legalBasis)) {
        warnings.push(`法律证据规则 ${id} 的 legalBasis 必须是非空字符串，收到 ${formatValue(record.legalBasis)}，跳过整条规则（${source}）`)
        continue
      }
      legalBasis = record.legalBasis
    }

    let conditions: string[] | undefined
    if (hasOwn(record, 'conditions')) {
      const rawConditions = record.conditions
      if (!isUnknownArray(rawConditions)) {
        warnings.push(`法律证据规则 ${id} 的 conditions 必须是字符串数组，收到 ${formatValue(rawConditions)}，跳过整条规则（${source}）`)
        continue
      }
      const invalid = rawConditions.find(item => !isNonBlankString(item))
      if (invalid !== undefined) {
        warnings.push(`法律证据规则 ${id} 的 conditions 只能包含非空字符串，收到 ${formatValue(invalid)}，跳过整条规则（${source}）`)
        continue
      }
      conditions = rawConditions.filter((item): item is string => typeof item === 'string')
    }

    rules.push({
      id,
      description,
      evidenceType,
      check,
      severity,
      ...(legalBasis === undefined ? {} : { legalBasis }),
      ...(conditions === undefined ? {} : { conditions }),
    })
    seenIds.add(canonicalId)
  }
  return { ruleSet: { weights, rules }, warnings }
}
