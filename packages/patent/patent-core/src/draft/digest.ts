/**
 * 受控草案文本投影的规范摘要。
 *
 * `validate_specification` 与交付门禁按同一算法计算 draft digest：只覆盖
 * 四个规范文本投影，不覆盖元数据或结构化附图输入；算法变化必须升版本号，
 * 旧摘要不得复用。
 * @module @deepseek-ai/dsh-patent-core/draft/digest
 */

import { canonicalJson } from '../figure/digest.ts'
import { contentHash } from '../evidence/receipt.ts'

/** 参与草案摘要的四个规范文本投影。 */
export type DraftTextsForDigest = {
  readonly text: string
  readonly claims: string
  readonly abstract: string
  readonly title: string
}

/**
 * 计算草案规范文本投影的摘要。
 * @param texts - 四个规范文本投影。
 * @returns `sha256:` 前缀的完整摘要。
 */
export function draftTextsDigest(texts: DraftTextsForDigest): string {
  return contentHash(canonicalJson({ version: 1, ...texts }))
}

/**
 * 计算草案规范文本的总字符数（UTF-16 单元，与 `evaluated.chars` 同口径）。
 * @param texts - 四个规范文本投影。
 * @returns 四段文本长度之和。
 */
export function draftTextsChars(texts: DraftTextsForDigest): number {
  return texts.text.length + texts.claims.length + texts.abstract.length + texts.title.length
}
