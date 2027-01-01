/**
 * Shared output schema and Markdown rendering for model-visible warning lists.
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/tool-output
 */

/** JSON schema for a required list of model-visible warnings. */
export const WARNINGS_SCHEMA = {
  type: 'array',
  required: true,
  items: { type: 'string' },
} as const

/** JSON schema for the SVG files a render review completed before text outlining. */
export const CHECKED_SVGS_SCHEMA = {
  type: 'array',
  description: '完成渲染复核的落版 SVG 及完整 SHA-256（文字转路径之前）；未完成复核的图或视图不出现。缺记录不等于通过，warnings 会说明复核被跳过或未执行',
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      path: { type: 'string', required: true, description: '门禁读取的 SVG 路径（绝对路径）' },
      checkedSvgSha256: { type: 'string', required: true, description: '该文件在复核时的完整 SHA-256' },
    },
  },
} as const

/**
 * Render one `## heading` section; produces no lines when the list is empty.
 * @param title - section heading.
 * @param lines - the section's rendered lines, already bulleted or prose.
 * @returns a blank separator, the heading, and the lines; empty when there are none.
 */
export function reportSection(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : ['', `## ${title}`, ...lines]
}

/**
 * Collapse a report body and its rendered sections into one text result.
 * @param lines - the report body lines.
 * @param sections - section lines assembled with {@link reportSection}.
 * @returns the single text block a tool's `render` returns.
 */
export function textReport(lines: readonly string[], sections: readonly string[]): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: [...lines, ...sections].join('\n') }]
}

/**
 * Escape line-breaking characters so a dynamic value stays inside its own rendered line.
 * @param value - dynamic text from tool input, upstream response, or stored metadata.
 * @returns text with CR, LF, NEL, U+2028, and U+2029 replaced by visible escapes.
 */
export function singleLine(value: string): string {
  return value
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u0085/g, '\\u0085')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * Render a warning list as a Markdown section.
 * @param warnings - model-visible warnings.
 * @param heading - heading text used when the list is non-empty.
 * @returns a blank separator, the heading, and one bullet per warning; empty when there are none.
 */
export function warningSection(warnings: readonly string[], heading = '警告'): string[] {
  if (warnings.length === 0) return []
  return ['', `## ${heading}`, ...warnings.map(warning => `- ${warning}`)]
}
