/**
 * Projections of a loaded style, rewritten from the methods and helpers of
 * `domains/config/style.go` of the Go project Mady.
 *
 * Two projections exist because the two consumers need different amounts of the
 * style: the system prompt carries the whole guide to the model, and the render
 * style plus its disclaimer carry only what a renderer injects into the output.
 * @module @deepseek-ai/dsh-doc-style/projection
 */

import { DISCLAIMER_CATEGORY_KEYS, type DocumentStyle, type RenderStyle } from './types.ts'

/**
 * Render a style as the system-prompt block an agent reads before writing.
 * Section order and wording follow the upstream guide; sections the style leaves
 * empty are omitted entirely.
 * @param style - the style to project.
 * @returns the prompt block, without a trailing newline.
 */
export function systemPrompt(style: DocumentStyle): string {
  const { tone, voice, antiPatterns, disclaimers, citation, outputConventions } = style.sections
  const lines: string[] = [
    '<!-- Document Style Guide -->',
    `Style: ${style.name} (domain: ${style.domain}, version: ${style.version})`,
    '',
  ]

  if (tone.formality !== '' || tone.perspective !== '' || tone.language !== '') {
    lines.push('## Tone')
    if (tone.formality !== '') lines.push(`- Formality: ${tone.formality}`)
    if (tone.perspective !== '') lines.push(`- Perspective: ${tone.perspective} person`)
    if (tone.language !== '') lines.push(`- Language: ${tone.language}`)
    lines.push('')
  }

  if (voice.principles.length > 0) {
    lines.push('## Voice Principles')
    for (const principle of voice.principles) lines.push(`- ${principle}`)
    lines.push('')
  }

  if (antiPatterns.length > 0) {
    lines.push('## Anti-Patterns (FORBIDDEN WORDS)')
    for (const pattern of antiPatterns) {
      const tag = pattern.severity === 'warn' ? '[WARN]' : '[BLOCK]'
      lines.push(`- ${tag} Never use ${JSON.stringify(pattern.word)} → use ${JSON.stringify(pattern.replace)} instead`)
    }
    lines.push('')
  }

  if (disclaimers.size > 0) {
    lines.push('## Required Disclaimers')
    for (const [key, text] of disclaimers) lines.push(`- ${key}: ${text}`)
    lines.push('')
  }

  if (citation.style !== '') {
    lines.push('## Citation Format')
    lines.push(`- Style: ${citation.style}`)
    if (citation.format !== '') lines.push(`- Format: ${citation.format}`)
    lines.push('')
  }

  if (outputConventions.confidenceLabel || outputConventions.weakVisual) {
    lines.push('## Output Conventions')
    if (outputConventions.confidenceLabel) lines.push('- Attach confidence labels to all analytical conclusions')
    if (outputConventions.weakVisual) lines.push('- De-emphasize low-confidence content visually')
    lines.push('')
  }

  lines.push('<!-- End Document Style Guide -->')
  return lines.join('\n')
}

/**
 * The disclaimer that applies to documents of one template category.
 * The category map selects the specific disclaimer; when the style has none for
 * it, the domain-level `<domain>_analysis` disclaimer applies; when the style has
 * neither, no disclaimer applies and the empty string is returned.
 * @param style - the style to read.
 * @param category - the template category, e.g. `claims` or `oa-response`.
 * @returns the disclaimer text, or the empty string when none applies.
 */
export function disclaimerFor(style: DocumentStyle, category: string): string {
  return selectDisclaimer(style.domain, style.sections.disclaimers, category)?.text ?? ''
}

/**
 * Resolve the disclaimer key one category selects for a style. Direct key
 * matches (with hyphen/underscore normalization) come first, then the category
 * map, then the domain fallback, then the generic `generated_content` disclaimer.
 * @param domain - the style's domain, for the domain fallback.
 * @param disclaimers - the style's disclaimer map.
 * @param category - the template category.
 * @returns the selected key, or `undefined` when no disclaimer applies.
 */
export function disclaimerKeyFor(
  domain: string,
  disclaimers: ReadonlyMap<string, string>,
  category: string,
): string | undefined {
  return selectDisclaimer(domain, disclaimers, category)?.key
}

/**
 * Select one disclaimer entry and its key for a category.
 * @param domain - the style's domain, for the domain fallback.
 * @param disclaimers - the style's disclaimer map.
 * @param category - the template category.
 * @returns the selected entry, or `undefined` when no disclaimer applies.
 */
function selectDisclaimer(
  domain: string,
  disclaimers: ReadonlyMap<string, string>,
  category: string,
): { readonly key: string; readonly text: string } | undefined {
  const normalized = category.trim().toLowerCase()
  const variants = [...new Set([normalized, normalized.replaceAll('-', '_'), normalized.replaceAll('_', '-')])]
  for (const variant of variants) {
    const text = disclaimers.get(variant)
    if (text !== undefined) return { key: variant, text }
  }
  for (const variant of variants) {
    const mapped = DISCLAIMER_CATEGORY_KEYS[variant]
    if (mapped === undefined) continue
    const text = disclaimers.get(mapped)
    if (text !== undefined) return { key: mapped, text }
  }
  const fallback = `${domain}_analysis`
  const fallbackText = disclaimers.get(fallback)
  if (fallbackText !== undefined) return { key: fallback, text: fallbackText }
  const generic = disclaimers.get('generated_content')
  return generic === undefined ? undefined : { key: 'generated_content', text: generic }
}

/**
 * Every disclaimer key a style declares that at least one known category can reach.
 * @param style - the style whose disclaimer keys are checked.
 * @returns the reachable disclaimer keys.
 */
export function reachableDisclaimerKeys(style: DocumentStyle): ReadonlySet<string> {
  const reachable = new Set<string>()
  for (const category of Object.keys(DISCLAIMER_CATEGORY_KEYS)) {
    const key = disclaimerKeyFor(style.domain, style.sections.disclaimers, category)
    if (key !== undefined) reachable.add(key)
  }
  const fallback = `${style.domain}_analysis`
  if (style.sections.disclaimers.has(fallback)) reachable.add(fallback)
  return reachable
}

/**
 * Project a style and a template category to what a renderer injects.
 * @param style - the style to project.
 * @param categoryHint - the template category that selects the disclaimer.
 * @returns the render style.
 */
export function toRenderStyle(style: DocumentStyle, categoryHint: string): RenderStyle {
  return { name: style.name, disclaimer: disclaimerFor(style, categoryHint) }
}

/**
 * Find a style by name.
 * @param styles - the loaded styles.
 * @param name - the style name a template declares as its `style`.
 * @returns the first matching style, or `undefined` when none matches.
 */
export function findStyleByName(styles: readonly DocumentStyle[], name: string): DocumentStyle | undefined {
  return styles.find(style => style.name === name)
}
