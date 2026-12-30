/**
 * `发明内容` three-element check: the section must state the technical problem,
 * the technical solution, and the beneficial effects. The three elements are
 * scored together by the drafting rubric, and a section that only describes the
 * solution reads as an incomplete summary even when every other rule passes.
 *
 * The check is deterministic and Chinese-only, matching the section headings
 * the specification templates emit. A specification without a `发明内容`
 * heading is left to `checkStructure`, which reports the missing section.
 */

import { sectionBodies } from '@deepseek-ai/dsh-patent-core'
import type { SpecViolation } from './spec-types.ts'

/** Sentences that state what the invention is to solve. */
const PROBLEM_PATTERNS: readonly RegExp[] = [
  /要解决(?:的)?技术问题/u,
  /技术问题(?:是|在于|为)/u,
  /本发明(?:旨在|用于|要)解决/u,
  /针对现有技术[^。]{0,60}(?:不足|缺陷|问题)/u,
  /为了解决[^。]{0,60}(?:问题|不足|缺陷)/u,
]

/**
 * Sentences that state the technical solution. A bare「技术方案」is not enough:
 * the summary often restates「现有技术方案」while the invention's own solution
 * is missing, so the word needs a solution lead-in or the invention as subject.
 */
const SOLUTION_PATTERNS: readonly RegExp[] = [
  /本发明(?:提供|给出|公开)/u,
  /(?<!现有)(?<!背景)(?<!对比)(?<!上述)技术方案(?:为|是|如下|包括)/u,
  /采用(?:如下|以下)技术方案/u,
  /为解决上述技术问题/u,
]

/** Sentences that state the beneficial effects. */
const EFFECT_PATTERNS: readonly RegExp[] = [
  /有益效果/u,
  /本发明的(?:优点|效果|优势)/u,
  /与现有技术相比[^。]{0,60}(?:提高|降低|改善|增强|减少|缩短|延长|提升)/u,
]

/** 发明内容章节名；与 `SPEC_PART_HEADINGS` 的中文标题一致。 */
const SUMMARY_SECTION = '发明内容'

/**
 * Read the body of the `发明内容` section.
 * @param text - the specification text.
 * @returns the section body, or undefined when the section is absent.
 */
function summaryBody(text: string): string | undefined {
  return sectionBodies(text).find(section => section.name === SUMMARY_SECTION)?.body
}

/**
 * Report a missing technical problem, technical solution, or beneficial effect.
 *
 * An empty section is reported by `checkEmptySections` instead, so this check
 * only runs on a written section.
 * @param text - the specification text.
 * @returns one error per missing element.
 */
export function checkInventionContent(text: string): SpecViolation[] {
  const body = summaryBody(text)
  if (body === undefined || body.trim().length === 0) return []
  const violations: SpecViolation[] = []
  if (!PROBLEM_PATTERNS.some(pattern => pattern.test(body))) {
    violations.push({
      rule: 'invention_content_elements',
      family: 'description',
      severity: 'error',
      section: SUMMARY_SECTION,
      message: '「发明内容」未写明要解决的技术问题，与背景技术的缺陷没有对应',
      suggestion: '补写「本发明要解决的技术问题是：…」，并与背景技术指出的缺陷一一对应',
    })
  }
  if (!SOLUTION_PATTERNS.some(pattern => pattern.test(body))) {
    violations.push({
      rule: 'invention_content_elements',
      family: 'description',
      severity: 'error',
      section: SUMMARY_SECTION,
      message: '「发明内容」未写明技术方案',
      suggestion: '补写「为解决上述技术问题，本发明提供如下技术方案：…」',
    })
  }
  if (!EFFECT_PATTERNS.some(pattern => pattern.test(body))) {
    violations.push({
      rule: 'invention_content_elements',
      family: 'description',
      severity: 'error',
      section: SUMMARY_SECTION,
      message: '「发明内容」未写明有益效果',
      suggestion: '补写「本发明的有益效果是：…」，并与区别技术特征对应',
    })
  }
  return violations
}
