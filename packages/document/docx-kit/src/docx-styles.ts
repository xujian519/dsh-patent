/**
 * Style-part resolution for the two style-dependent projection rules: whether a
 * run is hidden (`w:vanish`) and which numbering a paragraph inherits from its
 * paragraph style. Styles inherit through `w:basedOn`; a broken reference fails
 * closed for visibility and is reported as a problem instead of guessed.
 */

import {
  firstWordChild,
  wordAttribute,
  wordChildren,
} from './docx-xml.ts'
import type { XmlNode } from './xml.ts'

/** Resolved properties of one style definition. */
export interface StyleEntry {
  /** Style this one inherits from, when named. */
  readonly basedOn: string | undefined
  /** Explicit vanish value, or `undefined` to inherit. */
  readonly vanish: boolean | undefined
  /** Explicit numbering id, or `undefined` to inherit. */
  readonly numId: string | undefined
  /** Explicit numbering level of this style's numbering reference. */
  readonly ilvl: number | undefined
}

/** Parsed style definitions plus the document-wide run default. */
export interface DocxStyles {
  /** Definitions keyed by style id. */
  readonly styles: ReadonlyMap<string, StyleEntry>
  /** Vanish value declared by `w:docDefaults`, when present. */
  readonly defaultVanish: boolean | undefined
}

/** One effective numbering reference of a paragraph. */
export interface NumberingReference {
  /** Numbering instance id. */
  readonly numId: string
  /** Zero-based numbering level. */
  readonly ilvl: number
}

/** Result of resolving a paragraph's inherited numbering. */
export interface ParagraphNumberingResult {
  /** Effective numbering reference, absent when the paragraph is not numbered. */
  readonly reference: NumberingReference | undefined
  /** Failure detail when the style chain could not be resolved. */
  readonly problem: string | undefined
}

/** Result of resolving a run's effective visibility. */
export interface RunVisibilityResult {
  /** Whether the run is hidden in the final visible view. */
  readonly hidden: boolean
  /** Failure detail when a referenced style could not be resolved. */
  readonly problem: string | undefined
}

/**
 * Read the vanish value of one `w:rPr`.
 * @param properties - the `w:rPr` element.
 * @returns the explicit boolean, or `undefined` when the property is absent.
 */
function vanishOf(properties: XmlNode): boolean | undefined {
  const vanish = firstWordChild(properties, 'vanish')
  if (vanish === undefined) return undefined
  const value = wordAttribute(vanish, 'val')
  if (value === undefined) return true
  return value !== '0' && value !== 'false' && value !== 'off'
}

/**
 * Parse one numbering level value.
 * @param node - the `w:ilvl` element.
 * @returns the non-negative integer level, or `undefined` when absent or invalid.
 */
function parseLevel(node: XmlNode | undefined): number | undefined {
  if (node === undefined) return undefined
  const value = wordAttribute(node, 'val')
  if (value === undefined || !/^\d+$/u.test(value)) return undefined
  return Number(value)
}

/**
 * Read the numbering properties directly declared by one `w:pPr`.
 * @param properties - the `w:pPr` element, when present.
 * @returns the declared id and level, or `undefined` when the paragraph declares no numbering.
 */
function readNumberingProperties(properties: XmlNode | undefined): { numId: string | undefined; ilvl: number | undefined } | undefined {
  if (properties === undefined) return undefined
  const numbering = firstWordChild(properties, 'numPr')
  if (numbering === undefined) return undefined
  const numIdNode = firstWordChild(numbering, 'numId')
  const ilvlNode = firstWordChild(numbering, 'ilvl')
  return {
    numId: numIdNode === undefined ? undefined : wordAttribute(numIdNode, 'val'),
    ilvl: parseLevel(ilvlNode),
  }
}

/**
 * Parse the styles part.
 * @param root - the root element of `word/styles.xml`.
 * @returns the style definitions and default vanish value.
 */
export function parseStyles(root: XmlNode): DocxStyles {
  const styles = new Map<string, StyleEntry>()
  let defaultVanish: boolean | undefined
  for (const node of wordChildren(root, 'docDefaults')) {
    const runDefault = firstWordChild(node, 'rPrDefault')
    const properties = runDefault === undefined ? undefined : firstWordChild(runDefault, 'rPr')
    if (properties !== undefined) defaultVanish = vanishOf(properties)
  }
  for (const style of wordChildren(root, 'style')) {
    const id = wordAttribute(style, 'styleId')
    if (id === undefined) continue
    const basedOnNode = firstWordChild(style, 'basedOn')
    const runProperties = firstWordChild(style, 'rPr')
    const numbering = readNumberingProperties(firstWordChild(style, 'pPr'))
    styles.set(id, {
      basedOn: basedOnNode === undefined ? undefined : wordAttribute(basedOnNode, 'val'),
      vanish: runProperties === undefined ? undefined : vanishOf(runProperties),
      numId: numbering?.numId,
      ilvl: numbering?.ilvl,
    })
  }
  return { styles, defaultVanish }
}

/**
 * Resolve one style id through its `w:basedOn` chain.
 * @param styles - parsed styles, when the package has a styles part.
 * @param styleId - the referenced style id.
 * @returns the chain in precedence order and any broken-reference detail.
 */
function styleChain(styles: DocxStyles | undefined, styleId: string): { entries: readonly StyleEntry[]; problem: string | undefined } {
  if (styles === undefined || !styles.styles.has(styleId)) {
    return { entries: [], problem: `style "${styleId}" is not defined` }
  }
  const entries: StyleEntry[] = []
  const seen = new Set<string>()
  let current: string | undefined = styleId
  while (current !== undefined) {
    if (seen.has(current)) return { entries, problem: `style "${styleId}" has a cyclic basedOn chain` }
    seen.add(current)
    const entry = styles.styles.get(current)
    if (entry === undefined) {
      return { entries, problem: `style "${styleId}" inherits from undefined style "${current}"` }
    }
    entries.push(entry)
    current = entry.basedOn
  }
  return { entries, problem: undefined }
}

/**
 * Read one style's explicit vanish value, if any.
 * @param entries - style chain in precedence order.
 * @returns the first explicit vanish value, or `undefined`.
 */
function inheritVanish(entries: readonly StyleEntry[]): boolean | undefined {
  for (const entry of entries) {
    if (entry.vanish !== undefined) return entry.vanish
  }
  return undefined
}

/**
 * Resolve the vanish value one style chain declares.
 * @param styles - parsed styles, when the package has a styles part.
 * @param styleId - the referenced style id.
 * @returns the resolved visibility, or `undefined` when the chain declares no vanish.
 */
function styleVanish(styles: DocxStyles | undefined, styleId: string): RunVisibilityResult | undefined {
  const chain = styleChain(styles, styleId)
  if (chain.problem !== undefined) return { hidden: true, problem: chain.problem }
  const inherited = inheritVanish(chain.entries)
  return inherited === undefined ? undefined : { hidden: inherited, problem: undefined }
}

/**
 * Resolve whether a run is hidden in the final visible view.
 * @param styles - parsed styles, when the package has a styles part.
 * @param paragraphStyleId - the paragraph's style id, when named.
 * @param run - the `w:r` element.
 * @returns the effective visibility and any broken style-reference detail.
 */
export function resolveRunVisibility(
  styles: DocxStyles | undefined,
  paragraphStyleId: string | undefined,
  run: XmlNode,
): RunVisibilityResult {
  const properties = firstWordChild(run, 'rPr')
  if (properties !== undefined) {
    const direct = vanishOf(properties)
    if (direct !== undefined) return { hidden: direct, problem: undefined }
    const runStyleNode = firstWordChild(properties, 'rStyle')
    const runStyleId = runStyleNode === undefined ? undefined : wordAttribute(runStyleNode, 'val')
    if (runStyleId !== undefined) {
      const resolved = styleVanish(styles, runStyleId)
      if (resolved !== undefined) return resolved
    }
  }
  if (paragraphStyleId !== undefined) {
    const resolved = styleVanish(styles, paragraphStyleId)
    if (resolved !== undefined) return resolved
  }
  return { hidden: styles?.defaultVanish ?? false, problem: undefined }
}

/**
 * Resolve a paragraph's effective numbering from direct properties or its style chain.
 * @param styles - parsed styles, when the package has a styles part.
 * @param paragraphStyleId - the paragraph's style id, when named.
 * @param properties - the paragraph's `w:pPr`, when present.
 * @returns the numbering reference and any broken style-reference detail.
 */
export function resolveParagraphNumbering(
  styles: DocxStyles | undefined,
  paragraphStyleId: string | undefined,
  properties: XmlNode | undefined,
): ParagraphNumberingResult {
  const direct = readNumberingProperties(properties)
  if (direct?.numId === '0') return { reference: undefined, problem: undefined }
  if (direct?.numId !== undefined) {
    return { reference: { numId: direct.numId, ilvl: direct.ilvl ?? 0 }, problem: undefined }
  }
  if (paragraphStyleId === undefined) return { reference: undefined, problem: undefined }
  const chain = styleChain(styles, paragraphStyleId)
  if (chain.problem !== undefined) return { reference: undefined, problem: chain.problem }
  for (const entry of chain.entries) {
    if (entry.numId === undefined) continue
    if (entry.numId === '0') return { reference: undefined, problem: undefined }
    return { reference: { numId: entry.numId, ilvl: entry.ilvl ?? 0 }, problem: undefined }
  }
  return { reference: undefined, problem: undefined }
}
