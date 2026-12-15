// @vitest-environment jsdom
/** Bounded reconciliation failure paths through a scripted diff engine. */
import { describe, expect, it, vi } from 'vitest'

const { diffArrays } = vi.hoisted(() => ({ diffArrays: vi.fn<(...args: unknown[]) => unknown>() }))
vi.mock('diff', () => ({ diffArrays: (...args: unknown[]): unknown => diffArrays(...args) }))

const { normalizeLineForAlignment, reconcileBody } = await import('../src/client/rich/reconcile.ts')

const change = (value: string[], options: { added?: boolean; removed?: boolean } = {}) => ({
  value, count: value.length, added: options.added === true, removed: options.removed === true,
})

describe('reconcile fail-closed paths', () => {
  it('reports diff timeouts and alignment failures', () => {
    const input = { originalBodyLf: 'a\n', baseCanonical: 'a', editedCanonical: 'b' }
    diffArrays.mockReturnValueOnce(undefined)
    expect(reconcileBody(input)).toEqual({ ok: false, reason: 'diff-timeout' })

    diffArrays.mockReturnValueOnce([change(['a'], { removed: true }), change(['b'], { added: true })])
    diffArrays.mockReturnValueOnce(undefined)
    expect(reconcileBody(input)).toEqual({ ok: false, reason: 'diff-timeout' })

    diffArrays.mockReturnValueOnce([change(['a'], { removed: true }), change(['b'], { added: true })])
    diffArrays.mockReturnValueOnce([])
    expect(reconcileBody(input)).toEqual({ ok: false, reason: 'alignment-failed' })

    diffArrays.mockReturnValueOnce([change(['a'], { removed: true }), change(['b'], { added: true })])
    diffArrays.mockReturnValueOnce([change(['a'])])
    expect(reconcileBody(input)).toEqual({ ok: true, bodyLf: 'b\n' })
  })

  it('maps added original lines when the source has extra style-only lines', () => {
    diffArrays.mockReturnValueOnce([change(['a'], { removed: true }), change(['b'], { added: true })])
    diffArrays.mockReturnValueOnce([change(['a']), change(['extra'], { added: true })])
    expect(reconcileBody({
      originalBodyLf: 'a\nextra\n', baseCanonical: 'a', editedCanonical: 'b',
    })).toEqual({ ok: true, bodyLf: 'b\n' })
  })

  it('returns early for no edits, handles empty bodies, and falls back for marker-only lines', () => {
    diffArrays.mockReturnValueOnce([change(['a'])])
    expect(reconcileBody({
      originalBodyLf: 'a\n', baseCanonical: 'a', editedCanonical: 'a\n\n',
    })).toEqual({ ok: true, bodyLf: 'a\n' })

    diffArrays.mockReturnValueOnce([change(['a'], { removed: true })])
    diffArrays.mockReturnValueOnce([change(['a'])])
    expect(reconcileBody({
      originalBodyLf: 'a\n', baseCanonical: 'a', editedCanonical: '',
    })).toEqual({ ok: true, bodyLf: '' })

    diffArrays.mockReturnValueOnce([change(['b'], { added: true })])
    diffArrays.mockReturnValueOnce([])
    expect(reconcileBody({
      originalBodyLf: '', baseCanonical: '', editedCanonical: 'b',
    })).toEqual({ ok: true, bodyLf: 'b\n' })

    expect(normalizeLineForAlignment('**')).toBe('**')
  })

  it('rejects an alignment whose added count exceeds the original line count', () => {
    diffArrays.mockReturnValueOnce([change(['a'], { removed: true }), change(['b'], { added: true })])
    diffArrays.mockReturnValueOnce([change(['a']), change(['one', 'two'], { added: true })])
    expect(reconcileBody({
      originalBodyLf: 'a\n', baseCanonical: 'a', editedCanonical: 'b',
    })).toEqual({ ok: false, reason: 'alignment-failed' })
  })
})
