/** Page order and the last loaded source line. */
import { describe, expect, it } from 'vitest'
import { lastLineLoaded, linesOf, loadedPages } from '../src/client/lines.ts'
import type { TextPage } from '../src/client/store.ts'

const held = (text: string, lines: number): TextPage => ({ text, lines })

describe('linesOf', () => {
  it('returns no lines for an empty page and splits a non-empty page', () => {
    expect(linesOf(held('', 0))).toEqual([])
    expect(linesOf(held('a\nb', 2))).toEqual(['a', 'b'])
  })
})

describe('loadedPages', () => {
  it('orders the store\'s page table by the line each page starts at', () => {
    expect(loadedPages({})).toEqual([])
    expect(loadedPages({ 4: held('d\ne', 2), 1: held('a\nb\nc', 3) })).toEqual([
      { offset: 1, text: 'a\nb\nc', lines: 3 },
      { offset: 4, text: 'd\ne', lines: 2 },
    ])
  })
})

describe('lastLineLoaded', () => {
  it('is 0 before the first page and the last line of the last page after, by the Host\'s count', () => {
    expect(lastLineLoaded([])).toBe(0)
    expect(lastLineLoaded(loadedPages({ 4: held('d\ne', 2), 1: held('a\nb\nc', 3) }))).toBe(5)
    expect(lastLineLoaded(loadedPages({ 1: held('', 1) }))).toBe(1)
    expect(lastLineLoaded(loadedPages({ 1: held('a', 1), 2: held('', 0) }))).toBe(1)
  })
})
