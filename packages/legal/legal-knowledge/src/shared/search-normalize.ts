/**
 * Shared search-text normalization for the legal knowledge engines.
 *
 * SQLite and in-memory backends must compare the same normalized form: NFKC
 * width folding, removal of invisible zero-width/format characters, and case
 * folding. The SQLite backends bind this function as `__dsh_legal_norm` so
 * stored columns and query terms pass through one implementation.
 * @module @deepseek-ai/dsh-legal-knowledge/shared/search-normalize
 */

/** Invisible format characters that carry no searchable word boundary. */
const IGNORABLE_CHARACTERS = new RegExp(
  '[\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180F'
  + '\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\uFEFF\\uFFF0-\\uFFF8]',
  'g',
)

const CASE_LETTER = /^[a-z]$/
const ASCII_ALNUM = /^[a-z0-9]$/

function isAsciiDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9'
}

function isAsciiLetter(char: string | undefined): boolean {
  return char !== undefined && CASE_LETTER.test(char)
}

function isAsciiAlnum(char: string | undefined): boolean {
  return char !== undefined && ASCII_ALNUM.test(char)
}

function isSeparator(char: string): boolean {
  if (/\s/u.test(char)) return true
  return [
    '?', '!', ',', ';', ':', '\'', '"', '“', '”', '‘', '’', '[', ']', '{', '}',
    '<', '>', '《', '》', '〈', '〉', '。', '，', '、', '；', '：', '？', '！', '…',
    '—', '–', '·', '•', '|', '\\', '~', '^', '*', '=', '&', '$', '#', '@',
  ].includes(char)
}

function startsCaseNumber(chars: readonly string[], index: number): boolean {
  return chars[index] === '('
    && isAsciiDigit(chars[index + 1])
    && isAsciiDigit(chars[index + 2])
    && isAsciiDigit(chars[index + 3])
    && isAsciiDigit(chars[index + 4])
    && chars[index + 5] === ')'
}

/**
 * Normalize text for search matching while leaving display strings untouched.
 * @param value - raw query, filter, or stored searchable text.
 * @returns NFKC-folded, zero-width-stripped, lowercase search text.
 */
export function normalizeSearchText(value: string): string {
  return value
    .replaceAll('\u0000', '')
    .normalize('NFKC')
    .replace(IGNORABLE_CHARACTERS, '')
    .toLowerCase()
}

/**
 * Normalize a SQLite column value for the registered SQL helper.
 * @param value - column value supplied by SQLite.
 * @returns normalized text.
 */
export function normalizeSqlColumnValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return normalizeSearchText(value)
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return normalizeSearchText(String(value))
  }
  return ''
}

/**
 * Resolve an optional string filter: undefined and blank strings mean no filter.
 * @param value - caller-supplied filter value.
 * @returns the original non-blank value, or undefined.
 */
export function normalizeFilterValue(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return value.trim() === '' ? undefined : value
}

/**
 * Split normalized query text into search terms.
 *
 * Terminal punctuation separates terms, while decimal points, dates, versions,
 * percentages, `C++`, `.NET`, and case numbers keep their internal punctuation.
 * Terms are lowercased, deduplicated in first-occurrence order, and may be one
 * character long so a meaningful single CJK term still matches.
 * @param query - raw query text.
 * @returns normalized unique search terms.
 */
export function extractNormalizedSearchTerms(query: string): string[] {
  const normalized = normalizeSearchText(query).trim()
  if (normalized === '') return []
  const chars = Array.from(normalized)
  const terms: string[] = []
  const seen = new Set<string>()
  let token: string[] = []

  const flush = (): void => {
    if (token.length === 0) return
    const term = token.join('').trim()
    token = []
    if (term === '' || seen.has(term)) return
    seen.add(term)
    terms.push(term)
  }

  for (const [index, char] of chars.entries()) {
    const previousInput = chars[index - 1]
    const nextInput = chars[index + 1]
    if (char === '(') {
      if (token.length === 0 && startsCaseNumber(chars, index)) {
        token.push(char)
      } else {
        flush()
      }
      continue
    }
    if (char === ')') {
      if (token.length > 0 && token[0] === '(') token.push(char)
      else flush()
      continue
    }
    if (char === '.') {
      const previous = token[token.length - 1]
      if (token.length === 0 && isAsciiLetter(nextInput)) {
        token.push(char)
      } else if (isAsciiAlnum(previous) && isAsciiAlnum(nextInput)) {
        token.push(char)
      } else {
        flush()
      }
      continue
    }
    if (char === '-') {
      const previous = token[token.length - 1]
      if (isAsciiAlnum(previous) && isAsciiAlnum(nextInput)) token.push(char)
      else flush()
      continue
    }
    if (char === '+') {
      if (token.length > 0 && /[a-z]/.test(token.join('')) && (previousInput === '+' || nextInput === '+')) {
        token.push(char)
      } else {
        flush()
      }
      continue
    }
    if (char === '%') {
      if (token.length > 0) token.push(char)
      else flush()
      continue
    }
    if (char === '/') {
      if (token.length > 0 && isAsciiDigit(previousInput) && isAsciiDigit(nextInput)) token.push(char)
      else flush()
      continue
    }
    if (isSeparator(char)) {
      flush()
      continue
    }
    token.push(char)
  }
  flush()
  return terms
}

/**
 * Build an escaped SQL LIKE pattern from normalized search text.
 * @param keyword - raw keyword or term.
 * @returns a `%...%` pattern with `%`, `_`, and backslash escaped.
 */
export function normalizedLikePattern(keyword: string): string {
  const normalized = normalizeSearchText(keyword)
  return `%${normalized.replace(/[%_\\]/g, match => `\\${match}`)}%`
}
