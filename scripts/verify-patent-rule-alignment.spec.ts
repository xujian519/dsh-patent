import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { beforeEach, describe, expect, it } from 'vitest'

import { captureGateOutput } from './process-gate.fixture.ts'

import { verifyCitation, loadLawBaselines } from '@deepseek-ai/dsh-patent-law'

import {
  checkAlignmentDocument,
  checkRuleProcedureAlignment,
  cites,
  loadAlignmentDocument,
  main,
} from './verify-patent-rule-alignment.ts'

const ROOT = join(import.meta.dirname, '..')

describe('rule and procedure alignment', () => {
  it('accepts the shipped alignment', () => {
    expect(checkRuleProcedureAlignment()).toEqual([])
  })

  it('细则第41条是撤回专利申请，不是复审请求', () => {
    const baselines = loadLawBaselines()
    const withdrawal = verifyCitation(
      { kind: 'law-article', law: '专利法实施细则', article: 41, paragraph: 1, raw: '专利法实施细则第41条第1款' },
      baselines,
      { proposition: '申请人撤回专利申请的' },
    )
    const reexamination = verifyCitation(
      { kind: 'law-article', law: '专利法实施细则', article: 41, paragraph: 1, raw: '专利法实施细则第41条第1款' },
      baselines,
      { proposition: '可以自收到通知之日起三个月内向国务院专利行政部门请求复审' },
    )
    expect(withdrawal.decision).toBe('valid')
    expect(reexamination.decision).not.toBe('valid')
  })

  it('细则第7条是保密专利，期限引擎不把它当作期限', () => {
    const baselines = loadLawBaselines()
    const secrecy = verifyCitation(
      { kind: 'law-article', law: '专利法实施细则', article: 7, paragraph: 1, raw: '专利法实施细则第7条第1款' },
      baselines,
      { proposition: '涉及国防利益需要保密的，由国防专利机构受理并进行审查' },
    )
    expect(secrecy.decision).toBe('valid')
    const deadline = join(ROOT, 'packages/patent/patent-deadline/src')
    const hits = walk(deadline).filter(text => text.includes('实施细则第7条') || text.includes('细则第七条'))
    expect(hits).toEqual([])
  })

  it('细则第4条第1款和第2款的递交日由调用方给出', () => {
    const delivery = readFileSync(join(ROOT, 'packages/patent/patent-deadline/src/delivery.ts'), 'utf8')
    expect(delivery).toContain('细则第4条第1款、第2款的递交日不在本引擎推算')
    expect(delivery).toContain('第3款的送达对象（代理机构或联系人）不产生日期')
  })

  it('rejects a computation quote the cited paragraph does not contain', () => {
    const document = loadAlignmentDocument()
    const row = computation(document, 'postal-presumed-receipt')
    row['provision'] = { law: '专利法实施细则', article: 4, paragraph: 4, quote: '满三十日' }
    expect(checkAlignmentDocument(document).join('\n')).toMatch(/postal-presumed-receipt/)
  })

  it('rejects an inventory that drops a shipped template', () => {
    const document = loadAlignmentDocument()
    if (!isRecord(document) || !Array.isArray(document['templates'])) throw new Error('templates')
    document['templates'].pop()
    expect(checkAlignmentDocument(document).join('\n')).toMatch(/没有条文清单/)
  })

  it('rejects an empty corrections list', () => {
    const document = loadAlignmentDocument()
    if (!isRecord(document)) throw new Error('document')
    document['corrections'] = []
    expect(checkAlignmentDocument(document).join('\n')).toContain('corrections 为空')
  })

  it('requires a paragraph or item only when the rule cites it', () => {
    expect(cites('专利法实施细则第48条', { law: '专利法实施细则', article: 48, paragraph: 1 })).toBe(false)
    expect(cites('专利法实施细则第48条第1款', { law: '专利法实施细则', article: 48, paragraph: 1 })).toBe(true)
    expect(cites('专利法第22条', { law: '专利法', article: 22, paragraph: 1 })).toBe(false)
    expect(cites('专利法第22条第2款', { law: '专利法', article: 22, paragraph: 2 })).toBe(true)
    expect(cites('专利法第25条第1款第（二）项', { law: '专利法', article: 25, paragraph: 1, item: 2 })).toBe(true)
    expect(cites('专利法第25条', { law: '专利法', article: 25, paragraph: 1, item: 2 })).toBe(false)
  })

  it('rejects a source anchor that only appears in comments', () => {
    const document = loadAlignmentDocument()
    if (!isRecord(document) || !Array.isArray(document['families'])) throw new Error('families')
    const families = document['families'].filter(isRecord)
    const links = families.flatMap(family => Array.isArray(family['links']) ? family['links'].filter(isRecord) : [])
    const link = links.find(entry => isRecord(entry['rule']) && entry['rule']['kind'] === 'source'
      && entry['rule']['file'] === 'packages/patent/patent-deadline/src/period.ts')
    if (!isRecord(link) || !isRecord(link['rule'])) throw new Error('period source link')
    link['rule']['anchor'] = 'The start day itself is not counted'
    expect(checkAlignmentDocument(document).join('\n')).toContain('只出现在注释里')
  })

  it('rejects a sourceAbsent directory that no longer exists', () => {
    const document = loadAlignmentDocument()
    const correction = corrections(document).find(entry => isRecord(entry) && isRecord(entry['sourceAbsent']))
    if (!isRecord(correction) || !isRecord(correction['sourceAbsent'])) throw new Error('sourceAbsent')
    correction['sourceAbsent']['dir'] = 'packages/patent/patent-deadline/MOVED-AWAY'
    expect(checkAlignmentDocument(document).join('\n')).toMatch(/sourceAbsent 指向的目录不存在/)
  })
})

/**
 * @param document - the inventory document.
 * @returns the numbering corrections.
 */
function corrections(document: unknown): unknown[] {
  if (!isRecord(document) || !Array.isArray(document['corrections'])) throw new Error('corrections')
  return document['corrections']
}

/**
 * @param document - the inventory document.
 * @param id - the computation id.
 * @returns the computation record.
 */
function computation(document: unknown, id: string): Record<string, unknown> {
  if (!isRecord(document) || !Array.isArray(document['computations'])) throw new Error('computations')
  for (const entry of document['computations']) {
    if (isRecord(entry) && entry['id'] === id) return entry
  }
  throw new Error(`missing computation ${id}`)
}

/**
 * @param value - a YAML value.
 * @returns whether the value is a string-keyed record.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @param dir - a source directory.
 * @returns the text of each TypeScript file under it.
 */
function walk(dir: string): string[] {
  const texts: string[] = []
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) texts.push(...walk(path))
    else if (entry.endsWith('.ts')) texts.push(readFileSync(path, 'utf8'))
  }
  return texts
}

describe('rule alignment gate main', () => {
  beforeEach(() => {
    process.exitCode = 0
  })

  it('passes on the packaged tree', () => {
    captureGateOutput()
    main()
    expect(process.exitCode).toBe(0)
  })

  it('fails loudly when the alignment asset is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-rule-alignment-'))
    captureGateOutput()
    try {
      expect(() => { main(root) }).toThrow(/ENOENT|no such file/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
