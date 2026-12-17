import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { createRenderPatentDocumentTool } from '@deepseek-ai/dsh-patent-document'
import { fakeSubprocess, successHandle } from './helpers.ts'

const control = vi.hoisted(() => ({ htmlWrites: 0, corruptOnHtmlWrite: 0, failCleanup: false }))

vi.mock('@deepseek-ai/dsh-atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: async (...args: Parameters<typeof actual.writeFileAtomic>) => {
      await actual.writeFileAtomic(...args)
      const [file, , options] = args
      if (typeof file === 'string' && file.includes('.dsh-render-stage-') && file.endsWith('.html')) {
        control.htmlWrites += 1
        if (control.htmlWrites === control.corruptOnHtmlWrite) {
          await actual.writeFileAtomic(file, 'corrupted', options)
        }
      }
    },
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (control.failCleanup && String(args[0]).includes('.dsh-render-stage-')) {
        throw new Error('cleanup denied')
      }
      return actual.rm(...args)
    },
  }
})

afterEach(() => {
  control.htmlWrites = 0
  control.corruptOnHtmlWrite = 0
  control.failCleanup = false
})

function draft() {
  return {
    meta: {
      caseNumber: 'CN-2026-0001',
      title: '一种装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-10-09',
    },
    claims: ['一种装置，其特征在于，包括示例部件。'],
    abstract: ['本发明公开一种装置。'],
    figureFiles: [],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于示例领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

async function pdfBytes(): Promise<Uint8Array> {
  const document = await PDFDocument.create()
  document.addPage()
  return document.save()
}

function toolWith(dir: string, chromePath: string, pdf: Uint8Array = new Uint8Array()) {
  return createRenderPatentDocumentTool({
    subprocess: fakeSubprocess((spec) => {
      const pdfArg = spec.argv.find(argument => argument.startsWith('--print-to-pdf='))
      if (pdfArg !== undefined) writeFileSync(pdfArg.slice('--print-to-pdf='.length), pdf)
      return successHandle()
    }).runtime,
    resolveCwd: async () => dir,
    chromePath,
  })
}

describe('renderPatentDocument staging verification', () => {
  it('rejects a staged HTML readback mismatch before the first write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-render-stage-'))
    try {
      control.corruptOnHtmlWrite = 1
      const tool = toolWith(dir, join(dir, 'chrome'))
      await expect(tool.execute(
        { template: 'claims-spec', outputName: 'first', outputDir: dir, format: 'html', draft: draft() },
        { signal: new AbortController().signal } as never,
      )).rejects.toThrow(/HTML 暂存文件读回与渲染内容不一致/)
      expect(existsSync(join(dir, 'first.html'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a staged HTML readback mismatch after page backfill', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-render-stage-'))
    try {
      writeFileSync(join(dir, 'chrome'), '')
      control.corruptOnHtmlWrite = 2
      const bytes = await pdfBytes()
      const tool = toolWith(dir, join(dir, 'chrome'), bytes)
      await expect(tool.execute(
        { template: 'claims-spec', outputName: 'second', outputDir: dir, format: 'both', draft: draft() },
        { signal: new AbortController().signal } as never,
      )).rejects.toThrow(/HTML 暂存文件读回与回填后内容不一致/)
      expect(existsSync(join(dir, 'second.html'))).toBe(false)
      expect(existsSync(join(dir, 'second.pdf'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the render result when stage cleanup fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-render-stage-'))
    try {
      control.failCleanup = true
      const tool = toolWith(dir, join(dir, 'chrome'))
      const value = await tool.execute(
        { template: 'claims-spec', outputName: 'cleanup', outputDir: dir, format: 'html', draft: draft() },
        { signal: new AbortController().signal } as never,
      ) as { htmlPath: string }
      expect(value.htmlPath).toBe(join(dir, 'cleanup.html'))
      expect(existsSync(value.htmlPath)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
