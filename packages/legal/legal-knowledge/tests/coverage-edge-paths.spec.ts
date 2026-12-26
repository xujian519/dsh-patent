import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { LegalRegulationSearchEngine } from '../src/legal/search.ts'
import { compareTieKeys, searchInMemory } from '../src/shared/memory-store.ts'
import {
  articleRowColumns,
  assignDatedColumns,
  isValidCaseDocType,
  isValidInterpretationType,
  isValidLegalLevel,
  LegalRowError,
  normalizeCaseDocType,
  normalizeInterpretationType,
  normalizeLegalLevel,
} from '../src/shared/row-text.ts'
import {
  extractNormalizedSearchTerms,
  normalizeSqlColumnValue,
} from '../src/shared/search-normalize.ts'
import { SqliteBackedEngine, SqliteFtsTable } from '../src/shared/sqlite-search.ts'

describe('row-text and search-normalize uncovered branches', () => {
  it('describes every raw row value kind and parses article, expiry, and enum columns', () => {
    expect(new LegalRowError('t', 'c', 5n, 'bad').message).toContain('5n')
    expect(new LegalRowError('t', 'c', null, 'bad').message).toContain('null')
    expect(new LegalRowError('t', 'c', undefined, 'bad').message).toContain('undefined')
    expect(new LegalRowError('t', 'c', [1], 'bad').message).toContain('[array]')
    expect(new LegalRowError('t', 'c', { a: 1 }, 'bad').message).toContain('[object]')
    expect(new LegalRowError('t', 'c', true, 'bad').message).toContain('true')
    expect(new LegalRowError('t', 'c', Symbol('s'), 'bad').message).toContain('Symbol(s)')
    expect(new LegalRowError('t', 'c', () => {}, 'bad').message).toContain('[unknown]')

    expect(articleRowColumns({
      effective_date: 2020,
      article_number: 5n,
      article_text: true,
    })).toEqual({ effectiveDate: '2020', articleNumber: 5, articleText: 'true' })
    expect(articleRowColumns({ article_number: ' 12 ' })).toEqual({
      effectiveDate: '',
      articleNumber: 12,
      articleText: '',
    })
    expect(articleRowColumns({ article_number: null, articleNumber: 7 })).toMatchObject({ articleNumber: 7 })
    expect(articleRowColumns({})).toMatchObject({ articleNumber: 0 })
    expect(articleRowColumns({ article_number: 3, articleNumber: 3 })).toMatchObject({ articleNumber: 3 })
    expect(() => articleRowColumns({ article_number: 0n })).toThrow(LegalRowError)
    expect(() => articleRowColumns({ article_number: BigInt(Number.MAX_SAFE_INTEGER) + 1n })).toThrow(LegalRowError)
    expect(() => articleRowColumns({ article_number: 0 })).toThrow(LegalRowError)
    expect(() => articleRowColumns({ article_number: 1.5 })).toThrow(LegalRowError)
    expect(() => articleRowColumns({ article_number: {} })).toThrow(LegalRowError)
    expect(() => articleRowColumns({ article_number: 3, articleNumber: 4 })).toThrow(LegalRowError)

    const bigintRecord: { publishDate?: string; expiryDate?: string; expired?: number; sourcePath?: string } = {}
    expect(assignDatedColumns(bigintRecord, {
      publish_date: 20200101,
      expiry_date: 20200102,
      expired: 1n,
      source_path: false,
    })).toEqual({
      publishDate: '20200101',
      expiryDate: '20200102',
      expired: 1,
      sourcePath: 'false',
    })
    expect(assignDatedColumns({}, { expired: 0n })).toEqual({ expired: 0 })
    expect(() => assignDatedColumns({}, { expired: 2n })).toThrow(LegalRowError)

    expect(normalizeLegalLevel(undefined)).toBe('其他')
    expect(normalizeLegalLevel('   ')).toBe('其他')
    expect(() => normalizeLegalLevel({})).toThrow(LegalRowError)
    expect(normalizeCaseDocType(null)).toBe('judgment')
    expect(normalizeCaseDocType('   ')).toBe('judgment')
    expect(() => normalizeCaseDocType({})).toThrow(LegalRowError)
    expect(normalizeInterpretationType(undefined)).toBe('judicial-interpretation')
    expect(normalizeInterpretationType('   ')).toBe('judicial-interpretation')
    expect(() => normalizeInterpretationType({})).toThrow(LegalRowError)
    expect(isValidLegalLevel('法律')).toBe(true)
    expect(isValidLegalLevel('BOGUS')).toBe(false)
    expect(isValidCaseDocType('judgment')).toBe(true)
    expect(isValidCaseDocType('BOGUS')).toBe(false)
    expect(isValidInterpretationType('judicial-interpretation')).toBe(true)
    expect(isValidInterpretationType('BOGUS')).toBe(false)
  })

  it('normalizes SQL column values and splits punctuation-heavy search terms', () => {
    expect(normalizeSqlColumnValue(null)).toBe('')
    expect(normalizeSqlColumnValue(undefined)).toBe('')
    expect(normalizeSqlColumnValue('ＡＢＣ')).toBe('abc')
    expect(normalizeSqlColumnValue(42)).toBe('42')
    expect(normalizeSqlColumnValue(5n)).toBe('5')
    expect(normalizeSqlColumnValue(true)).toBe('true')
    expect(normalizeSqlColumnValue({ a: 1 })).toBe('')

    expect(extractNormalizedSearchTerms('   ')).toEqual([])
    expect(extractNormalizedSearchTerms('(abc)')).toEqual(['abc'])
    expect(extractNormalizedSearchTerms('abc)')).toEqual(['abc'])
    expect(extractNormalizedSearchTerms('.net')).toEqual(['.net'])
    expect(extractNormalizedSearchTerms('a.b')).toEqual(['a.b'])
    expect(extractNormalizedSearchTerms('a. ')).toEqual(['a'])
    expect(extractNormalizedSearchTerms('a-b')).toEqual(['a-b'])
    expect(extractNormalizedSearchTerms('a-')).toEqual(['a'])
    expect(extractNormalizedSearchTerms('+foo')).toEqual(['foo'])
    expect(extractNormalizedSearchTerms('foo+')).toEqual(['foo'])
    expect(extractNormalizedSearchTerms('%foo')).toEqual(['foo'])
    expect(extractNormalizedSearchTerms('foo%')).toEqual(['foo%'])
    expect(extractNormalizedSearchTerms('12/34')).toEqual(['12/34'])
    expect(extractNormalizedSearchTerms('/abc')).toEqual(['abc'])
    expect(extractNormalizedSearchTerms('a/b')).toEqual(['a', 'b'])
  })

  it('compares tie keys and falls back to domain ids in memory sorting', () => {
    expect(compareTieKeys('a', 'b')).toBe(-1)
    expect(compareTieKeys('b', 'a')).toBe(1)
    expect(compareTieKeys('a', 'a')).toBe(0)

    const records: unknown[] = [
      null,
      'primitive',
      { caseId: 'case-a' },
      { regulationId: 'reg-b' },
      { interpretationId: 'interp-c' },
      { id: 'id-d' },
      { id: 42, caseId: undefined },
    ]
    const hits = searchInMemory(records, 'match', () => 'match', records.length)
    expect(hits).toHaveLength(records.length)
    expect(new Set(hits.map(hit => hit.record))).toEqual(new Set(records))
  })
})

describe('SQLite table and engine uncovered branches', () => {
  it('returns empty results for blank filters and reports non-row mapping errors', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)')
    db.prepare('INSERT INTO items (id, name) VALUES (?, ?)').run(1, 'item one')
    const warnings: string[] = []
    const logger = { warn: (message: string) => { warnings.push(message) } }
    const table = new SqliteFtsTable<{ limit?: number }, { id: string }>({ db, logger }, {
      table: 'items',
      alias: 'i',
      ftsTable: 'items_fts',
      likeColumns: ['name'],
      label: 'items',
      filterClause: () => ({ sql: '', params: [] }),
      toHit: (row) => {
        if (String(row.id) === '1') throw new Error('mapping failed')
        return { id: String(row.id) }
      },
    })
    try {
      expect(table.search('   ', {}, 1)).toEqual([])
      expect(table.findRowsLikePage('name', '\u200B', 10, 0)).toEqual([])
      expect(table.findRowsLikeAny(['name'], '   ', 10)).toEqual([])
      expect(table.search('item', {}, 1)).toEqual([])
      expect(warnings.join('\n')).toContain('mapping failed')
    } finally {
      table.close()
    }

    class ProbeEngine extends SqliteBackedEngine<{ limit?: number }, { id: string }> {
      constructor(connection: DatabaseSync) {
        super({ db: connection }, {
          table: 'items',
          alias: 'i',
          ftsTable: 'items_fts',
          likeColumns: ['name'],
          label: 'items',
          filterClause: () => ({ sql: '', params: [] }),
          toHit: row => ({ id: String(row.id) }),
        })
      }

      protected searchInMemory(): { id: string }[] {
        return []
      }

      read(mapRow: (row: Record<string, unknown>) => { id: string }): { id: string } | undefined {
        return this.readRecord('id', '1', mapRow, () => undefined)
      }
    }

    const probeDb = new DatabaseSync(':memory:')
    probeDb.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)')
    probeDb.prepare('INSERT INTO items (id, name) VALUES (?, ?)').run(1, 'item one')
    const probe = new ProbeEngine(probeDb)
    try {
      expect(() => probe.read(() => { throw new Error('read mapping failed') })).toThrow('read mapping failed')
    } finally {
      probe.close()
    }
  })

  it('treats zero-width regulation names as empty lookups', () => {
    expect(new LegalRegulationSearchEngine().findByName('\u200B')).toEqual([])
  })
})
