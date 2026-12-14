/** Fail-closed round-trip proof for candidate Markdown bodies. */
import { Editor } from '@tiptap/core'
import { toLf } from './codec.ts'
import { createRichExtensions } from './extensions.ts'

/** Normalize a canonical Markdown string for proof comparison. */
function normalizeCanonical(text: string): string {
  const lf = toLf(text)
  return lf.endsWith('\n') ? lf.slice(0, -1) : lf
}

/**
 * Parse one Markdown body through a throwaway headless editor and serialize it
 * back to canonical Markdown.
 * @param body - Markdown body without BOM or frontmatter.
 * @returns canonical Markdown, or null when parsing or serialization throws.
 */
export function canonicalizeMarkdown(body: string): string | null {
  let editor: Editor | undefined
  try {
    editor = new Editor({
      element: null,
      extensions: createRichExtensions({ includePlaceholder: false }),
      content: body,
      contentType: 'markdown',
    })
    return editor.getMarkdown()
  } catch {
    return null
  } finally {
    editor?.destroy()
  }
}

/**
 * Prove that a candidate body reparses to the same canonical Markdown as the
 * editor produced. Any parse, serializer, or mismatch failure returns false.
 * @param candidateBody - body with preserved source style.
 * @param editedCanonical - canonical `getMarkdown()` serialization of the edit.
 * @returns true only when the round trip is exact; false fails closed.
 */
export function proveRichMarkdown(candidateBody: string, editedCanonical: string): boolean {
  const canonical = canonicalizeMarkdown(candidateBody)
  if (canonical === null) return false
  return normalizeCanonical(canonical) === normalizeCanonical(editedCanonical)
}
