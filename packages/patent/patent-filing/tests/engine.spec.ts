import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import {
  DEFAULT_ENGINE_TIMEOUT_MS,
  DEFAULT_OUTPUT_DIR,
  PatentFilingError,
  assertSafeOutputName,
  buildFiling,
  composeFiling,
  defaultSpecPath,
  defaultTemplatePath,
  getEngineDir,
  resolveOutputDir,
  verifyFiling,
} from '@deepseek-ai/dsh-patent-filing'
import type { BuildEngineOptions, FilingContent, VerifyEngineOptions } from '@deepseek-ai/dsh-patent-filing'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'
import {
  buildFigureDeliveryManifest,
  figureDeliveryManifestPath,
  writeFigureDeliveryManifest,
} from '../src/filing/delivery-manifest.ts'
import { drawingParagraphXml, fixtureDocx } from './docx-fixture.ts'

/** 测试用 SHA-256。 */
function sha(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

/** A valid build report as `build.py` prints it. */
function buildReport(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    status: 'ok',
    out: '/out/a.docx',
    sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
    numbering_total: 7,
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
    ...overrides,
  })
}

/** A valid verify report as `verify.py` prints it. */
function verifyReport(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    passed: true,
    errors: [],
    info: {
      sections: 5,
      headers: ['说明书摘要'],
      paragraphs: 10,
      claims: 2,
      numbering: '1..7',
      tables: 0,
      figures: 1,
      layout: { abstract: { paragraphs: 1, figures: 0 } },
      template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
    },
    ...overrides,
  })
}

/** A content model valid enough for the tool boundary. */
const CONTENT: FilingContent = {
  abstract: ['摘要正文。'],
  claims: ['1. 一种装置，其特征在于，包括本体。'],
  specification: [{ kind: 'p', text: '本发明属于机械领域。' }],
  figures: ['/tmp/fig1.png'],
}

/** Build options whose paths resolve to the packaged assets. */
function buildOptions(subprocess: BuildEngineOptions['subprocess']): BuildEngineOptions {
  return {
    subprocess,
    pythonPath: '/usr/bin/python3',
    specPath: defaultSpecPath(),
    templatePath: defaultTemplatePath(),
    outputRoot: DEFAULT_OUTPUT_DIR,
    figureScale: 3,
    figureEvidenceGate: 'off',
    timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
  }
}

/** A subprocess double that answers each engine script with the given stdout. */
function answering(byScript: Record<string, string | (() => string)>): {
  spawner: BuildEngineOptions['subprocess']
  calls: SubprocessSpawnSpec[]
} {
  return fakeSubprocess((spec) => {
    // argv = [python, 脚本, ...]；脚本是第二项。
    const argv = argvOf(spec)
    const script = argv[1] ?? ''
    for (const [name, answer] of Object.entries(byScript)) {
      if (script.endsWith(name)) {
        // 成文成功后立刻验收，验收读的是 build.py 写出的文件。
        if (name === 'build.py') {
          const out = argv[argv.indexOf('--out') + 1]
          const contentPath = argv[argv.indexOf('--content') + 1]
          if (out !== undefined) {
            const figures = contentPath === undefined
              ? []
              : (JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }).figures
                .map(figure => ({ bytes: new Uint8Array(readFileSync(figure)) }))
            writeFileSync(out, fixtureDocx({ figures }))
          }
        }
        return stdoutHandle(typeof answer === 'function' ? answer() : answer)
      }
    }
    if (script.endsWith('verify.py')) return stdoutHandle(verifyReport())
    throw new Error(`unexpected engine script: ${script}`)
  })
}

describe('assertSafeOutputName', () => {
  it('accepts a Chinese stem with a circled numeral prefix', () => {
    expect(assertSafeOutputName('②件_权利要求书与说明书_内部稿')).toBe('②件_权利要求书与说明书_内部稿')
  })

  it('rejects separators, dot-dot, control characters, blanks, and over-long names', () => {
    for (const bad of ['a/b', 'a\\b', '..', 'a..b', 'a\nb', '', '   ', 'a'.repeat(121)]) {
      expect(() => assertSafeOutputName(bad)).toThrow(PatentFilingError)
    }
  })
})

describe('resolveOutputDir', () => {
  it('prefers an explicit directory, absolute or relative to cwd', () => {
    expect(resolveOutputDir({ outputDir: '/abs/out' }, '/abs')).toBe('/abs/out')
    expect(resolveOutputDir({ outputDir: 'rel/out' }, '/cwd')).toBe(resolve('/cwd', 'rel/out'))
  })

  it('writes a resolved matter into 04-撰写 and keeps an explicit old path', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-filing-cwd-'))
    const workRoot = mkdtempSync(join(tmpdir(), 'dsh-filing-work-'))
    try {
      expect(resolveOutputDir({ caseId: 'A-1' }, cwd, { workRoot })).toBe(join(workRoot, 'A-1', '04-撰写'))
      expect(resolveOutputDir({ caseId: '①张三_无效案' }, cwd, { workRoot }))
        .toBe(join(workRoot, '①张三_无效案', '04-撰写'))
      expect(resolveOutputDir({ outputDir: '.dsh/documents', caseId: 'A-1' }, cwd, { workRoot }))
        .toBe(join(cwd, '.dsh', 'documents'))
      expect(resolveOutputDir({ outputDir: join('data', 'cases', 'A-1', 'outputs') }, cwd, { workRoot }))
        .toBe(join(cwd, 'data', 'cases', 'A-1', 'outputs'))
    } finally {
      rmSync(cwd, { recursive: true, force: true })
      rmSync(workRoot, { recursive: true, force: true })
    }
  })

  it('rejects an unsafe caseId instead of escaping the case directory', () => {
    expect(() => resolveOutputDir({ caseId: '../escape' }, '/cwd', { workRoot: '/work' })).toThrow(/案卷号 .* 不可用/)
  })

  it('uses an explicit output root only when the matter directory cannot be resolved', () => {
    expect(resolveOutputDir({}, '/cwd', { outputRoot: 'out/docs' })).toBe(resolve('/cwd', 'out/docs'))
  })

  it('fails when the matter directory cannot be resolved and no override is passed', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-filing-cwd-'))
    try {
      expect(() => resolveOutputDir({}, cwd)).toThrow(/无法解析案卷目录/)
      expect(() => resolveOutputDir({ caseId: 'A-1' }, cwd, { outputRoot: DEFAULT_OUTPUT_DIR })).toThrow(/无法解析案卷目录/)
      expect(existsSync(join(cwd, '.dsh', 'documents'))).toBe(false)
      expect(existsSync(join(cwd, 'data', 'cases', 'A-1', 'outputs'))).toBe(false)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('rejects an explicit directory whose real path leaves the working directory', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-filing-cwd-'))
    const outside = mkdtempSync(join(tmpdir(), 'dsh-filing-outside-'))
    try {
      expect(() => resolveOutputDir({ outputDir: '../outside' }, cwd)).toThrow(/输出目录 越出工作目录/)
      expect(() => resolveOutputDir({ outputDir: outside }, cwd)).toThrow(/输出目录 越出工作目录/)
      expect(resolveOutputDir({ outputDir: join(cwd, 'deliver') }, cwd)).toBe(join(cwd, 'deliver'))
    } finally {
      rmSync(cwd, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('buildFiling', () => {
  it('writes the docx inside the resolved matter directory when no output directory is passed', async () => {
    const { spawner } = answering({ 'build.py': buildReport() })
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-filing-cwd-'))
    const workRoot = mkdtempSync(join(tmpdir(), 'dsh-filing-work-'))
    const figure = join(cwd, 'fig1.png')
    writeFileSync(figure, 'png')
    try {
      const { outputRoot: _explicitRoot, ...options } = buildOptions(spawner)
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: '申请文件', caseId: 'CN-1' },
        { ...options, workRoot },
        cwd,
        new AbortController().signal,
      )
      expect(result.docxPath).toBe(join(workRoot, 'CN-1', '04-撰写', '申请文件（待确认稿，非提交件）.docx'))
      expect(existsSync(result.docxPath)).toBe(true)
      expect(existsSync(join(cwd, '.dsh', 'documents'))).toBe(false)
      expect(existsSync(join(cwd, 'data', 'cases'))).toBe(false)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
      rmSync(workRoot, { recursive: true, force: true })
    }
  })

  it('runs build.py with the packaged assets and returns the canonical result', async () => {
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-out-'))
    const figure = join(outDir, 'fig1.png')
    writeFileSync(figure, 'png')
    const input = { content: { ...CONTENT, figures: [figure] }, outputName: '案卷_申请文件', outputDir: outDir }
    try {
      const result = await buildFiling(input, buildOptions(spawner), outDir, new AbortController().signal)
      expect(result.docxPath).toBe(join(outDir, '案卷_申请文件（待确认稿，非提交件）.docx'))
      expect(result.numberingTotal).toBe(7)
      expect(result.upstreamNumberingSeen).toBe(0)
      expect(result.sections).toEqual([{ key: 'abstract', paragraphs: 1, figures: 0 }])
      expect(result.templateStyle.sizePt).toBe(12)
      expect(result.figures).toEqual([figure])
      expect(result.templateFingerprint).toMatch(/^[0-9a-f]{64}$/)
      expect(result.verification.passed).toBe(true)
      expect(result.verification.docxPath).toBe(result.docxPath)
      expect(existsSync(outDir)).toBe(true)

      const argv = argvOf(calls[0] as SubprocessSpawnSpec)
      expect(argv[0]).toBe('/usr/bin/python3')
      expect(argv[1]).toBe(join(getEngineDir(), 'build.py'))
      expect(argv).toContain('--template')
      expect(argv[argv.indexOf('--template') + 1]).toBe(defaultTemplatePath())
      expect(argv[argv.indexOf('--spec') + 1]).toBe(defaultSpecPath())
      // 内容模型落在临时工作目录，不进交付目录。
      const contentPath = argv[argv.indexOf('--content') + 1] ?? ''
      expect(contentPath).toMatch(/content\.json$/)
      expect(existsSync(contentPath)).toBe(false)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('passes source figure paths and the abstract threshold, and parses figure_metrics', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-metrics-'))
    const figure = join(outDir, 'fig1.png')
    writeFileSync(figure, 'png')
    let capturedContent: Record<string, unknown> | undefined
    let buildArgv: string[] = []
    const metrics = [{
      section: 'abstract_figure',
      figure_index: 0,
      figure_number: 1,
      width_basis: 'section-box',
      box_mm: [40, 60],
      placed_width_mm: 40,
      placed_height_mm: 60,
      placed_scale: 0.190476,
      scale_source: 'svg-viewport',
      source: {
        kind: 'svg',
        path: '/in/fig1.svg',
        width_mm: 210,
        height_mm: 297,
        pixel_width: 1260,
        pixel_height: 1782,
        dpi_x: 72,
        dpi_y: 72,
        text_count: 5,
        has_generation_metadata: false,
      },
      paper_font_size_mm: 1.23,
      font_size_source: 'svg-text',
      paper_char_height_mm: null,
      char_height_source: 'not-measured',
      shadow: { metric: 'paper_font_size_mm', threshold_mm: 1.25, status: 'below-minimum' },
    }]
    const spawner = fakeSubprocess((spec) => {
      const argv = argvOf(spec)
      const script = argv[1] ?? ''
      if (script.endsWith('build.py')) {
        buildArgv = argv
        const contentPath = argv[argv.indexOf('--content') + 1]
        if (contentPath !== undefined) {
          capturedContent = JSON.parse(readFileSync(contentPath, 'utf8')) as Record<string, unknown>
        }
        const out = argv[argv.indexOf('--out') + 1]
        if (out !== undefined) {
          const figures = ((capturedContent?.['figures'] as string[] | undefined) ?? [])
            .map(figurePath => ({ bytes: new Uint8Array(readFileSync(figurePath)) }))
          writeFileSync(out, fixtureDocx({ figures }))
        }
        return stdoutHandle(buildReport({ figure_metrics: metrics }))
      }
      if (script.endsWith('verify.py')) return stdoutHandle(verifyReport())
      throw new Error(`unexpected engine script: ${script}`)
    }).spawner
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: 'metrics', outputDir: outDir },
        { ...buildOptions(spawner), figureAbstractMinFontSizeMm: 1.25 },
        outDir,
        new AbortController().signal,
      )
      expect(buildArgv[buildArgv.indexOf('--abstract-min-font-size-mm') + 1]).toBe('1.25')
      expect(capturedContent?.['source_figures']).toEqual([
        expect.stringMatching(/figure-inputs[\\/]figure-1\.png$/u),
      ])
      expect(capturedContent?.['figures']).toEqual(capturedContent?.['source_figures'])
      expect(result.figureMetrics).toEqual([{
        section: 'abstract_figure',
        figureIndex: 0,
        figureNumber: 1,
        widthBasis: 'section-box',
        boxMm: [40, 60],
        placedWidthMm: 40,
        placedHeightMm: 60,
        placedScale: 0.190476,
        scaleSource: 'svg-viewport',
        source: {
          kind: 'svg',
          path: '/in/fig1.svg',
          widthMm: 210,
          heightMm: 297,
          pixelWidth: 1260,
          pixelHeight: 1782,
          dpiX: 72,
          dpiY: 72,
          textCount: 5,
          hasGenerationMetadata: false,
        },
        paperFontSizeMm: 1.23,
        fontSizeSource: 'svg-text',
        charHeightSource: 'not-measured',
        shadow: { metric: 'paper_font_size_mm', thresholdMm: 1.25, status: 'below-minimum' },
      }])
      expect(result.warnings).toContain(
        '摘要附图字号（review 待确认稿）：摘要附图纸面字号 1.23 mm 低于下限 1.25 mm（图1，度量来源 svg-text，源 SVG /in/fig1.svg（textCount=5，hasGenerationMetadata=false））；请增大摘要附图中文字号，或经复核调整 figureAbstractMinFontSizeMm',
      )
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('rejects placement layout metrics that overflow the usable area', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-layout-'))
    const figure = join(outDir, 'fig1.png')
    writeFileSync(figure, 'png')
    const layout = {
      role: 'main-page',
      page_policy: 'document-one-per-page',
      rotation_deg: 0,
      caption_role: 'none',
      page_width_mm: 210,
      page_height_mm: 297,
      area_width_mm: 146.5086,
      area_height_mm: 246.23,
      source_width_mm: 100,
      source_height_mm: 400,
      placed_width_mm: 100,
      placed_height_mm: 400,
      scale: 1,
      translate_x_mm: 23.25,
      translate_y_mm: 0,
      source_ref: `sha256:${'a'.repeat(64)}`,
      layout_digest: `sha256:${'b'.repeat(64)}`,
    }
    const metric = {
      section: 'figures',
      figure_index: 0,
      figure_number: 1,
      width_basis: 'template-width',
      placed_width_mm: 100,
      placed_height_mm: 400,
      placed_scale: 1,
      scale_source: 'raster-dpi',
      source: { kind: 'raster', path: figure, width_mm: 100, height_mm: 400, has_generation_metadata: false },
      font_size_source: 'not-measured',
      char_height_source: 'not-measured',
      layout,
    }
    try {
      await expect(buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: 'layout', outputDir: outDir },
        buildOptions(answering({ 'build.py': buildReport({ figure_metrics: [metric] }) }).spawner),
        outDir,
        new AbortController().signal,
      )).rejects.toMatchObject({ code: 'filing_figure_layout_invalid' })
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('warns in review for an unmeasured abstract font and stays quiet for an acceptable one', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-review-font-'))
    const figure = join(outDir, 'fig1.png')
    writeFileSync(figure, 'png')
    const metric = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      section: 'abstract_figure',
      figure_index: 0,
      figure_number: 1,
      width_basis: 'section-box',
      box_mm: [40, 60],
      placed_width_mm: 40,
      placed_height_mm: 60,
      placed_scale: 0.4,
      scale_source: 'raster-dpi',
      source: {
        kind: 'raster',
        path: '/in/fig1.png',
        width_mm: 100,
        height_mm: 150,
        has_generation_metadata: false,
      },
      paper_font_size_mm: null,
      font_size_source: 'not-measured',
      paper_char_height_mm: null,
      char_height_source: 'not-measured',
      shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'not-measured' },
      ...overrides,
    })
    try {
      const unmeasured = await buildFiling(
        {
          content: { ...CONTENT, figures: [figure] },
          outputName: 'review-unmeasured',
          outputDir: outDir,
          captionInImage: [true],
        },
        buildOptions(answering({ 'build.py': buildReport({ figure_metrics: [metric()] }) }).spawner),
        outDir,
        new AbortController().signal,
      )
      expect(unmeasured.verification.passed).toBe(true)
      expect(unmeasured.warnings).toContain(
        '摘要附图字号（review 待确认稿）：摘要附图纸面字号未量测（图1，fontSizeSource=not-measured，源 位图 /in/fig1.png），下限 1 mm；请改用带可量测 <text> 字号的 SVG 或补充生成侧 figure-input.json 元数据，或经复核调整 figureAbstractMinFontSizeMm',
      )
      const acceptable = await buildFiling(
        {
          content: { ...CONTENT, figures: [figure] },
          outputName: 'review-ok',
          outputDir: outDir,
          captionInImage: [true],
        },
        buildOptions(answering({
          'build.py': buildReport({
            figure_metrics: [metric({
              paper_font_size_mm: 1.3333,
              font_size_source: 'figure-input-json',
              shadow: { metric: 'paper_font_size_mm', threshold_mm: 1, status: 'ok' },
            })],
          }),
        }).spawner),
        outDir,
        new AbortController().signal,
      )
      expect(acceptable.verification.passed).toBe(true)
      expect(acceptable.warnings.some(warning => warning.includes('摘要附图字号'))).toBe(false)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('rejects a failing acceptance run without replacing the previous filing', async () => {
    const { spawner } = answering({
      'build.py': buildReport(),
      'verify.py': verifyReport({ passed: false, errors: ['分节数 4 ≠ 期望 5'] }),
    })
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-verify-fail-'))
    const figure = join(outDir, 'fig1.png')
    writeFileSync(figure, 'png')
    const finalPath = join(outDir, 'failed（待确认稿，非提交件）.docx')
    writeFileSync(finalPath, 'old-filing')
    const input = { content: { ...CONTENT, figures: [figure] }, outputName: 'failed', outputDir: outDir }
    try {
      await expect(buildFiling(input, buildOptions(spawner), outDir, new AbortController().signal))
        .rejects.toMatchObject({ code: 'filing_verification_failed' })
      expect(readFileSync(finalPath, 'utf8')).toBe('old-filing')
      expect(existsSync(join(outDir, 'failed（待确认稿，非提交件）.figure-delivery.json'))).toBe(false)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('reports the staging failure when the acceptance run cannot produce a report', async () => {
    const { spawner } = answering({ 'build.py': buildReport(), 'verify.py': 'not json' })
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-verify-broken-'))
    const figure = join(outDir, 'fig1.png')
    writeFileSync(figure, 'png')
    const input = { content: { ...CONTENT, figures: [figure] }, outputName: 'broken', outputDir: outDir }
    try {
      await expect(buildFiling(input, buildOptions(spawner), outDir, new AbortController().signal))
        .rejects.toMatchObject({ code: 'filing_verification_failed' })
      expect(existsSync(join(outDir, 'broken（待确认稿，非提交件）.docx'))).toBe(false)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('reports a non-Error rejection from the acceptance run by value', async () => {
    // 子进程替身拒绝的是任意值；验收失败的原因不能因为不是 Error 就换成占位说法。
    const { spawner } = fakeSubprocess((spec) => {
      const argv = argvOf(spec)
      if ((argv[1] ?? '').endsWith('verify.py')) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 本条要的正是非 Error 的拒绝值
        return { ...stdoutHandle(''), done: Promise.reject('acceptance double crashed') }
      }
      const out = argv[argv.indexOf('--out') + 1]
      if (out !== undefined) {
        writeFileSync(out, fixtureDocx({ figures: [{ bytes: new Uint8Array(readFileSync(figure)) }] }))
      }
      return stdoutHandle(buildReport())
    })
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-verify-thrown-'))
    const figure = join(outDir, 'fig1.png')
    writeFileSync(figure, 'png')
    const input = { content: { ...CONTENT, figures: [figure] }, outputName: 'thrown', outputDir: outDir }
    try {
      await expect(buildFiling(input, buildOptions(spawner), outDir, new AbortController().signal))
        .rejects.toThrow(/成文产物验收无法完成：acceptance double crashed/)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('rasterizes .svg figures first and keeps the caller figure order', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-svg-'))
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-out-'))
    const first = join(outDir, 'fig1.svg')
    const second = join(outDir, 'fig2.svg')
    const png = join(outDir, 'fig3.png')
    for (const path of [first, second, png]) writeFileSync(path, '<svg width="10" height="10"/>')
    const firstRaster = join(work, 'fig1-raster.png')
    const secondRaster = join(work, 'fig2-raster.png')
    writeFileSync(firstRaster, 'raster1')
    writeFileSync(secondRaster, 'raster2')
    const { spawner, calls } = answering({
      'render_figures.py': () => JSON.stringify({ status: 'ok', figures: [firstRaster, secondRaster] }),
      'build.py': buildReport(),
    })
    const input = { content: { ...CONTENT, figures: [second, png, first] }, outputName: 'ordered', outputDir: outDir }
    try {
      const result = await buildFiling(input, buildOptions(spawner), outDir, new AbortController().signal)
      // 输入顺序 [fig2.svg, fig3.png, fig1.svg] → 栅格化产物按 .svg 出现顺序插回原位。
      expect(result.figures).toEqual([firstRaster, png, secondRaster])
      const rasterArgv = argvOf(calls[0] as SubprocessSpawnSpec)
      expect(rasterArgv.filter(arg => arg === '--svg-file')).toHaveLength(2)
      expect(rasterArgv[rasterArgv.indexOf('--scale') + 1]).toBe('3')
    } finally {
      rmSync(work, { recursive: true, force: true })
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('spawns every engine stage in the supplied cwd', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-buildcwd-'))
    const svg = join(work, 'fig1.svg')
    writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"><text data-dsh-role="caption">图1</text></svg>')
    const outDir = join(work, 'out')
    mkdirSync(outDir)
    const raster = join(work, 'out.png')
    writeFileSync(raster, 'raster')
    const { spawner, calls } = answering({
      'render_figures.py': JSON.stringify({ status: 'ok', figures: [raster] }),
      'build.py': buildReport(),
    })
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [svg] }, outputName: 'cwd', outputDir: outDir },
        buildOptions(spawner),
        work,
        new AbortController().signal,
      )
      expect(result.docxPath).toBe(join(outDir, 'cwd（待确认稿，非提交件）.docx'))
      expect(calls.map(spec => argvOf(spec)[1])).toEqual([
        join(getEngineDir(), 'render_figures.py'),
        join(getEngineDir(), 'build.py'),
        join(getEngineDir(), 'verify.py'),
      ])
      expect(calls.every(spec => spec.cwd === work)).toBe(true)
    } finally {
      rmSync(work, { recursive: true, force: true })
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('reports a missing figure source before reaching the engine', async () => {
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-filing-missing-'))
    const missing = join(cwd, 'missing.png')
    try {
      const input = { content: { ...CONTENT, figures: [missing] }, outputName: 'x', outputDir: cwd }
      await expect(buildFiling(input, buildOptions(spawner), cwd, new AbortController().signal))
        .rejects.toThrow(new RegExp(`附图源件不存在：${missing.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('rejects a figure extension it cannot ingest', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-ext-'))
    const pdf = join(work, 'fig.pdf')
    writeFileSync(pdf, '%PDF-1.4')
    const { spawner } = answering({ 'build.py': buildReport() })
    try {
      await expect(buildFiling({ content: { ...CONTENT, figures: [pdf] }, outputName: 'x', outputDir: work },
        buildOptions(spawner), work, new AbortController().signal))
        .rejects.toThrow(/只接受 \.svg 源件或 \.png\/\.jpg\/\.jpeg 位图/)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects a rasterization report that yields fewer bitmaps than .svg inputs', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-short-'))
    const svg = join(work, 'a.svg')
    writeFileSync(svg, '<svg width="10" height="10"/>')
    const { spawner } = answering({
      'render_figures.py': JSON.stringify({ status: 'ok', figures: [] }),
      'build.py': buildReport(),
    })
    try {
      await expect(buildFiling({ content: { ...CONTENT, figures: [svg] }, outputName: 'x', outputDir: work },
        buildOptions(spawner), work, new AbortController().signal))
        .rejects.toThrow(/figures 少于输入的 \.svg 张数/)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects a rasterization report without a figures array', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-nofigs-'))
    const svg = join(work, 'a.svg')
    writeFileSync(svg, '<svg width="10" height="10"/>')
    const { spawner } = answering({
      'render_figures.py': JSON.stringify({ status: 'ok' }),
      'build.py': buildReport(),
    })
    try {
      await expect(buildFiling({ content: { ...CONTENT, figures: [svg] }, outputName: 'x', outputDir: work },
        buildOptions(spawner), work, new AbortController().signal))
        .rejects.toThrow(/render_figures 报告缺少 figures/)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects content before touching the engine', async () => {
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    await expect(buildFiling({ content: { ...CONTENT, claims: [] }, outputName: 'x', outputDir: '/tmp' },
      buildOptions(spawner), '/tmp', new AbortController().signal)).rejects.toThrow(PatentFilingError)
    expect(calls).toHaveLength(0)
  })

  it('rejects an unsafe output name before touching the engine', async () => {
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    await expect(buildFiling({ content: CONTENT, outputName: '../escape', outputDir: '/tmp' },
      buildOptions(spawner), '/tmp', new AbortController().signal)).rejects.toThrow(/不可用/)
    expect(calls).toHaveLength(0)
  })
})

describe('verifyFiling', () => {
  it('reports a passing document with the engine summary', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-verify-'))
    const docx = join(work, 'a.docx')
    writeFileSync(docx, 'x')
    const { spawner, calls } = answering({ 'verify.py': verifyReport() })
    const options: VerifyEngineOptions = {
      subprocess: spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      figureEvidenceGate: 'warning',
      timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    }
    try {
      const result = await verifyFiling({ docxPath: docx }, options, new AbortController().signal)
      expect(result.passed).toBe(true)
      expect(result.errors).toEqual([])
      expect(result.docxPath).toBe(docx)
      expect(result.info.layout).toEqual([{ key: 'abstract', paragraphs: 1, figures: 0 }])
      expect(result.info.template).toEqual({ sections: 5, sizes_pt: [12], line_spacings: [1.5] })
      expect(argvOf(calls[0] as SubprocessSpawnSpec)).toContain('--template')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('keeps failed assertions as a domain result', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-verify-'))
    const docx = join(work, 'a.docx')
    writeFileSync(docx, 'x')
    const { spawner } = answering({ 'verify.py': verifyReport({ passed: false, errors: ['分节数 4 ≠ 期望 5'] }) })
    const options: VerifyEngineOptions = {
      subprocess: spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      figureEvidenceGate: 'warning',
      timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    }
    try {
      const result = await verifyFiling({ docxPath: docx }, options, new AbortController().signal)
      expect(result.passed).toBe(false)
      expect(result.errors).toEqual(['分节数 4 ≠ 期望 5'])
      expect(result.info.template).toEqual({ sections: 5, sizes_pt: [12], line_spacings: [1.5] })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects a verify report without a template summary', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-verify-'))
    const docx = join(work, 'a.docx')
    writeFileSync(docx, 'x')
    const report = JSON.parse(verifyReport()) as { info: Record<string, unknown> }
    delete report.info.template
    const { spawner } = answering({ 'verify.py': JSON.stringify({ passed: false, errors: ['分节数 4 ≠ 期望 5'], info: report.info }) })
    const options: VerifyEngineOptions = {
      subprocess: spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      figureEvidenceGate: 'warning',
      timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    }
    try {
      await expect(verifyFiling({ docxPath: docx }, options, new AbortController().signal))
        .rejects.toThrow(/info\.template 不是 JSON 对象/)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('resolves relative paths and spawns the engine in the supplied cwd', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-verifycwd-'))
    writeFileSync(join(work, 'a.docx'), 'x')
    const { spawner, calls } = answering({ 'verify.py': verifyReport() })
    const options: VerifyEngineOptions = {
      subprocess: spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      figureEvidenceGate: 'warning',
      timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    }
    try {
      const result = await verifyFiling({ docxPath: 'a.docx' }, options, new AbortController().signal, work)
      expect(result.docxPath).toBe(join(work, 'a.docx'))
      expect(calls[0]?.cwd).toBe(work)
      const argv = argvOf(calls[0] as SubprocessSpawnSpec)
      expect(argv[argv.indexOf('--docx') + 1]).toBe(join(work, 'a.docx'))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('refuses a document path that does not exist', async () => {
    const { spawner, calls } = answering({ 'verify.py': verifyReport() })
    const options: VerifyEngineOptions = {
      subprocess: spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      figureEvidenceGate: 'warning',
      timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    }
    await expect(verifyFiling({ docxPath: '/nope/a.docx' }, options, new AbortController().signal))
      .rejects.toThrow(/待验收文件不存在/)
    expect(calls).toHaveLength(0)
  })
})

describe('engine output parsing', () => {
  /** Options that reach the engine with a canned stdout. */
  function optionsFor(stdout: string, exitCode: number | null = 0): VerifyEngineOptions {
    return {
      subprocess: fakeSubprocess(() => stdoutHandle(stdout, { exitCode, signal: exitCode === null ? 'SIGKILL' : null })).spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      figureEvidenceGate: 'warning',
      timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    }
  }

  /** A docx path that exists, so parsing is what fails. */
  function docxStub(): { dir: string; path: string } {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-parse-'))
    const path = join(dir, 'a.docx')
    writeFileSync(path, 'x')
    return { dir, path }
  }

  it('names the exit facts when stdout is not JSON', async () => {
    const stub = docxStub()
    try {
      await expect(verifyFiling({ docxPath: stub.path }, optionsFor('boom', 3),
        new AbortController().signal)).rejects.toThrow(/退出码 3）：boom/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('names the terminating signal when the engine is killed', async () => {
    const stub = docxStub()
    try {
      await expect(verifyFiling({ docxPath: stub.path }, optionsFor('boom', null),
        new AbortController().signal)).rejects.toThrow(/被信号 SIGKILL 终止/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('rejects a report that is not a JSON object', async () => {
    const stub = docxStub()
    try {
      await expect(verifyFiling({ docxPath: stub.path }, optionsFor('[]'),
        new AbortController().signal)).rejects.toThrow(/verify 报告 不是 JSON 对象/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('rejects an errors field that is not a string array', async () => {
    const stub = docxStub()
    try {
      await expect(verifyFiling({ docxPath: stub.path }, optionsFor(verifyReport({ errors: 'nope' })),
        new AbortController().signal)).rejects.toThrow(/errors 不是字符串数组/)
      await expect(verifyFiling({ docxPath: stub.path }, optionsFor(verifyReport({ errors: [1] })),
        new AbortController().signal)).rejects.toThrow(/errors 不是字符串数组/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('rejects a verify report missing any declared info field', async () => {
    const stub = docxStub()
    const fields = ['sections', 'headers', 'paragraphs', 'claims', 'numbering', 'tables', 'figures', 'layout', 'template']
    try {
      for (const field of fields) {
        const info = (JSON.parse(verifyReport()) as { info: Record<string, unknown> }).info
        // 用删除后的副本重建报告，避免动态 delete。
        const pruned = Object.fromEntries(Object.entries(info).filter(([key]) => key !== field))
        await expect(verifyFiling({ docxPath: stub.path }, optionsFor(JSON.stringify({ passed: true, errors: [], info: pruned })),
          new AbortController().signal)).rejects.toThrow(PatentFilingError)
      }
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('rejects malformed info collections and entries', async () => {
    const stub = docxStub()
    const cases: Record<string, unknown>[] = []
    const base = (): Record<string, unknown> => (JSON.parse(verifyReport()) as { info: Record<string, unknown> }).info
    cases.push({ ...base(), headers: 'nope' })
    cases.push({ ...base(), headers: [1] })
    cases.push({ ...base(), layout: [] })
    cases.push({ ...base(), layout: { a: 'nope' } })
    // 各节归属缺一项计数：把 abstract 的 figures 换成非法值，等价于字段缺失。
    const brokenLayout = base()
    const layout = brokenLayout.layout as Record<string, Record<string, unknown>>
    layout.abstract = { paragraphs: 1 }
    cases.push(brokenLayout)
    cases.push({ ...base(), template: null })
    cases.push({ ...base(), template: [] })
    cases.push({ ...base(), template: { sections: 'nope', sizes_pt: [12], line_spacings: [1.5] } })
    cases.push({ ...base(), template: { sections: 5, sizes_pt: 'nope', line_spacings: [1.5] } })
    cases.push({ ...base(), template: { sections: 5, sizes_pt: [1], line_spacings: ['nope'] } })
    cases.push({ ...base(), engine_version: '' })
    cases.push({ ...base(), engine_version: 3 })
    cases.push({ ...base(), unmeasured: 'nope' })
    cases.push({ ...base(), unmeasured: [1] })
    try {
      for (const info of cases) {
        await expect(verifyFiling({ docxPath: stub.path }, optionsFor(JSON.stringify({ passed: true, errors: [], info })),
          new AbortController().signal)).rejects.toThrow(PatentFilingError)
      }
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('reports engine version and unmeasured items when the verify report carries them', async () => {
    const stub = docxStub()
    const report = JSON.parse(verifyReport()) as { info: Record<string, unknown> }
    report.info['engine_version'] = '0.3.0'
    report.info['unmeasured'] = ['图1 像素摘要未测']
    try {
      const result = await verifyFiling({ docxPath: stub.path }, optionsFor(JSON.stringify(report)),
        new AbortController().signal)
      expect(result.info.engineVersion).toBe('0.3.0')
      expect(result.info.unmeasured).toEqual(['图1 像素摘要未测'])
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('passes manifest-derived figure expectations to verify.py and tolerates unreadable manifests', async () => {
    const stub = docxStub()
    const fixture = join(stub.dir, 'fig.docx')
    writeFileSync(fixture, fixtureDocx({ figures: [{ bytes: 'raster' }] }))
    const manifest = buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [{
        figureNumber: 1,
        acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
        artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
        artifactDigest: 'c'.repeat(64),
        sourceFigureSha256: 'd'.repeat(64),
        sourceFigureKind: 'svg',
        preparedRasterSha256: sha('raster'),
      }],
      abstractFigureNumber: 1,
      delivery: { docxSha256: sha(readFileSync(fixture)), media: [] },
    })
    await writeFigureDeliveryManifest(figureDeliveryManifestPath(fixture), manifest)
    const valid = fakeSubprocess((spec) => {
      const argv = argvOf(spec)
      const expectationsPath = argv[argv.indexOf('--expectations') + 1]
      expect(expectationsPath).toBeDefined()
      const loadedExpectations = JSON.parse(readFileSync(expectationsPath as string, 'utf8')) as {
        abstractFigureNumber: number
        drawings: { order: number; figureNumber: number; section: string; mediaSha256: string }[]
      }
      expect(loadedExpectations.abstractFigureNumber).toBe(1)
      expect(loadedExpectations.drawings.map(entry => [entry.order, entry.figureNumber, entry.section])).toEqual([
        [0, 1, 'abstract_figure'],
        [1, 1, 'figures'],
      ])
      expect(loadedExpectations.drawings.every(entry => entry.mediaSha256 === sha('raster'))).toBe(true)
      return stdoutHandle(verifyReport())
    })
    try {
      await verifyFiling({ docxPath: fixture }, {
        subprocess: valid.spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        figureEvidenceGate: 'warning',
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
      }, new AbortController().signal)
      writeFileSync(figureDeliveryManifestPath(fixture), '{')
      const { spawner, calls } = fakeSubprocess(() => stdoutHandle(verifyReport()))
      const result = await verifyFiling({ docxPath: fixture }, {
        subprocess: spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        figureEvidenceGate: 'warning',
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
      }, new AbortController().signal)
      expect(result.passed).toBe(true)
      expect(argvOf(calls[0] as SubprocessSpawnSpec)).not.toContain('--expectations')
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('records the build engine version from the build report', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-buildversion-'))
    const figure = join(dir, 'fig1.png')
    writeFileSync(figure, 'png')
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: 'version', outputDir: dir },
        buildOptions(answering({ 'build.py': buildReport({ engine_version: '0.3.0' }) }).spawner),
        dir,
        new AbortController().signal,
      )
      expect(result.engineVersion).toBe('0.3.0')
      expect(result.verification.passed).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects malformed build reports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-buildparse-'))
    // 附图必须真实存在，否则每个用例都会在引擎调用之前因缺图失败，断言就成了空转。
    const figure = join(dir, 'fig1.png')
    writeFileSync(figure, 'png')
    const input = { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: dir }
    const template = defaultTemplatePath()
    const bad: string[] = [
      JSON.stringify([]),
      JSON.stringify({ sections: 'nope' }),
      JSON.stringify({ sections: [{}], numbering_total: 1, upstream_numbering_seen: 0, template_style: {} }),
      JSON.stringify({ sections: [null], numbering_total: 1, upstream_numbering_seen: 0, template_style: {} }),
      JSON.stringify({ sections: [], upstream_numbering_seen: 0, template_style: {} }),
      buildReport({ template_style: null }),
      buildReport({ template_style: { ...((JSON.parse(buildReport()) as { template_style: object }).template_style), sizes_pt: 'nope' } }),
      buildReport({ template_style: { ...((JSON.parse(buildReport()) as { template_style: object }).template_style), sizes_pt: [1, 'x'] } }),
      buildReport({
        template_style: { ...(JSON.parse(buildReport()) as { template_style: object }).template_style, eastAsia: undefined },
      }),
      buildReport({ engine_version: 3 }),
      buildReport({ engine_version: '' }),
    ]
    try {
      for (const stdout of bad) {
        // 坏输出只答给 build.py。成文现在先验收后解析报告，若验收也拿到坏输出，
        // 用例会在验收处抛出，走到报告解析的坏值分支一次都盖不到。
        const options = { ...buildOptions(answering({ 'build.py': stdout }).spawner), templatePath: template }
        await expect(buildFiling(input, options, dir, new AbortController().signal)).rejects.toThrow(PatentFilingError)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('engine invocation edge branches', () => {
  /** Options that reach the engine with a canned exit fact. */
  function optionsWith(spawner: VerifyEngineOptions['subprocess']): VerifyEngineOptions {
    return {
      subprocess: spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      figureEvidenceGate: 'warning',
      timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
    }
  }

  /** A docx path that exists. */
  function docxStub(): { dir: string; path: string } {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-edge-'))
    const path = join(dir, 'a.docx')
    writeFileSync(path, 'x')
    return { dir, path }
  }

  it('does not spawn an engine when the caller already cancelled', async () => {
    const stub = docxStub()
    const controller = new AbortController()
    controller.abort()
    const { spawner, calls } = fakeSubprocess(() => stdoutHandle(verifyReport()))
    try {
      await expect(verifyFiling({ docxPath: stub.path }, optionsWith(spawner), controller.signal))
        .rejects.toThrow(/未启动：调用方在起进程前已取消/)
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('resolves the interpreter at call time when the options carry none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-nopy-'))
    const interpreter = join(dir, 'python3')
    writeFileSync(interpreter, '#!/bin/sh\n')
    const saved = process.env.DSH_PYTHON_PATH
    process.env.DSH_PYTHON_PATH = interpreter
    const stub = docxStub()
    try {
      const { spawner, calls } = fakeSubprocess(() => stdoutHandle(verifyReport()))
      const options: VerifyEngineOptions = {
        subprocess: spawner,
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
      }
      await verifyFiling({ docxPath: stub.path }, options, new AbortController().signal)
      expect(argvOf(calls[0] as SubprocessSpawnSpec)[0]).toBe(interpreter)
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, 'DSH_PYTHON_PATH')
      else process.env.DSH_PYTHON_PATH = saved
      rmSync(dir, { recursive: true, force: true })
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('treats a handle with no collected streams as empty output', async () => {
    const stub = docxStub()
    const handle = stdoutHandle('', { exitCode: 0, signal: null, streams: { stdout: false, stderr: false } })
    try {
      await expect(verifyFiling({ docxPath: stub.path }, optionsWith(fakeSubprocess(() => handle).spawner),
        new AbortController().signal)).rejects.toThrow(/无输出/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('names an unknown terminating signal', async () => {
    const stub = docxStub()
    const handle = stdoutHandle('boom', { exitCode: null, signal: null })
    try {
      await expect(verifyFiling({ docxPath: stub.path }, optionsWith(fakeSubprocess(() => handle).spawner),
        new AbortController().signal)).rejects.toThrow(/被信号 未知 终止/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('truncates a huge engine output in the failure message', async () => {
    const stub = docxStub()
    const handle = stdoutHandle(`${'x'.repeat(10_000)}尾部诊断`, { exitCode: 1, signal: null })
    try {
      let message = ''
      try {
        await verifyFiling({ docxPath: stub.path }, optionsWith(fakeSubprocess(() => handle).spawner),
          new AbortController().signal)
      } catch (cause) {
        message = cause instanceof Error ? cause.message : String(cause)
      }
      expect(message).toContain('已省略前')
      expect(message).toContain('尾部诊断')
      expect(message.length).toBeLessThan(6_000)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('names the internal timeout when the deadline elapsed before the unparsable output', async () => {
    const stub = docxStub()
    const handle = stdoutHandle('boom', { exitCode: 0, signal: null, delayMs: 30 })
    try {
      await expect(verifyFiling({ docxPath: stub.path },
        { ...optionsWith(fakeSubprocess(() => handle).spawner), timeoutMs: 1 },
        new AbortController().signal)).rejects.toThrow(/未输出可解析的 JSON（超时）/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('names the caller cancellation when it aborted before the unparsable output', async () => {
    const stub = docxStub()
    const handle = stdoutHandle('boom', { exitCode: 0, signal: null, delayMs: 30 })
    const controller = new AbortController()
    try {
      const pending = verifyFiling({ docxPath: stub.path }, optionsWith(fakeSubprocess(() => handle).spawner), controller.signal)
      controller.abort()
      await expect(pending).rejects.toThrow(/未输出可解析的 JSON（被调用方取消）/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('points at the interpreter when the engine cannot import its dependency', async () => {
    const stub = docxStub()
    const handle = stdoutHandle('', {
      exitCode: 1,
      signal: null,
      stderr: "Traceback (most recent call last):\nModuleNotFoundError: No module named 'docx'",
    })
    try {
      await expect(verifyFiling({ docxPath: stub.path }, optionsWith(fakeSubprocess(() => handle).spawner),
        new AbortController().signal)).rejects.toThrow(/\/usr\/bin\/python3 无法加载引擎依赖，请指向一个自带 python-docx 的解释器/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('rejects a verify report with no info object', async () => {
    const stub = docxStub()
    try {
      await expect(verifyFiling({ docxPath: stub.path },
        optionsWith(fakeSubprocess(() => stdoutHandle(JSON.stringify({ passed: false, errors: [] }))).spawner),
        new AbortController().signal)).rejects.toThrow(/info 不是 JSON 对象/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('rejects a build report with no sections or no template_style', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-nosec-'))
    const figure = join(dir, 'fig1.png')
    writeFileSync(figure, 'png')
    const input = { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: dir }
    try {
      for (const stdout of [
        JSON.stringify({ numbering_total: 1, upstream_numbering_seen: 0, template_style: {} }),
        JSON.stringify({ sections: [], numbering_total: 1, upstream_numbering_seen: 0 }),
      ]) {
        // 缺字段的 build 报告只答给 build.py；验收另答一份正常报告，否则先抛在验收处。
        const options = { ...buildOptions(answering({ 'build.py': stdout }).spawner) }
        await expect(buildFiling(input, options, dir, new AbortController().signal)).rejects.toThrow(PatentFilingError)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes an explicit chrome path to the rasterizer', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-chrome-'))
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-filing-out-'))
    const svg = join(outDir, 'a.svg')
    writeFileSync(svg, '<svg width="10" height="10"/>')
    const raster = join(work, 'figures', 'fig1.png')
    mkdirSync(join(work, 'figures'), { recursive: true })
    writeFileSync(raster, 'raster')
    const { spawner, calls } = answering({
      'render_figures.py': JSON.stringify({ status: 'ok', figures: [raster] }),
      'build.py': buildReport(),
    })
    try {
      await buildFiling({ content: { ...CONTENT, figures: [svg] }, outputName: 'x', outputDir: outDir },
        { ...buildOptions(spawner), chromePath: '/opt/chrome' }, outDir, new AbortController().signal)
      const rasterArgv = argvOf(calls[0] as SubprocessSpawnSpec)
      expect(rasterArgv[rasterArgv.indexOf('--chrome') + 1]).toBe('/opt/chrome')
    } finally {
      rmSync(work, { recursive: true, force: true })
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})

describe('engine bounds', () => {
  /** A handle that settles only after a macrotask, so timers and aborts fire first. */
  function slowHandle(stdout: string): ReturnType<typeof stdoutHandle> {
    return stdoutHandle(stdout, { exitCode: 0, signal: null, delayMs: 30 })
  }

  function docxStub(): { dir: string; path: string } {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-bounds-'))
    const path = join(dir, 'a.docx')
    writeFileSync(path, 'x')
    return { dir, path }
  }

  it('aborts the spawned engine when the timeout elapses', async () => {
    const stub = docxStub()
    const { spawner, calls } = fakeSubprocess(() => slowHandle(verifyReport()))
    const caller = new AbortController()
    try {
      const options: VerifyEngineOptions = {
        subprocess: spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: 1,
      }
      const result = await verifyFiling({ docxPath: stub.path }, options, caller.signal)
      expect(result.passed).toBe(true)
      expect(calls[0]?.signal?.aborted).toBe(true)
      // 子进程拿的是内部信号：超时与调用方取消各能中止它，互不覆盖。
      expect(calls[0]?.signal).not.toBe(caller.signal)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('leaves the engine signal unaborted while the call is still running', async () => {
    const stub = docxStub()
    const { spawner, calls } = fakeSubprocess(() => slowHandle(verifyReport()))
    const caller = new AbortController()
    try {
      const options: VerifyEngineOptions = {
        subprocess: spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
      }
      const result = await verifyFiling({ docxPath: stub.path }, options, caller.signal)
      expect(result.passed).toBe(true)
      expect(calls[0]?.signal?.aborted).toBe(false)
      expect(calls[0]?.signal).not.toBe(caller.signal)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('aborts the spawned engine when the caller cancels', async () => {
    const stub = docxStub()
    const { spawner, calls } = fakeSubprocess(() => slowHandle(verifyReport()))
    const controller = new AbortController()
    try {
      const options: VerifyEngineOptions = {
        subprocess: spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
      }
      const pending = verifyFiling({ docxPath: stub.path }, options, controller.signal)
      controller.abort()
      await pending
      expect(calls[0]?.signal?.aborted).toBe(true)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('names non-JSON stdout when stderr is empty', async () => {
    const stub = docxStub()
    try {
      const options: VerifyEngineOptions = {
        subprocess: fakeSubprocess(() => stdoutHandle('boom', { exitCode: 3, signal: null })).spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
      }
      await expect(verifyFiling({ docxPath: stub.path }, options, new AbortController().signal))
        .rejects.toThrow(/退出码 3）：boom/)
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })

  it('rejects a template summary missing its measured collections', async () => {
    const stub = docxStub()
    const base = (): Record<string, unknown> => (JSON.parse(verifyReport()) as { info: Record<string, unknown> }).info
    try {
      for (const template of [{ sections: 5, line_spacings: [1.5] }, { sections: 5, sizes_pt: [12] }]) {
        await expect(verifyFiling({ docxPath: stub.path },
          {
            subprocess: fakeSubprocess(() => stdoutHandle(
              JSON.stringify({ passed: true, errors: [], info: { ...base(), template } }),
            )).spawner,
            pythonPath: '/usr/bin/python3',
            specPath: defaultSpecPath(),
            templatePath: defaultTemplatePath(),
            timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
          },
          new AbortController().signal)).rejects.toThrow(/不是数组/)
      }
    } finally {
      rmSync(stub.dir, { recursive: true, force: true })
    }
  })
})

describe('figure caption gate', () => {
  const CAPTIONED_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><text x="50" y="90" text-anchor="middle" font-size="4" data-dsh-role="caption">图1</text></svg>'
  const BARE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><rect width="10" height="10"/></svg>'
  const METADATA_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><metadata data-dsh-caption="图1"/><path d="M0 0h10v10H0z"/></svg>'

  /** 栅格化报告：在测试目录写出产物并返回其路径。 */
  function rasterReport(count: number, dir: string): string {
    const figures = Array.from({ length: count }, (_, index) => join(dir, `out${String(index)}.png`))
    for (const path of figures) writeFileSync(path, 'raster')
    return JSON.stringify({ status: 'ok', figures })
  }

  /** 在临时目录写一张附图，并给出成文输入。 */
  function scene(body: string, name = 'fig.svg'): { dir: string; figure: string } {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-caption-'))
    const figure = join(dir, name)
    writeFileSync(figure, body)
    return { dir, figure }
  }

  it('rejects svgs without evidence at the error gate before spawning any engine', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-caption-'))
    const first = join(dir, 'a.svg')
    const second = join(dir, 'b.svg')
    writeFileSync(first, BARE_SVG)
    writeFileSync(second, BARE_SVG)
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    const input = { content: { ...CONTENT, figures: [first, second] }, outputName: 'x', outputDir: dir }
    try {
      await expect(buildFiling(input, { ...buildOptions(spawner), captionGate: 'error' }, dir, new AbortController().signal))
        .rejects.toThrow(/附图缺少图号证据：.*a\.svg、.*b\.svg/)
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('warns when a source SVG is an already laid-out figure page', async () => {
    const laid = CAPTIONED_SVG.replace(
      '<svg xmlns="http://www.w3.org/2000/svg"',
      '<svg xmlns="http://www.w3.org/2000/svg" data-dsh-figure-role="main-page"',
    ).replace(
      'viewBox="0 0 100 100">',
      'viewBox="0 0 100 100"><!-- 附图落版页：幅面与页边距按目标法域规格 -->',
    )
    const { dir, figure } = scene(laid)
    const { spawner } = answering({ 'render_figures.py': rasterReport(1, dir), 'build.py': buildReport() })
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: 'laid', outputDir: dir },
        { ...buildOptions(spawner), captionGate: 'error' },
        dir,
        new AbortController().signal,
      )
      expect(result.warnings.some(warning => warning.includes('已落版页/摘要视图') && warning.includes('双重缩放'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('accepts a visible caption role at the error gate and rejects metadata without binding', async () => {
    {
      const { dir, figure } = scene(CAPTIONED_SVG)
      const { spawner } = answering({ 'render_figures.py': rasterReport(1, dir), 'build.py': buildReport() })
      try {
        const result = await buildFiling(
          { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: dir },
          { ...buildOptions(spawner), captionGate: 'error' },
          dir,
          new AbortController().signal,
        )
        expect(result.warnings).toEqual([])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    for (const [body, pattern] of [
      [METADATA_SVG, /附图图号未评估/],
      ['<svg xmlns="http://www.w3.org/2000/svg"><metadata data-dsh-caption="图1"/></svg>', /附图图号不符合要求/],
    ] as const) {
      const { dir, figure } = scene(body)
      const { spawner, calls } = answering({ 'render_figures.py': rasterReport(1, dir), 'build.py': buildReport() })
      try {
        await expect(buildFiling(
          { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: dir },
          { ...buildOptions(spawner), captionGate: 'error' },
          dir,
          new AbortController().signal,
        )).rejects.toThrow(pattern)
        expect(calls).toHaveLength(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('rejects wrong number, duplicate, hidden, cropped, and 图1A at the error gate with the expected figure number', async () => {
    const cases = [
      ['<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><text x="50" y="90" font-size="4" data-dsh-role="caption">图99</text></svg>', /与期望图号「图1」不一致/],
      ['<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><text x="50" y="90" font-size="4" data-dsh-role="caption">图1</text><text x="20" y="90" font-size="4" data-dsh-role="caption">图1</text></svg>', /重复图号/],
      ['<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><text x="50" y="90" font-size="4" display="none" data-dsh-role="caption">图1</text></svg>', /被隐藏/],
      ['<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><text x="-20" y="90" font-size="4" data-dsh-role="caption">图1</text></svg>', /超出画布或被裁切/],
      ['<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><text x="50" y="90" font-size="4" data-dsh-role="caption">图1A</text></svg>', /不是可绑定的整数图号/],
    ] as const
    for (const [body, pattern] of cases) {
      const { dir, figure } = scene(body)
      const { spawner, calls } = answering({ 'render_figures.py': rasterReport(1, dir), 'build.py': buildReport() })
      try {
        await expect(buildFiling(
          { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: dir },
          { ...buildOptions(spawner), captionGate: 'error' },
          dir,
          new AbortController().signal,
        )).rejects.toThrow(pattern)
        expect(calls).toHaveLength(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('checks each figure against its own expected figure number', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-caption-multi-'))
    const first = join(dir, 'a.svg')
    const second = join(dir, 'b.svg')
    const make = (text: string): string => `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><text x="50" y="90" font-size="4" data-dsh-role="caption">${text}</text></svg>`
    writeFileSync(first, make('图1'))
    writeFileSync(second, make('图2'))
    try {
      const ok = await buildFiling(
        { content: { ...CONTENT, figures: [first, second] }, outputName: 'x', outputDir: dir },
        { ...buildOptions(answering({ 'render_figures.py': rasterReport(2, dir), 'build.py': buildReport() }).spawner), captionGate: 'error' },
        dir,
        new AbortController().signal,
      )
      expect(ok.warnings).toEqual([])
      writeFileSync(second, make('图1'))
      const { spawner, calls } = answering({ 'render_figures.py': rasterReport(2, dir), 'build.py': buildReport() })
      await expect(buildFiling(
        { content: { ...CONTENT, figures: [first, second] }, outputName: 'x', outputDir: dir },
        { ...buildOptions(spawner), captionGate: 'error' },
        dir,
        new AbortController().signal,
      )).rejects.toThrow(/图 2.*期望图号「图2」/)
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects document-carried captions that duplicate an image caption or sit in the wrong place', async () => {
    const writeBuildDocx = (figurePath: string, documentXml: string): BuildEngineOptions['subprocess'] => fakeSubprocess((spec) => {
      const argv = argvOf(spec)
      const script = argv[1] ?? ''
      if (script.endsWith('render_figures.py')) {
        const dir = join(figurePath, '..')
        return stdoutHandle(rasterReport(1, dir))
      }
      if (script.endsWith('build.py')) {
        const out = argv[argv.indexOf('--out') + 1]
        const contentPath = argv[argv.indexOf('--content') + 1]
        if (out === undefined || contentPath === undefined) throw new Error('missing build args')
        const content = JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }
        writeFileSync(out, fixtureDocx({
          figures: content.figures.map(figure => ({ bytes: new Uint8Array(readFileSync(figure)) })),
          documentXml,
        }))
        return stdoutHandle(buildReport())
      }
      return stdoutHandle(verifyReport())
    }).spawner
    const duplicate = scene(CAPTIONED_SVG)
    try {
      await expect(buildFiling(
        { content: { ...CONTENT, figures: [duplicate.figure] }, outputName: 'x', outputDir: duplicate.dir },
        { ...buildOptions(writeBuildDocx(duplicate.figure, '<w:document><w:body><w:p><w:r><w:drawing/></w:r></w:p><w:p><w:r><w:t>图1</w:t></w:r></w:p></w:body></w:document>')), captionGate: 'error' },
        duplicate.dir,
        new AbortController().signal,
      )).rejects.toMatchObject({ code: 'filing_figure_caption_duplicate' })
    } finally {
      rmSync(duplicate.dir, { recursive: true, force: true })
    }
    const misplaced = scene(BARE_SVG)
    try {
      await expect(buildFiling(
        { content: { ...CONTENT, figures: [misplaced.figure] }, outputName: 'x', outputDir: misplaced.dir },
        { ...buildOptions(writeBuildDocx(misplaced.figure, '<w:document><w:body><w:p><w:r><w:t>图1</w:t></w:r></w:p><w:p><w:r><w:drawing/></w:r></w:p></w:body></w:document>')), captionGate: 'off' },
        misplaced.dir,
        new AbortController().signal,
      )).rejects.toMatchObject({ code: 'filing_figure_caption_invalid' })
    } finally {
      rmSync(misplaced.dir, { recursive: true, force: true })
    }
    const carried = scene(BARE_SVG)
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [carried.figure] }, outputName: 'x', outputDir: carried.dir },
        { ...buildOptions(writeBuildDocx(carried.figure, `<w:document><w:body>${drawingParagraphXml('rId1', 40, 60)}${drawingParagraphXml('rId1', 100, 100)}<w:p><w:r><w:t>图1</w:t></w:r></w:p></w:body></w:document>`)), captionGate: 'off' },
        carried.dir,
        new AbortController().signal,
      )
      expect(existsSync(result.docxPath)).toBe(true)
    } finally {
      rmSync(carried.dir, { recursive: true, force: true })
    }
  })

  it('warns by default and still writes the filing', async () => {
    const { dir, figure } = scene(BARE_SVG)
    const { spawner } = answering({ 'render_figures.py': rasterReport(1, dir), 'build.py': buildReport() })
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: dir },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )
      expect(result.warnings).toHaveLength(1)
      expect(result.warnings[0]).toContain('附图缺少图号证据')
      expect(existsSync(result.docxPath)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('skips the check when the gate is off', async () => {
    const { dir, figure } = scene(BARE_SVG)
    const { spawner } = answering({ 'render_figures.py': rasterReport(1, dir), 'build.py': buildReport() })
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: dir },
        { ...buildOptions(spawner), captionGate: 'off' },
        dir,
        new AbortController().signal,
      )
      expect(result.warnings).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('warns for an undeclared bitmap and stays quiet when declared', async () => {
    const { dir, figure } = scene('png', 'fig.png')
    try {
      const undeclared = await buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: dir },
        buildOptions(answering({ 'build.py': buildReport() }).spawner),
        dir,
        new AbortController().signal,
      )
      expect(undeclared.warnings).toEqual([
        `未声明专利类型（draft.patentType），无法判断照片例外：图 1（${figure}）；位图容器不等同照片，实用新型不得使用照片`,
        `位图无法核验图号：${figure}；captionInImage 只表达来源声明，仍需绑定与最终图面复核确认期望图号「图1」`,
      ])

      const declared = await buildFiling(
        { content: { ...CONTENT, figures: [figure], patentType: 'invention' }, outputName: 'x', outputDir: dir, captionInImage: [true] },
        buildOptions(answering({ 'build.py': buildReport() }).spawner),
        dir,
        new AbortController().signal,
      )
      expect(declared.warnings).toEqual([
        `附图包含位图容器：图 1（${figure}）；容器不等同照片，发明申请允许照片，但请确认线稿或照片适用性（《专利审查指南》第一部分第一章 4.3）`,
        `无法核验附图图号（图 1）：${figure}：captionInImage 只表达图号在图内的来源声明；位图无法核验期望图号「图1」，需绑定与最终图面复核确认`,
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not let captionInImage skip SVG evidence checks', async () => {
    const bare = scene(BARE_SVG)
    const { spawner } = answering({ 'render_figures.py': rasterReport(1, bare.dir), 'build.py': buildReport() })
    try {
      await expect(buildFiling(
        { content: { ...CONTENT, figures: [bare.figure] }, outputName: 'x', outputDir: bare.dir, captionInImage: [true] },
        { ...buildOptions(spawner), captionGate: 'error' },
        bare.dir,
        new AbortController().signal,
      )).rejects.toThrow(/附图图号未评估/)
    } finally {
      rmSync(bare.dir, { recursive: true, force: true })
    }
    const visible = scene(CAPTIONED_SVG)
    const visibleSpawner = answering({ 'render_figures.py': rasterReport(1, visible.dir), 'build.py': buildReport() })
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [visible.figure] }, outputName: 'x', outputDir: visible.dir, captionInImage: [true] },
        { ...buildOptions(visibleSpawner.spawner), captionGate: 'error' },
        visible.dir,
        new AbortController().signal,
      )
      expect(result.warnings).toEqual([])
    } finally {
      rmSync(visible.dir, { recursive: true, force: true })
    }
  })

  it('rejects a captionInImage length mismatch before any engine call', async () => {
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    const input = { content: CONTENT, outputName: 'x', outputDir: '/tmp', captionInImage: [true, false] }
    await expect(buildFiling(input, buildOptions(spawner), '/tmp', new AbortController().signal))
      .rejects.toThrow(/captionInImage 有 2 项，附图有 1 张/)
    expect(calls).toHaveLength(0)
  })

  it('reports an svg source that cannot be read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-caption-'))
    const figure = join(dir, 'bad.svg')
    mkdirSync(figure)
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    try {
      await expect(buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: dir },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )).rejects.toThrow(/读取附图失败：.*bad\.svg/)
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('utility model photo gate', () => {
  const CAPTIONED_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><text x="50" y="90" text-anchor="middle" font-size="4" data-dsh-role="caption">图1</text></svg>'

  /** 一张位图或线稿的临时路径。 */
  function figureFile(body: string, name: string): { dir: string; figure: string } {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-filing-photo-'))
    const figure = join(dir, name)
    writeFileSync(figure, body)
    return { dir, figure }
  }

  it('rejects a utility model bitmap container without line-art evidence before any engine runs', async () => {
    const { dir, figure } = figureFile('png', 'fig.png')
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    try {
      await expect(buildFiling(
        { content: { ...CONTENT, figures: [figure], patentType: 'utility_model' }, outputName: 'x', outputDir: dir },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )).rejects.toThrow(/实用新型附图含位图容器：图 1（.*fig\.png）；位图容器不等同照片/)
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('accepts a utility model bitmap container confirmed as line art', async () => {
    const { dir, figure } = figureFile('png', 'fig.png')
    const { spawner } = answering({ 'build.py': buildReport() })
    try {
      const result = await buildFiling(
        {
          content: {
            ...CONTENT,
            figures: [figure],
            patentType: 'utility_model',
            figureContents: [{ content: 'structure', source: 'line-art', purpose: '整体结构图' }],
          },
          outputName: 'x',
          outputDir: dir,
          captionInImage: [true],
        },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )
      expect(result.warnings.some(warning => warning.includes('captionInImage') && warning.includes('只表达'))).toBe(true)
      expect(existsSync(result.docxPath)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a utility model photo unless the exception is confirmed', async () => {
    const { dir, figure } = figureFile('png', 'fig.png')
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    try {
      const base = {
        ...CONTENT,
        figures: [figure],
        patentType: 'utility_model' as const,
        figureContents: [{ content: 'structure' as const, source: 'photo' as const, purpose: '整体结构图' }],
      }
      await expect(buildFiling(
        { content: base, outputName: 'x', outputDir: dir, captionInImage: [true] },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )).rejects.toThrow(/实用新型附图不得使用照片：图 1（.*fig\.png）/)
      expect(calls).toHaveLength(0)

      const confirmed = await buildFiling(
        {
          content: {
            ...base,
            figureContents: [{ content: 'structure', source: 'photo', purpose: '整体结构图', photoExceptionConfirmed: true }],
          },
          outputName: 'x',
          outputDir: dir,
          captionInImage: [true],
        },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )
      expect(confirmed.warnings.some(warning => warning.includes('照片例外已确认'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('warns for an invention photo and an untyped photo', async () => {
    const { dir, figure } = figureFile('png', 'fig.png')
    const { spawner } = answering({ 'build.py': buildReport() })
    try {
      const invention = await buildFiling(
        {
          content: {
            ...CONTENT,
            figures: [figure],
            patentType: 'invention',
            figureContents: [{ content: 'structure', source: 'photo', purpose: '整体结构图' }],
          },
          outputName: 'x',
          outputDir: dir,
          captionInImage: [true],
        },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )
      expect(invention.warnings.some(warning => warning.includes('附图包含照片'))).toBe(true)

      const untyped = await buildFiling(
        {
          content: {
            ...CONTENT,
            figures: [figure],
            figureContents: [{ content: 'structure', source: 'photo', purpose: '整体结构图' }],
          },
          outputName: 'y',
          outputDir: dir,
          captionInImage: [true],
        },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )
      expect(untyped.warnings.some(warning => warning.includes('未声明专利类型（draft.patentType），无法判断照片例外'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('warns for an invention bitmap and still builds', async () => {
    const { dir, figure } = figureFile('png', 'fig.png')
    const { spawner } = answering({ 'build.py': buildReport() })
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [figure], patentType: 'invention' }, outputName: 'x', outputDir: dir },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )
      expect(result.warnings.some(warning => warning.includes('发明申请允许'))).toBe(true)
      expect(existsSync(result.docxPath)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('treats an svg with embedded <image> as a raster container, not automatically a photo', async () => {
    const imageSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"><image href="data:image/png;base64,iVBORw0KGgo=" width="10" height="10"/><text data-dsh-role="caption">图1</text></svg>'
    const { dir, figure } = figureFile(imageSvg, 'fig.svg')
    const raster = join(dir, 'out.png')
    writeFileSync(raster, 'raster')
    const { spawner, calls } = answering({
      'render_figures.py': JSON.stringify({ status: 'ok', figures: [raster] }),
      'build.py': buildReport(),
    })
    try {
      await expect(buildFiling(
        { content: { ...CONTENT, figures: [figure], patentType: 'utility_model' }, outputName: 'x', outputDir: dir },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )).rejects.toThrow(/实用新型附图含位图容器：图 1（.*fig\.svg）；位图容器不等同照片/)
      expect(calls).toHaveLength(0)

      const confirmed = await buildFiling(
        {
          content: {
            ...CONTENT,
            figures: [figure],
            patentType: 'utility_model',
            figureContents: [{ content: 'structure', source: 'line-art', purpose: '整体结构图' }],
          },
          outputName: 'x',
          outputDir: dir,
        },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )
      expect(confirmed.warnings).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('accepts a utility model with svg line art', async () => {
    const { dir, figure } = figureFile(CAPTIONED_SVG, 'fig.svg')
    const raster = join(dir, 'out.png')
    writeFileSync(raster, 'raster')
    const { spawner } = answering({
      'render_figures.py': JSON.stringify({ status: 'ok', figures: [raster] }),
      'build.py': buildReport(),
    })
    try {
      const result = await buildFiling(
        { content: { ...CONTENT, figures: [figure], patentType: 'utility_model' }, outputName: 'x', outputDir: dir },
        buildOptions(spawner),
        dir,
        new AbortController().signal,
      )
      expect(result.warnings).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('composeFiling professional core', () => {
  it('composes and verifies into the supplied staging directory without case-root resolution or publication', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-filing-compose-'))
    const stageDir = mkdtempSync(join(root, 'stage-'))
    const figure = join(root, 'fig1.png')
    writeFileSync(figure, 'png')
    const { spawner, calls } = answering({ 'build.py': buildReport({ engine_version: '0.3.0' }) })
    const options = buildOptions(spawner)
    try {
      const composed = await composeFiling(
        {
          content: { ...CONTENT, figures: [figure] },
          deliveryProfile: 'review',
          outputStem: 'core（待确认稿，非提交件）',
          stageDir,
          evidence: { warnings: [] },
          pendingBibliographic: [],
          preflightWarnings: [],
          manifestCaseId: 'stage-only',
        },
        {
          subprocess: options.subprocess,
          ...(options.pythonPath === undefined ? {} : { pythonPath: options.pythonPath }),
          specPath: options.specPath,
          templatePath: options.templatePath,
          figureScale: options.figureScale,
          timeoutMs: options.timeoutMs,
        },
        root,
        new AbortController().signal,
      )
      expect(composed.stagedDocxPath).toBe(join(stageDir, 'core（待确认稿，非提交件）.docx'))
      expect(existsSync(composed.stagedDocxPath)).toBe(true)
      expect(composed.result.deliveryProfile).toBe('review')
      expect(composed.result.figures).toEqual([figure])
      expect(composed.result.engineVersion).toBe('0.3.0')
      expect(composed.result.verification.docxPath).toBe(composed.stagedDocxPath)
      expect(JSON.parse(composed.manifestText)).toEqual(composed.manifest)
      expect(composed.result.figureDeliveryManifestSha256).toMatch(/^[0-9a-f]{64}$/u)
      expect(calls.map(spec => argvOf(spec)[1])).toEqual([
        join(getEngineDir(), 'build.py'),
        join(getEngineDir(), 'verify.py'),
      ])
      expect(existsSync(join(root, 'core（待确认稿，非提交件）.docx'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a captionInImage length mismatch before running any engine', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-filing-compose-caption-'))
    const stageDir = mkdtempSync(join(root, 'stage-'))
    const figure = join(root, 'fig1.png')
    writeFileSync(figure, 'png')
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    const options = buildOptions(spawner)
    try {
      await expect(composeFiling(
        {
          content: { ...CONTENT, figures: [figure] },
          deliveryProfile: 'review',
          outputStem: 'x',
          stageDir,
          captionInImage: [true, false],
          evidence: { warnings: [] },
          pendingBibliographic: [],
          preflightWarnings: [],
          manifestCaseId: 'stage-only',
        },
        {
          subprocess: options.subprocess,
          ...(options.pythonPath === undefined ? {} : { pythonPath: options.pythonPath }),
          specPath: options.specPath,
          templatePath: options.templatePath,
          figureScale: options.figureScale,
          timeoutMs: options.timeoutMs,
        },
        root,
        new AbortController().signal,
      )).rejects.toMatchObject({ code: 'filing_figure_caption_mismatch' })
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('resolves the interpreter at call time when pythonPath is omitted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-filing-compose-nopy-'))
    const stageDir = mkdtempSync(join(root, 'stage-'))
    const figure = join(root, 'fig1.png')
    writeFileSync(figure, 'png')
    const interpreter = join(root, 'python3')
    writeFileSync(interpreter, '#!/bin/sh\n')
    const saved = process.env.DSH_PYTHON_PATH
    process.env.DSH_PYTHON_PATH = interpreter
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    const { pythonPath: _pythonPath, ...options } = buildOptions(spawner)
    try {
      const composed = await composeFiling(
        {
          content: { ...CONTENT, figures: [figure] },
          deliveryProfile: 'review',
          outputStem: 'x',
          stageDir,
          evidence: { warnings: [] },
          pendingBibliographic: [],
          preflightWarnings: [],
          manifestCaseId: 'stage-only',
        },
        {
          subprocess: options.subprocess,
          specPath: options.specPath,
          templatePath: options.templatePath,
          figureScale: options.figureScale,
          timeoutMs: options.timeoutMs,
        },
        root,
        new AbortController().signal,
      )
      expect(existsSync(composed.stagedDocxPath)).toBe(true)
      const built = await buildFiling(
        { content: { ...CONTENT, figures: [figure] }, outputName: 'x', outputDir: root },
        options,
        root,
        new AbortController().signal,
      )
      expect(existsSync(built.docxPath)).toBe(true)
      expect(calls.map(spec => argvOf(spec)[0])).toEqual([
        interpreter, interpreter, interpreter, interpreter,
      ])
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, 'DSH_PYTHON_PATH')
      else process.env.DSH_PYTHON_PATH = saved
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects mismatched evidence binding order before running any engine', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-filing-compose-bind-'))
    const stageDir = mkdtempSync(join(root, 'stage-'))
    const figure = join(root, 'fig1.png')
    writeFileSync(figure, 'png')
    const { spawner, calls } = answering({ 'build.py': buildReport() })
    const options = buildOptions(spawner)
    try {
      await expect(composeFiling(
        {
          content: { ...CONTENT, figures: [figure] },
          deliveryProfile: 'review',
          outputStem: 'x',
          stageDir,
          evidence: {
            warnings: [],
            bindings: [{
              acceptanceRef: 'figure_acceptance@' + 'a'.repeat(64),
              artifactRef: 'drawing_artifact@' + 'b'.repeat(64),
              artifact: {
                version: 1,
                caseId: 'case',
                figureNumber: 2,
              },
              recordDigest: 'c'.repeat(64),
              figureIndex: 0,
              sourcePath: figure,
              sourceSha256: 'd'.repeat(64),
              sourceKind: 'raster',
            } as never],
          },
          pendingBibliographic: [],
          preflightWarnings: [],
          manifestCaseId: 'stage-only',
        },
        {
          subprocess: options.subprocess,
          specPath: options.specPath,
          templatePath: options.templatePath,
          figureScale: options.figureScale,
          timeoutMs: options.timeoutMs,
        },
        root,
        new AbortController().signal,
      )).rejects.toMatchObject({ code: 'filing_figure_binding_failed' })
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
