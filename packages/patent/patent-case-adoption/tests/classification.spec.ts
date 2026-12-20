import { describe, expect, it } from 'vitest'
import {
  CANDIDATE_LAYOUT_DIRECTORY_NAMES,
  classifyAdoptionContentRole,
  classifyCandidateAreaKind,
  exclusionReasonForDirectory,
  projectKindForDirectory,
} from '../src/classification.ts'
import {
  DEFAULT_EXCLUDED_DIRECTORY_NAMES,
  DEFAULT_EXCLUDED_FILE_NAMES,
  DEFAULT_TOP_LEVEL_EXCLUDED_DIRECTORY_NAMES,
} from '../src/constants.ts'

describe('default exclusion policy', () => {
  it('maps every declared default directory reason and does not exclude ordinary case directories', () => {
    for (const name of DEFAULT_EXCLUDED_DIRECTORY_NAMES) {
      expect(exclusionReasonForDirectory([name])).toBeDefined()
    }
    for (const name of DEFAULT_TOP_LEVEL_EXCLUDED_DIRECTORY_NAMES) {
      expect(exclusionReasonForDirectory([name])).toBe('program-environment')
      expect(exclusionReasonForDirectory(['case', name])).toBeUndefined()
    }
    expect(exclusionReasonForDirectory(['04-撰写'])).toBeUndefined()
    expect(exclusionReasonForDirectory(['case', '_patent-case'])).toBe('active-case-package')
    expect(exclusionReasonForDirectory(['case', '旧版'])).toBe('backup')
    expect(exclusionReasonForDirectory(['case', 'Backup-2024'])).toBe('backup')
    expect(exclusionReasonForDirectory(['.git'])).toBe('hidden')
    expect(exclusionReasonForDirectory(['case', 'node_modules'])).toBe('program-environment')
    expect(exclusionReasonForDirectory(['case', 'build'])).toBe('cache')
    expect(exclusionReasonForDirectory(['case', 'tmp'])).toBe('temporary')
    expect(DEFAULT_EXCLUDED_FILE_NAMES.map(name => name.toLowerCase())).toEqual(['.ds_store', 'thumbs.db', 'desktop.ini'])
  })
})

describe('content role classification', () => {
  it('classifies workflow records, artifacts, received originals, drafts, analysis, figures, and unknown paths', () => {
    expect(classifyAdoptionContentRole('')).toBe('unknown')
    expect(classifyAdoptionContentRole('_matter-log.md')).toBe('workflow-record')
    expect(classifyAdoptionContentRole('workbench-case.json')).toBe('workflow-record')
    expect(classifyAdoptionContentRole('workflow-runs/run.json')).toBe('workflow-record')
    expect(classifyAdoptionContentRole('artifacts/index.json')).toBe('workflow-record')
    expect(classifyAdoptionContentRole('artifacts/drawing_artifact@abc.json')).toBe('figure')
    expect(classifyAdoptionContentRole('artifacts/claims_draft@abc.md')).toBe('draft')
    expect(classifyAdoptionContentRole('artifacts/claim_strategy@abc.md')).toBe('analysis')
    expect(classifyAdoptionContentRole('artifacts/unknown@abc.md')).toBe('workflow-record')
    expect(classifyAdoptionContentRole('artifacts/unknown.md')).toBe('workflow-record')
    expect(classifyAdoptionContentRole('figure-sources/a.svg')).toBe('figure')
    expect(classifyAdoptionContentRole('figures/a.bin')).toBe('figure')
    expect(classifyAdoptionContentRole('04-撰写/附图/a.bin')).toBe('figure')
    expect(classifyAdoptionContentRole('01-检索/检索报告.pdf')).toBe('analysis')
    expect(classifyAdoptionContentRole('01-检索/prior.pdf')).toBe('received-original')
    expect(classifyAdoptionContentRole('03-分析/a.docx')).toBe('analysis')
    expect(classifyAdoptionContentRole('00-交底书/a.docx')).toBe('received-original')
    expect(classifyAdoptionContentRole('04-撰写/说明书.docx')).toBe('draft')
    expect(classifyAdoptionContentRole('05-答复/答复.pdf')).toBe('draft')
    expect(classifyAdoptionContentRole('root/审查意见通知书.pdf')).toBe('received-original')
    expect(classifyAdoptionContentRole('root/analysis.md')).toBe('analysis')
    expect(classifyAdoptionContentRole('root/draft.md')).toBe('draft')
    expect(classifyAdoptionContentRole('root/other.docx')).toBe('unknown')
    expect(classifyAdoptionContentRole('root/image.svg')).toBe('figure')
    expect(classifyAdoptionContentRole('root/README')).toBe('unknown')
  })
})

describe('project and area hints', () => {
  it('maps project directory names to confirmation-required hints', () => {
    expect(projectKindForDirectory('02-复审无效')).toBe('reexamination-or-invalidation')
    expect(projectKindForDirectory('invalidations')).toBe('reexamination-or-invalidation')
    expect(projectKindForDirectory('04-审查意见')).toBe('office-action-response')
    expect(projectKindForDirectory('05-答复')).toBe('office-action-response')
    expect(projectKindForDirectory('OA-round-1')).toBe('office-action-response')
    expect(projectKindForDirectory('04-撰写')).toBe('application-drafting')
    expect(projectKindForDirectory('drafting')).toBe('application-drafting')
    expect(projectKindForDirectory('figure-sources')).toBe('figure-workbench')
    expect(projectKindForDirectory('figures')).toBe('figure-workbench')
    expect(projectKindForDirectory('misc')).toBeUndefined()
    expect(projectKindForDirectory('load')).toBeUndefined()
  })

  it('classifies candidate area hints from paths, manifests, and child directories', () => {
    expect(classifyCandidateAreaKind('02-复审无效/case', new Set(), false)).toBe('reexamination-or-invalidation')
    expect(classifyCandidateAreaKind('02-无效诉讼/case', new Set(), false)).toBe('reexamination-or-invalidation')
    expect(classifyCandidateAreaKind('04-审查意见/case', new Set(), false)).toBe('office-action')
    expect(classifyCandidateAreaKind('case', new Set(), true)).toBe('figure-workbench')
    expect(classifyCandidateAreaKind('case', new Set(['04-撰写']), false)).toBe('authored-work')
    expect(classifyCandidateAreaKind('case', new Set(['05-答复']), false)).toBe('authored-work')
    expect(classifyCandidateAreaKind('case', new Set(['05-交付']), false)).toBe('authored-work')
    expect(classifyCandidateAreaKind('', new Set(), false)).toBe('generic')
    expect(CANDIDATE_LAYOUT_DIRECTORY_NAMES.has('04-撰写')).toBe(true)
  })
})
