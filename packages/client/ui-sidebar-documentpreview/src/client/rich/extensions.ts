/** Minimal Tiptap schema shared by the live editor and the headless proof editor. */
import type {
  AnyExtension,
  JSONContent,
  MarkdownParseHelpers,
  MarkdownParseResult,
  MarkdownRendererHelpers,
  MarkdownToken,
} from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import Placeholder from '@tiptap/extension-placeholder'
import Image from '@tiptap/extension-image'
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import { Paragraph } from '@tiptap/extension-paragraph'
import { Heading } from '@tiptap/extension-heading'

type ParagraphMarkdownParser = (token: MarkdownToken, helpers: MarkdownParseHelpers) => MarkdownParseResult

// oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- paragraph config parser has an unused extension this type.
const baseParseMarkdown = Paragraph.config.parseMarkdown as never as ParagraphMarkdownParser | undefined

const TABLE_PARENT_TYPES = new Set(['table', 'tableCell', 'tableHeader'])
const MAY_START_BLOCK = /^ {0,3}[-+#=\d|:]/m
const FIRST_LINE_BULLET = /^( {0,3})([-+])(?=[ \t]|$)/
const CONTINUATION_BULLET = /^( {0,3})([-+])(?=[ \t])/
const ATX_HEADING = /^( {0,3})(#{1,6})(?=\s|$)/
const FIRST_LINE_ORDERED = /^( {0,3}\d+)([.)])(?=\s|$)/
const CONTINUATION_ORDERED = /^( {0,3}0*1)([.)])(?=[ \t])/
const FIRST_LINE_THEMATIC_BREAK = /^( {0,3})((?:-[ \t]*){3,})$/
const CONTINUATION_UNDERLINE_OR_BREAK =
  /^( {0,3})((?:-[ \t]*){3,}|=+[ \t]*|(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?)$/

function escapeBlockStartLine(line: string, first: boolean): string {
  return line
    .replace(first ? FIRST_LINE_BULLET : CONTINUATION_BULLET, '$1\\$2')
    .replace(ATX_HEADING, '$1\\$2')
    .replace(first ? FIRST_LINE_ORDERED : CONTINUATION_ORDERED, '$1\\$2')
    .replace(first ? FIRST_LINE_THEMATIC_BREAK : CONTINUATION_UNDERLINE_OR_BREAK, '$1\\$2')
}

function countNewlines(text: string): number {
  let count = 0
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) count += 1
  return count
}

function pushRepeated(target: boolean[], value: boolean, count: number): void {
  for (let index = 0; index < count; index += 1) target.push(value)
}

function isProseChild(child: JSONContent): boolean {
  return child.type === 'text' || child.type === 'hardBreak'
}

function getEscapableLines(
  content: JSONContent[] | undefined,
  helpers: MarkdownRendererHelpers,
  lineCount: number,
): boolean[] | null {
  if (!Array.isArray(content) || content.every(isProseChild)) return null
  const escapable = [true]
  let hasNonEscapable = false
  let index = 0
  while (index < content.length) {
    if (isProseChild(content[index] as JSONContent)) {
      const start = index
      while (index < content.length && isProseChild(content[index] as JSONContent)) index += 1
      pushRepeated(
        escapable,
        true,
        countNewlines(helpers.renderChildren(content.slice(start, index))),
      )
      continue
    }
    const child = content[index] as JSONContent
    const renderedChild = helpers.renderChild?.(child, index) ?? helpers.renderChildren(child)
    const newlines = countNewlines(renderedChild)
    if (newlines > 0) {
      pushRepeated(escapable, false, newlines)
      hasNonEscapable = true
    }
    index += 1
  }
  return hasNonEscapable && escapable.length === lineCount ? escapable : null
}

function escapeParagraphBlockStarts(
  markdown: string,
  content: JSONContent[] | undefined,
  helpers: MarkdownRendererHelpers,
): string {
  if (!markdown.includes('\n')) return escapeBlockStartLine(markdown, true)
  const lines = markdown.split('\n')
  const escapable = getEscapableLines(content, helpers, lines.length)
  return lines
    .map((line, index) => escapable && !escapable[index] ? line : escapeBlockStartLine(line, index === 0))
    .join('\n')
}

/** Paragraph serializer escaping lines that would reparse as other block syntax. */
export const RichMarkdownParagraph = Paragraph.extend({
  parseMarkdown: (token, helpers) => {
    const tokens = token.tokens ?? []
    if (!baseParseMarkdown || (tokens.length === 1 && tokens[0]?.type === 'image')) {
      return helpers.createNode('paragraph', undefined, helpers.parseInline(tokens))
    }
    return baseParseMarkdown(token, helpers)
  },
  renderMarkdown: (node, helpers, ctx) => {
    const rendered = helpers.renderChildren(node.content ?? [])
    if (!rendered || TABLE_PARENT_TYPES.has((ctx as { parentType?: string } | undefined)?.parentType ?? '') || !MAY_START_BLOCK.test(rendered)) return rendered
    return escapeParagraphBlockStarts(rendered, node.content, helpers)
  },
})

const CLOSING_SEQUENCE = / (#+[ \t]*)$/

/** Heading serializer escaping a closing hash run that Markdown would strip. */
export const RichMarkdownHeading = Heading.extend({
  renderMarkdown: (node, helpers) => {
    const level = typeof node.attrs?.level === 'number' ? node.attrs.level : 1
    const rendered = `${'#'.repeat(level)} ${helpers.renderChildren(node.content ?? [])}`
    return rendered.replace(CLOSING_SEQUENCE, ' \\$1')
  },
})

/** Options for building the editor extension list. */
export interface RichExtensionOptions {
  /** Include the localized placeholder extension for the live editor. */
  readonly includePlaceholder?: boolean
  /** Placeholder text resolver for the live editor. */
  readonly placeholder?: string | (() => string)
}

/**
 * Build the minimal Tiptap extensions used for both the editor and the
 * headless round-trip proof.
 * @param options - placeholder configuration for the live editor.
 * @returns ordered Tiptap extensions.
 */
export function createRichExtensions(options: RichExtensionOptions = {}): AnyExtension[] {
  const extensions: AnyExtension[] = [
    StarterKit.configure({
      link: { openOnClick: false },
      underline: false,
      heading: false,
      paragraph: false,
      trailingNode: false,
    }),
    RichMarkdownParagraph,
    RichMarkdownHeading,
    Image.configure({ inline: true }),
    Table,
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({ nested: true }),
    Markdown.configure(),
  ]
  if (options.includePlaceholder !== false) {
    extensions.push(Placeholder.configure({
      includeChildren: true,
      placeholder: options.placeholder ?? (() => ''),
    }))
  }
  return extensions
}
