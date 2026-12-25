import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import {
  createBuildPatentFilingTool,
  createVerifyPatentFilingTool,
  defaultSpecPath,
  defaultTemplatePath,
  renderBuildResult,
  renderVerifyResult,
} from '@deepseek-ai/dsh-patent-filing'
import type { FilingBuildResult, FilingVerifyResult } from '@deepseek-ai/dsh-patent-filing'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { artifactRef, sha256Hex, validateSpecDraft } from '@deepseek-ai/dsh-patent-core'
import type {
  FigureAcceptanceRecord,
  FigureCapabilityProviders,
  FigureCheckReport,
  FigureChecks,
  FigureVerificationResult,
  LegacyDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import {
  buildFigureDeliveryManifest,
  figureDeliveryManifestPath,
  serializeFigureDeliveryManifest,
  writeFigureDeliveryManifest,
} from '../src/filing/delivery-manifest.ts'
import { argvOf, fakeSubprocess, stdoutHandle } from './helpers.ts'
import { fixtureDocx } from './docx-fixture.ts'

/** A build report as `build.py` prints it. */
const BUILD_REPORT = JSON.stringify({
  status: 'ok',
  out: '/out/a.docx',
  sections: [
    { key: 'abstract', paragraphs: 1, figures: 0 },
    { key: 'figures', paragraphs: 0, figures: 5 },
  ],
  numbering_total: 100,
  upstream_numbering_seen: 100,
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

/** A failing verify report as `verify.py` prints it. */
const VERIFY_FAIL_REPORT = JSON.stringify({
  passed: false,
  errors: ['分节数 4 ≠ 期望 5', '内部痕迹未清除：\'待签\''],
  info: {
    sections: 4,
    headers: ['说明书摘要'],
    paragraphs: 12,
    claims: 8,
    numbering: '1..3',
    tables: 1,
    figures: 6,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

/** A passing verify report as `verify.py` prints it after a build. */
const VERIFY_OK_REPORT = JSON.stringify({
  passed: true,
  errors: [],
  info: {
    sections: 5,
    headers: ['说明书摘要'],
    paragraphs: 10,
    claims: 2,
    numbering: '1..100',
    tables: 0,
    figures: 5,
    layout: { abstract: { paragraphs: 1, figures: 0 } },
    template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
  },
})

/**
 * 成文通道的子进程替身：`build.py` 按 `--out` 写出占位 docx（成文后自动验收会读它），
 * `verify.py` 回一份通过的验收报告。
 * @returns 记录全部调用的 spawner。
 */
function filingSpawner() {
  return fakeSubprocess((spec) => {
    const argv = argvOf(spec)
    const script = argv[1] ?? ''
    if (script.endsWith('build.py')) {
      const out = argv[argv.indexOf('--out') + 1]
      const contentPath = argv[argv.indexOf('--content') + 1]
      if (out !== undefined) {
        const content = contentPath === undefined
          ? { figures: [] }
          : JSON.parse(readFileSync(contentPath, 'utf8')) as { figures: string[] }
        writeFileSync(out, fixtureDocx({
          figures: content.figures.map(figure => ({ bytes: new Uint8Array(readFileSync(figure)) })),
        }))
      }
      return stdoutHandle(BUILD_REPORT)
    }
    if (script.endsWith('verify.py')) return stdoutHandle(VERIFY_OK_REPORT)
    throw new Error(`unexpected engine script: ${script}`)
  })
}

/** 最小可通过校验的受控草案（claims 不带项号）。 */
function draftFixture(figure: string): Record<string, unknown> {
  return {
    meta: { caseNumber: 'CN2026-0001', title: '一种装置', applicant: '示例申请人', inventor: '示例发明人', agent: '示例代理', date: '2026-10-09' },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles: [figure],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [{ kind: 'list', items: ['整体结构示意图'] }],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

describe('build_patent_filing tool', () => {
  it('declares the defineTool shape', () => {
    const tool = createBuildPatentFilingTool({
      subprocess: fakeSubprocess(() => stdoutHandle(BUILD_REPORT)).spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      outputRoot: '.dsh/documents',
      figureScale: 3,
      figureEvidenceGate: 'off',
      timeoutMs: 1_000,
    })
    expect(tool.name).toBe('build_patent_filing')
    expect(tool.description).toContain('申请文件')
    expect(tool.description).toContain('filing_figure_font_rejected')
    expect(tool.description).toContain('可执行修改建议')
    const parameters = tool.parameters as { properties?: Record<string, { description?: string }> }
    expect(parameters.properties).toBeDefined()
    expect(parameters.properties).toHaveProperty('draft')
    expect(parameters.properties).toHaveProperty('outputName')
    expect(parameters.properties).toHaveProperty('caseId')
    expect(parameters.properties).toHaveProperty('outputDir')
    expect(parameters.properties).toHaveProperty('captionInImage')
    expect(parameters.properties?.['deliveryProfile']?.description).toContain('摘要附图纸面字号下限')
    expect(typeof tool.output.render).toBe('function')
    expect(typeof tool.execute).toBe('function')
  })

  it('builds through the engine and returns the canonical value', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-tool-'))
    const figure = join(work, 'fig1.png')
    writeFileSync(figure, 'png')
    const { spawner, calls } = filingSpawner()
    try {
      const tool = createBuildPatentFilingTool({
        subprocess: spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: work,
        figureScale: 3,
        figureEvidenceGate: 'off',
        timeoutMs: 1_000,
        chromePath: '/usr/bin/chrome',
        resolveCwd: async () => work,
      })
      const value = await tool.execute({
        draft: draftFixture(figure),
        outputName: '案卷_申请文件',
      }, { signal: new AbortController().signal } as never) as FilingBuildResult

      expect(value.numberingTotal).toBe(100)
      expect(value.upstreamNumberingSeen).toBe(100)
      expect(value.docxPath).toBe(join(work, '案卷_申请文件（待确认稿，非提交件）.docx'))
      expect(value.templateFingerprint).toMatch(/^[0-9a-f]{64}$/)
      expect(argvOf(calls[0]!)).toContain('--out')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('forwards formal delivery profile and signing receipt ref through the tool boundary', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-formal-tool-'))
    const figure = join(work, 'fig1.png')
    writeFileSync(figure, 'png')
    try {
      const tool = createBuildPatentFilingTool({
        subprocess: filingSpawner().spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: work,
        figureScale: 3,
        figureEvidenceGate: 'off',
        timeoutMs: 1_000,
        resolveCwd: async () => work,
      })
      await expect(tool.execute({
        draft: draftFixture(figure),
        outputName: 'formal',
        deliveryProfile: 'formal',
        caseId: 'CN-FORMAL',
        filing_review_ref: `filing_review@${'a'.repeat(64)}`,
        signing_receipt_ref: `figure_review@${'b'.repeat(64)}`,
      }, { signal: new AbortController().signal } as never)).rejects.toMatchObject({ code: 'figure_evidence_rejected' })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('resolves the case directory against the session working directory', async () => {
    const session = mkdtempSync(join(tmpdir(), 'dsh-filing-session-'))
    const caseDir = join(session, '2026-UM-006_有机肥发酵尾气冷凝回收装置')
    mkdirSync(join(caseDir, '04-撰写'), { recursive: true })
    writeFileSync(join(caseDir, '_matter-log.md'), '# log\n')
    const figure = join(caseDir, '04-撰写', 'fig1.png')
    writeFileSync(figure, 'png')
    try {
      const tool = createBuildPatentFilingTool({
        subprocess: filingSpawner().spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        figureScale: 3,
        figureEvidenceGate: 'off',
        timeoutMs: 1_000,
        resolveCwd: async () => session,
      })
      const value = await tool.execute({
        draft: draftFixture(figure),
        outputName: '案卷_申请文件',
        caseId: '2026-UM-006',
      }, { signal: new AbortController().signal } as never) as FilingBuildResult

      expect(value.docxPath).toBe(join(caseDir, '04-撰写', '案卷_申请文件（待确认稿，非提交件）.docx'))
      expect(existsSync(value.docxPath)).toBe(true)
    } finally {
      rmSync(session, { recursive: true, force: true })
    }
  })

  it('binds a sibling PDF into the delivery chain and rejects an unreadable one', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-tool-'))
    const figure = join(work, 'fig1.png')
    writeFileSync(figure, 'png')
    try {
      const tool = createBuildPatentFilingTool({
        subprocess: filingSpawner().spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: work,
        figureScale: 3,
        figureEvidenceGate: 'off',
        timeoutMs: 1_000,
        resolveCwd: async () => work,
      })
      const pdfPath = join(work, 'with-pdf（待确认稿，非提交件）.pdf')
      writeFileSync(pdfPath, 'pdf')
      const value = await tool.execute({
        draft: draftFixture(figure),
        outputName: 'with-pdf',
        delivery_pdf: pdfPath,
      }, { signal: new AbortController().signal } as never) as FilingBuildResult
      expect(value.pdfSha256).toBe(createHash('sha256').update('pdf').digest('hex'))

      await expect(tool.execute({
        draft: draftFixture(figure),
        outputName: 'missing-pdf',
        delivery_pdf: join(work, 'missing-pdf（待确认稿，非提交件）.pdf'),
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/同时交付的 PDF不可读/)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('passes captionInImage through as a source declaration and rejects a length mismatch', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-tool-'))
    const figure = join(work, 'fig1.png')
    writeFileSync(figure, 'png')
    try {
      const tool = createBuildPatentFilingTool({
        subprocess: filingSpawner().spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: work,
        figureScale: 3,
        figureEvidenceGate: 'off',
        timeoutMs: 1_000,
        resolveCwd: async () => work,
      })
      const value = await tool.execute({
        draft: { ...draftFixture(figure), patentType: 'invention' },
        outputName: 'declared',
        captionInImage: [true],
      }, { signal: new AbortController().signal } as never) as FilingBuildResult
      expect(value.warnings).toEqual([
        `附图包含位图容器：图 1（${figure}）；容器不等同照片，发明申请允许照片，但请确认线稿或照片适用性（《专利审查指南》第一部分第一章 4.3）`,
        `无法核验附图图号（图 1）：${figure}：captionInImage 只表达图号在图内的来源声明；位图无法核验期望图号「图1」，需绑定与最终图面复核确认`,
      ])

      await expect(tool.execute({
        draft: draftFixture(figure),
        outputName: 'mismatch',
        captionInImage: [true, false],
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/长度必须一致/)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('passes an explicit output directory through, overriding the case convention', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-tool-'))
    const figure = join(work, 'fig1.png')
    writeFileSync(figure, 'png')
    const explicit = join(work, 'deliver')
    const savedCwd = process.cwd()
    process.chdir(work)
    try {
      const tool = createBuildPatentFilingTool({
        subprocess: filingSpawner().spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: work,
        figureScale: 3,
        figureEvidenceGate: 'off',
        timeoutMs: 1_000,
      })
      const value = await tool.execute({
        draft: draftFixture(figure),
        outputName: 'out',
        caseId: 'A-1',
        outputDir: explicit,
      }, { signal: new AbortController().signal } as never) as FilingBuildResult
      expect(value.docxPath).toBe(join(explicit, 'out（待确认稿，非提交件）.docx'))
    } finally {
      process.chdir(savedCwd)
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('writes to an explicit output root when the matter directory cannot be resolved', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-tool-'))
    const figure = join(work, 'fig1.png')
    writeFileSync(figure, 'png')
    try {
      const tool = createBuildPatentFilingTool({
        subprocess: filingSpawner().spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: work,
        figureScale: 3,
        figureEvidenceGate: 'off',
        timeoutMs: 1_000,
        resolveCwd: async () => work,
      })
      // 无案号、无 outputDir：显式 outputRoot 是这次写入的目录。
      const value = await tool.execute({
        draft: draftFixture(figure),
        outputName: 'default-dir',
      }, { signal: new AbortController().signal } as never) as FilingBuildResult
      expect(value.docxPath).toBe(join(work, 'default-dir（待确认稿，非提交件）.docx'))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('reports an unsafe output name with a stable code at the tool boundary', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-boundary-'))
    const figure = join(work, 'fig1.png')
    writeFileSync(figure, 'png')
    try {
      const ctx = new Context()
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      ctx.tools.register(createBuildPatentFilingTool({
        subprocess: filingSpawner().spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        outputRoot: work,
        figureScale: 3,
        figureEvidenceGate: 'off',
        timeoutMs: 1_000,
      }))
      const result = await executeToolFixture(ctx, {
        signal: new AbortController().signal,
        callId: ToolCallId('filing-boundary'),
        name: 'build_patent_filing',
        arguments: { draft: draftFixture(figure), outputName: '../escape' },
      })
      expect(result.isError).toBe(true)
      expect(result.error?.info).toMatchObject({ name: 'PatentFilingError', code: 'patent_filing_failed' })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('rejects the legacy content parameter at the executor argument gate', async () => {
    const tool = createBuildPatentFilingTool({
      subprocess: fakeSubprocess(() => stdoutHandle(BUILD_REPORT)).spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      outputRoot: '.dsh/documents',
      figureScale: 3,
      figureEvidenceGate: 'off',
      timeoutMs: 1_000,
    })
    // content 已不在参数 schema 里：执行器按缺 required draft 拒绝，不静默忽略旧键。
    await expect(tool.execute({
      content: { abstract: ['a'], claims: ['1. a'], specification: [{ kind: 'p', text: 'x' }], figures: ['f.png'] },
      outputName: 'legacy',
    }, { signal: new AbortController().signal } as never)).rejects.toThrow(/missing required property "draft"/)
  })

  it('rejects an invalid draft with the slot-listing validation message', async () => {
    const tool = createBuildPatentFilingTool({
      subprocess: fakeSubprocess(() => stdoutHandle(BUILD_REPORT)).spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      outputRoot: '.dsh/documents',
      figureScale: 3,
      figureEvidenceGate: 'off',
      timeoutMs: 1_000,
    })
    await expect(tool.execute({
      draft: { ...draftFixture('fig.png'), claims: ['1. 自带项号的一种装置'] },
      outputName: 'bad-draft',
    }, { signal: new AbortController().signal } as never)).rejects.toThrow(/claims\[0\] 自带项号/)
  })

  it('accepts a SpecDraft at the argument gate and rejects an item wrapper or an empty claim there or in the validator', () => {
    const tool = createBuildPatentFilingTool({
      subprocess: fakeSubprocess(() => stdoutHandle(BUILD_REPORT)).spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      outputRoot: '.dsh/documents',
      figureScale: 3,
      figureEvidenceGate: 'off',
      timeoutMs: 1_000,
    })
    const schema = tool.parameters as JsonSchemaNode
    const draft = draftFixture('fig.png')
    expect(validateJsonSchemaValue(schema, { draft, outputName: 'out' })).toEqual([])
    const wrapped = { ...draft, claims: { item: ['一种装置'] } }
    expect(validateJsonSchemaValue(schema, { draft: wrapped, outputName: 'out' }, '').join('\n')).toContain('"draft.claims" must be an array')
    const emptyClaim = { ...draft, claims: [''] }
    expect(validateJsonSchemaValue(schema, { draft: emptyClaim, outputName: 'out' })).toEqual([])
    expect(() => validateSpecDraft(emptyClaim)).toThrow('claims[0] 为空')
    const drawingFree = {
      ...draft,
      figureFiles: [],
      sections: { ...(draft.sections as object), drawingDescriptions: [] },
    }
    expect(validateJsonSchemaValue(schema, { draft: drawingFree, outputName: 'out' })).toEqual([])
  })

  /** 一份成文结果，验收结论由调用方给：只有这一处随用例变化。 */
  function buildResult(verification: FilingVerifyResult): FilingBuildResult {
    return {
      docxPath: '/out/a.docx',
      deliveryProfile: 'review',
      deliveryManifestPath: '/out/a.figure-delivery.json',
      figures: ['/out/f1.png', '/out/f2.png'],
      sections: [{ key: 'abstract', paragraphs: 1, figures: 0 }, { key: 'figures', paragraphs: 0, figures: 2 }],
      numberingTotal: 100,
      upstreamNumberingSeen: 0,
      templateStyle: {
        sectionCount: 5,
        eastAsia: '宋体',
        ascii: 'Times New Roman',
        cs: 'Times New Roman',
        sizePt: 12,
        lineSpacing: 1.5,
        firstLineIndent: 0,
        sizesPt: [12],
        lineSpacings: [1.5],
      },
      templateFingerprint: 'a'.repeat(64),
      warnings: [],
      verification,
    }
  }

  /** 验收结论骨架，用例只覆盖断言结果。 */
  function verifyResult(overrides: Partial<FilingVerifyResult>): FilingVerifyResult {
    return {
      passed: true,
      errors: [],
      docxPath: '/out/a.docx',
      templateFingerprint: 'a'.repeat(64),
      info: {
        sections: 5,
        headers: ['说明书摘要'],
        paragraphs: 10,
        claims: 2,
        numbering: '1..100',
        tables: 0,
        figures: 2,
        layout: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
        template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
      },
      ...overrides,
    }
  }

  it('renders the canonical result as pure model-facing prose', () => {
    const text = renderBuildResult(buildResult(verifyResult({})))
    expect(text).toContain('成品：/out/a.docx')
    expect(text).toContain('验收：✅ 断言全部通过（分节 5 · 权项 2 · 附图 2）')
    expect(text).toContain('宋体 / Times New Roman 12pt 行距 1.5 首行缩进 0pt')
    expect(text).toContain('abstract 1 段/0 图 · figures 0 段/2 图')
    expect(text).toContain('段落编号：100 条（源件已带编号 0 条）')
    expect(text).toContain('附图：2 张')
    expect(text).toContain(`模板指纹：sha256 ${'a'.repeat(16)}…`)
  })

  it('renders figure placement metrics with source and threshold status', () => {
    const base = buildResult(verifyResult({}))
    const withMetrics = renderBuildResult({
      ...base,
      figureMetrics: [{
        section: 'abstract_figure',
        figureIndex: 0,
        figureNumber: 1,
        widthBasis: 'section-box',
        boxMm: [40, 60],
        placedWidthMm: 40,
        placedHeightMm: 56.57,
        placedScale: 0.190476,
        scaleSource: 'svg-viewport',
        source: {
          kind: 'svg',
          path: '/in/fig1.svg',
          widthMm: 210,
          heightMm: 297,
          textCount: 11,
          hasGenerationMetadata: false,
        },
        paperFontSizeMm: 1.03,
        fontSizeSource: 'svg-text',
        charHeightSource: 'not-measured',
        shadow: { metric: 'paper_font_size_mm', thresholdMm: 1.0, status: 'ok' },
      }],
    })
    expect(withMetrics).toContain(
      '落版度量：abstract_figure 图1 40×56.57 mm（section-box，缩放 0.190476，svg-viewport，源 SVG 210×297 mm）'
      + ' · 纸面字号 1.03 mm（svg-text） · 纸面字高未量测（not-measured） · shadow ok（阈值 1 mm）',
    )
  })

  it('renders raster and unmeasured figure metric variants', () => {
    const base = buildResult(verifyResult({}))
    const text = renderBuildResult({
      ...base,
      figureMetrics: [{
        section: 'figures',
        figureIndex: 1,
        figureNumber: 2,
        widthBasis: 'template-width',
        placedWidthMm: 145,
        placedHeightMm: 96.67,
        placedScale: 0.4,
        scaleSource: 'raster-dpi',
        source: {
          kind: 'raster',
          path: '/in/fig2.png',
          widthMm: 100,
          heightMm: 66.67,
          hasGenerationMetadata: false,
        },
        fontSizeSource: 'not-measured',
        paperCharHeightMm: 0.5,
        charHeightSource: 'text-outline',
      }],
    })
    expect(text).toContain('源 位图 100×66.67 mm')
    expect(text).toContain('纸面字号未量测（not-measured）')
    expect(text).toContain('纸面字高 0.5 mm（text-outline）')
    expect(text).not.toContain('shadow')
  })

  it('renders caption gate warnings as hint lines', () => {
    const text = renderBuildResult({
      ...buildResult(verifyResult({})),
      warnings: ['位图无法核验图号：/out/f1.png'],
    })
    expect(text).toContain('提示：位图无法核验图号：/out/f1.png')
  })

  it('says a failing acceptance run delivered no filing', () => {
    const text = renderBuildResult(buildResult(verifyResult({ passed: false, errors: ['分节数 4 ≠ 期望 5'] })))
    expect(text).toContain('验收：❌ 1 项未通过——成品未交付，修正草案后重新成文：')
    expect(text).toContain('  - 分节数 4 ≠ 期望 5')
  })

  it('renders the figure delivery reference with an optional PDF digest', () => {
    const base = buildResult(verifyResult({}))
    const deliveryRef = `drawing_artifact@${'b'.repeat(64)}`
    const withPdf = renderBuildResult({ ...base, figureDeliveryRef: deliveryRef, pdfSha256: 'c'.repeat(64) })
    expect(withPdf).toContain(`附图交付引用：${deliveryRef}（PDF cccccccccccccccc…）`)
    const withoutPdf = renderBuildResult({ ...base, figureDeliveryRef: deliveryRef })
    expect(withoutPdf).toContain(`附图交付引用：${deliveryRef}\n`)
    expect(withoutPdf).not.toContain('（PDF')

    const secondRef = `drawing_artifact@${'d'.repeat(64)}`
    const refs = renderBuildResult({ ...base, figureDeliveryRefs: [deliveryRef, secondRef] })
    expect(refs).toContain(`附图交付引用：${deliveryRef}、${secondRef}`)
    const refsWithPdf = renderBuildResult({
      ...base,
      figureDeliveryRefs: [deliveryRef, secondRef],
      pdfSha256: 'e'.repeat(64),
    })
    expect(refsWithPdf).toContain(`附图交付引用：${deliveryRef}、${secondRef}（PDF eeeeeeeeeeeeeeee…）`)
  })

  it('renders build engine version when present', () => {
    const text = renderBuildResult({ ...buildResult(verifyResult({})), engineVersion: '0.3.0' })
    expect(text).toContain('引擎版本：0.3.0')
  })
})

describe('verify_patent_filing tool', () => {
  it('declares the defineTool shape', () => {
    const tool = createVerifyPatentFilingTool({
      subprocess: fakeSubprocess(() => stdoutHandle(VERIFY_FAIL_REPORT)).spawner,
      pythonPath: '/usr/bin/python3',
      specPath: defaultSpecPath(),
      templatePath: defaultTemplatePath(),
      timeoutMs: 1_000,
    })
    expect(tool.name).toBe('verify_patent_filing')
    expect(tool.description).toContain('静默缺陷')
    const parameters = tool.parameters as { properties?: Record<string, unknown> }
    expect(parameters.properties).toHaveProperty('docx')
    expect(parameters.properties).toHaveProperty('acceptance_ref')
    expect(parameters.properties).toHaveProperty('case_id')
    expect(parameters.properties).toHaveProperty('figure_number')
    expect(typeof tool.execute).toBe('function')
  })

  it('executes the assertion run and returns failures as the canonical value', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-verifytool-'))
    const docx = join(work, 'a.docx')
    writeFileSync(docx, 'x')
    try {
      const tool = createVerifyPatentFilingTool({
        subprocess: fakeSubprocess(() => stdoutHandle(VERIFY_FAIL_REPORT)).spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: 1_000,
        resolveCwd: async () => work,
      })
      const value = await tool.execute({ docx }, { signal: new AbortController().signal } as never) as FilingVerifyResult
      expect(value.passed).toBe(false)
      expect(value.errors).toHaveLength(2)
      expect(value.info.sections).toBe(4)
      expect(existsSync(docx)).toBe(true)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('returns failed assertions through the tool for a document that fails them', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-verifyrender-'))
    const docx = join(work, 'a.docx')
    writeFileSync(docx, 'x')
    try {
      const tool = createVerifyPatentFilingTool({
        subprocess: fakeSubprocess(() => stdoutHandle(VERIFY_FAIL_REPORT)).spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: 1_000,
        resolveCwd: async () => work,
      })
      const value = await tool.execute({ docx }, { signal: new AbortController().signal } as never) as FilingVerifyResult
      expect(value.passed).toBe(false)
      expect(value.errors).toContain('分节数 4 ≠ 期望 5')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('confines the docx path to the resolved working directory', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-verifyconfine-'))
    const docx = join(work, 'a.docx')
    writeFileSync(docx, 'x')
    try {
      const tool = createVerifyPatentFilingTool({
        subprocess: fakeSubprocess(() => stdoutHandle(VERIFY_FAIL_REPORT)).spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        timeoutMs: 1_000,
        resolveCwd: async () => work,
      })
      const value = await tool.execute({ docx: 'a.docx' }, { signal: new AbortController().signal } as never) as FilingVerifyResult
      expect(value.docxPath).toBe(docx)
      await expect(tool.execute({ docx: '../escape.docx' }, { signal: new AbortController().signal } as never))
        .rejects.toMatchObject({ name: 'PatentFilingError', code: 'invalid_tool_input' })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('renders a passing result and a failing result', () => {
    const base: FilingVerifyResult = {
      passed: true,
      errors: [],
      docxPath: '/out/a.docx',
      templateFingerprint: 'b'.repeat(64),
      info: {
        sections: 5,
        headers: ['说明书摘要', '摘要附图'],
        paragraphs: 123,
        claims: 8,
        numbering: '1..100',
        tables: 1,
        figures: 6,
        layout: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
        template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
      },
    }
    const passing = renderVerifyResult(base)
    expect(passing).toContain('✅ 断言全部通过：/out/a.docx')
    expect(passing).toContain('分节 5（说明书摘要 / 摘要附图）')
    expect(passing).toContain('段落 123 · 权项 8 · 编号 1..100 · 表格 1 · 附图 6')
    expect(passing).toContain('各节归属：abstract 1 段/0 图')
    expect(passing).toContain(`模板指纹：sha256 ${'b'.repeat(16)}…`)

    const failing = renderVerifyResult({ ...base, passed: false, errors: ['分节数 4 ≠ 期望 5'] })
    expect(failing).toContain('❌ 1 项未通过：/out/a.docx')
    expect(failing).toContain('  - 分节数 4 ≠ 期望 5')
  })

  const sha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

  function checkReport(status: FigureCheckReport['status']): FigureCheckReport {
    return { status, findings: [], assessmentIssues: [], summary: status }
  }

  function figureChecks(): FigureChecks {
    return {
      renderCheck: checkReport('passed'),
      annotationCheck: checkReport('passed'),
      analysisComparison: checkReport('passed'),
      reproducibilityCheck: checkReport('passed'),
      evidenceCheck: { ...checkReport('passed'), objects: [] },
    }
  }

  function figureArtifact(): LegacyDrawingArtifact {
    return {
      version: 1,
      caseId: 'case-1' as never,
      figureId: 'fig-1' as never,
      figureNumber: 1,
      inputContent: { ref: 'input.json', sha256: sha('input'), mediaType: 'application/json' },
      supportingEvidence: [],
      typeRef: { id: 'mechanical.section', version: 1, registryVersion: 1, digest: sha('type') },
      styleRef: { id: 'cnipa', version: 1, digest: sha('style'), chain: [], overrides: [] },
      engine: { renderer: 'svg-emitter', version: '1', environment: { fontFiles: [], platform: 'darwin' } },
      digests: {
        legacySemanticDigest: sha('semantic'),
        figureSourceDigest: sha('source'),
        configDigest: sha('config'),
        environmentDigest: sha('env'),
        artifactDigest: sha('artifact-digest'),
        ruleVersion: '1',
      },
      chain: { checkedSvgSha256: sha('svg'), deliveredSvgSha256: sha('svg') },
    }
  }

  function figureProviders(drawing: LegacyDrawingArtifact): FigureCapabilityProviders {
    const artifactRef = `drawing_artifact@${sha('artifact')}`
    const receiptRef = `figure_review@${sha('receipt')}`
    const record: FigureAcceptanceRecord = {
      version: 1,
      scope: 'figure',
      recordDigest: sha('record'),
      generatedBy: { tool: 'fixture', version: '1' },
      artifactRef,
      artifactDigest: drawing.digests.artifactDigest,
      checks: figureChecks(),
      manualReview: { status: 'approved', approvalReceiptRef: receiptRef },
    }
    return {
      artifacts: {
        read: request => Promise.resolve({
          acceptanceRef: request.acceptanceRef,
          acceptance: {} as never,
          record,
          artifactRef,
          artifact: drawing,
        }),
      },
      verification: {
        verify: () => Promise.resolve({
          checks: figureChecks(),
          consistent: true,
          issues: [],
        } satisfies FigureVerificationResult),
      },
      approvals: {
        verify: () => Promise.resolve({ receiptRef, issuer: 'host', decision: 'approved' as const }),
      },
      caseChecks: {
        verify: () => Promise.resolve({
          checks: {
            setConsistency: { status: 'passed' as const, findings: [], assessmentIssues: [], summary: 'passed' },
            claimReferenceCheck: { status: 'passed' as const, findings: [], assessmentIssues: [], summary: 'passed' },
            claimRelationCheck: { status: 'passed' as const, findings: [], assessmentIssues: [], summary: 'passed' },
          },
          consistent: true,
          issues: [],
        }),
      },
    }
  }

  it('verifies the final delivery path and rejects replaced media', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-filing-verifydelivery-'))
    const docx = join(work, 'a.docx')
    const drawing = figureArtifact()
    const acceptanceRef = `figure_acceptance@${sha('acceptance')}`
    const media = { name: 'word/media/image1.png', sha256: sha('raster') }
    try {
      writeFileSync(docx, fixtureDocx({ figures: [{ bytes: 'raster' }] }))
      const manifest = buildFigureDeliveryManifest({
        caseId: 'case-1',
        figures: [{
          figureNumber: 1,
          acceptanceRef,
          artifactRef: `drawing_artifact@${sha('artifact')}`,
          artifactDigest: drawing.digests.artifactDigest,
          sourceFigureSha256: sha('svg'),
          sourceFigureKind: 'svg',
          preparedRasterSha256: sha('raster'),
        }],
        abstractFigureNumber: 1,
        delivery: { docxSha256: sha(readFileSync(docx)), media: [media] },
      })
      await writeFigureDeliveryManifest(figureDeliveryManifestPath(docx), manifest)
      const deliveryRef = artifactRef({
        ...drawing,
        chain: {
          ...drawing.chain,
          docxSha256: manifest.docxSha256,
          deliveryManifestSha256: sha256Hex(serializeFigureDeliveryManifest(manifest)),
        },
      })
      const tool = createVerifyPatentFilingTool({
        subprocess: fakeSubprocess(() => stdoutHandle(VERIFY_OK_REPORT)).spawner,
        pythonPath: '/usr/bin/python3',
        specPath: defaultSpecPath(),
        templatePath: defaultTemplatePath(),
        workRoot: work,
        figureEvidenceGate: 'error',
        figureCapabilities: () => figureProviders(drawing),
        timeoutMs: 1_000,
        resolveCwd: async () => work,
      })
      const value = await tool.execute({
        docx,
        acceptance_ref: acceptanceRef,
        figure_delivery_ref: deliveryRef,
        case_id: 'case-1',
        figure_number: 1,
      }, { signal: new AbortController().signal } as never) as FilingVerifyResult
      expect(value.figureDelivery?.status).toBe('verified')
      expect(renderVerifyResult(value)).toContain('附图交付：✅')

      const viaRefs = await tool.execute({
        docx,
        acceptance_ref: acceptanceRef,
        figure_delivery_refs: [deliveryRef],
        case_id: 'case-1',
        figure_number: 1,
      }, { signal: new AbortController().signal } as never) as FilingVerifyResult
      expect(viaRefs.figureDelivery?.status).toBe('verified')

      writeFileSync(docx, fixtureDocx({ figures: [{ bytes: 'replaced' }] }))
      await expect(tool.execute({
        docx,
        acceptance_ref: acceptanceRef,
        figure_delivery_ref: deliveryRef,
        case_id: 'case-1',
      }, { signal: new AbortController().signal } as never)).rejects.toMatchObject({ code: 'content-mismatch' })

      await expect(tool.execute({
        docx,
        acceptance_ref: acceptanceRef,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/case_id/)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('renders figure delivery conclusions', () => {
    const base: FilingVerifyResult = {
      passed: true,
      errors: [],
      docxPath: '/out/a.docx',
      templateFingerprint: 'b'.repeat(64),
      info: {
        sections: 5,
        headers: ['说明书摘要'],
        paragraphs: 10,
        claims: 2,
        numbering: '1..7',
        tables: 0,
        figures: 1,
        layout: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
        template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
      },
    }
    const verified = renderVerifyResult({
      ...base,
      figureDelivery: {
        status: 'verified',
        acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
        artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
        docxSha256: 'c'.repeat(64),
        mediaCount: 1,
        pdfSha256: 'd'.repeat(64),
        figureNumbers: [1, 2],
        issues: [],
      },
    })
    expect(verified).toContain('附图交付：✅')
    expect(verified).toContain('图号 1、2')
    expect(verified).toContain(`DOCX sha256 ${'c'.repeat(16)}…`)
    expect(verified).toContain(`PDF sha256 ${'d'.repeat(16)}…`)
    expect(verified).toContain('媒体 1 项')

    const mismatch = renderVerifyResult({
      ...base,
      figureDelivery: {
        status: 'mismatch',
        acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
        issues: [{ code: 'content-mismatch', message: '媒体被替换' }],
      },
    })
    expect(mismatch).toContain('附图交付：❌')
    expect(mismatch).toContain('  - [content-mismatch] 媒体被替换')

    const unassessed = renderVerifyResult({
      ...base,
      figureDelivery: {
        status: 'not_assessed',
        acceptanceRef: `figure_acceptance@${'a'.repeat(64)}`,
        issues: [{ code: 'not-assessed', message: '门禁关闭' }],
      },
    })
    expect(unassessed).toContain('附图交付：⚠️')
  })

  it('renders verify engine version and unmeasured items when present', () => {
    const base: FilingVerifyResult = {
      passed: true,
      errors: [],
      docxPath: '/out/a.docx',
      templateFingerprint: 'b'.repeat(64),
      info: {
        sections: 5,
        headers: ['说明书摘要'],
        paragraphs: 10,
        claims: 2,
        numbering: '1..7',
        tables: 0,
        figures: 1,
        layout: [{ key: 'abstract', paragraphs: 1, figures: 0 }],
        template: { sections: 5, sizes_pt: [12], line_spacings: [1.5] },
        engineVersion: '0.3.0',
        unmeasured: ['图1 像素摘要未测', '纸面字高未测'],
      },
    }
    const text = renderVerifyResult(base)
    expect(text).toContain('引擎版本：0.3.0')
    expect(text).toContain('未测项：图1 像素摘要未测；纸面字高未测')
  })
})
