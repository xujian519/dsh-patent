import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cadReviewThreadDigest,
  type CadReviewThread,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  loadCadReviewThread,
  saveCadReviewThread,
  verifyCadReviewThreadAttachments,
} from '../src/figure/cad-review-thread-store.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function thread(): CadReviewThread {
  return {
    schemaVersion: 1,
    threadId: 'thread-1',
    scope: { scopeType: 'case', caseId: 'case-review' },
    componentId: 'cmp_bracket',
    ruleId: 'feature-center',
    sourceBundleRef: {
      ref: `cad_source_bundle@${'a'.repeat(64)}`, sha256: 'a'.repeat(64), mediaType: 'application/json',
    },
    status: 'open',
    messages: [{
      authorRole: 'reviewer', authorLabel: '代理师', text: '孔位需复核', at: '2026-12-24T00:00:00.000Z',
    }],
    attachments: [],
  }
}

describe('CAD review thread immutable storage', () => {
  it('writes a new revision without overwriting the previous immutable bytes', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-thread-'))
    tempDirs.push(caseDir)
    const first = thread()
    const storedFirst = await saveCadReviewThread(caseDir, first)
    const before = (await getArtifact(caseDir, storedFirst.ref)).text
    const second: CadReviewThread = {
      ...first,
      status: 'addressed',
      parentRevisionSha256: cadReviewThreadDigest(first),
      messages: [
        ...first.messages,
        { authorRole: 'agent', authorLabel: '绘图代理', text: '已处理', at: '2026-12-24T01:00:00.000Z' },
      ],
    }
    const storedSecond = await saveCadReviewThread(caseDir, second)
    expect(storedSecond.sha256).not.toBe(storedFirst.sha256)
    expect((await getArtifact(caseDir, storedFirst.ref)).text).toBe(before)
    const loaded = await loadCadReviewThread(caseDir, storedFirst.ref)
    expect(loaded.thread).toEqual(first)
    expect(loaded.text).toBe(before)
  })

  it('re-reads attachment bytes and rejects a digest mismatch', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4])
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const value: CadReviewThread = {
      ...thread(),
      attachments: [{
        ref: `figure-sources/${sha256}.png`,
        sha256,
        mediaType: 'image/png',
      }],
    }
    await expect(verifyCadReviewThreadAttachments(value, async () => bytes)).resolves.toBeUndefined()
    await expect(verifyCadReviewThreadAttachments(value, async () => new Uint8Array([9])))
      .rejects.toMatchObject({ code: 'file_conflict' })
  })
})
