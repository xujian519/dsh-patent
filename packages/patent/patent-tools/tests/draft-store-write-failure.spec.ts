import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CaseId } from '@deepseek-ai/dsh-patent-core'
import { createFigureDraft, FigureDraftError } from '../src/figure/draft.ts'
import { publishFigureDraft } from '../src/figure/draft-store.ts'

/** 草稿存储：隔离 atomic-write 注入写盘失败，验证错误映射。 */

const writeFailure = vi.hoisted(() => ({ enabled: false }))

vi.mock('@deepseek-ai/dsh-atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: async (...args: Parameters<typeof actual.writeFileAtomic>): Promise<void> => {
      if (writeFailure.enabled) throw Object.assign(new Error('模拟写盘失败'), { code: 'EACCES' })
      await actual.writeFileAtomic(...args)
    },
  }
})

describe('figure draft store write failure', () => {
  it('maps an atomic write failure to io-failed', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-draft-store-'))
    try {
      const draft = createFigureDraft({
        caseId: brandString<CaseId>('2026-TEST-UM-001'),
        figureNumber: 1,
        typeId: 'mechanical.section',
        input: { figure_number: 1 },
        render: { svgDigest: 'a'.repeat(64), previewPath: 'preview.png', findings: [] },
      })
      writeFailure.enabled = true
      const error = await publishFigureDraft(caseDir, draft, null).then(
        () => undefined,
        (reason: unknown) => reason,
      )
      expect(error).toBeInstanceOf(FigureDraftError)
      expect((error as FigureDraftError).code).toBe('io-failed')
    } finally {
      writeFailure.enabled = false
      rmSync(caseDir, { recursive: true, force: true })
    }
  })
})
