/**
 * TRIZ 矛盾分析的确定性组装。
 *
 * 分工：模型只从交底书**识别**矛盾与缺口；编号合法性（1-39）、矩阵落格、
 * 参数与原理名称、证据能否在原文定位，全部由本模块判定。证据定位失败的
 * 矛盾一律丢弃并计数——分解粒度越细，编造的矛盾越多，这是原子化必须付出
 * 的核验代价。
 * @module @deepseek-ai/dsh-patent-core/triz/analysis
 */

import { loadSeparations, lookupMatrixCell, paramLabel, principleById } from '@deepseek-ai/dsh-methodology'
import { verifyQuoteInSource } from '../claim-chart/runtime/pin-cite-validator.ts'
import { asJsonArray, asJsonRecord, readJsonString, readJsonStringArray } from '../llm-json.ts'
import type {
  TrizContradiction,
  TrizContradictionAnalysis,
  TrizExtractionInput,
  TrizGapKind,
  TrizParameterGap,
  TrizParameterRef,
  TrizPhysicalContradiction,
  TrizPhysicalDirection,
  TrizPrincipleRef,
  TrizSeparationRef,
  TrizSeparationView,
  TrizUnmappedItem,
} from './types.ts'

/** 工程参数编号的下界。 */
export const TRIZ_PARAMETER_MIN = 1

/** 工程参数编号的上界。 */
export const TRIZ_PARAMETER_MAX = 39

/** 参数缺口类型的全集，用于校验模型输出。 */
export const TRIZ_GAP_KINDS: readonly TrizGapKind[] = [
  'current-value',
  'target-value',
  'unit',
  'test-method',
  'other',
]

/** 读取 1-39 的整数工程参数编号；其它取值返回 undefined。 */
function readParameterNumber(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number.NaN
  if (!Number.isInteger(parsed)) return undefined
  return parsed >= TRIZ_PARAMETER_MIN && parsed <= TRIZ_PARAMETER_MAX ? parsed : undefined
}

/** 参数引用：名称只取随包参数表，不取模型输出。 */
function parameterRef(no: number): TrizParameterRef {
  return { number: no, name: paramLabel(no) }
}

/**
 * 把一条分离原理复制成独立的输出值，`signals` 数组与被复制对象解耦。
 * @param separation - 分离原理引用。
 * @returns 浅拷贝的分离原理引用。
 */
export function separationView(separation: TrizSeparationRef): TrizSeparationView {
  return {
    id: separation.id,
    name: separation.name,
    description: separation.description,
    signals: [...separation.signals],
  }
}

/** 读取随包分离原理全集。 */
function allSeparations(): TrizSeparationRef[] {
  return loadSeparations().map(separationView)
}

/** 读取一条方案方向文本：字符串或对象的 `text` 字段。 */
function readDirectionText(entry: unknown): string | undefined {
  if (typeof entry === 'string') return readJsonString(entry)
  const record = asJsonRecord(entry)
  return record === undefined ? undefined : readJsonString(record.text)
}

/** 读取方向上的分离原理 id，兼容 `separation_id` 与 `separationId`。 */
function readDirectionSeparationId(entry: unknown): string | undefined {
  const record = asJsonRecord(entry)
  if (record === undefined) return undefined
  return readJsonString(record.separation_id) ?? readJsonString(record.separationId)
}

/**
 * 落格到经典矛盾矩阵：对角格携带分离原理，空值是转录缺口，二者都不给矩阵原理。
 * @param improving - 改善参数编号。
 * @param worsening - 恶化参数编号。
 * @param separations - 随包分离原理全集，仅对角格使用。
 * @returns 落格状态、推荐原理与分离原理（名称均取自随包资产）。
 */
function resolveMatrix(
  improving: number,
  worsening: number,
  separations: readonly TrizSeparationRef[],
): { status: 'recommended' | 'physical' | 'gap'; principles: TrizPrincipleRef[]; separations: TrizSeparationRef[] } {
  if (improving === worsening) {
    return { status: 'physical', principles: [], separations: [...separations] }
  }
  const ids = lookupMatrixCell(improving, worsening)
  if (ids.length === 0) return { status: 'gap', principles: [], separations: [] }
  return {
    status: 'recommended',
    /* v8 ignore next -- the matrix only uses declared principle ids. */
    principles: ids.map(no => ({ number: no, name: principleById(no)?.name ?? '' })),
    separations: [],
  }
}

/**
 * 证据核验：片段去空白后必须能在交底书原文中定位。空片段视为无证据。
 * @param evidence - 模型给出的原文片段。
 * @param sourceText - 交底书原文。
 * @returns 是否通过核验。
 */
function evidenceGrounded(evidence: string, sourceText: string): boolean {
  if (evidence.trim().length === 0) return false
  return verifyQuoteInSource(evidence, sourceText).ok
}

/**
 * 读取并核验矛盾证据；失败时把未采纳项写入 `unmapped` 并返回 undefined。
 * @param record - 模型的矛盾条目。
 * @param statement - 已解析的矛盾表述，供未采纳项使用。
 * @param sourceText - 交底书原文。
 * @param unmapped - 当前未采纳列表。
 * @param dropped - 证据丢弃计数；核验失败时递增。
 * @returns 可定位的原文片段，或 undefined。
 */
function readGroundedEvidence(
  record: Record<string, unknown>,
  statement: string,
  sourceText: string,
  unmapped: TrizUnmappedItem[],
  dropped: { count: number },
): string | undefined {
  const evidence = readJsonString(record.evidence) ?? ''
  if (evidenceGrounded(evidence, sourceText)) return evidence
  unmapped.push({ statement, reason: '证据片段无法在交底书原文中定位，按无依据矛盾丢弃' })
  dropped.count += 1
  return undefined
}

/** 读取缺口维度并去重（保持 TRIZ_GAP_KINDS 的顺序）。 */
function readGapKinds(value: unknown): TrizGapKind[] {
  const raw = readJsonStringArray(value)
  return TRIZ_GAP_KINDS.filter(kind => raw.includes(kind))
}

/**
 * 把模型抽取结果组装成已核验的矛盾分析。
 * @param extraction - 模型输出的原始结果（字段逐项校验）。
 * @param sourceText - 交底书原文，用于证据定位核验。
 * @returns 矛盾、参数缺口、未采纳项与丢弃计数的完整产物。
 */
export function buildTrizAnalysis(
  extraction: TrizExtractionInput,
  sourceText: string,
): TrizContradictionAnalysis {
  const contradictions: TrizContradiction[] = []
  const physicalContradictions: TrizPhysicalContradiction[] = []
  const unmapped: TrizUnmappedItem[] = []
  const separations = allSeparations()
  const separationIds = new Set(separations.map(separation => separation.id))
  const droppedForEvidence = { count: 0 }

  for (const [index, raw] of asJsonArray(extraction.contradictions).entries()) {
    const record = asJsonRecord(raw)
    if (record === undefined) {
      unmapped.push({ statement: `第 ${index + 1} 条矛盾`, reason: '条目不是对象' })
      continue
    }
    const statement = readJsonString(record.statement) ?? `第 ${index + 1} 条矛盾`
    const improving = readParameterNumber(record.improving)
    const worsening = readParameterNumber(record.worsening)
    if (improving === undefined || worsening === undefined) {
      unmapped.push({
        statement,
        reason: `改善／恶化参数不是 ${TRIZ_PARAMETER_MIN}-${TRIZ_PARAMETER_MAX} 的整数编号，无法落格到矛盾矩阵`,
      })
      continue
    }
    const evidence = readGroundedEvidence(record, statement, sourceText, unmapped, droppedForEvidence)
    if (evidence === undefined) continue
    const matrix = resolveMatrix(improving, worsening, separations)
    contradictions.push({
      id: `C${contradictions.length + 1}`,
      improving: parameterRef(improving),
      worsening: parameterRef(worsening),
      statement,
      evidence,
      principles: matrix.principles,
      separations: matrix.separations,
      matrixStatus: matrix.status,
      solutionDirections: readJsonStringArray(record.solution_directions),
    })
  }

  for (const [index, raw] of asJsonArray(extraction.physical_contradictions).entries()) {
    const record = asJsonRecord(raw)
    if (record === undefined) {
      unmapped.push({ statement: `第 ${index + 1} 条物理矛盾`, reason: '条目不是对象' })
      continue
    }
    const statement = readJsonString(record.statement) ?? `第 ${index + 1} 条物理矛盾`
    const parameter = readParameterNumber(record.parameter)
    if (parameter === undefined) {
      unmapped.push({
        statement,
        reason: `参数不是 ${TRIZ_PARAMETER_MIN}-${TRIZ_PARAMETER_MAX} 的整数编号，无法识别物理矛盾`,
      })
      continue
    }
    const demandA = readJsonString(record.demand_a)
    const demandB = readJsonString(record.demand_b)
    if (demandA === undefined || demandB === undefined) {
      unmapped.push({ statement, reason: '两个相反要求缺失或为空，无法识别物理矛盾' })
      continue
    }
    if (demandA === demandB) {
      unmapped.push({ statement, reason: '两个要求必须相反，不能相同' })
      continue
    }
    const evidence = readGroundedEvidence(record, statement, sourceText, unmapped, droppedForEvidence)
    if (evidence === undefined) continue
    const solutionDirections: TrizPhysicalDirection[] = []
    for (const entry of asJsonArray(record.solution_directions)) {
      const text = readDirectionText(entry)
      if (text === undefined) continue
      const rawId = readDirectionSeparationId(entry)
      const separationId = rawId !== undefined && separationIds.has(rawId) ? rawId : undefined
      solutionDirections.push(separationId === undefined ? { text } : { text, separationId })
    }
    physicalContradictions.push({
      id: `P${physicalContradictions.length + 1}`,
      parameter: parameterRef(parameter),
      demands: [demandA, demandB],
      statement,
      evidence,
      separations: [...separations],
      solutionDirections,
    })
  }

  // 缺口按参数编号合并：同一参数被多次点名时取维度并集，保留首条说明。
  const gapByParameter = new Map<number, { missing: TrizGapKind[]; detail: string }>()
  for (const raw of asJsonArray(extraction.parameter_gaps)) {
    const record = asJsonRecord(raw)
    if (record === undefined) continue
    const no = readParameterNumber(record.parameter)
    const missing = readGapKinds(record.missing)
    if (no === undefined || missing.length === 0) {
      unmapped.push({
        statement: `参数缺口条目 ${JSON.stringify(record.parameter ?? record.missing ?? '')}`,
        reason: '参数编号或缺失维度非法，未采纳',
      })
      continue
    }
    const detail = readJsonString(record.detail) ?? ''
    const existing = gapByParameter.get(no)
    if (existing === undefined) {
      gapByParameter.set(no, { missing: [...missing], detail })
      continue
    }
    for (const kind of missing) {
      if (!existing.missing.includes(kind)) existing.missing.push(kind)
    }
    if (existing.detail.length === 0) existing.detail = detail
  }
  const parameterGaps: TrizParameterGap[] = [...gapByParameter.entries()].map(([no, gap]) => ({
    parameter: parameterRef(no),
    missing: TRIZ_GAP_KINDS.filter(kind => gap.missing.includes(kind)),
    detail: gap.detail,
  }))

  for (const raw of asJsonArray(extraction.unmapped)) {
    const record = asJsonRecord(raw)
    if (record === undefined) continue
    const statement = readJsonString(record.statement)
    if (statement === undefined) continue
    unmapped.push({
      statement,
      reason: readJsonString(record.reason) ?? '未映射到 1-39 工程参数',
    })
  }

  return {
    contradictions,
    physicalContradictions,
    parameterGaps,
    unmapped,
    droppedForEvidence: droppedForEvidence.count,
  }
}
