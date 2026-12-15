import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { openKnowledgeDb } from '../src/shared/db-version.ts'
import { KNOWLEDGE_DB } from '../src/shared/schema-versions.ts'
import { KnowledgeDbVersionError } from '@deepseek-ai/dsh-patent-knowledge'

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function setVersion(dbPath: string, version: number, applicationId = 0): void {
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA user_version = ${version}`)
  if (applicationId !== 0) db.exec(`PRAGMA application_id = ${applicationId}`)
  db.close()
}

function readVersion(dbPath: string): { version: number; applicationId: number } {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const ver = db.prepare('PRAGMA user_version').get() as { user_version: number }
    const app = db.prepare('PRAGMA application_id').get() as { application_id: number }
    return { version: ver.user_version, applicationId: app.application_id }
  } finally {
    db.close()
  }
}

describe('openKnowledgeDb', () => {
  it('stamps a new source db (writable path) with version and application_id', () => {
    const dir = makeTempDir('dbv-new-')
    try {
      const dbPath = join(dir, 'test.db')
      const opened = openKnowledgeDb(dbPath, KNOWLEDGE_DB)
      expect(opened.version).toBe(0)
      opened.db.close()
      const stamp = readVersion(dbPath)
      expect(stamp.version).toBe(KNOWLEDGE_DB.version)
      expect(stamp.applicationId).toBe(KNOWLEDGE_DB.applicationId)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('opens normally when the version matches, writable and read-only', () => {
    const dir = makeTempDir('dbv-match-')
    try {
      const dbPath = join(dir, 'test.db')
      new DatabaseSync(dbPath).close()
      setVersion(dbPath, KNOWLEDGE_DB.version, KNOWLEDGE_DB.applicationId)
      const writable = openKnowledgeDb(dbPath, KNOWLEDGE_DB)
      expect(writable.version).toBe(KNOWLEDGE_DB.version)
      writable.db.close()
      const readOnly = openKnowledgeDb(dbPath, KNOWLEDGE_DB, { readOnly: true })
      expect(readOnly.version).toBe(KNOWLEDGE_DB.version)
      readOnly.db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('tolerates a legacy (version 0) db on read and stamps on write', () => {
    const dir = makeTempDir('dbv-legacy-')
    try {
      const dbPath = join(dir, 'test.db')
      new DatabaseSync(dbPath).close()
      const readOnly = openKnowledgeDb(dbPath, KNOWLEDGE_DB, { readOnly: true })
      expect(readOnly.version).toBe(0)
      readOnly.db.close()
      expect(readVersion(dbPath)).toEqual({ version: 0, applicationId: 0 })
      const writable = openKnowledgeDb(dbPath, KNOWLEDGE_DB)
      expect(writable.version).toBe(0)
      writable.db.close()
      expect(readVersion(dbPath)).toEqual({
        version: KNOWLEDGE_DB.version,
        applicationId: KNOWLEDGE_DB.applicationId,
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails loud on an outdated non-zero source db and leaves it unchanged', () => {
    const dir = makeTempDir('dbv-source-old-')
    try {
      const dbPath = join(dir, 'test.db')
      new DatabaseSync(dbPath).close()
      setVersion(dbPath, 1, KNOWLEDGE_DB.applicationId)
      expect(() =>
        openKnowledgeDb(dbPath, { version: 2, applicationId: KNOWLEDGE_DB.applicationId }),
      ).toThrow(KnowledgeDbVersionError)
      expect(readVersion(dbPath).version).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails loud on a future-version db', () => {
    const dir = makeTempDir('dbv-future-')
    try {
      const dbPath = join(dir, 'test.db')
      new DatabaseSync(dbPath).close()
      setVersion(dbPath, KNOWLEDGE_DB.version + 1, KNOWLEDGE_DB.applicationId)
      expect(() =>
        openKnowledgeDb(dbPath, { version: KNOWLEDGE_DB.version, applicationId: KNOWLEDGE_DB.applicationId }),
      ).toThrow(KnowledgeDbVersionError)
      expect(readVersion(dbPath).version).toBe(KNOWLEDGE_DB.version + 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a mismatched application_id', () => {
    const dir = makeTempDir('dbv-appid-')
    try {
      const dbPath = join(dir, 'test.db')
      new DatabaseSync(dbPath).close()
      // 0x4c415753 = "LAWS"：需要打开的确实是 knowledge.db。
      setVersion(dbPath, KNOWLEDGE_DB.version, 0x4c415753)
      expect(() =>
        openKnowledgeDb(dbPath, { version: KNOWLEDGE_DB.version, applicationId: KNOWLEDGE_DB.applicationId }),
      ).toThrow(KnowledgeDbVersionError)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('wraps an unopenable database path in KnowledgeDbVersionError with a cause', () => {
    const dir = makeTempDir('dbv-missing-')
    try {
      // A directory cannot be opened as a SQLite database (and unlike a missing
      // file, opening it cannot silently create it).
      const notADb = join(dir, 'subdir')
      mkdirSync(notADb)
      let caught: unknown
      try {
        openKnowledgeDb(notADb, KNOWLEDGE_DB)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(KnowledgeDbVersionError)
      expect((caught as Error).cause).toBeInstanceOf(Error)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stamps only the version when the spec carries no application_id', () => {
    const dir = makeTempDir('dbv-no-appid-')
    try {
      const dbPath = join(dir, 'test.db')
      new DatabaseSync(dbPath).close()
      const opened = openKnowledgeDb(dbPath, { version: 3 })
      opened.db.close()
      const stamp = readVersion(dbPath)
      expect(stamp.version).toBe(3)
      expect(stamp.applicationId).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
