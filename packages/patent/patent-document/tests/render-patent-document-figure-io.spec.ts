import { mkdtempSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderPatentDocument } from '@deepseek-ai/dsh-patent-document'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import { MAX_SPEC_FIGURE_BYTES, MAX_SPEC_FIGURE_TOTAL_BYTES } from '../src/document/renderPatentDocument.ts'
import { unusedSubprocess } from './helpers.ts'

// 确定性地模拟附图读取期间的并发换盘/换文件：真实文件系统竞态不可复现，
// 这里只在点名的附图路径上注入 realpath、stat、open 与 read 的返回。
const figureIo = vi.hoisted(() => ({
  realpathQueue: [] as string[],
  statInoBump: new Set<string>(),
  openReject: new Map<string, unknown>(),
  readLoop: new Set<string>(),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    realpath: vi.fn(async (...args: unknown[]) => {
      const queued = figureIo.realpathQueue.shift()
      if (queued !== undefined) return queued
      return (actual.realpath as (...a: unknown[]) => Promise<string>)(...args)
    }),
    stat: vi.fn(async (...args: unknown[]) => {
      const stats = await (actual.stat as (...a: unknown[]) => Promise<Stats>)(...args)
      if (figureIo.statInoBump.has(String(args[0]))) {
        Object.defineProperty(stats, 'ino', { value: stats.ino + 1 })
      }
      return stats
    }),
    open: vi.fn(async (...args: unknown[]) => {
      const key = String(args[0])
      const rejection = figureIo.openReject.get(key)
      if (rejection !== undefined) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises the non-Error failure branch
        return Promise.reject(rejection)
      }
      const handle = await (actual.open as (...a: unknown[]) => Promise<FileHandle>)(...args)
      if (figureIo.readLoop.has(key)) {
        Object.defineProperty(handle, 'read', {
          value: async (buffer: Buffer, offset: number, length: number) => {
            buffer.fill(0x89, offset, offset + length)
            return { bytesRead: length, buffer }
          },
        })
      }
      return handle
    }),
  }
})

const dirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-doc-figure-io-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  figureIo.realpathQueue.length = 0
  figureIo.statInoBump.clear()
  figureIo.openReject.clear()
  figureIo.readLoop.clear()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function figureDraft(figureFiles: string[]): SpecDraft {
  return {
    meta: { caseNumber: 'CN2026-0001', title: '一种智能保温杯', applicant: '示例科技有限公司', inventor: '张三', agent: 'XX 事务所', date: '2026-10-09' },
    claims: ['一种智能保温杯，其特征在于，包括杯体。'],
    abstract: ['本发明公开一种智能保温杯。'],
    figureFiles,
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于日用品领域。' }],
      background: [{ kind: 'paragraph', text: '现有保温杯无法显示水温。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种智能保温杯。' }],
      drawingDescriptions: [{ kind: 'list', items: figureFiles.map((_, index) => `图${String(index + 1)}`) }],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

async function renderFigures(dir: string, figureFiles: string[]): Promise<{ html: string; warnings: string }> {
  const result = await renderPatentDocument(
    {
      template: 'claims-spec',
      outputName: 'spec-figure-io',
      outputDir: dir,
      format: 'html',
      draft: figureDraft(figureFiles),
    },
    dir,
    { subprocess: unusedSubprocess() },
  )
  return { html: readFileSync(result.htmlPath, 'utf8'), warnings: result.warnings.join('\n') }
}

describe('renderPatentDocument figure IO guards', () => {
  it('rejects a figure growing beyond the single-figure byte limit while reading', async () => {
    const dir = makeTempDir()
    const target = join(dir, 'grow.png')
    writeFileSync(target, PNG_SIGNATURE)
    figureIo.readLoop.add(realpathSync(target))

    const { html, warnings } = await renderFigures(dir, ['grow.png'])
    expect(warnings).toContain(`附图未嵌入：grow.png（附图超过单图 ${String(MAX_SPEC_FIGURE_BYTES)} 字节上限）`)
    expect(html).not.toContain('data:image/png;base64,')
  })

  it('rejects a figure growing beyond the total byte limit while reading', async () => {
    const dir = makeTempDir()
    const first = join(dir, 'first.png')
    const second = join(dir, 'second.png')
    writeFileSync(first, PNG_SIGNATURE)
    truncateSync(first, MAX_SPEC_FIGURE_BYTES)
    writeFileSync(second, PNG_SIGNATURE)
    figureIo.readLoop.add(realpathSync(second))

    const { html, warnings } = await renderFigures(dir, ['first.png', 'second.png'])
    expect(warnings).toContain(
      `附图未嵌入：second.png（附图总大小超过 ${String(MAX_SPEC_FIGURE_TOTAL_BYTES)} 字节上限）`,
    )
    expect(html.match(/data:image\/png;base64,/gu)?.length).toBe(1)
  })

  it('rejects a real path that leaves the root between confinement and open', async () => {
    const dir = makeTempDir()
    const outside = makeTempDir()
    const target = join(dir, 'confined.png')
    writeFileSync(target, PNG_SIGNATURE)
    const outsideFile = join(outside, 'secret.png')
    writeFileSync(outsideFile, Buffer.concat([PNG_SIGNATURE, Buffer.from('SECRET')]))
    figureIo.realpathQueue.push(outsideFile)

    const { html, warnings } = await renderFigures(dir, ['confined.png'])
    expect(warnings).toContain('附图未嵌入：confined.png（附图路径 越出工作目录')
    expect(html).not.toContain(Buffer.from('SECRET').toString('base64'))
  })

  it('rejects a real path that changes to leave the root between read and confirmation', async () => {
    const dir = makeTempDir()
    const outside = makeTempDir()
    const target = join(dir, 'swapped.png')
    writeFileSync(target, PNG_SIGNATURE)
    const outsideFile = join(outside, 'secret.png')
    writeFileSync(outsideFile, Buffer.concat([PNG_SIGNATURE, Buffer.from('SECRET')]))
    figureIo.realpathQueue.push(realpathSync(target), outsideFile)

    const { html, warnings } = await renderFigures(dir, ['swapped.png'])
    expect(warnings).toContain('附图未嵌入：swapped.png（附图路径 越出工作目录')
    expect(html).not.toContain(Buffer.from('SECRET').toString('base64'))
  })

  it('rejects a figure whose inode changes during the read', async () => {
    const dir = makeTempDir()
    const target = join(dir, 'replaced.png')
    writeFileSync(target, PNG_SIGNATURE)
    figureIo.statInoBump.add(realpathSync(target))

    const { html, warnings } = await renderFigures(dir, ['replaced.png'])
    expect(warnings).toContain('附图未嵌入：replaced.png（附图在读取期间发生变化）')
    expect(html).not.toContain('data:image/png;base64,')
  })

  it('reports a non-Error open failure string in the warning', async () => {
    const dir = makeTempDir()
    const target = join(dir, 'boom.png')
    writeFileSync(target, PNG_SIGNATURE)
    figureIo.openReject.set(realpathSync(target), '模拟打开失败')

    const { html, warnings } = await renderFigures(dir, ['boom.png'])
    expect(warnings).toContain('附图未嵌入：boom.png（模拟打开失败）')
    expect(html).not.toContain('data:image/png;base64,')
  })
})
