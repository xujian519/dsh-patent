/**
 * Canonical filing-text projection of a controlled claims-spec draft.
 * Delivery gates, formal prechecks, and filing composition all consume this
 * projection so the checked text and the filed text stay identical.
 * @module @deepseek-ai/dsh-patent-core/draft/filing-texts
 */

import { numberedFigureDescriptions } from './figureDescriptions.ts'
import { formatTableCaption } from './tableCaption.ts'
import { SPEC_PART_HEADINGS, SPEC_PART_ORDER, type DraftBlock, type SpecDraft } from './types.ts'

/** Canonical plain-text projection used for delivery checks and digests. */
export interface FilingTexts {
  /** Specification text: h3 headings (`### ` prefix) and paragraphs flattened with blank lines; table rows stay out. */
  text: string
  /** Claims text: numbered lines (`1. ` prefix). */
  claims: string
  /** Abstract text: one paragraph per line. */
  abstract: string
  /** Invention title (`draft.meta.title`). */
  title: string
}

/**
 * Project one validated claims-spec draft into canonical filing texts.
 * @param draft - Draft that passed `validateSpecDraft`.
 * @returns Specification, claims, abstract, and title texts; the same draft projects identically.
 */
export function filingTextsFromDraft(draft: SpecDraft): FilingTexts {
  const lines: string[] = []
  let tables = 0
  const pushTableCaption = (block: Extract<DraftBlock, { kind: 'table' }>): void => {
    tables += 1
    lines.push(formatTableCaption(tables, block.name))
  }
  for (const partId of SPEC_PART_ORDER) {
    // 指南第二部分第二章 2.3：无附图发明不写空的附图说明章节。
    if (partId === 'drawingDescriptions' && draft.figureFiles.length === 0) continue
    lines.push(`### ${SPEC_PART_HEADINGS[partId]}`)
    const blocks = draft.sections[partId]
    if (partId === 'drawingDescriptions') {
      const figures = numberedFigureDescriptions(blocks)
      for (const block of blocks) {
        if (block.kind === 'paragraph') {
          lines.push(block.text)
        } else if (block.kind === 'table') {
          pushTableCaption(block)
        } else {
          for (const figure of figures.splice(0, block.items.length)) {
            lines.push(`图${figure.index}为${figure.text}${figure.last ? '。' : '；'}`)
          }
        }
      }
    } else {
      for (const block of blocks) {
        if (block.kind === 'paragraph') {
          lines.push(block.text)
        } else if (block.kind === 'list') {
          lines.push(...block.items)
        } else {
          pushTableCaption(block)
        }
      }
    }
  }
  return {
    text: lines.join('\n\n'),
    claims: draft.claims.map((claim, index) => `${index + 1}. ${claim}`).join('\n'),
    abstract: draft.abstract.join('\n'),
    title: draft.meta.title,
  }
}
