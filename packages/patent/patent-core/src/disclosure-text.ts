/**
 * Disclosure-text helpers shared by the claim-strategy and draft-specification
 * atoms: locating a heading section, resolving the invention title, and
 * cleaning the technical-solution body.
 *
 * @module @deepseek-ai/dsh-patent-core/disclosure-text
 */

/** One disclosure section: its heading line and body lines. */
export type DisclosureSection = {
  readonly heading: string
  readonly body: string
}

/**
 * Count the leading `#` markers of a trimmed line.
 * @param line - Trimmed line.
 * @returns The marker count, which is 0 for a non-heading line.
 */
function headingLevel(line: string): number {
  let level = 0
  while (line.charAt(level) === '#') level += 1
  return level
}

/**
 * Extract the body of the first level-2-or-deeper heading matching a pattern.
 *
 * The body ends at the next heading of the same or a higher level, so a
 * `## 技术方案` section keeps its `###` subsections.
 * @param source - Disclosure text.
 * @param pattern - Heading text pattern, without the `#` markers.
 * @returns The section body, or undefined when no heading matches.
 */
export function extractHeadingSection(source: string, pattern: RegExp): string | undefined {
  let level = 0
  let found = false
  const body: string[] = []
  for (const line of source.split('\n')) {
    const trimmed = line.trim()
    if (!found) {
      const text = trimmed.replace(/^#{2,6}\s*/u, '').trim()
      if (!/^#{2,6}/u.test(trimmed) || text === '') continue
      if (!pattern.test(text)) continue
      found = true
      level = Math.min(headingLevel(trimmed), 6)
      continue
    }
    if (/^#{1,6}\s/u.test(trimmed) && Math.min(headingLevel(trimmed), 6) <= level) break
    body.push(line)
  }
  if (!found) return undefined
  return body.join('\n').trim()
}

/**
 * Strip Markdown emphasis, paragraph labels, and heading lines from a body.
 * @param body - Disclosure body text.
 * @returns Plain paragraphs.
 */
export function cleanDisclosureBody(body: string): string {
  return body
    .split('\n')
    .filter(line => !/^\s*#{1,6}\s/u.test(line))
    .join('\n')
    .replace(/\*\*/gu, '')
    .replace(/\[P\d+\]\s*/gu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/**
 * Resolve the invention title.
 *
 * Priority: an explicit caller value, the `发明名称` section, then the first
 * non-heading line. A document masthead such as `技术交底书｜PD-0005` is not an
 * invention title and falls through to the generic name.
 * @param source - Disclosure text.
 * @param explicit - Caller-supplied title.
 * @param maxLength - Accepted title length; longer candidates fall back to the generic name.
 * @returns A title without sentence punctuation.
 */
export function resolveInventionTitle(source: string, explicit?: string, maxLength = 40): string {
  const provided = explicit?.trim() ?? ''
  if (provided !== '') return provided

  const section = extractHeadingSection(source, /^发明名称$/u)
  if (section !== undefined) {
    const firstLine = section.split('\n').map(line => line.trim()).find(line => line !== '')
    if (firstLine !== undefined) {
      const candidate = cleanDisclosureBody(firstLine).replace(/[。；，,;：:]+$/u, '')
      if (candidate.length > 0 && candidate.length <= maxLength) return candidate
    }
  }

  const firstLine = source
    .split('\n')
    .map(line => line.trim())
    .find(line => line !== '') ?? ''
  const candidate = cleanDisclosureBody(firstLine.replace(/^#{1,6}\s*/u, ''))
  if (candidate === '' || /交底书|说明书|技术方案$/u.test(candidate)) return '技术方案'
  return candidate.length <= maxLength && !/[。！？；]/u.test(candidate) ? candidate : '技术方案'
}

/**
 * Extract the technical-solution body for the specification's 发明内容 section.
 *
 * Uses the `技术方案` section when the disclosure has one; otherwise returns the
 * whole source cleaned of headings and paragraph labels.
 * @param source - Disclosure text.
 * @returns Cleaned solution text.
 */
export function extractTechnicalSolution(source: string): string {
  const section = extractHeadingSection(source, /^技术方案$/u)
  const body = section ?? source
  const cleaned = cleanDisclosureBody(body)
  return cleaned === '' ? cleanDisclosureBody(source) : cleaned
}
