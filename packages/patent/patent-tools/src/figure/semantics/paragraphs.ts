/**
 * 说明书段落定位的唯一规则。
 *
 * 语义抽取与来源完整性复核必须共用同一套编号：先按 `SPEC_PART_ORDER` 排列已
 * 识别的五部分章节，再按空行切分节内非空块，`index` 为节内 1 起的块序号。
 * 定位串由 `SPEC_PART_HEADINGS[partId]#index` 组成。
 * @module @deepseek-ai/dsh-patent-tools/figure/semantics/paragraphs
 */

import { SPEC_PART_ORDER, sectionBodies } from '@deepseek-ai/dsh-patent-core'
import type { SpecPartId } from '@deepseek-ai/dsh-patent-core'

/** 一个已识别的章节段落。 */
export type SpecParagraph = {
  /** 所在五部分。 */
  readonly partId: SpecPartId
  /** 节内 1 起的非空段落序号。 */
  readonly index: number
  /** 段落文本。 */
  readonly text: string
}

/**
 * 按五部分顺序取非空段落。
 * @param specification - 说明书全文。
 * @returns 按 `SPEC_PART_ORDER` 排列的段落。
 */
export function specificationParagraphs(specification: string): SpecParagraph[] {
  const sections = sectionBodies(specification)
  sections.sort((left, right) => SPEC_PART_ORDER.indexOf(left.partId) - SPEC_PART_ORDER.indexOf(right.partId))
  const paragraphs: SpecParagraph[] = []
  for (const section of sections) {
    let index = 0
    for (const block of section.body.split(/\n\s*\n/)) {
      const text = block.trim()
      if (text === '') continue
      index += 1
      paragraphs.push({ partId: section.partId, index, text })
    }
  }
  return paragraphs
}
