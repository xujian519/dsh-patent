// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  candidateKindKey,
  createOperationId,
  documentSectionKindKey,
  exportFormatKey,
  findTextMatches,
  getEditorInstanceId,
} from '../src/client/writing-model.ts'

describe('writing-model helpers', () => {
  it('creates operation ids and stable per-tab editor instance ids', () => {
    const first = createOperationId()
    const second = createOperationId()
    expect(first).toMatch(/^operation_[0-9a-f]{32}$/u)
    expect(second).toMatch(/^operation_[0-9a-f]{32}$/u)
    expect(first).not.toBe(second)

    localStorage.clear()
    const editor = getEditorInstanceId('matter:resource:revision')
    expect(editor).toMatch(/^editor_[0-9a-f]{32}$/u)
    expect(localStorage.getItem('dsh-patent-writing-editor-instance:matter:resource:revision')).toBe(editor)
    expect(getEditorInstanceId('matter:resource:revision')).toBe(editor)
    const otherEditor = getEditorInstanceId('another:scope')
    expect(otherEditor).not.toBe(editor)
    expect(localStorage.getItem('dsh-patent-writing-editor-instance:another:scope')).toBe(otherEditor)
  })

  it('finds literal case-insensitive matches and maps vocabulary keys', () => {
    expect(findTextMatches('Alpha beta alpha', '')).toEqual([])
    expect(findTextMatches('Alpha beta alpha', 'ALPHA')).toEqual([
      { start: 0, end: 5 },
      { start: 11, end: 16 },
    ])
    expect(findTextMatches('alpha', 'missing')).toEqual([])
    expect(candidateKindKey('create')).toBe('candidate.kind.create')
    expect(candidateKindKey('save')).toBe('candidate.kind.save')
    expect(candidateKindKey('rename')).toBe('candidate.kind.rename')
    expect(candidateKindKey('restore')).toBe('candidate.kind.restore')
    expect(candidateKindKey('snapshot')).toBe('candidate.kind.snapshot')
    expect(documentSectionKindKey('claims')).toBe('analysis.section.claims')
    expect(documentSectionKindKey('description')).toBe('analysis.section.description')
    expect(documentSectionKindKey('abstract')).toBe('analysis.section.abstract')
    expect(documentSectionKindKey('drawings')).toBe('analysis.section.drawings')
    expect(documentSectionKindKey('other')).toBe('analysis.section.other')
    expect(exportFormatKey('txt')).toBe('export.formatText')
    expect(exportFormatKey('markdown')).toBe('export.formatMarkdown')
  })
})
