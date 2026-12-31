/**
 * Projection of `w:altChunk` references: resolves the main-document
 * relationship, enforces package-local targets, decodes supported HTML, RTF,
 * or plain-text parts, and inserts their visible lines at the reference.
 */

import { htmlVisibleLines, plainTextLines, rtfVisibleLines } from './docx-altchunk.ts'
import { decodeUtf8Part } from './docx-xml.ts'
import { resolveRelationshipTarget, type RelationshipIndex } from './docx-relationships.ts'
import type { DocxProblem, ZipEntry } from './types.ts'
import { xmlAttribute, type XmlNode } from './xml.ts'
import type { RawLine } from './docx-lines.ts'
import { RELATIONSHIP_ATTRIBUTE_NAMESPACE } from './docx-xml.ts'

/** State the altChunk projection reads from the shared extraction context. */
export interface AltChunkProjectionContext {
  readonly relationships: RelationshipIndex
  readonly entries: ReadonlyMap<string, ZipEntry>
  readonly problems: DocxProblem[]
  readonly altChunks: Map<string, readonly string[] | undefined>
}

/**
 * Resolve one alternative-content part to visible lines.
 * @param target - the normalized part name.
 * @param entry - the archive entry.
 * @param ctx - shared extraction state.
 * @returns the projected lines, or `undefined` when the part is unsupported or unreadable.
 */
function altChunkLines(target: string, entry: ZipEntry, ctx: AltChunkProjectionContext): readonly string[] | undefined {
  const cached = ctx.altChunks.get(target)
  if (cached !== undefined || ctx.altChunks.has(target)) return cached
  const extension = target.slice(target.lastIndexOf('.') + 1).toLowerCase()
  let format: 'html' | 'rtf' | 'text'
  if (extension === 'html' || extension === 'htm') format = 'html'
  else if (extension === 'rtf') format = 'rtf'
  else if (extension === 'txt') format = 'text'
  else {
    ctx.problems.push({
      code: 'unsupported-content',
      part: target,
      detail: `altChunk format ".${extension}" is not supported`,
    })
    ctx.altChunks.set(target, undefined)
    return undefined
  }
  const decoded = decodeUtf8Part(target, entry.data)
  if (decoded.problem !== undefined) {
    ctx.problems.push(decoded.problem)
    ctx.altChunks.set(target, undefined)
    return undefined
  }
  let lines: readonly string[]
  if (format === 'html') lines = htmlVisibleLines(decoded.text)
  else if (format === 'rtf') lines = rtfVisibleLines(decoded.text)
  else lines = plainTextLines(decoded.text)
  ctx.altChunks.set(target, lines)
  return lines
}

/**
 * Project one `w:altChunk` reference at its document position.
 * @param node - the `w:altChunk` element.
 * @param ctx - shared extraction state.
 * @param part - the part holding the reference.
 * @param lines - projected lines to append to.
 */
export function pushAltChunk(node: XmlNode, ctx: AltChunkProjectionContext, part: string, lines: RawLine[]): void {
  const id = xmlAttribute(node, RELATIONSHIP_ATTRIBUTE_NAMESPACE, 'id')
  const relationship = id === undefined ? undefined : ctx.relationships.byId.get(id)
  if (id === undefined || relationship === undefined) {
    ctx.problems.push({
      code: 'invalid-reference',
      part,
      detail: `altChunk relationship "${id ?? ''}" is not defined`,
    })
    return
  }
  const kind = relationship.type.slice(relationship.type.lastIndexOf('/') + 1)
  if (relationship.external || kind !== 'aFChunk') {
    ctx.problems.push({
      code: 'invalid-reference',
      part,
      detail: `altChunk relationship "${id}" is external or has type "${kind}"`,
    })
    return
  }
  const target = resolveRelationshipTarget(part, relationship.target)
  if (target === undefined) {
    ctx.problems.push({
      code: 'invalid-reference',
      part,
      detail: `altChunk relationship "${id}" target "${relationship.target}" escapes the package`,
    })
    return
  }
  const entry = ctx.entries.get(target)
  if (entry === undefined) {
    ctx.problems.push({
      code: 'invalid-reference',
      part,
      detail: `altChunk target "${target}" is missing`,
    })
    return
  }
  const projected = altChunkLines(target, entry, ctx)
  if (projected === undefined) return
  for (const text of projected) {
    lines.push({ text, headingLevel: undefined, kind: 'block', mergeNext: false })
  }
}
