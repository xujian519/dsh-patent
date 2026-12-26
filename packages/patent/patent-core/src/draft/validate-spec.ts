/**
 * claims-spec 申请文件草案校验：meta、权项、摘要、附图声明与说明书章节的窄化与违规聚合。
 *
 * 入口 {@link validateSpecDraft}；公共读取原语与错误类在 validate-shared.ts，
 * 文书模板草案校验在 validate-template.ts。
 */

import type { PatentType } from '../claim-draft/index.ts'
import type { FigureContentIdentity, FigureContentKind, FigureSourceKind } from '../figure/pdir.ts'
import { asJsonRecord } from '../llm-json.ts'
import { findRawMarkup } from './raw-markup.ts'
import {
  SPEC_PART_HEADINGS,
  SPEC_PART_ORDER,
  type DraftBlock,
  type SpecDraft,
  type SpecDraftMeta,
  type SpecPartId,
} from './types.ts'
import {
  DraftValidationError,
  available,
  readArray,
  readRequiredString,
  readStringList,
  readStringListWith,
  reportUnknownKeys,
  requireNonEmptyString,
  validateBlocks,
} from './validate-shared.ts'

/** claims-spec 草案的顶层可用键。 */
const SPEC_DRAFT_KEYS = [
  'meta', 'claims', 'abstract', 'figureFiles', 'abstractFigure', 'patentType', 'figureContents', 'sections',
] as const

/** 单图内容类别词表；与 core 的 `FigureContentKind` 一致。 */
const FIGURE_CONTENT_KINDS: readonly FigureContentKind[] = [
  'structure', 'circuit', 'effect', 'process', 'schematic', 'appearance', 'unknown',
]

/** 单图来源类别词表；位图容器与照片分开。 */
const FIGURE_SOURCE_KINDS: readonly FigureSourceKind[] = [
  'cad-model', 'vector', 'line-art', 'raster-container', 'photo', 'unknown',
]

/** figureContents 条目的可用键。 */
const FIGURE_CONTENT_KEYS = ['content', 'source', 'purpose', 'photoExceptionConfirmed'] as const

/** meta 的必填键。 */
const META_KEYS = ['caseNumber', 'title', 'applicant', 'inventor', 'agent', 'date'] as const

/** 权利要求自带项号的行首形态：`1.`、`3、`、`12．`。 */
const CLAIM_NUMBER_PREFIX = /^\s*\d+\s*[.、．]/

/** 摘要附图号的合法形态：十进制正整数，无前导零（与图号渲染逐字一致）。 */
const ABSTRACT_FIGURE_NUMBER = /^[1-9]\d*$/

/** 附图说明列表项禁止的行首形态：`图1为`、`图 2是`、`附图3：`。 */
const DRAWING_ITEM_FIGURE_PREFIX = /^\s*(?:图|附图)\s*(?:\d+|[一二三四五六七八九十百]+)/

/** 附图说明列表项禁止的句末标点：`。`、`；`、`;`。 */
const DRAWING_ITEM_TERMINAL_PUNCTUATION = /[。；;]\s*$/

function validateMeta(value: unknown, violations: string[]): SpecDraftMeta | undefined {
  if (value === undefined) {
    violations.push(`meta 缺失（可用项：${available(META_KEYS)}）`)
    return undefined
  }
  const record = asJsonRecord(value)
  if (record === undefined) {
    violations.push('meta 必须是对象')
    return undefined
  }
  let valid = !reportUnknownKeys(record, META_KEYS, 'meta', violations)
  const meta: SpecDraftMeta = { caseNumber: '', title: '', applicant: '', inventor: '', agent: '', date: '' }
  for (const key of META_KEYS) {
    const text = readRequiredString(record, key, 'meta', violations)
    if (text === undefined) {
      valid = false
    } else {
      meta[key] = text
    }
  }
  return valid ? meta : undefined
}

function validateSpecSections(value: unknown, violations: string[]): Record<SpecPartId, DraftBlock[]> | undefined {
  if (value === undefined) {
    violations.push('sections 缺失')
    return undefined
  }
  const record = asJsonRecord(value)
  if (record === undefined) {
    violations.push('sections 必须是对象')
    return undefined
  }
  let valid = !reportUnknownKeys(record, SPEC_PART_ORDER, 'sections', violations)
  const sections: Partial<Record<SpecPartId, DraftBlock[]>> = {}
  for (const partId of SPEC_PART_ORDER) {
    const heading = SPEC_PART_HEADINGS[partId]
    if (!Object.hasOwn(record, partId)) {
      violations.push(`sections.${partId} 缺失（${heading}）`)
      valid = false
      continue
    }
    // 无附图发明可以没有附图说明：该部分允许空数组，其余四部分仍须有内容。
    const blocks = validateBlocks(record[partId], `sections.${partId}`, violations, partId === 'drawingDescriptions')
    if (blocks === undefined) {
      valid = false
      continue
    }
    if (partId !== 'embodiment') {
      blocks.forEach((block, index) => {
        if (block.kind === 'table') {
          violations.push(`sections.${partId}[${index}] 表格仅允许出现在具体实施方式（embodiment）`)
          valid = false
        }
      })
    }
    if (partId === 'drawingDescriptions' && reportDrawingDescriptionItems(blocks, `sections.${partId}`, violations)) {
      valid = false
    }
    sections[partId] = blocks
  }
  return valid ? sections as Record<SpecPartId, DraftBlock[]> : undefined
}

/**
 * 拒绝原始 LaTeX/Markdown/HTML 标记：两条成文通道都按纯文本落版，标记会原样写入正文。
 * @param text - 待检查的正文文本。
 * @param path - 违规消息中的位置路径。
 * @param violations - 违规收集器。
 */
function reportRawMarkup(text: string, path: string, violations: string[]): void {
  const finding = findRawMarkup(text)
  if (finding === undefined) return
  violations.push(`${path} 含原始标记（${finding.reason}，命中 ${JSON.stringify(finding.excerpt)}）：${finding.suggestion}`)
}

function reportSectionRawMarkup(sections: Record<SpecPartId, DraftBlock[]>, violations: string[]): void {
  for (const partId of SPEC_PART_ORDER) {
    sections[partId].forEach((block, blockIndex) => {
      const path = `sections.${partId}[${blockIndex}]`
      if (block.kind === 'paragraph') {
        reportRawMarkup(block.text, `${path}.text`, violations)
      } else if (block.kind === 'list') {
        block.items.forEach((item, itemIndex) => {
          reportRawMarkup(item, `${path}.items[${itemIndex}]`, violations)
        })
      } else {
        reportRawMarkup(block.name, `${path}.name`, violations)
        block.header.forEach((cell, cellIndex) => {
          reportRawMarkup(cell, `${path}.header[${cellIndex}]`, violations)
        })
        block.rows.forEach((row, rowIndex) => {
          row.forEach((cell, cellIndex) => {
            reportRawMarkup(cell, `${path}.rows[${rowIndex}][${cellIndex}]`, violations)
          })
        })
      }
    })
  }
}

/**
 * 附图说明的列表项只承载描述文字：图号（「图N为」）与句末标点由渲染器生成。
 * 列表项自带其中任何一项都会在成文时重复，因此在校验边界直接拒绝。
 * @param blocks - 附图说明部分的块序列。
 * @param path - 违规消息中的位置前缀。
 * @param violations - 违规收集器。
 * @returns 是否发现违规。
 */
function reportDrawingDescriptionItems(blocks: readonly DraftBlock[], path: string, violations: string[]): boolean {
  let found = false
  blocks.forEach((block, blockIndex) => {
    if (block.kind !== 'list') return
    block.items.forEach((item, itemIndex) => {
      const authored: string[] = []
      if (DRAWING_ITEM_FIGURE_PREFIX.test(item)) authored.push('图号')
      if (DRAWING_ITEM_TERMINAL_PUNCTUATION.test(item)) authored.push('句末标点')
      if (authored.length === 0) return
      found = true
      violations.push(
        `${path}[${blockIndex}].items[${itemIndex}] 自带${authored.join('和')}：请只写图名与描述文字，图号（「图N为」）与句末标点由渲染器生成`,
      )
    })
  })
  return found
}

/**
 * 校验 claims-spec 申请文件草案。
 * @param input - 模型提交的工具参数（unknown，tool JSON 边界）。
 * @returns 按已校验分量组装的 {@link SpecDraft}。
 * @throws {DraftValidationError} 存在任何违规时抛出，聚合全部违规。
 */
export function validateSpecDraft(input: unknown): SpecDraft {
  const violations: string[] = []
  const root = asJsonRecord(input)
  if (root === undefined) {
    throw new DraftValidationError([`草案必须是对象（可用项：${available(SPEC_DRAFT_KEYS)}）`])
  }
  reportUnknownKeys(root, SPEC_DRAFT_KEYS, '', violations)

  const meta = validateMeta(root.meta, violations)
  if (meta !== undefined) reportRawMarkup(meta.title, 'meta.title', violations)
  const claims = readStringList(root.claims, 'claims', violations)
  if (claims !== undefined) {
    claims.forEach((claim, index) => {
      if (CLAIM_NUMBER_PREFIX.test(claim)) {
        violations.push(`claims[${index}] 自带项号（${JSON.stringify(claim.slice(0, 12))}…）：请去掉项号，由渲染器自动编号`)
      }
      reportRawMarkup(claim, `claims[${index}]`, violations)
    })
  }
  const abstractParagraphs = readStringList(root.abstract, 'abstract', violations, '至少一段')
  abstractParagraphs?.forEach((paragraph, index) => {
    reportRawMarkup(paragraph, `abstract[${index}]`, violations)
  })
  // 无附图发明的 figureFiles 可以是空数组；逐项仍要求非空。空数组策略必须在这里
  // 显式跳过：readStringList 的 emptyMessage 传 undefined 会触发默认值「至少一项」。
  const figureFiles = readStringListWith('figureFiles', violations, readArray(root.figureFiles, 'figureFiles', violations))
  const abstractFigure = root.abstractFigure === undefined
    ? undefined
    : requireNonEmptyString(root.abstractFigure, 'abstractFigure', violations)
  const patentType = readPatentType(root.patentType, violations)
  const figureContents = validateFigureContents(root.figureContents, figureFiles, violations)
  if (abstractFigure !== undefined && figureFiles !== undefined && !inFigureNumberRange(abstractFigure, figureFiles.length)) {
    violations.push(
      `abstractFigure ${JSON.stringify(abstractFigure)} 不是有效附图号（须为 1..${figureFiles.length} 的整数，figureFiles 共 ${figureFiles.length} 项）`,
    )
  }
  const sections = validateSpecSections(root.sections, violations)
  if (sections !== undefined) reportSectionRawMarkup(sections, violations)
  if (figureFiles !== undefined && sections !== undefined) {
    const entries = figureEntryCount(sections.drawingDescriptions)
    if (entries !== figureFiles.length) {
      violations.push(
        `附图说明条目数与 figureFiles 项数不一致：附图说明 ${entries} 条，figureFiles ${figureFiles.length} 项（每幅附图恰一条列表项，渲染为「图N为……」；列表项只写图名与描述文字，不含图号与句末标点）`,
      )
    }
  }

  if (violations.length > 0) throw new DraftValidationError(violations)
  return {
    meta: meta as SpecDraftMeta,
    claims: claims as string[],
    abstract: abstractParagraphs as string[],
    figureFiles: figureFiles as string[],
    ...(abstractFigure !== undefined ? { abstractFigure } : {}),
    ...(patentType !== undefined ? { patentType } : {}),
    ...(figureContents !== undefined ? { figureContents } : {}),
    sections: sections as Record<SpecPartId, DraftBlock[]>,
  }
}

/**
 * 读取可选的逐图内容、来源与用途声明；条数必须与 figureFiles 一致。
 * @param value - 草案里的 `figureContents` 原值。
 * @param figureFiles - 已读取的附图路径列表。
 * @param violations - 违规收集器。
 * @returns 已校验声明；缺省或存在违规时 undefined。
 */
function validateFigureContents(
  value: unknown,
  figureFiles: readonly string[] | undefined,
  violations: string[],
): readonly FigureContentIdentity[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    violations.push('figureContents 必须是数组')
    return undefined
  }
  let valid = true
  if (figureFiles !== undefined && value.length !== figureFiles.length) {
    violations.push(
      `figureContents 有 ${String(value.length)} 项，figureFiles 有 ${String(figureFiles.length)} 项：两数组长度必须一致`,
    )
    valid = false
  }
  const entries: FigureContentIdentity[] = []
  for (const [index, entry] of value.entries()) {
    const path = `figureContents[${index}]`
    const record = asJsonRecord(entry)
    if (record === undefined) {
      violations.push(`${path} 必须是对象`)
      valid = false
      continue
    }
    if (reportUnknownKeys(record, FIGURE_CONTENT_KEYS, path, violations)) valid = false
    const content = record.content
    const source = record.source
    const purpose = requireNonEmptyString(record.purpose, `${path}.purpose`, violations)
    if (typeof content !== 'string' || !FIGURE_CONTENT_KINDS.includes(content as FigureContentKind)) {
      violations.push(`${path}.content 必须是已登记内容类别：${JSON.stringify(content)}`)
      valid = false
    }
    if (typeof source !== 'string' || !FIGURE_SOURCE_KINDS.includes(source as FigureSourceKind)) {
      violations.push(`${path}.source 必须是已登记来源类别：${JSON.stringify(source)}`)
      valid = false
    }
    const confirmed = record.photoExceptionConfirmed
    if (confirmed !== undefined && typeof confirmed !== 'boolean') {
      violations.push(`${path}.photoExceptionConfirmed 必须是布尔值`)
      valid = false
    }
    if (purpose !== undefined && typeof content === 'string' && typeof source === 'string') {
      entries.push({
        content: content as FigureContentKind,
        source: source as FigureSourceKind,
        purpose,
        ...(confirmed === true ? { photoExceptionConfirmed: true } : {}),
      })
    } else {
      valid = false
    }
  }
  return valid ? entries : undefined
}

/**
 * 读取可选的专利类型；缺省不判定实用新型的照片/位图禁令。
 * @param value - 草案里的 `patentType` 原值。
 * @param violations - 违规收集器。
 * @returns 合法类型；缺省或非法时为 undefined。
 */
function readPatentType(value: unknown, violations: string[]): PatentType | undefined {
  if (value === undefined) return undefined
  if (value === 'invention' || value === 'utility_model') return value
  violations.push(`patentType 必须是 invention 或 utility_model：收到 ${JSON.stringify(value)}`)
  return undefined
}

/** 附图说明部分的附图条目数：列表块项数之和（每项渲染成一条「图N为……」）。 */
function figureEntryCount(blocks: readonly DraftBlock[]): number {
  return blocks.reduce((total, block) => total + (block.kind === 'list' ? block.items.length : 0), 0)
}

/** 摘要附图号是否落在 1..count：十进制正整数、无前导零（与「图 N」的渲染逐字一致）。 */
function inFigureNumberRange(value: string, count: number): boolean {
  if (!ABSTRACT_FIGURE_NUMBER.test(value)) return false
  const number = Number(value)
  return number >= 1 && number <= count
}
