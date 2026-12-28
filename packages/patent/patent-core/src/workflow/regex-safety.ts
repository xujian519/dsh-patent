/**
 * Workflow regex safety checks shared with rule validation.
 *
 * Rejects nested quantifiers and overlapping alternation prefixes that can make
 * synchronous `RegExp.exec` over model output take exponential time.
 * @module @deepseek-ai/dsh-patent-core/workflow/regex-safety
 */

/**
 * Whether a regex pattern contains nested quantifiers or ambiguous alternation.
 * `(a|b)+` and fixed repetition `(a){2}` remain accepted.
 * @param pattern - Regex source text without flags.
 * @returns true when the pattern is suspected of catastrophic backtracking.
 */
export function hasNestedQuantifier(pattern: string): boolean {
  if (/\}[+*]/.test(pattern)) return true
  const quantifiedGroups = /\(([^()]*)\)[+*{]/g
  for (const match of pattern.matchAll(quantifiedGroups)) {
    /* v8 ignore next -- the capture group always participates. */
    const content = match[1] ?? ''
    const body = content.startsWith('?:') ? content.slice(2) : content
    const branches = body.split('|').map(branch => branch.trim()).filter(branch => branch.length > 0)
    if (branches.some(a => branches.some(b => a !== b && b.startsWith(a)))) return true
    // `(?:` / `(?=` 等分组前缀不含量词；只看组内实际的重复量词。
    if (/[+*]|\{\d+,?\d*\}/.test(content)) return true
  }
  return false
}
