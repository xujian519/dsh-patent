/**
 * 申请文件成文前的预检：校验文本与成文草案同源，输入由 `buildFiling` 提供。
 *
 * `auditFilingDraft()` 保持纯函数/同步：调用方先异步解析同案、同 artifact digest
 * 的 `figure_analysis` 与 `numeral_table`，再把结果和缺失项传进来。结果带逐规则
 * `blocking` 元数据与 `formalBlockingPassed` 摘要，供 strict/review 两档按需拒绝或提示。
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/filing-form-audit
 */

import { filingTextsFromDraft } from '@deepseek-ai/dsh-patent-filing'
import type {
  FilingPreflightFigureAnalysis,
  FilingPreflightFigureContent,
  FilingPreflightMissingInput,
  FilingPreflightNumeral,
  FilingPreflightReport,
  FilingPreflightViolation,
  PatentType,
  SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import { validateSpecification } from '../validate-specification.ts'
import type { FigureAnalysisResult, NumeralTableItem, SpecNotAssessed } from '../spec-types.ts'

/** 预检附带的附图输入与缺失项。 */
export type FilingDraftAuditOptions = {
  /** 同案、同 artifact digest 解析出的图面分析结果。 */
  readonly figureAnalysis?: readonly FilingPreflightFigureAnalysis[]
  /** 同案 PDIR artifact 的逐图内容、来源、用途与结构表达评估。 */
  readonly figureContents?: readonly FilingPreflightFigureContent[]
  /** 验收记录声明的申请类型；用于与草案、artifact 交叉核对。 */
  readonly acceptanceApplicationType?: PatentType
  /** 同案解析出的附图标记表。 */
  readonly numeralTable?: readonly FilingPreflightNumeral[]
  /** 未能解析的必需输入；在预检中一律视为正式提交阻断的未评估项。 */
  readonly missing?: readonly FilingPreflightMissingInput[]
}

/**
 * 说明书正文按 docx 通道的节点顺序摊平为带 Markdown 标题的全文。
 *
 * 形式规则按行扫描标题与图号，因此各部分标题必须写成标题行。投影由
 * {@link filingTextsFromDraft} 生成（h3 标题 + p 正文；`table` 节点不带文字，
 * 行内容不进文本，形式规则也不看表格内容，表题段照常进入），与交付门禁的
 * digest 核对消费同一份摊平结果。
 * @param draft - 已通过 `validateSpecDraft` 的草案。
 * @returns 说明书全文、权利要求全文与摘要全文。
 */
export function formTextFromDraft(draft: SpecDraft): { text: string; claims: string; abstract: string } {
  const { text, claims, abstract } = filingTextsFromDraft(draft)
  return { text, claims, abstract }
}

/** 把只读解析结果收窄为校验器接受的可变输入。 */
function normalizeFigureInputs(options: FilingDraftAuditOptions): {
  readonly figure_analysis?: FigureAnalysisResult[]
  readonly numeral_table?: NumeralTableItem[]
} {
  return {
    ...(options.figureAnalysis === undefined
      ? {}
      : {
        figure_analysis: options.figureAnalysis.map(figure => ({
          ...(figure.figureNumber === undefined ? {} : { figureNumber: figure.figureNumber }),
          usable: figure.usable,
          ...(figure.figureType === undefined ? {} : { figureType: figure.figureType }),
          ...(figure.components === undefined
            ? {}
            : {
              components: figure.components.map(component => ({
                refNumber: component.refNumber,
                ...(component.name === undefined ? {} : { name: component.name }),
                ...(component.kind === undefined ? {} : { kind: component.kind }),
                ...(component.description === undefined ? {} : { description: component.description }),
              })),
            }),
          ...(figure.connections === undefined
            ? {}
            : {
              connections: figure.connections.map(connection => ({
                source: connection.source,
                target: connection.target,
                kind: connection.kind,
                ...(connection.description === undefined ? {} : { description: connection.description }),
              })),
            }),
        })),
      }),
    ...(options.numeralTable === undefined
      ? {}
      : { numeral_table: options.numeralTable.map(item => ({ numeral: item.numeral })) }),
  }
}

/**
 * 对一份草案跑正式提交预检；保持纯函数、同步，不访问文件或服务。
 *
 * 校验文本由 docx 通道同一份 `contentFromDraft` 映射重建；`figure_analysis` 与
 * `numeral_table` 由调用方异步解析后传入。缺失输入在结果中保留为阻断的
 * `not_assessed` 项；`formalBlockingPassed` 只看逐规则 `blocking` 元数据与阻断的
 * 未评估项，不以总体 `passed` 代替。
 * @param draft - 已通过 `validateSpecDraft` 的草案。
 * @param options - 解析出的附图输入与缺失项。
 * @returns 违规、未评估项、正式阻断摘要与草案摘要。
 */
export function auditFilingDraft(draft: SpecDraft, options: FilingDraftAuditOptions = {}): FilingPreflightReport {
  const { text, claims, abstract } = formTextFromDraft(draft)
  const report = validateSpecification({
    text,
    title: draft.meta.title,
    claims,
    abstract,
    ...(draft.patentType === undefined ? {} : { patent_type: draft.patentType }),
    has_drawings: draft.figureFiles.length > 0,
    drawing_count: draft.figureFiles.length,
    ...(options.figureContents === undefined ? {} : { figure_contents: options.figureContents }),
    ...normalizeFigureInputs(options),
  })
  const violations: FilingPreflightViolation[] = report.violations.map(violation => ({
    ...violation,
    blocking: violation.blocking === true,
  }))
  const notAssessed = new Map<string, SpecNotAssessed>(
    report.not_assessed.map(item => [item.id, item]),
  )
  const applicationTypes = [
    ...(draft.patentType === undefined ? [] : [{ origin: '草案 draft.patentType', type: draft.patentType }]),
    ...(options.figureContents ?? []).flatMap(entry => entry.applicationType === undefined
      ? []
      : [{ origin: `图 ${String(entry.figureNumber)} 的 artifact applicationType`, type: entry.applicationType }]),
    ...(options.acceptanceApplicationType === undefined
      ? []
      : [{ origin: '验收记录 applicationType', type: options.acceptanceApplicationType }]),
  ]
  const firstType = applicationTypes[0]
  const conflicting = firstType === undefined
    ? undefined
    : applicationTypes.find(entry => entry.type !== firstType.type)
  if (firstType !== undefined && conflicting !== undefined) {
    violations.push({
      rule: 'application_type_conflict',
      family: 'figures',
      severity: 'error',
      blocking: true,
      message: `申请类型冲突：${firstType.origin}=${firstType.type}，${conflicting.origin}=${conflicting.type}；不得静默采用较宽松的类型`,
      suggestion: '统一草案、附图 artifact 与验收记录的申请类型后重新预检',
    })
  }
  if (draft.patentType === undefined
    && applicationTypes.some(entry => entry.type === 'utility_model')) {
    notAssessed.set('application-type', {
      id: 'application-type',
      label: '申请类型',
      reason: '草案未声明 patentType，但附图 artifact 或验收记录为 utility_model；正式稿不得静默按发明推断',
      blocking: true,
    })
  }
  for (const missing of options.missing ?? []) {
    notAssessed.set(missing.id, {
      id: missing.id,
      label: missing.label,
      reason: missing.reason,
      blocking: true,
    })
  }
  const notAssessedList = [...notAssessed.values()]
  return {
    violations,
    notAssessed: notAssessedList.map(item => ({
      id: item.id,
      label: item.label,
      reason: item.reason,
      blocking: item.blocking === true,
    })),
    formalBlockingPassed: !violations.some(violation => violation.blocking)
      && !notAssessedList.some(item => item.blocking === true),
    draftDigest: report.draftDigest,
  }
}
