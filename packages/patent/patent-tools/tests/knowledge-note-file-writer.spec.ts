/**
 * Unit tests for the file-backed knowledge-note writer: first-save inserts,
 * repeated saves are idempotent (duplicate), and the directory is created.
 */
import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNoteFileWriter } from '../src/tool/knowledge-note-file-writer.ts'
import { legacyNoteDocumentId, noteDocumentId } from '../src/tool/knowledge-note-save.ts'

describe('createNoteFileWriter', () => {
  it('writes a JSON note file and returns its path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-note-writer-'))
    try {
      const writeNote = createNoteFileWriter(dir)
      const result = await writeNote({ documentId: 'aabbccdd', title: 'OA 答复要点', content: '对比文件 D1 未公开区别特征。', project: 'p1' })
      expect(result).toEqual({ saved: true, path: join(dir, 'aabbccdd.json') })
      const raw = JSON.parse(await readFile(join(dir, 'aabbccdd.json'), 'utf8')) as Record<string, unknown>
      expect(raw.title).toBe('OA 答复要点')
      expect(raw.project).toBe('p1')
      expect(typeof raw.ts).toBe('number')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports duplicate for an already-written documentId', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-note-writer-'))
    try {
      const writeNote = createNoteFileWriter(dir)
      await writeNote({ documentId: 'same', title: 't', content: 'c' })
      const again = await writeNote({ documentId: 'same', title: 't', content: 'c' })
      expect(again).toEqual({ saved: false, reason: 'duplicate' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps tuples containing pipe characters distinct and writes both notes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-note-writer-'))
    try {
      const ids = [
        noteDocumentId('a', 'b|c', 'd'),
        noteDocumentId('a', 'b', 'c|d'),
        noteDocumentId('a|b', 'c', 'd'),
        noteDocumentId(undefined, 'a', 'b'),
        noteDocumentId('', 'a', 'b'),
      ]
      expect(new Set(ids).size).toBe(5)
      const writeNote = createNoteFileWriter(dir)
      const first = await writeNote({ documentId: ids[0]!, title: 'b|c', content: 'd', project: 'a' })
      const second = await writeNote({ documentId: ids[1]!, title: 'b', content: 'c|d', project: 'a' })
      expect(first.saved).toBe(true)
      expect(second.saved).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a duplicate filename whose stored title/content differ', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-note-writer-'))
    try {
      await writeFile(join(dir, 'same.json'), JSON.stringify({ documentId: 'same', title: 'old', content: 'old' }))
      const writeNote = createNoteFileWriter(dir)
      await expect(writeNote({ documentId: 'same', title: 'new', content: 'new' })).rejects.toThrow(/不一致/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('creates the note directory on first write', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-note-writer-'))
    try {
      const dir = join(base, 'nested', '99-知识库')
      const writeNote = createNoteFileWriter(dir)
      const result = await writeNote({ documentId: 'x1', title: 't', content: 'c' })
      expect(result.saved).toBe(true)
      expect(result).toEqual({ saved: true, path: join(dir, 'x1.json') })
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('recognizes a matching legacy-id note as duplicate', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-note-writer-'))
    try {
      const legacyId = legacyNoteDocumentId('p1', 'title', 'content')
      await writeFile(join(dir, `${legacyId}.json`), JSON.stringify({
        documentId: legacyId, title: 'title', content: 'content', project: 'p1',
      }))
      const writeNote = createNoteFileWriter(dir)
      const result = await writeNote({
        documentId: noteDocumentId('p1', 'title', 'content'),
        title: 'title',
        content: 'content',
        project: 'p1',
      })
      expect(result).toEqual({ saved: false, reason: 'duplicate' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('fails loud when a stored note file is not a JSON object', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-note-writer-'))
    try {
      await writeFile(join(dir, 'bad.json'), 'null')
      const writeNote = createNoteFileWriter(dir)
      await expect(writeNote({ documentId: 'bad', title: 't', content: 'c' })).rejects.toThrow(/不是 JSON 对象/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('fails loud when access fails with a non-ENOENT error', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-note-writer-'))
    try {
      // A regular file in the noteDir position makes the note path resolve
      // through a non-directory, so access rejects with ENOTDIR, not ENOENT.
      const blocker = join(base, 'blocker')
      await writeFile(blocker, 'not a directory')
      const writeNote = createNoteFileWriter(blocker)
      await expect(writeNote({ documentId: 'x1', title: 't', content: 'c' })).rejects.toMatchObject({ code: 'ENOTDIR' })
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
