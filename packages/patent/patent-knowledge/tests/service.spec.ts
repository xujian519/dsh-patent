// Real-service test: mounts the patent-knowledge service on a real Context
// pointed at an in-test fixture knowledge.db and drives every query engine.
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import PatentKnowledge, { KnowledgeDbVersionError } from '@deepseek-ai/dsh-patent-knowledge'
import { KNOWLEDGE_DB } from '../src/shared/schema-versions.ts'

/** Build a fixture knowledge.db (documents/chunks/docs_fts + kg_nodes/kg_edges). */
function makeDb(dir: string): string {
  const dbPath = join(dir, 'knowledge.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE documents (
      id TEXT PRIMARY KEY, source TEXT NOT NULL, doc_type TEXT NOT NULL, domain TEXT NOT NULL DEFAULT 'patent',
      title TEXT NOT NULL, level TEXT, court TEXT, decision_number TEXT, case_number TEXT,
      module TEXT, char_count INTEGER DEFAULT 0, chunk_count INTEGER DEFAULT 0, indexed_at TEXT NOT NULL, file_path TEXT
    );
    CREATE TABLE chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL REFERENCES documents(id),
      chunk_index INTEGER NOT NULL, chunk_type TEXT NOT NULL, content TEXT NOT NULL, char_count INTEGER DEFAULT 0
    );
    CREATE VIRTUAL TABLE docs_fts USING fts5(title, content, module, domain, tags, tokenize='trigram', content='', contentless_delete=1);
    CREATE TABLE kg_nodes (
      id TEXT PRIMARY KEY, node_type TEXT, name TEXT, title TEXT, content TEXT,
      law_refs TEXT, source TEXT, full_ref TEXT, chapter TEXT, article_number TEXT
    );
    CREATE TABLE kg_edges (source_id TEXT, target_id TEXT, relation TEXT);
  `)
  const insDoc = db.prepare(
    `INSERT INTO documents (id, source, doc_type, title, level, court, decision_number, case_number, char_count, indexed_at, file_path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-01-01', ?)`,
  )
  insDoc.run('case:d1', 'raw', 'case', '创造性三步法无效决定', null, null, '566693', '008073341', 100, null)
  insDoc.run('law:专利法', 'raw', 'law_article', '中华人民共和国专利法', '法律', null, null, null, 100, '法律法规_md/中华人民共和国专利法.md')
  insDoc.run('g:第二部分第八章', 'raw', 'guideline_rule', '专利审查指南 第二部分第八章-实质审查程序', '法律', null, null, null, 100, '审查指南_md/第二部分第八章-实质审查程序.md')
  const insChunk = db.prepare(
    'INSERT INTO chunks (document_id, chunk_index, chunk_type, content, char_count) VALUES (?, ?, \'paragraph\', ?, ?)',
  )
  const c1 = insChunk.run('case:d1', 0, '创造性判断应当采用三步法框架。', 50).lastInsertRowid as number
  const c2 = insChunk.run('law:专利法', 0, '第一条 为了保护专利权人的合法权益，鼓励发明创造。', 50).lastInsertRowid as number
  const c3 = insChunk.run('g:第二部分第八章', 0, '4.1 审查员应当发出审查意见通知书，指出申请文件的缺陷。', 40).lastInsertRowid as number
  const insFts = db.prepare(
    'INSERT INTO docs_fts (rowid, title, content, module, domain, tags) VALUES (?, ?, ?, NULL, \'patent\', NULL)',
  )
  insFts.run(c1, '创造性三步法无效决定', '创造性判断应当采用三步法框架。')
  insFts.run(c2, '中华人民共和国专利法', '第一条 为了保护专利权人的合法权益，鼓励发明创造。')
  insFts.run(c3, '专利审查指南 第二部分第八章-实质审查程序', '4.1 审查员应当发出审查意见通知书，指出申请文件的缺陷。')

  db.prepare(
    'INSERT INTO kg_nodes (id, node_type, name, content) VALUES (?, ?, ?, ?)',
  ).run('kg:n1', 'Concept', '创造性', '创造性是指与现有技术相比具有突出的实质性特点。')
  db.prepare(
    'INSERT INTO kg_nodes (id, node_type, name, content) VALUES (?, ?, ?, ?)',
  ).run('kg:n2', 'Concept', '新颖性', '新颖性是指不属于现有技术。')
  db.prepare('INSERT INTO kg_edges (source_id, target_id, relation) VALUES (?, ?, ?)').run('kg:n1', 'kg:n2', 'RELATED_TO')
  db.close()
  return dbPath
}

/** Schema for a minimal case-law corpus; `plainFts` substitutes a plain table for docs_fts. */
function createCaseLawSchema(db: DatabaseSync, plainFts = false): void {
  db.exec(`
    CREATE TABLE documents (
      id TEXT PRIMARY KEY, source TEXT NOT NULL, doc_type TEXT NOT NULL, domain TEXT NOT NULL DEFAULT 'patent',
      title TEXT NOT NULL, level TEXT, court TEXT, decision_number TEXT, case_number TEXT,
      module TEXT, char_count INTEGER DEFAULT 0, chunk_count INTEGER DEFAULT 0, indexed_at TEXT NOT NULL, file_path TEXT
    );
    CREATE TABLE chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL REFERENCES documents(id),
      chunk_index INTEGER NOT NULL, chunk_type TEXT NOT NULL, content TEXT NOT NULL, char_count INTEGER DEFAULT 0
    );
    ${plainFts
      ? 'CREATE TABLE docs_fts (name TEXT);'
      : "CREATE VIRTUAL TABLE docs_fts USING fts5(title, content, module, domain, tags, tokenize='trigram', content='', contentless_delete=1);"}
  `)
}

/** Stamped replacement corpus with a different decision for generation-refresh tests. */
function makeReplacementDb(dir: string): string {
  const dbPath = join(dir, 'knowledge-next.db')
  const db = new DatabaseSync(dbPath)
  createCaseLawSchema(db)
  db.prepare(
    `INSERT INTO documents (id, source, doc_type, title, char_count, indexed_at)
     VALUES ('case:d2', 'raw', 'case', '新颖性判断决定', 80, '2026-02-01')`,
  ).run()
  const chunkId = db.prepare(
    "INSERT INTO chunks (document_id, chunk_index, chunk_type, content, char_count) VALUES ('case:d2', 0, 'paragraph', ?, 20)",
  ).run('新颖性判断应当单独比对。').lastInsertRowid as number
  db.prepare(
    "INSERT INTO docs_fts (rowid, title, content, module, domain, tags) VALUES (?, '新颖性判断决定', '新颖性判断应当单独比对。', NULL, 'patent', NULL)",
  ).run(chunkId)
  db.exec(`PRAGMA user_version = ${KNOWLEDGE_DB.version}`)
  db.exec(`PRAGMA application_id = ${KNOWLEDGE_DB.applicationId}`)
  db.close()
  return dbPath
}

/** Case-law corpus whose docs_fts is a plain table so FTS statement preparation fails. */
function makeDegradedDb(dir: string): void {
  const db = new DatabaseSync(join(dir, 'knowledge.db'))
  createCaseLawSchema(db, true)
  db.prepare(
    `INSERT INTO documents (id, source, doc_type, title, char_count, indexed_at)
     VALUES ('case:d1', 'raw', 'case', '创造性三步法无效决定', 100, '2026-01-01')`,
  ).run()
  db.prepare(
    "INSERT INTO chunks (document_id, chunk_index, chunk_type, content, char_count) VALUES ('case:d1', 0, 'paragraph', '创造性判断应当采用三步法框架。', 50)",
  ).run()
  db.close()
}

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

describe('PatentKnowledge service', () => {
  it('serves the shipped case anchors without opening a database', async () => {
    const ctx = new Context()
    await ctx.plugin(PatentKnowledge, { knowledgeDir: '/tmp/patent-knowledge-anchors-unused' })
    const hits = ctx.patentKnowledge.caseAnchorSearch({ topic: '创造性', limit: 3 })
    expect(hits).toHaveLength(3)
    expect(hits.every(hit => hit.topic === '创造性' || hit.subtopic === '创造性')).toBe(true)
    // 第二次查询走已加载的索引（懒加载缓存）。
    expect(ctx.patentKnowledge.caseAnchorSearch({ topic: '创造性', limit: 3 })).toEqual(hits)
  })

  it('serves every query engine over a fixture knowledge.db', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-patent-knowledge-svc-'))
    makeDb(dir)
    const ctx = new Context()
    await ctx.plugin(PatentKnowledge, { knowledgeDir: dir })
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    try {
      expect(ctx.patentKnowledge).toBeInstanceOf(PatentKnowledge)

      const caseHits = ctx.patentKnowledge.caseLawSearch('创造性')
      expect(caseHits.some(h => h.documentId === 'case:d1')).toBe(true)

      const lawHits = ctx.patentKnowledge.legalSearch('专利法')
      expect(lawHits.some(h => h.name === '中华人民共和国专利法')).toBe(true)

      // 指南全文走独立语料（guideline_rule）：指南节号从外接 IP 知识库取原文并带来源路径。
      const guidelineHits = ctx.patentKnowledge.guidelineSearch('审查意见通知书')
      expect(guidelineHits.some(h => h.id === 'g:第二部分第八章')).toBe(true)
      expect(guidelineHits[0]?.filename).toBe('审查指南_md/第二部分第八章-实质审查程序.md')
      // 法规引擎不返回指南文档，指南引擎不返回法规文档。
      expect(lawHits.every(h => h.id !== 'g:第二部分第八章')).toBe(true)
      expect(guidelineHits.every(h => h.id !== 'law:专利法')).toBe(true)

      const node = ctx.patentKnowledge.kgGetNode('kg:n1')
      expect(node?.name).toBe('创造性')

      const concepts = ctx.patentKnowledge.kgListByType('Concept')
      expect(concepts.length).toBeGreaterThanOrEqual(2)

      const hits = ctx.patentKnowledge.kgSearch('创造性')
      expect(hits.some(h => h.node.id === 'kg:n1')).toBe(true)

      const similar = ctx.patentKnowledge.kgSimilarNodes('kg:n1')
      expect(similar.map(entry => [entry.node.id, entry.relation])).toEqual([['kg:n2', 'RELATED_TO']])
      const neighbors = ctx.patentKnowledge.kgNeighbors('kg:n1', 'RELATED_TO')
      expect(neighbors.map(entry => entry.targetId)).toEqual(['kg:n2'])

      // wiki dir is absent in the fixture: prefix lookups degrade to empty.
      expect(ctx.patentKnowledge.wikiCardsIn('专利实务/说明书', '')).toEqual([])
      expect(ctx.patentKnowledge.wikiContext('专利实务/说明书/missing')).toBe('')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('defaults the node-cache bound when the config omits it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-patent-knowledge-cache-default-'))
    makeDb(dir)
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    const ctx = new Context()
    // Constructing the service directly skips the Loader's schema defaulting,
    // so the constructor resolves the omitted bound itself.
    const service = new PatentKnowledge(ctx, { knowledgeDir: dir })
    try {
      expect(service.kgGetNode('kg:n1')?.name).toBe('创造性')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('validates the node-cache bound at construction', () => {
    const ctx = new Context()
    // The bound reaches a lazily built LruCache; validating here avoids a RangeError
    // surfacing on the first graph query instead of while loading.
    expect(() => new PatentKnowledge(ctx, { knowledgeDir: '/tmp/patent-knowledge-unused', nodeCacheMaxEntries: 1.5 }))
      .toThrow(/nodeCacheMaxEntries must be a positive integer/)
    expect(new PatentKnowledge(new Context(), { knowledgeDir: '/tmp/patent-knowledge-unused', nodeCacheMaxEntries: 8 }))
      .toBeInstanceOf(PatentKnowledge)
  })

  it('reports the corpus freshness of the resolved database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-patent-knowledge-corpus-'))
    makeDb(dir)
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    const ctx = new Context()
    const service = new PatentKnowledge(ctx, { knowledgeDir: dir })
    try {
      const info = service.corpusInfo()
      expect(info.dbPath).toBe(join(dir, 'knowledge.db'))
      expect(Number.isNaN(Date.parse(info.fileModifiedAt))).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('removes ctx.patentKnowledge when its fiber disposes (HMR safety)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-patent-knowledge-hmr-'))
    makeDb(dir)
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    const ctx = new Context()
    const fiber = ctx.plugin(PatentKnowledge, { knowledgeDir: dir })
    await fiber
    expect(ctx.patentKnowledge).toBeInstanceOf(PatentKnowledge)
    await fiber.dispose()
    expect(ctx.get('patentKnowledge')).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('reopens cached engines when the database file is replaced', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-patent-knowledge-refresh-'))
    makeDb(dir)
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    const ctx = new Context()
    const service = new PatentKnowledge(ctx, { knowledgeDir: dir })
    try {
      expect(service.caseLawSearch('创造性').map(hit => hit.documentId)).toEqual(['case:d1'])
      // 同一代文件：同步检查 token 不变，缓存引擎继续服务。
      expect(service.caseLawSearch('创造性').map(hit => hit.documentId)).toEqual(['case:d1'])

      const next = makeReplacementDb(dir)
      const fixed = new Date('2026-06-01T00:00:00.000Z')
      utimesSync(next, fixed, fixed)
      renameSync(next, join(dir, 'knowledge.db'))

      // 换库后旧引擎关闭：按新库查询，语料新鲜度也来自新文件。
      expect(service.caseLawSearch('创造性')).toEqual([])
      expect(service.caseLawSearch('新颖性').map(hit => hit.documentId)).toEqual(['case:d2'])
      const info = service.corpusInfo()
      expect(info.dbPath).toBe(join(dir, 'knowledge.db'))
      expect(info.fileModifiedAt).toBe(fixed.toISOString())
      expect(statSync(join(dir, 'knowledge.db')).mtime.toISOString()).toBe(fixed.toISOString())
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('fails loud while the database is missing and recovers when it appears', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-patent-knowledge-missing-'))
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    const ctx = new Context()
    // 不配置已存在的源库，避免回退到开发机 ~/.sati 的真实知识库。
    const service = new PatentKnowledge(ctx, { knowledgeDir: dir, sourceDbPath: join(dir, 'source-missing.db') })
    try {
      expect(() => service.caseLawSearch('创造性')).toThrow(KnowledgeDbVersionError)
      // 重复调用复用 missing token，仍在打开时 fail-loud。
      expect(() => service.caseLawSearch('创造性')).toThrow(KnowledgeDbVersionError)
      makeDb(dir)
      expect(service.caseLawSearch('创造性').map(hit => hit.documentId)).toEqual(['case:d1'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('routes engine and wiki warnings through the Cordis logger', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-patent-knowledge-warn-'))
    makeDegradedDb(dir)
    mkdirSync(join(dir, 'wiki', 'patent-cards'), { recursive: true })
    writeFileSync(join(dir, 'wiki', 'patent-cards', 'card-index.json'), '*nope')
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    const ctx = new Context()
    const service = new PatentKnowledge(ctx, { knowledgeDir: dir })
    try {
      const hits = service.caseLawSearch('创造性')
      expect(hits.map(hit => hit.documentId)).toEqual(['case:d1'])
      expect(hits.every(hit => hit.via === 'like')).toBe(true)
      expect(service.wikiCardsIn('patent-cards', '')).toEqual([])

      const warnings = ctx.logger.buffer.filter(message => message.type === 'warn')
      expect(warnings).toHaveLength(2)
      expect(warnings[0]?.args[0]).toBe('%s')
      expect(String(warnings[0]?.args[1])).toMatch(/^\[patent-knowledge\] case-law FTS5 不可用，已降级 LIKE:/)
      expect(warnings[1]?.args[0]).toBe('%s')
      expect(String(warnings[1]?.args[1])).toMatch(/^\[wiki-card-loader\] card-index\.json 解析失败（仅用文件扫描结果）:/)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
