import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'
import { validateSpecDraft } from '@deepseek-ai/dsh-patent-core'
import { checkAbstract } from '@deepseek-ai/dsh-patent-tools/src/tool/spec-abstract.ts'

const ROOT = join(import.meta.dirname, '..')
const CASES_DIR = join(ROOT, 'scripts/fixtures/patent-defect-corpus/cases')
const MANIFEST_PATH = join(CASES_DIR, 'manifest.json')

type ManifestCase = {
  id: string
  draft: string
  figures: string[]
  matterLogExcerpt: string
}

type ManifestDefect = {
  id: string
  plannedTask: string
  hit: string
  clean: string
  observation: string
}

type Manifest = {
  version: number
  cases: ManifestCase[]
  defects: ManifestDefect[]
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest

function textFile(name: string): string {
  return readFileSync(join(CASES_DIR, name), 'utf8')
}

function countMatches(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length
}

const SENSITIVE = /姜晓梦|青岛金越隆|山东泓江|沙河街道|滨州|社区居民委员会|\/Users\/|xujian/

describe('patent quality case-derived fixtures (Q0)', () => {
  it('declares a manifest whose files all exist', () => {
    expect(manifest.version).toBe(1)
    expect(manifest.cases.length).toBe(3)
    expect(manifest.defects.length).toBeGreaterThanOrEqual(2)
    for (const item of manifest.cases) {
      for (const name of [item.draft, ...item.figures, item.matterLogExcerpt]) {
        expect(existsSync(join(CASES_DIR, name)), name).toBe(true)
      }
    }
    for (const defect of manifest.defects) {
      expect(existsSync(join(CASES_DIR, defect.hit)), defect.hit).toBe(true)
      expect(existsSync(join(CASES_DIR, defect.clean)), defect.clean).toBe(true)
      expect(defect.hit).not.toBe(defect.clean)
      expect(defect.observation.length).toBeGreaterThan(0)
    }
  })

  it('contains no sensitive source identifiers or absolute paths in any fixture file', () => {
    const files = readdirSync(CASES_DIR).filter(name => name !== 'manifest.json')
    expect(files.length).toBeGreaterThan(0)
    for (const name of files) {
      const content = textFile(name)
      expect(SENSITIVE.test(content), `${name} leaks a source identifier`).toBe(false)
    }
  })

  it('keeps every draft loadable by validateSpecDraft with sanitized metadata and local figures', () => {
    for (const item of manifest.cases) {
      const raw = JSON.parse(textFile(item.draft)) as Record<string, unknown>
      const draft = validateSpecDraft(raw)
      expect(draft.meta.caseNumber).toMatch(/^fixture-/)
      expect(draft.meta.applicant).toBe('待补录')
      expect(draft.meta.inventor).toBe('待补录')
      expect(draft.meta.agent).toBe('待补录')
      expect(draft.meta.date).toBe('2026-01-01')
      expect([...draft.figureFiles].sort()).toEqual([...item.figures].sort())
      expect(typeof draft.abstractFigure === 'string' || typeof draft.abstractFigure === 'number').toBe(true)
    }
  })

  it('provides hit and clean controls for the abstract keyword line', () => {
    const defect = manifest.defects.find(item => item.id === 'abstract-keyword-line')
    expect(defect).toBeDefined()
    const hit = textFile(defect!.hit)
    const clean = textFile(defect!.clean)
    expect(hit).toMatch(/^(?:关键词|关键字)\s*[:：]/m)
    expect(clean).not.toMatch(/^(?:关键词|关键字)\s*[:：]/m)
    expect(clean.length).toBeGreaterThan(100)
    expect(checkAbstract({ abstract: hit }, false).find(v => v.rule === 'abstract_keyword_line')?.severity).toBe('error')
    expect(checkAbstract({ abstract: clean }, false).some(v => v.rule === 'abstract_keyword_line')).toBe(false)
  })

  it('provides outlined-path and text-element SVG controls', () => {
    const defect = manifest.defects.find(item => item.id === 'figure-text-outlined')
    expect(defect).toBeDefined()
    const hit = textFile(defect!.hit)
    const clean = textFile(defect!.clean)
    expect(countMatches(hit, /<text\b/g)).toBe(0)
    expect(countMatches(hit, /<path\b/g)).toBeGreaterThan(0)
    expect(countMatches(clean, /<text\b/g)).toBeGreaterThan(0)
    expect(clean).toMatch(/<text\b[^>]*font-size="/)
    expect(hit).toMatch(/width="210mm"/)
    expect(clean).toMatch(/width="210mm"/)
  })

  it('provides content-hygiene hit and clean excerpts', () => {
    const defect = manifest.defects.find(item => item.id === 'content-hygiene')
    expect(defect).toBeDefined()
    const hit = textFile(defect!.hit)
    const clean = textFile(defect!.clean)
    for (const marker of ['XX 知识产权代理事务所', '待补充', '关键词：', '免责声明：', '落款']) {
      expect(hit).toContain(marker)
      expect(clean).not.toContain(marker)
    }
    expect(clean).toContain('待补录')
  })

  it('includes only sanitized matter-log excerpts', () => {
    for (const item of manifest.cases) {
      const excerpt = textFile(item.matterLogExcerpt)
      expect(excerpt).toContain('Sanitized excerpt')
      expect(SENSITIVE.test(excerpt)).toBe(false)
    }
  })
})
