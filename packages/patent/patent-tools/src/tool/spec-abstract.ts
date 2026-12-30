/**
 * Abstract checks: length, keyword line, five elements, claim references,
 * reference-mark parentheses, commercial advertising, and the requested
 * abstract figure.
 *
 * The abstract figure number comes from the request form
 * (`abstract_figure_number`); it is never inferred from a phrase in the abstract
 * body, because that phrase is not part of the abstract text.
 * @module @deepseek-ai/dsh-patent-tools/tool/spec-abstract
 */

import { NUMERAL_REF_SOURCE } from '../figure/numeral-token.ts'
import { knownFigureNumbers } from './spec-figure-marks.ts'
import { COMMERCIAL_ADVERTISING_TERMS } from './spec-prohibitions.ts'
import type { SpecViolation, ValidateSpecificationInput } from './spec-types.ts'

/**
 * Chinese words that commonly precede a quantity rather than a reference mark.
 * A name followed by digits is only a reference mark when it names a component.
 */
const QUANTITY_WORDS = [
  '长度', '宽度', '高度', '厚度', '深度', '温度', '压力', '浓度', '速度',
  '时间', '距离', '重量', '质量', '比例', '含量', '电压', '电流', '功率',
  '频率', '数量', '次数', '直径', '半径', '面积', '体积', '角度', '百分比',
] as const

/** 数量谓词后缀：只有名称末尾是「长度为 / 压力为」这类数量表述时才不是组件标记。 */
const QUANTITY_PREDICATE = new RegExp(`(?:${QUANTITY_WORDS.join('|')})(?:为|是|约为|达到|等于)?$`, 'u')

/** Name-plus-digits that are figure references or procedural labels, not component marks. */
const NON_MARK_NAME = /^(?:图|附图|权利要求|实施例|步骤|表|式)$|(?:图|权利要求|实施例|步骤|方案|方式)$/

/**
 * What may not follow a reference mark: digits and letters still belonging to
 * the number (full-width included), or a unit/measure word that makes the
 * digits a quantity (「2mm」「80℃」「2个」「3层」).
 */
const NUMBER_FOLLOWER = '(?![0-9０-９A-Za-zＡ-Ｚａ-ｚ℃℉°%％]|(?:个|只|种|层|根|块|条|片|套|组|对|次|步|份|倍|台|件|枚|支))'

/** Name-plus-digits pattern shared by the checker and {@link parenthesizeMarks}. */
function markPattern(): RegExp {
  return new RegExp(`([\\u4e00-\\u9fff]{2,10})(${NUMERAL_REF_SOURCE})${NUMBER_FOLLOWER}`, 'gu')
}

/** Whether a name-plus-digits phrase names a component rather than a figure or quantity. */
function isComponentMark(name: string): boolean {
  return !NON_MARK_NAME.test(name) && !QUANTITY_PREDICATE.test(name)
}

/**
 * Find a component mark written without parentheses in the abstract.
 * `壳体1` is a defect; `图1` and `长度为2` are not.
 * @param abstract - the abstract text.
 * @returns the offending phrase, or undefined when every mark is parenthesized.
 */
function unparenthesizedMark(abstract: string): string | undefined {
  for (const match of abstract.matchAll(markPattern())) {
    /* v8 ignore next -- the pattern always captures the name group. */
    const name = match[1] ?? ''
    if (!isComponentMark(name)) continue
    // A parenthesized mark is correct and already ends with `）`; the pattern
    // only reaches the digits when no closing parenthesis follows.
    return match[0]
  }
  return undefined
}

/**
 * Add parentheses to bare component marks, using the same judgement as
 * {@link unparenthesizedMark} so a composed abstract passes the check.
 * @param text - abstract body text.
 * @returns the text with every bare component mark parenthesized.
 */
export function parenthesizeMarks(text: string): string {
  return text.replace(markPattern(), (whole, name: string, mark: string) =>
    isComponentMark(name) ? `${name}（${mark}）` : whole)
}

/**
 * 关键词行：行首（允许缩进、列表或强调标记）出现 `关键词:`/`关键字：`。
 * 句中出现关键词不算；文档口径只禁止独立的关键词行。
 */
const KEYWORD_LINE = /^[ \t\u3000]*(?:[-*+][ \t]+|>[ \t]+)?(?:\*\*|__)?[ \t\u3000]*(?:关键词|关键字)[ \t\u3000]*(?:\*\*|__)?[ \t\u3000]*[:：]/mu

/** 摘要五要素的文本线索（名称与显式来源另按结构化字段核对）。 */
const ABSTRACT_ELEMENT_PATTERNS = {
  '所属技术领域': /(?:技术领域|领域)/u,
  '所要解决的技术问题': /(?:技术问题|要解决|解决[^。；;]{0,12}问题|缺陷|不足|难以|无法)/u,
  '技术方案的要点': /(?:技术方案|方案要点|包括|采用|设置|通过|由[^。；;]{1,16}组成)/u,
  '主要用途': /(?:用途|用于|应用于|适用于|用作|用来)/u,
} as const

/** 去掉字段末尾标点，供显式来源与摘要文本比对。 */
function elementSource(text: string): string {
  return text.trim().replace(/[。；;，,]+$/u, '').trim()
}

/**
 * 找出摘要五要素中未能确认的要素。
 *
 * 显式提供的 title / technical_field / main_use 作为可靠来源；缺少显式来源时
 * 按文本线索提示，不推断或补写内容。
 * @param input - 校验输入中的名称与显式来源。
 * @param abstract - 摘要正文。
 * @returns 未能确认的要素标签。
 */
function missingAbstractElements(input: ValidateSpecificationInput, abstract: string): string[] {
  const missing: string[] = []
  const title = elementSource(input.title ?? '')
  if (title.length === 0) missing.push('发明名称（未提供 title 来源）')
  else if (!abstract.includes(title)) missing.push('发明名称')

  const field = elementSource(input.technical_field ?? '')
  if (field.length > 0) {
    if (!abstract.includes(field)) missing.push('所属技术领域')
  } else if (!ABSTRACT_ELEMENT_PATTERNS['所属技术领域'].test(abstract)) {
    missing.push('所属技术领域（未提供 technical_field 来源）')
  }
  if (!ABSTRACT_ELEMENT_PATTERNS['所要解决的技术问题'].test(abstract)) missing.push('所要解决的技术问题')
  if (!ABSTRACT_ELEMENT_PATTERNS['技术方案的要点'].test(abstract)) missing.push('技术方案的要点')

  const mainUse = elementSource(input.main_use ?? '')
  if (mainUse.length > 0) {
    if (!abstract.includes(mainUse)) missing.push('主要用途')
  } else if (!ABSTRACT_ELEMENT_PATTERNS['主要用途'].test(abstract)) {
    missing.push('主要用途（未提供 main_use 来源）')
  }
  return missing
}

/**
 * Check the abstract against the formal requirements that deterministic rules
 * can decide.
 * @param input - the specification input under validation.
 * @param hasDrawings - whether the application has drawings.
 * @returns abstract violations, in report order.
 */
export function checkAbstract(input: ValidateSpecificationInput, hasDrawings: boolean): SpecViolation[] {
  const violations: SpecViolation[] = []
  const abstract = input.abstract?.trim() ?? ''
  if (abstract.length === 0) return violations

  const chars = Array.from(abstract).length
  if (chars > 300) {
    violations.push({
      rule: 'abstract_length',
      family: 'abstract',
      severity: 'error',
      section: '摘要',
      message: `摘要超过 300 字限制（${chars} 字）`,
      suggestion: '请压缩至 300 字以内',
    })
  } else if (chars > 280) {
    violations.push({
      rule: 'abstract_length',
      family: 'abstract',
      severity: 'warning',
      section: '摘要',
      message: `摘要 ${chars} 字，接近 300 字上限`,
      suggestion: '压缩至 280 字以内',
    })
  }
  if (KEYWORD_LINE.test(abstract)) {
    violations.push({
      rule: 'abstract_keyword_line',
      family: 'abstract',
      severity: 'error',
      section: '摘要',
      message: '摘要出现关键词行，关键词行不属于摘要正文',
      suggestion: '删除摘要中的关键词/关键字行，将技术要点写入摘要正文',
    })
  }
  const missingElements = missingAbstractElements(input, abstract)
  if (missingElements.length > 0) {
    violations.push({
      rule: 'abstract_five_elements',
      family: 'abstract',
      severity: 'warning',
      section: '摘要',
      message: `摘要五要素检查未确认：${missingElements.join('、')}（《专利审查指南》第一部分第一章 4.5.1、第二部分第二章 2.4：摘要应写明发明名称、所属技术领域、所要解决的技术问题、技术方案要点与主要用途；首期 warning，缺少可靠来源时不推断补写）`,
      suggestion: '在摘要中补全上述要素；生成摘要时提供 technical_field 与 main_use 等显式来源，不要用枚举标签或效果句猜测',
    })
  }
  const claimReference = /权利要求\s*[\d一二三四五六七八九十百]+/.exec(abstract)
  if (claimReference !== null) {
    violations.push({
      rule: 'abstract_claim_reference',
      family: 'abstract',
      severity: 'warning',
      section: '摘要',
      message: `摘要引用权利要求「${claimReference[0]}」，未独立反映技术方案（《专利审查指南》第一部分第一章 4.5.1：摘要应当写明发明公开的内容）`,
      suggestion: '摘要独立写明技术方案，不依赖权利要求编号',
    })
  }
  const unparenthesized = unparenthesizedMark(abstract)
  if (unparenthesized !== undefined) {
    violations.push({
      rule: 'abstract_mark_parentheses',
      family: 'abstract',
      severity: 'error',
      section: '摘要',
      message: `摘要中的附图标记未加括号：「${unparenthesized}」（《专利审查指南》第二部分第二章 2.4：摘要中出现的附图标记应当加括号）`,
      suggestion: '把摘要中的附图标记改写为「部件名（标号）」',
    })
  }
  const advertising = COMMERCIAL_ADVERTISING_TERMS.filter(term => abstract.includes(term))
  if (advertising.length > 0) {
    violations.push({
      rule: 'abstract_commercial_advertising',
      family: 'abstract',
      severity: 'error',
      section: '摘要',
      message: `摘要使用商业性宣传用语：${advertising.join('、')}（《专利审查指南》第一部分第一章 4.5.1、2.4）`,
      suggestion: '删除宣传性评价，只用技术事实概述方案',
    })
  }
  if (hasDrawings && input.abstract_figure_number !== undefined) {
    const known = knownFigureNumbers(input.text ?? '', input.figure_analysis)
    if (known.length > 0 && !known.includes(input.abstract_figure_number)) {
      violations.push({
        rule: 'abstract_drawing_number',
        family: 'abstract',
        severity: 'error',
        section: '摘要',
        message: `摘要附图指定的图${input.abstract_figure_number}在附图中不存在（本申请附图为图${known.join('、图')}）`,
        suggestion: '把摘要附图改为实际存在的某一幅附图，或核对附图说明中的图号',
      })
    }
  }
  return violations
}
