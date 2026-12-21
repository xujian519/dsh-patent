import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { projectGroupsOf } from '../src/project-groups.ts'
import type { AdoptionPreviewId } from '../src/types.ts'

const candidateId = brandString<AdoptionPreviewId>('preview_aaaaaaaaaaaaaaaa')

function file(candidateRelativePath: string) {
  return { candidateRelativePath }
}

describe('adoption project grouping', () => {
  it('assigns every file to a project when the candidate itself is inside a project directory', () => {
    const files = [file('a.md'), file('b.md')]
    const groups = projectGroupsOf(files, 'Case/04-撰写', candidateId, false)
    expect(groups).toHaveLength(1)
    const group = groups[0]
    expect(group?.previewId).toMatch(/^preview_[0-9a-f]{16}$/)
    expect(group?.kind).toBe('application-drafting')
    expect(group?.projectPath).toBe('Case/04-撰写')
    expect(group?.files).toEqual(files)
  })

  it('keeps unmatched files in the shared group and groups matched files by project path', () => {
    const files = [file('04-撰写/a.md'), file('05-答复/b.pdf'), file('misc.txt')]
    const groups = projectGroupsOf(files, 'Case', candidateId, false)
    expect(groups.map(group => group.kind)).toEqual([
      'application-drafting',
      'office-action-response',
      'shared',
    ])
    expect(groups.map(group => group.files)).toEqual([
      [files[0]],
      [files[1]],
      [files[2]],
    ])
    expect(groups[2]?.projectPath).toBe('')
  })

  it('uses the figure workbench hint for unmatched files when a manifest is present', () => {
    const groups = projectGroupsOf([file('notes.txt')], 'Case', candidateId, true)
    expect(groups).toHaveLength(1)
    const group = groups[0]
    expect(group?.previewId).toMatch(/^preview_[0-9a-f]{16}$/)
    expect(group?.kind).toBe('figure-workbench')
    expect(group?.projectPath).toBe('')
    expect(group?.files).toEqual([file('notes.txt')])
  })

  it('returns no groups for a candidate without files', () => {
    expect(projectGroupsOf([], 'Case', candidateId, false)).toEqual([])
  })
})
