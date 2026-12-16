import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import { buildFiling, contentFromDraft, defaultSpecPath, defaultTemplatePath } from '@deepseek-ai/dsh-patent-filing'
import type { BuildEngineOptions } from '@deepseek-ai/dsh-patent-filing'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'

const control = vi.hoisted(() => ({ failDocxRestore: false }))

vi.mock('@deepseek-ai/dsh-atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: async (...args: Parameters<typeof actual.writeFileAtomic>) => {
      const [file] = args
      if (control.failDocxRestore && typeof file === 'string' && file.endsWith('.docx')) {
        throw new Error('restore denied')
      }
      await actual.writeFileAtomic(...args)
    },
  }
})

const DRAFT: SpecDraft = {
  meta: {
    caseNumber: 'CN-1',
    title: '一种装置',
    applicant: '示例申请人',
    inventor: '示例发明人',
    agent: '示例代理',
    date: '2026-12-16',
  },
  claims: ['一种装置，其特征在于，包括本体。'],
  abstract: ['本发明公开一种装置。'],
  figureFiles: [],
  sections: {
    technicalField: [{ kind: 'paragraph', text: '本发明涉及机械领域。' }],
    background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
    summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
    drawingDescriptions: [],
    embodiment: [{ kind: 'paragraph', text: '实施例：包括本体。' }],
  },
}

const BUILD_REPORT = JSON.stringify({
  status: 'ok',
  out: '/out/a.docx',
  sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
  numbering_total: 0,
  upstream_numbering_seen: 0,
  template_style: {
    section_count: 5,
    eastAsia: '宋体',
    ascii: 'Times New Roman',
    cs: 'Times New Roman',
    size_pt: 12,
    line_spacing: 1.5,
    first_line_indent: 0,
    sizes_pt: [12],
    line_spacings: [1.5],
  },
})

const VERIFY_REPORT = JSON.stringify({
  passed: true,
  errors: [],
  info: {
    sections: 5,
    headers: ['说明书摘要'],
    paragraphs: 10,
    claims: 1,
    numbering: '无',
    tables: 0,
    figures: 0,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

describe('manifest write rollback', () => {
  it('reports the combined failure when the previous DOCX cannot be restored', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-manifest-rollback-'))
    try {
      const docxPath = join(work, '申请文件（待确认稿，非提交件）.docx')
      writeFileSync(docxPath, 'old-review')
      mkdirSync(join(work, '申请文件（待确认稿，非提交件）.figure-delivery.json'))
      control.failDocxRestore = true
      const subprocess = fakeSubprocess((spec) => {
        const argv = argvOf(spec)
        const script = argv[1] ?? ''
        if (script.endsWith('build.py')) {
          const out = argv[argv.indexOf('--out') + 1]
          if (out !== undefined) writeFileSync(out, zipSync({ '[Content_Types].xml': strToU8('<Types/>') }))
          return stdoutHandle(BUILD_REPORT)
        }
        if (script.endsWith('verify.py')) return stdoutHandle(VERIFY_REPORT)
        throw new Error(`unexpected engine script: ${script}`)
      }).spawner
      const options: BuildEngineOptions = {
        subprocess,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: work,
        workRoot: work,
        figureScale: 1,
        timeoutMs: 1_000,
        figureEvidenceGate: 'off',
      }
      let failure: unknown
      try {
        await buildFiling({
          content: contentFromDraft(DRAFT),
          draft: DRAFT,
          outputName: '申请文件',
          outputDir: work,
        }, options, work, new AbortController().signal)
      } catch (error) {
        failure = error
      }
      expect(failure).toMatchObject({ code: 'filing_delivery_manifest_write_failed' })
      expect((failure as Error).message).toContain('旧成品无法恢复')
      expect((failure as Error).message).toContain('restore denied')
      expect(existsSync(docxPath)).toBe(true)
      expect(readFileSync(docxPath)).not.toEqual(Buffer.from('old-review'))
    } finally {
      control.failDocxRestore = false
      rmSync(work, { recursive: true, force: true })
    }
  })
})
