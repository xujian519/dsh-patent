/**
 * File-backed note writer for `knowledge_note_save`: persists each note as
 * one JSON file (`<noteDir>/<documentId>.json`) under the project knowledge
 * directory, keyed by the idempotent documentId. A matching stored note is a
 * duplicate, a mismatching file at the same id is rejected instead of
 * overwritten, and legacy 16-hex note files are checked for matching content.
 *
 * dsh-patent-knowledge has no write API (the knowledge.db personal_note layer
 * is deferred), so notes land as files in the workspace knowledge directory
 * where fs-search / grep can recall them — matching the patent preset's
 * `99-知识库/` accumulation convention.
 * @module @deepseek-ai/dsh-patent-tools/tool/knowledge-note-file-writer
 */

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteJson, readOptionalTextFile } from '@deepseek-ai/dsh-patent-core-host'
import { legacyNoteDocumentId, type KnowledgeNote, type KnowledgeNoteSaveDeps, type WriteNoteResult } from './knowledge-note-save.ts'

/**
 * Build the `writeNote` dependency of `knowledge_note_save` as a file writer.
 * @param noteDir - directory holding the note files (created on first write).
 * @returns a writeNote implementation persisting one JSON file per note.
 */
export function createNoteFileWriter(noteDir: string): KnowledgeNoteSaveDeps['writeNote'] {
  return async (note: KnowledgeNote): Promise<WriteNoteResult> => {
    const file = join(noteDir, `${note.documentId}.json`)
    const existing = await readStoredNote(file)
    if (existing !== undefined) {
      if (noteMatchesStore(existing, note)) return { saved: false, reason: 'duplicate' }
      throw /* plain-error: mismatched stored note content is reported to the tool boundary as a failed save. */ new Error(`知识笔记 ${note.documentId} 已存在且内容不一致，拒绝覆盖`)
    }
    const legacyFile = join(noteDir, `${legacyNoteDocumentId(note.project, note.title, note.content)}.json`)
    if (noteMatchesStore(await readStoredNote(legacyFile), note)) {
      return { saved: false, reason: 'duplicate' }
    }
    await mkdir(noteDir, { recursive: true })
    const record = {
      documentId: note.documentId,
      title: note.title,
      content: note.content,
      ...(note.project === undefined ? {} : { project: note.project }),
      ts: Date.now(),
    }
    await atomicWriteJson(file, JSON.stringify(record, null, 2))
    return { saved: true, path: file }
  }
}

/** Read one stored note JSON object, returning undefined only when the file is absent. */
async function readStoredNote(file: string): Promise<Record<string, unknown> | undefined> {
  const raw = await readOptionalTextFile(file)
  if (raw === undefined) return undefined
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null) {
    throw /* plain-error: malformed stored JSON is reported to the tool boundary as a failed save. */ new Error(`知识笔记文件 ${file} 不是 JSON 对象`)
  }
  return parsed as Record<string, unknown>
}

/** Whether a stored note record has the same title, content, and project as this save. */
function noteMatchesStore(record: Record<string, unknown> | undefined, note: KnowledgeNote): boolean {
  return record !== undefined
    && record['title'] === note.title
    && record['content'] === note.content
    && record['project'] === note.project
}
