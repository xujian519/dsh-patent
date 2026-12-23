/**
 * 文书模板草案校验：字段槽位、数据行、正文块配额与无效理由槽位的窄化与违规聚合。
 *
 * 入口 {@link validateTemplateDraft}；公共读取原语与错误类在 validate-shared.ts，
 * claims-spec 申请文件草案校验在 validate-spec.ts。
 */

import { asJsonRecord } from '../llm-json.ts'
import type {
  DraftBlock,
  DraftGroundItem,
  TemplateBlocksSlot,
  TemplateChoiceOption,
  TemplateDraft,
  TemplateDraftSchema,
  TemplateRowsSlot,
} from './types.ts'
import {
  DraftValidationError,
  available,
  readArray,
  readRequiredString,
  readStringList,
  reportUnknownKeys,
  requireNonEmptyString,
  validateBlocks,
} from './validate-shared.ts'

/** 模板草案的顶层可用键。 */
const TEMPLATE_DRAFT_KEYS = ['fields', 'sections'] as const

/** 列出选项集合：`id（label）` 逐项。 */
function availableOptions(options: readonly TemplateChoiceOption[]): string {
  return available(options.map(option => `${option.id}（${option.label}）`))
}

/** 校验 choice 槽位值；单选接受字符串，多选接受字符串数组（字符串视同单项）。 */
function validateChoiceValue(
  value: unknown,
  path: string,
  slot: { options?: readonly TemplateChoiceOption[]; multiple?: boolean },
  violations: string[],
): string | string[] | undefined {
  const raw: unknown[] = Array.isArray(value) ? value : [value]
  if (Array.isArray(value) && slot.multiple !== true) {
    violations.push(`${path} 是单选槽位，不接受数组（可选项：${slot.options === undefined ? '未声明' : availableOptions(slot.options)}）`)
    return undefined
  }
  if (raw.length === 0) {
    violations.push(`${path} 至少选择一项`)
    return undefined
  }
  const selected: string[] = []
  let valid = true
  for (const [index, item] of raw.entries()) {
    const text = requireNonEmptyString(item, `${path}[${index}]`, violations)
    if (text === undefined) {
      valid = false
      continue
    }
    if (slot.options !== undefined && !slot.options.some(option => option.id === text)) {
      violations.push(`${path} 未知选项 ${JSON.stringify(text)}（可选项：${availableOptions(slot.options)}）`)
      valid = false
      continue
    }
    selected.push(text)
  }
  if (!valid) return undefined
  return slot.multiple === true ? selected : selected[0]
}

/**
 * 校验文本/选项槽位映射；返回窄化后的映射。
 * text 槽值为非空字符串；choice 槽值为选中项 id（多选为 id 数组），未知选项报错并列出可选项。
 */
function validateTemplateFields(
  value: unknown,
  schema: TemplateDraftSchema | undefined,
  violations: string[],
): TemplateDraft['fields'] | undefined {
  if (value === undefined) {
    if (schema?.fields !== undefined) {
      for (const [id, slot] of Object.entries(schema.fields)) {
        if (slot.required === true) violations.push(`fields.${id} 缺失`)
      }
    }
    return undefined
  }
  const record = asJsonRecord(value)
  if (record === undefined) {
    violations.push('fields 必须是对象')
    return undefined
  }
  let valid = true
  const fields: Record<string, string | string[]> = {}
  for (const [id, fieldValue] of Object.entries(record)) {
    const slot = schema?.fields?.[id]
    if (schema !== undefined && slot === undefined) {
      violations.push(`fields.${id} 未知槽位（可用项：${available(Object.keys(schema.fields ?? {}))}）`)
      valid = false
      continue
    }
    if (slot?.kind === 'choice') {
      const selected = validateChoiceValue(fieldValue, `fields.${id}`, slot, violations)
      if (selected === undefined) {
        valid = false
      } else {
        fields[id] = selected
      }
    } else {
      const text = requireNonEmptyString(fieldValue, `fields.${id}`, violations)
      if (text === undefined) {
        valid = false
      } else {
        fields[id] = text
      }
    }
  }
  if (schema?.fields !== undefined) {
    for (const [id, slot] of Object.entries(schema.fields)) {
      if (slot.required === true && !Object.hasOwn(fields, id)) {
        violations.push(`fields.${id} 缺失`)
        valid = false
      }
    }
  }
  return valid ? fields : undefined
}

/**
 * 校验数据行槽位值：非空行数组，每行非空且单元格非空字符串，各行等宽且宽度等于 columns。
 * @param value - 待校验的行数组（unknown）。
 * @param path - 违规消息中的位置前缀。
 * @param columns - 注册表声明的列数。
 * @param violations - 违规收集器。
 * @returns 窄化后的行数组；存在违规返回 undefined。
 */
function validateRows(value: unknown, path: string, columns: number | undefined, violations: string[]): string[][] | undefined {
  const array = readArray(value, path, violations, '至少一行')
  if (array === undefined) return undefined
  const rows: string[][] = []
  let width: number | undefined
  let valid = true
  array.forEach((item, index) => {
    const row = readStringList(item, `${path}[${index}]`, violations, '至少一列')
    if (row === undefined) {
      valid = false
      return
    }
    if (width === undefined) {
      width = row.length
    } else if (row.length !== width) {
      violations.push(`${path}[${index}] 列数 ${row.length} 与首行列数 ${width} 不一致`)
      valid = false
      return
    }
    rows.push(row)
  })
  if (columns !== undefined && width !== undefined && width !== columns) {
    violations.push(`${path} 列数 ${width} 与模板列数 ${columns} 不一致`)
    valid = false
  }
  return valid ? rows : undefined
}

/** 块序列的计量：只覆盖段落与列表（表格块不在正文槽位，见 {@link validateTemplateBlocks}）。 */
interface BlockMeasure {
  /** 可见字符数。 */
  chars: number
  /** 列表项数。 */
  items: number
}

/**
 * 槽位可见字符数：去掉全部空白后按码点计数。
 *
 * 与篇幅预算的口径一致（模型按字数自控、校验按字数兜底），按码点而非 UTF-16 码元，
 * 避免一个生僻字被计成两个字。只量槽位值本身——模板结构已排除表格与权利要求全文，
 * 与 `quality/slop-engine.ts` 导出的 `visibleChars`（对整篇文本主动剔除载体块）用途不同。
 * @param text - 待计数的文本。
 * @returns 可见字符数。
 */
function slotVisibleChars(text: string): number {
  return Array.from(text.replace(/\s+/gu, '')).length
}

/**
 * 校验 blocks 章节槽位值；模板草案不支持表格块（表格仅 claims-spec 支持）。
 *
 * 同时给出该槽位的计量，供 {@link checkBlocksQuota} 判配额——计量与结构校验同一遍完成，
 * 避免为算字数再走一遍块数组。
 * @param value - 槽位值。
 * @param path - 违规消息中的位置前缀。
 * @param violations - 违规收集器。
 * @returns 窄化后的块数组与计量；存在违规返回 undefined。
 */
function validateTemplateBlocks(
  value: unknown,
  path: string,
  violations: string[],
): (BlockMeasure & { blocks: DraftBlock[] }) | undefined {
  const blocks = validateBlocks(value, path, violations)
  if (blocks === undefined) return undefined
  let valid = true
  let chars = 0
  let items = 0
  for (const [index, block] of blocks.entries()) {
    if (block.kind === 'table') {
      violations.push(`${path}[${index}] 表格块仅 claims-spec 支持：表单模板用 rows 数据行槽位`)
      valid = false
      continue
    }
    if (block.kind === 'paragraph') {
      chars += slotVisibleChars(block.text)
      continue
    }
    chars += block.items.reduce((sum, item) => sum + slotVisibleChars(item), 0)
    items += block.items.length
  }
  return valid ? { blocks, chars, items } : undefined
}

/**
 * 校验正文槽位的字符与条目配额；超限的违规文案带槽位 id、实测值、上限与需删减量。
 * @param id - 槽位 id。
 * @param slot - 槽位声明（只读取 `maxChars` / `maxItems`）。
 * @param measure - 该槽位的计量。
 * @param violations - 违规收集器。
 * @returns 是否在配额内。
 */
function checkBlocksQuota(id: string, slot: TemplateBlocksSlot, measure: BlockMeasure, violations: string[]): boolean {
  let within = true
  if (slot.maxChars !== undefined && measure.chars > slot.maxChars) {
    violations.push(
      `sections.${id} 正文 ${measure.chars} 字超出配额（上限 ${slot.maxChars} 字）：请删减 ${measure.chars - slot.maxChars} 字以上`,
    )
    within = false
  }
  if (slot.maxItems !== undefined && measure.items > slot.maxItems) {
    violations.push(
      `sections.${id} 列表 ${measure.items} 项超出配额（上限 ${slot.maxItems} 项）：请合并或删除 ${measure.items - slot.maxItems} 项以上`,
    )
    within = false
  }
  return within
}

/**
 * 校验数据行槽位的行数配额。
 * @param id - 槽位 id。
 * @param slot - 槽位声明（只读取 `maxRows`）。
 * @param rows - 已校验的数据行。
 * @param violations - 违规收集器。
 * @returns 是否在配额内。
 */
function checkRowsQuota(id: string, slot: TemplateRowsSlot, rows: readonly string[][], violations: string[]): boolean {
  if (slot.maxRows === undefined || rows.length <= slot.maxRows) return true
  violations.push(
    `sections.${id} 数据行 ${rows.length} 行超出配额（上限 ${slot.maxRows} 行）：请合并或删除 ${rows.length - slot.maxRows} 行以上`,
  )
  return false
}

/**
 * 校验无效理由节槽位值：每项须有法条、理由名、≥1 个权项号与三段非空正文。
 *
 * 三段正文（事实认定 / 证据分析 / 法条适用与结论）必须分栏提交而不是一整段，因为渲染器按
 * 四段式生成小标题；合成一段会让"事实与评价分离"这条纪律在成品里看不出来。
 * @param value - 槽位值。
 * @param path - 违规消息里的路径。
 * @param violations - 违规收集器。
 * @returns 窄化后的理由项数组；存在违规返回 undefined。
 */
function validateGrounds(value: unknown, path: string, violations: string[]): DraftGroundItem[] | undefined {
  const array = readArray(value, path, violations, '至少一项')
  if (array === undefined) return undefined
  const before = violations.length
  const items: DraftGroundItem[] = []
  array.forEach((item, index) => {
    const record = asJsonRecord(item)
    if (record === undefined) {
      violations.push(`${path}[${index}] 必须是对象`)
      return
    }
    const prefix = `${path}[${index}]`
    const article = readRequiredString(record, 'article', prefix, violations)
    const ground = readRequiredString(record, 'ground', prefix, violations)
    const facts = readRequiredString(record, 'facts', prefix, violations)
    const evidence = readRequiredString(record, 'evidence', prefix, violations)
    const conclusion = readRequiredString(record, 'conclusion', prefix, violations)
    const claimNos = readPositiveIntegerList(record.claimNos, `${prefix}.claimNos`, violations)
    if (
      article === undefined || ground === undefined || facts === undefined
      || evidence === undefined || conclusion === undefined || claimNos === undefined
    ) {
      return
    }
    items.push({ article, ground, claimNos, facts, evidence, conclusion })
  })
  return violations.length === before ? items : undefined
}

/**
 * 校验权利要求序号列表：≥1 项，各项为 ≥1 的整数，去重后升序。
 */
function readPositiveIntegerList(value: unknown, path: string, violations: string[]): number[] | undefined {
  const array = readArray(value, path, violations, '至少一个权利要求序号')
  if (array === undefined) return undefined
  const before = violations.length
  const numbers = new Set<number>()
  array.forEach((item, index) => {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 1) {
      violations.push(`${path}[${index}] 必须是 ≥1 的整数（权利要求序号）`)
      return
    }
    numbers.add(item)
  })
  return violations.length === before ? [...numbers].sort((a, b) => a - b) : undefined
}

function validateTemplateSections(
  value: unknown,
  schema: TemplateDraftSchema | undefined,
  violations: string[],
): TemplateDraft['sections'] | undefined {
  const array = readArray(value, 'sections', violations)
  if (array === undefined) return undefined
  const sections: TemplateDraft['sections'] = []
  const seen = new Set<string>()
  let valid = true
  array.forEach((item, index) => {
    const record = asJsonRecord(item)
    if (record === undefined) {
      violations.push(`sections[${index}] 必须是对象`)
      valid = false
      return
    }
    const id = readRequiredString(record, 'id', `sections[${index}]`, violations)
    if (id !== undefined) {
      if (seen.has(id)) {
        violations.push(`sections[${index}] 重复槽位 ${JSON.stringify(id)}（可用项：${available([...new Set([...seen, ...Object.keys(schema?.sections ?? {})])])}）`)
        valid = false
      } else {
        seen.add(id)
      }
      if (schema?.sections !== undefined && !Object.hasOwn(schema.sections, id)) {
        violations.push(`sections.${id} 未知槽位（可用项：${available(Object.keys(schema.sections))}）`)
        valid = false
      }
    }
    const slot = id === undefined ? undefined : schema?.sections?.[id]
    if (slot?.kind === 'grounds') {
      if (record.blocks !== undefined || record.rows !== undefined) {
        violations.push(`sections.${id} 是无效理由槽位，不接受 blocks / rows`)
        valid = false
      }
      const grounds = validateGrounds(record.grounds, `sections.${index}.grounds`, violations)
      if (id === undefined || grounds === undefined) {
        valid = false
      } else {
        sections.push({ id, grounds })
      }
      return
    }
    if (slot?.kind === 'rows') {
      if (record.blocks !== undefined) {
        violations.push(`sections.${id} 是数据行槽位，不接受 blocks`)
        valid = false
      }
      if (record.grounds !== undefined) {
        violations.push(`sections.${id} 是数据行槽位，不接受 grounds`)
        valid = false
      }
      const rows = validateRows(record.rows, `sections.${index}.rows`, slot.columns, violations)
      if (id === undefined || rows === undefined) {
        valid = false
      } else {
        if (!checkRowsQuota(id, slot, rows, violations)) valid = false
        sections.push({ id, rows })
      }
      return
    }
    if (record.rows !== undefined) {
      violations.push(`sections.${id} 是正文槽位，不接受 rows（数据行请用 rows 类槽位）`)
      valid = false
      return
    }
    if (record.grounds !== undefined) {
      violations.push(`sections.${id} 是正文槽位，不接受 grounds（理由请用 grounds 类槽位）`)
      valid = false
      return
    }
    const measured = validateTemplateBlocks(record.blocks, `sections[${index}].blocks`, violations)
    if (id === undefined || measured === undefined) {
      valid = false
    } else {
      if (slot !== undefined && !checkBlocksQuota(id, slot, measured, violations)) valid = false
      sections.push({ id, blocks: measured.blocks })
    }
  })
  if (schema?.sections !== undefined) {
    for (const [id, slot] of Object.entries(schema.sections)) {
      if (slot.required === true && !seen.has(id)) {
        violations.push(`sections.${id} 缺失`)
        valid = false
      }
    }
  }
  return valid ? sections : undefined
}

/**
 * 校验文书模板草案；提供 schema 时按槽位集合校验未知键与必填槽位。
 * @param input - 模型提交的工具参数（unknown，tool JSON 边界）。
 * @param schema - 槽位 schema（来自 patent-document 注册表）；缺省时只做结构校验。
 * @returns 按已校验分量组装的 {@link TemplateDraft}。
 * @throws {DraftValidationError} 存在任何违规时抛出，聚合全部违规。
 */
export function validateTemplateDraft(input: unknown, schema?: TemplateDraftSchema): TemplateDraft {
  const violations: string[] = []
  const root = asJsonRecord(input)
  if (root === undefined) {
    throw new DraftValidationError([`草案必须是对象（可用项：${available(TEMPLATE_DRAFT_KEYS)}）`])
  }
  reportUnknownKeys(root, TEMPLATE_DRAFT_KEYS, '', violations)
  const fields = validateTemplateFields(root.fields, schema, violations)
  const sections = validateTemplateSections(root.sections, schema, violations)
  if (violations.length > 0) throw new DraftValidationError(violations)
  return {
    ...(fields !== undefined ? { fields } : {}),
    sections: sections as TemplateDraft['sections'],
  }
}
