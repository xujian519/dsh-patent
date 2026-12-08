/**
 * Case-anchor index: the shipped asset loads, filters by topic and statute,
 * honors the result cap, and rejects a malformed file loudly. The asset itself
 * is generated (`scripts/generate-case-anchors.py`); this spec pins the loader
 * and query contract, not the selection content.
 */
import { describe, expect, it } from 'vitest'
import {
  CaseAnchorIndex,
  DEFAULT_CASE_ANCHOR_LIMIT,
  MAX_CASE_ANCHOR_LIMIT,
  parseCaseAnchorsDocument,
  resolveCaseAnchorAssetPath,
} from '../src/case-anchors/index.ts'
import type { CaseAnchor } from '../src/case-anchors/types.ts'

/** Build one anchor with every field set. */
function anchor(overrides: Partial<CaseAnchor> = {}): CaseAnchor {
  return {
    id: '566693',
    basis: ['A22.2', 'A22.3'],
    topic: '创造性',
    subtopic: '技术启示',
    proposition: '区别特征未被现有技术公开，且不存在结合启示。',
    decisionNumber: '566693',
    caseNumber: '4W116319',
    decisionType: '无效',
    result: '维持专利权有效',
    inventionName: '一种装置',
    sourcePath: '无效复审决定/008073341.md',
    ...overrides,
  }
}

/** Wrap anchors into a valid asset document. */
function document(anchors: CaseAnchor[]): string {
  return JSON.stringify({
    version: 1,
    source: { corpus: 'c', records: 1, selection: 's', note: 'n' },
    stats: { scanned: 1, selected: 1, skipped: {}, perTopic: 30 },
    anchors,
  })
}

describe('shipped case-anchor asset', () => {
  it('resolves and loads', () => {
    const path = resolveCaseAnchorAssetPath()
    expect(path).toBeDefined()
    const index = CaseAnchorIndex.fromFile(path as string)
    expect(index.size).toBeGreaterThan(500)
  })

  it('every anchor carries a non-empty proposition and a decision number', () => {
    const path = resolveCaseAnchorAssetPath() as string
    const index = CaseAnchorIndex.fromFile(path)
    for (const hit of index.search({ limit: MAX_CASE_ANCHOR_LIMIT })) {
      expect(hit.proposition.length).toBeGreaterThan(0)
      expect(hit.decisionNumber).not.toBe('')
    }
  })
})

describe('CaseAnchorIndex.search', () => {
  const index = new CaseAnchorIndex([
    anchor({ id: '1', decisionNumber: '1', topic: '创造性', subtopic: '技术启示' }),
    anchor({ id: '2', decisionNumber: '2', topic: '创造性', subtopic: '公知常识', basis: ['A22.3'] }),
    anchor({ id: '3', decisionNumber: '3', topic: '新颖性', subtopic: '隐含公开', basis: ['A22.2'] }),
  ])

  it('filters by topic', () => {
    expect(index.search({ topic: '创造性' }).map(hit => hit.id)).toEqual(['1', '2'])
  })

  it('matches a subtopic name too', () => {
    expect(index.search({ topic: '隐含公开' }).map(hit => hit.id)).toEqual(['3'])
  })

  it('filters by statute label', () => {
    expect(index.search({ basis: 'A22.2' }).map(hit => hit.id)).toEqual(['1', '3'])
  })

  it('combines both filters', () => {
    expect(index.search({ topic: '创造性', basis: 'A22.2' }).map(hit => hit.id)).toEqual(['1'])
  })

  it('treats blank filters as absent', () => {
    expect(index.search({ topic: '  ', basis: '' }).map(hit => hit.id)).toEqual(['1', '2', '3'])
  })

  it('defaults the cap and clamps an excessive one', () => {
    const many = new CaseAnchorIndex(Array.from({ length: 40 }, (_, i) => anchor({ id: String(i) })))
    expect(many.search()).toHaveLength(DEFAULT_CASE_ANCHOR_LIMIT)
    expect(many.search({ limit: 999 })).toHaveLength(MAX_CASE_ANCHOR_LIMIT)
  })

  it('truncates a fractional cap and falls back for a non-positive or non-finite one', () => {
    const many = new CaseAnchorIndex(Array.from({ length: 40 }, (_, i) => anchor({ id: String(i) })))
    expect(many.search({ limit: 3.9 })).toHaveLength(3)
    expect(many.search({ limit: 0 })).toHaveLength(DEFAULT_CASE_ANCHOR_LIMIT)
    expect(many.search({ limit: Number.NaN })).toHaveLength(DEFAULT_CASE_ANCHOR_LIMIT)
  })
})

describe('parseCaseAnchorsDocument', () => {
  it('rejects invalid JSON', () => {
    expect(() => parseCaseAnchorsDocument('{', 'f.json')).toThrow(/不是合法 JSON/)
  })

  it('rejects a non-object root', () => {
    expect(() => parseCaseAnchorsDocument('[]', 'f.json')).toThrow(/根对象/)
  })

  it('rejects an unsupported version', () => {
    expect(() => parseCaseAnchorsDocument(JSON.stringify({ version: 2, anchors: [] }), 'f.json')).toThrow(/version/)
  })

  it('rejects a non-array anchors field', () => {
    expect(() => parseCaseAnchorsDocument(JSON.stringify({ version: 1, anchors: {} }), 'f.json')).toThrow(/anchors/)
  })

  it('rejects a non-object anchor entry', () => {
    const broken = JSON.stringify({ version: 1, source: {}, stats: {}, anchors: [null] })
    expect(() => parseCaseAnchorsDocument(broken, 'f.json')).toThrow(/anchors\[0\]/)
  })

  it('rejects a non-string field', () => {
    const broken = JSON.parse(document([anchor()])) as { anchors: Record<string, unknown>[] }
    broken.anchors[0]!.topic = 7
    expect(() => parseCaseAnchorsDocument(JSON.stringify(broken), 'f.json')).toThrow(/topic/)
  })

  it('rejects a non-string-array basis', () => {
    const broken = JSON.parse(document([anchor()])) as { anchors: Record<string, unknown>[] }
    broken.anchors[0]!.basis = 'A22.3'
    expect(() => parseCaseAnchorsDocument(JSON.stringify(broken), 'f.json')).toThrow(/basis/)
  })
})
