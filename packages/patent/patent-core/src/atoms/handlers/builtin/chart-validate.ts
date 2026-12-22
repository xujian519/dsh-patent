/**
 * claim-chart 的模型输出 Schema、字段形状防御与三关校验。
 *
 * CHART_SCHEMA 约束模型输出的 elements 与 rows；checkChartShape 先把 malformed
 * 输出挡回打回重做路径，再由 element-validator、mapping-machine、pin-cite-validator
 * 按语义三关校验，覆盖判定 fail-closed。目标解析与派生在 chart-targets.ts，
 * 正文预读与切片在 chart-evidence.ts。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/chart-validate
 */

import {
  CHART_ELEMENT_FIELDS,
  CHART_ROW_FIELDS,
  ELEMENT_KINDS,
  MAPPINGS,
  type ChartMode,
  type ChartRow,
  type ClaimElement,
} from '../../../claim-chart/protocol/types.ts'
import { validateClaimTextStructure, validateElements } from '../../../claim-chart/runtime/element-validator.ts'
import { mappingRequiresQuote, validateRowMapping } from '../../../claim-chart/runtime/mapping-machine.ts'
import {
  validatePinCite,
  validatePinCiteFormat,
  verifyQuoteInSource,
  type PinCiteCheckResult,
} from '../../../claim-chart/runtime/pin-cite-validator.ts'
import { type SourcedTarget } from './chart-evidence.ts'

export const CHART_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    elements: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '要素编号，如 1a/1b（数字+小写字母）' },
          claimNo: { type: 'number', description: '权利要求序号' },
          text: { type: 'string', description: '要素原文（必须为权利要求原文的连续子串，逐字引用）' },
          kind: { type: 'string', enum: ELEMENT_KINDS },
        },
        required: ['id', 'claimNo', 'text', 'kind'],
      },
    },
    rows: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          elementId: { type: 'string' },
          targetId: { type: 'string' },
          quote: { type: 'string', description: '目标对象对应内容的逐字引用（未找到时为空串）' },
          pinCite: { type: 'string', description: '位置引用，格式 [D1 段[0032] 图3]；目标未提供正文或正文无 [xxxx] 段号标记时留空串' },
          mapping: { type: 'string', enum: MAPPINGS },
        },
        required: ['elementId', 'targetId', 'quote', 'pinCite', 'mapping'],
      },
    },
  },
  required: ['elements', 'rows'],
} as const

/** 要素对象允许的协议字段（键集合由协议类型约束）。 */
const ELEMENT_FIELDS = new Set<string>(Object.keys(CHART_ELEMENT_FIELDS))

/** 映射行对象允许的协议字段（键集合由协议类型约束）。 */
const ROW_FIELDS = new Set<string>(Object.keys(CHART_ROW_FIELDS))

/**
 * 字段级形状防御：LLM 输出 malformed（缺字段 / 类型错误 / null 项）时返回
 * 错误清单，让非法输出回到打回重做路径，而不是在校验器内 TypeError 崩溃
 * （element-validator 的 stripWhitespace、mapping-machine 的 mapping 访问等）。
 */
function checkChartShape(elements: unknown[], rows: unknown[]): string[] {
  const errors: string[] = []
  elements.forEach((el, i) => {
    if (el === null || typeof el !== 'object' || Array.isArray(el)) {
      errors.push(`要素[${i}] 不是对象`)
      return
    }
    const e = el as Record<string, unknown>
    if (typeof e.id !== 'string') errors.push(`要素[${i}] 缺少 id`)
    if (typeof e.claimNo !== 'number') errors.push(`要素[${i}] 缺少 claimNo`)
    if (typeof e.text !== 'string') errors.push(`要素[${i}] 缺少 text`)
    if (typeof e.kind !== 'string') {
      errors.push(`要素[${i}] 缺少 kind`)
    } else if (!ELEMENT_KINDS.some(kind => kind === e.kind)) {
      errors.push(`要素[${i}] 的 kind 非法: ${JSON.stringify(e.kind)}`)
    }
    if (e.disputedTerm !== undefined && typeof e.disputedTerm !== 'string') {
      errors.push(`要素[${i}] 的 disputedTerm 必须是字符串`)
    }
    for (const key of Object.keys(e)) {
      if (!ELEMENT_FIELDS.has(key)) errors.push(`要素[${i}] 含额外字段 ${key}`)
    }
  })
  rows.forEach((row, i) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      errors.push(`行[${i}] 不是对象`)
      return
    }
    const r = row as Record<string, unknown>
    if (typeof r.elementId !== 'string') errors.push(`行[${i}] 缺少 elementId`)
    if (typeof r.targetId !== 'string') errors.push(`行[${i}] 缺少 targetId`)
    if (typeof r.quote !== 'string') errors.push(`行[${i}] 缺少 quote`)
    if (typeof r.pinCite !== 'string') errors.push(`行[${i}] 缺少 pinCite`)
    if (typeof r.mapping !== 'string') {
      errors.push(`行[${i}] 缺少 mapping`)
    } else if (!MAPPINGS.some(mapping => mapping === r.mapping)) {
      errors.push(`行[${i}] 的 mapping 非法: ${JSON.stringify(r.mapping)}`)
    }
    if (r.note !== undefined && typeof r.note !== 'string') errors.push(`行[${i}] 的 note 必须是字符串`)
    for (const key of Object.keys(r)) {
      if (!ROW_FIELDS.has(key)) errors.push(`行[${i}] 含额外字段 ${key}`)
    }
  })
  return errors
}

/**
 * 三关校验：返回错误列表（空 = 全部通过）。正文由 execute 预读一次并在重做
 * attempt 间复用（见 chart-evidence.ts 的 readTargetSources）；不可读或超限在进入本函数前就已中止。
 *
 * 覆盖判定 fail-closed：计入覆盖的行必须带非空 quote，且目标须有可核对正文；没有
 * 正文的目标除 not-found / needs-evidence 外一律打回。quote 与 pin-cite 按提示词
 * 实际给出的片段核对，截断后的部分视为未核对（与提示词的承诺一致）。
 * @param elements - 模型拆出的权利要求要素。
 * @param rows - 模型给出的逐要素映射行。
 * @param sources - 目标及其全文正文（用于建立目标表）。
 * @param evidenceById - 目标 id 到提示词片段（截断后正文）的映射。
 * @param mode - 图表场景模式。
 * @param claim - 权利要求原文。
 * @returns 校验错误列表；空数组表示通过。
 */
export function validateChart(
  elements: ClaimElement[],
  rows: ChartRow[],
  sources: readonly SourcedTarget[],
  evidenceById: ReadonlyMap<string, string>,
  mode: ChartMode,
  claim: string,
): string[] {
  const errors: string[] = []
  errors.push(...checkChartShape(elements, rows))
  if (errors.length > 0) return errors // 形状非法：跳过语义校验（避免二次崩溃），回到打回重做
  const elResult = validateElements(elements, claim)
  if (!elResult.ok) errors.push(...elResult.errors)
  const elementById = new Map(elements.map(el => [el.id, el]))
  const targetById = new Map(sources.map(entry => [entry.target.id, entry]))
  // 目标存在性仅在有目标对象时核验（"只拆要素"模式 targets 为空，无目标可对照，放行）。
  const targetsProvided = sources.length > 0
  if (!targetsProvided && rows.length > 0) {
    // 元素模式：schema 强制 rows 数组但无目标可映射，LLM 产出的 targetId 无对应目标
    // （幻影引用）不得进入 chart 与 gap 推导，打回重做（prompt 已要求输出空数组）。
    errors.push('无目标对象（chart_targets 为空）时不得产出映射行，rows 必须为空数组')
  }
  const seenCells = new Set<string>()
  for (const row of rows) {
    // 引用完整性：LLM 幻觉出的未知 elementId/targetId 不得静默进入渲染与 gap
    // 推导（归入打回重做路径）。
    if (!elementById.has(row.elementId)) {
      errors.push(`行 [${row.elementId}→${row.targetId}] 引用了不存在的要素 ${row.elementId}`)
    }
    if (targetsProvided && !targetById.has(row.targetId)) {
      errors.push(`行 [${row.elementId}→${row.targetId}] 引用了不存在的目标 ${row.targetId}`)
    }
    // 同一要素对同一目标只能有一行：两行（如 literal 与 not-found）会让缺口与全覆盖同时成立。
    const cell = `${row.elementId}→${row.targetId}`
    if (seenCells.has(cell)) {
      errors.push(`行 [${cell}] 对同一要素与目标重复出现，请按要素与目标各保留一行`)
    }
    seenCells.add(cell)
    // pin-cite 格式校验无条件执行（纯函数，不依赖源文；防幻觉引用最便宜的防线，
    // 多数用户不传 source_path，段号/quote 校验仅在源文可读时追加）。
    // 空 pinCite（trim 后为空）放行：与 quote 空串语义对齐，代表"未提供位置定位"。
    const pinFormat: PinCiteCheckResult =
      row.pinCite.trim().length > 0 ? validatePinCiteFormat(row.pinCite) : { ok: true }
    if (!pinFormat.ok) errors.push(`行 [${row.elementId}→${row.targetId}] ${pinFormat.reason}`)
    const target = targetById.get(row.targetId)
    // 未知目标已在上方按引用完整性归因；这里跳过映射与证据校验，避免同一根因再报"缺正文"。
    if (target === undefined) continue
    errors.push(...validateRowMapping(row, target.target, mode))
    const fragment = evidenceById.get(row.targetId)
    if (fragment === undefined) {
      // 没有正文时 quote 无法核对：除 not-found / needs-evidence 外一律打回
      // （construction-dependent / doe / partial 同样会进入确定性结论）。
      if (row.mapping !== 'not-found' && row.mapping !== 'needs-evidence') {
        errors.push(
          `行 [${row.elementId}→${row.targetId}] 的目标 ${row.targetId} 未提供可核对正文（source_path 或 text），`
          + `mapping "${row.mapping}" 只能取 not-found 或 needs-evidence`,
        )
      }
      continue
    }
    if (mappingRequiresQuote(row.mapping) && row.quote.trim().length === 0) {
      errors.push(`行 [${row.elementId}→${row.targetId}] 的 mapping "${row.mapping}" 计入覆盖，必须提供非空 quote（目标正文的逐字引用）`)
    }
    if (row.pinCite.trim().length > 0) {
      const pin = validatePinCite(row.pinCite, fragment)
      if (!pin.ok) errors.push(`行 [${row.elementId}→${row.targetId}] ${pin.reason}`)
    }
    if (row.quote.trim().length > 0) {
      const quote = verifyQuoteInSource(row.quote, fragment)
      if (!quote.ok) errors.push(`行 [${row.elementId}→${row.targetId}] ${quote.reason}`)
    }
  }
  return errors
}

/**
 * 校验权利要求原文能否进入图表生成。
 *
 * 空文本与编号结构错误（重复、跳号、首号非 1）都是输入质量问题，让 LLM 重试
 * 无法修复，因此在进入模型循环前直接降级。
 * @param claim - 权利要求原文。
 * @returns 降级原因；可以继续时返回 undefined。
 */
export function claimInputFailure(claim: string): string | undefined {
  if (claim.trim().length === 0) return '权利要求为空'
  const errors = validateClaimTextStructure(claim)
  if (errors.length === 0) return undefined
  return `权利要求编号结构非法: ${errors.join('；')}`
}
