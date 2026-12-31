/**
 * DOCX to text projection, ported from `knowledge/fileindex/reader_docx.go` of
 * the Go project Mady, which read `word/document.xml` through `encoding/xml`
 * and added the header and footer parts.
 *
 * Projection rules:
 * - The body projects in document order; a `w:p` outside a table becomes one
 *   line, a `w:tbl` becomes one aligned line per row, and `w:altChunk` projects
 *   its embedded HTML, RTF, or text at its position.
 * - A line's text is the visible run content under it, trimmed: `w:t`, mapped
 *   `w:sym`, hyphen elements, and linearized Office Math. Deleted revisions,
 *   moved-from content, and runs hidden by `w:vanish` are omitted; deleted
 *   paragraph marks join the paragraph with the next one.
 * - Markup Compatibility `mc:AlternateContent` projects only the selected
 *   branch. Namespace prefixes resolve through their binding URIs.
 * - A heading is a paragraph whose `w:pStyle` names level `HeadingN` or the
 *   localized numeric form, or, when no style names a level, whose inline
 *   `w:outlineLvl` is N-1. Its line is prefixed with `#` repeated per level.
 * - Numbered paragraphs take their rendered prefix from `word/numbering.xml`.
 * - A table row maps cells onto `w:tblGrid` columns; spans keep continuation
 *   cells and vertically merged continuations carry `^`.
 * - Header and footer parts project in archive order, each block introduced by
 *   its label line; referenced footnotes and endnotes follow the body.
 * - Lines are joined by a blank line, and `sections` lists them individually.
 */

import {
  DOCUMENT_PART,
  ENDNOTE_PART_LABEL,
  FOOTER_PART_LABEL,
  FOOTER_PART_PREFIX,
  FOOTNOTE_PART_LABEL,
  HEADER_PART_LABEL,
  HEADER_PART_PREFIX,
  HEADING_MARKER,
  headingLevelOf,
  XML_PART_SUFFIX,
  type DocxExtractOptions,
  type DocxProblem,
  type DocxSection,
  type DocxTextResult,
  type HeadingLevel,
  type ZipEntry,
  type ZipReadLimits,
} from './types.ts'
import {
  addProblem,
  firstWordChild,
  isWordElement,
  MATH_NAMESPACE,
  parseXmlPart,
  resolvedChildren,
  wordAttribute,
  wordChildren,
  WORD_NAMESPACE,
} from './docx-xml.ts'
import { pushAltChunk } from './docx-altchunk-part.ts'
import { linearizeMath } from './docx-math.ts'
import { NumberingRenderer, parseNumbering, type DocxNumbering } from './docx-numbering.ts'
import {
  parseRelationships,
  resolveRelationshipTarget,
  singleRelationship,
  type RelationshipIndex,
} from './docx-relationships.ts'
import {
  parseStyles,
  resolveParagraphNumbering,
  resolveRunVisibility,
  type DocxStyles,
} from './docx-styles.ts'
import { pushReversed, type RawLine } from './docx-lines.ts'
import { symbolText } from './docx-symbols.ts'
import { pushTable } from './docx-table.ts'
import type { XmlNode } from './xml.ts'
import { readZip } from './zip.ts'

/** Relationship part describing the main document's related parts. */
const DOCUMENT_RELS_PART = 'word/_rels/document.xml.rels'

/** Conventional styles part used when the package declares no styles relationship. */
const DEFAULT_STYLES_PART = 'word/styles.xml'

/** Conventional numbering part used when the package declares no numbering relationship. */
const DEFAULT_NUMBERING_PART = 'word/numbering.xml'

/** Style identifiers Word writes for built-in headings, English or localized numeric. */
const HEADING_STYLE = /^(?:heading\s*)?([1-9])$/iu

/** Element names that carry no projected block content. */
const SKIPPED_BLOCK_ELEMENTS = new Set([
  'pPr', 'rPr', 'tblPr', 'trPr', 'tcPr', 'sectPr', 'del', 'moveFrom', 'delText',
])

/** One stored note definition with the part it came from. */
interface StoredNote {
  /** The `w:footnote` or `w:endnote` element. */
  readonly node: XmlNode
  /** Part name for diagnostics. */
  readonly part: string
}

/** One referenced note in first-reference order. */
interface NoteOrderEntry {
  /** Note id as written in the document. */
  readonly id: string
  /** Stable display number assigned on first reference. */
  readonly number: number
}

/** Reference state for one note family. */
interface NoteState {
  /** Label of the block appended after the body. */
  readonly label: string
  /** Prefix of the inline marker. */
  readonly markerPrefix: string
  /** Stored definitions keyed by note id. */
  readonly notes: ReadonlyMap<string, StoredNote>
  /** Assigned display numbers keyed by note id. */
  readonly numbers: Map<string, number>
  /** Referenced notes in first-reference order. */
  readonly order: NoteOrderEntry[]
}

/** Shared state of one extraction. */
interface ProjectionContext {
  /** Parsed styles part, when present and valid. */
  readonly styles: DocxStyles | undefined
  /** Parsed numbering definitions, when the numbering part was loaded. */
  readonly numbering: DocxNumbering | undefined
  /** Per-part numbering renderers so each story starts its counters at the definitions' starts. */
  readonly numberingRenderers: Map<string, NumberingRenderer>
  /** Main document relationships. */
  readonly relationships: RelationshipIndex
  /** Archive entries keyed by part name. */
  readonly entries: ReadonlyMap<string, ZipEntry>
  /** Problems accumulated so far. */
  readonly problems: DocxProblem[]
  /** Whether hidden text is included in the visible projection. */
  readonly includeHidden: boolean
  /** Footnote and endnote reference states. */
  readonly notes: ReadonlyMap<string, NoteState>
  /** Decoded altChunk lines keyed by target part. */
  readonly altChunks: Map<string, readonly string[] | undefined>
}

/** Projected content of one paragraph. */
interface ParagraphContent {
  /** Combined numbering prefix and visible text, trimmed. */
  readonly text: string
  /** Heading level, when the paragraph is a heading. */
  readonly headingLevel: HeadingLevel | undefined
  /** Whether its mark is deleted and merges with the next paragraph. */
  readonly mergeNext: boolean
}

/** One resolved auxiliary part and the entry backing it. */
interface AuxiliaryPart {
  /** Normalized part name. */
  readonly part: string
  /** Archive entry. */
  readonly entry: ZipEntry
}

/**
 * Read the heading level a paragraph style names.
 * @param value - the style identifier.
 * @returns the named level, or `undefined` when the style is not a heading style.
 */
function styleHeadingLevel(value: string | undefined): HeadingLevel | undefined {
  if (value === undefined) return undefined
  const matched = HEADING_STYLE.exec(value)
  return matched === null ? undefined : headingLevelOf(Number(matched[1]))
}

/**
 * Read the heading level a paragraph outline level names.
 * @param value - the outline level, counting from zero.
 * @returns the level, or `undefined` when the value names none.
 */
function outlineHeadingLevel(value: string | undefined): HeadingLevel | undefined {
  if (value === undefined) return undefined
  return headingLevelOf(Number(value) + 1)
}

/**
 * Read the paragraph properties of one paragraph.
 * @param paragraph - the `w:p` element.
 * @returns the `w:pPr` element, when present.
 */
function paragraphProperties(paragraph: XmlNode): XmlNode | undefined {
  return firstWordChild(paragraph, 'pPr')
}

/**
 * Read the style id of one paragraph's properties.
 * @param properties - the `w:pPr` element, when present.
 * @returns the `w:pStyle` value, or `undefined`.
 */
function paragraphStyleId(properties: XmlNode | undefined): string | undefined {
  const style = properties === undefined ? undefined : firstWordChild(properties, 'pStyle')
  return style === undefined ? undefined : wordAttribute(style, 'val')
}

/**
 * Read the heading level one paragraph declares, preferring its style over its outline level.
 * @param properties - the `w:pPr` element, when present.
 * @returns the declared level, or `undefined` for a body paragraph.
 */
function paragraphHeadingLevel(properties: XmlNode | undefined): HeadingLevel | undefined {
  if (properties === undefined) return undefined
  const style = firstWordChild(properties, 'pStyle')
  const styled = style === undefined ? undefined : styleHeadingLevel(wordAttribute(style, 'val'))
  if (styled !== undefined) return styled
  const outline = firstWordChild(properties, 'outlineLvl')
  return outline === undefined ? undefined : outlineHeadingLevel(wordAttribute(outline, 'val'))
}

/**
 * Whether one paragraph property carries a revision marker on its paragraph mark.
 * @param properties - the `w:pPr` element, when present.
 * @param marker - the revision element name, `del` or `moveFrom`.
 * @returns true when the marker is present.
 */
function paragraphMarkRevision(properties: XmlNode | undefined, marker: string): boolean {
  const runProperties = properties === undefined ? undefined : firstWordChild(properties, 'rPr')
  return runProperties !== undefined && firstWordChild(runProperties, marker) !== undefined
}

/**
 * Record a note reference and return its inline marker.
 * @param kind - `footnote` or `endnote`.
 * @param id - the note id from `w:id`.
 * @param ctx - shared extraction state.
 * @param part - the part holding the reference.
 * @returns the inline marker, or the empty string when the note is missing.
 */
function noteMarker(kind: string, id: string | undefined, ctx: ProjectionContext, part: string): string {
  const state = ctx.notes.get(kind) as NoteState
  const stored = id === undefined ? undefined : state.notes.get(id)
  if (id === undefined || stored === undefined) {
    addProblem(ctx.problems, {
      code: 'invalid-reference',
      part,
      detail: `${kind} reference id "${id ?? ''}" is not defined`,
    })
    return ''
  }
  let number = state.numbers.get(id)
  if (number === undefined) {
    number = state.numbers.size + 1
    state.numbers.set(id, number)
    state.order.push({ id, number })
  }
  return `${state.markerPrefix}${String(number)}]`
}

/**
 * Project the visible inline text of one paragraph or container.
 * @param node - the paragraph or container element.
 * @param ctx - shared extraction state.
 * @param part - the part name for diagnostics.
 * @param paragraphStyleId - enclosing paragraph style id, when named.
 * @returns concatenated visible text in document order.
 */
function elementsText(
  node: XmlNode,
  ctx: ProjectionContext,
  part: string,
  paragraphStyleId: string | undefined,
): string {
  let text = ''
  const pending: XmlNode[] = []
  pushReversed(pending, resolvedChildren(node))
  while (pending.length > 0) {
    const current = pending.pop() as XmlNode
    if (current.namespace === MATH_NAMESPACE) {
      if (current.localName === 'oMath' || current.localName === 'oMathPara') text += linearizeMath(current)
      continue
    }
    if (current.namespace !== WORD_NAMESPACE) continue
    switch (current.localName) {
      case 't':
        text += current.text
        break
      case 'sym': {
        const font = wordAttribute(current, 'font')
        const char = wordAttribute(current, 'char')
        const mapped = symbolText(font, char)
        if (mapped === undefined) {
          addProblem(ctx.problems, {
            code: 'unsupported-content',
            part,
            detail: `symbol font "${font ?? ''}" char "${char ?? ''}" cannot be mapped`,
          })
        } else {
          text += mapped
        }
        break
      }
      case 'noBreakHyphen':
        text += '‑'
        break
      case 'softHyphen':
        text += '­'
        break
      case 'footnoteReference':
      case 'endnoteReference':
        text += noteMarker(
          current.localName === 'footnoteReference' ? 'footnote' : 'endnote',
          wordAttribute(current, 'id'),
          ctx,
          part,
        )
        break
      case 'r': {
        const visibility = resolveRunVisibility(ctx.styles, paragraphStyleId, current)
        if (visibility.problem !== undefined) {
          addProblem(ctx.problems, { code: 'invalid-reference', part, detail: visibility.problem })
        }
        if (visibility.hidden && !ctx.includeHidden) break
        pushReversed(pending, resolvedChildren(current))
        break
      }
      case 'del':
      case 'moveFrom':
      case 'rPr':
      case 'pPr':
      case 'delText':
        break
      default:
        pushReversed(pending, resolvedChildren(current))
    }
  }
  return text
}

/**
 * Read the numbering renderer of one part, creating it on first use.
 * @param ctx - shared extraction state.
 * @param part - the part whose story owns the counters.
 * @returns the renderer, or `undefined` when no numbering definitions were loaded.
 */
function numberingRendererFor(ctx: ProjectionContext, part: string): NumberingRenderer | undefined {
  if (ctx.numbering === undefined) return undefined
  let renderer = ctx.numberingRenderers.get(part)
  if (renderer === undefined) {
    renderer = new NumberingRenderer(ctx.numbering)
    ctx.numberingRenderers.set(part, renderer)
  }
  return renderer
}

/**
 * Project one paragraph's numbering prefix, visible text, heading level, and mark state.
 * @param paragraph - the `w:p` element.
 * @param ctx - shared extraction state.
 * @param part - the part name for diagnostics.
 * @returns the content, or `undefined` when the paragraph is moved from or empty.
 */
function paragraphContent(paragraph: XmlNode, ctx: ProjectionContext, part: string): ParagraphContent | undefined {
  const properties = paragraphProperties(paragraph)
  if (paragraphMarkRevision(properties, 'moveFrom')) return undefined
  const styleId = paragraphStyleId(properties)
  const numbering = resolveParagraphNumbering(ctx.styles, styleId, properties)
  if (numbering.problem !== undefined) {
    addProblem(ctx.problems, { code: 'invalid-reference', part, detail: numbering.problem })
  }
  let prefix = ''
  if (numbering.reference !== undefined) {
    const renderer = numberingRendererFor(ctx, part)
    if (renderer === undefined) {
      addProblem(ctx.problems, {
        code: 'invalid-reference',
        part,
        detail: 'paragraph numbering is referenced but no numbering definitions are available',
      })
    } else {
      const rendered = renderer.render(numbering.reference.numId, numbering.reference.ilvl)
      if (rendered.problem !== undefined) {
        addProblem(ctx.problems, { code: 'invalid-reference', part, detail: rendered.problem })
      }
      prefix = rendered.prefix
    }
  }
  const text = `${prefix}${elementsText(paragraph, ctx, part, styleId)}`
  if (text.trim() === '') return undefined
  return {
    text,
    headingLevel: paragraphHeadingLevel(properties),
    mergeNext: paragraphMarkRevision(properties, 'del'),
  }
}

/**
 * Merge consecutive raw lines whose paragraph mark is deleted.
 * @param raw - projected raw lines in document order.
 * @returns sections with merged paragraphs.
 */
function finalizeLines(raw: readonly RawLine[]): DocxSection[] {
  const merged: RawLine[] = []
  for (const line of raw) {
    const previous = merged[merged.length - 1]
    if (previous !== undefined && previous.mergeNext && previous.kind === 'paragraph' && line.kind === 'paragraph') {
      merged[merged.length - 1] = {
        text: previous.text + line.text,
        headingLevel: previous.headingLevel,
        kind: 'paragraph',
        mergeNext: line.mergeNext,
      }
      continue
    }
    merged.push(line)
  }
  return merged.map((line) => {
    const trimmed = line.text.trim()
    if (line.kind === 'paragraph' && line.headingLevel !== undefined) {
      return { text: `${HEADING_MARKER.repeat(line.headingLevel)} ${trimmed}`, headingLevel: line.headingLevel }
    }
    return { text: trimmed, headingLevel: line.headingLevel }
  })
}

/**
 * Append one paragraph line to a raw line list.
 * @param paragraph - the `w:p` element.
 * @param ctx - shared extraction state.
 * @param part - the part name for diagnostics.
 * @param lines - projected lines to append to.
 */
function pushParagraph(paragraph: XmlNode, ctx: ProjectionContext, part: string, lines: RawLine[]): void {
  const content = paragraphContent(paragraph, ctx, part)
  if (content === undefined) return
  lines.push({
    text: content.text,
    headingLevel: content.headingLevel,
    kind: 'paragraph',
    mergeNext: content.mergeNext,
  })
}

/**
 * Read one cell's paragraph texts, merged across deleted paragraph marks.
 * @param cell - the `w:tc` element.
 * @param ctx - shared extraction state.
 * @param part - the part name for diagnostics.
 * @returns the cell's texts joined by a space.
 */
function cellText(cell: XmlNode, ctx: ProjectionContext, part: string): string {
  const contents: ParagraphContent[] = []
  const pending: XmlNode[] = []
  pushReversed(pending, resolvedChildren(cell))
  while (pending.length > 0) {
    const current = pending.pop() as XmlNode
    if (current.namespace === WORD_NAMESPACE && current.localName === 'p') {
      const content = paragraphContent(current, ctx, part)
      if (content !== undefined) contents.push(content)
      continue
    }
    if (current.namespace !== WORD_NAMESPACE) continue
    if (SKIPPED_BLOCK_ELEMENTS.has(current.localName)) continue
    pushReversed(pending, resolvedChildren(current))
  }
  const merged: string[] = []
  let previous: ParagraphContent | undefined
  for (const content of contents) {
    if (previous?.mergeNext) {
      previous = { ...previous, text: previous.text + content.text, mergeNext: content.mergeNext }
      continue
    }
    if (previous !== undefined) merged.push(previous.text.trim())
    previous = content
  }
  if (previous !== undefined) merged.push(previous.text.trim())
  return merged.filter(text => text !== '').join(' ')
}

/**
 * Project the block-level paragraphs, tables, and altChunks under one element.
 * @param root - the element whose children are projected.
 * @param ctx - shared extraction state.
 * @param part - the part name for diagnostics.
 * @param lines - projected lines to append to.
 */
function collectLines(root: XmlNode, ctx: ProjectionContext, part: string, lines: RawLine[]): void {
  const pending: XmlNode[] = []
  pushReversed(pending, resolvedChildren(root))
  while (pending.length > 0) {
    const current = pending.pop() as XmlNode
    if (current.namespace !== WORD_NAMESPACE) continue
    if (current.localName === 'p') {
      pushParagraph(current, ctx, part, lines)
      continue
    }
    if (current.localName === 'tbl') {
      pushTable(current, ctx.problems, part, cell => cellText(cell, ctx, part), lines)
      continue
    }
    if (current.localName === 'altChunk') {
      pushAltChunk(current, ctx, part, lines)
      continue
    }
    if (SKIPPED_BLOCK_ELEMENTS.has(current.localName)) continue
    pushReversed(pending, resolvedChildren(current))
  }
}

/**
 * Project one XML part.
 * @param name - the part name for diagnostics.
 * @param data - the part bytes.
 * @param ctx - shared extraction state.
 * @returns the part's sections and any parse failure; unreadable parts project nothing.
 */
function projectPart(
  name: string,
  data: Uint8Array,
  ctx: ProjectionContext,
): { readonly sections: DocxSection[]; readonly problem: DocxProblem | undefined } {
  const parsed = parseXmlPart(name, data)
  if (parsed.root === undefined) return { sections: [], problem: parsed.problem }
  const lines: RawLine[] = []
  collectLines(parsed.root, ctx, name, lines)
  return { sections: finalizeLines(lines), problem: undefined }
}

/**
 * Project one part and record its failure.
 * @param name - the part name.
 * @param data - the part bytes.
 * @param ctx - shared extraction state.
 * @param problems - problem list to append to.
 * @returns the part's sections.
 */
function projectedLines(
  name: string,
  data: Uint8Array,
  ctx: ProjectionContext,
  problems: DocxProblem[],
): readonly DocxSection[] {
  const projected = projectPart(name, data, ctx)
  if (projected.problem !== undefined) addProblem(problems, projected.problem)
  return projected.sections
}

/**
 * Project every header or footer part of an archive.
 * @param entries - the archive entries.
 * @param prefix - part-name prefix selecting the group.
 * @param ctx - shared extraction state.
 * @param problems - problem list to append to.
 * @returns the group's lines, in archive order.
 */
function groupedLines(
  entries: readonly ZipEntry[],
  prefix: string,
  ctx: ProjectionContext,
  problems: DocxProblem[],
): readonly DocxSection[] {
  return entries
    .filter(entry => entry.name.startsWith(prefix) && entry.name.endsWith(XML_PART_SUFFIX))
    .flatMap(entry => projectedLines(entry.name, entry.data, ctx, problems))
}

/**
 * Resolve one auxiliary part through its relationship, falling back to a conventional name.
 * @param kind - relationship kind.
 * @param defaultPart - conventional part name, or `undefined` when relationship-only.
 * @param relationships - main document relationships.
 * @param entries - archive entries.
 * @param problems - problem list to append to.
 * @returns the resolved part and entry, or `undefined` when absent or unresolvable.
 */
function auxiliaryPart(
  kind: string,
  defaultPart: string | undefined,
  relationships: RelationshipIndex,
  entries: ReadonlyMap<string, ZipEntry>,
  problems: DocxProblem[],
): AuxiliaryPart | undefined {
  const declared = relationships.byKind.get(kind)
  if (declared !== undefined) {
    const relationship = singleRelationship(relationships, kind, DOCUMENT_RELS_PART, problems)
    if (relationship === undefined) return undefined
    const target = resolveRelationshipTarget(DOCUMENT_PART, relationship.target)
    if (target === undefined) {
      addProblem(problems, {
        code: 'invalid-reference',
        part: DOCUMENT_RELS_PART,
        detail: `the "${kind}" relationship target "${relationship.target}" escapes the package`,
      })
      return undefined
    }
    const entry = entries.get(target)
    if (entry === undefined) {
      addProblem(problems, {
        code: 'invalid-reference',
        part: DOCUMENT_RELS_PART,
        detail: `the "${kind}" relationship target "${target}" is missing`,
      })
      return undefined
    }
    return { part: target, entry }
  }
  if (defaultPart === undefined) return undefined
  const entry = entries.get(defaultPart)
  return entry === undefined ? undefined : { part: defaultPart, entry }
}

/**
 * Parse one notes part into stored definitions.
 * @param root - the parsed root element.
 * @param rootName - expected root local name such as `footnotes`.
 * @param noteName - note local name such as `footnote`.
 * @param part - the part name for diagnostics.
 * @param problems - problem list to append to.
 * @returns stored definitions keyed by note id.
 */
function parseNotes(
  root: XmlNode,
  rootName: string,
  noteName: string,
  part: string,
  problems: DocxProblem[],
): Map<string, StoredNote> {
  const notes = new Map<string, StoredNote>()
  if (!isWordElement(root, rootName)) {
    addProblem(problems, {
      code: 'invalid-structure',
      part,
      detail: `the notes part root is not w:${rootName}`,
    })
    return notes
  }
  for (const note of wordChildren(root, noteName)) {
    const id = wordAttribute(note, 'id')
    const type = wordAttribute(note, 'type')
    if (id === undefined || !/^\d+$/u.test(id) || Number(id) === 0) continue
    if (type === 'separator' || type === 'continuationSeparator' || type === 'continuationNotice') continue
    if (notes.has(id)) {
      addProblem(problems, {
        code: 'invalid-reference',
        part,
        detail: `${noteName} id "${id}" is defined more than once`,
      })
      continue
    }
    notes.set(id, { node: note, part })
  }
  return notes
}

/**
 * Append the referenced notes of one family after the body.
 * @param state - reference state of the note family.
 * @param ctx - shared extraction state.
 * @param sections - section list to append to.
 */
function appendNoteSections(state: NoteState, ctx: ProjectionContext, sections: DocxSection[]): void {
  if (state.order.length === 0) return
  sections.push({ text: state.label, headingLevel: undefined })
  let index = 0
  while (index < state.order.length) {
    const entry = state.order[index] as NoteOrderEntry
    const stored = state.notes.get(entry.id) as StoredNote
    const lines: RawLine[] = []
    collectLines(stored.node, ctx, stored.part, lines)
    const text = finalizeLines(lines).map(line => line.text).filter(value => value !== '').join(' ')
    if (text !== '') sections.push({ text: `${String(entry.number)}. ${text}`, headingLevel: undefined })
    index += 1
  }
}

/**
 * Build the empty relationship index used when no `.rels` part exists.
 * @returns an index with no relationships.
 */
function emptyRelationships(): RelationshipIndex {
  return { byId: new Map(), byKind: new Map() }
}

/**
 * Project a DOCX package into text.
 * @param bytes - the package bytes.
 * @param limits - entry-count and uncompressed-byte budgets the archive read must stay within.
 * @param options - projection options; hidden text is excluded by default.
 * @returns the projected text, its sections, and every recoverable failure the archive or a part reported.
 */
export function extractDocxText(
  bytes: Uint8Array,
  limits: ZipReadLimits,
  options: DocxExtractOptions = {},
): DocxTextResult {
  const archive = readZip(bytes, limits)
  const problems = [...archive.problems]
  const entries = new Map(archive.entries.map(entry => [entry.name, entry]))
  let relationships = emptyRelationships()
  const relsEntry = entries.get(DOCUMENT_RELS_PART)
  if (relsEntry !== undefined) {
    const parsed = parseXmlPart(DOCUMENT_RELS_PART, relsEntry.data)
    if (parsed.root === undefined) addProblem(problems, parsed.problem)
    else relationships = parseRelationships(DOCUMENT_RELS_PART, parsed.root, problems)
  }

  const stylesPart = auxiliaryPart('styles', DEFAULT_STYLES_PART, relationships, entries, problems)
  let styles: DocxStyles | undefined
  if (stylesPart !== undefined) {
    const parsed = parseXmlPart(stylesPart.part, stylesPart.entry.data)
    if (parsed.root === undefined) addProblem(problems, parsed.problem)
    else styles = parseStyles(parsed.root)
  }

  const numberingPart = auxiliaryPart('numbering', DEFAULT_NUMBERING_PART, relationships, entries, problems)
  let numbering: DocxNumbering | undefined
  if (numberingPart !== undefined) {
    const parsed = parseXmlPart(numberingPart.part, numberingPart.entry.data)
    if (parsed.root === undefined) addProblem(problems, parsed.problem)
    else numbering = parseNumbering(parsed.root)
  }

  const noteStates = new Map<string, NoteState>()
  const noteKinds: readonly (readonly [string, string, string, string, string])[] = [
    ['footnote', 'footnotes', 'footnote', FOOTNOTE_PART_LABEL, '[脚注 '],
    ['endnote', 'endnotes', 'endnote', ENDNOTE_PART_LABEL, '[尾注 '],
  ]
  for (const [kind, rootName, noteName, label, markerPrefix] of noteKinds) {
    let notes = new Map<string, StoredNote>()
    const part = auxiliaryPart(rootName, undefined, relationships, entries, problems)
    if (part !== undefined) {
      const parsed = parseXmlPart(part.part, part.entry.data)
      if (parsed.root === undefined) addProblem(problems, parsed.problem)
      else notes = parseNotes(parsed.root, rootName, noteName, part.part, problems)
    }
    noteStates.set(kind, { label, markerPrefix, notes, numbers: new Map(), order: [] })
  }

  const ctx: ProjectionContext = {
    styles,
    numbering,
    numberingRenderers: new Map(),
    relationships,
    entries,
    problems,
    includeHidden: options.includeHidden ?? false,
    notes: noteStates,
    altChunks: new Map(),
  }

  const document = entries.get(DOCUMENT_PART)
  if (document === undefined) {
    addProblem(problems, { code: 'missing-document', detail: `the archive holds no ${DOCUMENT_PART} part` })
  }
  const body = document === undefined ? [] : projectedLines(DOCUMENT_PART, document.data, ctx, problems)
  const header = groupedLines(archive.entries, HEADER_PART_PREFIX, ctx, problems)
  const footer = groupedLines(archive.entries, FOOTER_PART_PREFIX, ctx, problems)

  const sections: DocxSection[] = []
  if (header.length > 0) sections.push({ text: HEADER_PART_LABEL, headingLevel: undefined }, ...header)
  sections.push(...body)
  for (const state of noteStates.values()) appendNoteSections(state, ctx, sections)
  if (footer.length > 0) sections.push({ text: FOOTER_PART_LABEL, headingLevel: undefined }, ...footer)

  const text = sections.map(section => section.text).join('\n\n')
  if (text === '') addProblem(problems, { code: 'no-text', detail: 'no paragraph text was projected' })
  return { text, sections, problems }
}
