import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8 } from 'fflate'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import {
  buildFiling,
  contentFromDraft,
  defaultSpecPath,
  defaultTemplatePath,
} from '@deepseek-ai/dsh-patent-filing'
import type { BuildEngineOptions } from '@deepseek-ai/dsh-patent-filing'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'
import { fixtureDocx } from './docx-fixture.ts'

const control = vi.hoisted(() => ({
  mode: 'none' as 'none' | 'delay-first-manifest' | 'replace-during-manifest-fail' | 'remove-during-manifest-fail',
  manifestCalls: 0,
  firstStarted: undefined as (() => void) | undefined,
  releaseFirst: undefined as (() => void) | undefined,
}))

vi.mock('@deepseek-ai/dsh-atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: async (...args: Parameters<typeof actual.writeFileAtomic>) => {
      const [filename, content, options] = args
      if (typeof filename === 'string' && filename.endsWith('.figure-delivery.json') && control.mode !== 'none') {
        control.manifestCalls += 1
        if (control.mode === 'delay-first-manifest' && control.manifestCalls === 1) {
          control.firstStarted?.()
          await new Promise<void>((resolve) => { control.releaseFirst = resolve })
        } else if (control.mode === 'replace-during-manifest-fail') {
          const { writeFile } = await import('node:fs/promises')
          await writeFile(filename.replace(/\.figure-delivery\.json$/, '.docx'), 'other-writer')
          throw new Error('manifest denied')
        } else if (control.mode === 'remove-during-manifest-fail') {
          const { rm } = await import('node:fs/promises')
          await rm(filename.replace(/\.figure-delivery\.json$/, '.docx'), { force: true })
          throw new Error('manifest denied')
        }
      }
      await actual.writeFileAtomic(filename, content, options)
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

const sha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

function buildOptions(outDir: string, buildCounter: { value: number }): BuildEngineOptions {
  const subprocess = fakeSubprocess((spec) => {
    const argv = argvOf(spec)
    const script = argv[1] ?? ''
    if (script.endsWith('build.py')) {
      const out = argv[argv.indexOf('--out') + 1]
      if (out !== undefined) {
        buildCounter.value += 1
        writeFileSync(out, fixtureDocx({
          figures: [],
          extraEntries: { 'word/custom.xml': strToU8(`build-${String(buildCounter.value)}`) },
        }))
      }
      return stdoutHandle(BUILD_REPORT)
    }
    if (script.endsWith('verify.py')) return stdoutHandle(VERIFY_REPORT)
    throw new Error(`unexpected engine script: ${script}`)
  }).spawner
  return {
    subprocess,
    pythonPath: '/usr/bin/python3',
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    outputRoot: outDir,
    workRoot: outDir,
    figureScale: 1,
    timeoutMs: 1_000,
    figureEvidenceGate: 'off',
  }
}

describe('filing publish lock', () => {
  it('serializes concurrent publishes of the same output path so the final DOCX and manifest match', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-publish-lock-'))
    try {
      control.mode = 'delay-first-manifest'
      control.manifestCalls = 0
      const started = new Promise<void>((resolve) => { control.firstStarted = resolve })
      const counter = { value: 0 }
      const options = buildOptions(outDir, counter)
      const input = { content: contentFromDraft(DRAFT), draft: DRAFT, outputName: '申请文件', outputDir: outDir }
      const first = buildFiling(input, options, outDir, new AbortController().signal)
      await started
      let secondSettled = false
      const second = buildFiling(input, options, outDir, new AbortController().signal)
        .then((value) => { secondSettled = true; return value })
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(secondSettled).toBe(false)
      control.releaseFirst?.()
      const [firstResult, secondResult] = await Promise.all([first, second])
      const docx = readFileSync(firstResult.docxPath)
      const manifest = JSON.parse(readFileSync(firstResult.deliveryManifestPath, 'utf8')) as { docxSha256: string }
      expect(manifest.docxSha256).toBe(sha(docx))
      expect(secondResult.docxPath).toBe(firstResult.docxPath)
      expect(existsSync(`${firstResult.docxPath}.lock`)).toBe(false)
    } finally {
      control.mode = 'none'
      control.firstStarted = undefined
      control.releaseFirst = undefined
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('does not delete a missing DOCX replacement target when the manifest write fails', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-publish-removed-'))
    try {
      control.mode = 'remove-during-manifest-fail'
      control.manifestCalls = 0
      const options = buildOptions(outDir, { value: 0 })
      const input = { content: contentFromDraft(DRAFT), draft: DRAFT, outputName: '申请文件', outputDir: outDir }
      const failure = await buildFiling(input, options, outDir, new AbortController().signal)
        .then(() => undefined, (error: unknown) => error)
      expect(failure).toMatchObject({ code: 'filing_delivery_manifest_write_failed' })
      expect(String(failure)).toContain('其他写入者')
      expect(existsSync(join(outDir, '申请文件（待确认稿，非提交件）.docx'))).toBe(false)
    } finally {
      control.mode = 'none'
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('does not restore or delete a DOCX already replaced by another writer when the manifest write fails', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-publish-replaced-'))
    try {
      control.mode = 'replace-during-manifest-fail'
      control.manifestCalls = 0
      const options = buildOptions(outDir, { value: 0 })
      const input = { content: contentFromDraft(DRAFT), draft: DRAFT, outputName: '申请文件', outputDir: outDir }
      const failure = await buildFiling(input, options, outDir, new AbortController().signal)
        .then(() => undefined, (error: unknown) => error)
      expect(failure).toMatchObject({ code: 'filing_delivery_manifest_write_failed' })
      expect(String(failure)).toContain('其他写入者')
      const docxPath = join(outDir, '申请文件（待确认稿，非提交件）.docx')
      expect(readFileSync(docxPath, 'utf8')).toBe('other-writer')
    } finally {
      control.mode = 'none'
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
