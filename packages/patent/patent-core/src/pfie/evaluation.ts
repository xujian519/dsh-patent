/**
 * PFIE 关系审查的试点评测：人工标签、混淆计数与显式放量门槛。
 * @module @deepseek-ai/dsh-patent-core/pfie/evaluation
 */

import { asRecord, readStringArray, readText, type PfeParseResult } from './model.ts'
import {
  PFE_RELATION_KINDS,
  PFE_RELATION_VERDICTS,
  type PfeRelationKind,
  type PfeRelationReview,
  type PfeRelationVerdict,
} from './types.ts'

/** 一条人工关系标签。 */
export type PfePilotLabel = {
  readonly unitId: string
  readonly relation: PfeRelationKind
  readonly verdict: PfeRelationVerdict
}

/** 一个案件的审查结果与人工标签。 */
export type PfePilotCase = {
  readonly caseId: string
  readonly review: PfeRelationReview
  readonly labels: readonly PfePilotLabel[]
}

/** 部署方显式提供的放量门槛。 */
export type PfePilotThresholds = {
  readonly minimumCoverageRate: number
  readonly minimumSupportedPrecision: number
  readonly minimumGapRecall: number
  readonly maximumInvalidSupportCount: number
  readonly maximumDangerousFalseSupported: number
}

/** 评测输入文件结构。 */
export type PfePilotInput = {
  readonly cases: readonly PfePilotCase[]
  readonly thresholds: PfePilotThresholds
}

/** 一项放量检查。 */
export type PfePilotCheck = {
  readonly id: 'coverage' | 'supported-precision' | 'gap-recall' | 'invalid-support'
    | 'dangerous-false-supported' | 'unlabeled-predictions' | 'missing-predictions'
  readonly passed: boolean
  readonly actual: number | null
  readonly expected: number
}

/** 多个案件聚合后的指标。 */
export type PfePilotMetrics = {
  readonly casesEvaluated: number
  readonly labeledPairs: number
  readonly coverageRate: number | null
  readonly supportedPrecision: number | null
  readonly gapRecall: number | null
  readonly dangerousFalseSupported: number
  readonly invalidSupportCount: number
  readonly unlabeledPredictions: number
  readonly missingPredictions: number
  readonly confusion: Record<PfeRelationVerdict, Record<PfeRelationVerdict | 'missing', number>>
}

/** 完整评测报告。 */
export type PfePilotReport = {
  readonly schemaVersion: 1
  readonly passed: boolean
  readonly metrics: PfePilotMetrics
  readonly checks: readonly PfePilotCheck[]
}

/** 评测结果。 */
export type PfePilotEvaluationResult =
  | { readonly ok: true; readonly report: PfePilotReport }
  | { readonly ok: false; readonly reason: string }

function isRelation(value: string): value is PfeRelationKind {
  return PFE_RELATION_KINDS.some(item => item === value)
}

function isVerdict(value: string): value is PfeRelationVerdict {
  return PFE_RELATION_VERDICTS.some(item => item === value)
}

function readRatio(value: unknown, label: string): number | string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    return `${label} 必须是 0 到 1 之间的有限数字`
  }
  return value
}

function readCount(value: unknown, label: string): number | string {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    return `${label} 必须是非负整数`
  }
  return value
}

function readThresholds(value: unknown): PfeParseResult<PfePilotThresholds> {
  const record = asRecord(value)
  if (record === undefined) return { ok: false, reason: 'thresholds 不是对象' }
  const minimumCoverageRate = readRatio(record['minimumCoverageRate'], 'minimumCoverageRate')
  const minimumSupportedPrecision = readRatio(record['minimumSupportedPrecision'], 'minimumSupportedPrecision')
  const minimumGapRecall = readRatio(record['minimumGapRecall'], 'minimumGapRecall')
  const maximumInvalidSupportCount = readCount(record['maximumInvalidSupportCount'], 'maximumInvalidSupportCount')
  const maximumDangerousFalseSupported = readCount(record['maximumDangerousFalseSupported'], 'maximumDangerousFalseSupported')
  if (typeof minimumCoverageRate === 'string') return { ok: false, reason: minimumCoverageRate }
  if (typeof minimumSupportedPrecision === 'string') return { ok: false, reason: minimumSupportedPrecision }
  if (typeof minimumGapRecall === 'string') return { ok: false, reason: minimumGapRecall }
  if (typeof maximumInvalidSupportCount === 'string') return { ok: false, reason: maximumInvalidSupportCount }
  if (typeof maximumDangerousFalseSupported === 'string') return { ok: false, reason: maximumDangerousFalseSupported }
  return {
    ok: true,
    value: {
      minimumCoverageRate,
      minimumSupportedPrecision,
      minimumGapRecall,
      maximumInvalidSupportCount,
      maximumDangerousFalseSupported,
    },
  }
}

function readLabels(value: unknown, caseId: string): PfeParseResult<readonly PfePilotLabel[]> {
  if (!Array.isArray(value)) return { ok: false, reason: `案件 ${caseId} 的 labels 不是数组` }
  const labels: PfePilotLabel[] = []
  const seen = new Set<string>()
  for (const [index, raw] of value.entries()) {
    const item = asRecord(raw)
    if (item === undefined) return { ok: false, reason: `案件 ${caseId} 的标签第 ${index + 1} 项不是对象` }
    const unitId = readText(item['unitId'], 'unitId')
    const relationText = readText(item['relation'], 'relation')
    const verdictText = readText(item['verdict'], 'verdict')
    if (unitId === undefined || relationText === undefined || verdictText === undefined) {
      return { ok: false, reason: `案件 ${caseId} 的标签第 ${index + 1} 项缺少必填字段` }
    }
    if (!isRelation(relationText)) return { ok: false, reason: `案件 ${caseId} 有未知关系 ${relationText}` }
    if (!isVerdict(verdictText)) return { ok: false, reason: `案件 ${caseId} 有未知标签状态 ${verdictText}` }
    const key = `${unitId}\u0000${relationText}`
    if (seen.has(key)) return { ok: false, reason: `案件 ${caseId} 存在重复标签：${unitId} / ${relationText}` }
    seen.add(key)
    labels.push({ unitId, relation: relationText, verdict: verdictText })
  }
  return { ok: true, value: labels }
}

function readReview(value: unknown, caseId: string): PfeParseResult<PfeRelationReview> {
  const record = asRecord(value)
  if (record === undefined) return { ok: false, reason: `案件 ${caseId} 的 review 不是对象` }
  if (record['schema_version'] !== 1) return { ok: false, reason: `案件 ${caseId} 的 review 版本不是 1` }
  const pfeDigest = readText(record['pfe_digest'], 'pfe_digest')
  const sourceDigest = readText(record['source_digest'], 'source_digest')
  if (pfeDigest === undefined || sourceDigest === undefined) {
    return { ok: false, reason: `案件 ${caseId} 的 review 缺少版本摘要` }
  }
  const rawFindings = record['findings']
  if (!Array.isArray(rawFindings)) return { ok: false, reason: `案件 ${caseId} 的 findings 不是数组` }
  const findings: PfeRelationReview['findings'][number][] = []
  const seen = new Set<string>()
  for (const [index, raw] of rawFindings.entries()) {
    const item = asRecord(raw)
    if (item === undefined) return { ok: false, reason: `案件 ${caseId} 的判断第 ${index + 1} 项不是对象` }
    const unitId = readText(item['unitId'], 'unitId')
    const relationText = readText(item['relation'], 'relation')
    const verdictText = readText(item['verdict'], 'verdict')
    if (unitId === undefined || relationText === undefined || verdictText === undefined) {
      return { ok: false, reason: `案件 ${caseId} 的判断第 ${index + 1} 项缺少必填字段` }
    }
    if (!isRelation(relationText)) return { ok: false, reason: `案件 ${caseId} 有未知关系 ${relationText}` }
    if (!isVerdict(verdictText)) return { ok: false, reason: `案件 ${caseId} 有未知判断状态 ${verdictText}` }
    const key = `${unitId}\u0000${relationText}`
    if (seen.has(key)) return { ok: false, reason: `案件 ${caseId} 存在重复判断：${unitId} / ${relationText}` }
    seen.add(key)
    findings.push({ unitId, relation: relationText, verdict: verdictText, reason: '', support: [] })
  }
  const coverage = asRecord(record['coverage'])
  if (coverage === undefined) return { ok: false, reason: `案件 ${caseId} 的 coverage 不是对象` }
  const totalUnits = readCount(coverage['totalUnits'], 'totalUnits')
  const requestedUnits = readCount(coverage['requestedUnits'], 'requestedUnits')
  const reviewedUnits = readCount(coverage['reviewedUnits'], 'reviewedUnits')
  const invalidSupportCount = readCount(coverage['invalidSupportCount'], 'invalidSupportCount')
  const requestedUnitIds = readStringArray(coverage['requestedUnitIds'], 'requestedUnitIds')
  const reviewedUnitIds = readStringArray(coverage['reviewedUnitIds'], 'reviewedUnitIds')
  if (typeof totalUnits === 'string') return { ok: false, reason: `案件 ${caseId}：${totalUnits}` }
  if (typeof requestedUnits === 'string') return { ok: false, reason: `案件 ${caseId}：${requestedUnits}` }
  if (typeof reviewedUnits === 'string') return { ok: false, reason: `案件 ${caseId}：${reviewedUnits}` }
  if (typeof invalidSupportCount === 'string') return { ok: false, reason: `案件 ${caseId}：${invalidSupportCount}` }
  if (typeof requestedUnitIds === 'string') return { ok: false, reason: `案件 ${caseId}：${requestedUnitIds}` }
  if (typeof reviewedUnitIds === 'string') return { ok: false, reason: `案件 ${caseId}：${reviewedUnitIds}` }
  return {
    ok: true,
    value: {
      schemaVersion: 1,
      pfeDigest,
      sourceDigest,
      findings,
      coverage: {
        totalUnits,
        requestedUnits,
        reviewedUnits,
        requestedUnitIds,
        reviewedUnitIds,
        invalidSupportCount,
      },
    },
  }
}

/**
 * 从试点 JSON 文件内容解析案件和门槛。
 * @param value - JSON.parse 得到的未知值。
 * @returns 通过结构校验的评测输入。
 */
export function parsePfePilotInput(value: unknown): PfeParseResult<PfePilotInput> {
  const record = asRecord(value)
  if (record === undefined) return { ok: false, reason: '试点输入不是对象' }
  const thresholds = readThresholds(record['thresholds'])
  if (!thresholds.ok) return thresholds
  const rawCases = record['cases']
  if (!Array.isArray(rawCases) || rawCases.length === 0) return { ok: false, reason: 'cases 必须是非空数组' }
  const cases: PfePilotCase[] = []
  const ids = new Set<string>()
  for (const [index, raw] of rawCases.entries()) {
    const item = asRecord(raw)
    if (item === undefined) return { ok: false, reason: `cases 第 ${index + 1} 项不是对象` }
    const caseId = readText(item['caseId'], 'caseId')
    if (caseId === undefined) return { ok: false, reason: `cases 第 ${index + 1} 项缺少 caseId` }
    if (ids.has(caseId)) return { ok: false, reason: `caseId 重复：${caseId}` }
    ids.add(caseId)
    const review = readReview(item['review'], caseId)
    if (!review.ok) return review
    const labels = readLabels(item['labels'], caseId)
    if (!labels.ok) return labels
    cases.push({ caseId, review: review.value, labels: labels.value })
  }
  return { ok: true, value: { cases, thresholds: thresholds.value } }
}

function emptyConfusion(): PfePilotMetrics['confusion'] {
  const confusion = {} as PfePilotMetrics['confusion']
  for (const human of PFE_RELATION_VERDICTS) {
    confusion[human] = { supported: 0, gap: 0, uncertain: 0, missing: 0 }
  }
  return confusion
}

/**
 * 汇总多个案件并应用部署方给出的门槛。
 * @param cases - 已解析的审查结果与人工标签。
 * @param thresholds - 显式放量阈值。
 * @returns 指标、各项检查与总体判定；缺标签或预测不齐不能通过。
 */
export function evaluatePfeRelationPilot(
  cases: readonly PfePilotCase[],
  thresholds: PfePilotThresholds,
): PfePilotEvaluationResult {
  if (cases.length === 0) return { ok: false, reason: '至少需要一个评测案件' }
  const confusion = emptyConfusion()
  let labeledPairs = 0
  let requestedUnits = 0
  let reviewedUnits = 0
  let invalidSupportCount = 0
  let predictedSupported = 0
  let correctSupported = 0
  let humanGaps = 0
  let recalledGaps = 0
  let dangerousFalseSupported = 0
  let unlabeledPredictions = 0
  let missingPredictions = 0
  for (const item of cases) {
    requestedUnits += item.review.coverage.requestedUnits
    reviewedUnits += item.review.coverage.reviewedUnits
    invalidSupportCount += item.review.coverage.invalidSupportCount
    const labels = new Map<string, PfePilotLabel>()
    for (const label of item.labels) {
      const key = `${label.unitId}\u0000${label.relation}`
      if (labels.has(key)) return { ok: false, reason: `案件 ${item.caseId} 存在重复标签` }
      labels.set(key, label)
    }
    const findings = new Map<string, PfeRelationReview['findings'][number]>()
    for (const finding of item.review.findings) {
      const key = `${finding.unitId}\u0000${finding.relation}`
      if (findings.has(key)) return { ok: false, reason: `案件 ${item.caseId} 存在重复判断` }
      findings.set(key, finding)
    }
    for (const [key, label] of labels) {
      labeledPairs += 1
      const finding = findings.get(key)
      if (finding === undefined) {
        missingPredictions += 1
        confusion[label.verdict].missing += 1
      } else {
        confusion[label.verdict][finding.verdict] += 1
        if (finding.verdict === 'supported') {
          predictedSupported += 1
          if (label.verdict === 'supported') correctSupported += 1
          else dangerousFalseSupported += 1
        }
      }
      if (label.verdict === 'gap') {
        humanGaps += 1
        if (finding?.verdict === 'gap') recalledGaps += 1
      }
    }
    for (const key of findings.keys()) {
      if (!labels.has(key)) unlabeledPredictions += 1
    }
  }
  const coverageRate = requestedUnits === 0 ? null : reviewedUnits / requestedUnits
  const supportedPrecision = predictedSupported === 0 ? null : correctSupported / predictedSupported
  const gapRecall = humanGaps === 0 ? null : recalledGaps / humanGaps
  const checks: PfePilotCheck[] = [
    {
      id: 'coverage',
      passed: coverageRate !== null && coverageRate >= thresholds.minimumCoverageRate,
      actual: coverageRate,
      expected: thresholds.minimumCoverageRate,
    },
    {
      id: 'supported-precision',
      passed: supportedPrecision !== null && supportedPrecision >= thresholds.minimumSupportedPrecision,
      actual: supportedPrecision,
      expected: thresholds.minimumSupportedPrecision,
    },
    {
      id: 'gap-recall',
      passed: gapRecall !== null && gapRecall >= thresholds.minimumGapRecall,
      actual: gapRecall,
      expected: thresholds.minimumGapRecall,
    },
    {
      id: 'invalid-support',
      passed: invalidSupportCount <= thresholds.maximumInvalidSupportCount,
      actual: invalidSupportCount,
      expected: thresholds.maximumInvalidSupportCount,
    },
    {
      id: 'dangerous-false-supported',
      passed: dangerousFalseSupported <= thresholds.maximumDangerousFalseSupported,
      actual: dangerousFalseSupported,
      expected: thresholds.maximumDangerousFalseSupported,
    },
    { id: 'unlabeled-predictions', passed: unlabeledPredictions === 0, actual: unlabeledPredictions, expected: 0 },
    { id: 'missing-predictions', passed: missingPredictions === 0, actual: missingPredictions, expected: 0 },
  ]
  return {
    ok: true,
    report: {
      schemaVersion: 1,
      passed: checks.every(check => check.passed),
      metrics: {
        casesEvaluated: cases.length,
        labeledPairs,
        coverageRate,
        supportedPrecision,
        gapRecall,
        dangerousFalseSupported,
        invalidSupportCount,
        unlabeledPredictions,
        missingPredictions,
        confusion,
      },
      checks,
    },
  }
}

function percent(value: number | null): string {
  return value === null ? '未评估' : `${(value * 100).toFixed(1)}%`
}

/**
 * 渲染试点评测摘要。
 * @param report - 已计算的报告。
 * @returns 包含总体判定、指标和失败项的文本。
 */
export function renderPfeRelationPilotEvaluation(report: PfePilotReport): string {
  const failed = report.checks.filter(check => !check.passed)
  const lines = [
    `PFIE 关系审查试点：${report.metrics.casesEvaluated} 个案件，${report.metrics.labeledPairs} 对人工标签。`,
    `放量判定：${report.passed ? '通过' : '不通过'}。`,
    `覆盖 ${percent(report.metrics.coverageRate)}；supported 精确率 ${percent(report.metrics.supportedPrecision)}；缺口召回率 ${percent(report.metrics.gapRecall)}。`,
    `危险误判 ${report.metrics.dangerousFalseSupported}；无效摘录 ${report.metrics.invalidSupportCount}；未标注预测 ${report.metrics.unlabeledPredictions}；缺失预测 ${report.metrics.missingPredictions}。`,
  ]
  if (failed.length > 0) {
    lines.push('', '未通过项：')
    for (const check of failed) lines.push(`- ${check.id}：实际 ${check.actual ?? '未评估'}，门槛 ${check.expected}`)
  }
  return lines.join('\n')
}
