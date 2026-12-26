import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CaseLawSearchEngine,
  JudicialInterpretationSearch,
  LegalKnowledge,
  LegalRegulationSearchEngine,
  installLegalKnowledgeDb,
} from '../src/index.ts'
import { extractSearchTerms, searchInMemory } from '../src/shared/memory-store.ts'
import { articleRowColumns, assignDatedColumns, LegalRowError } from '../src/shared/row-text.ts'
import { SqliteFtsTable } from '../src/shared/sqlite-search.ts'
import type {
  CaseLawRecord,
  GuidingCaseRecord,
  JudicialInterpretationRecord,
  LegalRegulationRecord,
} from '../src/types.ts'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'legal-knowledge-regress-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function caseRecord(overrides: Partial<CaseLawRecord> & { caseId: string }): CaseLawRecord {
  return {
    docType: 'judgment',
    caseName: '合同纠纷案',
    court: '人民法院',
    decisionDate: '2023-01-01',
    caseNumber: '(2023)民终1号',
    caseType: '民事',
    fullText: '合同纠纷全文',
    ...overrides,
  }
}

function regulationRecord(overrides: Partial<LegalRegulationRecord> & { regulationId: string }): LegalRegulationRecord {
  return {
    regulationName: '民法典',
    level: '法律',
    effectiveDate: '2020-01-01',
    articleNumber: 1,
    articleText: '合同条文',
    validity: 'in-force',
    ...overrides,
  }
}

function interpretationRecord(
  overrides: Partial<JudicialInterpretationRecord> & { interpretationId: string },
): JudicialInterpretationRecord {
  return {
    interpretationName: '合同司法解释',
    interpretationType: 'judicial-interpretation',
    issuingBody: '最高人民法院',
    documentNumber: '法释〔2023〕1号',
    effectiveDate: '2023-01-01',
    articleNumber: 1,
    articleText: '合同解释',
    validity: 'in-force',
    ...overrides,
  }
}

function guidingRecord(overrides: Partial<GuidingCaseRecord> & { caseId: string }): GuidingCaseRecord {
  return {
    guidingCaseNumber: '指导案例1号',
    caseName: '居间合同案',
    court: '人民法院',
    decisionDate: '2011-01-01',
    caseType: '民事',
    keyPoints: '居间报酬',
    relatedLaws: [],
    fullText: '居间合同全文',
    ...overrides,
  }
}

function createCaseDb(rows: CaseLawRecord[]): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE case_law (
      id INTEGER PRIMARY KEY, case_id TEXT, doc_type TEXT, case_name TEXT, court TEXT,
      decision_date TEXT, case_number TEXT, case_type TEXT, full_text TEXT, summary TEXT
    )
  `)
  const insert = db.prepare(`
    INSERT INTO case_law (case_id, doc_type, case_name, court, decision_date, case_number, case_type, full_text, summary)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  for (const row of rows) {
    insert.run(
      row.caseId, row.docType, row.caseName, row.court, row.decisionDate, row.caseNumber,
      row.caseType, row.fullText, row.summary ?? null,
    )
  }
  return db
}

function createRegulationDb(rows: Array<Record<string, SQLInputValue | undefined>>): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE legal_regulations (
      id INTEGER PRIMARY KEY, regulation_id TEXT, regulation_name TEXT, level TEXT,
      publish_date TEXT, effective_date TEXT, expiry_date TEXT, expired,
      article_number, article_text TEXT, source_path TEXT
    )
  `)
  const insert = db.prepare(`
    INSERT INTO legal_regulations
      (regulation_id, regulation_name, level, publish_date, effective_date, expiry_date, expired, article_number, article_text, source_path)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  for (const row of rows) {
    insert.run(
      row.regulation_id ?? null, row.regulation_name ?? null, row.level ?? '法律', row.publish_date ?? null,
      row.effective_date ?? '2020-01-01', row.expiry_date ?? null, row.expired ?? null,
      row.article_number ?? 1, row.article_text ?? '条文', row.source_path ?? null,
    )
  }
  return db
}

function createInterpretationDb(rows: Array<Record<string, SQLInputValue | undefined>>): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE judicial_interpretations (
      id INTEGER PRIMARY KEY, interpretation_id TEXT, interpretation_name TEXT, interpretation_type TEXT,
      issuing_body TEXT, document_number TEXT, publish_date TEXT, effective_date TEXT, expiry_date TEXT,
      expired, article_number, article_text TEXT, source_path TEXT
    )
  `)
  const insert = db.prepare(`
    INSERT INTO judicial_interpretations
      (interpretation_id, interpretation_name, interpretation_type, issuing_body, document_number,
       publish_date, effective_date, expiry_date, expired, article_number, article_text, source_path)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  for (const row of rows) {
    insert.run(
      row.interpretation_id ?? null, row.interpretation_name ?? null, row.interpretation_type ?? null,
      row.issuing_body ?? '最高人民法院', row.document_number ?? '法释〔2023〕1号',
      row.publish_date ?? null, row.effective_date ?? '2023-01-01', row.expiry_date ?? null,
      row.expired ?? null, row.article_number ?? 1, row.article_text ?? '解释条文',
      row.source_path ?? null,
    )
  }
  return db
}

function createGuidingDb(rows: GuidingCaseRecord[]): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE guiding_cases (
      id INTEGER PRIMARY KEY, case_id TEXT, guiding_case_number TEXT, case_name TEXT, court TEXT,
      decision_date TEXT, case_type TEXT, key_points TEXT, related_laws TEXT, full_text TEXT
    )
  `)
  const insert = db.prepare(`
    INSERT INTO guiding_cases
      (case_id, guiding_case_number, case_name, court, decision_date, case_type, key_points, related_laws, full_text)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  for (const row of rows) {
    insert.run(
      row.caseId, row.guidingCaseNumber, row.caseName, row.court, row.decisionDate,
      row.caseType, row.keyPoints, JSON.stringify(row.relatedLaws), row.fullText,
    )
  }
  return db
}

describe('F-LEG-039 and F-LEG-072 Unicode search normalization across backends', () => {
  const records: CaseLawRecord[] = [
    caseRecord({ caseId: 'c1', caseName: 'ÄBC contract', court: 'Ärztehof', fullText: 'contract text' }),
    caseRecord({ caseId: 'c2', caseName: 'ABC contract case', court: 'Beijing', fullText: '合同成立并生效' }),
    caseRecord({ caseId: 'c3', caseName: 'café contract', court: 'Court', fullText: '合\u200B同成立' }),
    caseRecord({ caseId: 'c4', caseName: '合\u00AD同纠纷', court: 'Court', fullText: '合\u2060同成立' }),
    caseRecord({ caseId: 'c5', caseName: 'ＡＢＣ stored full width', court: 'Court', fullText: 'full width' }),
  ]

  it('matches non-ASCII case folding in text and court filters on both backends', () => {
    const memory = new CaseLawSearchEngine(records)
    const db = createCaseDb(records)
    const sqlite = new CaseLawSearchEngine({ db })
    try {
      for (const query of ['äbc', 'Äbc']) {
        expect(memory.search(query).map(hit => hit.caseId)).toContain('c1')
        expect(sqlite.search(query).map(hit => hit.caseId)).toContain('c1')
      }
      expect(memory.search('contract', { court: 'ärzte' }).map(hit => hit.caseId)).toEqual(['c1'])
      expect(sqlite.search('contract', { court: 'ärzte' }).map(hit => hit.caseId)).toEqual(['c1'])
    } finally {
      sqlite.close()
    }
  })

  it('folds full-width widths, zero-width characters, and NFC/NFKC composition in queries and records', () => {
    const memory = new CaseLawSearchEngine(records)
    const db = createCaseDb(records)
    const sqlite = new CaseLawSearchEngine({ db })
    try {
      for (const query of ['ＡＢＣ', 'abc']) {
        expect(memory.search(query).map(hit => hit.caseId).sort()).toEqual(['c2', 'c5'])
        expect(sqlite.search(query).map(hit => hit.caseId).sort()).toEqual(['c2', 'c5'])
      }
      for (const query of ['合\u200B同', '合\u00AD同', '合\u2060同']) {
        expect(memory.search(query).map(hit => hit.caseId).sort()).toEqual(['c2', 'c3', 'c4'])
        expect(sqlite.search(query).map(hit => hit.caseId).sort()).toEqual(['c2', 'c3', 'c4'])
      }
      for (const query of ['café', 'cafe\u0301']) {
        expect(memory.search(query).map(hit => hit.caseId)).toContain('c3')
        expect(sqlite.search(query).map(hit => hit.caseId)).toContain('c3')
      }
    } finally {
      sqlite.close()
    }
  })
})

describe('F-LEG-070, F-LEG-071, and F-LEG-055 tokenizer and distinct scoring', () => {
  it('splits terminal punctuation while preserving domain punctuation and single characters', () => {
    expect(extractSearchTerms('合同?')).toEqual(['合同'])
    expect(extractSearchTerms('合同？')).toEqual(['合同'])
    expect(extractSearchTerms('合同 生效!')).toEqual(['合同', '生效'])
    expect(extractSearchTerms('合同 生效！')).toEqual(['合同', '生效'])
    expect(extractSearchTerms('合同...生效')).toEqual(['合同', '生效'])
    expect(extractSearchTerms('，。？！...')).toEqual([])
    expect(extractSearchTerms('债')).toEqual(['债'])
    expect(extractSearchTerms('3.5 2024-01-01 50% C++ .NET v1.2 (2023)京01民终1号')).toEqual([
      '3.5', '2024-01-01', '50%', 'c++', '.net', 'v1.2', '(2023)京01民终1号',
    ])
    expect(extractSearchTerms('违约 违约 合同 保证')).toEqual(['违约', '合同', '保证'])
    expect(extractSearchTerms('ABC abc')).toEqual(['abc'])
  })

  it('does not double-score repeated query words and ranks distinct-term coverage first', () => {
    const records = [
      caseRecord({ caseId: 'A', caseName: '违约', fullText: '' }),
      caseRecord({ caseId: 'B', caseName: '合同保证', fullText: '' }),
    ]
    const memory = new CaseLawSearchEngine(records)
    expect(memory.search('违约 违约 合同 保证', { limit: 1 }).map(hit => hit.caseId)).toEqual(['B'])
    expect(memory.search('违约 违约 合同 保证').map(hit => hit.caseId)).toEqual(['B', 'A'])
    const direct = searchInMemory(records, '违约 违约 合同 保证', record => record.caseName, 1)
    expect(direct[0]?.record.caseId).toBe('B')
  })

  it('matches punctuation and single-character CN queries on memory and SQLite LIKE', () => {
    const records = [
      caseRecord({ caseId: 'A', caseName: '合同成立', fullText: '债务人应履行债务' }),
      caseRecord({ caseId: 'B', caseName: '合同成立并生效', fullText: '' }),
    ]
    const memory = new CaseLawSearchEngine(records)
    const db = createCaseDb(records)
    const sqlite = new CaseLawSearchEngine({ db })
    try {
      expect(memory.search('合同?').map(hit => hit.caseId).sort()).toEqual(['A', 'B'])
      expect(sqlite.search('合同？').map(hit => hit.caseId).sort()).toEqual(['A', 'B'])
      expect(memory.search('合同 生效!', { limit: 1 }).map(hit => hit.caseId)).toEqual(['B'])
      expect(memory.search('债').map(hit => hit.caseId)).toEqual(['A'])
      expect(sqlite.search('债').map(hit => hit.caseId)).toEqual(['A'])
    } finally {
      sqlite.close()
    }
    const regulations = new LegalRegulationSearchEngine([
      regulationRecord({ regulationId: 'reg-1', articleText: '债务人应履行债务' }),
    ])
    expect(regulations.search('债').map(hit => hit.regulationId)).toEqual(['reg-1'])
    const interpretations = new JudicialInterpretationSearch({
      interpretations: [interpretationRecord({ interpretationId: 'int-1', articleText: '债务人应履行债务' })],
    })
    expect(interpretations.search('债').map(hit => hit.interpretationId)).toEqual(['int-1'])
  })
})

describe('F-LEG-067 deterministic tie ordering and F-LEG-068 blank filters', () => {
  it('orders equal scores by domain id independent of input and insert order', () => {
    const rows = [
      caseRecord({ caseId: 'B', caseName: '合同有效', fullText: '' }),
      caseRecord({ caseId: 'A', caseName: '合同成立', fullText: '' }),
    ]
    const memory = new CaseLawSearchEngine(rows)
    const db = createCaseDb(rows)
    const sqlite = new CaseLawSearchEngine({ db })
    try {
      expect(memory.search('合同', { limit: 1 }).map(hit => hit.caseId)).toEqual(['A'])
      expect(sqlite.search('合同', { limit: 1 }).map(hit => hit.caseId)).toEqual(['A'])
      expect(memory.search('合同').map(hit => hit.caseId)).toEqual(['A', 'B'])
      expect(sqlite.search('合同').map(hit => hit.caseId)).toEqual(['A', 'B'])
    } finally {
      sqlite.close()
    }

    const regulations = [
      regulationRecord({ regulationId: 'reg-B', regulationName: '合同法B', articleText: '合同' }),
      regulationRecord({ regulationId: 'reg-A', regulationName: '合同法A', articleText: '合同' }),
    ]
    const regMemory = new LegalRegulationSearchEngine(regulations)
    const regDb = createRegulationDb(regulations.map(row => ({
      regulation_id: row.regulationId, regulation_name: row.regulationName, level: row.level,
      effective_date: row.effectiveDate, article_number: row.articleNumber, article_text: row.articleText,
    })))
    const regSqlite = new LegalRegulationSearchEngine({ db: regDb })
    try {
      expect(regMemory.search('合同', { limit: 1 }).map(hit => hit.regulationId)).toEqual(['reg-A'])
      expect(regSqlite.search('合同', { limit: 1 }).map(hit => hit.regulationId)).toEqual(['reg-A'])
    } finally {
      regSqlite.close()
    }

    const interpretations = [
      interpretationRecord({ interpretationId: 'int-B', interpretationName: '解释B', articleText: '合同' }),
      interpretationRecord({ interpretationId: 'int-A', interpretationName: '解释A', articleText: '合同' }),
    ]
    const intMemory = new JudicialInterpretationSearch({ interpretations })
    const intDb = createInterpretationDb(interpretations.map(row => ({
      interpretation_id: row.interpretationId, interpretation_name: row.interpretationName,
      article_text: row.articleText,
    })))
    const intSqlite = new JudicialInterpretationSearch({ db: intDb })
    try {
      expect(intMemory.search('合同', { limit: 1 }).map(hit => hit.interpretationId)).toEqual(['int-A'])
      expect(intSqlite.search('合同', { limit: 1 }).map(hit => hit.interpretationId)).toEqual(['int-A'])
    } finally {
      intSqlite.close()
    }

    const guiding = [
      guidingRecord({ caseId: 'gc-B', caseName: '合同案例B' }),
      guidingRecord({ caseId: 'gc-A', caseName: '合同案例A' }),
    ]
    const gcMemory = new JudicialInterpretationSearch({ guidingCases: guiding })
    const gcDb = createGuidingDb(guiding)
    const gcSqlite = new JudicialInterpretationSearch({ db: gcDb })
    try {
      expect(gcMemory.searchGuidingCases('合同', 1).map(hit => hit.caseId)).toEqual(['gc-A'])
      expect(gcSqlite.searchGuidingCases('合同', 1).map(hit => hit.caseId)).toEqual(['gc-A'])
    } finally {
      gcSqlite.close()
    }
  })

  it('treats blank caseType, court, and level filters as no filter on both backends', () => {
    const rows = [
      caseRecord({ caseId: 'A', caseType: 'civil', court: 'Beijing', caseName: '合同' }),
      caseRecord({ caseId: 'B', caseType: 'civil', court: 'Shanghai', caseName: '合同' }),
    ]
    const memory = new CaseLawSearchEngine(rows)
    const db = createCaseDb(rows)
    const sqlite = new CaseLawSearchEngine({ db })
    try {
      expect(memory.search('合同', { caseType: '', court: '' }).map(hit => hit.caseId).sort()).toEqual(['A', 'B'])
      expect(sqlite.search('合同', { caseType: '', court: '' }).map(hit => hit.caseId).sort()).toEqual(['A', 'B'])
    } finally {
      sqlite.close()
    }
    const regs = [
      regulationRecord({ regulationId: 'reg-1', regulationName: '甲', articleText: '合同' }),
      regulationRecord({ regulationId: 'reg-2', regulationName: '乙', articleText: '合同' }),
    ]
    const regMemory = new LegalRegulationSearchEngine(regs)
    expect(regMemory.search('合同', { level: '' as never }).map(hit => hit.regulationId).sort()).toEqual(['reg-1', 'reg-2'])
  })
})

describe('F-LEG-040, F-LEG-048, F-LEG-052, F-LEG-031 strict row validation', () => {
  it('parses article numbers strictly and exposes structured row errors', () => {
    expect(articleRowColumns({})).toEqual({ effectiveDate: '', articleNumber: 0, articleText: '' })
    expect(articleRowColumns({ article_number: '12' }).articleNumber).toBe(12)
    expect(articleRowColumns({ article_number: 3, articleNumber: 3 }).articleNumber).toBe(3)
    for (const bad of [2.5, -3, 0, Number.NaN, Number.POSITIVE_INFINITY, 'abc', '0x10', '3abc', true]) {
      expect(() => articleRowColumns({ article_number: bad }), String(bad)).toThrow(LegalRowError)
    }
    expect(() => articleRowColumns({ article_number: 3, articleNumber: 4 })).toThrow(LegalRowError)

    expect(assignDatedColumns({}, { expired: 1 }, 't')).toEqual({ expired: 1 })
    expect(assignDatedColumns({}, { expired: '1' }, 't')).toEqual({ expired: 1 })
    expect(assignDatedColumns({}, { expired: ' 1 ' }, 't')).toEqual({ expired: 1 })
    expect(assignDatedColumns({}, { expired: '0' }, 't')).toEqual({ expired: 0 })
    for (const bad of [0.5, 2, -1, Number.NaN, 'yes', '', '1.0', true, false]) {
      expect(() => assignDatedColumns({}, { expired: bad }, 't'), String(bad)).toThrow(LegalRowError)
    }
  })

  it('skips bad rows while keeping valid rows and excludes text-expired rows from search and lookup', () => {
    const warnings: string[] = []
    const rows = [
      { regulation_id: 'good', regulation_name: '合同法', level: '法律', expired: 0, article_number: 5, article_text: 'contract keyword' },
      { regulation_id: 'expired-text', regulation_name: '旧法', level: '法律', expired: '1', article_number: 2, article_text: 'contract keyword' },
      { regulation_id: 'bad-expired', regulation_name: '坏法', level: '法律', expired: 'yes', article_number: 2, article_text: 'contract keyword' },
      { regulation_id: 'bad-article', regulation_name: '坏条', level: '法律', expired: 0, article_number: 2.5, article_text: 'contract keyword' },
      { regulation_id: 'bogus-level', regulation_name: '坏级', level: 'BOGUS', expired: 0, article_number: 1, article_text: 'contract keyword' },
    ]
    const db = createRegulationDb(rows)
    const engine = new LegalRegulationSearchEngine({ db, logger: { warn: (message) => { warnings.push(message) } } })
    try {
      const hits = engine.search('contract', { asOf: '2026-12-24' })
      expect(hits.map(hit => hit.regulationId)).toEqual(['good'])
      expect(hits[0]?.validity).toBe('in-force')
      expect(engine.getById('expired-text', { asOf: '2026-12-24' })).toBeUndefined()
      expect(engine.getById('bad-article', { asOf: '2026-12-24' })).toBeUndefined()
      expect(engine.getById('bogus-level', { asOf: '2026-12-24' })).toBeUndefined()
      expect(warnings.join('\n')).toContain('BOGUS')
      expect(warnings.join('\n')).toContain('2.5')
      expect(warnings.join('\n')).toContain('expired')
      const memory = new LegalRegulationSearchEngine([
        regulationRecord({ regulationId: 'mem-expired', expired: 1, articleText: 'contract keyword' }),
        regulationRecord({ regulationId: 'mem-good', expired: 0, articleText: 'contract keyword' }),
      ])
      expect(memory.search('contract', { asOf: '2026-12-24' }).map(hit => hit.regulationId)).toEqual(['mem-good'])
    } finally {
      engine.close()
    }
  })

  it('rejects unknown enums in case law, regulations, and interpretations with warnings', () => {
    const warnings: string[] = []
    const logger = { warn: (message: string) => { warnings.push(message) } }
    const caseRows = [
      caseRecord({ caseId: 'case-good', docType: 'judgment', caseName: '合同 good' }),
    ]
    const db = createCaseDb(caseRows)
    db.prepare(`
      INSERT INTO case_law (case_id, doc_type, case_name, court, decision_date, case_number, case_type, full_text, summary)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('case-bad', 'BOGUS', '合同 bad', 'court', '2023-01-01', 'n', '民事', 'x', null)
    const cases = new CaseLawSearchEngine({ db, logger })
    try {
      expect(cases.search('合同').map(hit => hit.caseId)).toEqual(['case-good'])
      expect(cases.getById('case-bad')).toBeUndefined()
      expect(warnings.join('\n')).toContain('BOGUS')
    } finally {
      cases.close()
    }
    const warnings2: string[] = []
    const intDb = createInterpretationDb([
      { interpretation_id: 'int-good', interpretation_name: '合同解释', interpretation_type: 'judicial-interpretation', article_text: '合同' },
      { interpretation_id: 'int-bad', interpretation_name: '坏解释', interpretation_type: 'BOGUS', article_text: '合同' },
    ])
    const interpretations = new JudicialInterpretationSearch({ db: intDb, logger: { warn: (m) => { warnings2.push(m) } } })
    try {
      expect(interpretations.search('合同').map(hit => hit.interpretationId)).toEqual(['int-good'])
      expect(interpretations.getById('int-bad')).toBeUndefined()
      expect(warnings2.join('\n')).toContain('BOGUS')
    } finally {
      interpretations.close()
    }
  })

  it('skips corrupt regulation rows during findByName and drops whitespace related-laws text', () => {
    const warnings: string[] = []
    const db = createRegulationDb([
      { regulation_id: 'bad', regulation_name: '坏法', level: 'BOGUS', article_number: 1, article_text: '合同' },
    ])
    const engine = new LegalRegulationSearchEngine({ db, logger: { warn: (message) => { warnings.push(message) } } })
    try {
      expect(engine.findByName('坏法')).toEqual([])
      expect(warnings.join('\n')).toContain('BOGUS')
    } finally {
      engine.close()
    }
    const guidingDb = createGuidingDb([guidingRecord({ caseId: 'blank', relatedLaws: [] })])
    guidingDb.prepare('UPDATE guiding_cases SET related_laws = ? WHERE case_id = ?').run('   ', 'blank')
    const interpretations = new JudicialInterpretationSearch({ db: guidingDb })
    try {
      expect(interpretations.getGuidingCaseById('blank')?.relatedLaws).toEqual([])
    } finally {
      interpretations.close()
    }
  })

  it('filters related-laws JSON arrays to non-blank strings and falls back to comma text', () => {
    const db = createGuidingDb([
      guidingRecord({ caseId: 'mixed', relatedLaws: [] }),
      guidingRecord({ caseId: 'comma', relatedLaws: [] }),
      guidingRecord({ caseId: 'object', relatedLaws: [] }),
    ])
    db.prepare('UPDATE guiding_cases SET related_laws = ? WHERE case_id = ?')
      .run('[null,{"law":"专利法"},"民法典",42,"  "," 合同法 "]', 'mixed')
    db.prepare('UPDATE guiding_cases SET related_laws = ? WHERE case_id = ?').run('民法典, 合同法', 'comma')
    db.prepare('UPDATE guiding_cases SET related_laws = ? WHERE case_id = ?').run('{"law":"专利法"}', 'object')
    const engine = new JudicialInterpretationSearch({ db })
    try {
      expect(engine.getGuidingCaseById('mixed')?.relatedLaws).toEqual(['民法典', '合同法'])
      expect(engine.getGuidingCaseById('comma')?.relatedLaws).toEqual(['民法典', '合同法'])
      expect(engine.getGuidingCaseById('object')?.relatedLaws).toEqual([])
    } finally {
      engine.close()
    }
  })
})

describe('F-LEG-020, F-LEG-023, F-LEG-054, F-LEG-060 performance, multi-term OR, cleanup, logging', () => {
  it('uses a fixed paging window independent of a small result limit', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)')
    const insert = db.prepare('INSERT INTO items (id, name) VALUES (?, ?)')
    for (let index = 1; index <= 120; index += 1) insert.run(index, `item bad ${index}`)
    insert.run(121, 'item good')
    let postFilterCalls = 0
    const table = new SqliteFtsTable<{ limit?: number }, { id: string; name: string }>({ db }, {
      table: 'items',
      alias: 'i',
      ftsTable: 'items_fts',
      likeColumns: ['name'],
      label: 'items',
      filterClause: () => ({ sql: '', params: [] }),
      toHit: row => ({ id: String(row.id), name: String(row.name) }),
      postFilter: (hits) => {
        postFilterCalls += 1
        return hits.filter(hit => hit.id === '121')
      },
    })
    try {
      expect(table.search('item', {}, 1).map(hit => hit.id)).toEqual(['121'])
      expect(postFilterCalls).toBe(3)
    } finally {
      table.close()
    }
  })

  it('matches guiding cases with multiword OR queries on memory and SQLite', () => {
    const records = [
      guidingRecord({ caseId: 'gc-1', caseName: '居间合同案', keyPoints: '报酬', fullText: '居间' }),
      guidingRecord({ caseId: 'gc-2', caseName: '借款合同案', keyPoints: '利息', fullText: '借款' }),
    ]
    const memory = new JudicialInterpretationSearch({ guidingCases: records })
    const db = createGuidingDb(records)
    const sqlite = new JudicialInterpretationSearch({ db })
    try {
      for (const query of ['居间 报酬', '居间 不存在']) {
        expect(memory.searchGuidingCases(query).map(hit => hit.caseId)).toEqual(['gc-1'])
        expect(sqlite.searchGuidingCases(query).map(hit => hit.caseId)).toEqual(['gc-1'])
      }
      expect(sqlite.searchGuidingCases('不存在').length).toBe(0)
    } finally {
      sqlite.close()
    }
  })

  it('removes the temporary database when installation fails and preserves existing output', async () => {
    const root = tempDir()
    const source = join(root, 'bad.db')
    writeFileSync(source, 'this is not a SQLite database')
    const output = join(root, 'out', 'legal.db')
    mkdirSync(join(root, 'out'), { recursive: true })
    writeFileSync(output, 'existing output')
    await expect(installLegalKnowledgeDb({
      sourceDbPath: source,
      output,
      noFts: true,
      log: () => {},
    })).rejects.toThrow()
    expect(readFileSync(output, 'utf8')).toBe('existing output')
    expect(existsSync(`${output}.tmp-${process.pid}`)).toBe(false)
    expect(readdirSync(join(root, 'out'))).toEqual(['legal.db'])
  })

  it('passes the host logger into engines so missing tables are reported', async () => {
    const dir = tempDir()
    const dbPath = join(dir, 'legal.db')
    const db = new DatabaseSync(dbPath)
    try {
      db.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)')
    } finally {
      db.close()
    }
    const ctx = new Context()
    const warnings: string[] = []
    vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)) })
    const service = new LegalKnowledge(ctx, { knowledgeDir: dir, useFts5: true })
    expect(service.caseLawSearch('合同', { limit: 5 })).toEqual([])
    expect(warnings.some(warning => warning.includes('case-law') && warning.includes('no such table'))).toBe(true)
  })
})
