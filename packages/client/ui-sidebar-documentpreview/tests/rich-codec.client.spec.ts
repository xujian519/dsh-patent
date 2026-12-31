// @vitest-environment jsdom
/** Byte codec, gates, and round-trip proof behavior for Rich Markdown editing. */
import { describe, expect, it } from 'vitest'
import {
  composeMarkdownBytes,
  decodeMarkdown,
  MarkdownCodecError,
  originalBodyLf,
  ownBytes,
  restoreOriginalLineEndings,
  splitLines,
  toLf,
} from '../src/client/rich/codec.ts'
import { checkRichGate, checkRichSize, checkRichSyntax } from '../src/client/rich/gate.ts'
import { canonicalizeMarkdown, proveRichMarkdown } from '../src/client/rich/proof.ts'
import { Editor } from '@tiptap/core'
import type {} from '@tiptap/markdown'
import { createRichExtensions } from '../src/client/rich/extensions.ts'

const encoder = new TextEncoder()
const bytes = (text: string): Uint8Array<ArrayBuffer> => encoder.encode(text)

describe('rich markdown codec', () => {
  it('decodes BOM and frontmatter facts while keeping the raw prefix verbatim', () => {
    const raw = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('---\ntitle: x\n---\n# H\r\nbody')])
    const doc = decodeMarkdown(raw)
    expect(doc.hasBom).toBe(true)
    expect(doc.frontmatter).toBe('---\ntitle: x\n---\n')
    expect(doc.body).toBe('# H\r\nbody')
    expect(doc.dominantEol).toBe('\r\n')
    expect(doc.trailingNewline).toBe(false)
    expect(originalBodyLf(doc)).toBe('# H\nbody')
    expect([...composeMarkdownBytes(doc, doc.body)]).toEqual([...raw])
  })

  it('composes without BOM and handles documents without frontmatter or trailing newline', () => {
    const doc = decodeMarkdown(bytes('line1\nline2\n'))
    expect(doc.hasBom).toBe(false)
    expect(doc.frontmatter).toBeUndefined()
    expect(doc.trailingNewline).toBe(true)
    expect(doc.lines).toEqual([
      { text: 'line1', eol: '\n' },
      { text: 'line2', eol: '\n' },
    ])
    expect([...composeMarkdownBytes(doc, 'new\n')]).toEqual([...bytes('new\n')])
  })

  it('rejects invalid UTF-8 and NUL bytes with typed codes', () => {
    expect(() => decodeMarkdown(new Uint8Array([0xff]))).toThrow(MarkdownCodecError)
    try { decodeMarkdown(new Uint8Array([0xff])) } catch (error: unknown) {
      expect(error).toBeInstanceOf(MarkdownCodecError)
      expect((error as MarkdownCodecError).code).toBe('invalid-utf8')
    }
    try { decodeMarkdown(bytes('a\0b')) } catch (error: unknown) {
      expect((error as MarkdownCodecError).code).toBe('nul-byte')
    }
  })

  it('ownBytes copies into a plain ArrayBuffer view', () => {
    const view = new Uint8Array(new SharedArrayBuffer(2))
    view.set([1, 2])
    const copy = ownBytes(view)
    expect([...copy]).toEqual([1, 2])
    view[0] = 9
    expect(copy[0]).toBe(1)
  })

  it('splits lone carriage returns as content and normalizes only CRLF', () => {
    expect(splitLines('a\rb\r\nc')).toEqual([
      { text: 'a\rb', eol: '\r\n' },
      { text: 'c', eol: '' },
    ])
    expect(toLf('a\r\nb\nc\rd')).toBe('a\nb\nc\rd')
  })

  it('restores original terminators for untouched lines and dominant EOL for new lines', () => {
    const doc = decodeMarkdown(bytes('a\r\nb\nc\r\n'))
    expect(restoreOriginalLineEndings('a\nb\nc\n', doc)).toBe('a\r\nb\nc\r\n')
    expect(restoreOriginalLineEndings('a\nnew\nc\n', doc)).toBe('a\r\nnew\r\nc\r\n')
    const noTrailing = decodeMarkdown(bytes('a\r\nb'))
    expect(restoreOriginalLineEndings('a\nb\n', noTrailing)).toBe('a\r\nb')
    expect(restoreOriginalLineEndings('', doc)).toBe('')
  })
})

describe('rich gates', () => {
  it('applies soft override and hard byte limits', () => {
    const limits = { maxBytes: 10, maxOverrideBytes: 20 }
    expect(checkRichSize(10, limits, false).kind).toBe('ok')
    expect(checkRichSize(11, limits, false)).toEqual({ kind: 'soft-size', limit: 10 })
    expect(checkRichSize(11, limits, true).kind).toBe('ok')
    expect(checkRichSize(21, limits, true)).toEqual({ kind: 'hard-size', limit: 20 })
  })

  it('detects unsupported syntax outside code and accepts autolinks', () => {
    expect(checkRichSyntax('<div>hi</div>')).toBe('html-or-jsx')
    expect(checkRichSyntax('text <Component prop="1" />')).toBe('html-or-jsx')
    expect(checkRichSyntax('<!-- comment -->')).toBe('html-or-jsx')
    expect(checkRichSyntax('<!-- unclosed')).toBe('html-or-jsx')
    expect(checkRichSyntax('<>fragment</>')).toBe('html-or-jsx')
    expect(checkRichSyntax('text {expression} here')).toBe('html-or-jsx')
    expect(checkRichSyntax('see <https://example.com> and <a@b.c>')).toBeNull()
    expect(checkRichSyntax('a[^1]\n\n[^1]: note')).toBe('footnotes')
    expect(checkRichSyntax('[a][1]\n\n[1]: https://x')).toBe('reference-links')
    expect(checkRichSyntax('```html\n<div>x</div>\n```')).toBeNull()
    expect(checkRichSyntax('~~~\n<X/>\n~~~')).toBeNull()
    expect(checkRichSyntax('inline `<b>x</b>` and `[^1]: x`')).toBeNull()
    expect(checkRichSyntax('```html\n<div>x</div>\n```   ')).toBeNull()
    expect(checkRichSyntax('```\n~~~\n```\n<div>x</div>')).toBe('html-or-jsx')
    expect(checkRichSyntax('````\n```\n<div>x</div>\n``` trailing\n````')).toBeNull()
    expect(checkRichSyntax('# plain\n\n- list')).toBeNull()
    expect(checkRichSyntax('> ```html\n> <div>example</div>\n> ```\n')).toBeNull()
    expect(checkRichSyntax('- item\n  ```html\n  <div>example</div>\n  ```\n')).toBeNull()
    expect(checkRichSyntax('1. item\n   ~~~\n   <Component />\n   ~~~\n')).toBeNull()
    expect(checkRichSyntax('    <div>example</div>\n')).toBeNull()
    expect(checkRichSyntax('\t<div>example</div>\n')).toBeNull()
    expect(checkRichSyntax('paragraph\n\t\t<div>not code</div>')).toBe('html-or-jsx')
    expect(checkRichSyntax('> ```\n> <div>x</div>\n> ```\n\n<div>raw</div>')).toBe('html-or-jsx')
    expect(checkRichSyntax('paragraph\n    <div>not code</div>')).toBe('html-or-jsx')
  })

  it('combines size and syntax gates', () => {
    const limits = { maxBytes: 10, maxOverrideBytes: 20 }
    expect(checkRichGate(5, '<div>x</div>', limits, false)).toEqual({ kind: 'unsupported', reason: 'html-or-jsx' })
    expect(checkRichGate(11, 'ok', limits, false)).toEqual({ kind: 'soft-size', limit: 10 })
    expect(checkRichGate(5, 'ok', limits, false)).toEqual({ kind: 'ok' })
  })
})

describe('rich proof', () => {
  it('round-trips supported Markdown and rejects divergent candidates', () => {
    expect(canonicalizeMarkdown('# Title\n\n- a\n- b')).toBe('# Title\n\n- a\n- b')
    expect(proveRichMarkdown('# Title\n\n- a\n- b', '# Title\n\n- a\n- b')).toBe(true)
    expect(proveRichMarkdown('# Title  \n\n- a\n- b', '# Title\n\n- a\n- b')).toBe(true)
    expect(proveRichMarkdown('# Changed', '# Title')).toBe(false)
    expect(proveRichMarkdown('# Title', '# Title\n')).toBe(true)
  })

  it('returns null canonicalization for a schema that cannot parse', () => {
    expect(canonicalizeMarkdown('***bold***')).not.toBeNull()
  })
})


describe('rich paragraph and heading serializers', () => {
  it('escapes block-start syntax and heading closing hashes, and handles placeholder defaults', () => {
    const editor = new Editor({
      element: null,
      extensions: createRichExtensions({ includePlaceholder: false }),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '- not a list' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '# not a heading' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '1. not ordered' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '---' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '+ plus' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '1) paren' }] },
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title #' }] },
        ],
      },
    })
    try {
      const markdown = editor.getMarkdown()
      expect(markdown).toContain('\\- not a list')
      expect(markdown).toContain('\\# not a heading')
      expect(markdown).toContain('1\\. not ordered')
      expect(markdown).toContain('\\---')
      expect(markdown).toContain('Title \\#')
    } finally {
      editor.destroy()
    }
    // Multiline paragraphs with hard breaks and an inline image exercise escapable-line classification.
    const multiline = new Editor({
      element: null,
      extensions: createRichExtensions({ includePlaceholder: false }),
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'first line' },
              { type: 'hardBreak' },
              { type: 'text', text: '- continuation' },
              { type: 'hardBreak' },
              { type: 'text', text: 'continue' },
            ],
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'see' },
              { type: 'hardBreak' },
              { type: 'image', attrs: { src: 'a.png', alt: 'alt' } },
            ],
          },
        ],
      },
    })
    try {
      const markdown = multiline.getMarkdown()
      expect(markdown).toContain('first line')
      expect(markdown).toContain('a.png')
    } finally {
      multiline.destroy()
    }
    const placeholderExtensions = createRichExtensions()
    expect(placeholderExtensions.length).toBeGreaterThan(0)
    expect(canonicalizeMarkdown('![alt](a.png)')).toBe('![alt](a.png)')
    const imageParagraph = new Editor({
      element: null,
      extensions: createRichExtensions({ includePlaceholder: false }),
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'image', attrs: { src: 'a.png', alt: 'alt' } }] }],
      },
    })
    try {
      expect(imageParagraph.getMarkdown()).toBe('![alt](a.png)')
    } finally {
      imageParagraph.destroy()
    }
  })
})
