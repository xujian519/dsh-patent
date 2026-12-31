/**
 * Numbering-part parsing and automatic list-prefix rendering. Word stores list
 * definitions in `word/numbering.xml` and marks paragraphs with `w:numPr`; the
 * prefix is never written into `w:t`, so projecting it requires applying the
 * level format, counters, overrides, and bullet symbols here.
 */

import {
  firstWordChild,
  wordAttribute,
  wordChildren,
} from './docx-xml.ts'
import type { XmlNode } from './xml.ts'

/** One numbering level definition. */
export interface NumberingLevel {
  /** Number format such as decimal, lowerLetter, upperRoman, bullet, or none. */
  readonly numFmt: string
  /** First value this level counts from. */
  readonly start: number
  /** Level text template with `%n` references to higher levels. */
  readonly lvlText: string
  /** Suffix between prefix and paragraph text: tab, space, or nothing. */
  readonly suff: string
}

/** One `w:lvlOverride` entry of a numbering instance. */
export interface LevelOverride {
  /** Restart value applied when this level's counter is created. */
  readonly startOverride: number | undefined
  /** Replacement level definition, when the override carries one. */
  readonly level: NumberingLevel | undefined
}

/** One `w:num` instance mapping a numbering id to an abstract definition. */
export interface NumberingInstance {
  /** The abstract numbering definition this instance points at. */
  readonly abstractNumId: string
  /** Per-level overrides keyed by level index. */
  readonly overrides: ReadonlyMap<number, LevelOverride>
}

/** Parsed numbering definitions. */
export interface DocxNumbering {
  /** Abstract definitions keyed by abstract numbering id. */
  readonly abstracts: ReadonlyMap<string, ReadonlyMap<number, NumberingLevel>>
  /** Numbering instances keyed by numbering id. */
  readonly instances: ReadonlyMap<string, NumberingInstance>
}

/** Result of rendering one paragraph's numbering prefix. */
export interface NumberingPrefixResult {
  /** Rendered prefix including its suffix, or empty when the paragraph is unnumbered. */
  readonly prefix: string
  /** Failure detail when a numbering reference could not be resolved. */
  readonly problem: string | undefined
}

/** Private-use bullet characters Word emits for Symbol and Wingdings bullets. */
const PRIVATE_USE_BULLET = /[-]/u

/** Roman numeral values in descending order. */
const ROMAN_VALUES: readonly (readonly [number, string])[] = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
]

/**
 * Parse a non-negative integer attribute value.
 * @param value - the raw attribute value.
 * @param fallback - value used when the attribute is absent or invalid.
 * @returns the parsed integer or the fallback.
 */
function parseInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || !/^\d+$/u.test(value)) return fallback
  return Number(value)
}

/**
 * Parse one `w:lvl` element.
 * @param node - the level element.
 * @returns the level index and its definition, or `undefined` when the level index is missing.
 */
function parseLevel(node: XmlNode): { readonly ilvl: number; readonly level: NumberingLevel } | undefined {
  const ilvlText = wordAttribute(node, 'ilvl')
  if (ilvlText === undefined || !/^\d+$/u.test(ilvlText)) return undefined
  const format = firstWordChild(node, 'numFmt')
  const start = firstWordChild(node, 'start')
  const text = firstWordChild(node, 'lvlText')
  const suffix = firstWordChild(node, 'suff')
  return {
    ilvl: Number(ilvlText),
    level: {
      numFmt: format === undefined ? 'decimal' : wordAttribute(format, 'val') ?? 'decimal',
      start: parseInteger(start === undefined ? undefined : wordAttribute(start, 'val'), 1),
      lvlText: text === undefined ? '' : wordAttribute(text, 'val') ?? '',
      suff: suffix === undefined ? 'tab' : wordAttribute(suffix, 'val') ?? 'tab',
    },
  }
}

/**
 * Parse the numbering part.
 * @param root - the root element of `word/numbering.xml`.
 * @returns the abstract definitions and numbering instances.
 */
export function parseNumbering(root: XmlNode): DocxNumbering {
  const abstracts = new Map<string, Map<number, NumberingLevel>>()
  for (const abstract of wordChildren(root, 'abstractNum')) {
    const id = wordAttribute(abstract, 'abstractNumId')
    if (id === undefined) continue
    const levels = new Map<number, NumberingLevel>()
    for (const node of wordChildren(abstract, 'lvl')) {
      const parsed = parseLevel(node)
      if (parsed !== undefined) levels.set(parsed.ilvl, parsed.level)
    }
    abstracts.set(id, levels)
  }
  const instances = new Map<string, NumberingInstance>()
  for (const num of wordChildren(root, 'num')) {
    const id = wordAttribute(num, 'numId')
    const abstractNode = firstWordChild(num, 'abstractNumId')
    const abstractNumId = abstractNode === undefined ? undefined : wordAttribute(abstractNode, 'val')
    if (id === undefined || abstractNumId === undefined) continue
    const overrides = new Map<number, LevelOverride>()
    for (const overrideNode of wordChildren(num, 'lvlOverride')) {
      const ilvlText = wordAttribute(overrideNode, 'ilvl')
      if (ilvlText === undefined || !/^\d+$/u.test(ilvlText)) continue
      const startNode = firstWordChild(overrideNode, 'startOverride')
      const levelNode = firstWordChild(overrideNode, 'lvl')
      overrides.set(Number(ilvlText), {
        startOverride: startNode === undefined
          ? undefined
          : parseInteger(wordAttribute(startNode, 'val'), 0),
        level: levelNode === undefined ? undefined : parseLevel(levelNode)?.level,
      })
    }
    instances.set(id, { abstractNumId, overrides })
  }
  return { abstracts, instances }
}

/**
 * Convert a positive counter to bijective letters (a..z, aa..).
 * @param value - the counter.
 * @returns the letter sequence.
 */
function toLetters(value: number): string {
  let remaining = value
  let letters = ''
  while (remaining > 0) {
    const index = (remaining - 1) % 26
    letters = String.fromCharCode(97 + index) + letters
    remaining = Math.floor((remaining - 1) / 26)
  }
  return letters
}

/**
 * Convert a counter to Roman numerals.
 * @param value - the counter.
 * @returns the lower-case Roman numeral, or the decimal string when non-positive.
 */
function toRoman(value: number): string {
  if (value <= 0) return String(value)
  let remaining = value
  let result = ''
  for (const [amount, numeral] of ROMAN_VALUES) {
    while (remaining >= amount) {
      result += numeral
      remaining -= amount
    }
  }
  return result
}

/**
 * Format one counter under a numbering format.
 * @param value - the counter value.
 * @param numFmt - the format name.
 * @returns the formatted counter.
 */
function formatCounter(value: number, numFmt: string): string {
  switch (numFmt) {
    case 'lowerLetter':
      return toLetters(value)
    case 'upperLetter':
      return toLetters(value).toUpperCase()
    case 'lowerRoman':
      return toRoman(value)
    case 'upperRoman':
      return toRoman(value).toUpperCase()
    case 'none':
      return ''
    case 'bullet':
      return ''
    default:
      return String(value)
  }
}

/**
 * Render a bullet level's visible symbol.
 * @param lvlText - the level text declared by the definition.
 * @returns a readable bullet symbol.
 */
function bulletSymbol(lvlText: string): string {
  if (lvlText === '') return '•'
  if (PRIVATE_USE_BULLET.test(lvlText)) return '•'
  return lvlText
}

/**
 * Stateful numbering renderer maintaining one counter table per numbering instance.
 */
export class NumberingRenderer {
  /** Level counters keyed by numbering id, then level index. */
  private readonly counters = new Map<string, Map<number, number>>()

  /**
   * @param numbering - parsed numbering definitions.
   */
  constructor(private readonly numbering: DocxNumbering) {}

  /**
   * Resolve one level definition taking the instance override into account.
   * @param instance - the numbering instance.
   * @param ilvl - the level index.
   * @returns the effective level and override, or `undefined` when undefined.
   */
  private levelOf(
    instance: NumberingInstance,
    ilvl: number,
  ): { readonly level: NumberingLevel; readonly override: LevelOverride | undefined } | undefined {
    const override = instance.overrides.get(ilvl)
    const level = override?.level ?? this.numbering.abstracts.get(instance.abstractNumId)?.get(ilvl)
    return level === undefined ? undefined : { level, override }
  }

  /**
   * Compute the initial counter of a level.
   * @param level - the effective level.
   * @param override - its override, when present.
   * @returns the start value.
   */
  private startOf(level: NumberingLevel, override: LevelOverride | undefined): number {
    return override?.startOverride ?? level.start
  }

  /**
   * Render one paragraph's numbering prefix and advance its counters.
   * @param numId - the numbering instance id.
   * @param ilvl - the zero-based level index.
   * @returns the prefix and any failure detail.
   */
  render(numId: string, ilvl: number): NumberingPrefixResult {
    const instance = this.numbering.instances.get(numId)
    if (instance === undefined) return { prefix: '', problem: `numbering id "${numId}" is not defined` }
    const selected = this.levelOf(instance, ilvl)
    if (selected === undefined) {
      return { prefix: '', problem: `numbering id "${numId}" has no level ${String(ilvl)}` }
    }
    let table = this.counters.get(numId)
    if (table === undefined) {
      table = new Map()
      this.counters.set(numId, table)
    }
    const start = this.startOf(selected.level, selected.override)
    const previous = table.get(ilvl)
    const value = previous === undefined ? start : previous + 1
    table.set(ilvl, value)
    for (const key of [...table.keys()]) {
      if (key > ilvl) table.delete(key)
    }
    if (selected.level.numFmt === 'bullet') {
      return { prefix: `${bulletSymbol(selected.level.lvlText)}${selected.level.suff === 'nothing' ? '' : ' '}`, problem: undefined }
    }
    if (selected.level.numFmt === 'none') return { prefix: '', problem: undefined }
    let problem: string | undefined
    const rendered = selected.level.lvlText.replace(/%([1-9])/gu, (_match, digit: string) => {
      const levelIndex = Number(digit) - 1
      const referenced = this.levelOf(instance, levelIndex)
      if (referenced === undefined) {
        problem ??= `numbering id "${numId}" references missing level ${String(levelIndex)}`
        return String(table.get(levelIndex) ?? 1)
      }
      const referencedStart = this.startOf(referenced.level, referenced.override)
      const counter = table.get(levelIndex) ?? referencedStart
      return formatCounter(counter, referenced.level.numFmt)
    })
    const suffix = selected.level.suff === 'nothing' ? '' : ' '
    return { prefix: `${rendered}${suffix}`, problem }
  }
}
