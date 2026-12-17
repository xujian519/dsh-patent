/**
 * 申请文件提交前审核的版本化草案投影。
 *
 * `draftDigest` 覆盖实际参与审核的草案文本、结构化附图输入与图证据引用；
 * 投影带版本号，字段或规范化算法变化时必须升版本，旧 digest 不复用。
 * 同一投影用 canonical JSON 摘要，跨平台换行统一为 LF。
 * @module @deepseek-ai/dsh-patent-core/filing-review/projection
 */

import type { PatentType } from '../claim-draft/index.ts'
import type { SpecDraft } from '../draft/types.ts'
import { contentHash } from '../evidence/receipt.ts'
import { canonicalJson } from '../figure/digest.ts'

/** 当前申请文件审核草案投影的版本。 */
export const FILING_DRAFT_PROJECTION_VERSION = 1

/** 投影中的一幅附图分析结果。 */
export type FilingDraftFigureAnalysis = {
  /** 图号；缺省表示分析结果未带图号。 */
  readonly figureNumber?: number
  /** 分析结果是否可用。 */
  readonly usable: boolean
  /** 识别出的组件标号；缺省视为空数组。 */
  readonly components?: readonly { readonly refNumber: string }[]
}

/** 投影中的一条附图标记表项。 */
export type FilingDraftNumeral = {
  /** 已登记的附图标记号。 */
  readonly numeral: string
}

/** 构建草案投影所需的输入。 */
export type FilingDraftProjectionInput = {
  readonly title: string
  readonly claims: string
  readonly specification: string
  readonly abstract: string
  readonly patentType?: PatentType
  readonly hasDrawings?: boolean
  readonly drawingCount?: number
  readonly abstractFigureNumber?: number
  readonly figureAnalysis?: readonly FilingDraftFigureAnalysis[]
  readonly numeralTable?: readonly FilingDraftNumeral[]
  readonly figureEvidenceRefs?: readonly string[]
}

/** 参与 draftDigest 的规范版本化投影。 */
export type FilingDraftProjection = {
  readonly version: typeof FILING_DRAFT_PROJECTION_VERSION
  readonly title: string
  readonly claims: string
  readonly specification: string
  readonly abstract: string
  readonly patentType?: PatentType
  readonly hasDrawings?: boolean
  readonly drawingCount?: number
  readonly abstractFigureNumber?: number
  readonly figureAnalysis: readonly FilingDraftFigureAnalysis[]
  readonly numeralTable: readonly FilingDraftNumeral[]
  readonly figureEvidenceRefs: readonly string[]
}

/** 把文本换行统一为 LF，避免平台差异改变摘要。 */
function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/** 规范化附图分析条目：只保留审核读取的字段并复制数组。 */
function normalizeFigureAnalysis(entries: readonly FilingDraftFigureAnalysis[] | undefined): FilingDraftFigureAnalysis[] {
  return (entries ?? []).map(entry => ({
    ...(entry.figureNumber === undefined ? {} : { figureNumber: entry.figureNumber }),
    usable: entry.usable,
    components: (entry.components ?? []).map(component => ({ refNumber: component.refNumber })),
  }))
}

/** 规范化标记表条目。 */
function normalizeNumeralTable(entries: readonly FilingDraftNumeral[] | undefined): FilingDraftNumeral[] {
  return (entries ?? []).map(entry => ({ numeral: entry.numeral }))
}

/** 去重并排序图证据引用；引用是内容寻址标识，顺序不参与语义。 */
function normalizeEvidenceRefs(refs: readonly string[] | undefined): string[] {
  return [...new Set((refs ?? []).map(ref => ref.trim()))].sort()
}

/**
 * 构建版本化草案投影。
 * @param input - 草案文本、结构化附图输入与图证据引用。
 * @returns 规范化后的投影；未给出的可选字段不写入投影。
 */
export function buildFilingDraftProjection(input: FilingDraftProjectionInput): FilingDraftProjection {
  return {
    version: FILING_DRAFT_PROJECTION_VERSION,
    title: normalizeNewlines(input.title),
    claims: normalizeNewlines(input.claims),
    specification: normalizeNewlines(input.specification),
    abstract: normalizeNewlines(input.abstract),
    ...(input.patentType === undefined ? {} : { patentType: input.patentType }),
    ...(input.hasDrawings === undefined ? {} : { hasDrawings: input.hasDrawings }),
    ...(input.drawingCount === undefined ? {} : { drawingCount: input.drawingCount }),
    ...(input.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: input.abstractFigureNumber }),
    figureAnalysis: normalizeFigureAnalysis(input.figureAnalysis),
    numeralTable: normalizeNumeralTable(input.numeralTable),
    figureEvidenceRefs: normalizeEvidenceRefs(input.figureEvidenceRefs),
  }
}

/**
 * 计算版本化投影的摘要。
 * @param projection - 已构建的投影。
 * @returns `sha256:` 前缀的完整摘要，输入包含投影版本号。
 */
export function filingDraftProjectionDigest(projection: FilingDraftProjection): string {
  return contentHash(canonicalJson(projection))
}

/**
 * 构建并摘要一份草案投影。
 * @param input - 草案文本、结构化附图输入与图证据引用。
 * @returns `sha256:` 前缀的完整摘要。
 */
export function filingDraftDigest(input: FilingDraftProjectionInput): string {
  return filingDraftProjectionDigest(buildFilingDraftProjection(input))
}

/**
 * 由受控草案与成文文本投影构建提交前审核投影。
 *
 * 成文与提交前审核共用本函数，确保两侧对同一草案得到相同 digest。
 * @param draft - 已通过 `validateSpecDraft` 的受控草案。
 * @param texts - `filingTextsFromDraft` 产出的说明书、权利要求与摘要文本。
 * @param extras - 审核读取的结构化附图输入与图证据引用。
 * @returns 版本化草案投影。
 */
export function filingDraftProjectionFromDraft(
  draft: SpecDraft,
  texts: { readonly text: string; readonly claims: string; readonly abstract: string },
  extras: Pick<FilingDraftProjectionInput, 'figureAnalysis' | 'numeralTable' | 'figureEvidenceRefs'> = {},
): FilingDraftProjection {
  return buildFilingDraftProjection({
    title: draft.meta.title,
    claims: texts.claims,
    specification: texts.text,
    abstract: texts.abstract,
    ...(draft.patentType === undefined ? {} : { patentType: draft.patentType }),
    hasDrawings: draft.figureFiles.length > 0,
    drawingCount: draft.figureFiles.length,
    ...(draft.abstractFigure === undefined ? {} : { abstractFigureNumber: Number(draft.abstractFigure) }),
    ...(extras.figureAnalysis === undefined ? {} : { figureAnalysis: extras.figureAnalysis }),
    ...(extras.numeralTable === undefined ? {} : { numeralTable: extras.numeralTable }),
    ...(extras.figureEvidenceRefs === undefined ? {} : { figureEvidenceRefs: extras.figureEvidenceRefs }),
  })
}
