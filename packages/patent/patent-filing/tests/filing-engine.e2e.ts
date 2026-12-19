// Real-engine end to end: the packaged Python engine runs through the real local
// subprocess provider and produces a DOCX that the packaged verifier accepts with
// every assertion green. Runs in the no-coverage e2e lane because it needs a Python
// with python-docx. The suite skips itself through `describe.skipIf` when this host
// has none: an early `return` inside the case would report a pass for a run that
// never happened.
import { spawnSync } from 'node:child_process'
import { deflateSync } from 'node:zlib'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { unzipSync, zipSync } from 'fflate'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { PDFDocument } from 'pdf-lib'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  buildFilingReviewReceipt,
  contentDigest,
  draftTextsDigest,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  type FilingReviewReceipt,
  type FigureCapabilityProviders,
  type SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import {
  DEFAULT_ENGINE_TIMEOUT_MS,
  buildFiling,
  contentFromDraft,
  defaultSpecPath,
  defaultTemplatePath,
  fileFingerprint,
  filingTextsFromDraft,
  findPython,
  verifyFiling,
} from '@deepseek-ai/dsh-patent-filing'
import type {
  BuildEngineOptions,
  DocumentFigureExpectations,
  FilingBuildResult,
  VerifyEngineOptions,
} from '@deepseek-ai/dsh-patent-filing'
import { readFigureDeliveryManifest } from '../src/filing/delivery-manifest.ts'
import { readDocxFigurePreviews } from '../src/filing/docx-media.ts'
import { inspectImageBytes } from '../src/filing/image-digest.ts'
import { getEngineDir } from '../src/filing/assets.ts'
import { resolveContentHygienePolicy } from '../src/filing/content-hygiene.ts'
import { inspectFinalDocx, inspectFinalPdf } from './final-artifact.ts'

/**
 * The interpreter that can run the engine, or undefined when this host has none.
 *
 * Probed synchronously at collection time so the suite can skip itself whole. The case
 * leaves `pythonPath` unset, so the engine resolves the same interpreter through the
 * production discovery path.
 */
function enginePython(): string | undefined {
  const candidate = findPython()
  if (candidate === undefined) return undefined
  const probe = spawnSync(candidate, ['-c', 'import docx'], { timeout: 10_000 })
  return probe.status === 0 ? candidate : undefined
}

const interpreter = enginePython()

/**
 * Two minimal but byte-distinct PNGs (1×1 and 2×2): identical bytes would be deduplicated
 * into one media part by python-docx, leaving no way to tell which figure was embedded.
 */
const SQUARE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='
const MARKED_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg=='

/** CRC-32（PNG 块校验）。 */
function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** PNG 块：长度 + 类型 + 数据 + CRC。 */
function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])))
  return Buffer.concat([length, typeBuffer, data, checksum])
}

/** 生成指定像素尺寸的纯白 RGB PNG（用于非方形落版比例断言）。 */
function solidPng(width: number, height: number): Buffer {
  const row = Buffer.alloc(1 + width * 3, 255)
  row[0] = 0
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

/**
 * The raster the engine actually embedded first in the document, read back from the
 * produced .docx: the first `r:embed` in `word/document.xml` resolved through the
 * document relationships. This is what the 摘要附图 section receives.
 */
function firstEmbeddedImage(python: string, docxPath: string): Buffer {
  const script = [
    'import re, sys, zipfile',
    'z = zipfile.ZipFile(sys.argv[1])',
    'doc = z.read("word/document.xml").decode("utf-8")',
    'rels = z.read("word/_rels/document.xml.rels").decode("utf-8")',
    'rid = re.search(r\'r:embed="([^"]+)"\', doc).group(1)',
    'target = re.search(\'Id="%s"[^>]*Target="([^"]+)"\' % rid, rels).group(1)',
    'sys.stdout.buffer.write(z.read("word/" + target.lstrip("/")))',
  ].join('\n')
  const probe = spawnSync(python, ['-c', script, docxPath], { maxBuffer: 4 * 1024 * 1024 })
  if (probe.status !== 0) {
    throw new Error(`读取 ${docxPath} 内嵌位图失败：${probe.stderr.toString()}`)
  }
  return probe.stdout
}

/** 极小 JPEG（10×15 白图与 15×10 黑图），用于记录未量测的 JPEG 像素摘要。 */
const JPEG_WHITE_BASE64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAPAAoDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD0CiiigD//2Q=='

/** 一次两幅互异位图的 review 成文，便于回读与反例变异。 */
async function buildTwoFigureFiling(dir: string): Promise<{
  readonly built: FilingBuildResult
  readonly expectations: DocumentFigureExpectations
  readonly abstractFigureNumber: number
}> {
  const first = join(dir, 'fig1.png')
  const second = join(dir, 'fig2.png')
  await writeFile(first, solidPng(100, 150))
  await writeFile(second, solidPng(150, 100))
  const subprocess = new LocalSubprocessRuntime(new Context())
  const signal = new AbortController().signal
  const content = {
    abstract: ['本发明公开了一种用于回读成品的装置。'],
    claims: ['1. 一种用于回读成品的装置，其特征在于，包括本体。'],
    specification: [
      { kind: 'h3', text: '技术领域' },
      { kind: 'p', text: '本发明属于机械领域。' },
      { kind: 'h3', text: '背景技术' },
      { kind: 'p', text: '现有装置缺少回读核对。' },
      { kind: 'h3', text: '发明内容' },
      { kind: 'p', text: '本发明提供一种装置。' },
      { kind: 'h3', text: '附图说明' },
      { kind: 'p', text: '图1为装置的立体图；图2为装置的剖视图。' },
      { kind: 'h3', text: '具体实施方式' },
      { kind: 'p', text: '下面结合附图对本发明作进一步说明。' },
    ] as { kind: 'h3' | 'p'; text: string }[],
    figures: [first, second],
    abstractFigureIndex: 1,
  }
  const built = await buildFiling(
    { content, outputName: '回读成品', outputDir: dir },
    {
      subprocess,
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
      outputRoot: dir,
      figureScale: 1,
      figureEvidenceGate: 'off',
    },
    dir,
    signal,
  )
  const preparedDigests = await Promise.all(built.figures.map(path => fileFingerprint(path)))
  const preparedImages = await Promise.all(built.figures.map(async path =>
    inspectImageBytes(new Uint8Array(await readFile(path)))))
  const metrics = built.figureMetrics ?? []
  const expectations: DocumentFigureExpectations = {
    abstractFigureNumber: 2,
    drawings: metrics.map((metric, order) => ({
      order,
      figureNumber: metric.figureNumber,
      section: metric.section,
      role: metric.layout?.role ?? (metric.section === 'abstract_figure' ? 'abstract-view' : 'main-page'),
      widthMm: metric.placedWidthMm,
      heightMm: metric.placedHeightMm,
      areaWidthMm: metric.layout?.areaWidthMm ?? metric.placedWidthMm,
      areaHeightMm: metric.layout?.areaHeightMm ?? metric.placedHeightMm,
      ...(metric.layout === undefined ? {} : { layoutDigest: metric.layout.layoutDigest }),
      mediaSha256: preparedDigests[metric.figureNumber - 1] ?? '',
      image: preparedImages[metric.figureNumber - 1] ?? { format: 'other' },
    })),
  }
  return { built, expectations, abstractFigureNumber: 2 }
}

/** 把源 DOCX 的解压条目复制到目标路径并允许改写。 */
function mutateDocx(
  sourcePath: string,
  targetPath: string,
  mutate: (entries: Record<string, Uint8Array>) => void,
): void {
  const entries = unzipSync(new Uint8Array(readFileSync(sourcePath)))
  mutate(entries)
  writeFileSync(targetPath, zipSync(entries))
}

describe.skipIf(interpreter === undefined)('filing engine end to end', () => {
  let work: string | undefined

  afterAll(async () => {
    if (work !== undefined) await rm(work, { recursive: true, force: true })
    work = undefined
  })

  it('builds a filing document and verifies it against the packaged template', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-'))
    work = dir
    const subprocess = new LocalSubprocessRuntime(new Context())
    const signal = new AbortController().signal
    const common = {
      subprocess,
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
      figureEvidenceGate: 'off' as const,
    }
    const buildOptions: BuildEngineOptions = {
      ...common,
      outputRoot: dir,
      figureScale: 1,
    }
    const content = {
      abstract: ['本发明公开了一种用于校验出件链路的装置，其包括本体与控制器。'],
      claims: [
        '1. 一种用于校验出件链路的装置，其特征在于，包括本体与控制器，所述控制器设置于所述本体。',
        '2. 根据权利要求 1 所述的装置，其特征在于，所述本体为矩形。',
      ],
      specification: [
        { kind: 'h3', text: '技术领域' },
        { kind: 'p', text: '本发明属于机械领域，具体涉及一种用于校验出件链路的装置。' },
        { kind: 'h3', text: '背景技术' },
        { kind: 'p', text: '现有装置缺少出件校验环节。' },
        { kind: 'h3', text: '发明内容' },
        { kind: 'p', text: '本发明提供一种装置，以解决上述技术问题。' },
        { kind: 'h3', text: '附图说明' },
        { kind: 'p', text: '图1为装置的立体图；图2为装置的剖视图。' },
        { kind: 'h3', text: '具体实施方式' },
        { kind: 'p', text: '下面结合附图对本发明作进一步说明。' },
        // 表题段（contentFromDraft 的产物形态）：不进入 [NNNN] 编号序列。
        { kind: 'p', text: '表 1 · 部位标记表' },
        { kind: 'table', rows: [['部位', '标记'], ['本体', '1'], ['控制器', '2']] },
      ] as { kind: 'h3' | 'p' | 'table'; text?: string; rows?: string[][] }[],
      figures: [join(dir, 'fig1.png'), join(dir, 'fig2.png')],
    }
    // 最小合法且字节互异的位图，避免依赖 Chrome 栅格化，也避免两幅主图被去重成重图。
    const pngs = [SQUARE_PNG_BASE64, MARKED_PNG_BASE64].map(value => Buffer.from(value, 'base64'))
    for (const [index, path] of content.figures.entries()) {
      await writeFile(path, pngs.at(index) ?? Buffer.from(SQUARE_PNG_BASE64, 'base64'))
    }

    const built = await buildFiling({ content, outputName: '链路校验', outputDir: dir }, buildOptions, dir, signal)
    expect(built.sections.map(tally => tally.key)).toEqual([
      'abstract', 'abstract_figure', 'claims', 'specification', 'figures',
    ])
    expect(built.figures).toHaveLength(2)
    expect(built.templateStyle).toMatchObject({ sectionCount: 5, sizePt: 12, lineSpacing: 1.5 })
    // spec 的说明书节声明 numbering: none（《专利法实施细则》第二十条不要求段落编号下的
    // 体例选择），故说明书各段不写 [NNNN]，编号总数为 0。段落本身照写：5 个正文段、
    // 1 个表题段，外加表格。
    expect(built.numberingTotal).toBe(0)
    await expect(readFile(built.docxPath)).resolves.toBeInstanceOf(Buffer)

    const verifyOptions: VerifyEngineOptions = { ...common }
    const verified = await verifyFiling({ docxPath: built.docxPath }, verifyOptions, signal, dir)
    expect(verified.errors).toEqual([])
    expect(verified.passed).toBe(true)
    expect(verified.info.sections).toBe(5)
    // 附图在两节各出现一次：摘要附图 1 张 + 说明书附图 2 张。
    expect(verified.info.figures).toBe(3)
    expect(verified.info.template.sections).toBe(5)
  }, 120_000)

  it('checks font size, color, and internal marks inside table cells', async () => {
    const python = enginePython()
    if (python === undefined) throw new Error('本机缺少可运行引擎的解释器')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-table-'))
    try {
      const subprocess = new LocalSubprocessRuntime(new Context())
      const signal = new AbortController().signal
      const figure = join(dir, 'fig1.png')
      await writeFile(figure, Buffer.from(SQUARE_PNG_BASE64, 'base64'))
      const common = {
        subprocess,
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
        figureEvidenceGate: 'off' as const,
      }
      const built = await buildFiling({
        content: {
          abstract: ['本发明公开了一种用于校验表格验收的装置。'],
          claims: ['1. 一种用于校验表格验收的装置，其特征在于，包括本体。'],
          specification: [
            { kind: 'h3', text: '技术领域' },
            { kind: 'p', text: '本发明属于机械领域。' },
            { kind: 'h3', text: '背景技术' },
            { kind: 'p', text: '现有装置缺少表格验收。' },
            { kind: 'h3', text: '发明内容' },
            { kind: 'p', text: '本发明提供一种装置。' },
            { kind: 'h3', text: '附图说明' },
            { kind: 'p', text: '图1为装置的立体图。' },
            { kind: 'h3', text: '具体实施方式' },
            { kind: 'p', text: '下面结合附图对本发明作进一步说明。' },
            { kind: 'table', rows: [['部位', '标记'], ['本体', '1']] },
          ] as { kind: 'h3' | 'p' | 'table'; text?: string; rows?: string[][] }[],
          figures: [figure],
        },
        outputName: '表格验收',
        outputDir: dir,
      }, { ...common, outputRoot: dir, figureScale: 1 }, dir, signal)

      // Mutate only the table cell: a passing document with one defective cell must fail.
      const mutate = [
        'import sys',
        'from docx import Document',
        'from docx.shared import Pt, RGBColor',
        'd = Document(sys.argv[1])',
        'run = d.tables[0].rows[1].cells[0].paragraphs[0].runs[0]',
        'run.text = "内部复核稿"',
        'run.font.size = Pt(10)',
        'run.font.color.rgb = RGBColor(0xFF, 0, 0)',
        'd.save(sys.argv[1])',
      ].join('\n')
      const mutated = spawnSync(python, ['-c', mutate, built.docxPath], { encoding: 'utf8' })
      expect(mutated.status).toBe(0)

      const verified = await verifyFiling({ docxPath: built.docxPath }, common, signal, dir)
      expect(verified.passed).toBe(false)
      expect(verified.errors.join('\n')).toContain('内部复核稿')
      expect(verified.errors.join('\n')).toContain('字号 10')
      expect(verified.errors.join('\n')).toContain('非黑色文字')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('入文「摘要附图」节的是 draft 指定的那张图，不是第 1 张', async () => {
    const python = enginePython()
    // describe.skipIf 已在收集期保证本机有可用解释器：缺失时显式失败，不静默通过。
    if (python === undefined) throw new Error('本机缺少可运行引擎的解释器')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-absfig-'))
    try {
      const firstFigure = join(dir, 'fig1.png')
      const secondFigure = join(dir, 'fig2.png')
      await writeFile(firstFigure, Buffer.from(SQUARE_PNG_BASE64, 'base64'))
      await writeFile(secondFigure, Buffer.from(MARKED_PNG_BASE64, 'base64'))
      const content = {
        abstract: ['本发明公开了一种用于校验摘要附图的装置。'],
        claims: ['1. 一种用于校验摘要附图的装置，其特征在于，包括本体。'],
        specification: [
          { kind: 'h3', text: '技术领域' },
          { kind: 'p', text: '本发明属于机械领域。' },
          { kind: 'h3', text: '背景技术' },
          { kind: 'p', text: '现有装置缺少摘要附图指定。' },
          { kind: 'h3', text: '发明内容' },
          { kind: 'p', text: '本发明提供一种装置。' },
          { kind: 'h3', text: '附图说明' },
          { kind: 'p', text: '图1为装置的立体图；图2为装置的剖视图。' },
          { kind: 'h3', text: '具体实施方式' },
          { kind: 'p', text: '下面结合附图对本发明作进一步说明。' },
        ] as { kind: 'h3' | 'p'; text: string }[],
        figures: [firstFigure, secondFigure],
        abstractFigureIndex: 1,
      }
      const subprocess = new LocalSubprocessRuntime(new Context())
      const built = await buildFiling(
        { content, outputName: '摘要附图指定', outputDir: dir },
        {
          subprocess,
          specPath: defaultSpecPath(),
          templatePath: defaultTemplatePath(),
          timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
          outputRoot: dir,
          figureScale: 1,
          figureEvidenceGate: 'off',
        },
        dir,
        new AbortController().signal,
      )
      // 「摘要附图」节 1 张 + 「说明书附图」节 2 张。
      expect(built.sections.map(tally => tally.figures)).toEqual([0, 1, 0, 0, 2])
      expect(firstEmbeddedImage(python, built.docxPath)).toEqual(await readFile(secondFigure))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('摘要附图按 40×60 毫米版心等比落版并输出度量', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-metrics-'))
    try {
      const tall = join(dir, 'fig1.png')
      const wide = join(dir, 'fig2.png')
      await writeFile(tall, solidPng(100, 150))
      await writeFile(wide, solidPng(150, 100))
      const subprocess = new LocalSubprocessRuntime(new Context())
      const common = {
        subprocess,
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
        figureEvidenceGate: 'off' as const,
      }
      const built = await buildFiling({
        content: {
          abstract: ['本发明公开了一种用于校验摘要附图落版的装置。'],
          claims: ['1. 一种用于校验摘要附图落版的装置，其特征在于，包括本体。'],
          specification: [
            { kind: 'h3', text: '技术领域' },
            { kind: 'p', text: '本发明属于机械领域。' },
            { kind: 'h3', text: '背景技术' },
            { kind: 'p', text: '现有装置缺少摘要附图落版度量。' },
            { kind: 'h3', text: '发明内容' },
            { kind: 'p', text: '本发明提供一种装置。' },
            { kind: 'h3', text: '附图说明' },
            { kind: 'p', text: '图1为装置的立体图；图2为装置的剖视图。' },
            { kind: 'h3', text: '具体实施方式' },
            { kind: 'p', text: '下面结合附图对本发明作进一步说明。' },
          ] as { kind: 'h3' | 'p'; text: string }[],
          figures: [tall, wide],
        },
        outputName: '摘要附图落版',
        outputDir: dir,
      }, { ...common, outputRoot: dir, figureScale: 1 }, dir, new AbortController().signal)

      const metrics = built.figureMetrics ?? []
      expect(metrics).toHaveLength(3)
      expect(metrics[0]).toMatchObject({
        section: 'abstract_figure',
        figureIndex: 0,
        figureNumber: 1,
        widthBasis: 'section-box',
        boxMm: [40, 60],
        scaleSource: 'raster-dpi',
        fontSizeSource: 'not-measured',
        charHeightSource: 'not-measured',
        shadow: { metric: 'paper_font_size_mm', thresholdMm: 1, status: 'not-measured' },
        source: { kind: 'raster', pixelWidth: 100, pixelHeight: 150, hasGenerationMetadata: false },
      })
      expect(metrics[0]?.placedWidthMm).toBeCloseTo(40, 2)
      expect(metrics[0]?.placedHeightMm).toBeCloseTo(60, 2)
      expect(metrics[0]?.paperFontSizeMm).toBeUndefined()
      expect(metrics[0]?.paperCharHeightMm).toBeUndefined()
      expect(metrics[0]?.layout).toMatchObject({
        role: 'abstract-view',
        pagePolicy: 'abstract-box',
        rotationDeg: 0,
        captionRole: 'none',
        pageWidthMm: 40,
        pageHeightMm: 60,
        areaWidthMm: 40,
        areaHeightMm: 60,
      })
      expect(metrics[0]?.layout?.sourceRef).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(metrics[0]?.layout?.layoutDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(built.warnings).toContain(
        `摘要附图字号（review 待确认稿）：摘要附图纸面字号未量测（图1，fontSizeSource=not-measured，源 位图 ${tall}），下限 1 mm；请改用带可量测 <text> 字号的 SVG 或补充生成侧 figure-input.json 元数据，或经复核调整 figureAbstractMinFontSizeMm`,
      )
      expect(metrics[1]).toMatchObject({
        section: 'figures',
        figureIndex: 0,
        widthBasis: 'template-width',
        source: { kind: 'raster', pixelWidth: 100, pixelHeight: 150 },
        layout: {
          role: 'main-page',
          pagePolicy: 'document-one-per-page',
          rotationDeg: 0,
          captionRole: 'none',
        },
      })
      expect(metrics[1]?.boxMm).toBeUndefined()
      expect(metrics[1]?.placedWidthMm).toBeCloseTo(146.51, 2)
      expect(metrics[1]?.placedHeightMm).toBeCloseTo(219.76, 2)
      expect(metrics[1]?.layout?.areaWidthMm).toBeCloseTo(146.5086, 3)
      expect(metrics[1]?.layout?.areaHeightMm).toBeCloseTo(245, 2)
      expect(metrics[1]?.layout?.sourceWidthMm).toBeCloseTo(metrics[1]!.source.widthMm, 4)
      expect(metrics[1]?.layout?.sourceHeightMm).toBeCloseTo(metrics[1]!.source.heightMm, 4)
      expect(metrics[1]?.layout?.sourceRef).toBe(metrics[0]?.layout?.sourceRef)
      expect(metrics[1]?.layout?.layoutDigest).not.toBe(metrics[0]?.layout?.layoutDigest)
      expect(metrics[2]).toMatchObject({
        section: 'figures',
        figureIndex: 1,
        widthBasis: 'template-width',
        source: { kind: 'raster', pixelWidth: 150, pixelHeight: 100 },
        layout: { role: 'main-page', pagePolicy: 'document-one-per-page' },
      })
      expect(metrics[2]?.placedWidthMm).toBeCloseTo(146.51, 2)
      expect(metrics[2]?.placedHeightMm).toBeCloseTo(97.67, 2)
      expect(metrics[2]?.layout?.layoutDigest).not.toBe(metrics[1]?.layout?.layoutDigest)

      const facts = await inspectFinalDocx(built.docxPath)
      expect(facts.drawingExtents).toHaveLength(3)
      expect(facts.drawingExtents[0]?.widthMm).toBeCloseTo(40, 1)
      expect(facts.drawingExtents[0]?.heightMm).toBeCloseTo(60, 1)
      expect(facts.drawingExtents[1]?.widthMm).toBeCloseTo(146.51, 1)
      expect(facts.drawingExtents[1]?.heightMm).toBeCloseTo(219.76, 1)
      expect(facts.drawingExtents[2]?.widthMm).toBeCloseTo(146.51, 1)
      expect(facts.drawingExtents[2]?.heightMm).toBeCloseTo(97.67, 1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('超高图按模板实际版心高度适配，主图与摘要共用原图引用且各自记录布局摘要', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-tall-'))
    try {
      const tall = join(dir, 'fig1.png')
      await writeFile(tall, solidPng(100, 800))
      const subprocess = new LocalSubprocessRuntime(new Context())
      const common = {
        subprocess,
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
        figureEvidenceGate: 'off' as const,
      }
      const built = await buildFiling({
        content: {
          abstract: ['本发明公开了一种用于校验超高附图落版的装置。'],
          claims: ['1. 一种用于校验超高附图落版的装置，其特征在于，包括本体。'],
          specification: [
            { kind: 'h3', text: '技术领域' },
            { kind: 'p', text: '本发明属于机械领域。' },
            { kind: 'h3', text: '背景技术' },
            { kind: 'p', text: '现有装置缺少超高附图落版度量。' },
            { kind: 'h3', text: '发明内容' },
            { kind: 'p', text: '本发明提供一种装置。' },
            { kind: 'h3', text: '附图说明' },
            { kind: 'p', text: '图1为装置的立体图。' },
            { kind: 'h3', text: '具体实施方式' },
            { kind: 'p', text: '下面结合附图对本发明作进一步说明。' },
          ] as { kind: 'h3' | 'p'; text: string }[],
          figures: [tall],
        },
        outputName: '超高附图落版',
        outputDir: dir,
      }, { ...common, outputRoot: dir, figureScale: 1 }, dir, new AbortController().signal)

      const metrics = built.figureMetrics ?? []
      expect(metrics).toHaveLength(2)
      const abstractLayout = metrics[0]?.layout
      const mainLayout = metrics[1]?.layout
      expect(mainLayout).toBeDefined()
      expect(mainLayout?.role).toBe('main-page')
      expect(mainLayout?.pagePolicy).toBe('document-one-per-page')
      expect(mainLayout?.placedHeightMm).toBeLessThanOrEqual(mainLayout!.areaHeightMm + 1e-4)
      expect(mainLayout?.placedHeightMm).toBeCloseTo(mainLayout!.areaHeightMm, 2)
      expect(mainLayout?.placedWidthMm).toBeLessThan(mainLayout!.areaWidthMm)
      expect(mainLayout?.placedWidthMm).toBeCloseTo(mainLayout!.placedHeightMm / 8, 2)
      expect(abstractLayout?.role).toBe('abstract-view')
      expect(abstractLayout?.pagePolicy).toBe('abstract-box')
      expect(abstractLayout?.sourceRef).toBe(mainLayout?.sourceRef)
      expect(abstractLayout?.layoutDigest).not.toBe(mainLayout?.layoutDigest)
      expect(metrics[0]?.placedHeightMm).toBeCloseTo(60, 2)
      expect(metrics[0]?.placedWidthMm).toBeCloseTo(7.5, 2)

      const facts = await inspectFinalDocx(built.docxPath)
      expect(facts.drawingExtents).toHaveLength(2)
      expect(facts.drawingExtents[0]?.widthMm).toBeCloseTo(7.5, 1)
      expect(facts.drawingExtents[0]?.heightMm).toBeCloseTo(60, 1)
      expect(facts.drawingExtents[1]?.heightMm).toBeLessThanOrEqual(mainLayout!.areaHeightMm + 0.1)
      expect(facts.drawingExtents[1]?.widthMm).toBeLessThan(mainLayout!.areaWidthMm)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('无附图发明省略摘要附图与说明书附图两节，成品仍通过验收', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-nofig-'))
    try {
      const subprocess = new LocalSubprocessRuntime(new Context())
      const common = {
        subprocess,
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
        figureEvidenceGate: 'off' as const,
      }
      const built = await buildFiling({
        content: {
          abstract: ['本发明公开一种无需附图的检测方法。'],
          claims: ['1. 一种检测方法，其特征在于，包括采集步骤与判断步骤。'],
          specification: [
            { kind: 'h3', text: '技术领域' },
            { kind: 'p', text: '本发明属于检测技术领域。' },
            { kind: 'h3', text: '背景技术' },
            { kind: 'p', text: '现有检测方法缺少快速判断步骤。' },
            { kind: 'h3', text: '发明内容' },
            { kind: 'p', text: '本发明提供一种检测方法。' },
            { kind: 'h3', text: '具体实施方式' },
            { kind: 'p', text: '实施例1：采集信号后按阈值判断。' },
          ] as { kind: 'h3' | 'p'; text: string }[],
          figures: [],
        },
        outputName: '无附图',
        outputDir: dir,
      }, { ...common, outputRoot: dir, figureScale: 1 }, dir, new AbortController().signal)
      expect(built.sections.map(tally => tally.key)).toEqual(['abstract', 'claims', 'specification'])
      expect(built.figures).toEqual([])

      const verified = await verifyFiling({ docxPath: built.docxPath }, common, new AbortController().signal, dir)
      expect(verified.errors).toEqual([])
      expect(verified.passed).toBe(true)
      expect(verified.info.sections).toBe(3)
      expect(verified.info.figures).toBe(0)
      expect(verified.info.layout.map(tally => tally.key)).toEqual(['abstract', 'claims', 'specification'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  function formalDraft(bodyLine: string): SpecDraft {
    return {
      meta: {
        caseNumber: 'CN-2026-E2E-02',
        title: '一种检测装置',
        applicant: '待补录',
        inventor: '示例发明人',
        agent: '____',
        date: '2026-12-16',
      },
      claims: ['一种检测装置，其特征在于，包括壳体。'],
      abstract: [`本发明公开一种检测装置，包括壳体，${bodyLine}。`],
      figureFiles: [],
      sections: {
        technicalField: [{ kind: 'paragraph', text: '本发明涉及检测装置技术领域。' }],
        background: [{ kind: 'paragraph', text: '现有检测装置精度不足。' }],
        summary: [{ kind: 'paragraph', text: `本发明提供一种检测装置，${bodyLine}。` }],
        drawingDescriptions: [],
        embodiment: [{ kind: 'paragraph', text: '实施例：包括壳体。' }],
      },
    }
  }

  function formalProviders() {
    const receiptState = {
      profile: 'filing',
      spec_check_passed: true,
      figure_consistency_status: 'not_applicable',
      figure_consistency_findings: [],
      enablement_passed: true,
      claim_breadth_passed: true,
      draft_review_passed: true,
      revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 0, unclassified: 0 },
      legal_gaps_passed: true,
      draft_quality_matrix: {
        verdicts: [],
        passed: 7,
        failed: 0,
        unassessed: 0,
        assessed: 7,
        score: 100,
        passedAll: true,
        readiness: 'checks-clear',
      },
    }
    const providers: FigureCapabilityProviders = {
      verification: { verify: () => Promise.reject(new Error('unused')) },
      artifacts: { read: () => Promise.reject(new Error('unused')) },
      approvals: {
        verify: async request => ({ receiptRef: request.receiptRef, issuer: 'host', decision: 'approved' }),
      },
      filingPreflight: {
        resolveFigureInputs: async () => ({ figureAnalysis: [], numeralTable: [], missing: [] }),
        auditDraft: (request) => {
          const texts = filingTextsFromDraft(request.draft)
          return {
            violations: [],
            notAssessed: [],
            formalBlockingPassed: true,
            draftDigest: draftTextsDigest({
              text: texts.text,
              claims: texts.claims,
              abstract: texts.abstract,
              title: request.draft.meta.title,
            }),
          }
        },
      },
      filingReview: {
        verify: async (request) => {
          const receipt: FilingReviewReceipt = buildFilingReviewReceipt({
            caseId: request.caseId,
            draftDigest: request.draftDigest,
            projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
            completed: true,
            degradedSteps: [],
            state: receiptState,
          })
          return { receiptRef: request.receiptRef, receipt }
        },
      },
    }
    return providers
  }

  it('delivers a formal figureless filing with content-addressed filename and verifiable artifacts', async () => {
    const python = enginePython()
    if (python === undefined) throw new Error('本机缺少可运行引擎的解释器')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-formal-'))
    try {
      const subprocess = new LocalSubprocessRuntime(new Context())
      const signal = new AbortController().signal
      const draft = formalDraft('检测精度按估算值给出，须另行核定')
      const digest = filingDraftProjectionDigest(
        filingDraftProjectionFromDraft(draft, filingTextsFromDraft(draft), { figureEvidenceRefs: [] }),
      )
      const stem = `正式件.formal-${digest.slice(7)}`
      const pdfPath = join(dir, `${stem}.pdf`)
      const pdf = await PDFDocument.create()
      pdf.addPage([595, 842])
      await writeFile(pdfPath, await pdf.save())
      const policy = resolveContentHygienePolicy()
      const options: BuildEngineOptions = {
        subprocess,
        pythonPath: python,
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: dir,
        workRoot: dir,
        figureScale: 1,
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
        figureEvidenceGate: 'off',
        contentHygienePolicy: policy,
        figureCapabilities: () => formalProviders(),
      }
      const result = await buildFiling({
        content: contentFromDraft(draft),
        draft,
        outputName: '正式件',
        outputDir: dir,
        deliveryProfile: 'formal',
        caseId: 'CN-2026-E2E-02',
        filingReviewRef: `filing_review@${'a'.repeat(64)}`,
        signingReceiptRef: `figure_review@${'b'.repeat(64)}`,
        deliveryPdf: pdfPath,
      }, options, dir, signal)

      expect(result.deliveryProfile).toBe('formal')
      expect(result.docxPath).toBe(join(dir, `${stem}.docx`))
      expect(result.draftDigest).toBe(digest)
      expect(result.warnings).toEqual(['效果来源提示：估算', '效果来源提示：须另行核定'])
      expect(result.pendingBibliographic).toEqual([
        { field: 'applicant', value: '待补录' },
        { field: 'agent', value: '____' },
      ])
      const facts = await inspectFinalDocx(result.docxPath)
      expect(facts.text).toContain('检测精度按估算值给出')
      expect(facts.media).toEqual([])
      const pdfFacts = await inspectFinalPdf(pdfPath)
      expect(pdfFacts.pageCount).toBe(1)
      const manifest = await readFigureDeliveryManifest(result.deliveryManifestPath)
      expect(manifest).toMatchObject({
        version: 3,
        caseId: 'CN-2026-E2E-02',
        deliveryProfile: 'formal',
        draftDigest: digest,
        filingReviewRef: `filing_review@${'a'.repeat(64)}`,
        signingReceiptRef: `figure_review@${'b'.repeat(64)}`,
        docxSha256: facts.sha256,
        pdfSha256: pdfFacts.sha256,
        media: facts.media.map(entry => ({ name: entry.name, sha256: entry.sha256 })),
        verification: { passed: true, errors: [] },
      })
      expect(result.verification.info.contentHygiene?.policyDigest).toBe(policy.digest)
      expect(policy.digest).toBe(`sha256:${contentDigest(JSON.parse(policy.text))}`)
      const props = spawnSync(python, ['-c', [
        'import json, sys',
        'from docx import Document',
        'p = Document(sys.argv[1]).core_properties',
        'print(json.dumps([p.category, p.subject, p.comments], ensure_ascii=False))',
      ].join('\n'), result.docxPath], { encoding: 'utf8' })
      expect(props.status).toBe(0)
      const [category, subject, comments] = JSON.parse(props.stdout) as string[]
      expect(category).toBe('formal')
      expect(subject).toBe(`正式提交件 draftDigest=${digest}`)
      expect(comments).toBe(`正式提交件 draftDigest=${digest}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('marks review output and rejects internal traces only for formal delivery', async () => {
    const python = enginePython()
    if (python === undefined) throw new Error('本机缺少可运行引擎的解释器')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-hygiene-'))
    try {
      const subprocess = new LocalSubprocessRuntime(new Context())
      const signal = new AbortController().signal
      const draft = formalDraft('内部复核稿待补充')
      const policy = resolveContentHygienePolicy({ internalTraces: ['内部复核稿'] })
      const options: BuildEngineOptions = {
        subprocess,
        pythonPath: python,
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: dir,
        workRoot: dir,
        figureScale: 1,
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
        figureEvidenceGate: 'off',
        contentHygienePolicy: policy,
      }
      const review = await buildFiling({
        content: contentFromDraft(draft),
        draft,
        outputName: '待确认件',
        outputDir: dir,
      }, options, dir, signal)
      expect(review.deliveryProfile).toBe('review')
      expect(review.docxPath.endsWith('待确认件（待确认稿，非提交件）.docx')).toBe(true)
      expect(review.warnings.join('\n')).toContain('内部痕迹未清除：内部复核稿')
      expect(review.warnings.join('\n')).toContain('正文占位未清除：待补充')
      const props = spawnSync(python, ['-c', [
        'import json, sys',
        'from docx import Document',
        'p = Document(sys.argv[1]).core_properties',
        'print(json.dumps([p.category, p.subject], ensure_ascii=False))',
      ].join('\n'), review.docxPath], { encoding: 'utf8' })
      expect(props.status).toBe(0)
      expect(JSON.parse(props.stdout)).toEqual(['review', '待确认稿，非提交件'])

      const digest = filingDraftProjectionDigest(
        filingDraftProjectionFromDraft(draft, filingTextsFromDraft(draft), { figureEvidenceRefs: [] }),
      )
      const oldFormal = join(dir, `正式件.formal-${digest.slice(7)}.docx`)
      await writeFile(oldFormal, 'old-formal')
      const formalOptions: BuildEngineOptions = {
        ...options,
        figureCapabilities: () => formalProviders(),
      }
      await expect(buildFiling({
        content: contentFromDraft(draft),
        draft,
        outputName: '正式件',
        outputDir: dir,
        deliveryProfile: 'formal',
        caseId: 'CN-2026-E2E-02',
        filingReviewRef: `filing_review@${'a'.repeat(64)}`,
        signingReceiptRef: `figure_review@${'b'.repeat(64)}`,
      }, formalOptions, dir, signal)).rejects.toMatchObject({ code: 'filing_verification_failed' })
      expect(await readFile(oldFormal, 'utf8')).toBe('old-formal')
      expect(existsSync(join(dir, `正式件.formal-${digest.slice(7)}.figure-delivery.json`))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('rejects malformed content hygiene policies and formal digests in the Python engine', async () => {
    const python = enginePython()
    if (python === undefined) throw new Error('本机缺少可运行引擎的解释器')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-python-guard-'))
    try {
      const subprocess = new LocalSubprocessRuntime(new Context())
      const signal = new AbortController().signal
      const draft = formalDraft('检测精度按估算值给出')
      const options: BuildEngineOptions = {
        subprocess,
        pythonPath: python,
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: dir,
        workRoot: dir,
        figureScale: 1,
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
        figureEvidenceGate: 'off',
      }
      const built = await buildFiling({
        content: contentFromDraft(draft),
        draft,
        outputName: 'guard',
        outputDir: dir,
      }, options, dir, signal)
      const engineDir = getEngineDir()
      const basePolicy = JSON.parse(resolveContentHygienePolicy().text) as Record<string, unknown>
      const badPolicies: [Record<string, unknown>, string][] = [
        [{ ...basePolicy, version: true }, '版本不受支持'],
        [{ ...basePolicy, unexpected: [] }, '未知字段'],
        [{ ...basePolicy, internalTraces: ['  '] }, '空词条'],
      ]
      for (const [index, [policy, message]] of badPolicies.entries()) {
        const policyPath = join(dir, `bad-policy-${String(index)}.json`)
        await writeFile(policyPath, JSON.stringify(policy))
        const result = spawnSync(python, [
          join(engineDir, 'verify.py'),
          '--spec', defaultSpecPath(),
          '--docx', built.docxPath,
          '--template', defaultTemplatePath(),
          '--content-policy', policyPath,
          '--delivery-profile', 'review',
        ], { encoding: 'utf8' })
        expect(result.status).not.toBe(0)
        expect(result.stderr).toContain(message)
      }
      const contentPath = join(dir, 'content.json')
      await writeFile(contentPath, JSON.stringify(contentFromDraft(draft)))
      const build = spawnSync(python, [
        join(engineDir, 'build.py'),
        '--spec', defaultSpecPath(),
        '--content', contentPath,
        '--template', defaultTemplatePath(),
        '--out', join(dir, 'bad-formal.docx'),
        '--delivery-profile', 'formal',
        '--draft-digest', `sha256:${'A'.repeat(64)}`,
      ], { encoding: 'utf8' })
      expect(build.status).not.toBe(0)
      expect(build.stderr).toContain('小写十六进制')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)


  it('回读成品：预览取自实际 DOCX，摘要指定、落版尺寸和引擎版本可核对', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-readback-'))
    try {
      const { built, expectations } = await buildTwoFigureFiling(dir)
      const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version
      expect(built.engineVersion).toBe(version)
      expect(built.verification.passed).toBe(true)
      expect(built.verification.info.engineVersion).toBe(version)
      expect(built.verification.info.unmeasured?.length ?? 0).toBeGreaterThan(0)
      expect(built.verification.info.unmeasured).toContain('图2（abstract_figure）纸面字高未测')
      expect(expectations.drawings.map(drawing => [drawing.order, drawing.figureNumber, drawing.section])).toEqual([
        [0, 2, 'abstract_figure'],
        [1, 1, 'figures'],
        [2, 2, 'figures'],
      ])

      const metrics = built.figureMetrics ?? []
      const previews = await readDocxFigurePreviews(built.docxPath)
      expect(previews).toHaveLength(3)
      expect(previews.map(preview => [preview.order, preview.sectionIndex])).toEqual([[0, 1], [1, 4], [2, 4]])
      const prepared = await Promise.all(built.figures.map(async path => new Uint8Array(await readFile(path))))
      expect(Buffer.from(previews[0]!.mediaBytes)).toEqual(Buffer.from(prepared[1]!))
      expect(Buffer.from(previews[1]!.mediaBytes)).toEqual(Buffer.from(prepared[0]!))
      expect(Buffer.from(previews[2]!.mediaBytes)).toEqual(Buffer.from(prepared[1]!))
      expect(previews[0]!.image.pixelSha256).toMatch(/^[0-9a-f]{64}$/)
      for (const [index, preview] of previews.entries()) {
        expect(preview.widthMm).toBeCloseTo(metrics[index]!.placedWidthMm, 1)
        expect(preview.heightMm).toBeCloseTo(metrics[index]!.placedHeightMm, 1)
      }

      // 预览来自成品 DOCX：改源位图不会改变已写盘成品的读回结果。
      await writeFile(built.figures[0]!, solidPng(300, 50))
      const afterSourceChange = await readDocxFigurePreviews(built.docxPath)
      expect(Buffer.from(afterSourceChange[1]!.mediaBytes)).toEqual(Buffer.from(prepared[0]!))

      const facts = await inspectFinalDocx(built.docxPath)
      expect(facts.drawingExtents).toHaveLength(3)
      expect(facts.drawingExtents[0]?.widthMm).toBeCloseTo(expectations.drawings[0]!.widthMm ?? 0, 1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('回读成品：调序、换图、摘要错选、关系错指、尺寸漂移、裁切与重图都被定位', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-mutations-'))
    try {
      const { built, expectations } = await buildTwoFigureFiling(dir)
      const subprocess = new LocalSubprocessRuntime(new Context())
      const common: VerifyEngineOptions = {
        subprocess,
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
        figureEvidenceGate: 'off',
        deliveryProfile: 'review',
      }
      const verifyMutated = async (name: string, mutate: (entries: Record<string, Uint8Array>) => void): Promise<string[]> => {
        const target = join(dir, `${name}.docx`)
        mutateDocx(built.docxPath, target, mutate)
        const verified = await verifyFiling({
          docxPath: target,
          documentFigureExpectations: expectations,
        }, common, new AbortController().signal, dir)
        expect(verified.passed).toBe(false)
        return verified.errors
      }
      const editDocument = (mutate: (xml: string) => string): ((entries: Record<string, Uint8Array>) => void) => (entries) => {
        const current = Buffer.from(entries['word/document.xml'] as Uint8Array).toString('utf8')
        entries['word/document.xml'] = new TextEncoder().encode(mutate(current))
      }
      const ids = (xml: string): string[] => [...xml.matchAll(/r:embed="([^"]+)"/g)].map(match => match[1] ?? '')

      const swapped = await verifyMutated('swap', editDocument((xml) => {
        const embed = ids(xml)
        let index = 0
        return xml.replace(/r:embed="([^"]+)"/g, () => {
          const current = index
          index += 1
          if (current === 1) return `r:embed="${embed[2] ?? ''}"`
          if (current === 2) return `r:embed="${embed[1] ?? ''}"`
          return `r:embed="${embed[current] ?? ''}"`
        })
      }))
      expect(swapped.join('\n')).toContain('正文第 2 幅（期望图1）')

      const abstractWrong = await verifyMutated('abstract', editDocument((xml) => {
        const embed = ids(xml)
        return xml.replace(/r:embed="([^"]+)"/g, (whole, _id, offset) => offset === xml.indexOf('r:embed=')
          ? `r:embed="${embed[1] ?? ''}"`
          : whole)
      }))
      expect(abstractWrong.join('\n')).toContain('摘要附图')

      const wrongRelation = await verifyMutated('relation', editDocument(xml =>
        xml.replace(/r:embed="([^"]+)"/, 'r:embed="rId999"')))
      expect(wrongRelation.join('\n')).toContain('关系 ID rId999 不存在')

      const sizeDrift = await verifyMutated('size', editDocument(xml =>
        xml.replace(/<wp:extent cx="(\d+)" cy="(\d+)"/, (_whole, cx: string, cy: string) =>
          `<wp:extent cx="${String(Number(cx) + 360_000)}" cy="${cy}"`)))
      expect(sizeDrift.join('\n')).toContain('实际尺寸漂移')

      const cropped = await verifyMutated('crop', editDocument(xml =>
        xml.replace('<pic:blipFill>', '<pic:blipFill><a:srcRect l="1000"/>')))
      expect(cropped.join('\n')).toContain('在页内被裁剪')

      const replaced = await verifyMutated('replace', (entries) => {
        entries['word/media/image2.png'] = new Uint8Array(readFileSync(join(dir, 'fig2.png')))
      })
      expect(replaced.join('\n')).toContain('嵌入图 sha256')

      const sameNameOther = await verifyMutated('same-name', (entries) => {
        entries['word/media/image2.png'] = solidPng(320, 40)
      })
      expect(sameNameOther.join('\n')).toContain('同名不同内容')

      const missing = await verifyMutated('missing', editDocument((xml) => {
        let index = 0
        return xml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (paragraph) => {
          if (!paragraph.includes('<w:drawing')) return paragraph
          const current = index
          index += 1
          return current === 2 ? '' : paragraph
        })
      }))
      expect(missing.join('\n')).toContain('缺图')

      const duplicate = await verifyMutated('duplicate', editDocument((xml) => {
        let index = 0
        return xml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (paragraph) => {
          if (!paragraph.includes('<w:drawing')) return paragraph
          const current = index
          index += 1
          return current === 2 ? `${paragraph}${paragraph}` : paragraph
        })
      }))
      expect(duplicate.join('\n')).toContain('重图/多图')

      const overflow = await verifyMutated('overflow', editDocument(xml =>
        xml.replace(/<wp:extent cx="(\d+)" cy="(\d+)"/, (_whole, _cx: string, _cy: string) =>
          '<wp:extent cx="9000000" cy="9000000"')))
      expect(overflow.join('\n')).toContain('页内裁切')

      const reencodedTarget = join(dir, 'reencoded.docx')
      mutateDocx(built.docxPath, reencodedTarget, (entries) => {
        const original = Buffer.from(entries['word/media/image2.png'] as Uint8Array)
        const iend = original.indexOf(Buffer.from('IEND', 'ascii')) - 4
        const variant = Buffer.concat([
          original.subarray(0, iend),
          pngChunk('tEXt', Buffer.from('test\0value', 'utf8')),
          original.subarray(iend),
        ])
        entries['word/media/image2.png'] = new Uint8Array(variant)
      })
      const reencoded = await verifyFiling({
        docxPath: reencodedTarget,
        documentFigureExpectations: expectations,
      }, common, new AbortController().signal, dir)
      expect(reencoded.passed).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('JPEG 成文记录实际引擎版本与未测的像素摘要', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-filing-e2e-jpeg-'))
    try {
      const jpeg = join(dir, 'fig1.jpg')
      await writeFile(jpeg, Buffer.from(JPEG_WHITE_BASE64, 'base64'))
      const subprocess = new LocalSubprocessRuntime(new Context())
      const signal = new AbortController().signal
      const built = await buildFiling(
        {
          content: {
            abstract: ['本发明公开了一种用于校验 JPEG 附图的装置。'],
            claims: ['1. 一种用于校验 JPEG 附图的装置，其特征在于，包括本体。'],
            specification: [
              { kind: 'h3', text: '技术领域' },
              { kind: 'p', text: '本发明属于机械领域。' },
              { kind: 'h3', text: '背景技术' },
              { kind: 'p', text: '现有装置缺少位图回读。' },
              { kind: 'h3', text: '发明内容' },
              { kind: 'p', text: '本发明提供一种装置。' },
              { kind: 'h3', text: '附图说明' },
              { kind: 'p', text: '图1为装置的立体图。' },
              { kind: 'h3', text: '具体实施方式' },
              { kind: 'p', text: '下面结合附图对本发明作进一步说明。' },
            ] as { kind: 'h3' | 'p'; text: string }[],
            figures: [jpeg],
          },
          outputName: 'JPEG回读',
          outputDir: dir,
        },
        {
          subprocess,
          specPath: defaultSpecPath(),
          templatePath: defaultTemplatePath(),
          timeoutMs: DEFAULT_ENGINE_TIMEOUT_MS,
          outputRoot: dir,
          figureScale: 1,
          figureEvidenceGate: 'off',
        },
        dir,
        signal,
      )
      const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version
      expect(built.engineVersion).toBe(version)
      expect(built.verification.info.engineVersion).toBe(version)
      expect(built.verification.info.unmeasured).toContain('图1 像素摘要未测：jpeg-pixel-digest-unavailable')
      expect(built.verification.info.unmeasured).toContain('图1（abstract_figure）纸面字号未测')
      const manifest = await readFigureDeliveryManifest(built.deliveryManifestPath)
      expect(manifest).toMatchObject({ version: 3, engineVersion: version })
      const previews = await readDocxFigurePreviews(built.docxPath)
      expect(previews).toHaveLength(2)
      expect(previews[0]?.image).toMatchObject({ format: 'jpeg', widthPx: 10, heightPx: 15 })
      expect(previews[0]?.image.pixelSha256).toBeUndefined()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

})
