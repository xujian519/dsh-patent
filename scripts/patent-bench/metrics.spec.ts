import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { loadDataset, loadResults, sampleKey } from './dataset.ts'
import {
  canonicalizeId,
  canonicalUnique,
  ftoGroundTruth,
  hitRateAtK,
  invalidityScores,
  noveltyGroundTruth,
  noveltyScores,
  presScore,
} from './metrics.ts'
import { evaluateFto, evaluateInvalidity, evaluateNovelty } from './run.ts'
import type { EvaluationOptions } from './run.ts'

const temporaryRoots: string[] = []

function temporaryFile(name: string, content: string): string {
  const root = mkdtempSync(join(tmpdir(), 'patent-bench-'))
  temporaryRoots.push(root)
  const file = join(root, name)
  writeFileSync(file, content)
  return file
}

const options: EvaluationOptions = {
  kValues: [1, 2],
  presDepth: 10,
  collapsed: false,
  allowPartial: false,
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('identifier canonicalization', () => {
  it('trims and upper-cases identifiers', () => {
    expect(canonicalizeId(' cn123a ')).toBe('CN123A')
    expect(canonicalizeId(null)).toBe('')
  })

  it('drops empty and repeated identifiers in first-seen order', () => {
    expect(canonicalUnique(['CN1', 'cn1', '', 'CN2'])).toEqual(['CN1', 'CN2'])
  })
})

describe('novelty scoring', () => {
  it('unions direct and family-expanded ground truth', () => {
    const record = { pn_x: ['CN1'], pn_family_x: ['US2'], pn_x_family: ['CN1A'], pn_family_x_family: ['US2A'] }
    expect([...noveltyGroundTruth(record, false)].sort()).toEqual(['CN1', 'US2'])
    expect([...noveltyGroundTruth(record, true)].sort()).toEqual(['CN1A', 'US2A'])
    expect(noveltyGroundTruth({}, false).size).toBe(0)
  })

  it('reports top@K and recall@K per cutoff', () => {
    const score = noveltyScores(new Set(['A', 'B']), ['C', 'A'], [1, 2, 3])
    expect(score.topAtK[1]).toBe(0)
    expect(score.recallAtK[1]).toBe(0)
    expect(score.topAtK[2]).toBe(1)
    expect(score.recallAtK[2]).toBe(0.5)
    expect(score.recallAtK[3]).toBe(0.5)
  })

  it('does not let duplicates inflate recall', () => {
    const score = noveltyScores(new Set(['A', 'B']), ['A', 'A', 'A'], [3])
    expect(score.recallAtK[3]).toBe(0.5)
  })
})

describe('retrieval scoring', () => {
  it('treats an empty target list as not applicable', () => {
    expect(hitRateAtK([], ['A'], 1)).toBeNull()
    expect(presScore([], ['A'], 10)).toBeNull()
  })

  it('scores hit rate at the cutoff', () => {
    expect(hitRateAtK(['A'], ['X', 'A'], 1)).toBe(0)
    expect(hitRateAtK(['A'], ['X', 'A'], 2)).toBe(1)
  })

  it('scores PRES as 1 when every target leads the list', () => {
    expect(presScore(['A', 'B'], ['A', 'B'], 10)).toBe(1)
  })

  it('scores PRES as 0 when nothing is found within the depth', () => {
    expect(presScore(['A'], ['X'], 10)).toBe(0)
  })

  it('clamps PRES at 0 rather than returning a negative score', () => {
    expect(presScore(['A'], [], 1)).toBe(0)
  })

  it('reads FTO risk patents from application numbers', () => {
    const record = { case_id: 'c1', related_patent_detail: [{ apno: 'US1' }, {}, { apno: ' us1 ' }] }
    expect(ftoGroundTruth(record)).toEqual(['US1'])
  })
})

describe('invalidity scoring', () => {
  const record = {
    data_id: 1,
    invalid_evidence_patent: ['A', 'B'],
    invalid_evidence_patent_role: { primary_reference: ['A'] },
  }

  it('separates core and complete reference sets', () => {
    const atOne = invalidityScores(record, ['X', 'A'], 1)
    expect(atOne.core).toEqual({ hit: 0, recall: 0 })
    expect(atOne.complete).toEqual({ hit: 0, recall: 0 })

    const atTwo = invalidityScores(record, ['X', 'A'], 2)
    expect(atTwo.core).toEqual({ hit: 1, recall: 1 })
    expect(atTwo.complete).toEqual({ hit: 1, recall: 0.5 })
  })

  it('scores the full list when no cutoff is given', () => {
    const full = invalidityScores(record, ['X', 'B', 'A'])
    expect(full.core).toEqual({ hit: 1, recall: 1 })
    expect(full.complete).toEqual({ hit: 1, recall: 1 })
  })

  it('marks core as not applicable when a case has no primary reference', () => {
    const withoutCore = { data_id: 2, invalid_evidence_patent: ['A'] }
    expect(invalidityScores(withoutCore, ['A'], 5).core).toBeNull()
  })
})

describe('dataset loading', () => {
  it('rejects a ranked result that is a bare string', () => {
    const file = temporaryFile('results.json', JSON.stringify({ a: 'CN1' }))
    expect(() => loadResults(file)).toThrow(/must be an array/)
  })

  it('names the offending line for malformed JSONL', () => {
    const file = temporaryFile('test.jsonl', '{"case_id":"a"}\nnot-json\n')
    expect(() => loadDataset('fto', file)).toThrow(/test\.jsonl:2/)
  })

  it('flattens a family expansion published as an object of arrays', () => {
    const file = temporaryFile(
      'test.jsonl',
      `${JSON.stringify({ pn_x: ['A'], pn_x_family: { f1: ['A'], f2: ['B', 'C'] } })}\n`,
    )
    const dataset = loadDataset('novelty', file)
    if (dataset.id !== 'novelty') throw new Error('expected a novelty dataset')
    expect(dataset.records[0]?.pn_x_family).toEqual(['A', 'B', 'C'])
  })

  it('falls back from id to publication number to position for novelty keys', () => {
    expect(sampleKey('novelty', { id: 7, pn: 'CN1' }, 0)).toBe('7')
    expect(sampleKey('novelty', { pn: 'CN1' }, 0)).toBe('CN1')
    expect(sampleKey('novelty', {}, 3)).toBe('3')
  })
})

describe('strict versus partial scoring', () => {
  const novelty = {
    id: 'novelty' as const,
    records: [{ pn: 'Q1', pn_x: ['A'] }, { pn: 'Q2', pn_x: ['B'] }],
  }

  it('scores a missing submission as 0 in strict mode', () => {
    const result = evaluateNovelty(novelty, { Q1: ['A'] }, options)
    expect(result.samplesScored).toBe(2)
    expect(result.samplesMissingResults).toBe(1)
    expect(result.metrics).toContainEqual({ name: 'top@1', value: 0.5, kind: 'percent' })
  })

  it('skips a missing submission in partial mode', () => {
    const result = evaluateNovelty(novelty, { Q1: ['A'] }, { ...options, allowPartial: true })
    expect(result.samplesScored).toBe(1)
    expect(result.samplesMissingResults).toBe(1)
    expect(result.metrics).toContainEqual({ name: 'top@1', value: 1, kind: 'percent' })
  })

  it('excludes cases without a core reference from the core denominator only', () => {
    const invalidity = {
      id: 'invalidity' as const,
      records: [
        { data_id: 1, invalid_evidence_patent: ['A'], invalid_evidence_patent_role: { primary_reference: ['A'] } },
        { data_id: 2, invalid_evidence_patent: ['B'] },
      ],
    }
    const result = evaluateInvalidity(invalidity, { '1': ['A'], '2': ['B'] }, options)
    expect(result.metrics).toContainEqual({ name: 'core recall@1', value: 1, kind: 'percent' })
    expect(result.metrics).toContainEqual({ name: 'complete recall@1', value: 1, kind: 'percent' })
  })

  it('scores FTO with hit rate and PRES', () => {
    const fto = {
      id: 'fto' as const,
      records: [
        { case_id: 'c1', related_patent_detail: [{ apno: 'A' }] },
        { case_id: 'c2', related_patent_detail: [{ apno: 'B' }] },
      ],
    }
    const result = evaluateFto(fto, { c1: ['A'], c2: ['X'] }, { ...options, kValues: [1] })
    expect(result.metrics).toContainEqual({ name: 'hit rate@1', value: 0.5, kind: 'percent' })
    expect(result.samplesScored).toBe(2)
  })
})
