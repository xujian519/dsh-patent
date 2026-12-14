// @vitest-environment jsdom
/** Direct serializer branches for the minimal Rich Markdown extensions. */
import { describe, expect, it, vi } from 'vitest'
import { RichMarkdownHeading, RichMarkdownParagraph, createRichExtensions } from '../src/client/rich/extensions.ts'

type Renderer = (node: never, helpers: never, ctx?: never) => string

function paragraph(markdown: string, content: never, helpers: Record<string, unknown>, ctx?: Record<string, unknown>): unknown {
  const render = RichMarkdownParagraph.config.renderMarkdown as never as Renderer
  return render({ type: 'paragraph', content } as never, { renderChildren: () => markdown, ...helpers } as never, ctx as never)
}

describe('rich extension serializer branches', () => {
  it('handles simple, plain, empty, table, and non-block paragraph content', () => {
    expect(paragraph('plain text', [{ type: 'text' }] as never, {})).toBe('plain text')
    expect(paragraph('', [{ type: 'text' }] as never, {})).toBe('')
    expect(paragraph('- item', [{ type: 'text' }] as never, {}, { parentType: 'table' })).toBe('- item')
    expect(paragraph('first\nsecond', [{ type: 'text' }] as never, {})).toBe('first\nsecond')
    expect(paragraph('first\n- second\ncontinue', [{ type: 'text' }] as never, {})).toBe('first\n\\- second\ncontinue')
  })

  it('classifies prose and non-prose lines and falls back when renderChild is unavailable', () => {
    const content = [{ type: 'text' }, { type: 'text' }, { type: 'image' }] as never
    const renderChildren = vi.fn((input: unknown): string => {
      if (Array.isArray(input) && input.length === 3) return 'first\n- one\n- two\nimage'
      if (Array.isArray(input)) return 'a\n\n'
      return '\n'
    })
    const rendered = paragraph('first\n- one\n- two\nimage', content, {
      renderChildren,
      renderChild: () => '\n',
    })
    expect(rendered).toBe('first\n\\- one\n\\- two\nimage')

    const fallback = paragraph('first\n- one\n- two\nimage', content, { renderChildren })
    expect(fallback).toBe('first\n\\- one\n\\- two\nimage')

    const noNewlines = paragraph('first\n- one', [{ type: 'text' }, { type: 'image' }] as never, {
      renderChildren: (input: unknown) => Array.isArray(input) && input.length === 2 ? 'first\n- one' : 'x',
      renderChild: () => 'inline',
    })
    expect(noNewlines).toBe('first\n\\- one')

    const allProse = paragraph('first\n- one', [{ type: 'text' }] as never, {})
    expect(allProse).toBe('first\n\\- one')

    const mismatch = paragraph('first\n- one\nthree', [{ type: 'text' }, { type: 'image' }] as never, {
      renderChildren: (input: unknown) => Array.isArray(input) && input.length === 2 ? 'first\n- one\nthree' : 'x',
      renderChild: () => '\n',
    })
    expect(mismatch).toBe('first\n\\- one\nthree')
  })

  it('parses paragraph tokens without an explicit token list', () => {
    const parse = RichMarkdownParagraph.config.parseMarkdown as never as (token: never, helpers: never) => unknown
    const helpers = {
      parseInline: vi.fn(() => []),
      createNode: vi.fn(() => ({ type: 'paragraph' })),
    }
    expect(parse({ type: 'paragraph' } as never, helpers as never)).toEqual({ type: 'paragraph' })
    expect(helpers.createNode).toHaveBeenCalled()
  })

  it('renders headings with levels and closing-hash escaping, and configures placeholder defaults', () => {
    const render = RichMarkdownHeading.config.renderMarkdown as never as Renderer
    expect(render({ type: 'heading' } as never, { renderChildren: () => 'Title' } as never)).toBe('# Title')
    expect(render({ type: 'heading', attrs: { level: 3 }, content: [] } as never, { renderChildren: () => 'Title #' } as never)).toBe('### Title \\#')
    const extensions = createRichExtensions()
    const placeholder = extensions.find(extension => extension.name === 'placeholder')
    expect(placeholder).toBeDefined()
    const resolve = (placeholder as { options?: { placeholder?: string | (() => string) } }).options?.placeholder
    expect(typeof resolve === 'function' ? resolve() : resolve).toBe('')
  })
})
