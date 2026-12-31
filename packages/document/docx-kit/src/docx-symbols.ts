/**
 * Symbol-font projection for `w:sym` runs. Word stores a symbol as a hex code
 * point in a named font; Symbol and Wingdings use legacy font encodings rather
 * than Unicode, so the mapping below converts the common glyphs and reports any
 * code or font this table cannot map instead of silently dropping it.
 */

/** Adobe Symbol encoding at 0x20-0x7E. */
const SYMBOL_LOW = ' !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼'

/** Adobe Symbol encoding at 0xA0-0xFE; the final slot `0xF0` is unassigned. */
const SYMBOL_HIGH = '€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…|—↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪\0〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭'

/** Wingdings glyph codes used for bullets, arrows, chevrons, and common list marks. */
const WINGDINGS: ReadonlyMap<number, string> = new Map([
  [0x6c, '●'],
  [0x6e, '■'],
  [0x71, '❑'],
  [0x75, '◆'],
  [0x76, '❖'],
  [0x4f, '➢'],
  [0x55, '➢'],
  [0xfc, '✓'],
  [0xa7, '▪'],
  [0x6f, '❍'],
  [0x70, '□'],
  [0x77, '⬥'],
  [0xdc, '➢'],
  [0xe0, '➔'],
  [0xe8, '➜'],
  [0xde, '➝'],
  [0xf0, '⇨'],
  [0xaa, '✦'],
  [0xa8, '◻'],
  [0x3a, '🖥'],
])

/**
 * Project one `w:sym` element's font and character code to readable Unicode.
 * @param font - the `w:font` value.
 * @param char - the `w:char` hexadecimal value.
 * @returns the mapped text, or `undefined` when the font or code has no mapping.
 */
export function symbolText(font: string | undefined, char: string | undefined): string | undefined {
  if (font === undefined || char === undefined || !/^[0-9a-fA-F]{1,6}$/u.test(char)) return undefined
  const codePoint = Number.parseInt(char, 16)
  const byte = codePoint >= 0xf000 && codePoint <= 0xf0ff ? codePoint & 0xff : codePoint
  if (byte > 0xff) return undefined
  const normalized = font.trim().toLowerCase()
  if (normalized === 'symbol') {
    if (byte >= 0xa0 && byte <= 0xfe) {
      const mapped = SYMBOL_HIGH.charAt(byte - 0xa0)
      return mapped === '\0' ? undefined : mapped
    }
    if (byte >= 0x20 && byte <= 0x7e) return SYMBOL_LOW.charAt(byte - 0x20)
    return undefined
  }
  if (normalized === 'wingdings') return WINGDINGS.get(byte)
  return undefined
}
