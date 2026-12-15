// @vitest-environment jsdom
/** Source-style-preserving three-way merge behavior. */
import { describe, expect, it } from 'vitest'
import {
  normalizeLineForAlignment,
  RECONCILE_MAX_CODE_UNITS,
  reconcileBody,
} from '../src/client/rich/reconcile.ts'

describe('rich markdown reconcile', () => {
  it('returns the original body when canonical output is unchanged', () => {
    const result = reconcileBody({
      originalBodyLf: '* a\n* b\n',
      baseCanonical: '- a\n- b',
      editedCanonical: '- a\n- b',
    })
    expect(result).toEqual({ ok: true, bodyLf: '* a\n* b\n' })
  })

  it('applies an edited paragraph while preserving untouched list styles and blank lines', () => {
    const original = '* alpha\n* beta\n\npara one\n\npara two\n'
    const base = '- alpha\n- beta\n\npara one\n\npara two'
    const edited = '- alpha\n- beta\n\npara edited\n\npara two'
    const result = reconcileBody({ originalBodyLf: original, baseCanonical: base, editedCanonical: edited })
    expect(result).toEqual({ ok: true, bodyLf: '* alpha\n* beta\n\npara edited\n\npara two\n' })
  })

  it('preserves untouched lines when inserting and deleting lines', () => {
    const original = '> quote\n\nold line\n'
    const base = '> quote\n\nold line'
    const inserted = reconcileBody({
      originalBodyLf: original,
      baseCanonical: base,
      editedCanonical: '> quote\n\nnew line\nold line',
    })
    expect(inserted).toEqual({ ok: true, bodyLf: '> quote\n\nnew line\nold line\n' })

    const deleted = reconcileBody({
      originalBodyLf: original,
      baseCanonical: base,
      editedCanonical: '> quote',
    })
    expect(deleted).toEqual({ ok: true, bodyLf: '> quote\n' })
  })

  it('handles edits to a styled list line and table cells', () => {
    const list = reconcileBody({
      originalBodyLf: '* alpha\n* beta\n',
      baseCanonical: '- alpha\n- beta',
      editedCanonical: '- alpha\n- beta edited',
    })
    expect(list).toEqual({ ok: true, bodyLf: '* alpha\n- beta edited\n' })

    const tableOriginal = '| a | b |\n| - | - |\n| 1 | 2 |\n'
    const tableBase = '\n| a | b |\n| --- | --- |\n| 1 | 2 |'
    const tableEdited = '\n| a | b |\n| --- | --- |\n| 1 | 3 |'
    const table = reconcileBody({
      originalBodyLf: tableOriginal,
      baseCanonical: tableBase,
      editedCanonical: tableEdited,
    })
    expect(table.ok).toBe(true)
  })

  it('refuses inputs above the bounded merge size', () => {
    const large = 'a'.repeat(RECONCILE_MAX_CODE_UNITS + 1)
    expect(reconcileBody({ originalBodyLf: large, baseCanonical: 'a', editedCanonical: 'b' }))
      .toEqual({ ok: false, reason: 'too-large' })
  })

  it('normalizes semantic line keys for alignment', () => {
    expect(normalizeLineForAlignment('  ## Heading ##')).toBe('Heading')
    expect(normalizeLineForAlignment('- item')).toBe('item')
    expect(normalizeLineForAlignment('| a | b |')).toBe('|a|b|')
    expect(normalizeLineForAlignment('| --- | :---: |')).toBe('|')
    expect(normalizeLineForAlignment('')).toBe('')
    expect(normalizeLineForAlignment('   ')).toBe('')
  })
})
